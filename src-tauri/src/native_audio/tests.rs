//! Run with a clip: NATIVE_AUDIO_CLIP=<48k mono s16le> NATIVE_AUDIO_OUT=<dir>
//!   cargo test native_audio -- --ignored --nocapture
use super::*;

fn run(name: &str, gain: f32, auto_gain: bool) {
    let Ok(path) = std::env::var("NATIVE_AUDIO_CLIP") else { return };
    let bytes = std::fs::read(path).unwrap();
    let raw: Vec<f32> = bytes.chunks_exact(2).map(|c| i16::from_le_bytes([c[0], c[1]]) as f32 / 32768.0 * gain).collect();
    let model = concat!(env!("CARGO_MANIFEST_DIR"), "/../public/silero_vad_v5.onnx");
    let events: Arc<Mutex<Vec<(f64, String)>>> = Arc::default();
    let fed = Arc::new(std::sync::atomic::AtomicU64::new(0));
    let (ev, fd) = (events.clone(), fed.clone());
    let sink: Sink = Box::new(move |e| {
        let t = fd.load(Ordering::SeqCst) as f64 / 48000.0;
        let s = match e {
            Event::Level(l) => format!("level {:.2}", l.bars.iter().cloned().fold(0.0, f32::max)),
            Event::Pcm(p) => format!("pcm {}", p.len()),
            Event::Stop(r) => format!("stop {r}"),
        };
        ev.lock().unwrap().push((t, s));
    });
    let opts = StartOpts { device: None, auto_gain, boost_db: None, boosts: Default::default(), auto_stop: true, silence_ms: Some(1500), max_ms: None, live: true };
    let mut p = Proc::new(sink, 48000, opts, Ears::new(model), vad(model, 0.7, 0.1));
    for c in raw.chunks(480) {
        fed.fetch_add(c.len() as u64, Ordering::SeqCst);
        p.feed(c);
    }
    let rec = p.finish();
    let ev = events.lock().unwrap();
    let stops: Vec<_> = ev.iter().filter(|(_, s)| s.starts_with("stop")).collect();
    let levels: Vec<f32> = ev.iter().filter_map(|(_, s)| s.strip_prefix("level ").and_then(|v| v.parse().ok())).collect();
    let pcm = ev.iter().filter(|(_, s)| s.starts_with("pcm")).count();
    let peak_out = rec.pcm.iter().fold(0.0f32, |m, v| m.max(v.abs()));
    let tr = trimmed(&rec.pcm, &rec.trim_ranges);
    println!(
        "[{name}] in {:.2}s -> recorded {:.2}s @16k, out peak {peak_out:.2}; stops {:?}; bars max {:.2} (n={}); live chunks {pcm}; voiced {:.0}ms speech {}; boost-min {}; loud {}ms; trimmed {}",
        raw.len() as f64 / 48000.0,
        rec.pcm.len() as f64 / 16000.0,
        stops.iter().map(|(t, s)| format!("{s} @{t:.2}s")).collect::<Vec<_>>(),
        levels.iter().cloned().fold(0.0, f32::max),
        levels.len(),
        rec.info.voiced_ms,
        rec.info.had_speech,
        rec.info.boost_min,
        rec.info.loud_ms,
        tr.as_ref().map_or("no".to_string(), |t| format!("{:.2}s", t.len() as f64 / 16000.0)),
    );
    if let Ok(dir) = std::env::var("NATIVE_AUDIO_OUT") {
        std::fs::write(format!("{dir}/{name}-full.wav"), wav16(&to_i16(&rec.pcm))).unwrap();
        if let Some(t) = tr {
            std::fs::write(format!("{dir}/{name}-trimmed.wav"), wav16(&to_i16(&t))).unwrap();
        }
    }
}

