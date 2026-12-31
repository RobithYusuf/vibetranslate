//! Live dictation: incremental speech recognition while the user is still speaking.
//!
//! Different in shape from `stt.rs`, which decodes one finished recording in a single call.
//! Here the recogniser and its stream must OUTLIVE each call — the stream's accumulated state
//! is precisely what lets later audio correct earlier words — so both live in a resident
//! session that `stream_stt_push` feeds 200ms at a time.
//!
//! What this deliberately does NOT do: type into the user's application as they speak. Partial
//! hypotheses revise themselves ("saya mau" becomes "saya mau makan", and earlier words can
//! change too), and this app inserts text by clipboard and synthetic keystrokes, with no
//! handle on the target's document or undo stack. Every comparable cross-app tool — Wispr
//! Flow, Superwhisper, Aqua Voice — shows live text in its own window and inserts once, at the
//! end. The ones that type live (macOS Dictation, Windows Voice Access, VS Code Speech) can
//! only do it because the OS or the editor owns the text model.
use serde_json::json;
use sherpa_onnx::{OnlineModelConfig, OnlineRecognizerConfig, OnlineTransducerModelConfig};
use tauri::{Emitter, Manager};

use crate::speech_worker::Worker;

/// Emitted to the overlay as text firms up. Rate-limited by the caller.
#[derive(Clone, serde::Serialize)]
pub struct PartialTranscript {
    pub text: String,
    /// True once the utterance has been finalised — the overlay stops showing it as provisional.
    pub is_final: bool,
    /// Which stream produced this text. Bumped on every renew, so a partial decoded just
    /// before a commit (Backspace) can be told apart from the new segment's text and ignored,
    /// instead of bringing the deleted words back.
    pub seg: u64,
}

struct Session {
    /// The model runs in its own process (speech_worker.rs) so that unloading it gives the
    /// memory back to the machine.
    worker: Worker,
    /// Which live model it holds; another one chosen in Settings replaces it.
    model: String,
    last_emitted: String,
    last_emit_at: std::time::Instant,
    /// When this session last saw audio or a lifecycle call. Drives the idle eviction below.
    last_used: std::time::Instant,
    /// True between a start and its finish/cancel. A push already in flight when the user
    /// cancelled used to land on the freshly renewed stream and, because renew() backdates
    /// last_emit_at, emit a provisional transcript right AFTER the is_final clear, bringing
    /// the abandoned sentence back on screen.
    accepting: bool,
    /// Segment counter, see PartialTranscript::seg.
    seg: u64,
    /// The live text of this dictation is its result: the model reads every sentence twice (live_small.rs).
    again: bool,
    /// The sound of this sentence, and of the one before it: another ear can be asked about that one (`stream_stt_other`).
    /// None: it became too long to keep, and half of a sentence helps nobody.
    heard: Option<Vec<(i32, String)>>,
    /// Asked for at the start: the sound of a sentence is kept until the next one, to be heard by another ear. Otherwise never.
    keeps: bool,
    last: Vec<(i32, String)>,
}
/// About a minute: longer than this no command is.
const KEPT_LETTERS: usize = 2_600_000;

/// The ear for another language, beside the one that listens. In a process of its own as well, and gone when it is not needed.
struct Other {
    worker: Worker,
    model: String,
    last_used: std::time::Instant,
}
static OTHER: std::sync::Mutex<Option<Other>> = std::sync::Mutex::new(None);

impl Session {
    /// Start a fresh utterance on the SAME loaded model.
    ///
    /// A NEW stream, not `recognizer.reset()`. Reset is for an endpoint boundary inside a live
    /// stream; once `input_finished()` has been called the stream is done, and reusing it made
    /// the next dictation hand back the PREVIOUS one's text — the user saw their sentence
    /// pasted twice. Creating a stream is cheap; it is the model behind it that costs seconds
    /// and hundreds of megabytes, and that is what stays.
    fn renew(&mut self) {
        self.seg = self.seg.wrapping_add(1);
        self.last = self.heard.take().unwrap_or_default();
        self.heard = self.keeps.then(Vec::new);
        // A worker that died is noticed by the next push, which drops the session.
        let _ = self.worker.call(&json!({ "op": "renew", "again": self.again }), CALL_TIMEOUT);
        self.last_emitted.clear();
        self.last_emit_at = std::time::Instant::now() - std::time::Duration::from_secs(1);
    }
}

