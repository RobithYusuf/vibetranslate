//! The translation of the subtitles spoken over the film (subtitles.rs), the way an interpreter does.
//!
//! The sound of the computer is heard through a tap that takes it away from the speakers
//! (computer_sound.rs) and played on from here: softer while the translation speaks, as it was
//! otherwise. What this process plays is not in the tap, so the translation is never translated.
//! When the app ends, however it ends, the system gives the sound back by itself.
//!
//! The voice is a model on this computer (Supertonic 3, stt.rs), in a process of its own.
use std::collections::{HashMap, VecDeque};
use std::sync::atomic::{AtomicBool, AtomicU32, AtomicU64, AtomicUsize, Ordering::*};
use std::sync::mpsc::{self, Receiver, Sender};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use cpal::traits::{DeviceTrait, HostTrait, StreamTrait};
use serde_json::json;
use sherpa_onnx::LinearResampler;

use crate::speech_worker::Worker;

/// The film under the voice.
const UNDER: f32 = 0.16;
/// So long after the last word in the film, and after the voice, the film waits for the next sentence as
/// soft as it is. Shorter, and it goes up and down between two sentences; longer, and people talk whom
/// nobody hears and nobody translates. Measured with two pieces of a film.
const WAITS: u64 = 3000;
/// The voice of the model at speed 1 is calm: a film is not.
const SPEED: f32 = 1.2;
const FASTEST: f32 = 1.55;
/// Faster than this the model swallows the last words of a sentence (at 1.5 in five of eight, at 1.7 in
/// all of them): it speaks no faster, and what is missing is played faster.
const MODEL_SPEED: f32 = 1.2;
/// Further behind than this many seconds of speech: the oldest sentence is left out. It can be read,
/// and a voice that tells what happened a scene ago is worse than none.
const TOO_FAR: f32 = 5.0;
/// Characters it says in a second at speed 1, to know how long what is waiting will take.
const CHARS_PER_SECOND: f32 = 14.0;

/// The film on its way from the tap to the speakers: stereo, one writer, one reader.
pub struct Through {
    ring: Vec<[AtomicU32; 2]>,
    wrote: AtomicUsize,
    read: AtomicUsize,
    pub rate: AtomicU32,
    /// The most the tap brought at once, in frames.
    block: AtomicUsize,
    /// The loudness of the film, as the voice should have it.
    loud: AtomicU32,
}

impl Through {
    fn new() -> Self {
        Self {
            ring: (0..1 << 15).map(|_| [AtomicU32::new(0), AtomicU32::new(0)]).collect(),
            wrote: AtomicUsize::new(0),
            read: AtomicUsize::new(0),
            rate: AtomicU32::new(48000),
            block: AtomicUsize::new(0),
            loud: AtomicU32::new(0f32.to_bits()),
        }
    }

    pub fn write(&self, frames: impl Iterator<Item = [f32; 2]>) {
        let mut at = self.wrote.load(Relaxed);
        let (mut sum, mut n) = (0f32, 0usize);
        for f in frames {
            // Full: nobody is playing. The reader finds its place again by itself.
            let slot = &self.ring[at & (self.ring.len() - 1)];
            slot[0].store(f[0].to_bits(), Relaxed);
            slot[1].store(f[1].to_bits(), Relaxed);
            at = at.wrapping_add(1);
            sum += (f[0] * f[0] + f[1] * f[1]) * 0.5;
            n += 1;
        }
        self.wrote.store(at, Release);
        self.block.fetch_max(n, Relaxed);
        // Only while somebody can be heard: silence is not how loud a film is.
        let now = (sum / n.max(1) as f32).sqrt();
        let was = f32::from_bits(self.loud.load(Relaxed));
        if now > was * 0.15 && now > 1e-6 {
            // About three seconds, faster at the beginning.
            let step = (n as f32 / self.rate.load(Relaxed).max(1) as f32 / if was == 0.0 { 0.01 } else { 3.0 }).min(1.0);
            self.loud.store((was + (now - was) * step).to_bits(), Relaxed);
        }
    }

    /// How far behind the reader has to stay when it takes `frames` at once: a headset in a call has
    /// a slow clock, and takes three times as much of the film each time as a speaker does.
    fn apart(&self, frames: f64) -> usize {
        let usual = self.rate.load(Relaxed) as usize / 40;
        usual.max(2 * frames.ceil() as usize + self.block.load(Relaxed)).min(self.ring.len() / 4)
    }

    fn frame(&self, at: usize) -> [f32; 2] {
        let slot = &self.ring[at & (self.ring.len() - 1)];
        [f32::from_bits(slot[0].load(Relaxed)), f32::from_bits(slot[1].load(Relaxed))]
    }
}