/// How quiet a voice may get before the detector misses it, as it is and made louder first.
/// NATIVE_AUDIO_CLIPS=<48k mono s16le,...>
/// NEAR_CLIPS=<folder of 48k mono s16le *.raw>: writes beside each what the live text hears (.near) and the recording (.rec).
#[test]
#[ignore]
fn what_the_live_text_hears() {
    let Ok(dir) = std::env::var("NEAR_CLIPS") else { return };
    for f in std::fs::read_dir(dir).unwrap().flatten().map(|f| f.path()).filter(|f| f.extension().is_some_and(|e| e == "raw")) {
        let raw: Vec<f32> = std::fs::read(&f).unwrap().chunks_exact(2).map(|c| i16::from_le_bytes([c[0], c[1]]) as f32 / 32768.0).collect();
        let (heard, h) = { let h: Arc<Mutex<Vec<u8>>> = Arc::default(); (h.clone(), h) };
        let sink: Sink = Box::new(move |e| if let Event::Pcm(p) = e { h.lock().unwrap().extend(base64::engine::general_purpose::STANDARD.decode(p).unwrap()) });
        let opts = StartOpts { device: None, auto_gain: true, boost_db: None, boosts: Default::default(), auto_stop: false, silence_ms: None, max_ms: None, live: true };
        let mut p = Proc::new(sink, 48000, opts, None, None);
        raw.chunks(480).for_each(|c| p.feed(c));
        let rec: Vec<u8> = to_i16(&p.finish().pcm).iter().flat_map(|v| v.to_le_bytes()).collect();
        std::fs::write(f.with_extension("near"), &*heard.lock().unwrap()).unwrap();
        std::fs::write(f.with_extension("rec"), rec).unwrap();
    }
}

#[test]
fn the_live_text_does_not_hear_the_wind() {
    let tone = |hz: f32, loud: f32| (0..48_000).map(|i| (i as f32 * hz * 2.0 * PI / 48_000.0).sin() * loud).collect::<Vec<f32>>();
    let rms = |v: &[f32]| (v.iter().map(|x| x * x).sum::<f32>() / v.len() as f32).sqrt();
    let heard = |raw: &[f32]| { let mut near = Near::new(48_000, None); let out: Vec<f32> = raw.chunks(480).flat_map(|c| near.run(c)).collect(); rms(&out[4_000..]) };
    // Sixty swings a second, twenty times as loud as the voice: less is left of them than of the voice.
    let (wind, voice) = (tone(60.0, 0.8), tone(1_000.0, 0.04));
    assert!(heard(&voice) > rms(&voice) * 0.9, "{}", heard(&voice));
    assert!(heard(&wind) < rms(&voice) * 0.1, "{}", heard(&wind));
}

#[test]
#[ignore]
fn native_audio_quiet_voices() {
    let model = concat!(env!("CARGO_MANIFEST_DIR"), "/../public/silero_vad_v5.onnx");
    for path in std::env::var("NATIVE_AUDIO_CLIPS").unwrap().split(',') {
        let clip: Vec<f32> = std::fs::read(path).unwrap().chunks_exact(2).map(|c| i16::from_le_bytes([c[0], c[1]]) as f32 / 32768.0).collect();
        for (down, room) in [(0.0, -70.0), (-20.0, -70.0), (-30.0, -70.0), (-40.0, -75.0), (-45.0, -80.0), (0.0, -45.0), (-10.0, -45.0), (-20.0, -45.0)] {
            let (g, r) = (10f32.powf(down / 20.0), 10f32.powf(room / 20.0) * 1.732);
            let mut seed = 7u32;
            let raw: Vec<f32> = clip.iter().map(|x| {
                seed = seed.wrapping_mul(1664525).wrapping_add(1013904223);
                x * g + (seed as f32 / u32::MAX as f32 * 2.0 - 1.0) * r
            }).collect();
            let heard_with = |boost_db: Option<f32>, auto_gain: bool| {
                let opts = StartOpts { device: None, auto_gain, boost_db, boosts: Default::default(), auto_stop: false, silence_ms: None, max_ms: None, live: false };
                let mut p = Proc::new(Box::new(|_| {}), 48000, opts, None, vad(model, 0.7, 0.1));
                raw.chunks(480).for_each(|c| p.feed(c));
                p.finish()
            };
            let show = |r: &Recorded| format!("{:>5}ms", r.trim_ranges.iter().map(|(a, b)| (b - a) / 16).sum::<usize>());
            let (plain, auto) = (heard_with(None, false), heard_with(None, true));
            let known: Vec<Recorded> = [12.0, 18.0, 24.0].iter().map(|d| heard_with(Some(*d), true)).collect();
            if let Ok(dir) = std::env::var("NATIVE_AUDIO_OUT") {
                let name = std::path::Path::new(path).file_stem().unwrap().to_string_lossy().into_owned();
                for (how, r) in ["plain", "auto", "12", "18", "24"].iter().zip([&plain, &auto].into_iter().chain(&known)) {
                    std::fs::write(format!("{dir}/{name}_{down}_{room}_{how}.wav"), wav16(&to_i16(&r.pcm))).unwrap();
                }
            }
            let known: Vec<String> = known.iter().map(show).collect();
            println!("{down:>4} dB, room {room} dB: as it is {} auto {} at most 12/18/24 dB {} | {:?}", show(&plain), show(&auto), known.join(" "), auto.info.heard);
        }
    }
}

