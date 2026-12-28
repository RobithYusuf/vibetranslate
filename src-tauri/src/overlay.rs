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

/// Counts up at each start and stop: whatever belongs to an older one ends by itself.
static RUN: AtomicU64 = AtomicU64::new(0);
static ON: Mutex<Option<Server>> = Mutex::new(None);

struct Server {
    key: String,
    viewers: Vec<TcpStream>,
    /// How it looks: told again to every page that comes later.
    look: Option<String>,
}

fn on() -> std::sync::MutexGuard<'static, Option<Server>> {
    ON.lock().unwrap_or_else(|e| e.into_inner())
}

#[derive(serde::Serialize)]
pub struct Overlay {
    on: bool,
    /// Pages that show it now.
    viewers: usize,
}

#[tauri::command]
pub fn overlay_state() -> Overlay {
    let s = on();
    Overlay { on: s.is_some(), viewers: s.as_ref().map_or(0, |s| s.viewers.len()) }
}

#[tauri::command]
pub async fn overlay_start(app: AppHandle, key: String, model: String, lang: String, mic: Option<String>) -> Result<(), String> {
    if key.len() < 16 || key.len() > 64 || !key.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-') {
        return Err("key".into());
    }
    let dir = crate::stt::installed_small_live(&app, &model, Some(&lang))?;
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
        *on() = Some(Server { key: key.clone(), viewers: vec![], look: None });
        serve(app.clone(), door)?;
    } else if let Some(s) = on().as_mut() {
        s.key = key;
    }
    engine(&app)?;
    std::thread::Builder::new()
        .name("overlay".into())
        .spawn(move || {
            crate::live_small::first_in_line();
            if let Err(why) = listen(run, &app, (&model, &lang), &dir, mic.as_deref()) {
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
        if let Err(why) = overlay_start(app.clone(), key, "live-id".into(), "id".into(), None).await {
            crate::diag::log("overlay", &format!("not started: {why}"));
        }
        if let Err(why) = overlay_float(app, true).await {
            crate::diag::log("overlay", &format!("not over the screen: {why}"));
        }
    });
}

#[tauri::command]
pub async fn overlay_stop(app: AppHandle) {
    RUN.fetch_add(1, Ordering::SeqCst);
    if let Some(s) = on().take() {
        for v in s.viewers {
            let _ = v.shutdown(Shutdown::Both);
        }
        // It waits for a visitor: this one tells it to look whether it is still wanted.
        let _ = TcpStream::connect((Ipv4Addr::LOCALHOST, PORT));
    }
    land(&app);
    if let Some(w) = app.get_webview_window(LABEL) {
        let _ = w.destroy();
    }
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
    // Always a new one: it may be wanted on another screen now.
    land(&app);
    if shown && on().is_some() {
        crate::commands::build_over_screen(&app, FLOAT, "overlay.html", "settings").map_err(|e| e.to_string())?;
    }
    Ok(true)
}

fn land(app: &AppHandle) {
    if let Some(w) = app.get_webview_window(FLOAT) {
        let _ = w.destroy();
    }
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
    if method != "GET" || !ours {
        return Wanted::Forbidden;
    }
    let (path, query) = target.split_once('?').unwrap_or((target, ""));
    match path {
        "/" => Wanted::Page,
        "/words" => Wanted::Words(query.split('&').find_map(|q| q.strip_prefix("k=")).unwrap_or("").to_string()),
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
    let file = |name: &str| app.asset_resolver().get(name.to_string());
    let send = |to: &mut TcpStream, status: &str, kind: &str, more: &str, body: &[u8]| {
        let head = format!("HTTP/1.1 {status}\r\nContent-Type: {kind}\r\nContent-Length: {}\r\nX-Content-Type-Options: nosniff\r\nCross-Origin-Resource-Policy: same-origin\r\nReferrer-Policy: no-referrer\r\n{more}Connection: close\r\n\r\n", body.len());
        let _ = to.write_all(head.as_bytes()).and_then(|_| to.write_all(body));
    };
    match wanted(&String::from_utf8_lossy(&got)) {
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

// ---- the microphone

fn listen(run: u64, app: &AppHandle, model: (&str, &str), dir: &std::path::Path, mic: Option<&str>) -> Result<(), String> {
    let mine = || RUN.load(Ordering::SeqCst) == run;
    let state = |s: &str| { let _ = app.emit("overlay-state", serde_json::json!({ "state": s })); };
    state("loading");
    let mut ears = crate::subtitles::Ears::start(model, dir, None)?;
    let (mut last, mut changed) = (String::new(), Instant::now());
    let mut failures = 0;
    let began = Instant::now();
    'open: while mine() {
        let (tx, rx) = mpsc::sync_channel(512);
        let mut near = match crate::native_audio::Voice::open(mic, tx) {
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
            // Far behind: what is being said now matters more.
            if ready.len() > 16_000 * 8 {
                ready.drain(..ready.len() - 16_000 * 2);
            }
            let said = |line: crate::subtitles::Line, last: &mut String, changed: &mut Instant| {
                if !line.said.is_empty() || line.open != *last {
                    *changed = Instant::now();
                    *last = line.open.clone();
                    let _ = app.emit_to(LABEL, "overlay-heard", line);
                }
            };
            while ready.len() >= crate::subtitles::CHUNK && mine() {
                let chunk: Vec<f32> = ready.drain(..crate::subtitles::CHUNK).collect();
                match ears.caption(&chunk)? {
                    Some(line) => said(line, &mut last, &mut changed),
                    None => break,
                }
            }
            // Nobody ended the sentence, and nothing more comes.
            if !last.is_empty() && changed.elapsed() > crate::subtitles::LEFT_OPEN {
                ears.renew()?;
                let whole = std::mem::take(&mut last);
                said(crate::subtitles::Line { said: vec![whole], open: String::new() }, &mut last, &mut changed);
            }
        }
    }
    crate::diag::log("overlay", &format!("ended after {}s", began.elapsed().as_secs()));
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
        let mut s = Server { key: "k".into(), viewers, look: None };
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
