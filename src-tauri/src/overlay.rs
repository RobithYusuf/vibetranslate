//! What the user says, as moving subtitles in a streaming program (OBS and the like). Those show a web
//! page as a picture, and this is where that page comes from: a small server in the app, only while the
//! overlay is on. It answers this computer alone, and what is said goes only to whoever has the key that
//! stands in the address, so that no other page open in a browser can listen in.
//!
//! The words come from the microphone, through the same small model as the live subtitles. A hidden page of
//! ours (services/overlayEngine.ts) makes lines of them, translates them, and gives them to `overlay_show`.
use std::io::{Read, Write};
use std::net::{Ipv4Addr, Shutdown, TcpListener, TcpStream};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{mpsc, Mutex};
use std::time::{Duration, Instant};

use tauri::{AppHandle, Emitter, Manager, WebviewUrl, WebviewWindowBuilder};

/// The address stands in the user's streaming program: it must never change by itself.
const PORT: u16 = 7790;
const LABEL: &str = "overlay-engine";
/// The words over the user's own screen, for whoever shows or records that.
const FLOAT: &str = "overlay-float";
/// Some streaming programs (TikTok LIVE Studio) take only an address with https. This page of ours shows the one from
/// here inside itself (landing/public/live.html): the words still go from the app to the program, on this computer alone.
const SITE: &str = "https://vibetranslate.web.id";
/// More pages than this are open at the same time in no streaming program.
const MOST_VIEWERS: usize = 12;
const LONGEST_REQUEST: usize = 8 * 1024;
/// A page that is gone is noticed by writing to it.
const BEAT: Duration = Duration::from_secs(10);
/// The page that listens in the browser says so every few seconds.
const STILL_THERE: Duration = Duration::from_secs(12);

/// Counts up at each start and stop: whatever belongs to an older one ends by itself.
static RUN: AtomicU64 = AtomicU64::new(0);
/// Switched on, off or over the screen: one after the other. Two choices made quickly built the same window twice.
static TURN: tauri::async_runtime::Mutex<()> = tauri::async_runtime::Mutex::const_new(());
static ON: Mutex<Option<Server>> = Mutex::new(None);

struct Server {
    key: String,
    viewers: Vec<TcpStream>,
    /// How it looks: told again to every page that comes later.
    look: Option<String>,
    /// The language spoken, for the page in the browser.
    lang: String,
    /// The browser listens (src/hear), not we: since when it was last heard from.
    browser: Option<Option<Instant>>,
}

fn on() -> std::sync::MutexGuard<'static, Option<Server>> {
    ON.lock().unwrap_or_else(|e| e.into_inner())
}

#[derive(serde::Serialize)]
pub struct Overlay {
    on: bool,
    /// Pages that show it now.
    viewers: usize,
    /// The browser is meant to listen, and does.
    browser: Option<bool>,
}

#[tauri::command]
pub fn overlay_state() -> Overlay {
    let s = on();
    Overlay { on: s.is_some(), viewers: s.as_ref().map_or(0, |s| s.viewers.len()), browser: s.as_ref().and_then(|s| s.browser).map(|b| b.is_some_and(|at| at.elapsed() < STILL_THERE)) }
}