/// Somebody who talks for half a minute and only takes breath is not finished; three quiet seconds are the end.
#[test]
fn only_the_pause_that_was_chosen_ends_it() {
    let mut p = Pause::new(3000);
    let mut say = |voice: bool, ms: u32| (0..ms / 10).position(|_| p.over(voice, 10.0));
    assert_eq!(say(false, 5000), None, "nobody has spoken yet");
    assert_eq!(say(true, 300), None);
    assert_eq!(say(false, 5000), None, "a knock is nobody speaking");
    for _ in 0..12 {
        assert_eq!(say(true, 2500), None);
        assert_eq!(say(false, 2500), None, "a breath, or a thought");
    }
    assert_eq!(say(true, 30_000), None);
    assert_eq!(say(false, 100), None, "a gap after 20 seconds in one go");
    assert_eq!(say(true, 1000), None);
    assert_eq!(say(false, 4000), Some(274));
}

/// With recordings, by hand: how often somebody is cut off, and how long after the last word it ends.
/// PAUSE_DOWN=-15 PAUSE_ROOM=-50 PAUSE_CLIPS=<folder of 16k mono wav> cargo test pauses_with_recordings -- --ignored --nocapture
#[test]
#[ignore]
fn pauses_with_recordings() {
    let model = concat!(env!("CARGO_MANIFEST_DIR"), "/../public/silero_vad_v5.onnx");
    let mut files: Vec<_> = std::fs::read_dir(std::env::var("PAUSE_CLIPS").unwrap()).unwrap().map(|f| f.unwrap().path()).filter(|p| p.extension().is_some_and(|e| e == "wav")).collect();
    files.sort();
    let clips: Vec<Vec<f32>> = files.iter().map(|p| {
        let all = wav_samples(p);
        // Without the quiet at both ends: the pauses are put in below.
        let v = vad(model, 0.25, 0.1).unwrap();
        let (mut a, mut z) = (all.len(), 0);
        let mut take = || while let Some(s) = v.front() {
            (a, z) = (a.min(s.start() as usize), z.max((s.start() + s.n()) as usize));
            v.pop();
        };
        all.chunks(512).for_each(|c| { v.accept_waveform(c); take(); });
        v.flush();
        take();
        all[a.min(z)..z.min(all.len())].to_vec()
    }).collect();
    let set = |k: &str, or: f32| std::env::var(k).map_or(or, |v| v.parse().unwrap());
    let (down, room) = (set("PAUSE_DOWN", 0.0), set("PAUSE_ROOM", -65.0));
    for (wanted, gap_ms) in [(1500u32, 0usize), (1500, 900), (2500, 1800), (3000, 2200)] {
        let (mut before, mut cut, mut never, mut late, mut runs) = (0, 0, 0, Vec::new(), 0);
        for group in clips.chunks(4).take(6) {
            let g = 10f32.powf(down / 20.0);
            let mut raw = vec![0.0f32; SR / 2];
            for (i, c) in group.iter().enumerate() {
                if i > 0 { raw.extend(std::iter::repeat_n(0.0, gap_ms * SR / 1000)); }
                raw.extend(c.iter().map(|x| x * g));
            }
            let end = raw.len();
            raw.extend(std::iter::repeat_n(0.0, 6 * SR));
            let (mut seed, r) = (7u32, 10f32.powf(room / 20.0) * 1.732);
            raw.iter_mut().for_each(|x| {
                seed = seed.wrapping_mul(1664525).wrapping_add(1013904223);
                *x += (seed as f32 / u32::MAX as f32 * 2.0 - 1.0) * r;
            });
            let stopped = Arc::new(AtomicBool::new(false));
            let s = stopped.clone();
            let opts = StartOpts { device: None, auto_gain: true, boost_db: Some(15.0), boosts: Default::default(), auto_stop: true, silence_ms: Some(wanted), max_ms: None, live: false };
            let mut p = Proc::new(Box::new(move |e| if matches!(e, Event::Stop(_)) { s.store(true, Ordering::SeqCst) }), SR, opts, Ears::new(model), None);
            let at = raw.chunks(160).position(|c| { p.feed(c); stopped.load(Ordering::SeqCst) }).map(|i| i * 160);
            runs += 1;
            // The detector left to count the pause itself, as it was until 1.0.132.
            let v = vad(model, (wanted - 100) as f32 / 1000.0, 0.4).unwrap();
            let alone = raw.chunks(160).position(|c| { v.accept_waveform(c); let e = v.front().is_some() && !v.detected(); while v.front().is_some() { v.pop(); } e });
            before += usize::from(alone.is_some_and(|i| i * 160 < end));
            match at {
                None => never += 1,
                Some(at) if at < end => cut += 1,
                Some(at) => late.push((at - end) / 16),
            }
        }
        late.sort();
        println!("voice {down:>4} dB room {room} dB | asked {wanted} ms, pauses of {gap_ms:>4} ms: cut off {before:>2} before, {cut:>2} now of {runs}, never {never}, ends after {:?} ms (half), {:?} (last)", late.get(late.len() / 2), late.last());
    }
}