/// Reads the film at the pace of the speakers. The two clocks are not the same: when the distance
/// between them grows or shrinks too far, it reads a little faster or slower for a while.
struct Reader {
    part: f64,
    going: bool,
    /// How far behind the writer it wants to be, in frames.
    apart: usize,
    gaps: usize,
}

impl Reader {
    fn next(&mut self, t: &Through, step: f64) -> [f32; 2] {
        let (wrote, at) = (t.wrote.load(Acquire), t.read.load(Relaxed));
        let there = wrote.wrapping_sub(at);
        if !self.going || there > t.ring.len() / 2 {
            if there < self.apart {
                return [0.0; 2];
            }
            self.going = true;
            self.part = 0.0;
            t.read.store(wrote.wrapping_sub(self.apart), Relaxed);
            return self.next(t, step);
        }
        if there < 2 {
            // The tap stopped (nothing plays) or fell behind.
            self.going = false;
            self.gaps += 1;
            return [0.0; 2];
        }
        let step = if there > self.apart * 3 { step * 1.004 } else if there < self.apart / 3 { step * 0.996 } else { step };
        let a = t.frame(at);
        let out = if self.part < 1e-6 {
            a
        } else {
            let b = t.frame(at.wrapping_add(1));
            let p = self.part as f32;
            [a[0] + (b[0] - a[0]) * p, a[1] + (b[1] - a[1]) * p]
        };
        self.part += step;
        // Back to whole samples, where the film is untouched.
        if step == 1.0 {
            self.part = self.part.round();
        }
        let whole = self.part.floor();
        self.part -= whole;
        t.read.store(at.wrapping_add(whole as usize), Relaxed);
        out
    }
}

/// What is said, ready to be played at the rate of the speakers.
#[derive(Default)]
struct Speech {
    waiting: VecDeque<Vec<f32>>,
    at: usize,
    /// Parts with a moment of their own, in order.
    timed: VecDeque<Timed>,
}

/// Made before it is needed, to be heard exactly when the same is said in the film.
struct Timed {
    /// By the count of `Shared::played`.
    start: u64,
    round: u64,
    pcm: Vec<f32>,
}

impl Speech {
    /// Only what has begun stays. How many samples are left of it.
    fn finish(&mut self, count: u64, round: u64) -> usize {
        self.waiting.truncate((self.at > 0) as usize);
        self.timed.truncate(self.timed.front().is_some_and(|c| c.start < count) as usize);
        if let Some(c) = self.timed.front_mut() {
            c.round = round;
        }
        let timed = self.timed.front().map_or(0, |c| c.pcm.len().saturating_sub((count - c.start) as usize));
        timed.max(self.waiting.front().map_or(0, |w| w.len() - self.at))
    }
}

struct Shared {
    speech: Mutex<Speech>,
    /// Samples of speech not played yet.
    left: AtomicUsize,
    /// When the last word was heard in the film, in ms since `born`.
    talked: AtomicU64,
    born: Instant,
    broken: AtomicBool,
    /// The model is loaded: before that the film is not made softer for it.
    ready: AtomicBool,
    /// When there was last something for the voice to say, in ms since `born`; 0 since it was told to
    /// forget. Nothing for a while: the film is as loud as it is, also while somebody talks in it.
    voiced: AtomicU64,
    /// It could not be loaded.
    silent: AtomicBool,
    closed: AtomicBool,
    /// Samples given to the speakers, without the time the film stood still.
    played: AtomicU64,
    /// The film is paused, and so is the voice.
    held: AtomicBool,
    /// Raised when the film went somewhere else: what was made before is not said any more.
    round: AtomicU64,
    /// Since when there was something to say, for each that waits in `Speech::waiting`, and how many
    /// of them have begun.
    asked: Mutex<VecDeque<Instant>>,
    begun: AtomicUsize,
    /// How often the film did not come in time, and nothing of it was heard for a moment.
    gaps: AtomicUsize,
    /// Made, and not yet told when to be heard.
    clips: Mutex<HashMap<u64, Vec<f32>>>,
}

impl Shared {
    fn now(&self) -> u64 {
        self.born.elapsed().as_millis() as u64
    }

    /// Now, and never 0: that is "not yet".
    fn moment(&self) -> u64 {
        self.now().max(1)
    }
}

/// Between two sentences: does the film stay soft for the next one? `talked` and `voiced` as in `Shared`.
fn waits(now: u64, talked: u64, voiced: u64) -> bool {
    let just = |t: u64| t > 0 && now.saturating_sub(t) < WAITS;
    just(talked) && just(voiced)
}

