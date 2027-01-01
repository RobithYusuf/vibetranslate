//! What the shortcuts do (translate, popup, enhance, voice, screenshot) runs in a hidden page of
//! its own, the "brain" (index.html#/brain). It is built when a shortcut first needs it and
//! closed again after BRAIN_IDLE unused. Settings is only a window, closed for good a minute
//! after it is hidden (commands.rs). With nothing in use the app keeps no page at all: each one
//! is a WebKit content process of 30-80MB that never gives memory back while it lives.
//!
//! So the shortcuts are registered here, not in a page: they must work with no page alive. The
//! pages that know the settings (Settings, the brain) send them with set_bindings, and they are
//! kept in bindings.json so the next launch registers them before any page exists. A press is
//! queued while the brain is being built and delivered once it reports 'brain-ready'.

use serde::{Deserialize, Serialize};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Mutex;
use std::time::{Duration, Instant};
use tauri::{AppHandle, Emitter, Listener, Manager, WebviewUrl, WebviewWindowBuilder};
use tauri_plugin_global_shortcut::{GlobalShortcutExt, ShortcutState};

const LABEL: &str = "brain";
/// Unused this long (and nothing of it on screen), the brain is closed.
const BRAIN_IDLE: Duration = Duration::from_secs(3 * 60);
/// A press still queued after this long is dropped, not fired late.
const STALE: Duration = Duration::from_secs(5);
/// Two mouse presses closer than this are one press (a bouncing button).
const MOUSE_DEBOUNCE: Duration = Duration::from_millis(300);
const FILE: &str = "bindings.json";

#[derive(Serialize, Deserialize, Clone, Default, PartialEq, Debug)]
#[serde(rename_all = "camelCase")]
pub struct Bindings {
    #[serde(default)]
    keys: Vec<KeyBinding>,
    #[serde(default)]
    mouse: Vec<MouseBinding>,
    /// The tray menu's shortcut labels (tray.rs TrayShortcuts).
    #[serde(default)]
    tray: Option<serde_json::Value>,
    #[serde(default = "yes")]
    auto_update: bool,
    #[serde(default)]
    skipped_update: String,
    /// Apps in which no shortcut works (quiet_apps.rs).
    #[serde(default)]
    quiet_apps: Vec<String>,
    /// The user said yes to telling how often each feature is used (counts.rs).
    #[serde(default)]
    counts: bool,
}

fn yes() -> bool {
    true
}

#[derive(Serialize, Deserialize, Clone, PartialEq, Debug)]
struct KeyBinding {
    shortcut: String,
    action: String,
}

#[derive(Serialize, Deserialize, Clone, PartialEq, Debug)]
struct MouseBinding {
    key: u32,
    action: String,
}

#[derive(Serialize, Clone)]
struct Action {
    action: String,
    pressed: bool,
    /// Pressed on the first page, to try it: the result goes back there. For a change by voice it
    /// is the text to change.
    #[serde(skip_serializing_if = "Option::is_none")]
    practice: Option<String>,
}

struct State {
    ready: bool,
    queue: Vec<(Instant, Action)>,
    last_used: Option<Instant>,
    built_at: Option<Instant>,
}

static STATE: Mutex<State> = Mutex::new(State { ready: false, queue: Vec::new(), last_used: None, built_at: None });
static BINDINGS: Mutex<Option<Bindings>> = Mutex::new(None);
static BUILDING: AtomicBool = AtomicBool::new(false);
/// Settings is recording a shortcut: no mouse binding is swallowed, so the press reaches it.
static MOUSE_SUSPENDED: AtomicBool = AtomicBool::new(false);
/// A page of ours with a practice text is in front, waiting for these shortcuts.
static PRACTICE: Mutex<Vec<String>> = Mutex::new(Vec::new());
/// An app of the user's choice is in front: nothing is registered.
static QUIET: AtomicBool = AtomicBool::new(false);
static WATCHING: AtomicBool = AtomicBool::new(false);
static LAST_MOUSE_FIRE: Mutex<Option<Instant>> = Mutex::new(None);
/// The last keyboard press per action: a key bouncing (or held, repeating) is one press.
static LAST_KEY_PRESS: Mutex<Option<(String, Instant)>> = Mutex::new(None);
/// The microphone the last dictation used, for Settings, which is usually closed meanwhile.
static LAST_MIC: Mutex<String> = Mutex::new(String::new());

