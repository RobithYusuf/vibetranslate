//! Where a dictation was started (macOS): the field, not only the window.
//!
//! The window was enough while the user waited in it. But a dictation is long enough to look
//! something up in the same window meanwhile, another tab or a settings page, and then the
//! window in front is still "the right one" while its keyboard focus is somewhere else: ⌘V
//! went to that place, or nowhere.
//!
//! The page also changes without the user: a bot in Orca opens a new session, and the text of
//! somebody who never touched anything went there. So the place is compared before every paste.
//!
//! Three ways back, all noted when the dictation starts:
//! - the field itself, for apps that tell the system which one has the keyboard;
//! - the tab of a browser, whose pages do not say so;
//! - for Orca, which says neither, the workspace, the tab and the terminal in use. Its command
//!   line tool writes in a terminal and shows it, so that the user sees where the text went. A
//!   chat has no such command: Orca's own "back" brings it to the screen, and ⌘V does the rest.
//!
//! When the place cannot be brought back nothing is pasted: the words stay on the clipboard and
//! the popup says so. Another session must never get them.

use crate::keyboard::pid_focus::{self, Field, Tab};
use serde_json::Value;
use std::io::Read;
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::sync::{Arc, Mutex};
use std::time::Duration;

/// What Orca has on the screen.
#[derive(Clone, Debug, Default)]
struct Spot {
    /// The workspace in use: a project, or a bot.
    space: String,
    /// "terminal" for a workspace, whatever its tab shows; else "settings", "tasks", …
    page: String,
    /// The terminal tab in use and its pane. None for a chat or a file, and when tabs stand side
    /// by side and nothing says which of them has the keyboard.
    tab: Option<(String, String)>,
    /// To write in that terminal. None while it is not connected.
    handle: Option<String>,
}

impl Spot {
    fn same_page(&self, other: &Spot) -> bool {
        (&self.space, &self.page) == (&other.space, &other.page)
    }
    fn same(&self, other: &Spot) -> bool {
        self.same_page(other) && self.tab == other.tab
    }
}

struct Orca {
    cli: PathBuf,
    spot: Spot,
}

struct Origin {
    pid: i32,
    field: Mutex<Option<Field>>,
    tab: Mutex<Option<Tab>>,
    orca: Mutex<Option<Orca>>,
}

fn held<T>(slot: &Mutex<T>) -> std::sync::MutexGuard<'_, T> {
    slot.lock().unwrap_or_else(|e| e.into_inner())
}

static ORIGIN: Mutex<Option<Arc<Origin>>> = Mutex::new(None);

/// What became of the text.
pub enum Outcome {
    /// It is in the terminal already, and the terminal is on the screen.
    Shown,
    /// It is in the terminal already, but the user may be looking at something else.
    Sent,
    /// Press ⌘V: the keyboard is in the right field, or nothing better is known.
    Paste,
    /// The field is no longer there and nothing else in front takes text.
    Gone,
}

/// Note where the user is now. Returns at once: the overlay they wait for comes next.
pub fn remember(pid: i32) {
    let origin = Arc::new(Origin { pid, field: Mutex::new(None), tab: Mutex::new(None), orca: Mutex::new(None) });
    *held(&ORIGIN) = Some(origin.clone());
    let slot = origin.clone();
    std::thread::spawn(move || {
        let field = pid_focus::text_field(pid);
        *held(&slot.field) = field;
        if pid_focus::bundle(pid).is_some_and(|app| crate::handover::is_browser(&app)) {
            let tab = pid_focus::selected_tab(pid);
            if tab.is_none() {
                crate::diag::log("voice", "started in a browser that does not name its tab");
            }
            *held(&slot.tab) = tab;
        }
    });
    if let Some(cli) = orca_cli(pid) {
        std::thread::spawn(move || {
            let spot = orca_spot(&cli);
            crate::diag::log("voice", match &spot {
                Some(s) if s.handle.is_some() => "started in an Orca terminal",
                Some(s) if s.page == "terminal" => "started in Orca, not in a terminal",
                Some(_) => "started in Orca, outside the workspaces",
                None => "started in Orca, it does not say where",
            });
            *held(&origin.orca) = spot.map(|spot| Orca { cli, spot });
        });
    }
}

