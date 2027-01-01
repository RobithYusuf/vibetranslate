//! A program that can be fetched beside the app (companion_file.rs), and brings a page of its own. The app starts it when that page is
//! wanted, shows it in a frame of its window, and passes on what the two say. What the program does is its own affair: the app is
//! whole without it, and nothing here knows more than this.
//!
//! One JSON a line, over its stdin and stdout; no port, nothing that another program could listen to:
//!   to it      {"id":1,"do":"get","path":"/index.html"}              answer: {"type":"text/html","body":"..."} or "base64"
//!              {"id":2,"do":"call","name":"...","args":{...}}        answer: any JSON
//!              {"tell":"...","data":...}                             nothing comes back; "ticket" is the first thing it is told,
//!                                                                   "slip" comes when it has asked for one
//!   from it    {"id":1,"answer":...}  or  {"id":1,"error":"..."}
//!              {"event":"...","data":...}                            goes to the page
//!              {"log":["area","text"]}                               a line for the app's own log
//!              {"ask":1,"name":"...","data":...}                     something of `host`; answer: {"told":1,"answer":...}
//! It is started with --for=<process of the app>, and COMPANION_DATA and COMPANION_OF in its surroundings: the folder and the name of the app.
use crate::companion_file::{place, trusted, trusted_process, young_enough};
use base64::Engine;
use serde_json::{json, Value};
use std::collections::HashMap;
use std::io::{BufRead, BufReader, Write};
use std::process::{Child, ChildStdin, Command, Stdio};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{mpsc, Arc, Mutex, MutexGuard};
use std::time::Duration;

pub const SCHEME: &str = "companion";
/// Some of what it is asked for takes its time.
const WAITS: Duration = Duration::from_secs(300);
type Answer = Result<Value, String>;
type Tells = Arc<dyn Fn(Value) + Send + Sync>;
type Does = Arc<dyn Fn(&str, &Value) -> Value + Send + Sync>;

pub struct Companion {
    /// None: it is being ended.
    into: Mutex<Option<ChildStdin>>,
    waiting: Mutex<HashMap<u64, mpsc::Sender<Answer>>>,
    next: AtomicU64,
    /// It says nothing more. Known a moment before the system calls the process ended.
    silent: AtomicBool,
    child: Mutex<Child>,
}
static ONE: Mutex<Option<Arc<Companion>>> = Mutex::new(None);
fn lock<T>(m: &Mutex<T>) -> MutexGuard<'_, T> {
    m.lock().unwrap_or_else(|e| e.into_inner())
}