// A Mutex, not a channel: pushes arrive in order from one webview and each must finish decoding
// before the next is accepted, or partial results would interleave into nonsense.
static SESSION: std::sync::Mutex<Option<Session>> = std::sync::Mutex::new(None);
/// Chunks pushed into / refused by the current dictation, reported to the diagnostics log on
/// finish and reset there.
static PUSH_ACCEPTED: std::sync::atomic::AtomicU32 = std::sync::atomic::AtomicU32::new(0);
static PUSH_DROPPED: std::sync::atomic::AtomicU32 = std::sync::atomic::AtomicU32::new(0);


/// At most one partial per 100ms, the native recorder's chunk length: a longer gap held back a
/// word that was already decoded (with 200ms, up to 100ms of the gain from smaller chunks).
const MIN_EMIT_INTERVAL_MS: u128 = 100;

/// End the model's worker process after this long without a dictation.
///
/// Loaded, the model costs ~180-250MB. Reloading takes 2-3s, during which the live text shows
/// nothing, so a very short wait makes the first words of a dictation lag. It used to stay for
/// half an hour, because dropping it inside the app gave almost nothing back (482MB -> 442MB:
/// macOS's allocator keeps freed pages). It now lives in its own process, whose memory all goes
/// back to the machine when it exits, so ten minutes is worth it.
/// How long the worker may take. A push decodes 200ms of audio in ~20ms and a load takes 2-3s,
/// so these only ever trip on a worker that hangs; it is then killed and the session dropped,
/// instead of every later push, cancel and the idle evictor waiting on it for good.
const CALL_TIMEOUT: std::time::Duration = std::time::Duration::from_secs(10);
const LOAD_TIMEOUT: std::time::Duration = std::time::Duration::from_secs(60);

const IDLE_EVICT_AFTER: std::time::Duration = std::time::Duration::from_secs(10 * 60);

/// Serialises model loads: a warm-up fired at the shortcut press and the start that follows it
/// a moment later must share one load, not run two multi-second loads side by side.
static LOAD_LOCK: std::sync::Mutex<()> = std::sync::Mutex::new(());

/// The watchdog is spawned once, lazily, the first time a model is actually loaded.
static EVICTOR_STARTED: std::sync::atomic::AtomicBool = std::sync::atomic::AtomicBool::new(false);

fn start_idle_evictor() {
    if EVICTOR_STARTED.swap(true, std::sync::atomic::Ordering::SeqCst) {
        return;
    }
    std::thread::spawn(|| loop {
        std::thread::sleep(std::time::Duration::from_secs(30));
        let mut guard = SESSION.lock().unwrap_or_else(|e| e.into_inner());
        // A dictation in progress refreshes last_used every 200ms, so an idle check can
        // never evict a session that is mid-utterance.
        let idle = guard
            .as_ref()
            .map(|s| s.last_used.elapsed() >= IDLE_EVICT_AFTER)
            .unwrap_or(false);
        if idle {
            *guard = None; // drops the Worker: its process exits and its memory goes back
            crate::diag::log("live", "model unloaded after idle (worker exited)");
        }
        drop(guard);
        let mut other = OTHER.lock().unwrap_or_else(|e| e.into_inner());
        if other.as_ref().is_some_and(|o| o.last_used.elapsed() >= IDLE_EVICT_AFTER) {
            *other = None;
        }
    });
}

fn model_dir(app: &tauri::AppHandle, id: &str) -> Result<std::path::PathBuf, String> {
    Ok(app
        .path()
        .app_data_dir()
        .map_err(|e| e.to_string())?
        .join("speech-models")
        .join(id))
}

