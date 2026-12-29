//! Subtitles under whatever the computer plays: a film, a video, a call.
//!
//! The sound (computer_sound.rs) goes to the small live model (live_small.rs), in a worker process
//! of its own; its text goes to the subtitle window, which translates it on this computer
//! (src/services/subtitleTranslator.ts) and shows it. No sound and no text is sent anywhere, nothing
//! is kept, and nothing of it runs while the window is closed. Only for a YouTube video in the front
//! window are its captions asked from YouTube (film_text.rs). What is said never goes into the diagnostics log.
use std::path::PathBuf;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::mpsc::{self, RecvTimeoutError};
use std::sync::Mutex;
use std::time::{Duration, Instant, SystemTime};

use base64::Engine as _;
use serde::Serialize;
use serde_json::json;
use sherpa_onnx::LinearResampler;
use tauri::{AppHandle, Emitter, Manager, WebviewUrl, WebviewWindowBuilder};

use crate::computer_sound::{self, Heard};
use crate::dub::{Dub, Pitch};
use crate::speech_worker::Worker;

pub const LABEL: &str = "subtitles";
const SR: usize = 16_000;
pub(crate) const CHUNK: usize = SR / 10;
/// Farther behind than this, the older sound is left out: a subtitle for what was said some seconds
/// ago is of no use to anybody.
const FAR_BEHIND: usize = 3 * SR;
const KEEP_WHEN_BEHIND: usize = SR;
/// So long without a single sound, not even noise: nothing is playing, or macOS was not allowed.
const NOTHING_AFTER: Duration = Duration::from_secs(8);
/// A sentence in which nothing more is heard for this long is over, full stop or not: the film was
/// paused in the middle of it, or music goes on where the voice ended.
pub(crate) const LEFT_OPEN: Duration = Duration::from_secs(4);
/// On a Mac the tap brings silence too when nothing plays. Nothing at all for this long: it died, and
/// while we speak the film with it, which only we play. Windows does send nothing in a pause.
const DEAD_AFTER: Duration = Duration::from_secs(3);
/// The loop goes round several times a second. This much later by the clock: the computer slept, and
/// what was open before may never bring a sound again.
const SLEPT: Duration = Duration::from_secs(10);
/// After somebody went to allow it: how often to try whether we hear something now.
const ALLOWED_YET: Duration = Duration::from_secs(5);

/// Which listening is the current one; raised to end the one before.
static RUN: AtomicU64 = AtomicU64::new(0);
/// The run in which the user went to the settings of macOS to allow it.
static ASKED: AtomicU64 = AtomicU64::new(0);
/// Voices of the model (stt.rs, ModelKind::Voice).
pub(crate) const WOMAN: i32 = 0;
pub(crate) const MAN: i32 = 5;

#[derive(Serialize, Clone, PartialEq)]
#[serde(rename_all = "camelCase", tag = "state")]
enum State {
    Loading,
    Listening,
    /// Not a sound for a while.
    Nothing,
    /// The translation cannot be spoken on this sound device; the subtitles go on.
    Mute,
    Failed { why: String },
}

#[derive(Serialize, Clone)]
pub(crate) struct Line {
    /// Sentences that are final now.
    pub(crate) said: Vec<String>,
    /// The one still being spoken, as far as it is understood.
    pub(crate) open: String,
}

#[tauri::command]
pub fn subtitles_supported() -> bool {
    computer_sound::supported()
}

/// The shortcut, the tray and Settings: open them, or close them again.
#[tauri::command]
pub fn subtitles_toggle(app: AppHandle) {
    if app.get_webview_window(LABEL).is_some() {
        return subtitles_close(app);
    }
    if !computer_sound::supported() {
        return;
    }
    crate::counts::one("subtitles");
    static BUILDING: std::sync::atomic::AtomicBool = std::sync::atomic::AtomicBool::new(false);
    if BUILDING.swap(true, Ordering::SeqCst) {
        return;
    }
    // Never on the caller's thread: it may be the main one, which has to build the window.
    tauri::async_runtime::spawn(async move {
        build(&app);
        BUILDING.store(false, Ordering::SeqCst);
        let _ = app.emit("subtitles-open", true);
    });
}

#[tauri::command]
pub fn subtitles_close(app: AppHandle) {
    subtitles_stop();
    if let Some(w) = app.get_webview_window(LABEL) {
        let _ = w.destroy();
        // Nobody asks for these any more, and the next ones begin anew.
        if let Ok(mut q) = WISHES.lock() {
            q.clear();
        }
        crate::diag::log("subtitles", "closed");
    }
    let _ = app.emit("subtitles-open", false);
}

#[tauri::command]
pub fn subtitles_are_open(app: AppHandle) -> bool {
    app.get_webview_window(LABEL).is_some()
}

fn build(app: &AppHandle) {
    #[allow(unused_mut)]
    let mut builder = WebviewWindowBuilder::new(app, LABEL, WebviewUrl::App("index.html#/subtitles".into()))
        .background_throttling(tauri::utils::config::BackgroundThrottlingPolicy::Disabled)
        .title("")
        .inner_size(760.0, 118.0)
        .resizable(false)
        .decorations(false)
        .always_on_top(true)
        .focused(false)
        // The film keeps the keyboard: its space bar and arrows go on working.
        .focusable(false)
        .accept_first_mouse(true)
        .skip_taskbar(true)
        .background_color(tauri::window::Color(18, 18, 20, 255))
        .visible(false);
    #[cfg(target_os = "macos")]
    {
        builder = builder.visible_on_all_workspaces(true);
    }
    // As an ordinary window it would stay behind a full screen film while Settings is open.
    #[cfg(target_os = "macos")]
    let built = crate::commands::build_behind(|| crate::mac_panel::built_as_panel(|| builder.build()));
    #[cfg(not(target_os = "macos"))]
    let built = crate::commands::build_behind(|| builder.build());
    match built {
        Ok(w) => crate::commands::dress_subtitles(&w),
        Err(e) => crate::diag::log("subtitles", &format!("window: {e}")),
    }
}