#[tauri::command]
pub async fn overlay_start(app: AppHandle, key: String, model: String, lang: String, mic: Option<String>, loud: Option<crate::native_audio::Loud>, browser: Option<bool>) -> Result<(), String> {
    let browser = browser == Some(true);
    if key.len() < 16 || key.len() > 64 || !key.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-') {
        return Err("key".into());
    }
    let dir = if browser { None } else { Some(crate::stt::installed_small_live(&app, &model, Some(&lang))?) };
    let _turn = TURN.lock().await;
    let run = RUN.fetch_add(1, Ordering::SeqCst) + 1;
    let listening = on().is_some();
    if !listening {
        // For a moment the port still belongs to the one before.
        let mut door = TcpListener::bind((Ipv4Addr::LOCALHOST, PORT));
        for _ in 0..10 {
            if door.is_ok() {
                break;
            }
            std::thread::sleep(Duration::from_millis(100));
            door = TcpListener::bind((Ipv4Addr::LOCALHOST, PORT));
        }
        let door = door.map_err(|_| "port".to_string())?;
        *on() = Some(Server { key: key.clone(), viewers: vec![], look: None, lang: String::new(), browser: None });
        serve(app.clone(), door)?;
    } else if let Some(s) = on().as_mut() {
        s.key = key;
    }
    if let Some(s) = on().as_mut() {
        s.lang = lang.clone();
        s.browser = browser.then(|| s.browser.flatten());
    }
    engine(&app)?;
    let Some(dir) = dir else { return Ok(()) };
    std::thread::Builder::new()
        .name("overlay".into())
        .spawn(move || {
            crate::live_small::first_in_line();
            if let Err(why) = listen(run, &app, (&model, &lang), &dir, mic.as_deref(), &loud.unwrap_or_else(crate::native_audio::Loud::by_itself)) {
                crate::diag::log("overlay", &format!("stopped: {}", why.chars().take(120).collect::<String>()));
                let _ = app.emit("overlay-state", serde_json::json!({ "state": "failed", "microphone": why.contains("icrophone") }));
            }
        })
        .map(|_| ())
        .map_err(|e| e.to_string())
}

/// Debug builds only, for scripts/smoke/overlay.mjs: on from the start, with the key the test knows.
#[cfg(debug_assertions)]
pub fn for_a_test(app: &AppHandle) {
    let Ok(key) = std::env::var("VT_OVERLAY") else { return };
    let app = app.clone();
    tauri::async_runtime::spawn(async move {
        // Off and on again at once, as somebody does who tries the choices: it has to stand afterwards all the same.
        for last in [false, false, true] {
            if let Err(why) = overlay_start(app.clone(), key.clone(), "live-id".into(), "id".into(), None, None, Some(std::env::var_os("VT_OVERLAY_BROWSER").is_some())).await {
                crate::diag::log("overlay", &format!("not started: {why}"));
            }
            let (one, two) = (tauri::async_runtime::spawn(overlay_float(app.clone(), true)), tauri::async_runtime::spawn(overlay_float(app.clone(), true)));
            for float in [one.await, two.await] {
                if let Ok(Err(why)) = float {
                    crate::diag::log("overlay", &format!("not over the screen: {why}"));
                }
            }
            if !last {
                overlay_stop(app.clone()).await;
            }
        }
        crate::diag::log("overlay", "switched on three times");
    });
}

#[tauri::command]
pub async fn overlay_stop(app: AppHandle) {
    RUN.fetch_add(1, Ordering::SeqCst);
    let _turn = TURN.lock().await;
    if let Some(s) = on().take() {
        for v in s.viewers {
            let _ = v.shutdown(Shutdown::Both);
        }
        // It waits for a visitor: this one tells it to look whether it is still wanted.
        let _ = TcpStream::connect((Ipv4Addr::LOCALHOST, PORT));
    }
    gone(&app, FLOAT);
    gone(&app, LABEL);
}

/// To every page that shows it. `keep`: how it looks, for those that come later.
#[tauri::command]
pub fn overlay_show(app: AppHandle, message: String, keep: bool) {
    // One message is one line of the stream.
    if message.len() > 64 * 1024 || message.contains(['\n', '\r']) {
        return;
    }
    if !keep {
        // For the sample in the settings.
        let _ = app.emit_to("settings", "overlay-told", &message);
    }
    if app.get_webview_window(FLOAT).is_some() {
        let _ = app.emit_to(FLOAT, "overlay-told", &message);
    }
    if let Some(s) = on().as_mut() {
        tell(s, &format!("data: {message}\n\n"));
        if keep {
            s.look = Some(message);
        }
    }
}

/// How it looks, for the window over the screen, which asks when it is ready.
#[tauri::command]
pub fn overlay_look() -> Option<String> {
    on().as_ref()?.look.clone()
}

/// The words over the screen the settings are on. False: there is no such window here.
#[tauri::command]
pub async fn overlay_float(app: AppHandle, shown: bool) -> Result<bool, String> {
    if cfg!(target_os = "linux") {
        return Ok(false);
    }
    let _turn = TURN.lock().await;
    // Always a new one: it may be wanted on another screen now.
    gone(&app, FLOAT);
    if shown && on().is_some() {
        crate::commands::build_over_screen(&app, FLOAT, "overlay.html", "settings").map_err(|e| e.to_string())?;
    }
    Ok(true)
}

