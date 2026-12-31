//! When a dictation ends by itself: whether somebody is speaking (`Ears`), and how long nobody has (`Pause`).
//! Tried with recordings in native_audio.rs (`pauses_by_microphone`).
use sherpa_onnx::VoiceActivityDetector;

use crate::native_audio::{vad_at, Boost, SR};

/// The pause that ends a recording, counted here. The detector cannot be left to count it: once somebody has talked for
/// 20 seconds in one go it takes a tenth of a second for the end, whatever was asked of it, and it cut them off in the
/// middle of a sentence. It is only asked whether there is a voice right now.
pub(crate) struct Pause {
    pub(crate) wanted_ms: f64,
    run_ms: f64,    // this stretch of voice
    pub(crate) voiced_ms: f64, // all of them
    quiet_ms: f64,
    pub(crate) spoken: bool,
    hinted: bool,
    /// Also a voice in pieces is somebody speaking: for whoever goes on listening, to soft and short sentences.
    pub(crate) pieces: bool,
}

/// How long the detector goes on saying "voice" after one, and how short a word may be and still count.
const VOICE_TAIL_MS: f64 = 250.0;
const VOICE_FROM_MS: f64 = 100.0;
/// A knock or a cough at the start is not yet somebody speaking.
const SPOKEN_FROM_MS: f64 = 400.0;
const PIECES_FROM_MS: f64 = 900.0;

impl Pause {
    pub(crate) fn new(wanted_ms: u32) -> Self {
        Self { wanted_ms: wanted_ms as f64, run_ms: 0.0, voiced_ms: 0.0, quiet_ms: 0.0, spoken: false, hinted: false, pieces: false }
    }

    /// For the next sentence.
    pub(crate) fn anew(&self) -> Self {
        Self { pieces: self.pieces, ..Self::new(self.wanted_ms as u32) }
    }

    /// The next `ms` of sound, with a voice in it or not. True once the pause is as long as it was asked to be.
    pub(crate) fn over(&mut self, voice: bool, ms: f64) -> bool {
        if voice {
            self.run_ms += ms;
            self.voiced_ms += ms;
            self.quiet_ms = VOICE_TAIL_MS;
            self.hinted = false;
            // In one go, or in pieces: soft syllables between loud ones are not always counted.
            self.spoken |= self.run_ms >= SPOKEN_FROM_MS + VOICE_TAIL_MS || (self.pieces && self.voiced_ms >= PIECES_FROM_MS);
            return false;
        }
        self.run_ms = 0.0;
        self.quiet_ms += ms;
        self.spoken && self.quiet_ms >= self.wanted_ms
    }
}

impl Pause {
    /// There was a sound like a voice, too short for a sentence, and nothing came after it: a cough, or one short word.
    pub(crate) fn only_a_sound(&self) -> bool {
        !self.spoken && self.voiced_ms > 0.0 && self.quiet_ms >= self.wanted_ms
    }

    /// Once in every silence, long before it counts as the end: the sentence may be over. Whoever only took a breath goes on.
    pub(crate) fn perhaps(&mut self, after_ms: f64) -> bool {
        let now = self.spoken && !self.hinted && self.quiet_ms >= after_ms;
        self.hinted |= now;
        now
    }
}

/// Whose voice it is, by how loud: whoever sits at the microphone, or a film and people further away. A film that talks on
/// would keep the user's sentence open until it takes a breath, and its words would get into theirs.
#[derive(Default)]
pub(crate) struct Whose {
    /// Of the last moment.
    power: f64,
    loud_ms: f64,
    /// The one at the microphone has said something in this sentence.
    pub(crate) close: bool,
}

/// Shorter than this it was a key or the mouse.
const CLOSE_FROM_MS: f64 = 80.0;
const MOMENT_MS: f64 = 90.0;
const ALONE_FROM_MS: f64 = 200.0;
const REST_DB: f64 = -48.0;

impl Whose {
    /// The microphone leaves out what the computer plays: any voice in it is somebody's in the room. `speaks`: the detector
    /// hears one. Longer than for loudness, and not for the faint rest that is left of what the computer plays.
    pub(crate) fn alone(&mut self, sound: &[f32], ms: f64, speaks: bool) {
        let now = sound.iter().map(|x| (x * x) as f64).sum::<f64>() / sound.len().max(1) as f64;
        self.power += (now - self.power) * (1.0 - (-ms / MOMENT_MS).exp());
        self.loud_ms = if speaks && 10.0 * self.power.max(1e-10).log10() >= REST_DB { self.loud_ms + ms } else { 0.0 };
        self.close |= self.loud_ms >= ALONE_FROM_MS;
    }

