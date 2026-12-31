//! Live dictation with a small model for ONE language (TinyASR, https://github.com/dkaraush/tinyasr).
//!
//! The older live model (stt_stream.rs) knows eight languages and cannot be told which one is
//! spoken, so Indonesian was now and then shown as English or Vietnamese. These know only their
//! own. Measured on the same public recordings, words wrong: Indonesian 11.9% -> 7.7%, English
//! 28.7% -> 8.0%; a 30MB download instead of 340MB.
//!
//! Three things are added to what the library gives:
//! - `Calm`: it re-reads the open sentence up to three times a second and changes its mind often.
//!   Shown as is, 108 words per 100 were replaced on screen (older model: 31); calmed, 5.
//! - `Voice`: a word with no voice near it is left out. The model turns the silence after a sentence
//!   into "Terima kasih." (their issue #29): in 45 of 160 test endings, none with this rule.
//! - the end of a dictation is not read again when the last sentence is already final.
use tinyasr::{DEFAULT_BEAM, Event, Files, Models, Options, Session, Transcription, Vad, VadState, Word};

/// A new word is shown once it has stood this long, in ms of audio.
const ADD_AFTER_MS: u64 = 400;
/// The last word heard waits longer: its sound may not be complete yet ("video" for "aplikasi").
/// Also what keeps the text calm on a slow computer, where the sentence is re-read less often.
const LAST_AFTER_MS: u64 = 1200;
/// A shown word is replaced only once its replacement has stood this long.
const REPLACE_AFTER_MS: u64 = 900;

/// How long a word waits before it is shown (ADD), as the last one (LAST), and in the place of another (REPLACE).
#[derive(Clone, Copy)]
struct Patience(u64, u64, u64);
const PATIENT: Patience = Patience(ADD_AFTER_MS, LAST_AFTER_MS, REPLACE_AFTER_MS);
/// For those who watch somebody speak (overlay.rs): a word has to be there with the voice, and may be put right after.
/// Over 194 s of Indonesian half the words came 0.3 s sooner, 21 of 100 were changed on the screen instead of 12 (58 with
/// Google in Chrome), and what stood there in the end was the same.
const EAGER: Patience = Patience(100, 400, 700);

/// How far from a voice a word may be, in seconds. Measured over 3896 words: real ones at most
/// 0.34 (the detector hears a first word a little late), invented ones at least 0.9.
const VOICE_WITHIN: f32 = 0.7;
/// Voice from this probability on. Low, so that a soft voice counts.
const VOICE_FROM: f32 = 0.2;

/// A sentence that is only a thank-you is what these models write over a breath or a pause, also right beside
/// real words, where the rule above lets it through. It is kept only when somebody speaks clearly while it is
/// said: so sure of a voice, for so many pieces of 32 ms (a quarter of a second; the words take twice that).
const SURE_FROM: f32 = 0.5;
const SURE_PIECES: usize = 8;

/// Every sentence is read once more when it is whole: the model then hears it from its beginning to its end and
/// weighs more than one reading. A third fewer mistakes: 4.9 to 5.2 words in a hundred instead of 7.7 (48
/// Indonesian recordings). It happens while the next sentence is spoken, so that only the last one is left when
/// the speaker is done. Nobody is to notice it: not begun when it would take longer than this (seconds), while
/// somebody speaks and at the end, and given up after the last of these.
const AGAIN_MEANWHILE: f32 = 0.5;
const AGAIN_AT_THE_END: f32 = 0.9;
const AGAIN_AT_MOST: f32 = 1.4;
/// A computer that has not done it yet: so many seconds for one second of speech. An M1 Max takes 0.011.
const AGAIN_GUESS: f32 = 0.03;
/// So much is gathered first (samples: eight seconds): the model needs what stands around a word.
const AGAIN_FROM: u64 = 8 * 16_000;
/// A sentence without an end is kept for it no longer than this (samples: three minutes, 12 MB).
const AGAIN_KEEPS: usize = 180 * 16_000;

/// The files of a small model's folder.
pub const VAD_FILE: &str = "silero_vad.onnx.gz";

pub struct SmallLive {
    models: &'static Models,
    lang: &'static str,
    session: Session<'static>,
    done: Vec<Word>,
    open: Vec<Word>,
    calm: Calm,
    voice: Voice,
    samples: u64,
    second: Option<Second>,
    /// The end of a subtitle that is none ("… Mrs."): it waits for the name.
    waits: String,
    /// How long a second reading of one second of speech takes on this computer.
    pace: f32,
}

/// The second reading of a dictation, as far as it has come.
#[derive(Default)]
struct Second {
    /// The sound that has not been read again yet, and which sample of the dictation it begins with.
    sound: Vec<f32>,
    from: u64,
    /// What stands so far, and for how many of the `done` words.
    words: Vec<Word>,
    taken: usize,
    /// Of so many pieces so many do come from a second reading.
    pieces: u32,
    read: u32,
}