/// Closes that window and waits until it is: its name is free only then. Not for the main thread, which closes it.
fn gone(app: &AppHandle, label: &str) {
    let Some(w) = app.get_webview_window(label) else { return };
    let _ = w.destroy();
    for _ in 0..150 {
        if app.get_webview_window(label).is_none() {
            return;
        }
        std::thread::sleep(Duration::from_millis(20));
    }
    crate::diag::log("overlay", &format!("{label} does not close"));
}

fn tell(s: &mut Server, what: &str) {
    s.viewers.retain_mut(|v| v.write_all(what.as_bytes()).is_ok());
}

/// The hidden page that makes lines of the words.
fn engine(app: &AppHandle) -> Result<(), String> {
    if app.get_webview_window(LABEL).is_some() {
        return Ok(());
    }
    let builder = WebviewWindowBuilder::new(app, LABEL, WebviewUrl::App("index.html#/overlay".into()))
        .background_throttling(tauri::utils::config::BackgroundThrottlingPolicy::Disabled)
        .title("")
        .inner_size(1.0, 1.0)
        .decorations(false)
        .resizable(false)
        .focused(false)
        .skip_taskbar(true)
        .visible(false);
    let w = crate::commands::build_behind(|| builder.build()).map_err(|e| e.to_string())?;
    #[cfg(target_os = "macos")]
    crate::commands::keep_page_awake(&w);
    let _ = w;
    Ok(())
}

// ---- the server

fn serve(app: AppHandle, door: TcpListener) -> Result<(), String> {
    std::thread::Builder::new()
        .name("overlay-beat".into())
        .spawn(|| loop {
            std::thread::sleep(BEAT);
            match on().as_mut() {
                Some(s) => tell(s, ": \n\n"),
                None => return,
            }
        })
        .map_err(|e| e.to_string())?;
    std::thread::Builder::new()
        .name("overlay-door".into())
        .spawn(move || {
            for visitor in door.incoming() {
                if on().is_none() {
                    return;
                }
                let Ok(visitor) = visitor else { continue };
                let app = app.clone();
                let _ = std::thread::Builder::new().name("overlay-page".into()).spawn(move || answer(&app, visitor));
            }
        })
        .map(|_| ())
        .map_err(|e| e.to_string())
}

#[derive(Debug, PartialEq)]
enum Wanted {
    Page,
    File(String),
    /// The words, as they come. With the key it was asked with.
    Words(String),
    /// The page that listens in the browser, and what it heard.
    Hear,
    Heard(String),
    /// Our page on the web asks whether the overlay is on, or whether it may ask.
    Alive,
    Nothing,
    Forbidden,
}

/// What a request asks for. Only GET, and only under the name of this computer itself: a page from
/// elsewhere can make its own name point here, and would then count as ours.
fn wanted(request: &str) -> Wanted {
    let mut first = request.split("\r\n").next().unwrap_or("").split(' ');
    let (method, target) = (first.next().unwrap_or(""), first.next().unwrap_or(""));
    let header = |name: &str| request.split("\r\n").skip(1).find_map(|l| l.split_once(':').filter(|(k, _)| k.eq_ignore_ascii_case(name)).map(|(_, v)| v.trim())).unwrap_or("");
    let host = header("host");
    let ours = [format!("127.0.0.1:{PORT}"), format!("localhost:{PORT}")].iter().any(|h| h == host);
    if ours && target == "/alive" && (method == "GET" || method == "OPTIONS") && header("origin") == SITE {
        return Wanted::Alive;
    }
    let (path, query) = target.split_once('?').unwrap_or((target, ""));
    let key = || query.split('&').find_map(|q| q.strip_prefix("k=")).unwrap_or("").to_string();
    // Only from our own page: another one may send, but not under this name.
    if ours && method == "POST" && path == "/heard" && header("origin") == format!("http://{host}") {
        return Wanted::Heard(key());
    }
    if method != "GET" || !ours {
        return Wanted::Forbidden;
    }
    match path {
        "/hear" => Wanted::Hear,
        "/" => Wanted::Page,
        "/words" => Wanted::Words(key()),
        p if p.starts_with("/assets/") && !p.contains("..") && p.bytes().all(|b| b.is_ascii_alphanumeric() || b"/._-".contains(&b)) => Wanted::File(p[1..].to_string()),
        _ => Wanted::Nothing,
    }
}

