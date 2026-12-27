//! Native microphone capture for dictation: the job of the overlay's Web Audio graph
//! (src/services/audioRecorder.ts + silenceTrim.ts), done in the app's own process.
//!
//! Why: in the web view this needed onnxruntime-web (a 13.5MB WebAssembly engine) for Silero,
//! a MediaRecorder, three AudioContexts and their render threads, all of which kept the overlay's
//! WebKit process at 150-250MB between dictations. Here the same Silero v5 model runs through
//! sherpa-onnx (already linked for speech recognition): measured 55ms to load, 0.3% of one core
//! while listening, against 240ms and 1.2% in the web view.
//!
//! Every number below is the web recorder's, so the audio and the decisions stay the same:
//! - the adaptive "Boost quiet mic" gain (loudest recent peak -> 0.7, 0.25x..2.5x, every 50ms,
//!   down fast / up slowly) and the limiter after it (-6dBFS, ratio 20, 3ms / 250ms);
//! - the level bars (1024-point spectrum, Blackman window, smoothing 0.3, -100..-30dB, 5 bands
//!   over the first 96 bins, with the boost added in dB), on the 200Hz high-passed signal;
//! - Silero, minimum speech 0.4s, pause length from Settings, 8s no-speech (how it listens for the
//!   end is our own: see `Ears`);
//! - the silence trim (pause > 0.7s shortened to 0.25s, 0.25s padding, an energy veto that
//!   keeps anything clearly louder than the room, only when it removes at least 1s).
//! The recording is 16 kHz mono WAV, which is what every speech engine here decodes to anyway.
use std::f32::consts::PI;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::mpsc::{self, Receiver, RecvTimeoutError, SyncSender};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use base64::Engine as _;
use cpal::traits::{DeviceTrait, HostTrait, StreamTrait};
use serde::{Deserialize, Serialize};
use sherpa_onnx::{LinearResampler, SileroVadModelConfig, VadModelConfig, VoiceActivityDetector};
use tauri::{Emitter, Manager};

use crate::pause::{Ears, Pause};

use crate::computer_sound::TAP_NAME;
use crate::mic_level::{db, Heard, Pieces, PIECE};

pub(crate) const SR: usize = 16000;
/// As much louder as "Boost" makes a microphone nothing is known about yet: 8 dB.
const MIC_BOOST_GAIN: f32 = 2.5;
/// And never more than this: 24 dB.
const MIC_BOOST_MOST: f32 = 15.85;
const NO_SPEECH_MS: u64 = 8000;
const DEFAULT_SILENCE_MS: u32 = 1500;
const DEFAULT_MAX_MS: u32 = 600_000;
const BAR_COUNT: usize = 5;
const FFT_N: usize = 1024;
const PROC_FRAME: usize = 2048;
const LIVE_CHUNK: usize = SR / 10; // 100ms at 16 kHz // the web recorder's ScriptProcessor block: meter + stats rate

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct StartOpts {
    /// Microphone name from Settings; empty = the system default.
    device: Option<String>,
    auto_gain: bool,
    /// How much louder it may get, in dB: measured for this microphone, or set by hand.
    boost_db: Option<f32>,
    /// What each microphone was found to need, by name: only here is known which one it will be.
    #[serde(default)]
    boosts: std::collections::HashMap<String, f32>,
    auto_stop: bool,
    silence_ms: Option<u32>,
    max_ms: Option<u32>,
    /// Send 100ms PCM chunks to the overlay for live dictation.
    live: bool,
}

impl StartOpts {
    fn known_boost(&self) -> Option<f32> {
        self.boost_db.filter(|d| d.is_finite()).map(|d| 10f32.powf(d / 20.0).clamp(1.0, MIC_BOOST_MOST))
    }
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct StartInfo {
    device: String,
    /// A Mac's built-in microphone (recorded raw, as the web recorder does too).
    built_in: bool,
    /// The system default was a loopback device; `device` was used instead.
    fallback_from: Option<String>,
}

#[derive(Serialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct StopInfo {
    voiced_ms: f64,
    had_speech: bool,
    loud_ms: f64,
    heard_ms: f64,
    peak: f32,
    boost_min: f32,
    no_signal: bool,
    bytes: usize,
    trimmed: bool,
    #[serde(flatten)]
    heard: Heard,
}

// --- device choice -------------------------------------------------------------------------

fn is_virtual(name: &str) -> bool {
    const V: [&str; 17] = [
        "blackhole", "soundflower", "loopback", "zoomaudiodevice", "zoom audio", "background music",
        "vb-cable", "vb-audio", "cable output", "voicemeeter", "ishowu", "screenflick", "camtasia",
        "obs virtual", "virtual desktop audio", "teams audio", "webex audio",
    ];
    let n = name.to_lowercase();
    V.iter().any(|v| n.contains(v))
}

fn is_built_in(name: &str) -> bool {
    let n = name.trim().to_lowercase();
    let n = n.strip_prefix("default - ").unwrap_or(&n);
    (n.starts_with("macbook") || n.starts_with("imac") || n.starts_with("built-in")) && !is_virtual(&n)
}

fn device_name(d: &cpal::Device) -> String {
    d.description().map(|x| x.name().to_string()).unwrap_or_default()
}

