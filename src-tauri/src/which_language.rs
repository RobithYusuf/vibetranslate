//! Which language is spoken in what the computer plays, so that subtitles that listen for another one
//! can say so. Only a hint: nothing is ever switched by it.
//!
//! A small model of its own (tinylid, by the makers of TinyASR). Measured on public recordings in the
//! eleven languages of the subtitles, five seconds of speech each: a guess above SURE was never wrong;
//! Indonesian is often below it. One guess takes about 0.1 s, so there are few of them: some at the
//! beginning and after a pause (it may be another film), then one a minute.
use tinyasr::lid::{Mode, Model};

const SR: usize = 16_000;
/// So much speech for one guess. Longer costs more and is hardly surer.
const SPEECH: usize = 5 * SR;
/// Speech is looked for in this much sound at most, and then in the newer half of it.
const LONGEST: usize = 30 * SR;
const SURE: f32 = 0.8;
/// Not a sound for this long: the film was paused, or another one begins.
const PAUSE: usize = SR;

/// Seconds of sound until the next guess: once it is clear, …
const CLEAR: usize = 60;
/// … while the message stands (it covers the subtitles), …
const TOLD: usize = 15;
/// … and after so many guesses that told nothing.
const UNCLEAR: [usize; 7] = [0, 0, 0, 5, 10, 20, 40];

/// What one guess says.
#[derive(Clone, Copy, PartialEq, Debug)]
enum Guess {
    /// The language that is listened to, or one so close to it that it is taken for it.
    Same { sure: bool },
    /// Surely another one of ours.
    Other(&'static str),
    Unclear,
}

/// What the guesses say together.
#[derive(Default)]
struct Verdict {
    /// The other language of the last guess, if that was sure.
    before: Option<&'static str>,
    told: Option<&'static str>,
    /// Guesses in a row for the language that is listened to; a sure one counts twice.
    same: usize,
    unclear: usize,
}

impl Verdict {
    /// The news, if there is any (None in it: it is the right language after all), and the seconds to rest.
    fn take(&mut self, guess: Guess) -> (Option<Option<&'static str>>, usize) {
        let before = self.before.take();
        let mut news = None;
        match guess {
            Guess::Same { sure } => {
                self.unclear = 0;
                self.same += if sure { 2 } else { 1 };
                if self.same >= 2 && self.told.take().is_some() {
                    news = Some(None);
                }
            }
            Guess::Other(lang) => {
                (self.same, self.unclear, self.before) = (0, 0, Some(lang));
                // The message covers the subtitles: only when two in a row say the same.
                if before != Some(lang) {
                    return (None, 0);
                }
                if self.told != Some(lang) {
                    self.told = Some(lang);
                    news = Some(self.told);
                }
            }
            Guess::Unclear => {
                self.same = 0;
                self.unclear += 1;
            }
        }
        let rest = match guess {
            _ if self.told.is_some() => TOLD,
            Guess::Unclear => *UNCLEAR.get(self.unclear - 1).unwrap_or(&CLEAR),
            Guess::Same { sure: false } if self.same < 2 => 0,
            _ => CLEAR,
        };
        (news, rest)
    }
}

pub struct WhichLanguage {
    model: Model,
    from: String,
    ours: Vec<&'static str>,
    verdict: Verdict,
    sound: Vec<f32>,
    /// Look for speech again once there is this much sound.
    enough: usize,
    /// Samples to let pass before the next guess.
    rest: usize,
    /// Samples without any sound.
    hush: usize,
}

impl WhichLanguage {
    /// `vad`: the voice detector of the live model. `from`: the language that is listened to, `ours`: those that can be.
    pub fn load(file: &std::path::Path, vad: &std::path::Path, from: &str, ours: Vec<&'static str>) -> Result<Self, String> {
        let mut model = Model::from_bytes(&crate::live_small::unzip(file)?).map_err(|e| format!("language model: {e}"))?;
        model.set_vad(&crate::live_small::unzip(vad)?).map_err(|e| format!("voice detector: {e}"))?;
        Ok(Self { model, from: from.into(), ours, verdict: Verdict::default(), sound: vec![], enough: SPEECH, rest: 0, hush: 0 })
    }