fn answer(app: &AppHandle, mut to: TcpStream) {
    let _ = to.set_read_timeout(Some(Duration::from_secs(5)));
    let _ = to.set_write_timeout(Some(Duration::from_secs(5)));
    let mut got: Vec<u8> = vec![];
    let mut part = [0u8; 2048];
    while !got.windows(4).any(|w| w == b"\r\n\r\n") {
        match to.read(&mut part) {
            Ok(n) if n > 0 && got.len() < LONGEST_REQUEST => got.extend_from_slice(&part[..n]),
            _ => return,
        }
    }
    let ends = got.windows(4).position(|w| w == b"\r\n\r\n").map_or(got.len(), |i| i + 4);
    let file = |name: &str| app.asset_resolver().get(name.to_string());
    let send = |to: &mut TcpStream, status: &str, kind: &str, more: &str, body: &[u8]| {
        let head = format!("HTTP/1.1 {status}\r\nContent-Type: {kind}\r\nContent-Length: {}\r\nX-Content-Type-Options: nosniff\r\nCross-Origin-Resource-Policy: same-origin\r\nReferrer-Policy: no-referrer\r\n{more}Connection: close\r\n\r\n", body.len());
        let _ = to.write_all(head.as_bytes()).and_then(|_| to.write_all(body));
    };
    match wanted(&String::from_utf8_lossy(&got[..ends])) {
        Wanted::Hear => match file("hear.html") {
            Some(f) => send(&mut to, "200 OK", "text/html; charset=utf-8", "Cache-Control: no-store\r\nContent-Security-Policy: default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; connect-src 'self'; frame-ancestors 'none'\r\n", &f.bytes),
            None => send(&mut to, "404 Not Found", "text/plain", "", b""),
        },
        Wanted::Heard(key) => {
            let mut body = got[ends..].to_vec();
            let long = length_of(&String::from_utf8_lossy(&got[..ends])).unwrap_or(0);
            while body.len() < long.min(4 * LONGEST_REQUEST) {
                match to.read(&mut part) {
                    Ok(n) if n > 0 => body.extend_from_slice(&part[..n]),
                    _ => return,
                }
            }
            match heard(app, &key, &body) {
                Some(lang) => send(&mut to, "200 OK", "application/json", "Cache-Control: no-store\r\n", serde_json::json!({ "lang": lang }).to_string().as_bytes()),
                None => send(&mut to, "403 Forbidden", "text/plain", "", b""),
            }
        }
        Wanted::Page => match file("overlay.html") {
            Some(f) => send(&mut to, "200 OK", "text/html; charset=utf-8", "Cache-Control: no-store\r\nContent-Security-Policy: default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; font-src 'self'; connect-src 'self'; frame-ancestors https://vibetranslate.web.id\r\n", &f.bytes),
            None => send(&mut to, "404 Not Found", "text/plain", "", b""),
        },
        Wanted::File(name) => match file(&name).filter(|f| !f.mime_type.starts_with("text/html")) {
            // An unknown name gives the app's own page.
            Some(f) => send(&mut to, "200 OK", &f.mime_type, "Cache-Control: max-age=3600\r\n", &f.bytes),
            None => send(&mut to, "404 Not Found", "text/plain", "", b""),
        },
        Wanted::Words(key) => {
            let mut s = on();
            let Some(s) = s.as_mut().filter(|s| s.key == key && s.viewers.len() < MOST_VIEWERS) else {
                return send(&mut to, "403 Forbidden", "text/plain", "", b"");
            };
            let _ = to.set_write_timeout(Some(Duration::from_millis(500)));
            let look = s.look.as_ref().map(|l| format!("data: {l}\n\n")).unwrap_or_default();
            let head = format!("HTTP/1.1 200 OK\r\nContent-Type: text/event-stream\r\nCache-Control: no-store\r\nX-Content-Type-Options: nosniff\r\nCross-Origin-Resource-Policy: same-origin\r\n\r\nretry: 1000\n\n{look}");
            if to.write_all(head.as_bytes()).is_ok() {
                s.viewers.push(to);
            }
        }
        Wanted::Alive => {
            // The second line is what a browser asks for before a page from the web may talk to this computer.
            let head = format!("HTTP/1.1 204 No Content\r\nAccess-Control-Allow-Origin: {SITE}\r\nAccess-Control-Allow-Private-Network: true\r\nVary: Origin\r\nCache-Control: no-store\r\nConnection: close\r\n\r\n");
            let _ = to.write_all(head.as_bytes());
        }
        Wanted::Nothing => send(&mut to, "404 Not Found", "text/plain", "", b""),
        Wanted::Forbidden => send(&mut to, "403 Forbidden", "text/plain", "", b""),
    }
}

