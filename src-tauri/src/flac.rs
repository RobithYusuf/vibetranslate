//! A small FLAC encoder for dictation audio: 16 kHz, mono, 16-bit.
//!
//! Recordings used to be uploaded as plain WAV (32 KB per second). FLAC is lossless, so the
//! transcription server hears exactly the same samples from about a third fewer bytes. Written here
//! instead of adding a crate because this one format needs very little: fixed blocks, linear
//! prediction and Rice-coded residuals. Every choice below is made by comparing exact sizes.

const RATE: u32 = 16000;
const BLOCK: usize = 4096;
const MAX_PARTITION_ORDER: u32 = 6;
/// Rice parameters 0..=14; 15 is the format's escape code, never used here.
const RICE_PARAMS: usize = 15;
const MAX_LPC: usize = 8;
/// Bits per quantised LPC coefficient.
const LPC_PRECISION: u32 = 12;

struct Bits {
    out: Vec<u8>,
    acc: u64,
    n: u32,
}

impl Bits {
    /// Append the low `bits` (at most 32) of `v`.
    fn put(&mut self, v: u32, bits: u32) {
        if bits == 0 {
            return;
        }
        let v = v as u64 & ((1u64 << bits) - 1);
        self.acc = (self.acc << bits) | v;
        self.n += bits;
        while self.n >= 8 {
            self.n -= 8;
            self.out.push((self.acc >> self.n) as u8);
        }
        self.acc &= (1u64 << self.n) - 1;
    }

    fn unary(&mut self, mut zeros: u32) {
        while zeros >= 32 {
            self.put(0, 32);
            zeros -= 32;
        }
        self.put(1, zeros + 1);
    }

    fn align(&mut self) {
        if self.n > 0 {
            self.put(0, 8 - self.n);
        }
    }
}

fn crc8(d: &[u8]) -> u8 {
    d.iter().fold(0u8, |mut c, b| {
        c ^= b;
        for _ in 0..8 {
            c = if c & 0x80 != 0 { (c << 1) ^ 0x07 } else { c << 1 };
        }
        c
    })
}

fn crc16(d: &[u8]) -> u16 {
    d.iter().fold(0u16, |mut c, b| {
        c ^= (*b as u16) << 8;
        for _ in 0..8 {
            c = if c & 0x8000 != 0 { (c << 1) ^ 0x8005 } else { c << 1 };
        }
        c
    })
}

/// How one block is predicted: the residual follows `order` samples stored as they are.
struct Plan {
    order: usize,
    /// None = FLAC's fixed predictor of that order; Some = (coefficients, shift).
    lpc: Option<(Vec<i32>, u32)>,
    residual: Vec<i32>,
    partition_order: u32,
    params: Vec<u32>,
    bits: u64,
}

fn zigzag(r: i32) -> u32 {
    ((r << 1) ^ (r >> 31)) as u32
}

/// The cheapest Rice partitioning of a residual: (partition order, parameters, bits).
fn partition(residual: &[i32], n: usize, order: usize) -> (u32, Vec<u32>, u64) {
    let mut top = 0;
    while top < MAX_PARTITION_ORDER && n % (2 << top) == 0 && (n >> (top + 1)) > order {
        top += 1;
    }
    // Exact quotient sums for every parameter at the finest split; coarser splits add them up.
    let mut sums: Vec<([u64; RICE_PARAMS], u64)> = Vec::with_capacity(1 << top);
    let size = n >> top;
    let mut at = 0;
    for p in 0..(1usize << top) {
        let len = if p == 0 { size - order } else { size };
        let mut s = [0u64; RICE_PARAMS];
        for &r in &residual[at..at + len] {
            let u = zigzag(r);
            for (k, v) in s.iter_mut().enumerate() {
                *v += (u >> k) as u64;
            }
        }
        at += len;
        sums.push((s, len as u64));
    }
    let mut best: Option<(u32, Vec<u32>, u64)> = None;
    let mut po = top;
    loop {
        let mut bits = 6u64;
        let mut params = Vec::with_capacity(sums.len());
        for (s, len) in &sums {
            let (k, b) = (0..RICE_PARAMS).map(|k| (k as u32, len * (k as u64 + 1) + s[k])).min_by_key(|x| x.1).unwrap_or((0, 0));
            params.push(k);
            bits += 4 + b;
        }
        if best.as_ref().map_or(true, |b| bits < b.2) {
            best = Some((po, params, bits));
        }
        if po == 0 {
            break;
        }
        po -= 1;
        sums = sums
            .chunks_exact(2)
            .map(|c| {
                let mut s = c[0].0;
                s.iter_mut().zip(c[1].0).for_each(|(a, b)| *a += b);
                (s, c[0].1 + c[1].1)
            })
            .collect();
    }
    best.unwrap_or((0, vec![0], u64::MAX))
}