/// The page is drawn: put the window where the user left it (`at`), else low in the middle of the
/// screen, `width` x `height`, and show it. `inside`: no part of it may be beyond an edge of the screen.
#[tauri::command]
pub async fn subtitles_show(app: AppHandle, width: f64, height: f64, at: Option<(f64, f64)>, inside: bool) -> Result<(), String> {
    let w = app.get_webview_window(LABEL).ok_or("closed")?;
    crate::commands::place_subtitles(&app, &w, width.clamp(320.0, 1400.0), height.clamp(60.0, 400.0), at, inside)
}

/// Where it is now, in the numbers subtitles_show takes.
#[tauri::command]
pub async fn subtitles_place(app: AppHandle) -> Option<(f64, f64)> {
    app.get_webview_window(LABEL).and_then(|w| crate::commands::subtitles_home(&w))
}

#[tauri::command]
pub fn subtitles_stop() {
    RUN.fetch_add(1, Ordering::SeqCst);
}

/// Can the translation be spoken over the film here?
#[tauri::command]
pub fn subtitles_can_speak() -> bool {
    computer_sound::can_take_over()
}

/// What the page wants of the voice, for the thread that listens. The number is the run it belongs to.
static WISHES: std::sync::Mutex<Vec<(u64, Wish)>> = std::sync::Mutex::new(Vec::new());

/// `voice`: "low", "high", or "auto", like the one who speaks in the film.
enum Wish {
    Say { text: String, lang: String, voice: String },
    /// Make it now, and say it when the film is there.
    Make { id: u64, text: String, lang: String, voice: String, speed: f32, made: mpsc::Sender<f32> },
    Play { id: u64, at: Instant },
    Forget,
    /// Answers with the seconds that are left of the sentence.
    Finish(mpsc::Sender<f32>),
    Hold(bool),
    /// Switched on (where the model of the voice is) or off.
    Speak(Option<PathBuf>),
}

fn wish(w: Wish) {
    if let Ok(mut q) = WISHES.lock() {
        q.push((RUN.load(Ordering::SeqCst), w));
    }
}

/// Was the voice switched on or off since the last look? What it is to be now.
fn switched(run: u64) -> Option<Option<PathBuf>> {
    let mut now = None;
    WISHES.lock().ok()?.retain_mut(|(of, w)| match w {
        Wish::Speak(voice) => {
            if *of == run {
                now = Some(voice.take());
            }
            false
        }
        _ => true,
    });
    now
}

/// Say this translation, as soon as what is being said is over.
#[tauri::command]
pub fn subtitles_say(text: String, lang: String, voice: String) {
    wish(Wish::Say { text: text.chars().take(600).collect(), lang, voice });
}

/// Make this ready to be said later: how many seconds it takes to say. An error: not now.
#[tauri::command]
pub async fn subtitles_make(id: u64, text: String, lang: String, voice: String, speed: f32) -> Result<f32, String> {
    let (made, seconds) = mpsc::channel();
    wish(Wish::Make { id, text: text.chars().take(600).collect(), lang, voice, speed, made });
    tauri::async_runtime::spawn_blocking(move || seconds.recv_timeout(Duration::from_secs(25)).map_err(|e| e.to_string())).await.map_err(|e| e.to_string())?
}

/// Say what was made, so many milliseconds from now.
#[tauri::command]
pub fn subtitles_play(id: u64, wait: u64) {
    wish(Wish::Play { id, at: Instant::now() + Duration::from_millis(wait.min(5000)) });
}

/// The film is somewhere else: nothing that was made or is being said fits any more.
#[tauri::command]
pub fn subtitles_forget() {
    wish(Wish::Forget);
}

/// The same, but the sentence that is being said is said to its end: how many seconds that takes.
#[tauri::command]
pub async fn subtitles_finish() -> Result<f32, String> {
    let (left, seconds) = mpsc::channel();
    wish(Wish::Finish(left));
    tauri::async_runtime::spawn_blocking(move || seconds.recv_timeout(Duration::from_secs(2)).map_err(|e| e.to_string())).await.map_err(|e| e.to_string())?
}

/// The film was paused, or goes on.
#[tauri::command]
pub fn subtitles_hold(still: bool) {
    wish(Wish::Hold(still));
}

/// The apps that can be listened to on their own; empty where that is not possible.
#[tauri::command]
pub async fn subtitles_apps() -> Vec<computer_sound::Player> {
    computer_sound::players()
}

/// Another app plays something right now: a dictation then silences it before the microphone listens.
#[tauri::command(async)]
pub fn computer_plays() -> bool {
    computer_sound::something_plays()
}

/// What is listened to, and in which run: the model, the language, the app.
type Listens = (u64, String, String, Option<String>);
static LISTENS: Mutex<Option<Listens>> = Mutex::new(None);