/// Where in the audio somebody speaks.
struct Voice {
    vad: Vad,
    state: VadState,
    rest: Vec<f32>,
    /// One per 512 samples (32 ms).
    heard: Vec<bool>,
    sure: Vec<bool>,
}

impl Voice {
    fn renew(&mut self) {
        self.state = VadState::new();
        self.rest.clear();
        self.heard.clear();
        self.sure.clear();
    }

    fn push(&mut self, samples: &[f32]) {
        self.rest.extend_from_slice(samples);
        let whole = self.rest.len() / 512 * 512;
        for chunk in self.rest[..whole].chunks_exact(512) {
            let p = self.vad.chunk(&mut self.state, chunk);
            self.heard.push(p > VOICE_FROM);
            self.sure.push(p > SURE_FROM);
        }
        self.rest.drain(..whole);
    }
}

fn near_voice(heard: &[bool], start: f32, end: f32) -> bool {
    let at = |s: f32| ((s.max(0.0) * 16_000.0 / 512.0) as usize).min(heard.len());
    heard[at(start - VOICE_WITHIN)..(at(end + VOICE_WITHIN) + 1).min(heard.len())].contains(&true)
}

/// The words such a sentence is made of; with none but these in it, it is judged.
const OUTRO: [&str; 21] = [
    "terima", "kasih", "terimakasih", "makasih", "banyak", "telah", "sudah", "menonton", "ya", "semua", "semuanya", "thank", "thanks", "you", "very", "much", "so", "for", "watching", "everyone", "bye",
];

/// Which of these words nobody said: a thank-you that stands alone as a sentence and has no clear voice in it. A voice in
/// the background that it cannot make out (a film, somebody else in the room) is clear enough, and becomes a whole row of
/// them: "Terima kasih. Terima Terima kasih. Terima kasih telah menonton!" In what somebody says for themselves (`own`) the
/// stammered ones are left out in any case. Two thank-yous, or the end of a video, somebody may really dictate; who listens all the time
/// takes those out itself.
fn made_up(words: &[Word], sure: &[bool], own: bool) -> Vec<bool> {
    let mut out = vec![false; words.len()];
    let keys: Vec<String> = words.iter().map(|w| key(&w.text)).collect();
    let ends = |w: &Word| w.text.trim_end().ends_with(['.', '!', '?', '…']);
    let of_outro = |k: &String| OUTRO.contains(&k.as_str());
    // "Terima Terima": learnt, not heard.
    let learnt = |from: usize, to: usize| {
        let k = &keys[from..=to];
        k.windows(2).any(|p| p[0] == p[1] && (p[0] == "terima" || p[0] == "kasih"))
    };
    // The sentences that are nothing but a thank-you, those next to each other together.
    let (mut from, mut row): (usize, Vec<(usize, usize)>) = (0, vec![]);
    let judge = |row: &mut Vec<(usize, usize)>, out: &mut Vec<bool>| {
        let all = own && row.iter().any(|(a, b)| learnt(*a, *b));
        for (a, b) in row.drain(..) {
            // The times of the words are a little off, on either side.
            let at = |s: f32| ((s.max(0.0) * 16_000.0 / 512.0) as usize).min(sure.len());
            let voiced = || sure[at(words[a].start - 0.1)..(at(words[b].end + 0.1) + 1).min(sure.len())].iter().filter(|s| **s).count();
            if all || voiced() < SURE_PIECES {
                out[a..=b].fill(true);
            }
        }
    };
    for i in 0..words.len() {
        if !ends(&words[i]) && i + 1 < words.len() {
            continue;
        }
        // It begins with the thank-you: "Sudah, terima kasih" is an answer.
        let thanks = matches!(keys[from].as_str(), "terima" | "kasih" | "terimakasih" | "makasih" | "thank" | "thanks");
        // "Terima" alone can be an answer, "sudah" and "ya" are.
        if thanks && keys[from..=i].iter().all(of_outro) && !(i == from && keys[i] == "terima") {
            row.push((from, i));
        } else {
            judge(&mut row, &mut out);
            // Glued to the end of what was really said, without a full stop.
            let tail = (from..=i).rev().take_while(|n| of_outro(&keys[*n])).last();
            if let Some(tail) = tail.filter(|t| own && *t > from && learnt(*t, i)) {
                out[tail..=i].fill(true);
            }
        }
        from = i + 1;
    }
    judge(&mut row, &mut out);
    out
}

pub fn unzip(path: &std::path::Path) -> Result<Vec<u8>, String> {
    let file = std::fs::File::open(path).map_err(|e| format!("{}: {e}", path.display()))?;
    let mut out = Vec::new();
    std::io::Read::read_to_end(&mut flate2::read::GzDecoder::new(file), &mut out).map_err(|e| format!("{}: {e}", path.display()))?;
    Ok(out)
}