fn fixed_plan(x: &[i32]) -> Plan {
    // Order o's residual is the o-th difference of the signal; keep the smallest.
    let mut diff = x.to_vec();
    let mut best = (diff.clone(), 0usize);
    let size = |d: &[i32]| d.iter().map(|v| v.unsigned_abs() as u64).sum::<u64>();
    let mut best_size = size(&diff);
    for order in 1..=4usize.min(x.len().saturating_sub(1)) {
        diff = diff.windows(2).map(|w| w[1] - w[0]).collect();
        let s = size(&diff);
        if s < best_size {
            best_size = s;
            best = (diff.clone(), order);
        }
    }
    let (residual, order) = best;
    let (partition_order, params, rice) = partition(&residual, x.len(), order);
    Plan { order, lpc: None, residual, partition_order, params, bits: rice + 16 * order as u64 }
}

fn lpc_plan(x: &[i32]) -> Option<Plan> {
    let n = x.len();
    if n < 64 {
        return None;
    }
    // Autocorrelation of the Welch-windowed block, then Levinson-Durbin.
    let mid = (n - 1) as f64 / 2.0;
    let w: Vec<f64> = x.iter().enumerate().map(|(i, v)| *v as f64 * (1.0 - ((i as f64 - mid) / (mid + 1.0)).powi(2))).collect();
    let mut r = [0f64; MAX_LPC + 1];
    for (lag, v) in r.iter_mut().enumerate() {
        *v = w[lag..].iter().zip(&w).map(|(a, b)| a * b).sum();
    }
    if r[0] <= 0.0 {
        return None;
    }
    let mut err = r[0];
    let mut a = [0f64; MAX_LPC];
    for i in 0..MAX_LPC {
        let k = (r[i + 1] - (0..i).map(|j| a[j] * r[i - j]).sum::<f64>()) / err;
        let prev = a;
        a[i] = k;
        for j in 0..i {
            a[j] = prev[j] - k * prev[i - 1 - j];
        }
        err *= 1.0 - k * k;
        if !err.is_finite() || err <= 0.0 {
            return None;
        }
    }
    // Quantise: the largest coefficient fills the precision, rounding errors carry over.
    let max = a.iter().fold(0f64, |m, v| m.max(v.abs()));
    if max <= 0.0 || !max.is_finite() {
        return None;
    }
    let limit = (1i32 << (LPC_PRECISION - 1)) - 1;
    let shift = ((limit as f64 / max).log2().floor()).clamp(0.0, 15.0) as u32;
    let mut carry = 0f64;
    let coefs: Vec<i32> = a
        .iter()
        .map(|v| {
            let want = v * (1u32 << shift) as f64 + carry;
            let q = (want.round() as i32).clamp(-limit, limit);
            carry = want - q as f64;
            q
        })
        .collect();
    let mut residual = Vec::with_capacity(n - MAX_LPC);
    for i in MAX_LPC..n {
        let p: i64 = coefs.iter().enumerate().map(|(j, c)| *c as i64 * x[i - 1 - j] as i64).sum();
        let d = x[i] as i64 - (p >> shift);
        // A residual this large means a useless prediction; the fixed predictor takes over.
        if d.abs() > 1 << 24 {
            return None;
        }
        residual.push(d as i32);
    }
    let (partition_order, params, rice) = partition(&residual, n, MAX_LPC);
    let head = (16 * MAX_LPC as u32 + 4 + 5 + LPC_PRECISION * MAX_LPC as u32) as u64;
    Some(Plan { order: MAX_LPC, lpc: Some((coefs, shift)), residual, partition_order, params, bits: rice + head })
}