// ---- the browser listens

fn length_of(head: &str) -> Option<usize> {
    head.split("\r\n").find_map(|l| l.split_once(':').filter(|(k, _)| k.eq_ignore_ascii_case("content-length")).and_then(|(_, v)| v.trim().parse().ok()))
}

#[derive(serde::Deserialize)]
struct FromBrowser {
    #[serde(default)]
    said: Vec<String>,
    #[serde(default)]
    open: String,
    /// It has the microphone.
    #[serde(default)]
    works: bool,
}

/// Words from the page in the browser. The language it shall listen to, or None: it is not wanted (any more).
fn heard(app: &AppHandle, key: &str, body: &[u8]) -> Option<String> {
    let new: FromBrowser = serde_json::from_slice(body).ok()?;
    let (lang, first) = {
        let mut s = on();
        let s = s.as_mut().filter(|s| s.key == key)?;
        let was = s.browser?;
        s.browser = Some(if new.works { Some(Instant::now()) } else { None });
        (s.lang.clone(), new.works && was.is_none())
    };
    if first {
        crate::diag::log("overlay", "the browser listens");
        let _ = app.emit("overlay-state", serde_json::json!({ "state": "listening" }));
    }
    // What is dictated into another app is not for those who watch.
    if new.works && !crate::native_audio::dictating() {
        let _ = app.emit_to(LABEL, "overlay-heard", crate::subtitles::Line { said: new.said, open: new.open });
    }
    Some(lang)
}

/// Opens that page in Chrome. False: there is none, the browser of the user has to do.
#[tauri::command]
pub async fn overlay_browser(indonesian: bool) -> bool {
    let Some(key) = on().as_ref().map(|s| s.key.clone()) else { return true };
    let url = format!("http://127.0.0.1:{PORT}/hear?k={key}&u={}", if indonesian { "id" } else { "en" });
    let mut run = if cfg!(target_os = "macos") {
        let mut c = std::process::Command::new("/usr/bin/open");
        c.args(["-b", "com.google.Chrome", &url]);
        c
    } else if cfg!(target_os = "windows") {
        let Some(chrome) = ["ProgramFiles", "ProgramFiles(x86)", "LocalAppData"].iter().filter_map(std::env::var_os).map(|d| std::path::Path::new(&d).join("Google/Chrome/Application/chrome.exe")).find(|p| p.exists()) else { return false };
        let mut c = std::process::Command::new(chrome);
        c.arg(&url);
        // It goes on by itself; waiting for it would be waiting for the whole browser.
        return c.spawn().is_ok();
    } else {
        let mut c = std::process::Command::new("google-chrome");
        c.arg(&url);
        return c.spawn().is_ok();
    };
    run.status().is_ok_and(|s| s.success())
}

// ---- the microphone

