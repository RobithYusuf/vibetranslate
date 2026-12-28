//! The Files page. What it makes is saved where the user says, and a recording is turned into text
//! by the small speech model on this computer: the page decodes the file and hands over the sound
//! in pieces, so an hour of it never lies here at once.
use std::path::PathBuf;
use std::sync::Mutex;
use std::time::Duration;

use base64::Engine as _;
use serde_json::json;
use tauri::ipc::{InvokeBody, Request};
use tauri::Manager;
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

/// Windows' own Explorer. By its name alone, a program called explorer.exe beside ours would be started.
#[cfg(target_os = "windows")]
pub fn explorer() -> std::process::Command {
    let windows = std::env::var_os("SystemRoot").map(PathBuf::from).filter(|p| p.is_absolute()).unwrap_or_else(|| "C:\\Windows".into());
    std::process::Command::new(windows.join("explorer.exe"))
}

/// Made out of a file that may come from the internet: marked as such, so that Word opens it protected.
/// The mark of the original does not reach us.
#[cfg(target_os = "windows")]
fn mark_as_foreign(path: &std::path::Path) {
    let mut stream = path.as_os_str().to_owned();
    stream.push(":Zone.Identifier");
    let _ = std::fs::write(stream, "[ZoneTransfer]\r\nZoneId=3\r\n");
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
    let write = move || {
        std::fs::write(&at, bytes)?;
        #[cfg(target_os = "windows")]
        if at.extension().and_then(|e| e.to_str()).is_some_and(|e| ["docx", "pdf", "html", "htm"].contains(&e.to_ascii_lowercase().as_str())) {
            mark_as_foreign(&at);
        }
        Ok::<_, std::io::Error>(())
    };
    tauri::async_runtime::spawn_blocking(write).await.map_err(|e| e.to_string())?.map_err(|e| e.to_string())?;
    crate::diag::log("files", &format!("saved {}KB", size / 1024));
    let saved = path.file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or(name);
    *SAVED.lock().unwrap_or_else(|e| e.into_inner()) = Some(path);
    Ok(Some(saved))
}

/// The kinds of files that are made here. Nothing else is opened, whatever a page asks for.
const MADE: [&str; 9] = ["pdf", "docx", "txt", "md", "markdown", "srt", "vtt", "html", "htm"];

fn is_made_here(name: &str) -> bool {
    std::path::Path::new(name).extension().and_then(|e| e.to_str()).is_some_and(|e| MADE.contains(&e.to_ascii_lowercase().as_str()))
}

/// Opens a file that was made here in the app this computer has for it, from a copy in our own folder for
/// passing things (the system's is shared with everybody on Linux): the user has not said yet where it is to stay. Copies of the days before go away.
#[tauri::command]
pub async fn open_made_file(app: tauri::AppHandle, request: Request<'_>) -> Result<(), String> {
    let bytes = body(&request)?;
    let name = request.headers().get("name").and_then(|v| v.to_str().ok()).unwrap_or("file");
    let name = plain_name(&percent_encoding::percent_decode_str(name).decode_utf8_lossy());
    if !is_made_here(&name) {
        return Err("not a kind of file that is made here".into());
    }
    let all = app.path().app_cache_dir().map_err(|e| e.to_string())?.join("opened");
    tauri::async_runtime::spawn_blocking(move || {
        let day = Duration::from_secs(24 * 3600);
        for old in std::fs::read_dir(&all).into_iter().flatten().flatten() {
            if old.metadata().and_then(|m| m.modified()).is_ok_and(|at| at.elapsed().is_ok_and(|e| e > day)) {
                let _ = std::fs::remove_dir_all(old.path());
            }
        }
        // A folder for each: the last one may still be open, and Windows would not let it be written over.
        let now = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map_or(0, |d| d.as_millis());
        let folder = all.join(now.to_string());
        std::fs::create_dir_all(&folder).map_err(|e| e.to_string())?;
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            std::fs::set_permissions(&all, std::fs::Permissions::from_mode(0o700)).map_err(|e| e.to_string())?;
        }
        let path = folder.join(name);
        std::fs::write(&path, bytes).map_err(|e| e.to_string())?;
        #[cfg(target_os = "windows")]
        mark_as_foreign(&path);
        #[cfg(target_os = "macos")]
        let mut cmd = std::process::Command::new("/usr/bin/open");
        #[cfg(target_os = "windows")]
        let mut cmd = explorer();
        #[cfg(target_os = "linux")]
        let mut cmd = std::process::Command::new("xdg-open");
        // In quotes: Explorer splits what it is given at a comma.
        #[cfg(target_os = "windows")]
        std::os::windows::process::CommandExt::raw_arg(&mut cmd, format!("\"{}\"", crate::packaged::seen_by_others(&path).display()));
        #[cfg(not(target_os = "windows"))]
        cmd.arg(&path);
        let status = cmd.status().map_err(|e| e.to_string())?;
        crate::diag::log("files", "opened in another app");
        // Explorer says 1 also when all went well.
        if status.success() || cfg!(target_os = "windows") { Ok(()) } else { Err("no app for it".into()) }
    })
    .await
    .map_err(|e| e.to_string())?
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
        let mut c = explorer();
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

    #[test]
    fn only_what_is_made_here_is_opened() {
        assert!(is_made_here("Undangan.id.pdf") && is_made_here("a.DOCX") && is_made_here("film.srt"));
        assert!(!is_made_here("a.app") && !is_made_here("a.pdf.exe") && !is_made_here("a.command") && !is_made_here("pdf"));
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