fn lock<T>(m: &Mutex<T>) -> std::sync::MutexGuard<'_, T> {
    m.lock().unwrap_or_else(|e| e.into_inner())
}

/// At startup: register the saved bindings, listen for the brain and the mouse hook, start the
/// brain's reaper and the update check. With no saved bindings yet (first launch of this
/// version) the brain is built at once: it sends them.
pub fn init(app: &AppHandle) {
    match read_saved(app) {
        Some(b) => {
            // Here as well: the page sends the same ones again, and then set_bindings has nothing to do.
            crate::counts::allow(app, b.counts);
            apply(app, &b);
            *lock(&BINDINGS) = Some(b);
            watch_front(app);
        }
        None => ensure(app),
    }

    let h = app.clone();
    app.listen("brain-ready", move |_| {
        let mut st = lock(&STATE);
        st.ready = true;
        if let Some(t) = st.built_at.take() {
            crate::diag::log("app", &format!("brain ready after {}ms", t.elapsed().as_millis()));
        }
        for (at, a) in std::mem::take(&mut st.queue) {
            if at.elapsed() < STALE {
                let _ = h.emit_to(LABEL, "brain-action", a);
            }
        }
    });

    let h = app.clone();
    app.listen("global-mouse-button", move |e| {
        let Ok(key) = serde_json::from_str::<u32>(e.payload()) else { return };
        let Some(action) = mouse_action(key) else { return };
        {
            let mut last = lock(&LAST_MOUSE_FIRE);
            if last.is_some_and(|t| t.elapsed() < MOUSE_DEBOUNCE) {
                return;
            }
            *last = Some(Instant::now());
        }
        dispatch(&h, &action, true);
    });
    let h = app.clone();
    app.listen("global-mouse-button-release", move |e| {
        let Ok(key) = serde_json::from_str::<u32>(e.payload()) else { return };
        if let Some(action) = mouse_action(key) {
            dispatch(&h, &action, false);
        }
    });
    app.listen("voice-mic-used", |e| {
        if let Ok(name) = serde_json::from_str::<String>(e.payload()) {
            *lock(&LAST_MIC) = name;
        }
    });

    start_reaper(app.clone());
    start_update_checks(app.clone());
    watch_main_thread(app.clone());
}

/// Every page talks to Rust through the main thread, so while it is blocked a shortcut's
/// overlay shows seconds late ("popup 3353" in a voice line of 2026-12-21). Log each stall
/// with its length, to find what holds it.
fn watch_main_thread(app: AppHandle) {
    let _ = std::thread::Builder::new().name("main-watch".into()).spawn(move || {
        let mut last_log: Option<Instant> = None;
        loop {
            std::thread::sleep(Duration::from_millis(250));
            let (tx, rx) = std::sync::mpsc::channel();
            let t0 = Instant::now();
            if app.run_on_main_thread(move || { let _ = tx.send(()); }).is_err() {
                return;
            }
            let _ = rx.recv_timeout(Duration::from_secs(30));
            let ms = t0.elapsed().as_millis();
            if ms >= 400 && !last_log.is_some_and(|t| t.elapsed() < Duration::from_secs(2)) {
                last_log = Some(Instant::now());
                crate::diag::log("app", &format!("main thread busy {ms}ms"));
            }
        }
    });
}

fn mouse_action(key: u32) -> Option<String> {
    lock(&BINDINGS).as_ref()?.mouse.iter().find(|m| m.key == key).map(|m| m.action.clone())
}

/// A shortcut was pressed or let go: hand it to the brain, building it first if needed.
fn dispatch(app: &AppHandle, action: &str, pressed: bool) {
    let a = Action { action: action.to_string(), pressed, practice: None };
    // Letting go is for the brain: the recording that began here is ended there.
    if pressed && lock(&PRACTICE).iter().any(|p| p == action) {
        let _ = app.emit_to("settings", "practice-action", a);
        return;
    }
    send(app, a);
}