/// Start listening with this model to `lang`, one of its languages, in everything that is played or
/// `only` in this app. How it goes is told by `subtitle-state`,
/// what is said by `subtitle`, and that another language is spoken by `subtitle-other`.
/// Asked again for the same, only the voice is switched on or off, and no word is lost by it.
#[tauri::command]
pub fn subtitles_listen(app: AppHandle, model: String, lang: String, speak: bool, only: Option<String>) -> Result<(), String> {
    let dir = crate::stt::installed_small_live(&app, &model, Some(&lang))?;
    let voice = if speak && computer_sound::can_take_over() { Some(crate::stt::installed_voice(&app)?) } else { None };
    let which = crate::stt::installed_which_language(&app);
    let mut listens = LISTENS.lock().map_err(|e| e.to_string())?;
    if *listens == Some((RUN.load(Ordering::SeqCst), model.clone(), lang.clone(), only.clone())) {
        wish(Wish::Speak(voice));
        return Ok(());
    }
    let run = RUN.fetch_add(1, Ordering::SeqCst) + 1;
    *listens = Some((run, model.clone(), lang.clone(), only.clone()));
    drop(listens);
    std::thread::Builder::new()
        .name("subtitles".into())
        .spawn(move || {
            crate::live_small::first_in_line();
            let to = app.clone();
            let mut told: Option<State> = None;
            let mut tell = move |s: State| {
                if told.as_ref() != Some(&s) {
                    let _ = to.emit_to(LABEL, "subtitle-state", s.clone());
                    told = Some(s);
                }
            };
            let to = app.clone();
            let mut say = move |l: Line| {
                let _ = to.emit_to(LABEL, "subtitle", l);
            };
            let to = app.clone();
            let send = move |what: &str, v: serde_json::Value| {
                let _ = to.emit_to(LABEL, what, v);
            };
            if let Some(lines) = made_up() {
                tell(State::Listening);
                loop {
                    let (i, goes_on) = whose_turn(&lines, SystemTime::now().duration_since(SystemTime::UNIX_EPOCH).unwrap_or_default());
                    // A little more: awake a moment too early, the same one would come twice.
                    std::thread::sleep(goes_on + Duration::from_millis(5));
                    if RUN.load(Ordering::SeqCst) != run {
                        return;
                    }
                    if !lines[i].1.is_empty() {
                        say(Line { said: vec![lines[i].1.clone()], open: String::new() });
                    }
                }
            }
            let end = listen(run, (&model, &lang), &dir, which.as_deref(), voice, only.as_deref(), &mut tell, &mut say, &send);
            // The next one begins anew, also with the same choices.
            if let Ok(mut l) = LISTENS.lock() {
                l.take_if(|l| l.0 == run);
            }
            if let Err(why) = end {
                crate::diag::log("subtitles", &format!("stopped: {}", why.chars().take(120).collect::<String>()));
                if RUN.load(Ordering::SeqCst) == run {
                    tell(State::Failed { why });
                }
            }
        })
        .map(|_| ())
        .map_err(|e| e.to_string())
}

/// Debug builds only: the Macs on which scripts/smoke tries the app are not allowed to listen, and its
/// window has to be used there with a real mouse all the same. These lines are heard instead, over and over.
fn made_up() -> Option<Vec<(Duration, String)>> {
    if cfg!(debug_assertions) { std::env::var("VT_FAKE_SUBTITLES").ok().map(|all| in_turn(&all)) } else { None }
}

/// "3.5 Hello.|4 Good morning.|2": one after the other, with the seconds it takes to say each; without
/// a number two of them. One without words: nobody speaks.
fn in_turn(all: &str) -> Vec<(Duration, String)> {
    all.split('|')
        .map(|line| {
            let line = line.trim();
            let (n, text) = line.split_once(' ').unwrap_or((line, ""));
            match n.parse::<f64>() {
                Ok(n) if n > 0.0 && n < 60.0 => (Duration::from_secs_f64(n), text.trim().to_string()),
                _ => (Duration::from_secs(2), line.to_string()),
            }
        })
        .collect()
}

/// Which of them is being said, and how long it still takes. By the clock on the wall: so the film of the
/// test (tool.swift, "player") shows the same one without a word between the two.
fn whose_turn(lines: &[(Duration, String)], now: Duration) -> (usize, Duration) {
    let all: Duration = lines.iter().map(|l| l.0).sum();
    let mut at = Duration::from_millis((now.as_millis() % all.as_millis().max(1)) as u64);
    for (i, (takes, _)) in lines.iter().enumerate() {
        if at < *takes {
            return (i, *takes - at);
        }
        at -= *takes;
    }
    (0, Duration::ZERO)
}

/// Did the computer sleep since the last look? By the clock on the wall: the other one of a Mac stands
/// still meanwhile.
fn slept(last: &mut SystemTime, now: SystemTime) -> bool {
    let gap = now.duration_since(std::mem::replace(last, now)).unwrap_or_default();
    gap > SLEPT
}

/// The process with the model. When it does not answer or is gone, for instance because the computer
/// slept in the middle of a request, a new one takes over: a film should not end with "Try again".
pub(crate) struct Ears<'a> {
    worker: Worker,
    /// Its id, and the language it listens to.
    model: (&'a str, &'a str),
    dir: &'a std::path::Path,
    /// The model that tells which language is spoken, if it is there.
    which: Option<&'a std::path::Path>,
    /// Words as soon as they are heard (live_small.rs).
    eager: bool,
    renewed: Option<Instant>,
}