/// The device to record from, and the loopback default it replaced, if any.
fn pick_device(wanted: Option<&str>) -> Result<(cpal::Device, Option<String>), String> {
    let host = cpal::default_host();
    let inputs: Vec<cpal::Device> = host.input_devices().map(|i| i.filter(|d| !device_name(d).starts_with(TAP_NAME)).collect()).unwrap_or_default();
    if let Some(w) = wanted.map(|w| w.trim().trim_start_matches("Default - ")).filter(|w| !w.is_empty()) {
        if let Some(d) = inputs.iter().find(|d| device_name(d) == w) {
            return Ok((d.clone(), None));
        }
        crate::diag::log("audio", "chosen microphone not found: using the system default");
    }
    let default = host.default_input_device().ok_or("No microphone found. Please connect a microphone.")?;
    let name = device_name(&default);
    if wanted.map_or(true, |w| w.is_empty()) && is_virtual(&name) {
        let real = inputs
            .iter()
            .filter(|d| !is_virtual(&device_name(d)))
            .find(|d| {
                let n = device_name(d).to_lowercase();
                n.contains("macbook") || n.contains("built-in") || n.contains("internal")
            })
            .or_else(|| inputs.iter().find(|d| !is_virtual(&device_name(d))));
        if let Some(r) = real {
            return Ok((r.clone(), Some(name)));
        }
    }
    Ok((default, None))
}

// --- signal pieces --------------------------------------------------------------------------

/// RBJ biquad high-pass (the analysis path's 200Hz, Q 0.707 filter).
struct HighPass {
    b0: f32, b1: f32, b2: f32, a1: f32, a2: f32,
    x1: f32, x2: f32, y1: f32, y2: f32,
}
impl HighPass {
    fn new(rate: f32, f0: f32, q: f32) -> Self {
        let w = 2.0 * PI * f0 / rate;
        let (sw, cw) = w.sin_cos();
        let alpha = sw / (2.0 * q);
        let a0 = 1.0 + alpha;
        Self {
            b0: (1.0 + cw) / 2.0 / a0,
            b1: -(1.0 + cw) / a0,
            b2: (1.0 + cw) / 2.0 / a0,
            a1: -2.0 * cw / a0,
            a2: (1.0 - alpha) / a0,
            x1: 0.0, x2: 0.0, y1: 0.0, y2: 0.0,
        }
    }
    fn run(&mut self, x: f32) -> f32 {
        let y = self.b0 * x + self.b1 * self.x1 + self.b2 * self.x2 - self.a1 * self.y1 - self.a2 * self.y2;
        self.x2 = self.x1;
        self.x1 = x;
        self.y2 = self.y1;
        self.y1 = y;
        y
    }
}

/// In-place radix-2 FFT (N a power of two).
fn fft(re: &mut [f32], im: &mut [f32]) {
    let n = re.len();
    let mut j = 0;
    for i in 1..n {
        let mut bit = n >> 1;
        while j & bit != 0 {
            j ^= bit;
            bit >>= 1;
        }
        j |= bit;
        if i < j {
            re.swap(i, j);
            im.swap(i, j);
        }
    }
    let mut len = 2;
    while len <= n {
        let ang = -2.0 * PI / len as f32;
        let (ws, wc) = ang.sin_cos();
        for start in (0..n).step_by(len) {
            let (mut cr, mut ci) = (1.0f32, 0.0f32);
            for k in 0..len / 2 {
                let (a, b) = (start + k, start + k + len / 2);
                let tr = re[b] * cr - im[b] * ci;
                let ti = re[b] * ci + im[b] * cr;
                re[b] = re[a] - tr;
                im[b] = im[a] - ti;
                re[a] += tr;
                im[a] += ti;
                let nr = cr * wc - ci * ws;
                ci = cr * ws + ci * wc;
                cr = nr;
            }
        }
        len <<= 1;
    }
}

/// The Web Audio AnalyserNode's getByteFrequencyData, for the bars.
struct Meter {
    ring: Vec<f32>,
    pos: usize,
    window: Vec<f32>,
    smooth: Vec<f32>,
}
impl Meter {
    fn new() -> Self {
        let window = (0..FFT_N)
            .map(|i| {
                let x = i as f32 / FFT_N as f32;
                0.42 - 0.5 * (2.0 * PI * x).cos() + 0.08 * (4.0 * PI * x).cos()
            })
            .collect();
        Self { ring: vec![0.0; FFT_N], pos: 0, window, smooth: vec![0.0; FFT_N / 2] }
    }
    fn push(&mut self, x: f32) {
        self.ring[self.pos] = x;
        self.pos = (self.pos + 1) % FFT_N;
    }
    /// `boost_db`: what the recording is made louder by. It is added in dB, as loudness is: multiplied with
    /// the height, as it was, a boost of 16 dB drew a whisper as tall as a shout.
    fn bars(&mut self, boost_db: f32) -> [f32; BAR_COUNT] {
        let mut re: Vec<f32> = (0..FFT_N).map(|i| self.ring[(self.pos + i) % FFT_N] * self.window[i]).collect();
        let mut im = vec![0.0; FFT_N];
        fft(&mut re, &mut im);
        let mut bytes = [0u8; 96];
        for k in 0..FFT_N / 2 {
            let mag = (re[k] * re[k] + im[k] * im[k]).sqrt() / FFT_N as f32;
            self.smooth[k] = 0.3 * self.smooth[k] + 0.7 * mag;
            if k < 96 {
                let db = 20.0 * self.smooth[k].max(1e-12).log10();
                bytes[k] = (255.0 / 70.0 * (db + boost_db + 100.0)).clamp(0.0, 255.0) as u8;
            }
        }
        let per = 96 / BAR_COUNT;
        let mut out = [0.0; BAR_COUNT];
        for (b, o) in out.iter_mut().enumerate() {
            let sum: f32 = bytes[b * per..(b + 1) * per].iter().map(|&v| v as f32).sum();
            *o = (sum / per as f32 / 255.0 * 1.7).min(1.0);
        }
        out
    }
}

