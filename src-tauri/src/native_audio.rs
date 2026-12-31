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

use crate::pause::{Whose, Ears, Pause};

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
/// So many of these before a voice go along with it: the detector hears a soft first word late.
const AHEAD: usize = 10;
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
    /// A pause ends a sentence, not the recording; and what was said is not kept (a page that goes on listening).
    #[serde(default)]
    goes_on: bool,
    /// Without what this Mac itself plays (quiet_mic.rs), where that can be had.
    #[serde(default)]
    quiet: bool,
    /// The key is held while one speaks: letting go of it ends the sentence, and nothing is heard until it is held again.
    #[serde(default)]
    held: bool,
}

fn known_gain(db: Option<f32>) -> Option<f32> {
    db.filter(|d| d.is_finite()).map(|d| 10f32.powf(d / 20.0).clamp(1.0, MIC_BOOST_MOST))
}

impl StartOpts {
    fn known_boost(&self) -> Option<f32> {
        known_gain(self.boost_db)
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
    /// What the Mac plays is taken out.
    quiet: bool,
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

/// What the live text hears: the same voice without the rumble. A fan that blows on the microphone, or wind, is far louder
/// than the voice but lies almost wholly below it. In 213 s of Indonesian with a strong wind added, 40 words in a hundred
/// were wrong and 12 without it, as in the recording without wind; without wind it changes nothing that can be measured.
struct Near {
    low: [HighPass; 2],
    boost: Option<Boost>,
    rs: Option<LinearResampler>,
}
const NEAR_FROM_HZ: f32 = 300.0;
impl Near {
    fn new(rate: usize, boost: Option<Boost>) -> Self {
        let low = || HighPass::new(rate as f32, NEAR_FROM_HZ, 0.707);
        Self { low: [low(), low()], boost, rs: if rate == SR { None } else { LinearResampler::create(rate as i32, SR as i32) } }
    }
    /// Before the boost, which would otherwise turn the voice down for the wind.
    fn run(&mut self, raw: &[f32]) -> Vec<f32> {
        let out: Vec<f32> = raw.iter().map(|&x| {
            let x = self.low.iter_mut().fold(x, |x, f| f.run(x));
            match self.boost.as_mut() { Some(b) => b.run(x), None => x }
        }).collect();
        match &self.rs { Some(r) => r.resample(&out, false), None => out }
    }
}

/// The microphone beside the dictation, for the overlay (overlay.rs): the voice as the live text hears it, at 16 kHz.
pub(crate) struct Voice {
    _stream: Option<cpal::Stream>,
    near: Near,
    /// Tells the made-up microphone of a test machine to end.
    over: std::sync::Arc<AtomicBool>,
}
impl Drop for Voice {
    fn drop(&mut self) {
        self.over.store(true, Ordering::SeqCst);
    }
}
/// How loud the microphone is made: as in a dictation, so that both hear the same.
#[derive(Deserialize, Clone, Default)]
#[serde(rename_all = "camelCase", default)]
pub struct Loud {
    auto_gain: bool,
    boost_db: Option<f32>,
    boosts: std::collections::HashMap<String, f32>,
}

impl Loud {
    pub(crate) fn by_itself() -> Self {
        Self { auto_gain: true, ..Self::default() }
    }
}

impl Voice {
    pub(crate) fn open(mic: Option<&str>, loud: &Loud, tx: SyncSender<Msg>) -> Result<Self, String> {
        let over = std::sync::Arc::new(AtomicBool::new(false));
        let (stream, rate, name) = if fake_microphone() {
            let end = over.clone();
            std::thread::spawn(move || play_test_tone(&tx, &end));
            (None, 48_000, String::new())
        } else {
            let (device, _) = pick_device(mic)?;
            let name = device_name(&device);
            let (stream, rate) = build_stream(&device, tx)?;
            (Some(stream), rate, name)
        };
        let db = loud.boost_db.or_else(|| loud.boosts.get(&name).copied());
        crate::diag::log("overlay", &format!("microphone at {rate}Hz, boost {}", if loud.auto_gain { db.map_or("auto".to_string(), |d| format!("{d:.0} dB")) } else { "off".into() }));
        let boost = loud.auto_gain.then(|| Boost::new(rate as f32, known_gain(db)));
        Ok(Self { _stream: stream, near: Near::new(rate, boost), over })
    }
    /// Nothing: the microphone is gone and has to be opened again.
    pub(crate) fn hear(&mut self, piece: Msg) -> Option<Vec<f32>> {
        match piece {
            Msg::Data(raw) => Some(self.near.run(&raw)),
            Msg::Gone(_) => None,
        }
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

pub(crate) enum Msg {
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
    /// `goes_on`: somebody has said something. Not `whole`: only a sound, or one short word. How loud, in dB.
    Said { whole: bool, loud: i32 },
    /// `goes_on`: a short silence after something was said. The sentence may be over, or may go on.
    Perhaps { loud: i32 },
    /// `goes_on`: the one at the microphone begins to speak, whatever else is being heard.
    Close,
}
type Sink = Box<dyn FnMut(Event) + Send>;

/// The check in Settings only wants to know how loud it is, and when it is over.
fn check_sink(app: tauri::AppHandle, window: String) -> Sink {
    Box::new(move |e| {
        let _ = match e {
            Event::Level(l) => app.emit_to(&window, "mic-check-level", (l.db, l.cut)),
            Event::Pcm(_) | Event::Said { .. } | Event::Perhaps { .. } | Event::Close => Ok(()),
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
            Event::Said { whole, loud } => app.emit_to("recording", "native-audio-said", (whole, loud)),
            Event::Close => app.emit_to("recording", "native-audio-close", ()),
            Event::Perhaps { loud } => app.emit_to("recording", "native-audio-perhaps", loud),
        };
    })
}

/// After so much silence the sentence may be over: whoever goes on listening can get ready.
const PERHAPS_MS: f64 = 350.0;
/// Of a voice, in dB: the sum of its squares, and how many there were.
fn loudness((sum, n): (f64, u64)) -> i32 {
    (10.0 * (sum / n.max(1) as f64).max(1e-10).log10()).round() as i32
}

/// Listening only while a key is held: 0 it is not used, 1 the key is down, 2 it is up.
static KEY: std::sync::atomic::AtomicU8 = std::sync::atomic::AtomicU8::new(0);
#[tauri::command]
pub fn native_audio_hold(down: bool) {
    KEY.store(if down { 1 } else { 2 }, Ordering::SeqCst);
}
/// The recogniser needs to hear a little after the last word before it is sure of it.
const AFTER_LAST_WORD: usize = 5; // chunks of 100 ms

/// Where the border lies between the user and what plays, in dB; learnt by the page that goes on listening.
static BORDER: std::sync::atomic::AtomicI32 = std::sync::atomic::AtomicI32::new(i32::MIN);
#[tauri::command]
pub fn native_audio_border(db: Option<i32>) {
    BORDER.store(db.unwrap_or(i32::MIN), Ordering::Relaxed);
}
fn border() -> Option<f64> {
    Some(BORDER.load(Ordering::Relaxed)).filter(|b| *b != i32::MIN).map(f64::from)
}
/// So much of a film's voice is a sentence of its own when the user begins to speak over it.
const FILM_FROM: u64 = SR as u64 * 2 / 5;
/// The user's first sound is noticed a moment late: so many pieces of the live text's sound belong to their sentence as well.
const AGAIN: usize = 2;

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
    near: Option<Near>,
    live_carry: Vec<f32>,
    /// `goes_on`: what came just before somebody began to speak. The live text gets that, and nothing of the time in
    /// which nobody does: out of a hiss it makes words, and out of a far voice thank-yous.
    ahead: std::collections::VecDeque<String>,
    speaking: bool,
    whose: Whose,
    /// The microphone leaves out what this computer plays.
    alone: Arc<AtomicBool>,
    border: fn() -> Option<f64>,
    /// The last pieces that the live text got.
    given: std::collections::VecDeque<String>,
    /// Of the sentence: the power of its voice, and for how many samples.
    voice: (f64, u64),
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
        let key = if self.opts.held { KEY.load(Ordering::SeqCst) } else { 0 };
        if key == 2 {
            return self.let_go(raw.len());
        }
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

        if let Some(near) = &mut self.near {
            self.live_carry.extend(near.run(raw));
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
                if self.opts.goes_on && self.ears.is_some() && !self.speaking {
                    self.ahead.push_back(b64);
                    if self.ahead.len() > AHEAD {
                        self.ahead.pop_front();
                    }
                } else {
                    if self.opts.goes_on {
                        self.given.push_back(b64.clone());
                        if self.given.len() > AGAIN {
                            self.given.pop_front();
                        }
                    }
                    (self.sink)(Event::Pcm(b64));
                }
            }
        }

        let ms = self.elapsed * 1000 / self.rate as u64;
        if self.opts.auto_stop {
            let near = match &self.rs_ear { Some(r) => r.resample(raw, false), None => raw.to_vec() };
            if let Some(e) = &mut self.ears {
                let speaks = e.hear(&near);
                if self.opts.goes_on {
                    let (ms, was) = (near.len() as f64 / 16.0, self.whose.close);
                    let border = (self.border)();
                    if self.alone.load(Ordering::Relaxed) {
                        self.whose.alone(&near, ms, speaks);
                    }
                    let ours = self.whose.counts(&near, if self.alone.load(Ordering::Relaxed) { 0.0 } else { ms }, border);
                    if self.whose.close && !was {
                        (self.sink)(Event::Close);
                    }
                    // Somebody at the microphone begins, over a film: its words are a sentence of their own.
                    if self.whose.close && !was && border.is_some() && self.speaking && self.voice.1 > FILM_FROM {
                        let loud = loudness(std::mem::take(&mut self.voice));
                        self.pause = self.pause.anew();
                        (self.sink)(Event::Said { whole: true, loud });
                        self.given.iter().for_each(|p| (self.sink)(Event::Pcm(p.clone())));
                    }
                    let speaks = speaks && ours;
                    if speaks {
                        self.voice = (self.voice.0 + near.iter().map(|x| (x * x) as f64).sum::<f64>(), self.voice.1 + near.len() as u64);
                        if !self.speaking {
                            self.speaking = true;
                            self.ahead.drain(..).for_each(|p| (self.sink)(Event::Pcm(p)));
                        }
                    }
                    let over = self.pause.over(speaks, near.len() as f64 / 16.0);
                    if key == 1 {
                        // Whoever holds the key may think in between: only letting go ends it.
                    } else if over || self.pause.only_a_sound() {
                        let loud = loudness(std::mem::take(&mut self.voice));
                        self.pause = self.pause.anew();
                        self.speaking = false;
                        self.whose.close = false;
                        (self.sink)(Event::Said { whole: over, loud });
                    } else if self.pause.perhaps(PERHAPS_MS) {
                        (self.sink)(Event::Perhaps { loud: loudness(self.voice) });
                    }
                } else if self.pause.over(speaks, near.len() as f64 / 16.0) {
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
        if self.opts.goes_on {
            self.pcm.clear(); // it goes to the live text, and nowhere else
        }
        let max = self.opts.max_ms.filter(|m| *m > 0).unwrap_or(DEFAULT_MAX_MS) as u64;
        if ms >= max && !self.maxed {
            self.maxed = true;
            (self.sink)(Event::Stop("maxed"));
        }
    }

    /// The key is up: what was said is a sentence now, and the room is not listened to.
    fn let_go(&mut self, samples: usize) {
        self.elapsed += samples as u64;
        let said = std::mem::take(&mut self.speaking) || self.voice.1 > 0;
        self.ahead.clear();
        self.given.clear();
        // The last tenth of a second as well: the end of a word may be in it.
        let mut last = std::mem::take(&mut self.live_carry);
        if said {
            last.resize(LIVE_CHUNK, 0.0);
            let last: Vec<u8> = to_i16(&last).iter().flat_map(|v| v.to_le_bytes()).collect();
            (self.sink)(Event::Pcm(base64::engine::general_purpose::STANDARD.encode(last)));
            let quiet = base64::engine::general_purpose::STANDARD.encode(vec![0u8; LIVE_CHUNK * 2]);
            (0..AFTER_LAST_WORD).for_each(|_| (self.sink)(Event::Pcm(quiet.clone())));
            let loud = loudness(std::mem::take(&mut self.voice));
            self.pause = self.pause.anew();
            self.whose.close = false;
            (self.sink)(Event::Said { whole: true, loud });
            // The wave lies still.
            let heard_ms = self.frames as f64 * self.frame_ms();
            (self.sink)(Event::Level(Level { db: -100.0, loud: -100.0, cut: false, bars: [0.0; BAR_COUNT], peak: self.peak, heard_ms, loud_ms: self.loud_ms }));
        }
        let max = self.opts.max_ms.filter(|m| *m > 0).unwrap_or(DEFAULT_MAX_MS) as u64;
        if self.elapsed * 1000 / self.rate as u64 >= max && !self.maxed {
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

#[cfg(all(test, target_os = "macos"))]
pub(crate) fn plain_for_test(name: &str, tx: SyncSender<Msg>) -> Result<(cpal::Stream, usize), String> {
    build_stream(&pick_device(Some(name))?.0, tx)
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
    let mut pieces = clip.as_ref().map(|c| c.chunks_exact(2).map(|c| i16::from_le_bytes([c[0], c[1]]) as f32 / 32768.0));
    let mut n = 0u32;
    let mut buzz = || {
        n += 1;
        let t = n as f32 / 48_000.0;
        ((t * 140.0).fract() - 0.5) * 0.6 * (t * 4.0 * std::f32::consts::PI).sin().abs()
    };
    // As many as the clock says, like a real one. Ten milliseconds of sleep were fifty on a slow Mac, and the sound came
    // four times too slowly.
    let (began, mut sent) = (std::time::Instant::now(), 0u128);
    while !stop.load(Ordering::SeqCst) {
        while sent <= began.elapsed().as_millis() / 10 {
            let piece = (0..480).map(|_| match pieces.as_mut() { Some(p) => p.next().unwrap_or(0.0), None => buzz() }).collect();
            let _ = tx.try_send(Msg::Data(piece));
            sent += 1;
        }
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
    native_audio_border(None);
    KEY.store(u8::from(opts.held), Ordering::SeqCst);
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
    let quiet = Arc::new(AtomicBool::new(false));
    #[cfg(target_os = "macos")]
    let wants_quiet = (opts.quiet && check.is_none()).then(|| (name.clone(), quiet.clone()));
    let capture = std::thread::Builder::new()
        .name("native-audio-capture".into())
        .spawn(move || {
            let Some(device) = device else {
                let _ = ready_tx.send(Ok(48_000));
                return play_test_tone(&tx, &stop_c);
            };
            #[cfg(target_os = "macos")]
            if let Some((name, is)) = wants_quiet {
                match crate::quiet_mic::QuietMic::open(&name, tx.clone()) {
                    Ok(mic) => {
                        is.store(true, Ordering::SeqCst);
                        let _ = ready_tx.send(Ok(crate::quiet_mic::RATE));
                        return crate::quiet_mic::keep(mic, &name, &tx, &stop_c);
                    }
                    Err(e) => crate::diag::log("audio", &format!("the Mac's own sound stays in: {e}")),
                }
            }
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
    let mut proc = Proc::new(sink(), rate, opts, ears, vad_trim);
    proc.alone = quiet.clone();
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
    crate::diag::log("audio", &format!("native capture {rate}Hz boost {boost}{}{}", if check.is_some() { " (check)" } else { "" }, if quiet.load(Ordering::SeqCst) { ", without the Mac's own sound" } else { "" }));
    Ok(StartInfo { built_in: is_built_in(&name), device: name, fallback_from, quiet: quiet.load(Ordering::SeqCst) })
}

impl Proc {
    fn new(
        sink: Sink,
        rate: usize,
        opts: StartOpts,
        ears: Option<Ears>,
        vad_trim: Option<VoiceActivityDetector>,
    ) -> Self {
    let boost = || opts.auto_gain.then(|| Boost::new(rate as f32, opts.known_boost()));
    let near = opts.live.then(|| Near::new(rate, boost()));
    let mut pause = Pause::new(opts.silence_ms.filter(|s| *s >= 500).unwrap_or(DEFAULT_SILENCE_MS));
    pause.pieces = opts.goes_on;
    Proc {
        sink,
        rate,
        hp: HighPass::new(rate as f32, 200.0, 0.707),
        meter: Meter::new(),
        boost: boost(),
        rs_rec: if rate == SR { None } else { LinearResampler::create(rate as i32, SR as i32) },
        rs_ear: if rate == SR || ears.is_none() { None } else { LinearResampler::create(rate as i32, SR as i32) },
        ears,
        vad_trim,
        pcm: Vec::with_capacity(SR * 30),
        near,
        live_carry: Vec::new(),
        ahead: Default::default(),
        speaking: false,
        whose: Whose::default(),
        alone: Arc::default(),
        border,
        given: Default::default(),
        voice: (0.0, 0),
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
        goes_on: false,
        quiet: false,
        held: false,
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
mod tests;