fn send(app: &AppHandle, a: Action) {
    #[cfg(target_os = "windows")]
    crate::priority::hurry();
    // A dictation counts when it begins (RecordingOverlay.tsx): the same shortcut ends it.
    if a.pressed && a.practice.is_none() && !a.action.starts_with("voice") && a.action != "subtitles" {
        crate::counts::one(if a.action == "screenshotRegion" { "screenshot" } else { &a.action });
    }
    // Nothing here is for the brain: the window does its own work.
    if a.action == "subtitles" {
        if a.pressed {
            crate::subtitles::subtitles_toggle(app.clone());
        }
        return;
    }
    let mut st = lock(&STATE);
    st.last_used = Some(Instant::now());
    if st.ready && app.get_webview_window(LABEL).is_some() {
        let _ = app.emit_to(LABEL, "brain-action", a);
        return;
    }
    st.ready = false;
    st.queue.retain(|(at, _)| at.elapsed() < STALE);
    if st.queue.len() < 16 {
        st.queue.push((Instant::now(), a));
    }
    drop(st);
    ensure(app);
}

/// From the bird or the menu of the tray: as if the shortcut was pressed. (Letting go is only for a key that is held.)
pub fn press(app: &AppHandle, action: &str) {
    dispatch(app, action, true);
}

/// "Take it again" in the popup of a screenshot: as if the shortcut for a region was pressed.
#[tauri::command]
pub fn retake_screenshot(app: AppHandle) {
    dispatch(&app, "screenshotRegion", true);
}

/// "Try it" on the first page: as if the shortcut was pressed, but what is dictated goes back to
/// that page. Our own windows are never a target, so it would land in the app behind them.
#[tauri::command]
pub fn try_feature(app: AppHandle, action: String, text: String) {
    if matches!(action.as_str(), "voice" | "voiceOriginal" | "voiceEdit" | "screenshotRegion" | "screenText" | "companion") {
        send(&app, Action { action, pressed: true, practice: Some(text) });
    }
}

/// The window in which something is being read aloud, if any.
static READING: Mutex<Option<String>> = Mutex::new(None);

/// A page says that it begins to read aloud, or is done.
#[tauri::command]
pub fn set_reading_aloud(window: tauri::WebviewWindow, on: bool) {
    let mut reading = lock(&READING);
    if on {
        *reading = Some(window.label().to_string());
    } else if reading.as_deref() == Some(window.label()) {
        *reading = None;
    }
}

/// Stops the reading, whichever window does it. Whether there was any.
#[tauri::command]
pub fn stop_reading_aloud(app: AppHandle) -> bool {
    let Some(label) = lock(&READING).take() else { return false };
    let _ = app.emit_to(label.as_str(), "read-aloud-stop", ());
    app.get_webview_window(&label).is_some()
}

/// Build the brain (hidden) unless it is there or on its way. Never blocks the caller: the mouse
/// hook calls this from the event tap, which macOS disables when it stalls.
fn ensure(app: &AppHandle) {
    if app.get_webview_window(LABEL).is_some() || BUILDING.swap(true, Ordering::SeqCst) {
        return;
    }
    {
        let mut st = lock(&STATE);
        st.ready = false;
        st.built_at = Some(Instant::now());
        st.last_used.get_or_insert_with(Instant::now);
    }
    let app = app.clone();
    tauri::async_runtime::spawn(async move {
        let builder = WebviewWindowBuilder::new(&app, LABEL, WebviewUrl::App("index.html#/brain".into()))
            // Always hidden, and WebKit suspends a hidden page by default.
            .background_throttling(tauri::utils::config::BackgroundThrottlingPolicy::Disabled)
            .title("")
            .inner_size(1.0, 1.0)
            .decorations(false)
            .resizable(false)
            .focused(false)
            .skip_taskbar(true)
            .visible(false);
        let built = crate::commands::build_behind(|| builder.build());
        BUILDING.store(false, Ordering::SeqCst);
        match built {
            #[cfg(target_os = "macos")]
            Ok(w) => crate::commands::keep_page_awake(&w),
            #[cfg(not(target_os = "macos"))]
            Ok(_) => {}
            Err(e) => crate::diag::log("app", &format!("brain could not be built: {e}")),
        }
    });
}