impl Companion {
    fn start(mut program: Command, tells: Tells, does: Does) -> std::io::Result<Arc<Self>> {
        let mut child = program.stdin(Stdio::piped()).stdout(Stdio::piped()).stderr(Stdio::null()).spawn()?;
        let gone = || std::io::Error::other("no pipe");
        let (into, from) = (child.stdin.take().ok_or_else(gone)?, child.stdout.take().ok_or_else(gone)?);
        let me = Arc::new(Self { into: Mutex::new(Some(into)), waiting: Mutex::default(), next: AtomicU64::new(1), silent: AtomicBool::new(false), child: Mutex::new(child) });
        // Not a hold on it: with the last one who has it, it ends.
        let it = Arc::downgrade(&me);
        std::thread::spawn(move || {
            for line in BufReader::new(from).lines().map_while(Result::ok) {
                let Ok(v) = serde_json::from_str::<Value>(&line) else { continue };
                let Some(it) = it.upgrade() else { return };
                if v["event"].is_string() {
                    tells(v);
                } else if let (Some(area), Some(text)) = (v["log"][0].as_str(), v["log"][1].as_str()) {
                    crate::diag::log(area, text);
                } else if let Some(id) = v["ask"].as_u64() {
                    let does = does.clone();
                    std::thread::spawn(move || it.write(&json!({ "told": id, "answer": does(v["name"].as_str().unwrap_or_default(), &v["data"]) })));
                } else if let Some(to) = v["id"].as_u64().and_then(|id| lock(&it.waiting).remove(&id)) {
                    let _ = to.send(v["error"].as_str().map_or_else(|| if v["error"].is_null() { Ok(v["answer"].clone()) } else { Err(v["error"].to_string()) }, |e| Err(e.to_string())));
                }
            }
            // It has ended: whoever waits is told, instead of waiting for ever.
            if let Some(it) = it.upgrade() {
                it.silent.store(true, Ordering::SeqCst);
                lock(&it.waiting).clear();
            }
        });
        Ok(me)
    }
    fn write(&self, line: &Value) -> Result<(), String> {
        let mut into = lock(&self.into);
        let ended = || "it has ended".to_string();
        let into = into.as_mut().ok_or_else(ended)?;
        writeln!(into, "{line}").and_then(|_| into.flush()).map_err(|_| ended())
    }
    fn ask(&self, what: Value) -> Answer {
        self.ask_for(what, WAITS)
    }
    fn ask_for(&self, mut what: Value, waits: Duration) -> Answer {
        let (id, (tx, rx)) = (self.next.fetch_add(1, Ordering::Relaxed), mpsc::channel());
        lock(&self.waiting).insert(id, tx);
        what["id"] = json!(id);
        // Looked at after the entry above: one that came too late to be told would wait for nobody.
        let sent = if self.silent.load(Ordering::SeqCst) { Err("it has ended".to_string()) } else { self.write(&what) };
        if let Err(e) = sent {
            lock(&self.waiting).remove(&id);
            return Err(e);
        }
        rx.recv_timeout(waits).unwrap_or_else(|_| {
            lock(&self.waiting).remove(&id);
            Err("no answer".into())
        })
    }
    fn lives(&self) -> bool {
        !self.silent.load(Ordering::SeqCst) && matches!(lock(&self.child).try_wait(), Ok(None))
    }
}
impl Drop for Companion {
    fn drop(&mut self) {
        // Nothing more to read: it puts its things away and ends. Only one that does not is ended.
        lock(&self.into).take();
        let mut child = lock(&self.child);
        for _ in 0..40 {
            if !matches!(child.try_wait(), Ok(None)) {
                return;
            }
            std::thread::sleep(Duration::from_millis(25));
        }
        let _ = child.kill();
        let _ = child.wait();
    }
}

/// The one that runs, or a new one: it may have ended by itself.
fn running(app: &tauri::AppHandle) -> Result<Arc<Companion>, String> {
    use tauri::{Emitter, Manager};
    let mut one = lock(&ONE);
    if let Some(c) = one.as_ref().filter(|c| c.lives()) {
        return Ok(c.clone());
    }
    let file = place(app).ok_or("not there")?;
    trusted(&file).inspect_err(|e| crate::diag::log("app", &format!("the companion was not started: {e}")))?;
    let mut program = Command::new(file);
    // It has the permissions of the app: nothing else is loaded into it.
    std::env::vars_os().map(|(k, _)| k).filter(|k| k.to_string_lossy().starts_with("DYLD_")).for_each(|k| { program.env_remove(k); });
    program.arg(format!("--for={}", std::process::id())).env("COMPANION_OF", &app.config().identifier).env("COMPANION_DATA", app.path().app_data_dir().map_err(|e| e.to_string())?);
    let (to, on) = (app.clone(), app.clone());
    let c = Companion::start(program, Arc::new(move |v| { let _ = to.emit("companion", v); }), Arc::new(move |name, data| host(&on, name, data))).map_err(|e| e.to_string())?;
    // Nothing is told to it before this; when it is dropped, it ends.
    let pid = lock(&c.child).id();
    trusted_process(pid).inspect_err(|e| crate::diag::log("app", &format!("the companion was ended: {e}")))?;
    if let Some(t) = crate::companion_file::ticket(app) {
        c.write(&json!({ "tell": "ticket", "data": t }))?;
    }
    let about = c.ask_for(json!({ "do": "call", "name": "about", "args": {} }), Duration::from_secs(15))?;
    if !young_enough(about["version"].as_str().unwrap_or_default()) {
        crate::diag::log("app", "the companion was ended: too old");
        return Err("too old".into());
    }
    // Which one it is stands only here, for a report: whoever uses it knows the version of the app.
    crate::diag::log("app", &format!("the companion was started: {}", about["version"].as_str().unwrap_or_default()));
    *one = Some(c.clone());
    Ok(c)
}

