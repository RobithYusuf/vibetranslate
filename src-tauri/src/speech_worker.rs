//! The live-dictation model in a process of its own.
//!
//! Loaded, the streaming model holds ~180-250MB of the app's memory. Dropping it inside the
//! app does not give that back: macOS's allocator keeps the freed pages on its own free lists
//! (measured 482MB -> 442MB after an eviction, see stt_stream.rs). A separate process does:
//! when it exits, every page it held goes back to the machine. So the app starts this worker
//! (its own executable with WORKER_ARG) when live dictation needs the model, and ends it after
//! the model has gone unused for a while.
//!
//! Protocol: one JSON object per line on stdin, one reply per line on stdout prefixed with
//! MARK (anything else the native libraries print is skipped). A reply with "error" is a
//! failure. The worker exits when its stdin closes, so it never outlives the app.
//!
//! The same executable also hosts the offline (one-shot) models of stt.rs, in a worker of
//! their own: Whisper alone is ~1GB, and it too only goes back to the machine when the
//! process that loaded it exits.
use std::io::{BufRead, BufReader, Write};
use std::process::{Child, ChildStdin, Command, Stdio};
use std::sync::mpsc::{self, Receiver, RecvTimeoutError};
use std::time::Duration;

use base64::Engine as _;
use serde_json::{json, Value};
use sherpa_onnx::{GenerationConfig, OfflineRecognizer, OfflineRecognizerConfig, OfflineTts, OnlineRecognizer, OnlineStream};

use crate::live_small::SmallLive;
use crate::which_language::WhichLanguage;

pub const WORKER_ARG: &str = "--speech-worker";
const MARK: &str = "@@vt ";

/// The recogniser looks ahead (chunk-16-left-128), so the final words only come out once it
/// has seen silence past them. Without this a dictation loses its last word every time.
const TAIL_SILENCE_MS: usize = 500;

/// The app's handle on a running worker. Dropping it ends the process.
pub struct Worker {
    child: Child,
    stdin: ChildStdin,
    /// Replies, read from the worker's stdout by a thread of their own so that a wait can
    /// time out. The thread ends when the worker's stdout closes.
    replies: Receiver<Result<Value, String>>,
}

impl Worker {
    pub fn spawn() -> Result<Self, String> {
        let exe = std::env::current_exe().map_err(|e| format!("speech worker: {e}"))?;
        let mut cmd = Command::new(exe);
        cmd.arg(WORKER_ARG)
            // macOS's allocator keeps freed pages dirty (and counted against the process) until
            // memory gets tight. Loading the model frees large file buffers, so the worker sat
            // at ~600MB; in space-efficient mode it returns them at once: 180MB, measured with
            // the same load time, decode speed and text. Only this process gets the mode.
            .env("MallocSpaceEfficient", "1")
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::null());
        #[cfg(windows)]
        {
            use std::os::windows::process::CommandExt;
            cmd.creation_flags(0x0800_0000); // CREATE_NO_WINDOW
        }
        let mut child = cmd.spawn().map_err(|e| format!("speech worker: {e}"))?;
        let (Some(stdin), Some(stdout)) = (child.stdin.take(), child.stdout.take()) else {
            let _ = child.kill();
            let _ = child.wait();
            return Err("speech worker: no pipes".into());
        };
        let (tx, replies) = mpsc::channel();
        std::thread::Builder::new()
            .name("speech-worker-reader".into())
            .spawn(move || {
                crate::live_small::first_in_line(); // it only hands on what is there
                let mut reader = BufReader::new(stdout);
                let mut buf = String::new();
                loop {
                    buf.clear();
                    match reader.read_line(&mut buf) {
                        Ok(0) | Err(_) => {
                            let _ = tx.send(Err("speech worker exited".into()));
                            return;
                        }
                        Ok(_) => {}
                    }
                    // Anything the native libraries print is not a reply: skip it.
                    let Some(rest) = buf.trim_end().strip_prefix(MARK) else { continue };
                    let reply = serde_json::from_str::<Value>(rest)
                        .map_err(|e| format!("speech worker: {e}"))
                        .and_then(|v| match v.get("error").and_then(|e| e.as_str()) {
                            Some(err) => Err(err.to_string()),
                            None => Ok(v),
                        });
                    if tx.send(reply).is_err() {
                        return; // the Worker was dropped
                    }
                }
            })
            .map_err(|e| format!("speech worker: {e}"))?;
        Ok(Self { child, stdin, replies })
    }

    pub fn pid(&self) -> u32 {
        self.child.id()
    }

    /// Send one request and wait up to `timeout` for its reply. A worker that does not answer
    /// in time is killed: whoever holds it then drops it, and the next use starts a new one.
    pub fn call(&mut self, req: &Value, timeout: Duration) -> Result<Value, String> {
        let mut line = req.to_string();
        line.push('\n');
        self.stdin
            .write_all(line.as_bytes())
            .and_then(|_| self.stdin.flush())
            .map_err(|e| format!("speech worker gone: {e}"))?;
        match self.replies.recv_timeout(timeout) {
            Ok(reply) => reply,
            Err(RecvTimeoutError::Timeout) => {
                let _ = self.child.kill();
                Err(format!("speech worker did not answer in {}s", timeout.as_secs()))
            }
            Err(RecvTimeoutError::Disconnected) => Err("speech worker exited".into()),
        }
    }

    pub fn text(&mut self, req: &Value, timeout: Duration) -> Result<String, String> {
        Ok(self.call(req, timeout)?.get("text").and_then(|t| t.as_str()).unwrap_or("").to_string())
    }
}