    /// The next `ms` of sound. `border`: softer than this, in dB, it is somebody else; none: that is not known yet.
    /// False: it is a voice, but not the one that this sentence belongs to.
    pub(crate) fn counts(&mut self, sound: &[f32], ms: f64, border: Option<f64>) -> bool {
        let now = sound.iter().map(|x| (x * x) as f64).sum::<f64>() / sound.len().max(1) as f64;
        self.power += (now - self.power) * (1.0 - (-ms / MOMENT_MS).exp());
        let Some(border) = border else { return true };
        let loud = 10.0 * self.power.max(1e-10).log10() >= border;
        self.loud_ms = if loud { self.loud_ms + ms } else { 0.0 };
        self.close |= self.loud_ms >= CLOSE_FROM_MS;
        loud || !self.close
    }
}

/// Below this the detector says "nobody": half of what is usual. In doubt somebody is still talking.
const EAR_FROM: f32 = 0.25;

/// Whether somebody is speaking right now, for the end that comes by itself. Two ears, because each one alone cut
/// people off: one is as loud as it can be made, for a weak microphone in a laptop and for the last words of a
/// sentence, which get softer; but after a knock on the table it is deaf for seconds. The other hardly minds a knock.
pub(crate) struct Ears {
    near: VoiceActivityDetector,
    far: VoiceActivityDetector,
    usual: Boost,
    held: f32,
    gain: f32,
    carry: Vec<f32>,
    speaks: bool,
    // How loud the voice and the room were, for the log.
    voice: (f64, u64),
    room: (f64, u64),
}

impl Ears {
    pub(crate) fn new(model: &str) -> Option<Self> {
        let ear = || vad_at(model, VOICE_TAIL_MS as f32 / 1000.0, VOICE_FROM_MS as f32 / 1000.0, EAR_FROM);
        // Side by side: each takes some 50 ms, and somebody is about to speak.
        let (near, far) = std::thread::scope(|s| {
            let other = s.spawn(ear);
            (ear(), other.join().ok().flatten())
        });
        Some(Self { near: near?, far: far?, usual: Boost::new(SR as f32, None), held: 0.0, gain: 1.0, carry: Vec::new(), speaks: false, voice: (0.0, 0), room: (0.0, 0) })
    }

    /// `raw`: 16 kHz, as the microphone gave it.
    pub(crate) fn hear(&mut self, raw: &[f32]) -> bool {
        let heard = |v: &VoiceActivityDetector, c: &[f32]| {
            v.accept_waveform(c);
            while v.front().is_some() {
                v.pop();
            }
            v.detected()
        };
        self.carry.extend_from_slice(raw);
        while self.carry.len() >= SR / 100 {
            let mut c: Vec<f32> = self.carry.drain(..SR / 100).collect();
            let power = c.iter().map(|x| (x * x) as f64).sum::<f64>();
            let usual: Vec<f32> = c.iter().map(|x| self.usual.run(*x)).collect();
            self.held = c.iter().fold(self.held * 0.9985, |m, x| m.max(x.abs()));
            let to = (0.5 / self.held.max(1e-6)).clamp(0.25, 100.0);
            self.gain = if to < self.gain { to } else { self.gain + (to - self.gain) * 0.05 };
            c.iter_mut().for_each(|x| *x = (*x * self.gain).clamp(-1.0, 1.0));
            let (near, far) = (heard(&self.near, &c), heard(&self.far, &usual));
            self.speaks = near || far;
            let to = if self.speaks { &mut self.voice } else { &mut self.room };
            *to = (to.0 + power, to.1 + c.len() as u64);
        }
        self.speaks
    }

    pub(crate) fn levels(&self) -> (i32, i32) {
        let of = |(sum, n): (f64, u64)| if n == 0 { -99 } else { (10.0 * (sum / n as f64).max(1e-10).log10()).round() as i32 };
        (of(self.voice), of(self.room))
    }
}
