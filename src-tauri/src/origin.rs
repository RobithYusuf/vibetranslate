//! Where a dictation was started (macOS): the field, not only the window.
//!
//! The window was enough while the user waited in it. But a dictation is long enough to look
//! something up in the same window meanwhile, another tab or a settings page, and then the
//! window in front is still "the right one" while its keyboard focus is somewhere else: ⌘V
//! went to that place, or nowhere.
//!
//! Two ways back, both noted when the dictation starts:
//! - the field itself, for apps that tell the system which one has the keyboard;
//! - for Orca, whose terminals leave the screen when another page opens and which reports no
//!   field, the terminal's own handle: its command line tool writes there, then shows it, so
//!   that the user sees where the text went.

use crate::keyboard::pid_focus::{self, Field};
use serde_json::Value;
use std::io::Read;
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::sync::{Arc, Mutex};
use std::time::Duration;

struct Terminal {
    cli: PathBuf,
    handle: String,
}

struct Origin {
    pid: i32,
    field: Mutex<Option<Field>>,
    terminal: Mutex<Option<Terminal>>,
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
    let origin = Arc::new(Origin { pid, field: Mutex::new(None), terminal: Mutex::new(None) });
    *ORIGIN.lock().unwrap_or_else(|e| e.into_inner()) = Some(origin.clone());
    let slot = origin.clone();
    std::thread::spawn(move || {
        let field = pid_focus::text_field(pid);
        *slot.field.lock().unwrap_or_else(|e| e.into_inner()) = field;
    });
    if let Some(cli) = orca_cli(pid) {
        std::thread::spawn(move || {
            let terminal = orca_terminal(&cli).map(|handle| Terminal { cli, handle });
            crate::diag::log("voice", if terminal.is_some() { "started in an Orca terminal" } else { "started in Orca, no terminal known" });
            *origin.terminal.lock().unwrap_or_else(|e| e.into_inner()) = terminal;
        });
    }
}

/// Bring `text` back to where the dictation in `pid` started. Only for a user who has been
/// elsewhere since: otherwise the keyboard never left the field. `show` brings the window to the
/// front and says whether it is there.
pub fn go_back(pid: i32, text: &str, show: impl Fn() -> bool) -> Outcome {
    let Some(origin) = ORIGIN.lock().unwrap_or_else(|e| e.into_inner()).take().filter(|o| o.pid == pid) else {
        return Outcome::Paste;
    };
    if let Some(t) = origin.terminal.lock().unwrap_or_else(|e| e.into_inner()).take() {
        let typed = for_terminal(text);
        match orca(&t.cli, &["terminal", "send", "--terminal", &t.handle, "--text", &typed, "--json"]) {
            Reply::Json(v) if v["ok"] == true && v["result"]["send"]["accepted"] != false => {
                // The text first: it must not depend on the page. The page before the window, so
                // that Orca does not come up with another page and then change it.
                let page = orca(&t.cli, &["terminal", "switch", "--terminal", &t.handle, "--json"]);
                let page = matches!(page, Reply::Json(v) if v["result"]["focus"]["navigated"] == true);
                return if show() && page { Outcome::Shown } else { Outcome::Sent };
            }
            // It may have arrived: pasting as well could type it twice.
            Reply::None => return Outcome::Gone,
            Reply::Json(v) => crate::diag::log("voice", &format!("the Orca terminal did not take it: {}", v["error"]["code"].as_str().unwrap_or("?"))),
        }
    }
    let field = origin.field.lock().unwrap_or_else(|e| e.into_inner()).take();
    let Some(field) = field else { return Outcome::Paste };
    show();
    if field.focus() {
        return Outcome::Paste;
    }
    // The field is gone, or the app made a new one in its place. Another text field in front is
    // where the text went before there was a way back; anything else would swallow it.
    if pid_focus::text_field(pid).is_some() { Outcome::Paste } else { Outcome::Gone }
}

/// Orca's command line tool, when `pid` is Orca. It lives inside the app that is running.
fn orca_cli(pid: i32) -> Option<PathBuf> {
    let exe = pid_focus::executable(pid)?;
    if exe.file_name()? != "Orca" {
        return None;
    }
    let cli = exe.parent()?.parent()?.join("Resources/bin/orca");
    cli.is_file().then_some(cli)
}

pub fn is_orca(pid: i32) -> bool {
    orca_cli(pid).is_some()
}