/// By hand, what a laptop does to a voice: six dictations of four sentences each, asked to end after 3 s.
/// PAUSE_CASE=trails|knock|gate|echo|typing|tv|loudroom|nobody PAUSE_CLIPS=<folder of 16k mono wav>
#[test]
#[ignore]
fn pauses_by_microphone() {
    let model = concat!(env!("CARGO_MANIFEST_DIR"), "/../public/silero_vad_v5.onnx");
    let mut files: Vec<_> = std::fs::read_dir(std::env::var("PAUSE_CLIPS").unwrap()).unwrap().map(|f| f.unwrap().path()).filter(|p| p.extension().is_some_and(|e| e == "wav")).collect();
    files.sort();
    let level = |c: &[f32]| 10.0 * (c.iter().map(|x| x * x).sum::<f32>() / c.len().max(1) as f32).max(1e-12).log10();
    let clips: Vec<Vec<f32>> = files.iter().take(24).map(|p| {
        let all = wav_samples(p);
        let v = vad(model, 0.25, 0.1).unwrap();
        let (mut a, mut z) = (all.len(), 0);
        let mut take = || while let Some(s) = v.front() { (a, z) = (a.min(s.start() as usize), z.max((s.start() + s.n()) as usize)); v.pop(); };
        all.chunks(512).for_each(|c| { v.accept_waveform(c); take(); });
        v.flush(); take();
        let c = all[a.min(z)..z.min(all.len())].to_vec();
        let g = 10f32.powf((-25.0 - level(&c)) / 20.0);
        c.iter().map(|x| x * g).collect()
    }).collect();
    let wanted = 3000u32;
    // Voice and room in dBFS (mean), as a microphone gives them: a good one, laptops, and laptops in a loud room.
    let case = std::env::var("PAUSE_CASE").unwrap_or_default();
    for (voice, room) in if case == "loudroom" { [(-35.0f32, -45.0f32), (-45.0, -53.0), (-50.0, -56.0)] } else { [(-35.0f32, -60.0f32), (-50.0, -70.0), (-55.0, -70.0)] } {
        let mut line = format!("{case:<8} voice {voice:>4} room {room:>4}:");
        for ear in ["new", "known"] {
            let (mut cut, mut never, mut late, mut runs, mut heard) = (0, 0, Vec::new(), 0, 0);
            for group in clips.chunks(4) {
                let g = 10f32.powf((voice + 25.0) / 20.0);
                let mut raw = vec![0.0f32; SR / 2];
                for (i, c) in group.iter().enumerate() {
                    if i > 0 { raw.extend(std::iter::repeat_n(0.0, 1200 * SR / 1000)); }
                    let n = c.len() as f32;
                    raw.extend(c.iter().enumerate().map(|(k, x)| x * g * match case.as_str() {
                        "trails" => 10f32.powf(-20.0 * k as f32 / n / 20.0),
                        "louder" if i == 0 => 10.0,
                        _ => 1.0,
                    }));
                    if case == "knock" { let at = raw.len() - c.len() / 2; (0..400).for_each(|k| raw[at + k] += 0.9 * (-(k as f32) / 90.0).exp() * if k % 9 < 5 { 1.0 } else { -1.0 }); }
                }
                if case == "nobody" { raw = vec![0.0; 10 * SR]; }
                let end = raw.len();
                raw.extend(std::iter::repeat_n(0.0, 7 * SR));
                if case == "echo" {
                    // A bare room, half a metre and more away: four bounces a hundredth of a second, gone in 0.6 s.
                    let mut seed = 3u32;
                    let taps: Vec<(usize, f32)> = (0..50).map(|k| { seed = seed.wrapping_mul(1664525).wrapping_add(1013904223); let d = 160 + k * 190 + (seed % 190) as usize; (d, 0.6 * 10f32.powf(-3.0 * d as f32 / (0.6 * SR as f32)) * if seed & 64 == 0 { 1.0 } else { -1.0 }) }).collect();
                    let dry = raw.clone();
                    for (d, a) in taps { for k in d..raw.len() { raw[k] += dry[k - d] * a; } }
                }
                if case == "typing" {
                    // Six keys a second, close to the microphone, all the time.
                    let a = 10f32.powf((voice + 12.0) / 20.0);
                    for at in (0..raw.len() - 500).step_by(SR / 6) { (0..300).for_each(|k| raw[at + (at / 7) % 190 + k] += a * (-(k as f32) / 60.0).exp() * if (k * 7 + at) % 11 < 5 { 1.0 } else { -1.0 }); }
                }
                if case == "tv" {
                    // Somebody else talks all the time, 18 dB softer.
                    let other: Vec<f32> = clips.iter().rev().flatten().copied().collect();
                    let a = g * 10f32.powf(-18.0 / 20.0);
                    raw.iter_mut().zip(other.iter().cycle()).for_each(|(x, o)| *x += o * a);
                }
                // A fan: more below than above.
                let (mut seed, mut low) = (7u32, 0.0f32);
                let mut noise: Vec<f32> = (0..raw.len()).map(|_| {
                    seed = seed.wrapping_mul(1664525).wrapping_add(1013904223);
                    let w = seed as f32 / u32::MAX as f32 * 2.0 - 1.0;
                    low += (w - low) * 0.12;
                    low + w * 0.12
                }).collect();
                let n = 10f32.powf((room - level(&noise)) / 20.0);
                noise.iter_mut().for_each(|x| *x *= n);
                raw.iter_mut().zip(&noise).for_each(|(x, n)| *x += n);
                if case == "gate" {
                    // What Windows does to the noise of a weak microphone: whatever is not much louder than the room is gone.
                    let from = 10f32.powf((room + 14.0) / 20.0);
                    raw.chunks_mut(320).for_each(|c| { let r = (c.iter().map(|x| x * x).sum::<f32>() / c.len() as f32).sqrt(); if r < from { c.iter_mut().for_each(|x| *x *= 0.02); } });
                }
                runs += 1;
                let (stopped, why) = (Arc::new(AtomicBool::new(false)), Arc::new(Mutex::new("")));
                let (s, w) = (stopped.clone(), why.clone());
                let known = (ear == "known").then_some((-25.0 - voice).clamp(0.0, 24.0));
                let opts = StartOpts { device: None, auto_gain: true, boost_db: known, boosts: Default::default(), auto_stop: true, silence_ms: Some(wanted), max_ms: None, live: false };
                let mut p = Proc::new(Box::new(move |e| if let Event::Stop(r) = e { *w.lock().unwrap() = r; s.store(true, Ordering::SeqCst) }), SR, opts, Ears::new(model), None);
                let at = raw.chunks(160).position(|c| { p.feed(c); stopped.load(Ordering::SeqCst) }).map(|i| i * 160);
                if case == "nobody" { heard += usize::from(p.pause.spoken); }
                match at { None => never += 1, Some(at) if at < end => cut += 1, Some(at) => late.push((at - end) / 16) }
            }
            late.sort();
            if case == "nobody" { line += &format!("  {ear}: takes the room for a voice {heard}/{runs}"); continue; }
            line += &format!("  {ear} {cut}/{runs}{}", if never > 0 { format!(" never {never}") } else { late.get(late.len() / 2).map_or(String::new(), |l| format!(" ({:.1}s)", *l as f32 / 1000.0)) });
        }
        println!("{line}");
    }
}

