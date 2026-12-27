//! The bird that lives on the screen (Settings › Appearance › Mascot; its page is src/mascot/Mascot.tsx).
//!
//! Off by default: then there is no window, no page and no thread. Its window is a clear square around the
//! bird, a good deal larger than the bird, for what it does with itself. Everything but the bird lets the
//! mouse through to what lies under it, so somebody has to look where the mouse is: `watch`, below. It never
//! takes the keyboard, and it goes away while something fills the whole screen.
//!
//! macOS and Windows. A Linux desktop decides itself where a window is.
use std::sync::atomic::{AtomicU64, Ordering::SeqCst};
use std::sync::Mutex;
use std::time::{Duration, Instant};

use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Emitter, Manager, WebviewWindow};

use crate::commands::{cursor_in_space, Rect};

pub const LABEL: &str = "mascot";
const FILE: &str = "mascot.json";

/// Kept in a file of its own: it is needed at the start, when no page is open to say it.
#[derive(Serialize, Deserialize, Default, Clone, Copy)]
#[serde(default, rename_all = "camelCase")]
pub struct Kept {
    on: bool,
    /// The one-coloured picture in the menu bar instead of the bird.
    plain_icon: bool,
}

fn file(app: &AppHandle) -> Option<std::path::PathBuf> {
    app.path().app_data_dir().ok().map(|d| d.join(FILE))
}

pub fn kept(app: &AppHandle) -> Kept {
    file(app).and_then(|f| std::fs::read(f).ok()).and_then(|b| serde_json::from_slice(&b).ok()).unwrap_or_default()
}

pub fn plain_icon(app: &AppHandle) -> bool {
    kept(app).plain_icon
}

fn keep(app: &AppHandle, change: impl FnOnce(&mut Kept)) {
    let mut k = kept(app);
    change(&mut k);
    if let (Some(f), Ok(b)) = (file(app), serde_json::to_vec(&k)) {
        if let Some(dir) = f.parent() {
            let _ = std::fs::create_dir_all(dir);
        }
        if let Err(e) = std::fs::write(f, b) {
            crate::diag::log("mascot", &format!("not kept: {e}"));
        }
    }
}

pub const fn supported() -> bool {
    cfg!(any(target_os = "macos", target_os = "windows"))
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct State {
    supported: bool,
    /// The language of the app, for the names of its buttons.
    lang: String,
    #[serde(flatten)]
    kept: Kept,
}

#[tauri::command]
pub fn mascot_state(app: AppHandle) -> State {
    State { supported: supported(), lang: crate::tray::language(), kept: kept(&app) }
}

/// Switched on or off, in Settings or in the menu of the tray.
#[tauri::command]
pub async fn mascot_set(app: AppHandle, on: bool) {
    keep(&app, |k| k.on = on);
    if on { open(&app) } else { close(&app) }
    crate::tray::refresh(&app);
    let _ = app.emit("mascot-on", on);
}

#[tauri::command]
pub async fn mascot_plain_icon(app: AppHandle, plain: bool) {
    keep(&app, |k| k.plain_icon = plain);
    crate::tray::show_icon(&app, plain);
}

/// At the start of the app.
pub fn init(app: &AppHandle) {
    if supported() && kept(app).on {
        open(app);
    }
}

pub fn is_on(app: &AppHandle) -> bool {
    supported() && kept(app).on
}

fn close(app: &AppHandle) {
    WATCH.fetch_add(1, SeqCst);
    if let Some(w) = app.get_webview_window(LABEL) {
        let _ = w.destroy();
        crate::diag::log("mascot", "closed");
    }
}

fn open(app: &AppHandle) {
    if !supported() || app.get_webview_window(LABEL).is_some() {
        return;
    }
    let app = app.clone();
    tauri::async_runtime::spawn(async move {
        match crate::commands::build_mascot(&app, LABEL) {
            Ok(w) => {
                let turn = WATCH.fetch_add(1, SeqCst) + 1;
                *lock(&PLACE) = None;
                lock(&TOUCH).clear();
                *lock(&GRAB) = None;
                crate::diag::log("mascot", "open");
                let _ = std::thread::Builder::new().name("mascot".into()).spawn(move || watch(&app, &w, turn));
            }
            Err(e) => crate::diag::log("mascot", &format!("window: {e}")),
        }
    });
}

fn lock<T>(m: &Mutex<T>) -> std::sync::MutexGuard<'_, T> {
    m.lock().unwrap_or_else(|e| e.into_inner())
}