fn live_model_dir(app: &tauri::AppHandle, model_id: &str) -> Result<std::path::PathBuf, String> {
    let dir = model_dir(app, model_id)?;
    // Report a missing file here, before a worker is started.
    match crate::stt::small_live(model_id, None) {
        Some((file, _)) => {
            if let Some(gone) = [file, crate::live_small::VAD_FILE].into_iter().find(|f| !dir.join(f).exists()) {
                return Err(format!("model belum lengkap: {gone}"));
            }
        }
        None => { config_from_dir(&dir)?; }
    }
    Ok(dir)
}

/// The recogniser config for the model files in `dir`. Used by the worker process.
pub(crate) fn config_from_dir(dir: &std::path::Path) -> Result<OnlineRecognizerConfig, String> {
    let f = |n: &str| dir.join(n).to_string_lossy().to_string();

    let encoder = f("encoder-epoch-75-avg-11-chunk-16-left-128.int8.onnx");
    let decoder = f("decoder-epoch-75-avg-11-chunk-16-left-128.onnx");
    let joiner = f("joiner-epoch-75-avg-11-chunk-16-left-128.int8.onnx");
    let tokens = f("tokens.txt");
    for p in [&encoder, &decoder, &joiner, &tokens] {
        if !std::path::Path::new(p).exists() {
            return Err(format!("model belum lengkap: {p}"));
        }
    }

    let cfg = OnlineRecognizerConfig {
        model_config: OnlineModelConfig {
            transducer: OnlineTransducerModelConfig {
                encoder: Some(encoder),
                decoder: Some(decoder),
                joiner: Some(joiner),
            },
            tokens: Some(tokens),
            num_threads: 2,
            ..Default::default()
        },
        // Endpointing stays OFF: Silero in the overlay already decides when the user stopped
        // talking, and two independent endpointers would race to end the same utterance.
        enable_endpoint: false,
        ..Default::default()
    };
    Ok(cfg)
}

/// Is this model loaded? A session with another one is ended: its worker exits.
fn loaded(guard: &mut Option<Session>, model_id: &str) -> bool {
    if guard.as_ref().is_some_and(|s| s.model != model_id) {
        *guard = None;
    }
    guard.is_some()
}

/// Load the recognizer unless a session already holds it. Runs on a blocking thread, under
/// LOAD_LOCK (never under SESSION, see stream_stt_start), and installs the session before the
/// lock is released, so a caller waiting on it always finds the model. false: already there.
async fn load_if_absent(model_id: String, dir: std::path::PathBuf, accepting: bool) -> Result<bool, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let _load = LOAD_LOCK.lock().unwrap_or_else(|e| e.into_inner());
        if loaded(&mut SESSION.lock().unwrap_or_else(|e| e.into_inner()), &model_id) {
            return Ok(false);
        }
        let t0 = std::time::Instant::now();
        let mut worker = Worker::spawn()?;
        worker.call(&json!({ "op": "load", "model": model_id, "dir": dir.to_string_lossy() }), LOAD_TIMEOUT)?;
        dlog!("[LiveSTT] model loaded in {}ms (worker {})", t0.elapsed().as_millis(), worker.pid());
        crate::diag::log("live", &format!("model {model_id} loaded in {}ms (own process)", t0.elapsed().as_millis()));
        install_session(worker, model_id, accepting);
        Ok(true)
    })
    .await
    .map_err(|e| e.to_string())?
}

fn install_session(worker: Worker, model: String, accepting: bool) {
    *SESSION.lock().unwrap_or_else(|e| e.into_inner()) = Some(Session {
        worker,
        model,
        last_emitted: String::new(),
        last_emit_at: std::time::Instant::now() - std::time::Duration::from_secs(1),
        last_used: std::time::Instant::now(),
        accepting,
        seg: 0,
        again: false,
        heard: None,
        keeps: false,
        last: vec![],
    });
    start_idle_evictor();
}

/// Start loading the model the moment the voice shortcut is pressed, while the popup shows
/// and the microphone opens (~0.5-1s), instead of after. Accepts no audio by itself; the
/// stream_stt_start that follows picks the loaded model up.
#[tauri::command]
pub async fn stream_stt_warm(app: tauri::AppHandle, model_id: String) -> Result<(), String> {
    {
        let mut guard = SESSION.lock().unwrap_or_else(|e| e.into_inner());
        if let Some(s) = guard.as_mut().filter(|s| s.model == model_id) {
            s.last_used = std::time::Instant::now();
            return Ok(());
        }
    }
    let dir = live_model_dir(&app, &model_id)?;
    load_if_absent(model_id, dir, false).await?;
    Ok(())
}