/// Close the brain once it has sat unused for BRAIN_IDLE with nothing of its work on screen.
fn start_reaper(app: AppHandle) {
    let _ = std::thread::Builder::new().name("brain-reaper".into()).spawn(move || loop {
        std::thread::sleep(Duration::from_secs(20));
        let Some(w) = app.get_webview_window(LABEL) else { continue };
        let busy = ["recording", "popup", "loading"]
            .iter()
            .any(|l| app.get_webview_window(l).is_some_and(|w| w.is_visible().unwrap_or(true)))
            || crate::ocr::choosing()
            || lock(&READING).as_deref() == Some(LABEL);
        let mut st = lock(&STATE);
        if busy {
            st.last_used = Some(Instant::now());
            continue;
        }
        if !st.last_used.is_some_and(|t| t.elapsed() >= BRAIN_IDLE) || !st.queue.is_empty() {
            continue;
        }
        st.ready = false;
        st.last_used = None;
        drop(st);
        if w.destroy().is_ok() {
            crate::diag::log("app", "brain closed after idle (built again on the next shortcut)");
        }
    });
}

/// The shortcuts to register, from Settings or the brain whenever the settings change.
#[tauri::command]
pub fn set_bindings(app: AppHandle, bindings: Bindings) {
    {
        let mut cur = lock(&BINDINGS);
        if cur.as_ref() == Some(&bindings) {
            return;
        }
        *cur = Some(bindings.clone());
    }
    crate::counts::allow(&app, bindings.counts);
    apply(&app, &bindings);
    save(&app, &bindings);
    watch_front(&app);
}

/// Looks who is in front, for as long as there are apps in which the shortcuts stand aside.
fn watch_front(app: &AppHandle) {
    let chosen = || lock(&BINDINGS).as_ref().map(|b| b.quiet_apps.clone()).unwrap_or_default();
    if chosen().is_empty() || WATCHING.swap(true, Ordering::SeqCst) {
        return;
    }
    let app = app.clone();
    std::thread::spawn(move || loop {
        std::thread::sleep(Duration::from_millis(400));
        let apps = chosen();
        let quiet = !apps.is_empty() && crate::quiet_apps::front().is_some_and(|f| apps.contains(&f));
        // A dictation is ended with the shortcut that began it: that one is not taken away meanwhile.
        let dictating = || app.get_webview_window("recording").is_some_and(|w| w.is_visible().unwrap_or(false));
        if quiet != QUIET.load(Ordering::SeqCst) && !(quiet && dictating()) {
            QUIET.store(quiet, Ordering::SeqCst);
            crate::diag::log("shortcut", if quiet { "off: an app without shortcuts is in front" } else { "on again" });
            // On the main thread in one go, like set_bindings, so that the two never mix.
            let h = app.clone();
            let _ = app.run_on_main_thread(move || {
                let now = lock(&BINDINGS).clone();
                if let Some(b) = now {
                    apply(&h, &b);
                }
            });
        }
        if apps.is_empty() {
            WATCHING.store(false, Ordering::SeqCst);
            // One may have been chosen just now.
            if chosen().is_empty() || WATCHING.swap(true, Ordering::SeqCst) {
                return;
            }
        }
    });
}

/// Settings is recording a shortcut (true) or done (false).
#[tauri::command]
pub fn suspend_mouse_bindings(suspended: bool) {
    MOUSE_SUSPENDED.store(suspended, Ordering::SeqCst);
    apply_mouse();
}

/// A page with a practice text is in front (true), or not any more. A shortcut pressed there is
/// meant for that text: our own windows are never a target, so the brain would have translated
/// whatever is selected in the app behind. Without `actions` it is the welcome page's two.
#[tauri::command]
pub fn practice_shortcuts(on: bool, actions: Option<Vec<String>>) {
    *lock(&PRACTICE) = if on { actions.unwrap_or_else(|| vec!["translate".into(), "popup".into()]) } else { Vec::new() };
}

/// Settings closed, maybe mid-recording: never leave the mouse bindings off.
pub fn settings_closed() {
    lock(&PRACTICE).clear();
    if MOUSE_SUSPENDED.swap(false, Ordering::SeqCst) {
        apply_mouse();
    }
}

#[tauri::command]
pub fn last_mic_used() -> String {
    lock(&LAST_MIC).clone()
}