impl<'a> Ears<'a> {
    pub(crate) fn start(model: (&'a str, &'a str), dir: &'a std::path::Path, which: Option<&'a std::path::Path>, eager: bool) -> Result<Self, String> {
        Ok(Self { worker: Self::load(model, dir, which, eager)?, model, dir, which, eager, renewed: None })
    }

    fn load((model, lang): (&str, &str), dir: &std::path::Path, which: Option<&std::path::Path>, eager: bool) -> Result<Worker, String> {
        let t0 = Instant::now();
        let mut worker = Worker::spawn()?;
        let r = worker.call(&json!({ "op": "load", "model": model, "lang": lang, "dir": dir.to_string_lossy(), "which": which.map(|w| w.to_string_lossy()), "eager": eager }), Duration::from_secs(60))?;
        crate::diag::log("subtitles", &format!("listening with {model} to {lang}, tells other languages={}, ready in {}ms", r["which"], t0.elapsed().as_millis()));
        Ok(worker)
    }

    /// The words in the next piece of sound; nothing when it had to be started again.
    pub(crate) fn caption(&mut self, chunk: &[f32]) -> Result<Option<Line>, String> {
        let pcm: Vec<u8> = chunk.iter().flat_map(|v| ((v.clamp(-1.0, 1.0) * 32767.0) as i16).to_le_bytes()).collect();
        let pcm = base64::engine::general_purpose::STANDARD.encode(pcm);
        Ok(self.ask(&json!({ "op": "caption", "pcm": pcm }))?.map(|r| Line {
            said: r["said"].as_array().into_iter().flatten().filter_map(|x| x.as_str().map(String::from)).collect(),
            open: r["open"].as_str().unwrap_or("").to_string(),
        }))
    }

    /// The sentence that is open is over.
    pub(crate) fn renew(&mut self) -> Result<(), String> {
        self.ask(&json!({ "op": "renew" })).map(|_| ())
    }

    /// Its answer; nothing when it had to be started again, and this request is lost.
    fn ask(&mut self, request: &serde_json::Value) -> Result<Option<serde_json::Value>, String> {
        let why = match self.worker.call(request, Duration::from_secs(15)) {
            Ok(answer) => return Ok(Some(answer)),
            Err(why) => why,
        };
        // Twice within a minute: it is not the moment, something is wrong.
        if self.renewed.is_some_and(|t| t.elapsed() < Duration::from_secs(60)) {
            return Err(why);
        }
        crate::diag::log("subtitles", &format!("a new listener: {}", why.chars().take(100).collect::<String>()));
        self.worker = Self::load(self.model, self.dir, self.which, self.eager)?;
        self.renewed = Some(Instant::now());
        Ok(None)
    }
}