/// On a computer with much to do, macOS lets a program wait its turn, for seconds on end, although it
/// needs a third of one core. Whoever watches a film sees that: the thread that calls this goes first,
/// like the one that draws a window. (Measured with 150 programs wanting 10 cores: at most 0.2 s
/// behind the film instead of 2.6, nine times in ten 0.07 s instead of 0.75, and the same words.)
pub fn first_in_line() {
    #[cfg(target_os = "macos")]
    {
        extern "C" {
            fn pthread_set_qos_class_self_np(class: u32, relative: i32) -> i32;
        }
        const USER_INTERACTIVE: u32 = 0x21;
        // SAFETY: only changes how this thread is scheduled.
        unsafe { pthread_set_qos_class_self_np(USER_INTERACTIVE, 0) };
    }
}

/// Does `task` for each of 0..n on threads that are as much in a hurry as this one. The library's own
/// are not, and one of them that waits its turn holds up all the others.
#[cfg(target_os = "macos")]
fn side_by_side(n: usize, task: &(dyn Fn(usize) + Sync)) {
    extern "C" {
        fn dispatch_apply_f(n: usize, queue: *const std::ffi::c_void, ctx: *const std::ffi::c_void, work: extern "C" fn(*const std::ffi::c_void, usize));
    }
    extern "C" fn one(ctx: *const std::ffi::c_void, i: usize) {
        // SAFETY: `ctx` is the reference below, which outlives the call it was given to.
        let task = unsafe { &*(ctx as *const &(dyn Fn(usize) + Sync)) };
        task(i);
    }
    // SAFETY: returns only when every piece is done. No queue: that of the thread that calls.
    unsafe { dispatch_apply_f(n, std::ptr::null(), &task as *const _ as *const std::ffi::c_void, one) };
}

