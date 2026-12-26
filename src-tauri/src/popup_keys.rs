//! The keys of the voice popup on a Mac, while the app underneath keeps the keyboard.
//!
//! The popup used to take the keyboard, for Enter, Esc and Backspace. A field that closes as soon as
//! it loses the keyboard (the name of a tab in Orca, of a file in the Finder) was gone before the
//! first word. Now the popup leaves it where it is, and borrows those few keys as shortcuts of the
//! whole system for as long as somebody dictates. They must never stay borrowed: a Mac without Enter
//! and Backspace is a broken Mac. So they are given back when the words are pasted, when the popup
//! hides, when the user goes to another place, and by a watch when none of that happened.
use crate::commands::pointer_on_popup;
use crate::keyboard::pid_focus::frontmost_pid;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering::SeqCst};
use std::sync::{Mutex, MutexGuard};
use std::time::{Duration, Instant};
use tauri::{AppHandle, Emitter, Manager};
use tauri_plugin_global_shortcut::{GlobalShortcutExt, ShortcutState};

/// The key, what the popup does with it, and whether the popup can do without.
const KEYS: [(&str, &str, bool); 6] = [
    ("Enter", "finish", false),
    ("Escape", "cancel", false),
    ("NumpadEnter", "finish", true),
    ("Backspace", "word", true),
    ("Super+Backspace", "all", true),
    ("Super+KeyZ", "undo", true),
];
const LOOK_EVERY: Duration = Duration::from_millis(60);
/// An app that is in front for less than this only flickered by.
const SETTLED: Duration = Duration::from_millis(300);
/// The popup is off the screen for this long: nobody dictates any more.
const HIDDEN: Duration = Duration::from_millis(1200);

/// Those that are borrowed now.
static BORROWED: Mutex<Vec<&str>> = Mutex::new(Vec::new());
/// Counts the dictations, so that the watch of an older one ends.
static TURN: AtomicU64 = AtomicU64::new(0);
/// The user is still where this dictation started, and has the keyboard there.
static STAYED: AtomicBool = AtomicBool::new(false);
/// This dictation leaves the keyboard alone from beginning to end, a click on the popup included:
/// macOS gives the keyboard to a window that is clicked although its app stays behind, and the words
/// were then pasted into the popup itself.
static QUIET: AtomicBool = AtomicBool::new(false);

pub fn set_quiet(on: bool) {
    QUIET.store(on, SeqCst);
}

pub fn quiet() -> bool {
    QUIET.load(SeqCst)
}

#[link(name = "CoreGraphics", kind = "framework")]
extern "C" {
    fn CGEventSourceCounterForEventType(state: i32, kind: u32) -> u32;
}

/// How often a mouse button went down since the Mac started. It only counts: nothing of the mouse
/// waits for us.
fn clicks() -> u32 {
    const LEFT_DOWN: u32 = 1;
    const RIGHT_DOWN: u32 = 3;
    unsafe { CGEventSourceCounterForEventType(0, LEFT_DOWN).wrapping_add(CGEventSourceCounterForEventType(0, RIGHT_DOWN)) }
}

fn borrowed() -> MutexGuard<'static, Vec<&'static str>> {
    BORROWED.lock().unwrap_or_else(|e| e.into_inner())
}

/// Borrow the keys for a dictation that starts now. False when the popup has to take the keyboard as
/// it used to: our own window is in front, or macOS does not give us Enter or Esc.
pub fn borrow(app: &AppHandle) -> bool {
    let turn = TURN.fetch_add(1, SeqCst) + 1;
    STAYED.store(false, SeqCst);
    let Some(pid) = frontmost_pid().filter(|p| *p != std::process::id() as i32) else {
        give_back(app);
        return false;
    };
    // An empty file of this name in the log folder brings the old way back.
    if crate::diag::flag("popup-takes-keyboard.on") || !take(app) {
        give_back(app);
        return false;
    }
    STAYED.store(true, SeqCst);
    let _ = app.emit_to("recording", "voice-keys", true);
    let app = app.clone();
    std::thread::spawn(move || watch(&app, pid, turn));
    true
}

fn take(app: &AppHandle) -> bool {
    let mut held = borrowed();
    let all = app.global_shortcut();
    for (key, act, spare) in KEYS {
        if held.contains(&key) {
            continue;
        }
        let taken = all.on_shortcut(key, move |app, _, ev| {
            if ev.state == ShortcutState::Pressed {
                let _ = app.emit_to("recording", "voice-key", act);
            }
        });
        match taken {
            Ok(()) => held.push(key),
            Err(_) if spare => {}
            Err(e) => {
                crate::diag::log("voice", &format!("the popup takes the keyboard: no {key} ({e})"));
                return false;
            }
        }
    }
    true
}

fn give_back(app: &AppHandle) {
    let mut held = borrowed();
    if held.is_empty() {
        return;
    }
    for key in held.drain(..) {
        let _ = app.global_shortcut().unregister(key);
    }
    drop(held);
    let _ = app.emit_to("recording", "voice-keys", false);
}

/// The shortcuts of the app were all registered anew, which took ours away with the old ones.
pub fn after_reset(app: &AppHandle) {
    let mut held = borrowed();
    if held.is_empty() {
        return;
    }
    held.clear();
    drop(held);
    take(app);
}

/// The dictation is over, or its words are about to be pasted. True when the user has the keyboard
/// where the dictation started, so nothing needs to come to the front.
pub fn end(app: &AppHandle) -> bool {
    TURN.fetch_add(1, SeqCst);
    give_back(app);
    STAYED.swap(false, SeqCst)
}

fn watch(app: &AppHandle, pid: i32, turn: u64) {
    let mut clicked = clicks();
    let (mut elsewhere, mut hidden): (Option<Instant>, Option<Instant>) = (None, None);
    let long = |since: &mut Option<Instant>, now: bool, limit: Duration| {
        if !now {
            *since = None;
        }
        now && since.get_or_insert_with(Instant::now).elapsed() >= limit
    };
    loop {
        std::thread::sleep(LOOK_EVERY);
        if TURN.load(SeqCst) != turn {
            return;
        }
        let shown = app.get_webview_window("recording").is_some_and(|w| w.is_visible().unwrap_or(false));
        let away = frontmost_pid().is_some_and(|p| p != pid);
        let count = clicks();
        // The buttons of the popup are no other place.
        let left = count != clicked && !pointer_on_popup(app);
        clicked = count;
        if left || long(&mut elsewhere, away, SETTLED) || long(&mut hidden, !shown, HIDDEN) {
            if TURN.compare_exchange(turn, turn + 1, SeqCst, SeqCst).is_ok() {
                STAYED.store(false, SeqCst);
                give_back(app);
                let _ = app.emit_to("recording", "voice-left", ());
            }
            return;
        }
    }
}