#[tauri::command]
pub async fn stream_stt_start(app: tauri::AppHandle, model_id: String, again: Option<bool>, keep: Option<bool>) -> Result<(), String> {
    let (again, keep) = (again == Some(true), keep == Some(true));
    dlog!("[LiveSTT] start requested: {model_id}");
    let dir = live_model_dir(&app, &model_id)?;

    {
        let mut guard = SESSION.lock().unwrap_or_else(|e| e.into_inner());
        if let Some(s) = guard.as_mut().filter(|s| s.model == model_id) {
            (s.again, s.keeps) = (again, keep);
            s.renew(); // already warm: nothing to load, the shortcut is ready at once
            s.last_used = std::time::Instant::now();
            s.accepting = true;
            return Ok(());
        }
    }

    // Load OUTSIDE the lock. Holding it across the multi-second 340MB load parked every
    // other command on the mutex — pressing Esc during a cold start left stream_stt_cancel
    // blocked for the whole load, so the cancel visibly did nothing.
    if load_if_absent(model_id, dir, true).await? {
        if let Some(s) = SESSION.lock().unwrap_or_else(|e| e.into_inner()).as_mut().filter(|_| again || keep) {
            (s.again, s.keeps) = (again, keep);
            s.renew();
        }
        return Ok(());
    }

    // Someone else's load (the press-time warm-up, or a racing start) put the model in place.
    let mut guard = SESSION.lock().unwrap_or_else(|e| e.into_inner());
    if let Some(s) = guard.as_mut() {
        // Two starts raced; the earlier winner is already warm, so drop ours. Renew only an idle
        // session: when this load belongs to a run the user cancelled and a newer run is
        // already streaming into the session, renewing wiped everything it had recognised.
        if !s.accepting {
            (s.again, s.keeps) = (again, keep);
            s.renew();
            s.accepting = true;
        }
        s.last_used = std::time::Instant::now();
        return Ok(());
    }
    Err("model live tidak termuat".into())
}

/// Feed one chunk of PCM. `samples_b64` is base64 of little-endian i16 mono at `sample_rate`.
#[tauri::command]
pub async fn stream_stt_push(
    app: tauri::AppHandle,
    samples_b64: String,
    sample_rate: i32,
) -> Result<(), String> {
    let mut guard = SESSION.lock().unwrap_or_else(|e| e.into_inner());
    let Some(s) = guard.as_mut() else {
        // Not an error: a chunk in flight when the user cancelled is expected.
        dlog!("[LiveSTT] push dropped: no session");
        PUSH_DROPPED.fetch_add(1, std::sync::atomic::Ordering::Relaxed);
        return Ok(());
    };
    if !s.accepting {
        PUSH_DROPPED.fetch_add(1, std::sync::atomic::Ordering::Relaxed);
        return Ok(()); // late chunk from a finished/cancelled run
    }
    PUSH_ACCEPTED.fetch_add(1, std::sync::atomic::Ordering::Relaxed);

    {
        // Kept after the outage it exposed: a JS-side bug meant this function was never
        // called at all, and only a counter printing on chunk #0 proved it. Debug builds only.
        static N: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(0);
        let n = N.fetch_add(1, std::sync::atomic::Ordering::Relaxed);
        if n % 25 == 0 {
            dlog!("[LiveSTT] push #{n}: {} bytes @{}Hz", samples_b64.len(), sample_rate);
        }
    }
    s.last_used = std::time::Instant::now();
    if s.model == "streaming-multi" || s.heard.as_ref().is_some_and(|h| h.iter().map(|x| x.1.len()).sum::<usize>() > KEPT_LETTERS) {
        s.heard = None;
    }
    if let Some(heard) = s.heard.as_mut() {
        heard.push((sample_rate, samples_b64.clone()));
    }
    let text = match s.worker.text(&json!({ "op": "push", "rate": sample_rate, "pcm": samples_b64 }), CALL_TIMEOUT) {
        Ok(t) => t,
        Err(e) => {
            // The worker died (crash, killed): drop the session so the next dictation starts a
            // new one instead of failing every chunk.
            crate::diag::log("live", &format!("worker failed, session dropped: {}", e.chars().take(80).collect::<String>()));
            *guard = None;
            return Err(e);
        }
    };
    {
        let changed = text != s.last_emitted && !text.is_empty();
        let due = s.last_emit_at.elapsed().as_millis() >= MIN_EMIT_INTERVAL_MS;
        if changed && due {
            dlog!("[LiveSTT] partial: {:?}", &text.chars().take(60).collect::<String>());
            s.last_emitted = text.clone();
            s.last_emit_at = std::time::Instant::now();
            let _ = app.emit(
                "live-transcript",
                PartialTranscript { text, is_final: false, seg: s.seg },
            );
        }
    }
    Ok(())
}