fn listen(run: u64, model: (&str, &str), dir: &std::path::Path, which: Option<&std::path::Path>, mut voice: Option<PathBuf>, only: Option<&str>, tell: &mut dyn FnMut(State), say: &mut dyn FnMut(Line), send: &dyn Fn(&str, serde_json::Value)) -> Result<(), String> {
    let mine = || RUN.load(Ordering::SeqCst) == run;
    tell(State::Loading);
    let t0 = Instant::now();
    let mut ears = Ears::start(model, dir, which, false)?;

    let mut level = Level::default();
    let mut ready: Vec<f32> = Vec::new(); // 16 kHz, not yet given to the model
    let mut last = Line { said: vec![], open: String::new() };
    let mut last_sound = Instant::now();
    let mut heard_any = false;
    let mut changed = Instant::now();
    let (mut dropped, mut opened, mut failures) = (0usize, 0u32, 0u32);
    let (mut late, mut voice_late) = (Late::default(), Late::default());
    let mut dub: Option<Dub> = None;
    let mut told_mute = false;
    let mut hush = 0u32; // chunks in a row without any sound
    let mut pitch = Pitch::default();
    let mut since = Instant::now();
    let mut lost = ""; // why it has to be opened again, when something went wrong
    // Who listened, and spoke, until the voice was switched: goes on until the next one does.
    let mut before: Option<(computer_sound::Capture, mpsc::Receiver<Heard>, Option<LinearResampler>, Option<Dub>)> = None;
    'open: while mine() {
        let (tx, rx) = mpsc::sync_channel(1024);
        let output = computer_sound::output_name();
        // The old one lets go of the speakers first, then the new one is made, then the tap.
        drop(dub.take());
        if let Some(now) = switched(run) {
            (voice, told_mute) = (now, false);
        }
        if !lost.is_empty() {
            before = None;
            // A device that dies over and over must not keep the computer busy with it.
            crate::diag::log("subtitles", &format!("listening again: {lost}"));
            std::thread::sleep(Duration::from_millis(if since.elapsed() < Duration::from_secs(10) { 1500 } else { 200 }));
            lost = "";
        }
        // One app: it may not have played anything yet, and a browser starts its player only then.
        let mut programs = computer_sound::programs();
        let parts = only.map(computer_sound::parts_of);
        if parts.as_ref().is_some_and(|p| p.is_empty()) {
            hush = 2; // when it plays, that is told
            before = None;
            if let Ok(mut q) = WISHES.lock() {
                q.retain(|(_, w)| matches!(w, Wish::Speak(_)));
            }
            tell(if !heard_any && last_sound.elapsed() > NOTHING_AFTER { State::Nothing } else { State::Listening });
            std::thread::sleep(Duration::from_millis(300));
            continue;
        }
        since = Instant::now();
        // The film is taken from the speakers only once it was heard: without the permission of
        // macOS we hear silence, and would play that on instead of the film.
        if let Some(dir) = voice.as_ref().filter(|_| heard_any && !told_mute) {
            match Dub::start(dir.clone()) {
                Ok(d) => dub = Some(d),
                Err(e) => {
                    crate::diag::log("subtitles", &format!("no voice: {}", e.chars().take(100).collect::<String>()));
                    told_mute = true;
                    tell(State::Mute);
                }
            }
        }
        let capture = match computer_sound::open(tx, dub.as_ref().map(|d| d.through.clone()), parts.as_deref()) {
            Ok(c) => c,
            Err(e) => {
                // Between two devices there may be none for a moment.
                failures += 1;
                crate::diag::log("subtitles", &format!("cannot listen ({failures}): {}", e.chars().take(100).collect::<String>()));
                if failures > 8 {
                    return Err(e);
                }
                std::thread::sleep(Duration::from_millis(400));
                continue;
            }
        };
        opened += 1;
        if let Some((old, heard, to16, spoke)) = before.take() {
            // The film never stopped, and what was said meanwhile is not lost.
            drop(old);
            let had = ready.len();
            for piece in heard.try_iter() {
                if let Heard::Sound(x) = piece {
                    ready.extend(match &to16 { Some(r) => r.resample(&x, false), None => x });
                }
            }
            drop(spoke);
            crate::diag::log("subtitles", &format!("the voice is {} now, after {}ms, {}ms of the film were heard meanwhile", if dub.is_some() { "on" } else { "off" }, since.elapsed().as_millis(), (ready.len() - had) * 1000 / SR));
        }
        let to16 = if capture.rate == SR { None } else { LinearResampler::create(capture.rate as i32, SR as i32) };
        let (mut looked, mut alive, mut clock) = (Instant::now(), Instant::now(), SystemTime::now());
        while mine() {
            if slept(&mut clock, SystemTime::now()) {
                lost = "the computer slept";
                continue 'open;
            }
            match rx.recv_timeout(Duration::from_millis(if dub.is_some() { 50 } else { 250 })) {
                Ok(first) => {
                    for piece in std::iter::once(first).chain(rx.try_iter()) {
                        match piece {
                            Heard::Sound(x) => {
                                failures = 0;
                                alive = Instant::now();
                                ready.extend(match &to16 { Some(r) => r.resample(&x, false), None => x });
                            }
                            Heard::Gone(why) => {
                                crate::diag::log("subtitles", &format!("sound device gone: {}", why.chars().take(80).collect::<String>()));
                                lost = "the device went";
                                continue 'open;
                            }
                        }
                    }
                }
                Err(RecvTimeoutError::Timeout) => {}
                Err(RecvTimeoutError::Disconnected) => {
                    lost = "the sound ended";
                    continue 'open;
                }
            }
            if let Some(now) = switched(run) {
                (voice, told_mute) = (now, false);
                if dub.is_some() != (voice.is_some() && heard_any) {
                    before = Some((capture, rx, to16, dub.take()));
                    continue 'open;
                }
            }
            // Without a voice they are let go of, and whoever waits for one to be made hears so.
            let wanted: Vec<_> = WISHES
                .lock()
                .map(|mut q| {
                    let (keep, now) = q.drain(..).partition(|(_, w)| matches!(w, Wish::Speak(_)));
                    *q = keep;
                    now
                })
                .unwrap_or_default();
            if let Some(d) = &dub {
                let mut who = |voice: &str| {
                    let low = match voice { "low" => true, "high" => false, _ => pitch.is_low().unwrap_or(false) };
                    if low { MAN } else { WOMAN }
                };
                for (_, wish) in wanted.into_iter().filter(|(of, _)| *of == run) {
                    match wish {
                        Wish::Say { text, lang, voice } => d.say(text, lang, who(&voice)),
                        Wish::Make { id, text, lang, voice, speed, made } => d.make(id, text, lang, who(&voice), speed, made),
                        Wish::Play { id, at } => d.play(id, at),
                        Wish::Forget => d.forget(),
                        Wish::Finish(left) => { let _ = left.send(d.finish()); }
                        Wish::Hold(still) => d.hold(still),
                        Wish::Speak(_) => {} // see switched()
                    }
                }
                for waited in d.begun() {
                    voice_late.push(waited.as_millis() as usize);
                }
                if d.broken() {
                    lost = "the speakers went";
                    continue 'open;
                }
                if d.silent() && !told_mute {
                    // The film goes back to the speakers, and the subtitles go on.
                    told_mute = true;
                    tell(State::Mute);
                    continue 'open;
                }
            }
            if cfg!(target_os = "macos") && alive.elapsed() > DEAD_AFTER {
                lost = "no sound arrives";
                continue 'open;
            }
            // What was opened without the permission stays silent, also once it is given.
            if !heard_any && ASKED.load(Ordering::SeqCst) == run && since.elapsed() > ALLOWED_YET {
                continue 'open;
            }
            if looked.elapsed() > Duration::from_secs(1) {
                looked = Instant::now();
                if computer_sound::output_name() != output {
                    crate::diag::log("subtitles", "sound device changed, listening again");
                    continue 'open;
                }
                // The app was closed, or has a new player.
                if let (Some(app), Some(had)) = (only, &parts) {
                    let all = computer_sound::programs();
                    if all != programs {
                        programs = all;
                        let now = computer_sound::parts_of(app);
                        if now.is_empty() || now.iter().any(|p| !had.contains(p)) {
                            crate::diag::log("subtitles", "the app plays elsewhere, listening again");
                            continue 'open;
                        }
                    }
                }
            }
            late.push(ready.len() * 1000 / SR);
            if ready.len() > FAR_BEHIND {
                let n = ready.len() - KEEP_WHEN_BEHIND;
                ready.drain(..n);
                dropped += n;
            }
            while ready.len() >= CHUNK && mine() {
                let mut chunk: Vec<f32> = ready.drain(..CHUNK).collect();
                let any = chunk.iter().any(|&x| x != 0.0);
                if any && hush >= 2 {
                    send("subtitle-sound", json!({ "on": true, "ago": 0 }));
                }
                hush = if any { 0 } else { hush.saturating_add(1) };
                if hush == 2 {
                    // A film that is paused is silent to the last bit; one in which nobody speaks hardly ever is.
                    send("subtitle-sound", json!({ "on": false, "ago": 200 }));
                }
                if any {
                    last_sound = Instant::now();
                    heard_any = true;
                } else if last_sound.elapsed() > Duration::from_secs(3) {
                    continue; // paused: nothing to work on
                }
                level.even(&mut chunk);
                if dub.is_some() {
                    pitch.hear(&chunk);
                }
                let pcm: Vec<u8> = chunk.iter().flat_map(|v| ((v.clamp(-1.0, 1.0) * 32767.0) as i16).to_le_bytes()).collect();
                let pcm = base64::engine::general_purpose::STANDARD.encode(pcm);
                let Some(r) = ears.ask(&json!({ "op": "caption", "pcm": pcm }))? else {
                    // The new one knows nothing of the sentence that was open.
                    if !last.open.is_empty() {
                        last = Line { said: vec![std::mem::take(&mut last.open)], open: String::new() };
                        say(last.clone());
                    }
                    break;
                };
                if let Some(other) = r.get("other") {
                    // Which one is not for the log: it says something about what is being watched.
                    crate::diag::log("subtitles", if other.is_null() { "the language is right again" } else { "another language is spoken" });
                    send("subtitle-other", json!({ "language": other }));
                }
                let said: Vec<String> = r["said"].as_array().into_iter().flatten().filter_map(|x| x.as_str().map(String::from)).collect();
                let open = r["open"].as_str().unwrap_or("").to_string();
                if !said.is_empty() || open != last.open {
                    changed = Instant::now();
                    last = Line { said, open };
                    say(last.clone());
                    if let Some(d) = &dub {
                        d.talking();
                    }
                }
            }
            if !last.open.is_empty() && changed.elapsed() > LEFT_OPEN {
                ears.ask(&json!({ "op": "renew" }))?;
                last = Line { said: vec![std::mem::take(&mut last.open)], open: String::new() };
                say(last.clone());
            }
            if dub.is_none() && heard_any && voice.is_some() && !told_mute {
                // Now with the voice.
                before = Some((capture, rx, to16, None));
                continue 'open;
            }
            // Once something was heard, silence is a film that was paused, not a missing permission.
            tell(if !heard_any && last_sound.elapsed() > NOTHING_AFTER { State::Nothing } else { State::Listening });
        }
    }
    crate::diag::log("subtitles", &format!("ended after {}s sound={heard_any} opened={opened} dropped={}s behind={late} voice after={voice_late}", t0.elapsed().as_secs(), dropped / SR));
    Ok(())
}