impl Drop for Worker {
    fn drop(&mut self) {
        let _ = self.child.kill();
        let _ = self.child.wait(); // reap, or it lingers as a zombie for the app's lifetime
    }
}

/// The worker's main loop. Called from main() before anything else when WORKER_ARG is given.
pub fn run() -> ! {
    let stdin = std::io::stdin();
    let mut out = std::io::stdout().lock();
    let mut state = State::default();
    for line in stdin.lock().lines() {
        let Ok(line) = line else { break };
        let reply = handle(&line, &mut state).unwrap_or_else(|e| json!({ "error": e }));
        if writeln!(out, "{MARK}{reply}").and_then(|_| out.flush()).is_err() {
            break;
        }
    }
    std::process::exit(0)
}

enum Live {
    /// Eight languages in one model.
    Multi(OnlineRecognizer, OnlineStream),
    /// One language.
    Small(Box<SmallLive>),
}

#[derive(Default)]
struct State {
    /// The live model and its current stream.
    online: Option<Live>,
    /// Beside the live model, for subtitles: is it the language that is spoken?
    which: Option<WhichLanguage>,
    /// The offline model, with the key (model, folder, language) it was built for.
    offline: Option<(String, OfflineRecognizer)>,
    /// The voice that reads aloud (stt.rs, ModelKind::Voice).
    voice: Option<OfflineTts>,
}

pub(crate) fn pcm_from_b64(b64: &str) -> Result<Vec<f32>, String> {
    let bytes = base64::engine::general_purpose::STANDARD
        .decode(b64.as_bytes())
        .map_err(|e| format!("base64: {e}"))?;
    Ok(bytes
        .chunks_exact(2)
        .map(|c| i16::from_le_bytes([c[0], c[1]]) as f32 / 32768.0)
        .collect())
}