struct Ask {
    text: String,
    lang: String,
    voice: i32,
    came: Instant,
    round: u64,
    clip: Option<Clip>,
}

/// To be kept until its moment comes, instead of being said next.
struct Clip {
    id: u64,
    speed: f32,
    /// How many seconds it became.
    made: Sender<f32>,
}

/// Ends when dropped.
pub struct Dub {
    _stream: cpal::Stream,
    pub through: Arc<Through>,
    shared: Arc<Shared>,
    asks: Sender<Ask>,
    rate: u32,
}

impl Dub {
    /// Opens the speakers, before the tap is made: the system only knows this process as one that
    /// plays sound, to be left out of the tap, once it does.
    pub fn start(dir: std::path::PathBuf) -> Result<Self, String> {
        let device = cpal::default_host().default_output_device().ok_or("no sound device")?;
        let config = device.default_output_config().map_err(|e| e.to_string())?;
        if config.sample_format() != cpal::SampleFormat::F32 {
            return Err(format!("sound format {:?}", config.sample_format()));
        }
        let (rate, channels) = (config.sample_rate(), config.channels().max(1) as usize);
        let through = Arc::new(Through::new());
        let shared = Arc::new(Shared {
            speech: Mutex::default(),
            left: AtomicUsize::new(0),
            talked: AtomicU64::new(0),
            born: Instant::now(),
            broken: AtomicBool::new(false),
            ready: AtomicBool::new(false),
            voiced: AtomicU64::new(0),
            silent: AtomicBool::new(false),
            closed: AtomicBool::new(false),
            played: AtomicU64::new(0),
            held: AtomicBool::new(false),
            round: AtomicU64::new(0),
            asked: Mutex::default(),
            begun: AtomicUsize::new(0),
            gaps: AtomicUsize::new(0),
            clips: Mutex::default(),
        });
        let (film, s, bad) = (through.clone(), shared.clone(), shared.clone());
        let mut reader = Reader { part: 0.0, going: false, apart: 0, gaps: 0 };
        let (mut under, mut voice_gain, mut edge) = (1f32, 0f32, 1f32);
        let stream = device
            .build_output_stream::<f32, _, _>(
                config.into(),
                move |out: &mut [f32], _| {
                    let step = film.rate.load(Relaxed) as f64 / rate as f64;
                    reader.apart = reader.apart.max(film.apart(out.len() as f64 / channels as f64 * step));
                    let mut speech = s.speech.try_lock().ok();
                    let speaking = s.left.load(Relaxed) > 0;
                    let talked = s.talked.load(Relaxed);
                    let (held, round) = (s.held.load(Relaxed), s.round.load(Relaxed));
                    let mut count = s.played.load(Relaxed);
                    // A little before it begins, so that the first word is not lost under the film.
                    let soon = count + rate as u64 / 8;
                    let timed = !held && speech.as_ref().and_then(|sp| sp.timed.front()).is_some_and(|c| c.start < soon);
                    let voiced = s.voiced.load(Relaxed);
                    let quiet = speaking || timed || (s.ready.load(Relaxed) && waits(s.now(), talked, voiced));
                    if (speaking || timed) && voiced > 0 {
                        // Not if it was told to forget meanwhile.
                        let _ = s.voiced.compare_exchange(voiced, s.moment(), Relaxed, Relaxed);
                    }
                    // Down in about 0.1 s, up in about 0.6 s.
                    let (to, pace) = if quiet { (UNDER, 9.0) } else { (1.0, 1.7) };
                    let pace = 1.0 - (-pace / rate as f32).exp();
                    let want = voice_loudness(f32::from_bits(film.loud.load(Relaxed)));
                    for frame in out.chunks_mut(channels) {
                        under += (to - under) * pace;
                        voice_gain += (want - voice_gain) * pace;
                        let f = reader.next(&film, step);
                        let mut v = 0.0;
                        if let Some(sp) = speech.as_mut() {
                            if let Some(&x) = sp.waiting.front().and_then(|w| w.get(sp.at)) {
                                v = x * voice_gain;
                                if sp.at == 0 {
                                    s.begun.fetch_add(1, Relaxed);
                                }
                                sp.at += 1;
                                s.left.fetch_sub(1, Relaxed);
                                if sp.at >= sp.waiting[0].len() {
                                    sp.waiting.pop_front();
                                    sp.at = 0;
                                }
                            }
                        }
                        if let Some(sp) = speech.as_mut() {
                            let old = sp.timed.front().is_some_and(|c| c.round != round);
                            // Not cut off in the middle of a wave: that is a click.
                            edge = (edge + if old || held { -0.002 } else { 0.002 }).clamp(0.0, 1.0);
                            if let Some(c) = sp.timed.front().filter(|c| count >= c.start) {
                                let i = (count - c.start) as usize;
                                v += c.pcm.get(i).copied().unwrap_or(0.0) * voice_gain * edge;
                                if i >= c.pcm.len() || (old && edge == 0.0) {
                                    sp.timed.pop_front();
                                    // It took a little longer than thought: the next one still begins with its first word.
                                    if let Some(next) = sp.timed.front_mut() {
                                        next.start = next.start.max(count + 1);
                                    }
                                }
                            } else if old {
                                sp.timed.pop_front();
                            }
                        }
                        if !held || edge > 0.0 {
                            count += 1;
                        }
                        for (c, o) in frame.iter_mut().enumerate() {
                            *o = if channels == 1 { (f[0] + f[1]) * 0.5 * under + v } else if c < 2 { f[c] * under + v } else { 0.0 }.clamp(-1.0, 1.0);
                        }
                    }
                    s.played.store(count, Relaxed);
                    s.gaps.store(reader.gaps, Relaxed);
                },
                move |e| {
                    if !crate::computer_sound::passing(&e) {
                        bad.broken.store(true, Relaxed);
                    }
                },
                None,
            )
            .map_err(|e| e.to_string())?;
        stream.play().map_err(|e| e.to_string())?;
        let (tx, rx) = mpsc::channel();
        let s = shared.clone();
        std::thread::Builder::new()
            .name("dub".into())
            .spawn(move || speak(&dir, rx, &s, rate))
            .map_err(|e| e.to_string())?;
        Ok(Self { _stream: stream, through, shared, asks: tx, rate })
    }