/// The boost graph: adaptive gain, then a limiter.
pub(crate) struct Boost {
    rate: f32,
    most: f32,
    gain: f32,
    target: f32,
    coef: f32,
    held: f32,
    tick_peak: f32,
    tick_left: usize,
    min: f32,
    env: f32,
    att: f32,
    rel: f32,
}
impl Boost {
    /// `known`: what this microphone needs, so it is right from the first word on. Otherwise it is
    /// found out while somebody speaks.
    pub(crate) fn new(rate: f32, known: Option<f32>) -> Self {
        let from = known.unwrap_or(1.0);
        Self {
            rate,
            most: known.unwrap_or(MIC_BOOST_GAIN).max(1.0),
            gain: from,
            target: from,
            coef: 0.0,
            held: 0.0,
            tick_peak: 0.0,
            tick_left: (rate / 20.0) as usize,
            min: known.unwrap_or(MIC_BOOST_GAIN),
            env: 0.0,
            att: 1.0 - (-1.0 / (0.003 * rate)).exp(),
            rel: 1.0 - (-1.0 / (0.25 * rate)).exp(),
        }
    }
    pub(crate) fn run(&mut self, x: f32) -> f32 {
        self.tick_peak = self.tick_peak.max(x.abs());
        self.tick_left -= 1;
        if self.tick_left == 0 {
            self.tick_left = (self.rate / 20.0) as usize;
            self.held = self.tick_peak.max(self.held * 0.97);
            self.tick_peak = 0.0;
            if self.held >= 0.008 {
                let target = (0.7 / self.held).clamp(0.25, self.most);
                let tc = if target < self.gain { 0.01 } else { 0.4 };
                self.coef = 1.0 - (-1.0 / (tc * self.rate)).exp();
                self.target = target;
                self.min = self.min.min(target);
            }
        }
        self.gain += (self.target - self.gain) * self.coef;
        let y = x * self.gain;
        // Limiter: hard knee at -6dBFS, ratio 20.
        let a = y.abs();
        self.env += (a - self.env) * if a > self.env { self.att } else { self.rel };
        const THR: f32 = 0.501;
        let g = if self.env > THR { THR * (self.env / THR).powf(1.0 / 20.0) / self.env } else { 1.0 };
        (y * g).clamp(-1.0, 1.0)
    }
}

fn vad(model: &str, min_silence_s: f32, min_speech_s: f32) -> Option<VoiceActivityDetector> {
    vad_at(model, min_silence_s, min_speech_s, 0.35)
}

pub(crate) fn vad_at(model: &str, min_silence_s: f32, min_speech_s: f32, threshold: f32) -> Option<VoiceActivityDetector> {
    let cfg = VadModelConfig {
        silero_vad: SileroVadModelConfig {
            model: Some(model.into()),
            threshold,
            min_silence_duration: min_silence_s,
            min_speech_duration: min_speech_s,
            window_size: 512,
            max_speech_duration: 20.0,
        },
        sample_rate: SR as i32,
        num_threads: 1,
        ..Default::default()
    };
    VoiceActivityDetector::create(&cfg, 30.0)
}

// --- one recording ---------------------------------------------------------------------------

enum Msg {
    Data(Vec<f32>),
    Gone(String),
}

struct Recorded {
    pcm: Vec<f32>,
    trim_ranges: Vec<(usize, usize)>,
    info: StopInfo,
}

/// Where the recorder's events go: the overlay in the app, a log in the tests.
#[derive(Serialize, Clone)]
#[serde(rename_all = "camelCase")]
struct Level {
    /// This moment: how loud, in dBFS, and whether it was too loud for the microphone.
    db: f32,
    /// The same with the boost: how tall the wave stands.
    loud: f32,
    cut: bool,
    bars: [f32; BAR_COUNT],
    // The running microphone summary, so a no-speech verdict can tell a dead mic from a
    // quiet user before the recording is stopped.
    peak: f32,
    heard_ms: f64,
    loud_ms: f64,
}

enum Event {
    Level(Level),
    Pcm(String),
    Stop(&'static str),
}
type Sink = Box<dyn FnMut(Event) + Send>;

/// The check in Settings only wants to know how loud it is, and when it is over.
fn check_sink(app: tauri::AppHandle, window: String) -> Sink {
    Box::new(move |e| {
        let _ = match e {
            Event::Level(l) => app.emit_to(&window, "mic-check-level", (l.db, l.cut)),
            Event::Pcm(_) => Ok(()),
            Event::Stop(r) => app.emit_to(&window, "mic-check-stop", r),
        };
    })
}

fn overlay_sink(app: tauri::AppHandle) -> Sink {
    Box::new(move |e| {
        let _ = match e {
            Event::Level(b) => app.emit_to("recording", "native-audio-level", b),
            Event::Pcm(p) => app.emit_to("recording", "native-audio-pcm", p),
            Event::Stop(r) => app.emit_to("recording", "native-audio-stop", r),
        };
    })
}

struct Proc {
    sink: Sink,
    rate: usize,
    opts: StartOpts,
    hp: HighPass,
    meter: Meter,
    boost: Option<Boost>,
    rs_rec: Option<LinearResampler>,
    rs_ear: Option<LinearResampler>,
    ears: Option<Ears>,
    vad_trim: Option<VoiceActivityDetector>,
    pcm: Vec<f32>,
    live_carry: Vec<f32>,
    trim_ranges: Vec<(usize, usize)>,
    pieces: Pieces,
    // stats on the high-passed raw signal, per PROC_FRAME block
    blk: usize,
    blk_sum: f32,
    blk_cut: usize,
    peak: f32,
    frames: u64,
    loud_ms: f64,
    // decisions
    elapsed: u64, // device samples
    pause: Pause,
    fired: bool,
    maxed: bool,
}

impl Proc {
    fn frame_ms(&self) -> f64 {
        PROC_FRAME as f64 * 1000.0 / self.rate as f64
    }