fn apply(app: &AppHandle, b: &Bindings) {
    let gs = app.global_shortcut();
    let _ = gs.unregister_all();
    if QUIET.load(Ordering::SeqCst) {
        apply_mouse();
        return;
    }
    let mut seen = std::collections::HashSet::new();
    let mut failed = Vec::new();
    for kb in &b.keys {
        // One combo bound to two features fires the first, as before.
        if !seen.insert(kb.shortcut.to_lowercase()) {
            continue;
        }
        let action = kb.action.clone();
        let res = gs.on_shortcut(kb.shortcut.as_str(), move |app, _sc, ev| {
            let pressed = ev.state == ShortcutState::Pressed;
            if pressed {
                let mut last = lock(&LAST_KEY_PRESS);
                if last.as_ref().is_some_and(|(a, t)| *a == action && t.elapsed() < MOUSE_DEBOUNCE) {
                    return;
                }
                *last = Some((action.clone(), Instant::now()));
            }
            dispatch(app, &action, pressed);
        });
        if let Err(e) = res {
            crate::diag::log("shortcut", &format!("{} not registered: {e}", kb.action));
            failed.push(kb.action.clone());
        }
    }
    #[cfg(target_os = "macos")]
    crate::popup_keys::after_reset(app);
    if std::mem::replace(&mut *lock(&FAILED), failed.clone()) != failed {
        let _ = app.emit("shortcut-problems", ());
    }
    apply_mouse();
    if let Some(t) = &b.tray {
        crate::tray::restore_shortcuts(app, t.clone());
    }
}

/// Actions whose shortcut the system refused, nearly always because another program has it.
static FAILED: Mutex<Vec<String>> = Mutex::new(Vec::new());

#[derive(Serialize)]
pub struct ShortcutProblems {
    /// The actions (translate, popup, …) that have no working shortcut now.
    taken: Vec<String>,
    /// Linux on Wayland: shortcuts and pasting only reach X11 apps there.
    wayland: bool,
}

/// What is wrong with the shortcuts, for Settings to say. It used to be in the log only, and the
/// person was left with a key that did nothing.
#[tauri::command]
pub fn shortcut_problems() -> ShortcutProblems {
    let wayland = cfg!(target_os = "linux")
        && (std::env::var("XDG_SESSION_TYPE").is_ok_and(|t| t.eq_ignore_ascii_case("wayland")) || std::env::var_os("WAYLAND_DISPLAY").is_some());
    ShortcutProblems { taken: lock(&FAILED).clone(), wayland }
}

fn apply_mouse() {
    let keys = if MOUSE_SUSPENDED.load(Ordering::SeqCst) || QUIET.load(Ordering::SeqCst) {
        Vec::new()
    } else {
        lock(&BINDINGS).as_ref().map(|b| b.mouse.iter().map(|m| m.key).collect()).unwrap_or_default()
    };
    crate::mouse_hook::set_mouse_bindings(keys);
}

fn path(app: &AppHandle) -> Option<std::path::PathBuf> {
    app.path().app_data_dir().ok().map(|d| d.join(FILE))
}

fn read_saved(app: &AppHandle) -> Option<Bindings> {
    let text = std::fs::read_to_string(path(app)?).ok()?;
    serde_json::from_str(&text).ok()
}

fn save(app: &AppHandle, b: &Bindings) {
    let Some(p) = path(app) else { return };
    if let Some(dir) = p.parent() {
        let _ = std::fs::create_dir_all(dir);
    }
    if let Ok(text) = serde_json::to_string(b) {
        let tmp = p.with_extension("json.tmp");
        if std::fs::write(&tmp, text).is_ok() {
            let _ = std::fs::rename(&tmp, &p);
        }
    }
}

/// Settings checks for updates when it opens; this covers the days it stays closed, so the
/// menu-bar menu can offer a new version.
fn start_update_checks(app: AppHandle) {
    if crate::packaged::is_packaged() {
        return; // and the updater is not loaded (main.rs)
    }
    let _ = std::thread::Builder::new().name("update-check".into()).spawn(move || {
        std::thread::sleep(Duration::from_secs(90));
        // By the clock on the wall, looked at every few minutes: one long sleep stands still while a MacBook is
        // closed, so its six hours became days.
        let mut last: Option<(u64, bool)> = None;
        loop {
            let now = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map_or(0, |d| d.as_secs());
            if update_check_due(last, now) {
                last = Some((now, check_for_update(&app)));
            }
            std::thread::sleep(Duration::from_secs(5 * 60));
        }
    });
}

