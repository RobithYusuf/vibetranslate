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
use crate::mac_panel::touches;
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
/// A click is counted by the system before the popup hears of it.
const HEARD: Duration = Duration::from_millis(250);
/// The popup is off the screen for this long: nobody dictates any more.
const HIDDEN: Duration = Duration::from_millis(1200);
/// Esc alone is given back after this long whatever happens.
const ESCAPE_AT_MOST: Duration = Duration::from_secs(150);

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
/// Only Esc is borrowed: another app has come to the front, where Enter and Backspace belong to the user.
static ESCAPE_ONLY: AtomicBool = AtomicBool::new(false);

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
    ESCAPE_ONLY.store(false, SeqCst);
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

/// Counts how often the keys were given back: one that was being borrowed just then is given back as well.
static GIVEN: AtomicU64 = AtomicU64::new(0);

/// Borrows those that `wanted` names. The list is never locked while a key is registered or given back: that is done by the main
/// thread and waited for, and the main thread itself comes here (`after_reset`). On 2026-12-30 the two waited for each other, and the
/// app stood still for good.
fn lend(wanted: &[(&'static str, bool)], register: impl Fn(&'static str) -> Result<(), String>, unregister: impl Fn(&'static str)) -> Result<(), String> {
    let given = GIVEN.load(SeqCst);
    for &(key, spare) in wanted {
        if borrowed().contains(&key) {
            continue;
        }
        match register(key) {
            Ok(()) => {
                let mut held = borrowed();
                if GIVEN.load(SeqCst) != given {
                    drop(held);
                    unregister(key);
                    return Err("given back meanwhile".into());
                }
                if !held.contains(&key) {
                    held.push(key);
                }
            }
            // Somebody else of ours was quicker.
            Err(_) if spare || borrowed().contains(&key) => {}
            Err(e) => return Err(format!("no {key} ({e})")),
        }
    }
    Ok(())
}

/// Gives back those that `which` names. True when there were any.
fn release(which: impl Fn(&str) -> bool, unregister: impl Fn(&'static str)) -> bool {
    let out: Vec<&'static str> = {
        let mut held = borrowed();
        GIVEN.fetch_add(1, SeqCst);
        let (out, stay) = held.drain(..).partition(|k| which(k));
        *held = stay;
        out
    };
    out.iter().for_each(|key| unregister(key));
    !out.is_empty()
}

fn unregister(app: &AppHandle) -> impl Fn(&'static str) + '_ {
    |key| {
        let _ = app.global_shortcut().unregister(key);
    }
}

fn take(app: &AppHandle) -> bool {
    let only = ESCAPE_ONLY.load(SeqCst);
    let wanted: Vec<(&'static str, bool)> = KEYS.iter().filter(|k| !only || k.0 == "Escape").map(|k| (k.0, k.2)).collect();
    let register = |key: &'static str| {
        let act = KEYS.iter().find(|k| k.0 == key).map_or("", |k| k.1);
        app.global_shortcut()
            .on_shortcut(key, move |app, _, ev| {
                if ev.state == ShortcutState::Pressed {
                    let _ = app.emit_to("recording", "voice-key", act);
                }
            })
            .map_err(|e| e.to_string())
    };
    match lend(&wanted, register, unregister(app)) {
        Ok(()) => true,
        Err(e) => {
            crate::diag::log("voice", &format!("the popup takes the keyboard: {e}"));
            false
        }
    }
}

fn give_back(app: &AppHandle) {
    if release(|_| true, unregister(app)) {
        let _ = app.emit_to("recording", "voice-keys", false);
    }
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
    ESCAPE_ONLY.store(false, SeqCst);
    STAYED.swap(false, SeqCst)
}

/// Another app comes to the front while the popup still listens: from now on only Esc is borrowed, and it stays so
/// although that app is in front. Until the popup is gone, and never longer than ESCAPE_AT_MOST.
pub fn keep_escape(app: &AppHandle) {
    ESCAPE_ONLY.store(true, SeqCst);
    release(|key| key != "Escape", unregister(app));
    // Given back meanwhile, because another app came to the front: borrowed again, for as long as something is done.
    take(app);
    // The watch that looks for another app in front ends here.
    let turn = TURN.fetch_add(1, SeqCst) + 1;
    STAYED.store(false, SeqCst);
    let _ = app.emit_to("recording", "voice-keys", false);
    let app = app.clone();
    std::thread::spawn(move || {
        let (began, mut hidden) = (Instant::now(), None);
        loop {
            std::thread::sleep(LOOK_EVERY);
            if TURN.load(SeqCst) != turn {
                return;
            }
            let shown = app.get_webview_window("recording").is_some_and(|w| w.is_visible().unwrap_or(false));
            if long(&mut hidden, !shown, HIDDEN) || began.elapsed() >= ESCAPE_AT_MOST {
                if TURN.compare_exchange(turn, turn + 1, SeqCst, SeqCst).is_ok() {
                    give_back(&app);
                    ESCAPE_ONLY.store(false, SeqCst);
                }
                return;
            }
        }
    });
}

/// Whether something has been so for `limit`, looked at again and again.
fn long(since: &mut Option<Instant>, now: bool, limit: Duration) -> bool {
    if !now {
        *since = None;
    }
    now && since.get_or_insert_with(Instant::now).elapsed() >= limit
}

/// Tells a click on the popup from one in another place.
struct Clicks {
    all: u32,
    others: u32,
    since: Option<Instant>,
}

impl Clicks {
    fn new(all: u32, ours: Option<u32>) -> Self {
        Clicks { all, others: all.wrapping_sub(ours.unwrap_or(0)), since: None }
    }

    fn elsewhere(&mut self, all: u32, ours: Option<u32>, on_popup: impl Fn() -> bool) -> bool {
        match ours {
            // Counted by the popup itself. Where the mouse is a moment later says little: somebody
            // who moves the popup is ahead of it.
            Some(ours) => long(&mut self.since, all.wrapping_sub(ours) != self.others, HEARD),
            None => std::mem::replace(&mut self.all, all) != all && !on_popup(),
        }
    }
}

fn watch(app: &AppHandle, pid: i32, turn: u64) {
    let mut clicked = Clicks::new(clicks(), touches());
    let (mut elsewhere, mut hidden): (Option<Instant>, Option<Instant>) = (None, None);
    loop {
        std::thread::sleep(LOOK_EVERY);
        if TURN.load(SeqCst) != turn {
            return;
        }
        let shown = app.get_webview_window("recording").is_some_and(|w| w.is_visible().unwrap_or(false));
        let away = frontmost_pid().is_some_and(|p| p != pid);
        let left = clicked.elsewhere(clicks(), touches(), || pointer_on_popup(app));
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

#[cfg(test)]
mod tests {
    use super::*;

    /// The main thread registers and gives back, and comes here itself: whoever waits for it must not hold the list.
    #[test]
    fn the_list_is_free_while_the_main_thread_is_waited_for() {
        let free = || assert!(BORROWED.try_lock().is_ok(), "held while waiting: the app would stand still");
        let (on, off) = (Mutex::new(vec![]), Mutex::new(vec![]));
        let wanted = [("Enter", false), ("Escape", false), ("Backspace", true)];
        let register = |k: &'static str| {
            free();
            on.lock().unwrap().push(k);
            if k == "Backspace" { Err("taken".to_string()) } else { Ok(()) }
        };
        let back = |k: &'static str| {
            free();
            off.lock().unwrap().push(k);
        };
        lend(&wanted, register, back).unwrap();
        assert_eq!(*borrowed(), ["Enter", "Escape"]);
        assert!(release(|k| k != "Escape", back));
        assert_eq!((borrowed().clone(), off.lock().unwrap().clone()), (vec!["Escape"], vec!["Enter"]));
        assert!(release(|_| true, back) && !release(|_| true, back));
        // Given back in the moment in which one is being borrowed: it does not stay with us.
        off.lock().unwrap().clear();
        let late = |_: &'static str| {
            release(|_| true, |_| {});
            Ok(())
        };
        assert!(lend(&wanted, late, back).is_err());
        assert_eq!((borrowed().len(), off.lock().unwrap().clone()), (0, vec!["Enter"]));
        // One that nobody can do without.
        assert!(lend(&wanted, |_| Err("no".into()), back).is_err());
    }

    #[test]
    fn a_click_on_the_popup_is_no_other_place() {
        let far = || false; // the mouse is ahead of a popup that is moved
        let mut c = Clicks::new(40, Some(7));
        assert!(!c.elsewhere(41, Some(7), far)); // the system has counted it, the popup not yet
        std::thread::sleep(Duration::from_millis(60));
        assert!(!c.elsewhere(41, Some(8), far));
        std::thread::sleep(HEARD);
        assert!(!c.elsewhere(41, Some(8), far));
        // One in another place stays unclaimed.
        assert!(!c.elsewhere(42, Some(8), far));
        std::thread::sleep(HEARD);
        assert!(c.elsewhere(42, Some(8), far));
    }

    #[test]
    fn without_counting_windows_the_place_of_the_mouse_decides() {
        let mut c = Clicks::new(3, None);
        assert!(!c.elsewhere(3, None, || false));
        assert!(!c.elsewhere(4, None, || true));
        assert!(!c.elsewhere(4, None, || false));
        assert!(c.elsewhere(5, None, || false));
    }
}
