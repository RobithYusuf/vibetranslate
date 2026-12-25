//! The Files page. What it makes is saved where the user says, and a recording is turned into text
//! by the small speech model on this computer: the page decodes the file and hands over the sound
//! in pieces, so an hour of it never lies here at once.
use std::path::PathBuf;
use std::sync::Mutex;
use std::time::Duration;

use base64::Engine as _;
use serde_json::json;
use tauri::ipc::{InvokeBody, Request};
use tauri_plugin_dialog::DialogExt;

use crate::speech_worker::Worker;

/// Two minutes of sound: 16 kHz, 16 bits.
const MOST_AT_ONCE: usize = 120 * 16_000 * 2;

/// The bytes a page sent. They come as they are; where the system cannot do that, as numbers.
fn body(request: &Request<'_>) -> Result<Vec<u8>, String> {
    match request.body() {
        InvokeBody::Raw(b) => Ok(b.clone()),
        InvokeBody::Json(v) => serde_json::from_value(v.clone()).map_err(|_| "no bytes".to_string()),
    }
}

/// The last file saved here: the only one that is shown in its folder, so that a page cannot name one.
static SAVED: Mutex<Option<PathBuf>> = Mutex::new(None);

/// A name that is only a name, on every system.
fn plain_name(name: &str) -> String {
    let clean: String = name.chars().map(|c| if c.is_control() || "/\\:*?\"<>|".contains(c) { '_' } else { c }).collect();
    let clean = clean.trim().trim_start_matches('.').chars().take(180).collect::<String>();
    if clean.is_empty() { "file".into() } else { clean }
}

/// Asks where, and writes the file. Its name, or nothing when the user changed their mind. The name
/// that is offered comes in the header `name`, percent-encoded.
#[tauri::command]
pub async fn save_file(window: tauri::WebviewWindow, request: Request<'_>) -> Result<Option<String>, String> {
    let bytes = body(&request)?;
    let name = request.headers().get("name").and_then(|v| v.to_str().ok()).unwrap_or("file");
    let name = plain_name(&percent_encoding::percent_decode_str(name).decode_utf8_lossy());
    let (tx, rx) = std::sync::mpsc::channel();
    window.dialog().file().set_parent(&window).set_file_name(&name).save_file(move |to| {
        let _ = tx.send(to);
    });
    let to = tauri::async_runtime::spawn_blocking(move || rx.recv()).await.map_err(|e| e.to_string())?;
    let Some(to) = to.map_err(|e| e.to_string())? else { return Ok(None) };
    let path = to.into_path().map_err(|e| e.to_string())?;
    let size = bytes.len();
    let at = path.clone();
    tauri::async_runtime::spawn_blocking(move || std::fs::write(&at, bytes)).await.map_err(|e| e.to_string())?.map_err(|e| e.to_string())?;
    crate::diag::log("files", &format!("saved {}KB", size / 1024));
    let saved = path.file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or(name);
    *SAVED.lock().unwrap_or_else(|e| e.into_inner()) = Some(path);
    Ok(Some(saved))
}

/// Shows the saved file in its folder.
#[tauri::command]
pub fn show_saved_file() -> Result<(), String> {
    let path = SAVED.lock().unwrap_or_else(|e| e.into_inner()).clone().ok_or("nothing saved")?;
    #[cfg(target_os = "macos")]
    let mut cmd = {
        let mut c = std::process::Command::new("/usr/bin/open");
        c.arg("-R").arg(&path);
        c
    };
    #[cfg(target_os = "windows")]
    let mut cmd = {
        use std::os::windows::process::CommandExt;
        let mut c = std::process::Command::new("explorer");
        // Not as an argument of its own: Explorer reads the line itself, quotes and all.
        c.raw_arg(format!("/select,\"{}\"", path.display()));
        c
    };
    #[cfg(target_os = "linux")]
    let mut cmd = {
        let mut c = std::process::Command::new("xdg-open");
        c.arg(path.parent().unwrap_or(&path));
        c
    };
    let mut child = cmd.spawn().map_err(|e| e.to_string())?;
    std::thread::spawn(move || {
        let _ = child.wait();
    });
    Ok(())
}

/// The model that turns a recording into text, in a process of its own (speech_worker.rs).
/// With the number of the recording it is for: one that was given up ends later than the next begins.
static LISTENER: Mutex<Option<(u64, Worker)>> = Mutex::new(None);

/// A sentence, and where in the piece it starts and ends (seconds).
type Said = (String, f32, f32);