/// The lateness that is ours, told in the log: how much sound was waiting for the model each time it
/// was looked at, and how long the voice had to wait before it could say something. In steps of
/// 100 ms, the last one for 5 s and more.
pub(crate) struct Late {
    seen: [u32; 51],
}

impl Default for Late {
    fn default() -> Self {
        Self { seen: [0; 51] }
    }
}

impl Late {
    pub(crate) fn push(&mut self, ms: usize) {
        self.seen[(ms / 100).min(50)] += 1;
    }
}

impl std::fmt::Display for Late {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        let all: u32 = self.seen.iter().sum();
        // At most this late in so many of ten looks.
        let within = |tenths: u32| {
            let mut n = 0;
            self.seen.iter().position(|&x| { n += x; n * 10 >= all * tenths }).unwrap_or(0) * 100
        };
        // Half of the time, nine times in ten, and at most.
        write!(f, "{}/{}/{}ms", within(5), within(9), self.seen.iter().rposition(|&x| x > 0).unwrap_or(0) * 100)
    }
}

/// Films whisper and shout, and a player may be turned down: the model hears everything about equally
/// loud. Down at once, up slowly, so that a pause does not turn into a roar of noise.
struct Level {
    peak: f32,
    gain: f32,
}

impl Default for Level {
    fn default() -> Self {
        Self { peak: 0.0, gain: 1.0 }
    }
}

impl Level {
    const LOUD: f32 = 0.5;
    const MOST: f32 = 30.0;
    /// Quieter than this is taken for silence, and the gain stays as it is.
    const QUIET: f32 = 0.0005;