/// End the utterance and return the final text. Always tears the session down.
#[tauri::command]
pub async fn stream_stt_finish(app: tauri::AppHandle) -> Result<String, String> {
    let mut guard = SESSION.lock().unwrap_or_else(|e| e.into_inner());
    let Some(s) = guard.as_mut() else {
        // Session already gone (live toggled off mid-dictation): still send the final
        // marker, or the transcript window keeps the abandoned sentence in state.
        let _ = app.emit("live-transcript", PartialTranscript { text: String::new(), is_final: true, seg: 0 });
        return Ok(String::new());
    };

    let mut second = String::new();
    let text = match s.worker.call(&json!({ "op": "finish" }), CALL_TIMEOUT) {
        Ok(r) => {
            if s.again {
                second = r.get("again").and_then(|a| Some((a.get(0)?.as_u64()?, a.get(1)?.as_u64()?, a.get(2)?.as_u64()?))).map_or(" read once".into(), |(read, of, ms)| format!(" read twice {read}/{of}, {ms}ms at the end"));
            }
            r.get("text").and_then(|t| t.as_str()).unwrap_or("").to_string()
        }
        Err(e) => {
            crate::diag::log("live", &format!("worker failed at finish: {}", e.chars().take(80).collect::<String>()));
            *guard = None;
            let _ = app.emit("live-transcript", PartialTranscript { text: String::new(), is_final: true, seg: 0 });
            return Err(e);
        }
    };
    dlog!("[LiveSTT] finish: {} chars", text.len());
    // Per-dictation counters: an empty result with chunks accepted means the model heard audio
    // but recognised nothing; with none accepted, the audio never reached it.
    crate::diag::log(
        "live",
        &format!(
            "finish chars={} chunks accepted={} dropped={}{second}",
            text.chars().count(),
            PUSH_ACCEPTED.swap(0, std::sync::atomic::Ordering::Relaxed),
            PUSH_DROPPED.swap(0, std::sync::atomic::Ordering::Relaxed),
        ),
    );

    // Kept loaded on purpose. Dropping it here would make the NEXT shortcut press wait for a
    // few hundred megabytes to load again — the delay the user loses their first words to.
    // stream_stt_release frees it when live dictation is switched off.
    let mut seg = 0;
    if let Some(s) = guard.as_mut() {
        s.renew();
        s.last_used = std::time::Instant::now();
        s.accepting = false;
        seg = s.seg;
    }
    let _ = app.emit(
        "live-transcript",
        PartialTranscript { text: text.clone(), is_final: true, seg },
    );
    Ok(text)
}

/// Throw the session away without producing text (user cancelled).
#[tauri::command]
pub async fn stream_stt_cancel(app: tauri::AppHandle) -> Result<(), String> {
    if let Some(s) = SESSION.lock().unwrap_or_else(|e| e.into_inner()).as_mut() {
        s.renew();
        s.accepting = false;
    }
    // The overlay clears its text only on an is_final event; without one a cancelled
    // session's sentence lingered and flashed up when the window was next shown.
    let _ = app.emit("live-transcript", PartialTranscript { text: String::new(), is_final: true, seg: 0 });
    Ok(())
}