    fn fire(&mut self, reason: &'static str) {
        if self.fired {
            return;
        }
        self.fired = true;
        (self.sink)(Event::Stop(reason));
    }

    fn feed(&mut self, raw: &[f32]) {
        let mut rec = Vec::with_capacity(raw.len());
        let piece = self.rate * PIECE / SR;
        for &x in raw {
            // Analysis path: high-passed raw signal -> stats + bars.
            let h = self.hp.run(x);
            self.meter.push(h);
            self.pieces.push(x, h, piece);
            self.blk_sum += h * h;
            self.blk_cut += usize::from(x.abs() >= 0.985);
            self.peak = self.peak.max(h.abs());
            self.blk += 1;
            if self.blk == PROC_FRAME {
                self.frames += 1;
                let rms = (self.blk_sum / PROC_FRAME as f32).sqrt();
                let fm = self.frame_ms();
                if self.frames as f64 * fm > 1200.0 && rms > 0.01 {
                    self.loud_ms += fm;
                }
                self.blk = 0;
                self.blk_sum = 0.0;
                // The boost this microphone is known to need, whole: held back for a loud voice, as it is in
                // the recording, it would draw a loud voice no taller than a soft one.
                let gain = match self.boost.as_ref() {
                    Some(b) if self.opts.auto_gain => self.opts.known_boost().unwrap_or(b.target.max(1.0)),
                    _ => 1.0,
                };
                let boost_db = 20.0 * gain.log10();
                let bars = self.meter.bars(boost_db);
                let cut = std::mem::take(&mut self.blk_cut) >= 3;
                let lvl = Level { db: db(rms * rms), loud: db(rms * rms) + boost_db, cut, bars, peak: self.peak, heard_ms: self.frames as f64 * fm, loud_ms: self.loud_ms };
                (self.sink)(Event::Level(lvl));
            }
            // Recorded path: boosted + limited when "Boost quiet mic" is on, raw otherwise.
            rec.push(match self.boost.as_mut() { Some(b) => b.run(x), None => x });
        }
        self.elapsed += raw.len() as u64;

        let rec16 = match &self.rs_rec { Some(r) => r.resample(&rec, false), None => rec };
        self.pcm.extend_from_slice(&rec16);

        if let Some(v) = &self.vad_trim {
            v.accept_waveform(&rec16);
            while let Some(s) = v.front() {
                self.trim_ranges.push((s.start() as usize, (s.start() + s.n()) as usize));
                v.pop();
            }
        }

        if self.opts.live {
            self.live_carry.extend_from_slice(&rec16);
            // 100ms, not the web recorder's 200ms: the recogniser then sees each word up to
            // 100ms sooner (measured: every word of the test clip appeared 0.1s earlier), for
            // ~7ms of work per chunk.
            while self.live_carry.len() >= LIVE_CHUNK {
                let chunk: Vec<u8> = self.live_carry.drain(..LIVE_CHUNK)
                    .flat_map(|v| {
                        let v = v.clamp(-1.0, 1.0);
                        ((if v < 0.0 { v * 32768.0 } else { v * 32767.0 }) as i16).to_le_bytes()
                    })
                    .collect();
                let b64 = base64::engine::general_purpose::STANDARD.encode(chunk);
                (self.sink)(Event::Pcm(b64));
            }
        }

        let ms = self.elapsed * 1000 / self.rate as u64;
        if self.opts.auto_stop {
            let near = match &self.rs_ear { Some(r) => r.resample(raw, false), None => raw.to_vec() };
            if let Some(e) = &mut self.ears {
                let speaks = e.hear(&near);
                if self.pause.over(speaks, near.len() as f64 / 16.0) {
                    if !self.fired {
                        let (voice, room) = e.levels();
                        crate::diag::log("audio", &format!("a pause of {:.1}s ended it after {:.1}s: voice {voice} dB, room {room} dB", self.pause.wanted_ms / 1000.0, ms as f64 / 1000.0));
                    }
                    self.fire("silence");
                } else if !self.pause.spoken && ms >= NO_SPEECH_MS {
                    self.fire("nospeech");
                }
            }
        }
        let max = self.opts.max_ms.filter(|m| *m > 0).unwrap_or(DEFAULT_MAX_MS) as u64;
        if ms >= max && !self.maxed {
            self.maxed = true;
            (self.sink)(Event::Stop("maxed"));
        }
    }