/// What the Orca terminal in use shows. None when it is not a terminal that is in use.
pub fn screen(pid: i32) -> Option<String> {
    let cli = orca_cli(pid)?;
    let handle = orca_terminal(&cli)?;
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

fn orca_terminal(cli: &Path) -> Option<String> {
    let (tx, rx) = std::sync::mpsc::channel();
    let other = cli.to_path_buf();
    std::thread::spawn(move || {
        let _ = tx.send(orca(&other, &["terminal", "list", "--include-visual-layouts", "--json"]));
    });
    let spaces = orca(cli, &["worktree", "ps", "--json"]);
    match (spaces, rx.recv().ok()?) {
        (Reply::Json(spaces), Reply::Json(terminals)) => terminal_on_screen(&spaces, &terminals),
        _ => None,
    }
}

/// The handle of the terminal the user looks at: the pane in use, of the tab in use, of the
/// workspace in use. None when the tab is not a terminal, or when tabs stand side by side and
/// nothing says which of them has the keyboard.
fn terminal_on_screen(spaces: &Value, terminals: &Value) -> Option<String> {
    let mut active = spaces["result"]["worktrees"].as_array()?.iter().filter(|w| w["isActive"] == true);
    let id = active.next()?["worktreeId"].as_str()?;
    if active.next().is_some() {
        return None;
    }
    let layout = terminals["result"]["visualLayouts"].as_array()?.iter().find(|l| l["worktreeId"] == id)?;
    let mut groups = Vec::new();
    find(&layout["root"], &mut groups, &|v| v["type"] == "group");
    let [group] = groups[..] else { return None };
    let tab = group["tabs"].as_array()?.iter().find(|t| t["tabId"] == group["activeTabId"])?;
    let mut panes = Vec::new();
    find(&tab["panes"], &mut panes, &|v| v["type"] == "terminal" && v["leafId"] == tab["activeLeafId"]);
    let pane = panes.first()?;
    if pane["connected"] == false {
        return None;
    }
    pane["handle"].as_str().map(String::from)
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
        terminal_on_screen(&spaces, &terminals)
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
        assert_eq!(terminal_on_screen(&json!({}), &json!({})), None);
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

    /// With a stand-in for Orca's tool, that notes what it is asked.
    #[test]
    fn the_text_is_sent_and_then_shown() {
        use std::os::unix::fs::PermissionsExt;
        let dir = std::env::temp_dir().join(format!("vt-orca-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let back = |answer: &str, in_front: bool| {
            let (cli, asked) = (dir.join("orca"), dir.join("asked"));
            let _ = std::fs::remove_file(&asked);
            std::fs::write(&cli, format!("#!/bin/sh\necho \"$2 $4\" >> '{}'\n[ \"$2\" = send ] && echo '{{\"ok\":true,\"result\":{{\"send\":{{\"accepted\":true}}}}}}' || echo '{answer}'\n", asked.display())).unwrap();
            std::fs::set_permissions(&cli, std::fs::Permissions::from_mode(0o755)).unwrap();
            let terminal = Some(Terminal { cli, handle: "term_x".into() });
            *ORIGIN.lock().unwrap() = Some(Arc::new(Origin { pid: 7, field: Mutex::new(None), terminal: Mutex::new(terminal) }));
            let brought = std::cell::Cell::new(0);
            let outcome = go_back(7, "halo", || { brought.set(brought.get() + 1); in_front });
            assert_eq!(std::fs::read_to_string(&asked).unwrap(), "send term_x\nswitch term_x\n");
            assert_eq!(brought.get(), 1, "the window comes to the front");
            outcome
        };
        let shown = r#"{"ok":true,"result":{"focus":{"navigated":true}}}"#;
        assert!(matches!(back(shown, true), Outcome::Shown));
        assert!(matches!(back(shown, false), Outcome::Sent), "macOS kept the window back");
        assert!(matches!(back(r#"{"ok":true,"result":{"focus":{"navigated":false}}}"#, true), Outcome::Sent));
        assert!(matches!(back(r#"{"ok":false,"error":{"code":"x"}}"#, true), Outcome::Sent), "an Orca without the command");
        let _ = std::fs::remove_dir_all(&dir);
    }

    /// Against the Orca on this Mac: cargo test orca_answers -- --ignored --nocapture
    #[test]
    #[ignore]
    fn orca_answers() {
        let t = std::time::Instant::now();
        let found = orca_terminal(Path::new("/Applications/Orca.app/Contents/Resources/bin/orca"));
        println!("{} in {:?}", found.as_deref().unwrap_or("none"), t.elapsed());
        assert!(found.is_some());
    }
}