    /// A word was heard in the film.
    pub fn talking(&self) {
        self.shared.talked.store(self.shared.moment(), Relaxed);
    }

    pub fn broken(&self) -> bool {
        self.shared.broken.load(Relaxed)
    }

    /// There is no voice, and there will be none.
    pub fn silent(&self) -> bool {
        self.shared.silent.load(Relaxed)
    }

    pub fn say(&self, text: String, lang: String, voice: i32) {
        self.shared.voiced.store(self.shared.moment(), Relaxed);
        let _ = self.asks.send(Ask { text, lang, voice, came: Instant::now(), round: self.shared.round.load(Relaxed), clip: None });
    }

    /// How long it had to wait with what it has begun to say since the last time.
    pub fn begun(&self) -> Vec<Duration> {
        let n = self.shared.begun.swap(0, Relaxed);
        self.shared.asked.lock().map(|mut a| (0..n).filter_map(|_| a.pop_front()).map(|t| t.elapsed()).collect()).unwrap_or_default()
    }

    /// Make this now, to be said later. How many seconds it takes to say goes to `made`.
    pub fn make(&self, id: u64, text: String, lang: String, voice: i32, speed: f32, made: Sender<f32>) {
        let clip = Clip { id, speed: speed.clamp(0.8, 2.0), made };
        let _ = self.asks.send(Ask { text, lang, voice, came: Instant::now(), round: self.shared.round.load(Relaxed), clip: Some(clip) });
    }

    /// What was made is heard from this moment on.
    pub fn play(&self, id: u64, at: Instant) {
        let s = &self.shared;
        let Some(pcm) = s.clips.lock().ok().and_then(|mut c| {
            // They are said in order: an older one was left out.
            c.retain(|k, _| *k >= id);
            c.remove(&id)
        }) else { return };
        s.voiced.store(s.moment(), Relaxed);
        let wait = at.saturating_duration_since(Instant::now()).as_secs_f64();
        let start = s.played.load(Relaxed) + (wait * self.rate as f64) as u64;
        if let Ok(mut sp) = s.speech.lock() {
            sp.timed.push_back(Timed { start, round: s.round.load(Relaxed), pcm });
        }
    }

    /// The film is somewhere else now: nothing of what was made or is being said fits any more.
    pub fn forget(&self) {
        let s = &self.shared;
        s.round.fetch_add(1, Relaxed);
        s.voiced.store(0, Relaxed);
        if let Ok(mut c) = s.clips.lock() {
            c.clear();
        }
        if let Ok(mut sp) = s.speech.lock() {
            sp.waiting.clear();
            sp.at = 0;
            s.left.store(0, Relaxed);
            s.begun.store(0, Relaxed);
            if let Ok(mut a) = s.asked.lock() {
                a.clear();
            }
        }
    }

