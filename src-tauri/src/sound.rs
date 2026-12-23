//! How loud the app's own sounds are. The computer's volume is never touched: the sound itself is
//! made softer or louder. 100 is the system sound as it is.
use std::sync::atomic::{AtomicU32, Ordering};

static PERCENT: AtomicU32 = AtomicU32::new(100);

pub fn set_percent(percent: u32) {
    PERCENT.store(percent.clamp(10, 200), Ordering::Relaxed);
}

pub fn percent() -> u32 {
    PERCENT.load(Ordering::Relaxed)
}

/// What the samples are multiplied by. Heard loudness grows with about the 0.6th power of the
/// level, so 50 sounds half as loud and 200 twice as loud, where 0.5 and 2 would hardly differ.
pub fn gain(percent: u32) -> f32 {
    (percent as f32 / 100.0).powf(1.0 / 0.6)
}

struct Pcm<'a> {
    data: &'a [u8],
    channels: u16,
    rate: u32,
    bits: u16,
    big_endian: bool,
}

/// The chunks of a WAV (little-endian lengths) or AIFF (big-endian) file.
fn chunk<'a>(file: &'a [u8], id: &[u8; 4], big_endian: bool) -> Option<&'a [u8]> {
    let mut at = 12usize;
    while let Some(head) = file.get(at..at.checked_add(8)?) {
        let len: [u8; 4] = head[4..8].try_into().ok()?;
        let len = if big_endian { u32::from_be_bytes(len) } else { u32::from_le_bytes(len) } as usize;
        let body = at + 8;
        if &head[..4] == id {
            return file.get(body..body.checked_add(len)?.min(file.len()));
        }
        at = body.checked_add(len)?.checked_add(len & 1)?;
    }
    None
}

fn parse(file: &[u8]) -> Option<Pcm<'_>> {
    let pcm = match (file.get(..4)?, file.get(8..12)?) {
        (b"RIFF", b"WAVE") => {
            let fmt = chunk(file, b"fmt ", false)?;
            let u16_at = |i: usize| Some(u16::from_le_bytes(fmt.get(i..i + 2)?.try_into().ok()?));
            // 1 is plain samples; 0xFFFE says so further on.
            let tag = if u16_at(0)? == 0xFFFE { u16_at(24)? } else { u16_at(0)? };
            if tag != 1 {
                return None;
            }
            Pcm {
                data: chunk(file, b"data", false)?,
                channels: u16_at(2)?,
                rate: u32::from_le_bytes(fmt.get(4..8)?.try_into().ok()?),
                bits: u16_at(14)?,
                big_endian: false,
            }
        }
        (b"FORM", b"AIFF") => {
            let comm = chunk(file, b"COMM", true)?;
            let ssnd = chunk(file, b"SSND", true)?;
            let skip = u32::from_be_bytes(ssnd.get(..4)?.try_into().ok()?) as usize;
            // The rate is an 80-bit float.
            let exponent = i32::from(u16::from_be_bytes(comm.get(8..10)?.try_into().ok()?) & 0x7FFF);
            let mantissa = u64::from_be_bytes(comm.get(10..18)?.try_into().ok()?);
            Pcm {
                data: ssnd.get(8usize.checked_add(skip)?..)?,
                channels: u16::from_be_bytes(comm.get(..2)?.try_into().ok()?),
                rate: (mantissa as f64 * 2f64.powi(exponent - 16383 - 63)).round() as u32,
                bits: u16::from_be_bytes(comm.get(6..8)?.try_into().ok()?),
                big_endian: true,
            }
        }
        _ => return None,
    };
    let sane = matches!(pcm.bits, 16 | 24) && matches!(pcm.channels, 1..=8) && matches!(pcm.rate, 4_000..=384_000);
    sane.then_some(pcm)
}

fn samples<'a>(pcm: &Pcm<'a>) -> impl Iterator<Item = f32> + 'a {
    let (wide, big_endian) = (pcm.bits == 24, pcm.big_endian);
    pcm.data.chunks_exact(if wide { 3 } else { 2 }).map(move |s| {
        let (high, mid, low) = match (wide, big_endian) {
            (true, true) => (s[0], s[1], s[2]),
            (true, false) => (s[2], s[1], s[0]),
            (false, true) => (s[0], s[1], 0),
            (false, false) => (s[1], s[0], 0),
        };
        (i32::from_be_bytes([high, mid, low, 0]) >> 8) as f32 / 8_388_608.0
    })
}