/// Louder is taller, with a boost as well: 16 dB more draw what a voice 16 dB louder draws.
#[test]
fn the_bars_follow_the_loudness() {
    let tall = |level: f32, boost_db: f32| {
        let (mut m, mut seed) = (Meter::new(), 7u32);
        let a = 10f32.powf(level / 20.0) * 1.732;
        (0..FFT_N * 4).for_each(|_| {
            seed = seed.wrapping_mul(1664525).wrapping_add(1013904223);
            m.push((seed as f32 / u32::MAX as f32 * 2.0 - 1.0) * a);
        });
        m.bars(boost_db).iter().sum::<f32>() / BAR_COUNT as f32
    };
    assert!((tall(-66.0, 16.0) - tall(-50.0, 0.0)).abs() < 0.03);
    assert!(tall(-66.0, 16.0) + 0.2 < tall(-46.0, 16.0), "{} {}", tall(-66.0, 16.0), tall(-46.0, 16.0));
}

/// Lists the inputs and what each would be recorded as. Opens no stream.
#[test]
#[ignore]
fn native_audio_devices() {
    for d in cpal::default_host().input_devices().unwrap() {
        let n = device_name(&d);
        let c = d.default_input_config().map(|c| format!("{}Hz x{} {:?}", c.sample_rate(), c.channels(), c.sample_format()));
        println!("input: {n:?} virtual={} built_in={} {c:?}", is_virtual(&n), is_built_in(&n));
    }
    let (d, from) = pick_device(None).unwrap();
    println!("default pick: {:?} (fallback from {from:?})", device_name(&d));
}

#[test]
#[ignore]
fn native_audio_clip() {
    run("normal", 1.0, true);
    run("quiet-20dB", 0.1, true);
    run("hot+12dB", 4.0, true);
    run("normal-noboost", 1.0, false);
}