fn handle(line: &str, state: &mut State) -> Result<Value, String> {
    let req: Value = serde_json::from_str(line).map_err(|e| e.to_string())?;
    let model = &mut state.online;
    match req.get("op").and_then(|o| o.as_str()).unwrap_or("") {
        "load" => {
            let dir = req.get("dir").and_then(|d| d.as_str()).ok_or("load: no dir")?;
            let dir = std::path::Path::new(dir);
            let id = req.get("model").and_then(|m| m.as_str()).unwrap_or("");
            let lang = req.get("lang").and_then(|l| l.as_str());
            let t0 = std::time::Instant::now();
            *model = Some(if let Some((file, lang)) = crate::stt::small_live(id, lang) {
                let mut small = SmallLive::load(dir, file, lang)?;
                if req["eager"] == true {
                    small.eager();
                }
                Live::Small(Box::new(small))
            } else {
                let cfg = crate::stt_stream::config_from_dir(dir)?;
                let rec = OnlineRecognizer::create(&cfg).ok_or("gagal memuat model live")?;
                let stream = rec.create_stream();
                Live::Multi(rec, stream)
            });
            // Only a hint: without it the subtitles are as good.
            state.which = req.get("which").and_then(|w| w.as_str()).zip(lang).and_then(|(file, lang)| {
                WhichLanguage::load(file.as_ref(), &dir.join(crate::live_small::VAD_FILE), lang, crate::stt::live_languages()).ok()
            });
            Ok(json!({ "ms": t0.elapsed().as_millis() as u64, "which": state.which.is_some() }))
        }
        "renew" => {
            // A NEW stream, never reset(): once input_finished() has been called the stream is
            // done, and reusing it handed the next dictation the previous one's text.
            match model.as_mut().ok_or("model not loaded")? {
                Live::Multi(rec, stream) => *stream = rec.create_stream(),
                Live::Small(small) => small.renew(req.get("again").and_then(|a| a.as_bool()) == Some(true)),
            }
            Ok(json!({}))
        }
        "push" => {
            let model = model.as_mut().ok_or("model not loaded")?;
            let rate = req.get("rate").and_then(|r| r.as_i64()).unwrap_or(16000) as i32;
            let samples = pcm_from_b64(req.get("pcm").and_then(|p| p.as_str()).unwrap_or(""))?;
            let (rec, stream) = match model {
                Live::Multi(rec, stream) => (rec, stream),
                Live::Small(_) if rate != 16000 => return Err(format!("live: {rate} Hz audio")),
                Live::Small(small) => return Ok(json!({ "text": small.push(&samples) })),
            };
            stream.accept_waveform(rate, &samples);
            while rec.is_ready(stream) {
                rec.decode(stream);
            }
            let text = rec.get_result(stream).map(|r| r.text).unwrap_or_default();
            Ok(json!({ "text": text }))
        }
        "caption" => {
            let Live::Small(small) = model.as_mut().ok_or("model not loaded")? else { return Err("caption: wrong model".into()) };
            let samples = pcm_from_b64(req.get("pcm").and_then(|p| p.as_str()).unwrap_or(""))?;
            let (said, open) = small.caption(&samples);
            let mut answer = json!({ "said": said, "open": open });
            // Only when there is news: the other language that is spoken, or null: it is the right one after all.
            if let Some(other) = state.which.as_mut().and_then(|w| w.hear(&samples)) {
                answer["other"] = json!(other);
            }
            Ok(answer)
        }
        "recorded" => {
            let Live::Small(small) = model.as_mut().ok_or("model not loaded")? else { return Err("recorded: wrong model".into()) };
            Ok(json!({ "said": small.recorded(&pcm_from_b64(req.get("pcm").and_then(|p| p.as_str()).unwrap_or(""))?) }))
        }
        // The words so far, as good as they get, while more may come.
        "peek" => Ok(match model.as_mut().ok_or("model not loaded")? {
            Live::Multi(rec, stream) => json!({ "text": rec.get_result(stream).map(|r| r.text).unwrap_or_default() }),
            Live::Small(small) => json!({ "text": small.peek() }),
        }),
        "finish" => {
            let (rec, stream) = match model.as_mut().ok_or("model not loaded")? {
                Live::Multi(rec, stream) => (rec, stream),
                Live::Small(small) => {
                    let text = small.finish();
                    let t0 = std::time::Instant::now();
                    return Ok(match small.again() {
                        Some((better, read, of)) => json!({ "text": better, "again": [read, of, t0.elapsed().as_millis() as u64] }),
                        None => json!({ "text": text }),
                    });
                }
            };
            let tail = vec![0f32; 16000 * TAIL_SILENCE_MS / 1000];
            stream.accept_waveform(16000, &tail);
            stream.input_finished();
            while rec.is_ready(stream) {
                rec.decode(stream);
            }
            let text = rec.get_result(stream).map(|r| r.text).unwrap_or_default();
            Ok(json!({ "text": text }))
        }
        "offline" => {
            // Load the offline model unless it is the one already loaded, then decode "pcm" if
            // the request has any (a prewarm sends none).
            let model_id = req.get("model").and_then(|m| m.as_str()).ok_or("offline: no model")?;
            let dir = req.get("dir").and_then(|d| d.as_str()).ok_or("offline: no dir")?;
            let language = req.get("language").and_then(|l| l.as_str());
            let (key, model_config, whisper) =
                crate::stt::offline_setup(model_id, std::path::Path::new(dir), language)?;
            if state.offline.as_ref().map(|(k, _)| k.as_str()) != Some(key.as_str()) {
                state.offline = None; // free the old model before loading the next one
                let config = OfflineRecognizerConfig { model_config, ..Default::default() };
                let rec = OfflineRecognizer::create(&config).ok_or("gagal memuat model offline")?;
                state.offline = Some((key, rec));
            }
            let Some(pcm) = req.get("pcm").and_then(|p| p.as_str()) else {
                return Ok(json!({}));
            };
            let rate = req.get("rate").and_then(|r| r.as_u64()).unwrap_or(16000) as usize;
            let samples = pcm_from_b64(pcm)?;
            if samples.is_empty() {
                return Err("audio kosong".into());
            }
            let (_, rec) = state.offline.as_ref().expect("loaded above");
            Ok(json!({ "text": crate::stt::decode_offline(rec, &samples, rate, whisper) }))
        }
        "voice" => {
            let dir = req.get("dir").and_then(|d| d.as_str()).ok_or("voice: no dir")?;
            state.voice = Some(OfflineTts::create(&crate::stt::voice_config(std::path::Path::new(dir))).ok_or("gagal memuat suara")?);
            Ok(json!({}))
        }
        "say" => {
            let voice = state.voice.as_ref().ok_or("voice not loaded")?;
            let number = |k: &str, or: f64| req.get(k).and_then(|v| v.as_f64()).unwrap_or(or);
            // A NUL would end the text (and the process) on its way to the C side.
            let text = req.get("text").and_then(|t| t.as_str()).unwrap_or("").replace('\0', " ");
            if text.trim().is_empty() {
                return Err("nothing to say".into());
            }
            let lang = req.get("lang").and_then(|l| l.as_str()).unwrap_or("id");
            let how = GenerationConfig {
                sid: (number("voice", 0.0) as i32).clamp(0, voice.num_speakers().max(1) - 1),
                speed: number("speed", 1.0).clamp(0.7, 2.0) as f32,
                num_steps: number("steps", 5.0).clamp(2.0, 12.0) as i32,
                silence_scale: 0.2,
                extra: Some([("lang".to_string(), json!(lang))].into()),
                ..Default::default()
            };
            let made = voice.generate_with_config(&text, &how, None::<fn(&[f32], f32) -> bool>).ok_or("nothing was said")?;
            let pcm: Vec<u8> = made.samples().iter().flat_map(|v| ((v.clamp(-1.0, 1.0) * 32767.0) as i16).to_le_bytes()).collect();
            Ok(json!({ "rate": made.sample_rate(), "pcm": base64::engine::general_purpose::STANDARD.encode(pcm) }))
        }
        other => Err(format!("unknown op {other:?}")),
    }
}
