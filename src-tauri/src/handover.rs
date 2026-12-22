//! Did anybody take the text we pasted? (macOS and Windows)
//!
//! ⌘V has no answer. With no text field in front the dictation went nowhere, and the popup
//! closed as if it had arrived. Asking the app in front which field has the keyboard is no way
//! round it: Chromium and Electron apps do not say.
//!
//! The clipboard does. A text can be put there as a promise, and the system asks for it at the
//! moment an app fetches it. Tried on real computers with and without a text field: Safari,
//! Electron, Finder, System Settings, Terminal and TextEdit, and on Windows Explorer, Paint,
//! Notepad and the console fetch only to paste. Chrome and Edge fetch on every ⌘V, so there a
//! paste always counts as taken, as before.
//!
//! Clipboard managers read whatever is new, which would count too. Both systems have a mark that
//! asks them to wait; once it is known what became of the text it is written again as an ordinary
//! one, for them and for the user.

#[cfg(target_os = "macos")]
#[path = "handover/mac.rs"]
mod system;
#[cfg(target_os = "windows")]
#[path = "handover/windows.rs"]
mod system;

use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{mpsc, Arc, Mutex};
use std::time::{Duration, Instant};

/// A paste was fetched within 0.15 s, the first one in an app included. A busy computer takes
/// longer; a text fetched after this still takes the message away again.
const SOON: Duration = Duration::from_millis(1000);
/// How long the popup says that nothing was pasted, and so how long a paste by hand is noticed.
const LATER: Duration = Duration::from_secs(8);
/// An app may read the text more than once for one paste.
const READ_AGAIN: Duration = Duration::from_millis(400);

struct Offer {
    id: u64,
    text: String,
    taken: bool,
    /// No longer a promise of ours: written as an ordinary text, or somebody copied since.
    settled: bool,
}

static OFFER: Mutex<Option<Offer>> = Mutex::new(None);
static LAST_ID: AtomicU64 = AtomicU64::new(0);

fn offer_now<T>(f: impl FnOnce(&mut Option<Offer>) -> T) -> T {
    f(&mut OFFER.lock().unwrap_or_else(|e| e.into_inner()))
}

/// The promise is on the clipboard (None: it could not be put there).
fn offered(text: Option<String>) {
    let id = LAST_ID.fetch_add(1, Ordering::Relaxed) + 1;
    offer_now(|o| *o = text.map(|text| Offer { id, text, taken: false, settled: false }));
}

/// The system asks for the promised text: an app is fetching it now.
fn taken() -> Option<String> {
    offer_now(|o| {
        o.as_mut().map(|o| {
            o.taken = true;
            o.text.clone()
        })
    })
}

/// The text to write again as an ordinary one. None when that is done, or when a newer dictation
/// has put its own text there.
fn to_settle(which: u64) -> Option<String> {
    offer_now(|o| {
        o.as_mut().filter(|o| o.id == which && !o.settled).map(|o| {
            o.settled = true;
            o.text.clone()
        })
    })
}

fn current() -> Option<u64> {
    offer_now(|o| o.as_ref().map(|o| o.id))
}

/// Run `f` on the thread the clipboard belongs to, through `post`. False when that thread did not
/// do it in time; then it does not do it later either.
fn in_time(post: impl FnOnce(Box<dyn FnOnce() + Send>) -> bool, f: impl FnOnce() -> bool + Send + 'static) -> bool {
    let (tx, rx) = mpsc::channel();
    let too_late = Arc::new(AtomicBool::new(false));
    let late = too_late.clone();
    let posted = post(Box::new(move || {
        if !late.swap(true, Ordering::SeqCst) {
            let _ = tx.send(f());
        }
    }));
    if !posted {
        return false;
    }
    match rx.recv_timeout(Duration::from_millis(500)) {
        Ok(done) => done,
        // It started at the very last moment: that one is waited for.
        Err(_) if too_late.swap(true, Ordering::SeqCst) => rx.recv().unwrap_or(false),
        Err(_) => false,
    }
}

/// Put `text` on the clipboard so that it is known when it is fetched. False: write it plainly.
#[tauri::command]
pub async fn offer_text(app: tauri::AppHandle, text: String) -> bool {
    // An empty file of this name in the log folder turns it off.
    if crate::diag::flag("plain-clipboard.on") {
        return false;
    }
    system::promise(&app, text)
}

/// Wait until the text is fetched. None when there is nothing (more) to wait for.
fn taken_within(which: u64, max: Duration) -> Option<bool> {
    let end = Instant::now() + max;
    loop {
        match offer_now(|o| o.as_ref().filter(|o| o.id == which).map(|o| (o.taken, o.settled))) {
            Some((true, _)) => return Some(true),
            Some((false, false)) if Instant::now() < end => std::thread::sleep(Duration::from_millis(15)),
            Some((false, false)) => return Some(false),
            _ => return None,
        }
    }
}

/// After ⌘V. True when nothing fetched the text: there is no text field in front. The clipboard
/// gets its ordinary text back in the background.
pub fn left_untaken(app: &tauri::AppHandle) -> bool {
    let t = Instant::now();
    let Some(which) = current() else { return false };
    let Some(taken) = taken_within(which, SOON) else { return false };
    crate::diag::log("keys", &if taken { format!("the text was taken after {}ms", t.elapsed().as_millis()) } else { "nobody took the text".to_string() });
    let app = app.clone();
    std::thread::spawn(move || finish(&app, which, if taken { Duration::ZERO } else { LATER }));
    !taken
}

/// Nothing was pasted: the user may still do it by hand.
pub fn watch_on(app: &tauri::AppHandle) {
    if let Some(which) = current() {
        let app = app.clone();
        std::thread::spawn(move || finish(&app, which, LATER));
    }
}

fn finish(app: &tauri::AppHandle, which: u64, wait: Duration) {
    if taken_within(which, wait) == Some(true) {
        std::thread::sleep(READ_AGAIN);
    }
    system::settle(app, which);
}

/// No ⌘V of ours will fetch the text: make it an ordinary one now.
pub fn make_ordinary(app: &tauri::AppHandle) {
    if let Some(which) = current() {
        system::settle(app, which);
    }
}

/// Resolves once a text that was left on the clipboard is pasted after all (true), or when it
/// is no longer watched (false).
#[tauri::command]
pub async fn text_taken_later() -> bool {
    let Some(which) = current() else { return false };
    tauri::async_runtime::spawn_blocking(move || taken_within(which, LATER + SOON) == Some(true)).await.unwrap_or(false)
}