/// Result of a mid-dictation commit: the flushed text of the segment that just ended, and the
/// id of the segment that starts now (partials from older segments must be ignored).
#[derive(serde::Serialize)]
pub struct CommitResult {
    pub text: String,
    pub seg: u64,
}

/// End the CURRENT segment without ending the dictation: flush the recogniser's look-ahead so
/// the last words are not lost, return that text, and start a new stream on the same model.
///
/// Used by live editing (Backspace). Deleting words the recogniser could still revise does not
/// work: its next partial would bring them back. Freezing the text first makes it editable,
/// and the audio that follows lands in a fresh segment.
#[tauri::command]
pub async fn stream_stt_commit() -> Result<CommitResult, String> {
    let mut guard = SESSION.lock().unwrap_or_else(|e| e.into_inner());
    let Some(s) = guard.as_mut() else {
        return Ok(CommitResult { text: String::new(), seg: 0 });
    };
    if !s.accepting {
        return Ok(CommitResult { text: String::new(), seg: s.seg });
    }
    let text = match s.worker.text(&json!({ "op": "finish" }), CALL_TIMEOUT) {
        Ok(t) => t,
        Err(e) => {
            *guard = None;
            return Err(e);
        }
    };
    s.renew(); // keeps accepting = true: the dictation goes on
    s.last_used = std::time::Instant::now();
    Ok(CommitResult { text, seg: s.seg })
}

/// The sentence that was just closed, heard by the ear for another language. The one that listens goes on meanwhile.
#[tauri::command]
pub async fn stream_stt_other(app: tauri::AppHandle, model_id: String, seg: u64) -> Result<String, String> {
    let sound = SESSION.lock().unwrap_or_else(|e| e.into_inner()).as_ref().filter(|s| s.model != model_id && s.seg == seg).map(|s| s.last.clone()).unwrap_or_default();
    if sound.is_empty() {
        return Ok(String::new());
    }
    let dir = live_model_dir(&app, &model_id)?;
    tauri::async_runtime::spawn_blocking(move || {
        let t0 = std::time::Instant::now();
        let mut other = OTHER.lock().unwrap_or_else(|e| e.into_inner());
        if other.as_ref().is_none_or(|o| o.model != model_id) {
            let mut worker = Worker::spawn()?;
            worker.call(&json!({ "op": "load", "model": model_id, "dir": dir.to_string_lossy() }), LOAD_TIMEOUT)?;
            *other = Some(Other { worker, model: model_id, last_used: t0 });
        }
        let o = other.as_mut().ok_or("no ear")?;
        let mut hear = || {
            for (rate, pcm) in &sound {
                o.worker.text(&json!({ "op": "push", "rate": rate, "pcm": pcm }), CALL_TIMEOUT)?;
            }
            let text = o.worker.text(&json!({ "op": "finish" }), CALL_TIMEOUT)?;
            o.worker.call(&json!({ "op": "renew", "again": false }), CALL_TIMEOUT)?;
            Ok::<_, String>(text)
        };
        let text = hear();
        o.last_used = std::time::Instant::now();
        if text.is_err() {
            *other = None;
        }
        crate::diag::log("live", &format!("heard by the other ear in {}ms", t0.elapsed().as_millis()));
        text
    })
    .await
    .map_err(|e| e.to_string())?
}

/// The sentence so far, read as carefully as at its end, while it may still go on.
#[tauri::command]
pub async fn stream_stt_peek() -> Result<String, String> {
    let mut guard = SESSION.lock().unwrap_or_else(|e| e.into_inner());
    match guard.as_mut().filter(|s| s.accepting) {
        Some(s) => s.worker.text(&json!({ "op": "peek" }), CALL_TIMEOUT),
        None => Ok(String::new()),
    }
}

/// Free the model. Called when live dictation is turned off — there is no reason to hold a few
/// hundred megabytes for a feature the user has switched away from.
#[tauri::command]
pub async fn stream_stt_release() -> Result<(), String> {
    *SESSION.lock().unwrap_or_else(|e| e.into_inner()) = None;
    *OTHER.lock().unwrap_or_else(|e| e.into_inner()) = None;
    Ok(())
}