    fn even(&mut self, chunk: &mut [f32]) {
        let peak = chunk.iter().fold(0f32, |m, x| m.max(x.abs()));
        self.peak = peak.max(self.peak * 0.985); // half in about 5 s
        let from = self.gain;
        if self.peak > Self::QUIET {
            let want = (Self::LOUD / self.peak).clamp(1.0, Self::MOST);
            self.gain = if want < self.gain { want } else { self.gain + (want - self.gain) * 0.15 };
        }
        // Not a step: that is a click.
        let n = chunk.len().max(1) as f32;
        let start = if self.gain < from { self.gain } else { from };
        for (i, x) in chunk.iter_mut().enumerate() {
            *x *= start + (self.gain - start) * (i as f32 / n);
        }
    }
}

/// The page where macOS keeps who may listen to the computer's sound.
#[tauri::command]
pub async fn subtitles_permission() -> Result<(), String> {
    ASKED.store(RUN.load(Ordering::SeqCst), Ordering::SeqCst);
    #[cfg(target_os = "macos")]
    {
        let mut child = std::process::Command::new("open")
            .arg("x-apple.systempreferences:com.apple.preference.security?Privacy_AudioCapture")
            .spawn()
            .map_err(|e| e.to_string())?;
        std::thread::spawn(move || {
            let _ = child.wait();
        });
    }
    Ok(())
}

/// A file of a translation model that is being handed over: the piece that comes next, and the rest of it.
type Unpacked = (usize, Box<dyn std::io::Read + Send>);

/// One piece of a file of a translation model (or of the letters for documents), unpacked; an empty one
/// after the last. In one go the Mac left 200 MB with this process for minutes, though all of it was free
/// again: a small piece takes the place of the one before.
#[tauri::command]
pub async fn translation_file(app: AppHandle, model: String, index: usize, piece: usize) -> Result<tauri::ipc::Response, String> {
    static OPEN: Mutex<Vec<(std::path::PathBuf, Unpacked)>> = Mutex::new(Vec::new());
    let path = crate::stt::translation_file_path(&app, &model, index)?;
    let read = move || {
        let known = {
            let mut open = OPEN.lock().map_err(|e| e.to_string())?;
            open.iter().position(|(p, (next, _))| *p == path && *next == piece).map(|i| open.swap_remove(i).1)
        };
        let (bytes, rest) = next_piece(&path, piece, known).map_err(|e| format!("{}: {e}", path.display()))?;
        if !bytes.is_empty() {
            let mut open = OPEN.lock().map_err(|e| e.to_string())?;
            // Somebody who stopped halfway leaves one behind.
            if open.len() > 8 {
                open.remove(0);
            }
            open.push((path, (piece + 1, rest)));
        }
        Ok(tauri::ipc::Response::new(bytes))
    };
    tauri::async_runtime::spawn_blocking(read).await.map_err(|e| e.to_string())?
}

/// Goes on where `known` stands, or else begins again and passes over what comes before.
fn next_piece(path: &std::path::Path, piece: usize, known: Option<Unpacked>) -> std::io::Result<(Vec<u8>, Box<dyn std::io::Read + Send>)> {
    use std::io::Read;
    const PIECE: usize = 1 << 20;
    let mut rest = match known {
        Some((_, rest)) => rest,
        None => {
            let file = std::fs::File::open(path)?;
            let mut rest: Box<dyn Read + Send> = if path.extension().is_some_and(|e| e == "gz") { Box::new(flate2::read::GzDecoder::new(std::io::BufReader::new(file))) } else { Box::new(file) };
            std::io::copy(&mut rest.by_ref().take((piece * PIECE) as u64), &mut std::io::sink())?;
            rest
        }
    };
    let mut bytes = Vec::with_capacity(PIECE);
    rest.by_ref().take(PIECE as u64).read_to_end(&mut bytes)?;
    Ok((bytes, rest))
}