    /// The next piece of sound (16 kHz). Now and then there is news: another language is spoken, or
    /// (None in it) not any more.
    pub fn hear(&mut self, samples: &[f32]) -> Option<Option<&'static str>> {
        if samples.iter().all(|&x| x == 0.0) {
            self.hush += samples.len();
            return None;
        }
        if std::mem::take(&mut self.hush) >= PAUSE {
            self.again(0);
        }
        if self.rest > 0 {
            self.rest = self.rest.saturating_sub(samples.len());
            return None;
        }
        self.sound.extend_from_slice(samples);
        if self.sound.len() < self.enough {
            return None;
        }
        let speech = self.model.speech(&self.sound).unwrap_or_default();
        if speech.len() < SPEECH {
            if self.sound.len() >= LONGEST {
                self.sound.drain(..self.sound.len() - LONGEST / 2);
            }
            // Not before the rest of it can be there.
            self.enough = self.sound.len() + (SPEECH - speech.len()).max(SR);
            return None;
        }
        let guess = self.guess(&speech[..SPEECH]);
        let (news, rest) = self.verdict.take(guess);
        self.again(rest * SR);
        news
    }

    fn again(&mut self, rest: usize) {
        self.rest = rest;
        self.enough = SPEECH;
        self.sound.clear();
    }

    fn guess(&self, speech: &[f32]) -> Guess {
        let probs = self.model.predict(speech, Mode::Fast);
        let Some(&(top, p)) = self.model.top(&probs, 1).first() else { return Guess::Unclear };
        let names = self.model.languages();
        // Malay beside Indonesian, Ukrainian beside Russian.
        let near = |a: &str| names.iter().position(|l| l == a).is_some_and(|i| self.model.sisters(i).iter().any(|&s| names[s] == self.from));
        if top == self.from || near(top) {
            return Guess::Same { sure: p > SURE };
        }
        match self.ours.iter().find(|l| **l == top) {
            Some(lang) if p > SURE => Guess::Other(lang),
            _ => Guess::Unclear,
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    const SAME: Guess = Guess::Same { sure: true };
    const PERHAPS: Guess = Guess::Same { sure: false };

    #[test]
    fn it_takes_two_sure_guesses_in_a_row() {
        let mut v = Verdict::default();
        assert_eq!(v.take(Guess::Other("ja")), (None, 0));
        assert_eq!(v.take(Guess::Other("ja")), (Some(Some("ja")), TOLD));
        assert_eq!(v.take(Guess::Other("ja")), (None, TOLD), "told once");
        for between in [Guess::Unclear, SAME, PERHAPS, Guess::Other("ko")] {
            let mut v = Verdict::default();
            v.take(Guess::Other("ja"));
            assert_eq!(v.take(between).0, None);
            assert_eq!(v.take(Guess::Other("ja")).0, None, "{between:?} was between them");
        }
    }

    #[test]
    fn it_is_taken_back_when_the_language_is_right_again() {
        for back in [vec![SAME], vec![PERHAPS, PERHAPS]] {
            let mut v = Verdict::default();
            v.take(Guess::Other("ja"));
            v.take(Guess::Other("ja"));
            assert_eq!(v.take(Guess::Unclear), (None, TOLD), "that says nothing");
            let news: Vec<_> = back.iter().map(|&g| v.take(g).0).collect();
            assert_eq!(news.last(), Some(&Some(None)));
            assert_eq!(v.take(SAME), (None, CLEAR));
        }
    }

    #[test]
    fn it_guesses_seldom_once_it_is_clear_or_hopeless() {
        let mut v = Verdict::default();
        assert_eq!(v.take(SAME).1, CLEAR);
        let mut v = Verdict::default();
        assert_eq!((v.take(PERHAPS).1, v.take(PERHAPS).1), (0, CLEAR), "Indonesian is seldom sure");
        let mut v = Verdict::default();
        let rests: Vec<_> = (0..9).map(|_| v.take(Guess::Unclear).1).collect();
        assert_eq!(rests, [0, 0, 0, 5, 10, 20, 40, CLEAR, CLEAR]);
    }

    /// With the model and recordings, by hand: `VT_LID=<tinylid.bin.gz> VT_VAD=<silero_vad.onnx.gz>
    /// VT_PCM=<raw 16 kHz mono s16le> VT_FROM=en cargo test --bin vibetranslate tells_the_language -- --ignored --nocapture`
    #[test]
    #[ignore]
    fn tells_the_language() {
        let var = |k: &str| std::env::var(k).unwrap();
        let mut w = WhichLanguage::load(var("VT_LID").as_ref(), var("VT_VAD").as_ref(), &var("VT_FROM"), crate::stt::live_languages()).unwrap();
        let sound: Vec<f32> = std::fs::read(var("VT_PCM")).unwrap().chunks_exact(2).map(|b| i16::from_le_bytes([b[0], b[1]]) as f32 / 32768.0).collect();
        for (i, piece) in sound.chunks(SR / 10).enumerate() {
            if let Some(news) = w.hear(piece) {
                println!("{:.1}s {news:?}", (i + 1) as f32 / 10.0);
            }
        }
    }
}