/// Bring `text` back to where the dictation in `pid` started. `left`: the user has been elsewhere
/// since. `show` brings the window to the front and says whether it is there.
/// `stay`: the user wants to go on where they are now, so a terminal gets its text without being shown.
pub fn go_back(pid: i32, text: &str, left: bool, stay: bool, show: impl Fn() -> bool) -> Outcome {
    let Some(origin) = held(&ORIGIN).take().filter(|o| o.pid == pid) else {
        return Outcome::Paste;
    };
    if let Some(orca) = held(&origin.orca).take() {
        if let (true, true, Some(handle)) = (stay, left, &orca.spot.handle) {
            return match orca_takes(&orca.cli, handle, text) { Some(true) => Outcome::Sent, _ => Outcome::Gone };
        }
        let outcome = back_in_orca(&orca, text, left, &show, &|back| {
            pid_focus::frontmost_pid() == Some(pid) && crate::mac_keys::history_outside(back)
        });
        if let (Outcome::Shown, Some(handle)) = (&outcome, orca.spot.handle.clone()) {
            // The terminal was chosen while its window was still behind, and then the keyboard is not
            // always in it: Enter did nothing before a click. Once more, now that it is in front.
            std::thread::spawn(move || {
                std::thread::sleep(Duration::from_millis(200));
                if pid_focus::frontmost_pid() == Some(pid) {
                    orca_shows(&orca.cli, &handle);
                }
            });
        }
        return outcome;
    }
    let tab = held(&origin.tab).take();
    if let Some(tab) = tab {
        match tab.selected() {
            Some(true) => {}
            // Closed, or drawn anew: only somebody who went away can have closed it.
            None if !left => {}
            Some(false) if { show(); tab.select() } => crate::diag::log("voice", "back to the tab it started in"),
            _ => return Outcome::Gone,
        }
    }
    let field = held(&origin.field).take();
    let Some(field) = field else { return Outcome::Paste };
    if !left && field.has_keyboard() {
        return Outcome::Paste;
    }
    show();
    if field.focus() || !left {
        return Outcome::Paste;
    }
    // The field is gone, or the app made a new one in its place. Another text field in front is
    // where the text went before there was a way back; anything else would swallow it.
    if pid_focus::text_field(pid).is_some() { Outcome::Paste } else { Outcome::Gone }
}

/// Whether the terminal took the text. None: Orca gave no answer.
fn orca_takes(cli: &Path, handle: &str, text: &str) -> Option<bool> {
    match orca(cli, &["terminal", "send", "--terminal", handle, "--text", &for_terminal(text), "--json"]) {
        Reply::Json(v) if v["ok"] == true && v["result"]["send"]["accepted"] != false => Some(true),
        Reply::Json(v) => {
            crate::diag::log("voice", &format!("the Orca terminal did not take it: {}", v["error"]["code"].as_str().unwrap_or("?")));
            Some(false)
        }
        Reply::None => None,
    }
}

fn orca_shows(cli: &Path, handle: &str) -> bool {
    matches!(orca(cli, &["terminal", "switch", "--terminal", handle, "--json"]), Reply::Json(v) if v["result"]["focus"]["navigated"] == true)
}

fn back_in_orca(orca_app: &Orca, text: &str, left: bool, show: &dyn Fn() -> bool, press: &dyn Fn(bool) -> bool) -> Outcome {
    let (cli, start) = (&orca_app.cli, &orca_app.spot);
    // Somebody who stayed has the right page in front, unless Orca changed it by itself. Looked at
    // while the window comes to the front, which takes longer.
    if !left || start.handle.is_none() {
        let looking = {
            let cli = cli.clone();
            std::thread::spawn(move || orca_spot(&cli))
        };
        show();
        match looking.join().ok().flatten() {
            Some(now) if !now.same(start) => crate::diag::log("voice", "Orca shows another page than at the start"),
            _ => return Outcome::Paste,
        }
    }
    if let Some(handle) = &start.handle {
        return match orca_takes(cli, handle, text) {
            Some(true) => {
                // The text first: it must not depend on the page. The page before the window, so
                // that Orca does not come up with another page and then change it.
                let mut page = orca_shows(cli, handle);
                let front = show();
                if front && !page {
                    // No window of Orca said yes. It is in front by now: once more.
                    std::thread::sleep(Duration::from_millis(250));
                    page = orca_shows(cli, handle);
                    crate::diag::log("voice", if page { "Orca showed the page when asked again" } else { "Orca does not show the page it started in" });
                }
                if front && page { Outcome::Shown } else { Outcome::Sent }
            }
            // No answer: it may have arrived, and pasting as well could type it twice. Not taken:
            // the terminal was closed, and the one in front is another.
            _ => Outcome::Gone,
        };
    }
    if show() && step_back(start, &|| orca_spot(cli), press) {
        // A chat takes the keyboard by itself as soon as it is drawn.
        std::thread::sleep(Duration::from_millis(200));
        crate::diag::log("voice", "back to the Orca page it started in");
        return Outcome::Paste;
    }
    Outcome::Gone
}