/// Every window has a number; its watch ends with the next one.
static WATCH: AtomicU64 = AtomicU64::new(0);
/// Where the window is, in the space of `cursor_in_space` (points on a Mac, pixels on Windows), and how many of
/// those make a point of the page. Nothing but this file moves it.
static PLACE: Mutex<Option<Place>> = Mutex::new(None);
/// The parts of the page that take the mouse: x, y, width, height, in its points.
static TOUCH: Mutex<Vec<[f64; 4]>> = Mutex::new(Vec::new());
/// It is held: where in the window the mouse has it, and where it is to have it (page points).
static GRAB: Mutex<Option<Grab>> = Mutex::new(None);

#[derive(Clone, Copy)]
struct Place {
    x: f64,
    y: f64,
    side: f64,
    scale: f64,
    /// What of the screen is free: without the menu bar, the Dock and the taskbar.
    free: Rect,
}

#[derive(Clone, Copy)]
struct Grab {
    at: (f64, f64),
    to: (f64, f64),
}

/// Where the window stands, for the page.
#[derive(Serialize, Clone, Copy)]
pub struct Spot {
    /// Its middle, to be put back there the next time.
    at: (f64, f64),
    /// From its middle to the edges of the free part of the screen, in points of the page.
    left: f64,
    top: f64,
    right: f64,
    bottom: f64,
    /// Where the mouse has it, while it is held.
    grab: Option<(f64, f64)>,
}

impl Place {
    fn spot(&self) -> Spot {
        let half = self.side * self.scale / 2.0;
        let (cx, cy, f) = (self.x + half, self.y + half, self.free);
        let far = |v: f64| v / self.scale;
        Spot { at: (cx, cy), left: far(cx - f.x), top: far(cy - f.y), right: far(f.x + f.w - cx), bottom: far(f.y + f.h - cy), grab: lock(&GRAB).map(|g| g.at) }
    }
}

/// The page is drawn, or its bird has another size: a window of `side` points around `at`. Without a place, or with
/// one that is on no screen any more, at the right edge of the first screen: `None` in the answer's second part says so.
#[tauri::command]
pub async fn mascot_place(app: AppHandle, side: f64, at: Option<(f64, f64)>) -> Result<(Spot, bool), String> {
    let w = app.get_webview_window(LABEL).ok_or("closed")?;
    let side = side.clamp(160.0, 640.0);
    let screens = crate::commands::free_screens(&w);
    let on = at.and_then(|(x, y)| screens.iter().find(|s| s.0.contains(x, y)).map(|s| ((x, y), *s)));
    let ((cx, cy), (free, scale)) = match on {
        Some(found) => found,
        None => {
            let first = screens.first().copied().ok_or("no screen")?;
            let f = first.0;
            ((f.x + f.w - 60.0 * first.1, f.y + f.h * 0.62), first)
        }
    };
    let half = side * scale / 2.0;
    let place = Place { x: cx - half, y: cy - half, side, scale, free };
    crate::commands::show_mascot(&app, &w, side, place.x, place.y)?;
    *lock(&PLACE) = Some(place);
    SHOWN_ANEW.store(true, SeqCst);
    Ok((place.spot(), on.is_some()))
}

/// Shown again: the system may have forgotten that it lets the mouse through.
static SHOWN_ANEW: std::sync::atomic::AtomicBool = std::sync::atomic::AtomicBool::new(false);

#[tauri::command]
pub fn mascot_touch(parts: Vec<[f64; 4]>) {
    *lock(&TOUCH) = parts.into_iter().take(8).collect();
}

/// The bird was taken at `at`; on the way its window comes to lie so that the mouse has it at `to`.
#[tauri::command]
pub fn mascot_grab(at: (f64, f64), to: (f64, f64)) {
    *lock(&GRAB) = Some(Grab { at, to });
}

#[tauri::command]
pub fn mascot_drop() -> Option<Spot> {
    let spot = lock(&PLACE).map(|p| p.spot());
    *lock(&GRAB) = None;
    spot
}

/// What its buttons and its menu do.
#[tauri::command]
pub async fn mascot_do(app: AppHandle, what: String) {
    match what.as_str() {
        "open" => crate::commands::toggle_settings(&app),
        "menu" => {
            if let Some(w) = app.get_webview_window(LABEL) {
                let handle = app.clone();
                let _ = app.run_on_main_thread(move || crate::tray::popup(&handle, &w));
            }
        }
        "voiceOriginal" | "subtitles" | "screenText" => crate::brain::press(&app, &what),
        _ => {}
    }
}