/// Asks it. When it wants a new ticket, the app's own pages hear of it: they fetch one (src/services/companion.ts).
fn asked(app: &tauri::AppHandle, what: Value) -> Answer {
    use tauri::Emitter;
    static LAST: Mutex<Option<std::time::Instant>> = Mutex::new(None);
    let got = running(app)?.ask(what);
    if got.as_ref().is_err_and(|e| e == "no ticket") {
        let mut last = lock(&LAST);
        if last.is_none_or(|t| t.elapsed() > Duration::from_secs(60)) {
            *last = Some(std::time::Instant::now());
            let _ = app.emit("companion-ticket", ());
        }
    }
    got
}
/// A new one has come: kept for the next start, and told to the one that runs.
#[tauri::command]
pub fn companion_ticket(app: tauri::AppHandle, ticket: String, device: String) -> Result<(), String> {
    let data = json!({ "ticket": ticket, "device": device });
    crate::companion_file::keep_ticket(&app, &data)?;
    companion_tell("ticket".into(), data);
    Ok(())
}

/// What the program may ask of the app: only this.
fn host(app: &tauri::AppHandle, name: &str, data: &Value) -> Value {
    use tauri::Manager;
    let on = data == &json!(true);
    match name {
        "window_open" => json!(data.as_str().is_some_and(|label| app.get_webview_window(label).is_some())),
        "subtitles" if on => { crate::subtitles::subtitles_toggle(app.clone()); json!(true) }
        "subtitles" => { crate::subtitles::subtitles_close(app.clone()); json!(true) }
        "settings" => json!(tauri::async_runtime::block_on(crate::commands::show_settings_window(app.clone())).is_ok()),
        // With a slip it may ask our server something in the name of who is signed in. The app's own pages fetch it (src/services/companion.ts).
        "slip" => {
            use tauri::Emitter;
            json!(app.emit("companion-slip", ()).is_ok())
        }
        // Esc is the app's while the program is at work.
        #[cfg(target_os = "macos")]
        "escape" if on => { crate::popup_keys::keep_escape(app); json!(true) }
        #[cfg(target_os = "macos")]
        "escape" => json!(crate::popup_keys::end(app)),
        _ => Value::Null,
    }
}

/// Whether there is one: then its page is in the menu.
#[tauri::command]
pub fn companion_there(app: tauri::AppHandle) -> bool {
    place(&app).is_some()
}
/// How its page is called, in each language: {"title":{"en":"..."}}.
#[tauri::command]
pub async fn companion_about(app: tauri::AppHandle) -> Result<Value, String> {
    tauri::async_runtime::spawn_blocking(move || running(&app)?.ask(json!({ "do": "call", "name": "about", "args": {} }))).await.map_err(|e| e.to_string())?
}
/// Something it is told without an answer. Not when it does not run: nobody is started for that.
#[tauri::command]
pub fn companion_tell(what: String, data: Value) {
    let one = lock(&ONE).clone();
    if let Some(c) = one.filter(|c| c.lives()) {
        let _ = c.write(&json!({ "tell": what, "data": data }));
    }
}
/// Its page is not wanted any more, or the app ends. `idle`: only when nobody sees it; then the new one comes with the next start.
#[tauri::command]
pub fn companion_ends(app: tauri::AppHandle, idle: Option<bool>) {
    if idle.unwrap_or(false) && crate::companion_file::in_use(&app) {
        return;
    }
    // It gets a second to end by itself: not on the main thread.
    std::thread::spawn(ends);
}
pub fn ends() {
    let one = lock(&ONE).take();
    drop(one);
}

/// What the frame asks for: a file of its page, or something the program does.
pub fn serve(app: tauri::AppHandle, request: tauri::http::Request<Vec<u8>>, done: tauri::UriSchemeResponder) {
    std::thread::spawn(move || {
        let (status, kind, body) = answer(request.uri().path(), request.body(), |q| asked(&app, q));
        let response = tauri::http::Response::builder().status(status).header("content-type", kind).header("cache-control", "no-store").body(body);
        done.respond(response.unwrap_or_default());
    });
}
fn answer(path: &str, body: &[u8], ask: impl Fn(Value) -> Answer) -> (u16, String, Vec<u8>) {
    let json_kind = || "application/json".to_string();
    if let Some(name) = path.strip_prefix("/call/") {
        let args = if body.is_empty() { json!({}) } else { serde_json::from_slice(body).unwrap_or(Value::Null) };
        return match ask(json!({ "do": "call", "name": name, "args": args })) {
            Ok(v) => (200, json_kind(), v.to_string().into_bytes()),
            Err(e) => (500, json_kind(), json!(e).to_string().into_bytes()),
        };
    }
    let path = if path == "/" { "/index.html" } else { path };
    match ask(json!({ "do": "get", "path": path })) {
        Ok(v) if v.is_object() => {
            let bytes = v["base64"].as_str().and_then(|b| base64::engine::general_purpose::STANDARD.decode(b).ok()).unwrap_or_else(|| v["body"].as_str().unwrap_or_default().into());
            (200, v["type"].as_str().unwrap_or("application/octet-stream").to_string(), bytes)
        }
        _ => (404, "text/plain".into(), vec![]),
    }
}