fn new_session(models: &'static Models, lang: &str) -> Session<'static> {
    let t0 = std::time::Instant::now();
    let options = Options {
        clock: Some(Box::new(move || t0.elapsed().as_secs_f64())),
        beam: 1,
        // Not low_cpu: it re-reads half as often, so wrong guesses stand long enough to be shown
        // (12 words per 100 replaced instead of 5). It would save about half the processor
        // time: 0.17s instead of 0.31s for a second of speech; the older model takes 0.23s.
        ..Default::default()
    };
    Session::new(models, &[lang], options)
}

impl SmallLive {
    pub fn load(dir: &std::path::Path, model_file: &str, lang: &'static str) -> Result<Self, String> {
        let (asr, vad) = (unzip(&dir.join(model_file))?, unzip(&dir.join(VAD_FILE))?);
        let voice = Voice { vad: Vad::from_onnx(&vad).map_err(|e| format!("voice detector: {e}"))?, state: VadState::new(), rest: vec![], heard: vec![], sure: vec![] };
        let mut models = Models::load(Files { asr: &asr, vad: &vad }).map_err(|e| format!("live model: {e}"))?;
        first_in_line();
        #[cfg(target_os = "macos")]
        models.set_parallel_for(2, side_by_side);
        #[cfg(not(target_os = "macos"))]
        models.set_threads(2);
        // Kept for as long as this process runs: a worker loads one live model in its life, and
        // its memory goes back to the machine when it exits.
        let models: &'static Models = Box::leak(Box::new(models));
        Ok(Self { models, lang, session: new_session(models, lang), done: vec![], open: vec![], calm: Calm::default(), voice, samples: 0, second: None, waits: String::new(), pace: AGAIN_GUESS })
    }

    /// Words are shown sooner, and put right more often.
    pub fn eager(&mut self) {
        self.calm.patience = EAGER;
    }

    /// Start the next dictation, or the next segment of one. `again`: its text is the result, so it is read twice.
    pub fn renew(&mut self, again: bool) {
        self.session = new_session(self.models, self.lang);
        self.done.clear();
        self.open.clear();
        self.calm = Calm { patience: self.calm.patience, ..Calm::default() };
        self.voice.renew();
        self.samples = 0;
        self.second = again.then(Second::default);
        self.waits.clear();
    }

    fn take(&mut self, events: Vec<Event>) {
        for event in events {
            match event {
                Event::Commit(words) => {
                    self.done.extend(parts(words));
                    self.open.clear();
                }
                Event::Replace(words) => {
                    self.done = parts(words);
                    self.open.clear();
                }
                Event::Partial { open, tail } => {
                    self.open = parts(open);
                    self.open.extend(parts(tail));
                }
                _ => {}
            }
        }
    }

    /// Feed 16 kHz mono audio; returns the text to show now.
    pub fn push(&mut self, samples: &[f32]) -> String {
        let events = self.session.push(samples);
        self.take(events);
        self.voice.push(samples);
        self.samples += samples.len() as u64;
        if let Some(second) = &mut self.second {
            second.sound.extend_from_slice(samples);
        }
        self.read_on();
        let words = self.spoken(&self.done);
        let done = words.len();
        let words = [words, self.spoken(&self.open)].concat();
        self.calm.step(&words, done, self.samples / 16)
    }

    /// The same for subtitles (subtitles.rs), which go on for hours: what has become final since the
    /// last call, and the sentence still being spoken. Nothing said before is kept.
    pub fn caption(&mut self, samples: &[f32]) -> (Vec<String>, String) {
        self.voice.push(samples);
        self.samples += samples.len() as u64;
        let mut said = Vec::new();
        for event in self.session.push(samples) {
            match event {
                Event::Commit(words) => {
                    let words = parts(words);
                    let words = self.spoken_by(&words, false);
                    self.calm.settle(words.len());
                    if !words.is_empty() {
                        let text = after(std::mem::take(&mut self.waits), &join(&words));
                        if wants_a_name(&text) { self.waits = text } else { said.push(text) }
                    }
                    self.open.clear();
                }
                Event::Partial { open, tail } => {
                    self.open = parts(open);
                    self.open.extend(parts(tail));
                }
                _ => {}
            }
        }
        let words: Vec<Word> = self.spoken_by(&self.open, false).into_iter().cloned().collect();
        let open = self.calm.step(&words.iter().collect::<Vec<_>>(), 0, self.samples / 16);
        (said, after(self.waits.clone(), &open))
    }

    /// A piece of a finished recording: its sentences with where they start and end, in seconds. Nothing
    /// is shown while it is spoken, so the model hears each sentence once, whole, and weighs more than
    /// one reading: faster than live and with fewer mistakes.
    pub fn recorded(&mut self, samples: &[f32]) -> Vec<(String, f32, f32)> {
        self.voice.renew();
        self.voice.push(samples);
        let mut out = Vec::new();
        for words in Transcription::new(self.models, samples, &[self.lang], DEFAULT_BEAM) {
            let words = parts(words);
            let words = self.spoken_by(&words, false);
            if let (Some(first), Some(last)) = (words.first(), words.last()) {
                out.push((join(&words), first.start, last.end));
            }
        }
        out
    }

    fn spoken<'a>(&self, words: &'a [Word]) -> Vec<&'a Word> {
        self.spoken_by(words, true)
    }

    /// `own`: by the one who dictates, not in a film or a recording.
    fn spoken_by<'a>(&self, words: &'a [Word], own: bool) -> Vec<&'a Word> {
        let made_up = made_up(words, &self.voice.sure, own);
        words.iter().zip(made_up).filter(|(w, no)| !no && near_voice(&self.voice.heard, w.start, w.end)).map(|(w, _)| w).collect()
    }

    /// The whole text, once the speaker is done.
    pub fn finish(&mut self) -> String {
        if !self.open.is_empty() {
            let events = self.session.finish();
            self.take(events);
        }
        join(&[self.spoken(&self.done), self.spoken(&self.open)].concat())
    }

    /// Reads the sentences that have ended since the last time once more.
    fn read_on(&mut self) {
        let Some(mut second) = self.second.take() else { return };
        if let Some(last) = self.done.get(second.taken..).and_then(|w| w.last()) {
            // A short sentence alone is read worse than with the one after it.
            let to = quiet_after(&self.voice.heard, last.end).map(|to| to.clamp(second.from, self.samples));
            if let Some(to) = to.filter(|to| to - second.from > AGAIN_FROM) {
                let words = self.done[second.taken..].to_vec();
                self.read_again(&mut second, to, words, AGAIN_MEANWHILE);
                second.taken = self.done.len();
            }
        }
        if second.sound.len() > AGAIN_KEEPS {
            second.from += second.sound.len() as u64;
            second.sound.clear();
        }
        self.second = Some(second);
    }

    /// The sound up to `to`, of which `first` was understood while it was spoken: the better of the two readings.
    fn read_again(&mut self, second: &mut Second, to: u64, first: Vec<Word>, within: f32) {
        let sound: Vec<f32> = second.sound.drain(..((to - second.from) as usize).min(second.sound.len())).collect();
        let (from, long) = (second.from as f32 / 16_000.0, sound.len() as f32 / 16_000.0);
        second.from = to;
        second.pieces += u32::from(!first.is_empty());
        let words = if first.is_empty() || long * self.pace > within { None } else { self.hear_again(&sound, from, long) };
        match words.filter(|w| better(&join(&self.spoken(&first)), &join(&self.spoken(w)))) {
            Some(words) => {
                second.read += 1;
                second.words.extend(words);
            }
            None => second.words.extend(first),
        }
    }

    fn hear_again(&mut self, sound: &[f32], from: f32, long: f32) -> Option<Vec<Word>> {
        let t0 = std::time::Instant::now();
        let mut words = Vec::new();
        for sentence in Transcription::new(self.models, sound, &[self.lang], DEFAULT_BEAM) {
            words.extend(parts(sentence));
            if t0.elapsed().as_secs_f32() > AGAIN_AT_MOST {
                // Remembered, so that the next one is not even begun.
                self.pace = self.pace.max(AGAIN_AT_MOST / long);
                return None;
            }
        }
        for w in &mut words {
            w.start += from;
            w.end += from;
        }
        // Not from one sentence alone: a busy moment is not a slow computer.
        self.pace += (t0.elapsed().as_secs_f32() / long.max(1.0) - self.pace) * 0.3;
        Some(words)
    }

    /// What the text would be if nothing more came, the second reading included. Nothing is ended by it.
    pub fn peek(&mut self) -> String {
        let first: Vec<Word> = self.done.iter().chain(&self.open).cloned().collect();
        let Some(second) = &self.second else { return join(&self.spoken(&first)) };
        let (sound, from, mut words) = (second.sound.clone(), second.from as f32 / 16_000.0, second.words.clone());
        let (rest, long) = (first.get(second.taken..).unwrap_or_default().to_vec(), sound.len() as f32 / 16_000.0);
        let again = if rest.is_empty() || long * self.pace > AGAIN_AT_THE_END { None } else { self.hear_again(&sound, from, long) };
        words.extend(again.filter(|w| better(&join(&self.spoken(&rest)), &join(&self.spoken(w)))).unwrap_or(rest));
        join(&self.spoken(&words))
    }

    /// The whole text after its second reading, to be asked for after `finish`, whose text stays where this has
    /// nothing better: a slow computer, or a dictation that was not to be read twice.
    pub fn again(&mut self) -> Option<(String, u32, u32)> {
        let mut second = self.second.take()?;
        let rest: Vec<Word> = self.done.get(second.taken..).unwrap_or_default().iter().chain(&self.open).cloned().collect();
        self.read_again(&mut second, self.samples, rest, AGAIN_AT_THE_END);
        let text = join(&self.spoken(&second.words));
        (second.read > 0 && !text.is_empty()).then_some((text, second.read, second.pieces))
    }
}