/// The sound at another level, as a WAV file in memory. It is made louder only as far as its
/// loudest moment allows, so it never crackles. None: not a kind of file this reads.
pub fn at_level(file: &[u8], gain: f32) -> Option<Vec<u8>> {
    let pcm = parse(file)?;
    let peak = samples(&pcm).fold(0f32, |m, s| m.max(s.abs()));
    if peak <= 0.0 {
        return None;
    }
    let gain = gain.min((0.98 / peak).max(1.0));
    let body: Vec<u8> = samples(&pcm)
        .flat_map(|s| ((s * gain * 32_767.0).round().clamp(-32_768.0, 32_767.0) as i16).to_le_bytes())
        .collect();
    let frame = pcm.channels * 2;
    let mut wav = Vec::with_capacity(44 + body.len());
    wav.extend_from_slice(b"RIFF");
    wav.extend_from_slice(&(36 + body.len() as u32).to_le_bytes());
    wav.extend_from_slice(b"WAVEfmt ");
    wav.extend_from_slice(&16u32.to_le_bytes());
    wav.extend_from_slice(&1u16.to_le_bytes());
    wav.extend_from_slice(&pcm.channels.to_le_bytes());
    wav.extend_from_slice(&pcm.rate.to_le_bytes());
    wav.extend_from_slice(&(pcm.rate * u32::from(frame)).to_le_bytes());
    wav.extend_from_slice(&frame.to_le_bytes());
    wav.extend_from_slice(&16u16.to_le_bytes());
    wav.extend_from_slice(b"data");
    wav.extend_from_slice(&(body.len() as u32).to_le_bytes());
    wav.extend_from_slice(&body);
    Some(wav)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn wav(values: &[i16]) -> Vec<u8> {
        let mut f = b"RIFF\0\0\0\0WAVEfmt \x10\0\0\0\x01\0\x01\0".to_vec();
        f.extend_from_slice(&44_100u32.to_le_bytes());
        f.extend_from_slice(&88_200u32.to_le_bytes());
        f.extend_from_slice(&[2, 0, 16, 0]);
        // An odd chunk before the samples, padded to an even length.
        f.extend_from_slice(b"LIST\x03\0\0\0abc\0data");
        f.extend_from_slice(&(values.len() as u32 * 2).to_le_bytes());
        values.iter().for_each(|v| f.extend_from_slice(&v.to_le_bytes()));
        f
    }

    fn peak(file: &[u8]) -> f32 {
        samples(&parse(file).unwrap()).fold(0f32, |m, s| m.max(s.abs()))
    }

    #[test]
    fn softer_and_louder_without_crackling() {
        let quiet = wav(&[0, 8_192, -4_096]); // a quarter of full
        assert!((peak(&at_level(&quiet, 0.5).unwrap()) - 0.125).abs() < 0.001);
        assert!((peak(&at_level(&quiet, 2.0).unwrap()) - 0.5).abs() < 0.001);
        assert!((peak(&at_level(&quiet, 9.0).unwrap()) - 0.98).abs() < 0.001);
        // Already as loud as it goes: left as it is, not made softer.
        let full = wav(&[32_767, -32_768]);
        assert!(peak(&at_level(&full, 3.0).unwrap()) > 0.999);
        assert_eq!(gain(100), 1.0);
        assert!((gain(200) - 3.17).abs() < 0.01 && (gain(50) - 0.315).abs() < 0.001);
    }

    #[test]
    fn a_broken_file_is_refused() {
        let good = wav(&[1, 2, 3]);
        for n in 0..good.len() {
            let _ = at_level(&good[..n], 2.0);
        }
        assert!(at_level(b"RIFF\0\0\0\0WAVE", 2.0).is_none());
        assert!(at_level(b"not a sound", 2.0).is_none());
        assert!(at_level(&wav(&[0, 0]), 2.0).is_none());
    }

    /// How long the Mac's own player says this sound is (0 = it cannot play it). Nothing is played.
    #[cfg(target_os = "macos")]
    fn seconds(wav: &[u8]) -> f64 {
        use cocoa::base::{id, nil};
        use objc::{class, msg_send, sel, sel_impl};
        objc::rc::autoreleasepool(|| unsafe {
            let data: id = msg_send![class!(NSData), dataWithBytes: wav.as_ptr() as *const std::ffi::c_void length: wav.len()];
            let alloc: id = msg_send![class!(NSSound), alloc];
            let snd: id = msg_send![alloc, initWithData: data];
            if snd == nil {
                return 0.0;
            }
            let duration: f64 = msg_send![snd, duration];
            let _: () = msg_send![snd, release];
            duration
        })
    }

    /// The sounds the user can pick, on the system the test runs on.
    #[cfg(any(target_os = "macos", target_os = "windows"))]
    #[test]
    fn every_system_sound_can_change() {
        for path in crate::commands::sound_files() {
            let Ok(file) = std::fs::read(&path) else { continue };
            let before = peak(&file);
            let softer = peak(&at_level(&file, gain(50)).unwrap_or_else(|| panic!("{path}")));
            let louder = peak(&at_level(&file, gain(200)).unwrap());
            println!("{path}: {before:.2} -> {softer:.2} / {louder:.2}");
            assert!((softer - before * gain(50)).abs() < 0.01, "{path}");
            assert!(louder >= before - 0.001 && louder <= 1.0, "{path}");
            #[cfg(target_os = "macos")]
            assert!(seconds(&at_level(&file, gain(200)).unwrap()) > 0.3, "{path}: the Mac does not take it");
        }
    }
}