/// Press Orca's "back" until `start` is on the screen again, with the tab it had. False when that
/// does not lead there; then the page the user had is brought back. `press(true)` goes back,
/// `press(false)` forward.
fn step_back(start: &Spot, look: &dyn Fn() -> Option<Spot>, press: &dyn Fn(bool) -> bool) -> bool {
    const MOST: usize = 5;
    let Some(mut now) = look() else { return false };
    let mut steps = 0;
    while steps < MOST && !now.same_page(start) {
        // Nothing before this page, or the user gave "back" other keys: it does not change.
        let next = press(true).then(|| {
            (0..8).find_map(|_| {
                std::thread::sleep(Duration::from_millis(50));
                look().filter(|n| !n.same(&now))
            })
        });
        let Some(Some(next)) = next else { break };
        now = next;
        steps += 1;
    }
    if now.same(start) {
        return true;
    }
    for _ in 0..steps {
        press(false);
        std::thread::sleep(Duration::from_millis(80));
    }
    false
}

/// Orca's command line tool, when `pid` is Orca. It lives inside the app that is running.
fn orca_cli(pid: i32) -> Option<PathBuf> {
    let exe = pid_focus::executable(pid)?;
    if exe.file_name()? != "Orca" {
        return None;
    }
    let cli = exe.parent()?.parent()?.join("Resources/bin/orca");
    (cli.is_file() && is_really_orca(pid)).then_some(cli)
}

/// Signed by Orca's makers. Any app can call itself Orca, and what we start from inside it would
/// have our permissions: the microphone, the screen, the keyboard. Asked once for each process (~20 ms).
fn is_really_orca(pid: i32) -> bool {
    // The smoke test brings an Orca of its own, which nobody signed. Not in the app that people get.
    if cfg!(debug_assertions) && std::env::var_os("VT_FAKE_ORCA").is_some() {
        return true;
    }
    static KNOWN: Mutex<Option<(i32, bool)>> = Mutex::new(None);
    const MAKERS: &str = "-R=identifier \"com.stablyai.orca\" and anchor apple generic and certificate leaf[subject.OU] = \"6CX3WHS9HZ\"";
    if let Some((_, answer)) = held(&KNOWN).filter(|(p, _)| *p == pid) {
        return answer;
    }
    let ok = Command::new("/usr/bin/codesign").args(["--verify", MAKERS, &pid.to_string()]).stdin(Stdio::null()).stdout(Stdio::null()).stderr(Stdio::null()).status().is_ok_and(|s| s.success());
    if !ok {
        crate::diag::log("voice", "calls itself Orca, but is not signed by its makers");
    }
    *held(&KNOWN) = Some((pid, ok));
    ok
}

pub fn is_orca(pid: i32) -> bool {
    orca_cli(pid).is_some()
}

/// What the Orca terminal in use shows. None when it is not a terminal that is in use.
pub fn screen(pid: i32) -> Option<String> {
    let cli = orca_cli(pid)?;
    let handle = orca_spot(&cli)?.handle?;
    let Reply::Json(v) = orca(&cli, &["terminal", "read", "--terminal", &handle, "--screen", "--json"]) else { return None };
    rendered(&v)
}

/// Only the screen as it is drawn: what a program wrote over time has every redrawn row in it.
fn rendered(reply: &Value) -> Option<String> {
    let terminal = &reply["result"]["terminal"];
    if terminal["source"] != "screen" {
        return None;
    }
    let rows: Vec<&str> = terminal["tail"].as_array()?.iter().filter_map(Value::as_str).collect();
    Some(rows.join("\n"))
}

enum Reply {
    Json(Value),
    /// No answer in time, or none that can be read.
    None,
}