    /// The same, but what is being said is said to its end. How many seconds that takes.
    pub fn finish(&self) -> f32 {
        let s = &self.shared;
        if let Ok(mut c) = s.clips.lock() {
            c.clear();
        }
        let Ok(mut sp) = s.speech.lock() else { return 0.0 };
        // While the speakers cannot look: what goes on belongs to the new round from its first moment.
        let round = s.round.fetch_add(1, Relaxed) + 1;
        let (count, waited) = (s.played.load(Relaxed), sp.waiting.len());
        let left = sp.finish(count, round);
        if let Ok(mut a) = s.asked.lock() {
            let n = a.len().saturating_sub(waited - sp.waiting.len());
            a.truncate(n);
        }
        s.left.store(sp.waiting.front().map_or(0, |w| w.len() - sp.at), Relaxed);
        left as f32 / self.rate as f32
    }

    pub fn hold(&self, still: bool) {
        self.shared.held.store(still, Relaxed);
    }
}

impl Drop for Dub {
    fn drop(&mut self) {
        // What is still waiting to be said is not made any more.
        self.shared.closed.store(true, Relaxed);
    }
}

/// The model leaves almost half a second of silence before and after. Between two parts of a sentence
/// that is long, and it adds up: without it the voice stays closer to the film.
fn without_silence(pcm: &[f32], rate: usize) -> &[f32] {
    let heard = |x: &f32| x.abs() > 0.008;
    let (Some(a), Some(b)) = (pcm.iter().position(heard), pcm.iter().rposition(heard)) else { return &[] };
    &pcm[a.saturating_sub(rate / 25)..(b + rate / 8).min(pcm.len())]
}

/// The same words in less time, at the same pitch: short pieces of the voice are laid over each other a
/// little closer together, each moved by a hair to where its waves fit the piece before.
fn faster(pcm: &[f32], rate: usize, by: f32) -> Vec<f32> {
    let (half, reach) = (rate / 66, rate as isize / 100);
    if by < 1.02 || pcm.len() < 4 * half {
        return pcm.to_vec();
    }
    let at = |i: isize| if i < 0 { 0.0 } else { pcm.get(i as usize).copied().unwrap_or(0.0) };
    let mut out = pcm[..half].to_vec();
    // Where the piece before would go on.
    let mut next = half as isize;
    for k in 1.. {
        let middle = (k as f32 * half as f32 * by) as isize;
        if middle >= pcm.len() as isize {
            break;
        }
        // Every fourth sample tells enough, and first only every fourth place.
        let fits = |d: &isize| {
            let (mut same, mut loud) = (0f32, 1e-6f32);
            for i in (0..half as isize).step_by(4) {
                let x = at(middle + d + i);
                same += x * at(next + i);
                loud += x * x;
            }
            same / loud.sqrt()
        };
        let best = |all: &mut dyn Iterator<Item = isize>| all.max_by(|a, b| fits(a).total_cmp(&fits(b))).unwrap_or(0);
        let near = best(&mut (-reach..=reach).step_by(4));
        let from = middle + best(&mut (near - 3..=near + 3));
        for i in 0..half as isize {
            let p = i as f32 / half as f32;
            out.push(at(next + i) * (1.0 - p) + at(from + i) * p);
        }
        next = from + half as isize;
    }
    out
}

/// The voice a little over the people in the film, whatever the player's volume is.
fn voice_loudness(film: f32) -> f32 {
    // The model speaks at about 0.1 (root mean square).
    (film.clamp(0.02, 0.16) * 1.25) / 0.1
}

/// How fast to speak with this many seconds of speech still waiting.
fn speed_for(behind: f32) -> f32 {
    (SPEED + (behind - 1.0).max(0.0) * 0.12).min(FASTEST)
}