fn frame(b: &mut Bits, index: u32, x: &[i32]) {
    let start = b.out.len();
    let n = x.len();
    b.put(0xFFF8, 16); // sync, fixed block size
    b.put(if n == BLOCK { 0b1100 } else { 0b0111 }, 4);
    b.put(0b0101, 4); // 16 kHz
    b.put(0b0000_1000, 8); // mono, 16 bits per sample
    // Frame number, coded like UTF-8.
    match index {
        0..=0x7F => b.put(index, 8),
        0x80..=0x7FF => b.put(0xC080 | (index >> 6) << 8 | (index & 0x3F), 16),
        _ => b.put(0xE0_8080 | (index >> 12 & 0xF) << 16 | (index >> 6 & 0x3F) << 8 | (index & 0x3F), 24),
    }
    if n != BLOCK {
        b.put(n as u32 - 1, 16);
    }
    let c = crc8(&b.out[start..]);
    b.put(c as u32, 8);

    if x.iter().all(|v| *v == x[0]) {
        b.put(0, 8); // constant
        b.put(x[0] as u32, 16);
    } else {
        let mut plan = fixed_plan(x);
        if let Some(l) = lpc_plan(x).filter(|l| l.bits < plan.bits) {
            plan = l;
        }
        if plan.bits >= 16 * n as u64 {
            b.put(0b0000_0010, 8); // verbatim
            x.iter().for_each(|v| b.put(*v as u32, 16));
        } else {
            let kind = if plan.lpc.is_some() { 0b10_0000 | (plan.order as u32 - 1) } else { 0b00_1000 | plan.order as u32 };
            b.put(kind << 1, 8);
            x[..plan.order].iter().for_each(|v| b.put(*v as u32, 16));
            if let Some((coefs, shift)) = &plan.lpc {
                b.put(LPC_PRECISION - 1, 4);
                b.put(*shift, 5);
                coefs.iter().for_each(|c| b.put(*c as u32, LPC_PRECISION));
            }
            b.put(0, 2);
            b.put(plan.partition_order, 4);
            let size = n >> plan.partition_order;
            let mut rest = &plan.residual[..];
            for (p, k) in plan.params.iter().enumerate() {
                let (part, tail) = rest.split_at(if p == 0 { size - plan.order } else { size });
                rest = tail;
                b.put(*k, 4);
                for r in part {
                    let u = zigzag(*r);
                    b.unary(u >> k);
                    b.put(u, *k);
                }
            }
        }
    }
    b.align();
    let c = crc16(&b.out[start..]);
    b.put(c as u32, 16);
}

/// Encode 16 kHz mono samples. None when there is nothing to encode, or more audio than the
/// frame numbers written here can count (over 4 hours): the caller sends WAV instead.
pub fn encode(pcm: &[i16]) -> Option<Vec<u8>> {
    if pcm.is_empty() || pcm.len() > BLOCK * 0xFFFF {
        return None;
    }
    let mut b = Bits { out: Vec::with_capacity(pcm.len() * 5 / 4 + 64), acc: 0, n: 0 };
    b.out.extend_from_slice(b"fLaC");
    b.put(0x8000_0022, 32); // the only metadata block: STREAMINFO, 34 bytes
    b.put(BLOCK as u32, 16);
    b.put(BLOCK as u32, 16);
    b.put(0, 24); // frame sizes: not stated
    b.put(0, 24);
    b.put(RATE, 20);
    b.put(0, 3); // mono
    b.put(15, 5); // 16 bits
    b.put(0, 4);
    b.put(pcm.len() as u32, 32);
    (0..4).for_each(|_| b.put(0, 32)); // MD5: not stated
    for (i, block) in pcm.chunks(BLOCK).enumerate() {
        let x: Vec<i32> = block.iter().map(|v| *v as i32).collect();
        frame(&mut b, i as u32, &x);
    }
    Some(b.out)
}

#[cfg(test)]
mod tests {
    use super::*;