fn listen(run: u64, app: &AppHandle, model: (&str, &str), dir: &std::path::Path, mic: Option<&str>, loud: &crate::native_audio::Loud) -> Result<(), String> {
    let mine = || RUN.load(Ordering::SeqCst) == run;
    let state = |s: &str| { let _ = app.emit("overlay-state", serde_json::json!({ "state": s })); };
    state("loading");
    let mut ears = crate::subtitles::Ears::start(model, dir, None, !(cfg!(debug_assertions) && std::env::var_os("VT_PATIENT").is_some()))?;
    // `changed`: when a word was last heard, in samples listened to. Not by the clock: on a slow computer four seconds
    // of that are only one or two of sound, and sentences were cut in the middle.
    let (mut last, mut heard, mut changed) = (String::new(), 0u64, 0u64);
    let mut failures = 0;
    let began = Instant::now();
    // How far it was behind at most, in samples, and how much was left out for that.
    let (mut behind, mut lost) = (0usize, 0usize);
    'open: while mine() {
        let (tx, rx) = mpsc::sync_channel(512);
        let mut near = match crate::native_audio::Voice::open(mic, loud, tx) {
            Ok(v) => v,
            Err(e) => {
                // Between two devices there may be none for a moment.
                failures += 1;
                if failures > 8 {
                    return Err(e);
                }
                std::thread::sleep(Duration::from_millis(400));
                continue;
            }
        };
        state("listening");
        let mut ready: Vec<f32> = vec![];
        let mut alive = Instant::now();
        while mine() {
            match rx.recv_timeout(Duration::from_millis(250)) {
                Ok(first) => {
                    for piece in std::iter::once(first).chain(rx.try_iter()) {
                        match near.hear(piece) {
                            Some(x) => ready.extend(x),
                            None => continue 'open,
                        }
                    }
                    (alive, failures) = (Instant::now(), 0);
                }
                // The computer slept, or the microphone was pulled out without a word.
                Err(_) if alive.elapsed() > Duration::from_secs(4) => {
                    std::thread::sleep(Duration::from_millis(500));
                    continue 'open;
                }
                Err(_) => {}
            }
            // Dictated into another app: that is not for those who watch, and two that listen are twice the work.
            if crate::native_audio::dictating() {
                ready.clear();
                if !last.is_empty() {
                    ears.renew()?;
                    last.clear();
                    let _ = app.emit_to(LABEL, "overlay-heard", crate::subtitles::Line { said: vec![], open: String::new() });
                }
                continue;
            }
            // Far behind: what is being said now matters more.
            behind = behind.max(ready.len());
            if ready.len() > 16_000 * 8 {
                let out = ready.len() - 16_000 * 2;
                ready.drain(..out);
                lost += out;
                crate::counts::one("slow");
                crate::diag::log("overlay", &format!("too slow here: {:.1}s left out", out as f32 / 16_000.0));
            }
            let said = |line: crate::subtitles::Line, last: &mut String, changed: &mut u64, heard: u64| {
                if !line.said.is_empty() || line.open != *last {
                    #[cfg(debug_assertions)]
                    crate::diag::log("overlay", &format!("heard {} over, {} open", line.said.iter().map(|s| s.split(' ').count()).sum::<usize>(), line.open.split_whitespace().count()));
                    *changed = heard;
                    *last = line.open.clone();
                    let _ = app.emit_to(LABEL, "overlay-heard", line);
                }
            };
            while ready.len() >= crate::subtitles::CHUNK && mine() {
                let chunk: Vec<f32> = ready.drain(..crate::subtitles::CHUNK).collect();
                heard += chunk.len() as u64;
                match ears.caption(&chunk)? {
                    Some(line) => said(line, &mut last, &mut changed, heard),
                    None => break,
                }
            }
            // Nobody ended the sentence, and nothing more comes.
            if !last.is_empty() && heard - changed > crate::subtitles::LEFT_OPEN.as_secs() * 16_000 {
                ears.renew()?;
                let whole = std::mem::take(&mut last);
                said(crate::subtitles::Line { said: vec![whole], open: String::new() }, &mut last, &mut changed, heard);
            }
        }
    }
    crate::diag::log("overlay", &format!("ended after {}s, at most {:.1}s behind, {:.1}s left out", began.elapsed().as_secs(), behind as f32 / 16_000.0, lost as f32 / 16_000.0));
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn ask(target: &str, host: &str) -> Wanted {
        wanted(&format!("GET {target} HTTP/1.1\r\nUser-Agent: x\r\nHost: {host}\r\n\r\n"))
    }

    #[test]
    fn only_this_computer_is_answered() {
        let here = "127.0.0.1:7790";
        assert_eq!(ask("/?k=abc", here), Wanted::Page);
        assert_eq!(ask("/", "localhost:7790"), Wanted::Page);
        assert_eq!(ask("/words?x=1&k=abc", here), Wanted::Words("abc".into()));
        assert_eq!(ask("/words", here), Wanted::Words(String::new()));
        assert_eq!(ask("/assets/overlay-1a.js", here), Wanted::File("assets/overlay-1a.js".into()));
        for other in ["evil.example:7790", "127.0.0.1", "127.0.0.1:80", "", "evil.example#127.0.0.1:7790"] {
            assert_eq!(ask("/words?k=abc", other), Wanted::Forbidden, "{other}");
        }
        for no in ["/index.html", "/assets/../index.html", "/assets/%2e%2e/x", "/bergamot/x.js", "http://127.0.0.1:7790/", ""] {
            assert_eq!(ask(no, here), Wanted::Nothing, "{no}");
        }
        assert_eq!(wanted("POST / HTTP/1.1\r\nHost: 127.0.0.1:7790\r\n\r\n"), Wanted::Forbidden);
        assert_eq!(wanted("GET / HTTP/1.1\r\n\r\n"), Wanted::Forbidden);
        assert_eq!(wanted("\r\n\r\n"), Wanted::Forbidden);
    }

    #[test]
    fn only_our_own_page_says_what_was_heard() {
        let ask = |method: &str, origin: &str, host: &str| wanted(&format!("{method} /heard?k=abc HTTP/1.1\r\nHost: {host}\r\nOrigin: {origin}\r\nContent-Length: 2\r\n\r\n"));
        assert_eq!(ask("POST", "http://127.0.0.1:7790", "127.0.0.1:7790"), Wanted::Heard("abc".into()));
        for (method, origin, host) in [("POST", "https://evil.example", "127.0.0.1:7790"), ("POST", "", "127.0.0.1:7790"), ("POST", "http://evil.example:7790", "evil.example:7790"), ("OPTIONS", "http://127.0.0.1:7790", "127.0.0.1:7790")] {
            assert_eq!(ask(method, origin, host), Wanted::Forbidden, "{method} {origin} {host}");
        }
        assert_eq!(super::length_of("POST / HTTP/1.1\r\ncontent-length: 17\r\n\r\n"), Some(17));
    }

    #[test]
    fn only_our_own_page_learns_that_it_is_on() {
        let ask = |method: &str, origin: &str, host: &str| wanted(&format!("{method} /alive HTTP/1.1\r\nHost: {host}\r\nOrigin: {origin}\r\n\r\n"));
        for method in ["GET", "OPTIONS"] {
            assert_eq!(ask(method, SITE, "127.0.0.1:7790"), Wanted::Alive);
            for other in ["https://evil.example", "http://vibetranslate.web.id", "https://vibetranslate.web.id.evil.example", "null", ""] {
                assert_ne!(ask(method, other, "127.0.0.1:7790"), Wanted::Alive, "{other}");
            }
            assert_eq!(ask(method, SITE, "evil.example:7790"), Wanted::Forbidden);
        }
        assert_eq!(wanted("OPTIONS /words?k=abc HTTP/1.1\r\nHost: 127.0.0.1:7790\r\nOrigin: https://vibetranslate.web.id\r\n\r\n"), Wanted::Forbidden);
    }

    #[test]
    fn a_page_that_is_gone_is_let_go_of() {
        let door = TcpListener::bind((Ipv4Addr::LOCALHOST, 0)).unwrap();
        let mut page = TcpStream::connect(door.local_addr().unwrap()).unwrap();
        let gone = TcpStream::connect(door.local_addr().unwrap()).unwrap();
        let viewers: Vec<_> = (0..2).map(|_| door.accept().unwrap().0).collect();
        let mut s = Server { key: "k".into(), viewers, look: None, lang: String::new(), browser: None };
        drop(gone);
        for _ in 0..5 {
            tell(&mut s, "data: {}\n\n");
            std::thread::sleep(Duration::from_millis(20));
        }
        assert_eq!(s.viewers.len(), 1);
        let mut got = [0u8; 10];
        page.read_exact(&mut got).unwrap();
        assert_eq!(&got, b"data: {}\n\n");
    }
}