/// `last`: when it was last tried, and whether there was an answer. Without one (the network is not back yet when
/// the lid opens) it is tried again soon.
fn update_check_due(last: Option<(u64, bool)>, now: u64) -> bool {
    last.is_none_or(|(at, answered)| now < at || now - at >= if answered { 3 * 60 * 60 } else { 15 * 60 })
}

/// Said once for each version, outside the app: nobody opens the menu to look whether there is something new.
fn tell_of_update(app: &AppHandle, version: &str) {
    use tauri_plugin_notification::NotificationExt;
    static TOLD: Mutex<String> = Mutex::new(String::new());
    {
        let mut told = lock(&TOLD);
        if *told == version {
            return;
        }
        *told = version.into();
    }
    let (title, body) = if crate::tray::language() == "id" {
        (format!("VibeTranslate {version} sudah ada"), "Klik ikon VibeTranslate di dekat jam, lalu pilih update.")
    } else {
        (format!("VibeTranslate {version} is available"), "Click the VibeTranslate icon near the clock and choose the update.")
    };
    let shown = app.notification().builder().title(title).body(body).show();
    crate::diag::log("update", if shown.is_ok() { "told in a notification" } else { "the notification failed" });
}

/// Whether there was an answer (or none is wanted).
fn check_for_update(app: &AppHandle) -> bool {
    use tauri_plugin_updater::UpdaterExt;
    let (auto, skipped) = match lock(&BINDINGS).as_ref() {
        Some(b) => (b.auto_update, b.skipped_update.clone()),
        None => (true, String::new()),
    };
    // Settings in front: its own check runs (and shows the dialog). Open behind other windows it would not be seen.
    let looking = app.get_webview_window("settings").is_some_and(|w| w.is_visible().unwrap_or(false) && w.is_focused().unwrap_or(false));
    if !auto || looking {
        return true;
    }
    let found = tauri::async_runtime::block_on(async {
        let updater = app.updater().map_err(|e| e.to_string())?;
        updater.check().await.map_err(|e| e.to_string())
    });
    match found {
        Ok(Some(u)) if u.version != skipped => {
            crate::diag::log("update", &format!("available {} -> {} (background)", u.current_version, u.version));
            let _ = crate::tray::set_tray_update(app.clone(), Some(u.version.clone()));
            tell_of_update(app, &u.version);
            true
        }
        Ok(_) => true,
        Err(_) => {
            crate::diag::log("update", "background check failed");
            false
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn updates_are_looked_for_by_the_clock_on_the_wall() {
        let hour = 60 * 60;
        assert!(update_check_due(None, 5));
        assert!(!update_check_due(Some((1000, true)), 1000 + 2 * hour));
        assert!(update_check_due(Some((1000, true)), 1000 + 3 * hour)); // also when the lid was closed all that time
        assert!(!update_check_due(Some((1000, false)), 1000 + 10 * 60));
        assert!(update_check_due(Some((1000, false)), 1000 + 15 * 60)); // no network: soon again
        assert!(update_check_due(Some((1000, true)), 10)); // the clock was put back
    }

    // The shape App.tsx sends (utils/bindings.ts): camelCase, numbers for mouse keys.
    #[test]
    fn reads_what_the_frontend_sends() {
        let json = r#"{"keys":[{"shortcut":"CommandOrControl+Alt+T","action":"translate"}],
            "mouse":[{"key":33554452,"action":"voice"}],
            "tray":{"translate":"CommandOrControl+Alt+T"},"autoUpdate":false,"skippedUpdate":"1.0.90"}"#;
        let b: Bindings = serde_json::from_str(json).unwrap();
        assert_eq!(b.keys[0].action, "translate");
        assert_eq!(b.mouse[0].key, 33554452);
        assert!(!b.auto_update);
        assert_eq!(b.skipped_update, "1.0.90");
        // An older or partial file still loads, with checks on.
        let old: Bindings = serde_json::from_str("{}").unwrap();
        assert!(old.auto_update && old.keys.is_empty());
    }
}