    struct Reader<'a>(&'a [u8], usize);
    impl Reader<'_> {
        fn get(&mut self, bits: u32) -> u32 {
            (0..bits).fold(0, |v, _| {
                let bit = self.0[self.1 / 8] >> (7 - self.1 % 8) & 1;
                self.1 += 1;
                v << 1 | bit as u32
            })
        }
        fn signed(&mut self, bits: u32) -> i32 {
            ((self.get(bits) << (32 - bits)) as i32) >> (32 - bits)
        }
    }

    /// A straightforward reading of the format, sharing no code with the encoder but the CRCs.
    fn decode(d: &[u8]) -> Vec<i16> {
        assert_eq!(&d[..4], b"fLaC");
        let mut r = Reader(d, (4 + 4 + 34) * 8);
        let mut out: Vec<i16> = Vec::new();
        while r.1 / 8 < d.len() {
            let start = r.1 / 8;
            assert_eq!(r.get(16), 0xFFF8);
            let size_code = r.get(4);
            assert_eq!((r.get(4), r.get(8)), (0b0101, 0b1000));
            let lead = r.get(8);
            (0..if lead < 0x80 { 0 } else { (lead as u8).leading_ones() - 1 }).for_each(|_| assert_eq!(r.get(8) >> 6, 0b10));
            let n = if size_code == 0b1100 { 4096 } else { r.get(16) as usize + 1 };
            let crc = crc8(&d[start..r.1 / 8]);
            assert_eq!(r.get(8) as u8, crc);
            let kind = r.get(8) >> 1;
            let mut x: Vec<i64> = Vec::new();
            match kind {
                0 => x = vec![r.signed(16) as i64; n],
                1 => x.extend((0..n).map(|_| r.signed(16) as i64)),
                _ => {
                    let (order, lpc) = if kind >= 32 { (kind as usize - 31, true) } else { (kind as usize - 8, false) };
                    x.extend((0..order).map(|_| r.signed(16) as i64));
                    let (coefs, shift) = if lpc {
                        let precision = r.get(4) + 1;
                        let shift = r.get(5);
                        ((0..order).map(|_| r.signed(precision) as i64).collect::<Vec<_>>(), shift)
                    } else {
                        ([vec![], vec![1], vec![2, -1], vec![3, -3, 1], vec![4, -6, 4, -1]][order].clone(), 0)
                    };
                    assert_eq!(r.get(2), 0);
                    let po = r.get(4);
                    for p in 0..1usize << po {
                        let k = r.get(4);
                        for _ in 0..(n >> po) - if p == 0 { order } else { 0 } {
                            let mut q = 0;
                            while r.get(1) == 0 {
                                q += 1;
                            }
                            let u = q << k | r.get(k);
                            let res = (u >> 1) as i64 ^ -((u & 1) as i64);
                            let pred: i64 = coefs.iter().enumerate().map(|(j, c)| c * x[x.len() - 1 - j]).sum();
                            x.push(res + (pred >> shift));
                        }
                    }
                }
            }
            r.1 = r.1.div_ceil(8) * 8;
            let crc = crc16(&d[start..r.1 / 8]);
            assert_eq!(r.get(16) as u16, crc);
            assert_eq!(x.len(), n);
            out.extend(x.iter().map(|v| i16::try_from(*v).unwrap()));
        }
        out
    }

    #[test]
    fn flac_is_lossless() {
        let mut seed = 1u32;
        let mut noise = move || {
            seed = seed.wrapping_mul(1664525).wrapping_add(1013904223);
            (seed >> 16) as i16
        };
        let tone = |i: usize, amp: f64| ((i as f64 * 0.13).sin() * amp + (i as f64 * 0.021).sin() * amp * 0.4) as i16;
        for n in [1, 2, 3, 4, 5, 7, 63, 64, 65, 1000, 4095, 4096, 4097, 8192, 16000, 600_001] {
            let signals: [Vec<i16>; 6] = [
                vec![0; n],
                (0..n).map(|_| noise()).collect(),
                (0..n).map(|i| tone(i, 20000.0)).collect(),
                (0..n).map(|i| tone(i, 300.0).wrapping_add(noise() / 512)).collect(),
                (0..n).map(|i| if i % 2 == 0 { i16::MIN } else { i16::MAX }).collect(),
                (0..n).map(|i| if i % 5000 < 40 { noise() } else { 0 }).collect(),
            ];
            for (s, x) in signals.iter().enumerate() {
                let f = encode(x).unwrap();
                assert!(decode(&f) == *x, "signal {s}, {n} samples: decoded audio differs");
                assert!(f.len() <= n * 2 + 64 + (n / BLOCK + 1) * 16, "signal {s}, {n} samples: {} bytes", f.len());
            }
        }
        assert!(encode(&[]).is_none());
    }

    /// FLAC_IN=<16k mono s16le> FLAC_OUT=<file>: encode a clip to check with another decoder.
    #[test]
    #[ignore]
    fn flac_file() {
        let (Ok(from), Ok(to)) = (std::env::var("FLAC_IN"), std::env::var("FLAC_OUT")) else { return };
        let pcm: Vec<i16> = std::fs::read(from).unwrap().chunks_exact(2).map(|c| i16::from_le_bytes([c[0], c[1]])).collect();
        let t = std::time::Instant::now();
        let f = encode(&pcm).unwrap();
        println!("{} -> {} bytes ({:.1}%) in {:?}", pcm.len() * 2, f.len(), f.len() as f64 / pcm.len() as f64 * 50.0, t.elapsed());
        std::fs::write(to, f).unwrap();
    }
}