    fn finish(mut self) -> Recorded {
        if let Some(r) = &self.rs_rec {
            let tail = r.resample(&[], true);
            self.pcm.extend_from_slice(&tail);
        }
        if let Some(v) = &self.vad_trim {
            v.flush();
            while let Some(s) = v.front() {
                self.trim_ranges.push((s.start() as usize, (s.start() + s.n()) as usize));
                v.pop();
            }
        }
        let fm = self.frame_ms();
        let boost_min = if self.opts.auto_gain { self.boost.as_ref().map_or(1.0, |b| b.min) } else { 1.0 };
        let info = StopInfo {
            voiced_ms: self.pause.voiced_ms,
            had_speech: self.pause.spoken,
            loud_ms: self.loud_ms.round(),
            heard_ms: (self.frames as f64 * fm).round(),
            peak: (self.peak * 1000.0).round() / 1000.0,
            boost_min: (boost_min * 100.0).round() / 100.0,
            no_signal: self.frames >= 20 && self.peak == 0.0,
            heard: self.pieces.heard(&self.trim_ranges),
            ..Default::default()
        };
        Recorded { pcm: self.pcm, trim_ranges: self.trim_ranges, info }
    }
}

// --- silence trim (silenceTrim.ts) ------------------------------------------------------------

const TRIM_FRAME: usize = 512;

/// The recording with its pauses shortened, or None when trimming would not clearly help.
fn trimmed(pcm: &[f32], vad_ranges: &[(usize, usize)]) -> Option<Vec<f32>> {
    let ms = |n: usize| n * 1000 / SR;
    if pcm.is_empty() {
        return None;
    }
    let frames = pcm.len().div_ceil(TRIM_FRAME);
    let rms: Vec<f32> = (0..frames)
        .map(|f| {
            let s = &pcm[f * TRIM_FRAME..((f + 1) * TRIM_FRAME).min(pcm.len())];
            (s.iter().map(|v| v * v).sum::<f32>() / s.len().max(1) as f32).sqrt()
        })
        .collect();
    let mut sorted = rms.clone();
    sorted.sort_by(|a, b| a.partial_cmp(b).unwrap_or(std::cmp::Ordering::Equal));
    let floor = sorted[frames / 10];
    let loud = (floor * 2.5).max(0.0015);
    let mut ranges: Vec<(usize, usize)> = vad_ranges.iter().map(|&(a, b)| (a.min(pcm.len()), b.min(pcm.len()))).collect();
    // Audible stretches Silero never started on (a whisper) are kept too.
    let min_run = (150 * SR / 1000).div_ceil(TRIM_FRAME);
    let mut run_start: Option<usize> = None;
    for f in 0..=frames {
        let is_loud = f < frames && rms[f] >= loud;
        match (is_loud, run_start) {
            (true, None) => run_start = Some(f),
            (false, Some(s)) => {
                if f - s >= min_run {
                    ranges.push((s * TRIM_FRAME, (f * TRIM_FRAME).min(pcm.len())));
                }
                run_start = None;
            }
            _ => {}
        }
    }
    if ranges.is_empty() {
        crate::diag::log("trim", &format!("no speech found in {}ms, sending the original", ms(pcm.len())));
        return None;
    }
    ranges.sort();
    let pad = 250 * SR / 1000;
    let mut merged: Vec<(usize, usize)> = Vec::new();
    for (a, b) in ranges {
        let (s, e) = (a.saturating_sub(pad), (b + pad).min(pcm.len()));
        match merged.last_mut() {
            Some(last) if s <= last.1 => last.1 = last.1.max(e),
            _ => merged.push((s, e)),
        }
    }
    let gap = 250 * SR / 1000;
    let kept: usize = merged.iter().map(|(a, b)| b - a).sum();
    let total = kept + gap * (merged.len() - 1);
    let removed = pcm.len().saturating_sub(total);
    if removed < SR {
        crate::diag::log("trim", &format!("little silence ({}ms), sending the original", ms(removed)));
        return None;
    }
    let mut out = Vec::with_capacity(total);
    for (i, (a, b)) in merged.iter().enumerate() {
        if i > 0 {
            out.extend(std::iter::repeat_n(0.0, gap));
        }
        out.extend_from_slice(&pcm[*a..*b]);
    }
    crate::diag::log("trim", &format!("{}ms -> {}ms ({} speech parts, native)", ms(pcm.len()), ms(total), merged.len()));
    Some(out)
}

fn to_i16(pcm: &[f32]) -> Vec<i16> {
    pcm.iter()
        .map(|v| {
            let v = v.clamp(-1.0, 1.0);
            (if v < 0.0 { v * 32768.0 } else { v * 32767.0 }) as i16
        })
        .collect()
}

fn wav16(pcm: &[i16]) -> Vec<u8> {
    let data = pcm.len() * 2;
    let mut w = Vec::with_capacity(44 + data);
    w.extend_from_slice(b"RIFF");
    w.extend_from_slice(&((36 + data) as u32).to_le_bytes());
    w.extend_from_slice(b"WAVEfmt ");
    w.extend_from_slice(&16u32.to_le_bytes());
    w.extend_from_slice(&1u16.to_le_bytes()); // PCM
    w.extend_from_slice(&1u16.to_le_bytes()); // mono
    w.extend_from_slice(&(SR as u32).to_le_bytes());
    w.extend_from_slice(&((SR * 2) as u32).to_le_bytes());
    w.extend_from_slice(&2u16.to_le_bytes());
    w.extend_from_slice(&16u16.to_le_bytes());
    w.extend_from_slice(b"data");
    w.extend_from_slice(&(data as u32).to_le_bytes());
    for v in pcm {
        w.extend_from_slice(&v.to_le_bytes());
    }
    w
}

// --- the session -------------------------------------------------------------------------------

struct Active {
    stop: Arc<AtomicBool>,
    capture: std::thread::JoinHandle<()>,
    process: std::thread::JoinHandle<Recorded>,
    /// Settings is checking the microphone, in this window; not a dictation.
    check: Option<String>,
}

static ACTIVE: Mutex<Option<Active>> = Mutex::new(None);
/// Whether the user dictates now (a check of the microphone in Settings is none).
pub fn dictating() -> bool {
    ACTIVE.lock().unwrap_or_else(|e| e.into_inner()).as_ref().is_some_and(|a| a.check.is_none())
}
/// The last recording's audio: full, and silence-trimmed when that helped.
static LAST: Mutex<Option<(Vec<i16>, Option<Vec<i16>>)>> = Mutex::new(None);

/// The Silero model as a file (sherpa loads from a path): the copy bundled with the web assets.
fn vad_model_path(app: &tauri::AppHandle) -> Result<String, String> {
    let dir = app.path().app_cache_dir().map_err(|e| e.to_string())?;
    let path = dir.join("silero_vad_v5.onnx");
    let bytes = app
        .asset_resolver()
        .get("silero_vad_v5.onnx".into())
        .map(|a| a.bytes)
        // An unknown path resolves to the app's index.html: only a real model counts.
        .filter(|b| b.len() > 1_000_000)
        .or_else(|| {
            // Dev builds load the pages from the dev server, so nothing is embedded.
            std::fs::read(concat!(env!("CARGO_MANIFEST_DIR"), "/../public/silero_vad_v5.onnx")).ok()
        })
        .ok_or("silero model missing")?;
    if std::fs::metadata(&path).map(|m| m.len() as usize).ok() != Some(bytes.len()) {
        std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
        std::fs::write(&path, &bytes).map_err(|e| e.to_string())?;
    }
    Ok(path.to_string_lossy().into_owned())
}

fn to_mono<T: Copy>(data: &[T], ch: usize, f: impl Fn(T) -> f32) -> Vec<f32> {
    if ch <= 1 {
        return data.iter().map(|&s| f(s)).collect();
    }
    data.chunks(ch).map(|c| c.iter().map(|&s| f(s)).sum::<f32>() / ch as f32).collect()
}

fn build_stream(device: &cpal::Device, tx: SyncSender<Msg>) -> Result<(cpal::Stream, usize), String> {
    let cfg = device.default_input_config().map_err(|e| format!("Could not access microphone: {e}"))?;
    let rate = cfg.sample_rate() as usize;
    let ch = cfg.channels() as usize;
    let fmt = cfg.sample_format();
    let config: cpal::StreamConfig = cfg.into();
    let etx = tx.clone();
    let err = move |e: cpal::Error| {
        if crate::computer_sound::passing(&e) {
            return;
        }
        let _ = etx.try_send(Msg::Gone(e.to_string()));
    };
    macro_rules! build {
        ($t:ty, $conv:expr) => {{
            let tx = tx.clone();
            device.build_input_stream::<$t, _, _>(
                config.clone(),
                move |data: &[$t], _| {
                    let _ = tx.try_send(Msg::Data(to_mono(data, ch, $conv)));
                },
                err,
                None,
            )
        }};
    }
    let stream = match fmt {
        cpal::SampleFormat::F32 => build!(f32, |s: f32| s),
        cpal::SampleFormat::I16 => build!(i16, |s: i16| s as f32 / 32768.0),
        cpal::SampleFormat::I32 => build!(i32, |s: i32| s as f32 / 2147483648.0),
        cpal::SampleFormat::U16 => build!(u16, |s: u16| (s as f32 - 32768.0) / 32768.0),
        other => return Err(format!("Unsupported microphone format {other:?}")),
    }
    .map_err(|e| {
        let m = e.to_string();
        if m.to_lowercase().contains("permission") {
            "Microphone permission denied. Enable it in System Settings → Privacy → Microphone.".to_string()
        } else {
            format!("Could not access microphone: {m}")
        }
    })?;
    stream.play().map_err(|e| format!("Could not access microphone: {e}"))?;
    Ok((stream, rate))
}

/// Debug builds only: the test machines (scripts/smoke) have no microphone, and everything after
/// it (engine, page, upload, paste) is what broke on Windows without anybody noticing.
fn fake_microphone() -> bool {
    cfg!(debug_assertions) && std::env::var_os("VT_FAKE_MICROPHONE").is_some()
}

/// A buzz at speaking pitch, coming and going like syllables, in 10 ms pieces.
/// VT_FAKE_MICROPHONE may also be a recording (48 kHz mono s16le): that is played instead, once.
fn play_test_tone(tx: &SyncSender<Msg>, stop: &AtomicBool) {
    let clip = std::env::var_os("VT_FAKE_MICROPHONE").and_then(|p| std::fs::read(p).ok());
    if let Some(clip) = clip {
        let mut pieces = clip.chunks_exact(2).map(|c| i16::from_le_bytes([c[0], c[1]]) as f32 / 32768.0);
        while !stop.load(Ordering::SeqCst) {
            let _ = tx.try_send(Msg::Data((0..480).map(|_| pieces.next().unwrap_or(0.0)).collect()));
            std::thread::sleep(Duration::from_millis(10));
        }
        return;
    }
    let mut n = 0u32;
    while !stop.load(Ordering::SeqCst) {
        let piece = (0..480)
            .map(|_| {
                n += 1;
                let t = n as f32 / 48_000.0;
                ((t * 140.0).fract() - 0.5) * 0.6 * (t * 4.0 * std::f32::consts::PI).sin().abs()
            })
            .collect();
        let _ = tx.try_send(Msg::Data(piece));
        std::thread::sleep(Duration::from_millis(10));
    }
}

fn stop_active() -> Option<Recorded> {
    let active = ACTIVE.lock().unwrap_or_else(|e| e.into_inner()).take()?;
    active.stop.store(true, Ordering::SeqCst);
    let _ = active.capture.join();
    active.process.join().ok()
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct InputDevice {
    name: String,
    built_in: bool,
    /// The one macOS / Windows records from when nothing is chosen.
    is_default: bool,
    /// A loopback device (BlackHole, Zoom audio, ...): records the computer's sound, not a voice.
    virtual_input: bool,
}

/// The connected microphones by name, for the picker in Settings. Opens no stream, so it
/// needs no microphone permission and shows no recording indicator.
#[tauri::command]
pub async fn native_audio_devices() -> Vec<InputDevice> {
    tauri::async_runtime::spawn_blocking(|| {
        let host = cpal::default_host();
        let default = host.default_input_device().map(|d| device_name(&d)).unwrap_or_default();
        let mut seen = std::collections::HashSet::new();
        host.input_devices()
            .map(|it| {
                it.map(|d| device_name(&d))
                    .filter(|n| !n.is_empty() && !n.starts_with(TAP_NAME) && seen.insert(n.clone()))
                    .map(|name| InputDevice {
                        built_in: is_built_in(&name),
                        is_default: name == default,
                        virtual_input: is_virtual(&name),
                        name,
                    })
                    .collect()
            })
            .unwrap_or_default()
    })
    .await
    .unwrap_or_default()
}

#[tauri::command]
pub async fn native_audio_start(app: tauri::AppHandle, opts: StartOpts) -> Result<StartInfo, String> {
    tauri::async_runtime::spawn_blocking(move || start(app, opts, None))
        .await
        .map_err(|e| e.to_string())?
}

/// `check`: the window that checks the microphone, instead of a dictation.
fn start(app: tauri::AppHandle, mut opts: StartOpts, check: Option<String>) -> Result<StartInfo, String> {
    // Never two at once. A dictation ends a check, and the check is told.
    let checked = ACTIVE.lock().unwrap_or_else(|e| e.into_inner()).as_ref().and_then(|a| a.check.clone());
    let _ = stop_active();
    if let Some(window) = checked {
        let _ = app.emit_to(&window, "mic-check-stop", "taken");
    }
    let model = vad_model_path(&app);
    let (device, name, fallback_from) = if fake_microphone() {
        (None, "Test tone".to_string(), None)
    } else {
        let (d, from) = pick_device(opts.device.as_deref())?;
        let name = device_name(&d);
        (Some(d), name, from)
    };
    opts.boost_db = opts.boost_db.or_else(|| opts.boosts.get(&name).copied());

    // The stream lives on its own thread (it is not Send on every platform) until `stop`.
    let stop = Arc::new(AtomicBool::new(false));
    let (tx, rx): (SyncSender<Msg>, Receiver<Msg>) = mpsc::sync_channel(512);
    let (ready_tx, ready_rx) = mpsc::channel::<Result<usize, String>>();
    let stop_c = stop.clone();
    let capture = std::thread::Builder::new()
        .name("native-audio-capture".into())
        .spawn(move || {
            let Some(device) = device else {
                let _ = ready_tx.send(Ok(48_000));
                return play_test_tone(&tx, &stop_c);
            };
            match build_stream(&device, tx) {
                Ok((stream, rate)) => {
                    let _ = ready_tx.send(Ok(rate));
                    while !stop_c.load(Ordering::SeqCst) {
                        std::thread::sleep(Duration::from_millis(20));
                    }
                    drop(stream);
                }
                Err(e) => {
                    let _ = ready_tx.send(Err(e));
                }
            }
        })
        .map_err(|e| e.to_string())?;
    let rate = match ready_rx.recv_timeout(Duration::from_secs(5)) {
        Ok(Ok(rate)) => rate,
        Ok(Err(e)) => {
            stop.store(true, Ordering::SeqCst);
            let _ = capture.join();
            return Err(e);
        }
        Err(_) => {
            stop.store(true, Ordering::SeqCst);
            return Err("Could not access microphone: it did not start".into());
        }
    };

    let (ears, vad_trim) = match &model {
        Ok(m) => (if opts.auto_stop { Ears::new(m) } else { None }, vad(m, 0.7, 0.1)),
        Err(e) => {
            crate::diag::log("audio", &format!("silero unavailable ({e}): no auto-stop, no trim"));
            (None, None)
        }
    };
    let boost = if opts.auto_gain { opts.boost_db.map_or("auto".to_string(), |d| format!("{d:.0} dB")) } else { "off".to_string() };
    let sink = || match &check {
        Some(window) => check_sink(app.clone(), window.clone()),
        None => overlay_sink(app.clone()),
    };
    let mut gone_sink = sink();
    let proc = Proc::new(sink(), rate, opts, ears, vad_trim);
    let stop_p = stop.clone();
    let process = std::thread::Builder::new()
        .name("native-audio-process".into())
        .spawn(move || {
            let mut p = proc;
            let mut gone = false;
            loop {
                match rx.recv_timeout(Duration::from_millis(50)) {
                    Ok(Msg::Data(d)) => p.feed(&d),
                    Ok(Msg::Gone(e)) => {
                        // Unplugged / switched off mid-recording: finish with what we have,
                        // like the web recorder's track 'ended' handler.
                        if !gone {
                            gone = true;
                            crate::diag::log("audio", &format!("microphone stream ended: {}", e.chars().take(60).collect::<String>()));
                            gone_sink(Event::Stop("maxed"));
                        }
                    }
                    Err(RecvTimeoutError::Timeout) => {}
                    Err(RecvTimeoutError::Disconnected) => break,
                }
                if stop_p.load(Ordering::SeqCst) {
                    while let Ok(Msg::Data(d)) = rx.try_recv() {
                        p.feed(&d);
                    }
                    break;
                }
            }
            p.finish()
        })
        .map_err(|e| e.to_string())?;

    *ACTIVE.lock().unwrap_or_else(|e| e.into_inner()) = Some(Active { stop, capture, process, check: check.clone() });
    crate::diag::log("audio", &format!("native capture {rate}Hz boost {boost}{}", if check.is_some() { " (check)" } else { "" }));
    Ok(StartInfo { built_in: is_built_in(&name), device: name, fallback_from })
}

impl Proc {
    fn new(
        sink: Sink,
        rate: usize,
        opts: StartOpts,
        ears: Option<Ears>,
        vad_trim: Option<VoiceActivityDetector>,
    ) -> Self {
    let pause = Pause::new(opts.silence_ms.filter(|s| *s >= 500).unwrap_or(DEFAULT_SILENCE_MS));
    Proc {
        sink,
        rate,
        hp: HighPass::new(rate as f32, 200.0, 0.707),
        meter: Meter::new(),
        boost: opts.auto_gain.then(|| Boost::new(rate as f32, opts.known_boost())),
        rs_rec: if rate == SR { None } else { LinearResampler::create(rate as i32, SR as i32) },
        rs_ear: if rate == SR || ears.is_none() { None } else { LinearResampler::create(rate as i32, SR as i32) },
        ears,
        vad_trim,
        pcm: Vec::with_capacity(SR * 30),
        live_carry: Vec::new(),
        trim_ranges: Vec::new(),
        pieces: Pieces::default(),
        blk: 0,
        blk_sum: 0.0,
        blk_cut: 0,
        peak: 0.0,
        frames: 0,
        loud_ms: 0.0,
        elapsed: 0,
        pause,
        fired: false,
        maxed: false,
        opts,
    }
    }
}

#[tauri::command]
pub async fn native_audio_stop() -> Result<StopInfo, String> {
    tauri::async_runtime::spawn_blocking(|| {
        let rec = stop_active().ok_or("No active recording")?;
        let full = to_i16(&rec.pcm);
        let trim = trimmed(&rec.pcm, &rec.trim_ranges).map(|t| to_i16(&t));
        let mut info = rec.info;
        info.bytes = 44 + full.len() * 2; // as WAV
        info.trimmed = trim.is_some();
        *LAST.lock().unwrap_or_else(|e| e.into_inner()) = Some((full, trim));
        Ok(info)
    })
    .await
    .map_err(|e| e.to_string())?
}

/// The last recording ("full" or "trimmed"), as raw bytes (no JSON/base64 on the way): WAV, or
/// with `flac` the same samples as FLAC. The caller tells them apart by the first four bytes.
#[tauri::command(async)]
pub fn native_audio_take(which: String, flac: Option<bool>) -> Result<tauri::ipc::Response, String> {
    let pcm = {
        let mut last = LAST.lock().unwrap_or_else(|e| e.into_inner());
        let (full, trim) = last.as_mut().ok_or("no recording")?;
        let pcm = match which.as_str() {
            "trimmed" => trim.take().ok_or("not trimmed")?,
            _ => std::mem::take(full),
        };
        if full.is_empty() && trim.is_none() {
            *last = None;
        }
        pcm
    };
    let packed = if flac.unwrap_or(false) { crate::flac::encode(&pcm) } else { None };
    Ok(tauri::ipc::Response::new(packed.unwrap_or_else(|| wav16(&pcm))))
}

/// The recording of the last check, for "Listen". It never leaves this computer.
static CHECKED: Mutex<Vec<i16>> = Mutex::new(Vec::new());

fn checking() -> Option<bool> {
    ACTIVE.lock().unwrap_or_else(|e| e.into_inner()).as_ref().map(|a| a.check.is_some())
}

/// Settings › Voice: hear how this microphone does. Ends by itself after a sentence ("silence"),
/// when nobody speaks ("nospeech"), or after twelve seconds ("maxed").
#[tauri::command]
pub async fn mic_check_start(window: tauri::WebviewWindow, device: Option<String>) -> Result<StartInfo, String> {
    if checking() == Some(false) {
        return Err("busy".into());
    }
    let (app, label) = (window.app_handle().clone(), window.label().to_string());
    let opts = StartOpts {
        device,
        auto_gain: false,
        boost_db: None,
        boosts: Default::default(),
        auto_stop: true,
        silence_ms: Some(1200),
        max_ms: Some(12_000),
        live: false,
    };
    tauri::async_runtime::spawn_blocking(move || start(app, opts, Some(label))).await.map_err(|e| e.to_string())?
}

/// None: there was no check any more, a dictation has taken its place.
#[tauri::command]
pub async fn mic_check_stop(keep: bool) -> Option<StopInfo> {
    tauri::async_runtime::spawn_blocking(move || {
        let rec = if checking() == Some(true) { stop_active() } else { None };
        let sound = rec.as_ref().filter(|_| keep).map(|r| to_i16(&r.pcm)).unwrap_or_default();
        *CHECKED.lock().unwrap_or_else(|e| e.into_inner()) = sound;
        rec.map(|r| r.info)
    })
    .await
    .ok()
    .flatten()
}

#[tauri::command(async)]
pub fn mic_check_sound() -> tauri::ipc::Response {
    tauri::ipc::Response::new(wav16(&CHECKED.lock().unwrap_or_else(|e| e.into_inner())))
}

#[tauri::command]
pub async fn native_audio_cancel() {
    let _ = tauri::async_runtime::spawn_blocking(|| {
        let _ = stop_active();
        *LAST.lock().unwrap_or_else(|e| e.into_inner()) = None;
    })
    .await;
}

/// A mono recording of 16 bits or 32 (float), for the tests by hand.
#[cfg(test)]
pub(crate) fn wav_samples(p: &std::path::Path) -> Vec<f32> {
    let b = std::fs::read(p).unwrap();
    let at = b.windows(4).position(|w| w == b"data").unwrap() + 8;
    if b[34] == 32 {
        b[at..].chunks_exact(4).map(|c| f32::from_le_bytes([c[0], c[1], c[2], c[3]])).collect()
    } else {
        b[at..].chunks_exact(2).map(|c| i16::from_le_bytes([c[0], c[1]]) as f32 / 32768.0).collect()
    }
}

#[cfg(test)]
mod tests {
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
}