/// The middle of the silence after a word, as a sample: the times of the words say when the model was sure of
/// them, not when they were over. None where the next sentence follows without a breath: cut there, its first
/// words would be written twice. `heard`: one per 512 samples.
fn quiet_after(heard: &[bool], end: f32) -> Option<u64> {
    let word = ((end * 16_000.0 / 512.0) as usize).min(heard.len());
    // Half a second for the rest of the word itself, then at least a quarter of one in which nobody speaks.
    let from = word + heard[word..].iter().take(16).position(|v| !v)?;
    let long = heard[from..].iter().take_while(|v| !**v).count();
    // No more than half a second of it: a long pause belongs to nobody.
    (long >= 8).then_some((from + (long / 2).min(16)) as u64 * 512)
}

/// Whether a second reading may take the place of the first: not when much of it went missing, or came from nowhere.
fn better(first: &str, second: &str) -> bool {
    let (a, b) = (first.chars().count(), second.chars().count());
    b * 10 >= a * 6 && b * 10 <= a * 13 + 200
}

/// A letter of a script that is written without spaces: Chinese, and the three of Japanese.
fn wide(c: char) -> bool {
    matches!(c, '\u{3040}'..='\u{30ff}' | '\u{3400}'..='\u{9fff}' | '\u{f900}'..='\u{faff}' | '\u{3005}'..='\u{3007}' | '\u{ff66}'..='\u{ff9f}')
}

/// Japanese comes as one "word" from breath to breath. Everything here goes word by word, and it
/// would only be seen when the sentence is over: so letter by letter, each at its share of the time.
fn parts(words: Vec<Word>) -> Vec<Word> {
    let mut out = Vec::with_capacity(words.len());
    for mut w in words {
        // The library ends every sentence with a full stop, also one that has its own.
        for own in ['。', '！', '？'] {
            if let Some(at) = w.text.rfind(own).filter(|at| w.text[at + own.len_utf8()..] == *".") {
                w.text.truncate(at + own.len_utf8());
            }
        }
        if !w.text.chars().any(wide) {
            out.push(w);
            continue;
        }
        let all: Vec<char> = w.text.chars().collect();
        let each = (w.end - w.start).max(0.0) / all.len() as f32;
        let from = out.len();
        let mut opened = false; // a bracket belongs to what comes after it
        for (i, &c) in all.iter().enumerate() {
            let before = i.checked_sub(1).map(|k| all[k]);
            let sticks = i > 0 && (opened || !wide(c) && (!c.is_alphanumeric() || before.is_some_and(|b| b.is_alphanumeric() && !wide(b))));
            let opens = matches!(c, '「' | '『' | '（' | '《' | '〈' | '【' | '“' | '(');
            if sticks && !opens {
                let last: &mut Word = out.last_mut().expect("there is one before it");
                last.text.push(c);
                last.end = w.start + each * (i + 1) as f32;
            } else {
                out.push(Word { text: c.into(), start: w.start + each * i as f32, end: w.start + each * (i + 1) as f32, join: w.join || out.len() > from });
            }
            opened = opens;
        }
    }
    out
}

fn join(words: &[&Word]) -> String {
    let mut out = String::new();
    for w in words {
        if !w.join && !out.is_empty() {
            out.push(' ');
        }
        out.push_str(&w.text);
    }
    out
}

/// What was held back, and what came after it.
fn after(before: String, text: &str) -> String {
    match (before.is_empty(), text.is_empty()) {
        (true, _) => text.into(),
        (_, true) => before,
        _ => before + " " + text,
    }
}