fn load(dir: &std::path::Path, model: &str, lang: Option<&str>) -> Result<Worker, String> {
    let mut worker = Worker::spawn()?;
    worker.call(&json!({ "op": "load", "model": model, "lang": lang, "dir": dir.to_string_lossy() }), Duration::from_secs(60))?;
    Ok(worker)
}

fn hear(worker: &mut Worker, pcm: &[u8]) -> Result<Vec<Said>, String> {
    let pcm = base64::engine::general_purpose::STANDARD.encode(pcm);
    // About 20 times faster than it was spoken, so even a slow computer is done long before this.
    let mut r = worker.call(&json!({ "op": "recorded", "pcm": pcm }), Duration::from_secs(300))?;
    serde_json::from_value(r["said"].take()).map_err(|e| e.to_string())
}

/// Load `model` ("live-id", "live-en", …) for a recording in `lang`, one of its languages. One that was left unfinished is dropped.
/// Answers with the number `recording_end` wants.
#[tauri::command]
pub async fn recording_begin(app: tauri::AppHandle, model: String, lang: Option<String>) -> Result<u64, String> {
    static COUNT: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(1);
    let dir = crate::stt::installed_small_live(&app, &model, lang.as_deref())?;
    tauri::async_runtime::spawn_blocking(move || {
        let mut slot = LISTENER.lock().unwrap_or_else(|e| e.into_inner());
        *slot = None;
        let number = COUNT.fetch_add(1, std::sync::atomic::Ordering::Relaxed);
        *slot = Some((number, load(&dir, &model, lang.as_deref())?));
        Ok(number)
    })
    .await
    .map_err(|e| e.to_string())?
}

/// The next piece of it (16 kHz, one channel, 16 bits), as text. The page cuts where nobody speaks.
#[tauri::command]
pub async fn recording_hear(request: Request<'_>) -> Result<Vec<Said>, String> {
    let pcm = body(&request)?;
    if pcm.len() > MOST_AT_ONCE {
        return Err("too much sound at once".into());
    }
    tauri::async_runtime::spawn_blocking(move || {
        let mut slot = LISTENER.lock().unwrap_or_else(|e| e.into_inner());
        hear(&mut slot.as_mut().ok_or("no recording")?.1, &pcm)
    })
    .await
    .map_err(|e| e.to_string())?
}

/// The recording is done, or given up: the model's process ends.
#[tauri::command]
pub async fn recording_end(number: u64) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || drop(LISTENER.lock().unwrap_or_else(|e| e.into_inner()).take_if(|(n, _)| *n == number))).await.map_err(|e| e.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_name_is_only_a_name() {
        assert_eq!(plain_name("../../etc/passwd"), "_.._etc_passwd");
        assert_eq!(plain_name("surat: a/b?.pdf"), "surat_ a_b_.pdf");
        assert_eq!(plain_name("Undangan (Indonesia).pdf"), "Undangan (Indonesia).pdf");
        assert_eq!(plain_name("  "), "file");
        assert_eq!(plain_name("請求書.pdf"), "請求書.pdf");
    }

    /// By hand, with the app built beside it (the worker is the app itself):
    /// `VT_PCM=<raw 16 kHz mono s16le> VT_DIR=<folder of the model> VT_MODEL=live-en cargo test --bin vibetranslate hears_a_recording -- --ignored --nocapture`
    #[test]
    #[ignore]
    fn hears_a_recording() {
        let pcm = std::fs::read(std::env::var("VT_PCM").unwrap()).unwrap();
        let (_, lang) = crate::stt::small_live(&std::env::var("VT_MODEL").unwrap(), None).unwrap();
        let file = crate::stt::small_live(&std::env::var("VT_MODEL").unwrap(), None).unwrap().0;
        let mut model = crate::live_small::SmallLive::load(&PathBuf::from(std::env::var("VT_DIR").unwrap()), file, lang).unwrap();
        let t0 = std::time::Instant::now();
        for (i, piece) in pcm.chunks(MOST_AT_ONCE).enumerate() {
            let samples: Vec<f32> = piece.chunks_exact(2).map(|b| i16::from_le_bytes([b[0], b[1]]) as f32 / 32768.0).collect();
            for (text, from, to) in model.recorded(&samples) {
                println!("SAID {:.2} {:.2} {text}", from + 120.0 * i as f32, to + 120.0 * i as f32);
            }
        }
        println!("{:.0}s of sound in {:.1}s", pcm.len() as f32 / 32000.0, t0.elapsed().as_secs_f32());
    }
}