/// The window was closed by the system or a crash of its page: stop listening too.
pub fn window_gone(app: &AppHandle) {
    subtitles_stop();
    let _ = app.emit("subtitles-open", false);
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn it_tells_how_late_it_was() {
        let mut l = Late::default();
        assert_eq!(l.to_string(), "0/0/0ms", "nothing was heard");
        (0..80).for_each(|_| l.push(40));
        (0..15).for_each(|_| l.push(250));
        (0..5).for_each(|_| l.push(9000));
        assert_eq!(l.to_string(), "0/200/5000ms");
    }

    #[test]
    fn made_up_lines_take_turns_by_the_clock() {
        let lines = in_turn("3.5 Hello.|4 Good morning.|2|Two people");
        assert_eq!(lines.iter().map(|l| (l.0.as_millis(), l.1.as_str())).collect::<Vec<_>>(), [(3500, "Hello."), (4000, "Good morning."), (2000, ""), (2000, "Two people")]);
        let at = |ms: u64| { let (i, left) = whose_turn(&lines, Duration::from_millis(11_500 * 1000 + ms)); (i, left.as_millis()) };
        assert_eq!([at(0), at(3499), at(3500), at(8000), at(11_499)], [(0, 3500), (0, 1), (1, 4000), (2, 1500), (3, 1)]);
    }

    #[test]
    fn a_model_is_handed_over_whole() {
        use std::io::Write;
        let dir = std::env::temp_dir().join(format!("vt-pieces-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let all: Vec<u8> = (0..2_500_000u32).map(|i| (i.wrapping_mul(2_654_435_761) >> 24) as u8).collect();
        let (packed, plain) = (dir.join("a.gz"), dir.join("a.bin"));
        let mut gz = flate2::write::GzEncoder::new(std::fs::File::create(&packed).unwrap(), flate2::Compression::fast());
        gz.write_all(&all).unwrap();
        gz.finish().unwrap();
        std::fs::write(&plain, &all).unwrap();
        for path in [&packed, &plain] {
            let (mut got, mut known) = (Vec::new(), None);
            for piece in 0.. {
                let (bytes, rest) = next_piece(path, piece, known.take()).unwrap();
                if bytes.is_empty() {
                    break;
                }
                got.extend(bytes);
                known = Some((piece + 1, rest));
            }
            assert!(got == all);
            assert!(next_piece(path, 1, None).unwrap().0 == all[1 << 20..2 << 20], "two at the same time");
            assert!(next_piece(path, 9, None).unwrap().0.is_empty());
        }
        std::fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn a_quiet_film_is_made_louder_and_a_loud_one_is_left_alone() {
        let mut l = Level::default();
        let mut last = 0.0;
        for _ in 0..60 {
            let mut c = vec![0.02f32; CHUNK];
            l.even(&mut c);
            last = c[CHUNK - 1];
        }
        assert!((0.4..=0.51).contains(&last), "{last}");
        // Suddenly loud: turned down within the same piece.
        let mut c = vec![0.9f32; CHUNK];
        l.even(&mut c);
        assert!(c.iter().all(|x| *x <= 0.91), "{}", c[0]);
        let mut l = Level::default();
        let mut c = vec![0.8f32; CHUNK];
        l.even(&mut c);
        assert_eq!(c[CHUNK / 2], 0.8);
    }

    #[test]
    fn silence_is_not_blown_up() {
        let mut l = Level::default();
        for _ in 0..100 {
            l.even(&mut vec![0.0001f32; CHUNK]);
        }
        assert_eq!(l.gain, 1.0);
    }

    #[test]
    fn a_computer_that_slept_is_noticed_once() {
        let t0 = SystemTime::now();
        let mut last = t0;
        assert!(!slept(&mut last, t0 + Duration::from_millis(250)));
        assert!(slept(&mut last, t0 + Duration::from_secs(3600)));
        assert!(!slept(&mut last, t0 + Duration::from_millis(3_600_250)));
        assert!(!slept(&mut last, t0), "the clock was set back");
    }

    /// Silence arrives as well while nothing plays, or DEAD_AFTER would be wrong. By hand, in silence:
    /// `cargo test --bin vibetranslate silence_arrives -- --ignored --nocapture`
    #[test]
    #[ignore]
    fn silence_arrives() {
        for speaking in [false, true] {
            let (tx, rx) = mpsc::sync_channel(4096);
            let d = speaking.then(|| Dub::start(std::env::temp_dir()).unwrap());
            let _c = computer_sound::open(tx, d.as_ref().map(|d| d.through.clone()), None).unwrap();
            let (t0, mut last, mut longest, mut n, mut loud) = (Instant::now(), Instant::now(), Duration::ZERO, 0, 0f32);
            while t0.elapsed() < Duration::from_secs(8) {
                if let Ok(Heard::Sound(x)) = rx.recv_timeout(Duration::from_millis(100)) {
                    (longest, last, n) = (longest.max(last.elapsed()), Instant::now(), n + 1);
                    loud = x.iter().fold(loud, |m, v| m.max(v.abs()));
                }
            }
            println!("speaking {speaking}: {n} pieces, longest wait {longest:?}, loudest {loud}");
            assert!(n > 0 && longest.max(last.elapsed()) < DEAD_AFTER / 2);
        }
    }

    /// Takes the computer's sound from the speakers for a second, three times. By hand only:
    /// `cargo test --bin vibetranslate takes_the_sound_over -- --ignored --nocapture`
    #[test]
    #[ignore]
    fn takes_the_sound_over() {
        for n in 0..3 {
            let t0 = Instant::now();
            let d = Dub::start(std::env::temp_dir()).unwrap();
            let (tx, rx) = mpsc::sync_channel(1024);
            let c = computer_sound::open(tx, Some(d.through.clone()), None);
            println!("{n}: {:?} after {}ms", c.as_ref().map(|c| c.rate).map_err(|e| e.clone()), t0.elapsed().as_millis());
            let c = c.unwrap();
            std::thread::sleep(Duration::from_secs(1));
            let heard: usize = rx.try_iter().map(|h| if let Heard::Sound(x) = h { x.len() } else { 0 }).sum();
            println!("   {heard} samples at {} Hz", c.rate);
            assert!(heard * 2 > c.rate);
        }
    }

    /// Plays nothing itself: run it by hand while something plays, on a computer allowed to listen.
    /// `VT_LISTEN=<folder of live-en> cargo test --bin vibetranslate hears_the_computer -- --ignored --nocapture`
    #[test]
    #[ignore]
    fn hears_the_computer() {
        let (tx, rx) = mpsc::sync_channel(1024);
        let c = computer_sound::open(tx, None, None).unwrap();
        let t0 = Instant::now();
        let (mut n, mut peak) = (0, 0f32);
        while t0.elapsed() < Duration::from_secs(4) {
            if let Ok(Heard::Sound(x)) = rx.recv_timeout(Duration::from_millis(200)) {
                n += x.len();
                peak = x.iter().fold(peak, |m, v| m.max(v.abs()));
            }
        }
        println!("{} samples at {} Hz, loudest {peak:.6}", n, c.rate);
        assert!(n as f32 > 3.0 * c.rate as f32);
    }
}