#[cfg(all(test, unix))]
mod tests {
    use super::*;
    use std::os::unix::fs::PermissionsExt;

    /// A program of a few lines that answers as described above.
    fn small(name: &str, does: &str) -> Command {
        let p = std::env::temp_dir().join(format!("vt-companion-{}-{name}.sh", std::process::id()));
        std::fs::write(&p, format!("#!/bin/sh\necho '{{\"event\":\"ready\"}}'\nwhile read -r l; do\n id=$(echo \"$l\" | sed 's/.*\"id\":\\([0-9]*\\).*/\\1/')\n {does}\ndone\n")).unwrap();
        std::fs::set_permissions(&p, std::fs::Permissions::from_mode(0o755)).unwrap();
        Command::new(p)
    }

    #[test]
    fn it_is_asked_and_says_things_by_itself() {
        let (tx, rx) = mpsc::channel();
        let tx = Mutex::new(tx);
        let c = Companion::start(small("a", "echo \"{\\\"id\\\":$id,\\\"answer\\\":{\\\"type\\\":\\\"text/plain\\\",\\\"base64\\\":\\\"aGFsbw==\\\"}}\""), Arc::new(move |v| { let _ = lock(&tx).send(v); }), nothing()).unwrap();
        assert_eq!(rx.recv_timeout(Duration::from_secs(5)).unwrap()["event"], "ready");
        assert_eq!(answer("/a.txt", b"", |q| c.ask(q)), (200, "text/plain".into(), b"halo".to_vec()));
        // Several at once, and each gets its own.
        std::thread::scope(|s| (0..8).for_each(|_| { s.spawn(|| assert!(c.ask(json!({ "do": "get" })).is_ok())); }));
        assert!(c.lives());
    }

    fn nothing() -> Does {
        Arc::new(|_, _| Value::Null)
    }

    #[test]
    fn it_may_ask_the_app_and_ends_with_it() {
        // Asks once, and gives back what it was told as its answer.
        let c = Companion::start(small("c", "case \"$l\" in *told*) echo \"{\\\"id\\\":1,\\\"answer\\\":$l}\";; *) echo '{\"log\":[\"app\",\"x\"]}'; echo '{\"ask\":7,\"name\":\"n\",\"data\":5}';; esac"), Arc::new(|_| {}), Arc::new(|name, data| json!([name, data]))).unwrap();
        let got = c.ask(json!({ "do": "call" })).unwrap();
        assert_eq!((&got["told"], &got["answer"]), (&json!(7), &json!(["n", 5])));
        let pid = lock(&c.child).id();
        let t = std::time::Instant::now();
        drop(c);
        // Whoever reads from it may be the last one to let go, a moment later.
        let there = || Command::new("kill").args(["-0", &pid.to_string()]).stderr(Stdio::null()).status().unwrap().success();
        while there() && t.elapsed() < Duration::from_secs(3) {
            std::thread::sleep(Duration::from_millis(20));
        }
        assert!(t.elapsed() < Duration::from_millis(900), "it ends by itself when nothing can be read any more");
    }

    #[test]
    fn when_it_ends_nobody_waits_for_it() {
        let c = Companion::start(small("b", "exit 0"), Arc::new(|_| {}), nothing()).unwrap();
        let t = std::time::Instant::now();
        assert!(c.ask(json!({ "do": "call" })).is_err());
        assert!(t.elapsed() < Duration::from_secs(5) && !c.lives());
        assert!(c.ask(json!({ "do": "call" })).is_err(), "nor the next one");
    }

    #[test]
    fn what_fails_is_told_as_a_failure() {
        assert_eq!(answer("/call/x", b"{\"a\":1}", |q| { assert_eq!((&q["name"], &q["args"]["a"]), (&json!("x"), &json!(1))); Err("no".into()) }), (500, "application/json".into(), b"\"no\"".to_vec()));
        assert_eq!(answer("/none.js", b"", |_| Ok(Value::Null)).0, 404);
    }
}