/// Looks where the mouse is, for as long as this window is there. 20 times a second beside the bird, 8 when the mouse is
/// far away, and all the time while somebody carries it.
fn watch(app: &AppHandle, window: &WebviewWindow, turn: u64) {
    let (mut through, mut away, mut near) = (None::<bool>, false, false);
    let (mut said, mut told, mut looked) = ((f64::NAN, f64::NAN, false), Instant::now(), Instant::now());
    let mut carried_since: Option<Instant> = None;
    let mut asked = Instant::now();
    loop {
        let held = lock(&GRAB).is_some();
        std::thread::sleep(Duration::from_millis(if held { 8 } else if near { 50 } else { 125 }));
        if WATCH.load(SeqCst) != turn || app.get_webview_window(LABEL).is_none() {
            return;
        }
        if lock(&PLACE).is_none() {
            continue;
        }
        if looked.elapsed() > Duration::from_millis(1000) {
            looked = Instant::now();
            let full = crate::commands::screen_is_full(app);
            if full != away {
                away = full;
                let _ = app.emit_to(LABEL, "mascot-away", away);
                crate::commands::hide_mascot(app, window, away);
                through = None;
            }
        }
        if away {
            continue;
        }
        if SHOWN_ANEW.swap(false, SeqCst) {
            through = None;
        }
        let Some((cx, cy)) = cursor_in_space(window) else { continue };
        if held {
            let since = *carried_since.get_or_insert_with(Instant::now);
            // The page did not hear that it was let go.
            if !crate::commands::button_is_down() && since.elapsed() > Duration::from_millis(300) {
                *lock(&GRAB) = None;
                let _ = app.emit_to(LABEL, "mascot-dropped", lock(&PLACE).map(|p| p.spot()));
                continue;
            }
            carry(window, (cx, cy), &mut asked);
            if told.elapsed() > Duration::from_millis(16) {
                told = Instant::now();
                let _ = app.emit_to(LABEL, "mascot-moved", lock(&PLACE).map(|p| p.spot()));
            }
            continue;
        }
        carried_since = None;
        let Some(p) = *lock(&PLACE) else { continue };
        let (x, y) = ((cx - p.x) / p.scale, (cy - p.y) / p.scale);
        let on = lock(&TOUCH).iter().any(|r| x >= r[0] && y >= r[1] && x < r[0] + r[2] && y < r[1] + r[3]);
        near = x > -p.side && y > -p.side && x < 2.0 * p.side && y < 2.0 * p.side;
        if through != Some(!on) {
            through = Some(!on);
            crate::commands::clicks_through(window, !on);
        }
        // It looks after the mouse, from anywhere on the screen.
        if (x - said.0).abs() + (y - said.1).abs() > if near { 2.0 } else { 40.0 } || said.0.is_nan() || on != said.2 {
            said = (x, y, on);
            let _ = app.emit_to(LABEL, "mascot-mouse", said);
        }
    }
}

/// One step after the mouse. The window slides under it bit by bit until the bird is in its middle: in one go it would
/// jump, because the page and the window are never drawn in the same moment.
fn carry(window: &WebviewWindow, (cx, cy): (f64, f64), asked: &mut Instant) {
    let Some(at) = lock(&GRAB).as_mut().map(|g| {
        g.at = (g.at.0 + (g.to.0 - g.at.0) * 0.06, g.at.1 + (g.to.1 - g.at.1) * 0.06);
        g.at
    }) else {
        return;
    };
    let mut place = lock(&PLACE);
    let Some(p) = place.as_mut() else { return };
    // On another screen it has that one's edges, and on Windows perhaps its size of a point.
    // (Asked now and then: it is also outside when it is over the menu bar.)
    if !p.free.contains(cx, cy) && asked.elapsed() > Duration::from_millis(150) {
        *asked = Instant::now();
        if let Some((free, scale)) = crate::commands::free_screens(window).into_iter().find(|s| s.0.contains(cx, cy)) {
            (p.free, p.scale) = (free, scale);
        }
    }
    (p.x, p.y) = (cx - at.0 * p.scale, cy - at.1 * p.scale);
    let (x, y) = (p.x, p.y);
    drop(place);
    crate::commands::set_window_pos(window, x, y);
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn it_knows_how_far_the_edges_are() {
        let free = Rect { x: 0.0, y: 30.0, w: 1440.0, h: 800.0 };
        let s = Place { x: 1100.0, y: 200.0, side: 300.0, scale: 1.0, free }.spot();
        assert_eq!((s.at, s.left, s.top, s.right, s.bottom), ((1250.0, 350.0), 1250.0, 320.0, 190.0, 480.0));
        // Windows at 150 %: the page counts in larger points.
        let s = Place { x: 0.0, y: 0.0, side: 200.0, scale: 1.5, free: Rect { x: 0.0, y: 0.0, w: 3000.0, h: 1500.0 } }.spot();
        assert_eq!((s.at, s.left, s.right), ((150.0, 150.0), 100.0, 1900.0));
    }

    #[test]
    fn a_file_of_another_version_is_no_problem() {
        let k: Kept = serde_json::from_str(r#"{"on":true,"later":1}"#).unwrap();
        assert!(k.on && !k.plain_icon);
    }
}