fn orca(cli: &Path, args: &[&str]) -> Reply {
    let mut cmd = Command::new(cli);
    cmd.args(args).stdin(Stdio::null()).stdout(Stdio::piped()).stderr(Stdio::null());
    // Started from one of Orca's terminals, the app would carry that session's own settings.
    for (key, _) in std::env::vars_os() {
        if key.to_string_lossy().starts_with("ORCA_") {
            cmd.env_remove(&key);
        }
    }
    let Ok(mut child) = cmd.spawn() else { return Reply::None };
    let Some(mut out) = child.stdout.take() else { return Reply::None };
    let (tx, rx) = std::sync::mpsc::channel();
    std::thread::spawn(move || {
        let mut text = String::new();
        let _ = out.read_to_string(&mut text);
        let _ = tx.send(text);
    });
    // Usually 0.25 s; this is a Mac with every core busy.
    let text = rx.recv_timeout(Duration::from_secs(5));
    if text.is_err() {
        let _ = child.kill();
    }
    let _ = child.wait();
    text.ok().and_then(|t| serde_json::from_str(&t).ok()).map_or(Reply::None, Reply::Json)
}

fn orca_spot(cli: &Path) -> Option<Spot> {
    let (tx, rx) = std::sync::mpsc::channel();
    let other = cli.to_path_buf();
    std::thread::spawn(move || {
        let _ = tx.send(orca(&other, &["terminal", "list", "--include-visual-layouts", "--json"]));
    });
    let spaces = orca(cli, &["worktree", "ps", "--json"]);
    match (spaces, rx.recv().ok()?) {
        (Reply::Json(spaces), Reply::Json(terminals)) => spot(&spaces, &terminals, page_on_screen()),
        _ => None,
    }
}

/// Which page fills Orca's window. Its tool goes on naming the last workspace while the settings
/// or the tasks are on the screen; this small file of its says which it is. "terminal" when there
/// is no such file.
fn page_on_screen() -> String {
    if cfg!(test) {
        return "terminal".into(); // not what the Orca on this computer happens to show
    }
    let newest = std::env::var_os("HOME")
        .and_then(|home| std::fs::read_dir(Path::new(&home).join("Library/Application Support/orca/profiles")).ok())
        .into_iter()
        .flatten()
        .flatten()
        .map(|profile| profile.path().join("active-view.json"))
        .filter_map(|file| Some((file.metadata().ok()?.modified().ok()?, file)))
        .max();
    newest
        .and_then(|(_, file)| std::fs::read(file).ok())
        .and_then(|bytes| serde_json::from_slice::<Value>(&bytes).ok())
        .and_then(|v| v["activeView"].as_str().map(String::from))
        .unwrap_or_else(|| "terminal".into())
}

/// What the user looks at: the workspace in use, and the pane in use of its tab in use. None when
/// Orca names no workspace, or several (each window has its own).
fn spot(spaces: &Value, terminals: &Value, page: String) -> Option<Spot> {
    let mut active = spaces["result"]["worktrees"].as_array()?.iter().filter(|w| w["isActive"] == true);
    let space = active.next()?["worktreeId"].as_str()?.to_string();
    if active.next().is_some() {
        return None;
    }
    let (tab, handle) = match terminal_in_use(&space, terminals).filter(|_| page == "terminal") {
        Some((tab, handle)) => (Some(tab), handle),
        None => (None, None),
    };
    Some(Spot { space, page, tab, handle })
}

type InUse = ((String, String), Option<String>);

/// The tab and pane in use of a workspace, and the handle of its terminal.
fn terminal_in_use(space: &str, terminals: &Value) -> Option<InUse> {
    let layout = terminals["result"]["visualLayouts"].as_array()?.iter().find(|l| l["worktreeId"] == space)?;
    let mut groups = Vec::new();
    find(&layout["root"], &mut groups, &|v| v["type"] == "group");
    let [group] = groups[..] else { return None };
    let tab = group["tabs"].as_array()?.iter().find(|t| t["tabId"] == group["activeTabId"])?;
    let mut panes = Vec::new();
    find(&tab["panes"], &mut panes, &|v| v["type"] == "terminal" && v["leafId"] == tab["activeLeafId"]);
    let pane = panes.first()?;
    let handle = pane["handle"].as_str().filter(|_| pane["connected"] != false).map(String::from);
    Some(((tab["tabId"].as_str()?.into(), pane["leafId"].as_str()?.into()), handle))
}