fn speak(dir: &std::path::Path, asks: Receiver<Ask>, shared: &Shared, rate: u32) {
    let mut worker: Option<Worker> = None;
    let mut waiting: VecDeque<Ask> = VecDeque::new();
    let (mut said, mut left_out, mut slowest) = (0u32, 0u32, 0u128);
    let mut waits: Vec<u64> = Vec::new();
    let load = || -> Option<Worker> {
        let made = Worker::spawn().and_then(|mut w| w.call(&json!({ "op": "voice", "dir": dir.to_string_lossy() }), Duration::from_secs(60)).map(|_| w));
        if let Err(e) = &made {
            crate::diag::log("subtitles", &format!("voice not loaded: {}", e.chars().take(100).collect::<String>()));
        }
        shared.ready.store(made.is_ok(), Relaxed);
        made.ok()
    };
    // Loaded again when it is lost in the middle of a film, but not for ever.
    let mut tries = 4;
    while !shared.closed.load(Relaxed) {
        if worker.is_none() {
            tries -= 1;
            worker = if tries > 0 { load() } else { None };
            if worker.is_none() {
                shared.silent.store(true, Relaxed);
                break;
            }
            continue;
        }
        match waiting.is_empty() {
            true => match asks.recv() {
                Ok(a) => waiting.push_back(a),
                Err(_) => break,
            },
            false => {}
        }
        waiting.extend(asks.try_iter());
        let playing = shared.left.load(Relaxed) as f32 / rate as f32;
        let unsaid = |w: &VecDeque<Ask>| w.iter().map(|a| a.text.chars().count()).sum::<usize>() as f32 / CHARS_PER_SECOND;
        while waiting.len() > 1 && playing + unsaid(&waiting) / FASTEST > TOO_FAR {
            waiting.pop_front();
            left_out += 1;
        }
        let Some(ask) = waiting.pop_front() else { continue };
        // The film took over meanwhile, or went somewhere else.
        if ask.round != shared.round.load(Relaxed) {
            continue;
        }
        let behind = playing + unsaid(&waiting);
        let Some(w) = worker.as_mut() else { continue };
        let t = Instant::now();
        // Fewer rounds sound a little rougher and are made in two thirds of the time.
        let steps = if ask.clip.is_none() && playing < 0.4 && !waiting.is_empty() { 3 } else { 5 };
        let speed = ask.clip.as_ref().map_or(speed_for(behind), |c| c.speed);
        let calm = speed.min(MODEL_SPEED);
        let r = w.call(&json!({ "op": "say", "text": ask.text, "lang": ask.lang, "voice": ask.voice, "speed": calm, "steps": steps }), Duration::from_secs(20));
        slowest = slowest.max(t.elapsed().as_millis());
        let made = r.and_then(|r| {
            let from = r["rate"].as_u64().ok_or("no rate")? as i32;
            Ok((from, crate::speech_worker::pcm_from_b64(r["pcm"].as_str().unwrap_or(""))?))
        });
        match made {
            Ok((from, pcm)) => {
                let pcm = faster(without_silence(&pcm, from as usize), from as usize, speed / calm);
                let pcm = if from as u32 == rate { pcm } else { LinearResampler::create(from, rate as i32).map(|r| r.resample(&pcm, true)).unwrap_or_default() };
                if ask.round != shared.round.load(Relaxed) {
                    continue;
                }
                if let Some(c) = &ask.clip {
                    let seconds = pcm.len() as f32 / rate as f32;
                    if let Ok(mut clips) = shared.clips.lock() {
                        clips.insert(c.id, pcm);
                    }
                    said += 1;
                    let _ = c.made.send(seconds);
                    continue;
                }
                if pcm.is_empty() {
                    continue;
                }
                said += 1;
                waits.push(ask.came.elapsed().as_millis() as u64);
                if let Ok(mut s) = shared.speech.lock() {
                    if let Ok(mut a) = shared.asked.lock() {
                        a.push_back(ask.came);
                    }
                    shared.left.fetch_add(pcm.len(), Relaxed);
                    s.waiting.push_back(pcm);
                }
            }
            Err(e) => {
                crate::diag::log("subtitles", &format!("voice: {}", e.chars().take(100).collect::<String>()));
                worker = None;
                shared.ready.store(false, Relaxed);
            }
        }
    }
    waits.sort_unstable();
    crate::diag::log("subtitles", &format!("voice ended: said={said} left out={left_out} made in {}ms, slowest {slowest}ms, holes in the film={}", waits.get(waits.len() / 2).copied().unwrap_or(0), shared.gaps.load(Relaxed)));
}

/// Is it a man or a woman who speaks? From the pitch of the last seconds, so that the voice of the
/// translation is of the same kind.
#[derive(Default)]
pub struct Pitch {
    heard: VecDeque<f32>,
    tail: Vec<f32>,
    low: Option<bool>,
}

impl Pitch {
    const KEEP: usize = 60;
    /// 16 kHz, evened out in loudness.
    pub fn hear(&mut self, chunk: &[f32]) {
        self.tail.extend_from_slice(chunk);
        if self.tail.len() < 960 {
            return;
        }
        let x = &self.tail[self.tail.len() - 960..];
        const N: usize = 640;
        let energy = |a: usize| x[a..a + N].iter().map(|v| v * v).sum::<f32>();
        let e = energy(0);
        if e / N as f32 > 0.0009 {
            let (mut best, mut lag) = (0f32, 0usize);
            // 65 to 340 Hz.
            for l in 47..=246 {
                let c: f32 = (0..N).map(|i| x[i] * x[i + l]).sum();
                let r = c / (e * energy(l)).sqrt().max(1e-9);
                // The shortest period that fits: twice and three times as long fits as well.
                if r > best + 0.02 {
                    (best, lag) = (r, l);
                }
            }
            if best > 0.8 {
                self.heard.push_back(16000.0 / lag as f32);
                if self.heard.len() > Self::KEEP {
                    self.heard.pop_front();
                }
            }
        }
        self.tail.clear();
    }