/// The model takes the full stop of a title for the end of a sentence, and half a sentence translates badly.
fn wants_a_name(text: &str) -> bool {
    matches!(text.rsplit(' ').next(), Some("Mr." | "Mrs." | "Ms." | "Dr." | "Prof." | "St." | "Sgt." | "Lt." | "Capt." | "Ir."))
}

/// The word without case and punctuation: those may change without it being another word.
fn key(text: &str) -> String {
    text.chars().filter(|c| c.is_alphanumeric()).flat_map(char::to_lowercase).collect()
}

/// Decides which of the words heard so far are shown, so that the text grows instead of flickering.
struct Calm {
    patience: Patience,
    /// Keys of the words heard last time, with the time each has stood in its place since.
    heard: Vec<(String, u64)>,
    shown: Vec<Word>,
}

impl Default for Calm {
    fn default() -> Self {
        Self { patience: PATIENT, heard: vec![], shown: vec![] }
    }
}

impl Calm {
    /// The first `n` words are final and shown elsewhere: go on with those after them.
    fn settle(&mut self, n: usize) {
        self.heard.drain(..n.min(self.heard.len()));
        self.shown.drain(..n.min(self.shown.len()));
    }

    /// `words`: all words heard so far, the first `done` of them final. `now`: ms of audio.
    fn step(&mut self, words: &[&Word], done: usize, now: u64) -> String {
        self.heard = words
            .iter()
            .enumerate()
            .map(|(i, w)| {
                let k = key(&w.text);
                let since = self.heard.get(i).filter(|(old, _)| *old == k).map_or(now, |(_, since)| *since);
                (k, since)
            })
            .collect();
        let stood = |i: usize, ms: u64| {
            let ms = if i + 1 == words.len() { ms.max(self.patience.1) } else { ms };
            i < done || now.saturating_sub(self.heard[i].1) >= ms
        };
        let same = self.shown.iter().zip(&self.heard).take_while(|(s, (k, _))| key(&s.text) == *k).count();
        let upto = |ms: u64| (same..words.len()).take_while(|&i| stood(i, ms)).last().map_or(same, |i| i + 1);
        let keep = if same == self.shown.len() {
            upto(self.patience.0)
        } else {
            let n = upto(self.patience.2);
            // Not while the new reading is still much shorter than what is on screen, unless
            // all of it has settled.
            if n > same && (n + 1 >= self.shown.len() || n == words.len()) { n } else { 0 }
        };
        if keep > 0 {
            self.shown = words[..keep].iter().map(|w| (*w).clone()).collect();
        } else {
            // The same words may have got their capitals and commas meanwhile.
            for (s, w) in self.shown.iter_mut().zip(words).take(same) {
                s.text.clone_from(&w.text);
            }
        }
        let text = join(&self.shown.iter().collect::<Vec<_>>());
        // The model ends every guess with a full stop, which then hops along with the last word.
        if self.shown.len() > done { text.trim_end_matches(['.', ',', '…', '。', '、', '，']).to_string() } else { text }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn words(text: &str) -> Vec<Word> {
        text.split_whitespace().map(|t| Word { text: t.into(), start: 0.0, end: 0.0, join: false }).collect()
    }

    fn step(calm: &mut Calm, text: &str, done: usize, now: u64) -> String {
        let w = words(text);
        calm.step(&w.iter().collect::<Vec<_>>(), done, now)
    }

    #[test]
    fn a_title_waits_for_its_name() {
        assert!(wants_a_name("As I said, Mrs.") && wants_a_name("Dr."));
        assert!(!wants_a_name("He came home.") && !wants_a_name("") && !wants_a_name("Mrs. Miller."));
        assert_eq!(after("As I said, Mrs.".into(), "Miller, sit down."), "As I said, Mrs. Miller, sit down.");
        assert_eq!((after(String::new(), "Yes."), after("Mr.".into(), "")), ("Yes.".into(), "Mr.".into()));
    }

    #[test]
    fn letters_without_spaces_come_one_by_one() {
        let w = |t: &str| Word { text: t.into(), start: 1.0, end: 2.0, join: false };
        let p = parts(vec![w("今日は「猫」と、iPhone 15を。.")]);
        assert_eq!(p.iter().map(|w| w.text.as_str()).collect::<Vec<_>>(), ["今", "日", "は", "「猫」", "と、", "iPhone ", "15", "を。"]);
        assert_eq!(join(&p.iter().collect::<Vec<_>>()), "今日は「猫」と、iPhone 15を。");
        assert!(p.windows(2).all(|p| p[0].start < p[1].start) && !p[0].join && p[1].join);
        assert_eq!(parts(vec![w("Hello."), w("안녕하세요.")]).len(), 2, "with spaces: as they are");
    }

    #[test]
    fn a_thank_you_that_nobody_said_is_left_out() {
        let at = |text: &str, start: f32, end: f32| Word { start, end, ..words(text).remove(0) };
        // Six seconds: a voice from 1.0 to 2.0 and from 4.0 to 5.0.
        let sure: Vec<bool> = (0..188).map(|i| (31..63).contains(&i) || (125..157).contains(&i)).collect();
        let no = |w: &[Word]| made_up(w, &sure, true);
        let pause = [at("besok.", 1.5, 2.0), at("Terima", 2.1, 2.4), at("kasih.", 2.4, 2.9), at("Lalu", 4.1, 4.3)];
        assert_eq!(no(&pause), [false, true, true, false], "right after a sentence, in the pause");
        assert_eq!(no(&[at("Terima", 4.1, 4.4), at("kasih.", 4.4, 4.9)]), [false, false], "really said");
        assert_eq!(no(&[at("Terima", 2.6, 2.9), at("kasih", 2.9, 3.2)]), [true, true], "without its full stop yet");
        assert_eq!(no(&[at("Sudah,", 2.5, 2.7), at("terima", 2.7, 2.9), at("kasih.", 2.9, 3.2)]), [false; 3], "part of a sentence: not judged here");
        assert_eq!(no(&[at("Thank", 5.4, 5.5), at("you.", 5.5, 5.8)]), [true, true]);
        assert!(no(&[]).is_empty());
        // A voice all the time, but none that can be understood: rows of them, and the end of a video.
        let voice = vec![true; 400];
        let text = |s: &str| s.split(' ').enumerate().map(|(i, w)| at(w, i as f32 * 0.4, i as f32 * 0.4 + 0.3)).collect::<Vec<_>>();
        let left = |s: &str, own: bool| { let w = text(s); let no = made_up(&w, &voice, own); w.iter().zip(no).filter(|(_, no)| !no).map(|(w, _)| w.text.trim().to_string()).collect::<Vec<_>>().join(" ") };
        for s in ["Terima kasih telah menonton! Terima Terima kasih telah menonton Terima kasih.", "Terima kasih. Terima Terima kasih. Terima kasih.", "Terima Terima"] {
            assert_eq!(left(s, true), "", "{s}");
        }
        assert_eq!(left("Tutup tab ini. Terima kasih. Terima Terima kasih. Buka Safari.", true), "Tutup tab ini. Buka Safari.");
        // Somebody may dictate the end of a video, or thank twice.
        for s in ["Thanks for watching!", "Terima kasih banyak semuanya. Terima kasih.", "Terima kasih telah menonton."] {
            assert_eq!(left(s, true), s);
        }
        // What people say stays, and so does what is said in a film.
        for s in ["Terima kasih.", "Terima.", "Sudah.", "Ya, terima kasih banyak.", "Tulis terima kasih banyak.", "Aku sudah menonton filmnya.", "Terima kasih, sekarang buka Safari."] {
            assert_eq!(left(s, true), s);
        }
        assert_eq!(left("Terima kasih telah menonton. Terima kasih.", false), "Terima kasih telah menonton. Terima kasih.");
    }

    /// Not a check: how often it happens in the recordings of a folder, with and without the rule.
    /// THANKS_DIR=<wavs> THANKS_MODEL=<folder of live-id> cargo test --bin vibetranslate -- --ignored --nocapture thank_yous
    #[test]
    #[ignore]
    fn thank_yous_in_recordings() {
        let (Ok(dir), Ok(model)) = (std::env::var("THANKS_DIR"), std::env::var("THANKS_MODEL")) else { return };
        let mut live = SmallLive::load(std::path::Path::new(&model), "id-ms.tzf.gz", "id").unwrap();
        let mut files: Vec<_> = std::fs::read_dir(dir).unwrap().map(|f| f.unwrap().path()).collect();
        files.sort();
        let thanks = |w: &[&Word]| join(w).to_lowercase().matches("terima kasih").count();
        for f in files {
            let bytes = std::fs::read(&f).unwrap();
            let pcm: Vec<f32> = bytes[44..].chunks_exact(2).map(|b| i16::from_le_bytes([b[0], b[1]]) as f32 / 32768.0).collect();
            live.renew(false);
            pcm.chunks(3200).for_each(|c| { live.push(c); });
            let _ = live.finish();
            let all = [live.done.clone(), live.open.clone()].concat();
            let before: Vec<&Word> = all.iter().filter(|w| near_voice(&live.voice.heard, w.start, w.end)).collect();
            let now = [live.spoken(&live.done), live.spoken(&live.open)].concat();
            println!("{:<16} model {} | rule until now {} | new rule {} | words {} -> {}", f.file_stem().unwrap().to_string_lossy(), thanks(&all.iter().collect::<Vec<_>>()), thanks(&before), thanks(&now), before.len(), now.len());
        }
    }

    #[test]
    fn a_sentence_is_cut_in_the_silence_after_it() {
        // A voice from piece 10 to 40 and from 60 on; the last word is dated a little before it is over.
        let heard: Vec<bool> = (0..90).map(|i| (10..40).contains(&i) || i >= 60).collect();
        assert_eq!(quiet_after(&heard, 36.0 * 0.032), Some(50 * 512));
        assert_eq!(quiet_after(&heard[..50], 36.0 * 0.032), Some(45 * 512));
        // Too early to say, nothing there, and no breath between two sentences.
        assert_eq!(quiet_after(&heard[..44], 36.0 * 0.032), None);
        assert_eq!(quiet_after(&[], 1.0), None);
        assert_eq!(quiet_after(&heard, 12.0 * 0.032), None);
        let pause: Vec<bool> = (0..200).map(|i| i < 10).collect();
        assert_eq!(quiet_after(&pause, 0.2), Some(26 * 512));
    }

    #[test]
    fn a_second_reading_must_not_lose_the_first() {
        assert!(better("besok kita rapat jam sembilan", "Besok kita rapat jam sembilan."));
        assert!(better("Oke", "Oke, siap."));
        assert!(!better("besok kita rapat jam sembilan", "Besok."));
        assert!(!better("besok kita rapat jam sembilan", ""));
        assert!(!better("besok kita rapat jam sembilan", &"terima kasih ".repeat(5)));
    }

    #[test]
    fn a_word_needs_a_voice_near_it() {
        // Three seconds of audio, a voice from 1.0 to 2.0.
        let heard: Vec<bool> = (0..94).map(|i| (31..63).contains(&i)).collect();
        assert!(near_voice(&heard, 0.6, 0.64));
        assert!(near_voice(&heard, 1.5, 1.54));
        assert!(near_voice(&heard, 2.4, 2.44));
        assert!(!near_voice(&heard, 0.0, 0.04));
        assert!(!near_voice(&heard, 2.9, 2.94));
        assert!(!near_voice(&heard, 9.0, 9.04));
        assert!(!near_voice(&[], 0.0, 0.04));
    }

    #[test]
    fn a_word_shows_once_it_has_stood() {
        let mut c = Calm::default();
        assert_eq!(step(&mut c, "Oke.", 0, 100), "");
        assert_eq!(step(&mut c, "Oke, tolong.", 0, 400), "");
        assert_eq!(step(&mut c, "Oke, tolong.", 0, 500), "Oke");
        assert_eq!(step(&mut c, "Oke, tolong update.", 0, 900), "Oke, tolong");
    }

    #[test]
    fn the_last_word_waits_for_the_next_one_or_a_pause() {
        let mut c = Calm::default();
        step(&mut c, "tolong update video", 0, 0);
        assert_eq!(step(&mut c, "tolong update video", 0, 600), "tolong update");
        assert_eq!(step(&mut c, "tolong update aplikasi", 0, 700), "tolong update");
        assert_eq!(step(&mut c, "tolong update aplikasi", 0, 1800), "tolong update");
        assert_eq!(step(&mut c, "tolong update aplikasi", 0, 1900), "tolong update aplikasi");
    }

    #[test]
    fn a_shown_word_is_replaced_only_by_a_settled_one() {
        let mut c = Calm::default();
        step(&mut c, "saya makan nasi", 0, 0);
        assert_eq!(step(&mut c, "saya makan nasi", 0, 400), "saya makan");
        assert_eq!(step(&mut c, "saya minum teh", 0, 500), "saya makan");
        assert_eq!(step(&mut c, "saya makan nasi", 0, 800), "saya makan");
        step(&mut c, "saya minum teh", 0, 900);
        assert_eq!(step(&mut c, "saya minum teh", 0, 1700), "saya makan");
        assert_eq!(step(&mut c, "saya minum teh", 0, 1800), "saya minum");
    }

    #[test]
    fn a_shorter_reading_wins_once_it_has_settled() {
        let mut c = Calm::default();
        step(&mut c, "terima kasih banyak ya pak", 0, 0);
        assert_eq!(step(&mut c, "terima kasih banyak ya pak", 0, 400), "terima kasih banyak ya");
        step(&mut c, "halo", 0, 500);
        assert_eq!(step(&mut c, "halo", 0, 1600), "terima kasih banyak ya");
        assert_eq!(step(&mut c, "halo", 0, 1700), "halo");
    }

    #[test]
    fn final_words_show_at_once_with_their_full_stop() {
        let mut c = Calm::default();
        assert_eq!(step(&mut c, "Selamat pagi.", 2, 100), "Selamat pagi.");
        assert_eq!(step(&mut c, "Selamat pagi. Apa", 2, 200), "Selamat pagi.");
        assert_eq!(step(&mut c, "Selamat pagi. Apa kabar?", 2, 600), "Selamat pagi. Apa");
    }

    #[test]
    fn after_a_final_sentence_the_next_one_goes_on() {
        let mut c = Calm::default();
        step(&mut c, "Good morning. How are", 0, 0);
        assert_eq!(step(&mut c, "Good morning. How are", 0, 500), "Good morning. How");
        c.settle(2);
        assert_eq!(step(&mut c, "How are you", 0, 600), "How are");
        c.settle(9);
        assert_eq!(step(&mut c, "", 0, 700), "");
    }

    #[test]
    fn capitals_and_commas_follow_without_waiting() {
        let mut c = Calm::default();
        step(&mut c, "oke tolong ini", 0, 0);
        assert_eq!(step(&mut c, "oke tolong ini", 0, 400), "oke tolong");
        assert_eq!(step(&mut c, "Oke, tolong itu", 0, 500), "Oke, tolong");
    }
}