fn find<'a>(v: &'a Value, into: &mut Vec<&'a Value>, wanted: &impl Fn(&Value) -> bool) {
    if wanted(v) {
        into.push(v);
        return;
    }
    match v {
        Value::Array(a) => a.iter().for_each(|x| find(x, into, wanted)),
        Value::Object(o) => o.values().for_each(|x| find(x, into, wanted)),
        _ => {}
    }
}

/// The text as a terminal gets it from a paste: no control characters, and line breaks marked
/// as pasted, so that they do not press Enter.
fn for_terminal(text: &str) -> String {
    let clean: String = text
        .replace("\r\n", "\n")
        .chars()
        .map(|c| if c == '\t' { ' ' } else { c })
        .filter(|c| *c == '\n' || !c.is_control())
        .collect();
    let clean = clean.trim_end_matches('\n');
    if clean.contains('\n') {
        format!("\x1b[200~{}\x1b[201~", clean.replace('\n', "\r"))
    } else {
        clean.to_string()
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn pane(leaf: &str, handle: &str) -> Value {
        json!({ "type": "terminal", "leafId": leaf, "handle": handle, "connected": true, "active": true })
    }
    fn group(active: &str) -> Value {
        json!({ "type": "group", "activeTabId": active, "tabs": [
            { "tabId": "t1", "activeLeafId": "a", "panes": pane("a", "term_one") },
            { "tabId": "t2", "activeLeafId": "c", "panes": { "type": "split", "children": [pane("b", "term_b"), pane("c", "term_c")] } },
        ] })
    }
    fn on_screen(root: Value) -> Option<String> {
        let spaces = json!({ "result": { "worktrees": [{ "worktreeId": "x", "isActive": false }, { "worktreeId": "w", "isActive": true }] } });
        let terminals = json!({ "result": { "visualLayouts": [{ "worktreeId": "x", "root": group("t1") }, { "worktreeId": "w", "root": root }] } });
        let on = |page: &str| spot(&spaces, &terminals, page.into()).expect("the workspace is known");
        assert_eq!(on("settings").handle, None, "the settings are in front of the workspace");
        on("terminal").handle
    }

    #[test]
    fn the_terminal_in_use_is_found() {
        assert_eq!(on_screen(group("t1")).as_deref(), Some("term_one"));
        assert_eq!(on_screen(group("t2")).as_deref(), Some("term_c"), "the pane in use of a split tab");
    }

    #[test]
    fn no_terminal_is_guessed() {
        assert_eq!(on_screen(group("a file")), None, "the tab in use is not a terminal");
        assert_eq!(on_screen(json!({ "type": "split", "children": [group("t1"), group("t2")] })), None, "two groups side by side");
        assert!(spot(&json!({}), &json!({}), "terminal".into()).is_none());
        let both = json!({ "result": { "worktrees": [{ "worktreeId": "x", "isActive": true }, { "worktreeId": "w", "isActive": true }] } });
        assert!(spot(&both, &json!({}), "terminal".into()).is_none(), "a workspace in each of two windows");
    }

    /// A bot's page has chats and no terminal: the workspace is known all the same.
    #[test]
    fn a_chat_is_a_place_too() {
        let spaces = json!({ "result": { "worktrees": [{ "worktreeId": "folder:bot", "isActive": true }] } });
        let chat = spot(&spaces, &json!({ "result": { "visualLayouts": [] } }), "terminal".into()).unwrap();
        assert_eq!((chat.space.as_str(), &chat.tab, &chat.handle), ("folder:bot", &None, &None));
    }

    fn place(space: &str, page: &str, tab: Option<&str>) -> Spot {
        Spot { space: space.into(), page: page.into(), tab: tab.map(|t| (t.into(), "a".into())), handle: tab.map(|t| format!("term_{t}")) }
    }

    /// Orca's pages as a list, the last of them on the screen; "back" and "forward" walk along it.
    #[test]
    fn back_leads_to_the_page_it_started_in() {
        let walk = |pages: &[Spot], start: &Spot, works: bool| {
            let at = std::cell::Cell::new(pages.len() - 1);
            let there = step_back(start, &|| Some(pages[at.get()].clone()), &|back| {
                let to = if back { at.get().checked_sub(1) } else { Some(at.get() + 1).filter(|i| *i < pages.len()) };
                if let Some(to) = to.filter(|_| works) {
                    at.set(to);
                }
                true
            });
            (there, at.get())
        };
        let (bot, session, tasks) = (place("bot", "terminal", None), place("project", "terminal", Some("t1")), place("project", "tasks", None));
        assert_eq!(walk(&[bot.clone(), session.clone()], &bot, true), (true, 0), "the bot opened a session");
        assert_eq!(walk(&[bot.clone(), tasks.clone(), session.clone()], &bot, true), (true, 0), "two pages later");
        assert_eq!(walk(&[tasks.clone(), session.clone()], &bot, true), (false, 1), "not there: the user keeps the page they had");
        assert_eq!(walk(&[bot.clone(), session.clone()], &bot, false), (false, 1), "back has other keys");
        let other = place("bot", "terminal", Some("t9"));
        assert_eq!(walk(&[session.clone(), other], &bot, true), (false, 1), "another tab of the same workspace: back would leave it");
    }

    #[test]
    fn only_a_drawn_screen_counts() {
        let reply = |source: &str| json!({ "result": { "terminal": { "source": source, "tail": ["● selesai", "❯ halo"] } } });
        assert_eq!(rendered(&reply("screen")).as_deref(), Some("● selesai\n❯ halo"));
        assert_eq!(rendered(&reply("screen-unavailable")), None);
        assert_eq!(rendered(&json!({ "error": { "code": "unknown_flag" } })), None);
    }

    #[test]
    fn text_cannot_press_keys_in_a_terminal() {
        assert_eq!(for_terminal("satu dua\n"), "satu dua");
        assert_eq!(for_terminal("satu\r\ndua"), "\x1b[200~satu\rdua\x1b[201~");
        assert_eq!(for_terminal("a\x1b[201~b\x03c\td"), "a[201~bc d");
    }

    /// A stand-in for Orca's tool: a script that notes what it is asked and answers from files.
    struct Pretend(PathBuf);
    impl Pretend {
        fn new(name: &str) -> Self {
            use std::os::unix::fs::PermissionsExt;
            let dir = std::env::temp_dir().join(format!("vt-orca-{name}-{}", std::process::id()));
            std::fs::create_dir_all(&dir).unwrap();
            let cli = dir.join("orca");
            std::fs::write(&cli, "#!/bin/sh\ncd \"${0%/*}\"\n[ \"$2\" = send ] || [ \"$2\" = switch ] && echo \"$2 $4\" >> asked\ncat \"$2\"\n").unwrap();
            std::fs::set_permissions(&cli, std::fs::Permissions::from_mode(0o755)).unwrap();
            let me = Self(dir);
            me.answers("send", json!({ "ok": true, "result": { "send": { "accepted": true } } }));
            me.answers("switch", json!({ "ok": true, "result": { "focus": { "navigated": true } } }));
            me
        }
        fn answers(&self, command: &str, with: Value) {
            std::fs::write(self.0.join(command), with.to_string()).unwrap();
        }
        fn on_screen(&self, space: &str, tab: Option<&str>) {
            self.answers("ps", json!({ "result": { "worktrees": [{ "worktreeId": space, "isActive": true }] } }));
            let layouts: Vec<Value> = tab.iter().map(|t| json!({ "worktreeId": space, "root": { "type": "group", "activeTabId": t, "tabs": [
                { "tabId": t, "activeLeafId": "a", "panes": pane("a", &format!("term_{t}")) }] } })).collect();
            self.answers("list", json!({ "result": { "visualLayouts": layouts } }));
        }
        /// What became of a dictation that started there, and what the tool was told.
        fn back(&self, start: Spot, left: bool, in_front: bool, press: &dyn Fn(bool) -> bool) -> (Outcome, String) {
            let asked = self.0.join("asked");
            let _ = std::fs::remove_file(&asked);
            let orca_app = Orca { cli: self.0.join("orca"), spot: start };
            let outcome = back_in_orca(&orca_app, "halo", left, &|| in_front, press);
            (outcome, std::fs::read_to_string(&asked).unwrap_or_default())
        }
    }
    impl Drop for Pretend {
        fn drop(&mut self) {
            let _ = std::fs::remove_dir_all(&self.0);
        }
    }
    const SENT: &str = "send term_t1\nswitch term_t1\n";
    fn no_keys(_: bool) -> bool {
        panic!("no key is pressed")
    }

    #[test]
    fn the_text_is_sent_and_then_shown() {
        let orca_app = Pretend::new("sent");
        let back = |in_front, wanted: &str| {
            let (outcome, asked) = orca_app.back(place("w", "terminal", Some("t1")), true, in_front, &no_keys);
            assert_eq!(asked, wanted);
            outcome
        };
        // The text once, whatever happens to the page.
        let again = format!("{SENT}switch term_t1\n");
        assert!(matches!(back(true, SENT), Outcome::Shown));
        assert!(matches!(back(false, SENT), Outcome::Sent), "macOS kept the window back");
        orca_app.answers("switch", json!({ "ok": true, "result": { "focus": { "navigated": false } } }));
        assert!(matches!(back(true, &again), Outcome::Sent), "asked once more for the page");
        orca_app.answers("switch", json!({ "ok": false, "error": { "code": "x" } }));
        assert!(matches!(back(true, &again), Outcome::Sent), "an Orca without the command");
    }

    /// The user touched nothing, and Orca put another session in front meanwhile.
    #[test]
    fn a_page_that_opened_by_itself_does_not_get_the_text() {
        let orca_app = Pretend::new("moved");
        let start = || place("w", "terminal", Some("t1"));
        orca_app.on_screen("w", Some("t1"));
        let (outcome, asked) = orca_app.back(start(), false, true, &no_keys);
        assert!(matches!(outcome, Outcome::Paste) && asked.is_empty(), "nothing changed: ⌘V as ever");
        for (space, tab) in [("w", "t2"), ("other", "t9")] {
            orca_app.on_screen(space, Some(tab));
            let (outcome, asked) = orca_app.back(start(), false, true, &no_keys);
            assert!(matches!(outcome, Outcome::Shown));
            assert_eq!(asked, SENT, "to the terminal it started in, not to {tab}");
        }
        orca_app.answers("send", json!({ "ok": false, "error": { "code": "terminal_gone" } }));
        assert!(matches!(orca_app.back(start(), false, true, &no_keys).0, Outcome::Gone), "closed meanwhile: not into another one");
        orca_app.answers("ps", json!({ "ok": false }));
        assert!(matches!(orca_app.back(start(), false, true, &no_keys).0, Outcome::Paste), "Orca does not say");
    }

    #[test]
    fn a_chat_comes_back_before_the_text_is_pasted() {
        let orca_app = Pretend::new("chat");
        let pressed = std::cell::RefCell::new(Vec::new());
        let start = || place("folder:bot", "terminal", None);
        orca_app.on_screen("project", Some("t9"));
        let (outcome, asked) = orca_app.back(start(), false, true, &|back| {
            pressed.borrow_mut().push(back);
            orca_app.on_screen("folder:bot", None);
            true
        });
        assert!(matches!(outcome, Outcome::Paste) && asked.is_empty());
        assert_eq!(*pressed.borrow(), [true]);
        orca_app.on_screen("project", Some("t9"));
        assert!(matches!(orca_app.back(start(), true, true, &|_| false).0, Outcome::Gone), "not there: nothing is pasted");
        assert!(matches!(orca_app.back(start(), true, false, &no_keys).0, Outcome::Gone), "another app is in front: no keys for it");
    }

    /// Against the Orca on this Mac: cargo test orca_answers -- --ignored --nocapture
    #[test]
    #[ignore]
    fn orca_answers() {
        let t = std::time::Instant::now();
        let found = orca_spot(Path::new("/Applications/Orca.app/Contents/Resources/bin/orca")).expect("a workspace is in use");
        println!("page {}, tab known {}, terminal {}, in {:?}", found.page, found.tab.is_some(), found.handle.is_some(), t.elapsed());
    }

    /// The tab of a running browser: VT_TAB_OF=<pid> cargo test a_tab_is_chosen_again -- --ignored --nocapture
    /// Open another tab within three seconds.
    #[test]
    #[ignore]
    fn a_tab_is_chosen_again() {
        let pid = std::env::var("VT_TAB_OF").expect("VT_TAB_OF").parse().unwrap();
        let t = std::time::Instant::now();
        println!("a browser: {}", pid_focus::bundle(pid).is_some_and(|app| crate::handover::is_browser(&app)));
        let tab = pid_focus::selected_tab(pid).expect("a tab");
        println!("found in {:?}, in use {:?}", t.elapsed(), tab.selected());
        std::thread::sleep(Duration::from_secs(3));
        println!("later in use {:?}", tab.selected());
        println!("chosen {}, in use {:?}", tab.select(), tab.selected());
    }
}