    /// Unknown at the beginning. In between it stays what it was.
    pub fn is_low(&mut self) -> Option<bool> {
        if self.heard.len() >= 8 {
            let mut all: Vec<f32> = self.heard.iter().copied().collect();
            all.sort_by(f32::total_cmp);
            let middle = all[all.len() / 2];
            if middle < 152.0 {
                self.low = Some(true);
            } else if middle > 172.0 {
                self.low = Some(false);
            }
        }
        self.low
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn tone(hz: f32, seconds: f32) -> Vec<f32> {
        (0..(16000.0 * seconds) as usize)
            .map(|i| (1..6).map(|k| (i as f32 / 16000.0 * hz * k as f32 * std::f32::consts::TAU).sin() / k as f32).sum::<f32>() * 0.15)
            .collect()
    }

    #[test]
    fn low_and_high_voices_are_told_apart() {
        let mut p = Pitch::default();
        assert_eq!(p.is_low(), None);
        tone(115.0, 6.0).chunks(1600).for_each(|c| p.hear(c));
        assert_eq!(p.is_low(), Some(true));
        tone(210.0, 6.0).chunks(1600).for_each(|c| p.hear(c));
        assert_eq!(p.is_low(), Some(false));
        vec![0f32; 48000].chunks(1600).for_each(|c| p.hear(c));
        assert_eq!(p.is_low(), Some(false), "silence changes nothing");
    }

    #[test]
    fn the_film_is_not_kept_soft_for_nobody() {
        assert!(!waits(5000, 4900, 0), "the voice has said nothing yet, or was told to forget");
        assert!(waits(9000, 8900, 7000), "between two sentences");
        assert!(waits(9000, 6500, 8000), "a breath");
        assert!(!waits(9000, 8900, 5000), "people talk, and no voice comes");
        assert!(!waits(9000, 5000, 8900), "nobody talks any more");
        // Somebody talks without a break, and the voice stops at 10 s: soft for a moment, then loud, once.
        let soft: Vec<bool> = (0..200u64).map(|i| i * 100).map(|now| waits(now, now, now.min(10_000))).collect();
        assert_eq!(soft.windows(2).filter(|w| w[0] != w[1]).count(), 2);
        assert_eq!(soft.iter().rposition(|x| *x), Some(129));
    }

    /// So long nobody listened while the voice was switched on, until 1.0.116. Plays only silence. By hand:
    /// `cargo test --bin vibetranslate how_long_the_speakers_take -- --ignored --nocapture`
    #[test]
    #[ignore]
    fn how_long_the_speakers_take() {
        for n in 0..4 {
            let t = Instant::now();
            let d = Dub::start(std::env::temp_dir()).unwrap();
            let open = t.elapsed();
            while d.shared.played.load(Relaxed) == 0 && t.elapsed() < Duration::from_secs(5) {
                std::thread::sleep(Duration::from_millis(1));
            }
            println!("{n}: open after {}ms, playing after {}ms", open.as_millis(), t.elapsed().as_millis());
        }
    }

    #[test]
    fn the_film_passes_unchanged() {
        let t = Through::new();
        let mut r = Reader { part: 0.0, going: false, apart: 1200, gaps: 0 };
        let (mut n, mut out) = (0usize, vec![]);
        for _ in 0..200 {
            t.write((0..512).map(|_| { n += 1; [n as f32 / 1e6, -(n as f32) / 1e6] }));
            out.extend((0..512).map(|_| r.next(&t, 1.0)));
        }
        let first = out.iter().position(|f| f[0] != 0.0).unwrap();
        assert!(first <= 1536);
        assert!(out[first..].windows(2).all(|w| (w[1][0] - w[0][0] - 1e-6).abs() < 1e-7 && w[1][0] == -w[1][1]));
        assert_eq!(r.gaps, 0);
    }

    #[test]
    fn slow_headsets_and_large_blocks_leave_no_gaps() {
        // The rates of the tap and of the speakers, and how much each takes at once.
        for (from, block, to, frames) in [(48000, 512, 48000, 512), (16000, 512, 16000, 512), (48000, 512, 24000, 512), (48000, 512, 16000, 512), (48000, 512, 48000, 2048), (44100, 1024, 48000, 480), (96000, 512, 48000, 1024), (768000, 512, 768000, 512)] {
            let t = Through::new();
            t.rate.store(from, Relaxed);
            let mut r = Reader { part: 0.0, going: false, apart: 0, gaps: 0 };
            let step = from as f64 / to as f64;
            let (mut wrote, mut early) = (0u64, 0);
            for n in 0..(to as u64 * 20 / frames) {
                // Everything the tap brought until this callback of the speakers.
                while (wrote + 1) * block * to as u64 <= n * frames * from as u64 {
                    t.write((0..block).map(|_| [0.1, 0.1]));
                    wrote += 1;
                }
                r.apart = r.apart.max(t.apart(frames as f64 * step));
                (0..frames).for_each(|_| { r.next(&t, step); });
                if n * frames < to as u64 {
                    early = r.gaps;
                }
            }
            assert_eq!(r.gaps, early, "{from} by {block} to {to} by {frames}");
        }
    }

    #[test]
    fn clocks_that_differ_stay_together() {
        // The tap runs 0.1 % faster than the speakers, then slower; and from 44.1 to 48 kHz.
        for (written, step) in [(1001, 1.0), (999, 1.0), (919, 44100.0 / 48000.0)] {
            let t = Through::new();
            let mut r = Reader { part: 0.0, going: false, apart: 2400, gaps: 0 };
            for _ in 0..20000 {
                t.write((0..written).map(|_| [0.1, 0.1]));
                (0..1000).for_each(|_| { r.next(&t, step); });
            }
            assert!(r.gaps == 0, "{} gaps with {written}", r.gaps);
            let there = t.wrote.load(Relaxed).wrapping_sub(t.read.load(Relaxed));
            assert!(there < 2400 * 4, "{there} behind with {written}");
        }
    }

    #[test]
    fn the_silence_around_the_voice_goes() {
        let mut x = vec![0.001f32; 1000];
        x.extend(vec![0.2; 500]);
        x.extend(vec![0.0; 1000]);
        assert_eq!(without_silence(&x, 1000).len(), 500 + 40 + 124);
        assert!(without_silence(&x[..900], 1000).is_empty());
    }

    #[test]
    fn faster_keeps_the_pitch_and_the_end() {
        // A tone that ends in a higher one: both are still there, as high as they were, in less time.
        let hz = |x: &[f32]| x.windows(2).filter(|w| w[0] < 0.0 && w[1] >= 0.0).count() as f32 * 16000.0 / x.len() as f32;
        let mut x = tone(140.0, 2.0);
        x.extend(tone(220.0, 0.5));
        for by in [1.1, 1.4, 1.7] {
            let y = faster(&x, 16000, by);
            assert!((y.len() as f32 * by / x.len() as f32 - 1.0).abs() < 0.03, "{by}: {} of {}", y.len(), x.len());
            let (a, b) = (hz(&y[2000..12000]), hz(&y[y.len() - 3000..y.len() - 600]));
            assert!((a - 140.0).abs() < 8.0 && (b - 220.0).abs() < 14.0, "{by}: {a} and {b} Hz");
            // No clicks: nothing jumps more than it did.
            let jump = |x: &[f32]| x.windows(2).map(|w| (w[1] - w[0]).abs()).fold(0.0, f32::max);
            assert!(jump(&y) < jump(&x) * 1.2, "{by}: {} against {}", jump(&y), jump(&x));
        }
        assert_eq!(faster(&x, 16000, 1.0), x);
    }

    #[test]
    fn a_sentence_that_has_begun_is_said_to_its_end() {
        let clip = |start| Timed { start, round: 1, pcm: vec![0.1; 1000] };
        let mut s = Speech { timed: [clip(500), clip(1600)].into(), ..Default::default() };
        assert_eq!(s.finish(900, 2), 600);
        assert!(s.timed.len() == 1 && s.timed[0].round == 2, "only the one that has begun, and it goes on");
        let mut s = Speech { timed: [clip(500)].into(), ..Default::default() };
        assert_eq!((s.finish(400, 2), s.timed.len()), (0, 0), "not begun yet");
        let mut s = Speech { waiting: [vec![0.1; 800], vec![0.1; 900]].into(), at: 300, ..Default::default() };
        assert_eq!((s.finish(0, 2), s.waiting.len()), (500, 1), "the slower voice, too");
        let mut s = Speech { waiting: [vec![0.1; 800]].into(), ..Default::default() };
        assert_eq!((s.finish(0, 2), s.waiting.len()), (0, 0));
    }

    #[test]
    fn it_hurries_when_it_is_behind() {
        assert!(speed_for(0.0) == SPEED && speed_for(4.0) > SPEED && speed_for(60.0) == FASTEST);
    }
}
