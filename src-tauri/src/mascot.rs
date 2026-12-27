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
    /// How many units of `at` make a point of the page.
    scale: f64,
}

impl Place {
    fn spot(&self) -> Spot {
        let half = self.side * self.scale / 2.0;
        let (cx, cy, f) = (self.x + half, self.y + half, self.free);
        let far = |v: f64| v / self.scale;
        Spot { at: (cx, cy), left: far(cx - f.x), top: far(cy - f.y), right: far(f.x + f.w - cx), bottom: far(f.y + f.h - cy), grab: lock(&GRAB).map(|g| g.at), scale: self.scale }
    }

    /// As near to here as the window lies wholly on the free part of its screen. A window that lies on two screens is
    /// put somewhere else by macOS a moment later, and does not go back however often it is told to (seen on
    /// 2026-12-27 with a Mac and two displays: 13 of 326 throws; wholly on one screen none of 421).
    fn inside(&self) -> (f64, f64) {
        let (long, f) = (self.side * self.scale, self.free);
        let fit = |v: f64, from: f64, room: f64| if room <= long { from + (room - long) / 2.0 } else { v.clamp(from, from + room - long) };
        (fit(self.x, f.x, f.w), fit(self.y, f.y, f.h))
    }
}

/// The screen a point is on, its menu bar included, or the nearest one: its free part, and its size of a point.
fn screen_of(screens: &[(Rect, f64, Rect)], (x, y): (f64, f64)) -> Option<(Rect, f64)> {
    let far = |r: &Rect| (r.x - x).max(x - r.x - r.w).max(0.0).hypot((r.y - y).max(y - r.y - r.h).max(0.0));
    screens.iter().min_by(|a, b| far(&a.2).total_cmp(&far(&b.2))).map(|s| (s.0, s.1))
}

/// The page is drawn, or its bird has another size: a window of `side` points around `at`, or as near to it as it lies on
/// one screen. Without a place, or with
/// one that is on no screen any more, at the right edge of the first screen: `None` in the answer's second part says so.
/// `here`: without a place, on the screen the mouse is on.
#[tauri::command]
pub async fn mascot_place(app: AppHandle, side: f64, at: Option<(f64, f64)>, here: Option<bool>) -> Result<(Spot, bool), String> {
    let w = app.get_webview_window(LABEL).ok_or("closed")?;
    let side = side.clamp(160.0, 640.0);
    let screens = crate::commands::free_screens(&w);
    let on = at.and_then(|(x, y)| screens.iter().find(|s| s.2.contains(x, y)).map(|s| ((x, y), (s.0, s.1))));
    let ((cx, cy), (free, scale)) = match on {
        Some(found) => found,
        None => {
            let mouse = if here == Some(true) { cursor_in_space(&w) } else { None };
            let first = mouse.and_then(|m| screen_of(&screens, m)).or_else(|| screens.first().map(|s| (s.0, s.1))).ok_or("no screen")?;
            let f = first.0;
            ((f.x + f.w - 60.0 * first.1, f.y + f.h * 0.62), first)
        }
    };
    let half = side * scale / 2.0;
    let mut place = Place { x: cx - half, y: cy - half, side, scale, free };
    (place.x, place.y) = place.inside();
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

/// Let go. It is on the screen the mouse is on: that may be another one than a moment ago.
#[tauri::command]
pub async fn mascot_drop(app: AppHandle) -> Option<Spot> {
    *lock(&GRAB) = None;
    let w = app.get_webview_window(LABEL)?;
    let mouse = cursor_in_space(&w);
    let screens = crate::commands::free_screens(&w);
    let mut place = lock(&PLACE);
    let p = place.as_mut()?;
    let half = p.side * p.scale / 2.0;
    if let Some((free, scale)) = screen_of(&screens, mouse.unwrap_or((p.x + half, p.y + half))) {
        (p.free, p.scale) = (free, scale);
    }
    Some(p.spot())
}

/// The page knows where it was let go: now its window may slide wholly onto that screen, under the bird.
#[tauri::command]
pub fn mascot_settle() {
    SETTLES.store(true, SeqCst);
}
static SETTLES: std::sync::atomic::AtomicBool = std::sync::atomic::AtomicBool::new(false);

/// Where are you? It comes to the edge of the screen the mouse is on, wherever it was (Settings › Appearance, and the
/// menu of the tray). Its window is made anew if something is wrong with it.
#[tauri::command]
pub async fn mascot_call(app: AppHandle) {
    call(&app);
}

pub fn call(app: &AppHandle) {
    let well = app.get_webview_window(LABEL).is_some_and(|w| w.is_visible().unwrap_or(false)) && lock(&PLACE).is_some();
    if well {
        let _ = app.emit_to(LABEL, "mascot-home", ());
    } else {
        close(app);
        CALLED.store(true, SeqCst);
        open(app);
    }
}

/// The page that is being made asks whether it was called.
static CALLED: std::sync::atomic::AtomicBool = std::sync::atomic::AtomicBool::new(false);
#[tauri::command]
pub fn mascot_called() -> bool {
    CALLED.swap(false, SeqCst)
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
    let (mut sliding, mut rests_since, mut checked) = (false, Instant::now(), Instant::now());
    loop {
        let held = lock(&GRAB).is_some();
        std::thread::sleep(Duration::from_millis(if held || sliding { 8 } else if near { 50 } else { 125 }));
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
        let Some((cx, cy)) = crate::commands::mouse_now(window) else { continue };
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
        if SETTLES.swap(false, SeqCst) {
            sliding = true;
        }
        if sliding {
            sliding = slide(app, window);
            rests_since = Instant::now();
            continue;
        }
        // Whether it really lies where we think: often after it was let go, then now and then. And whether its screen
        // is still there, and still as large: displays come and go, and are arranged anew.
        let every = if rests_since.elapsed() < Duration::from_secs(3) { 250 } else { 2000 };
        if checked.elapsed() > Duration::from_millis(every) {
            checked = Instant::now();
            sliding = !still_right(window);
            if sliding {
                continue;
            }
        }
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

/// One step towards lying wholly on one screen. The page is told each time, and keeps the bird where it is seen.
/// False: it is there.
fn slide(app: &AppHandle, window: &WebviewWindow) -> bool {
    let mut place = lock(&PLACE);
    let Some(p) = place.as_mut() else { return false };
    let (tx, ty) = p.inside();
    let (dx, dy) = (tx - p.x, ty - p.y);
    let there = dx.abs() < 1.0 && dy.abs() < 1.0;
    (p.x, p.y) = if there { (tx, ty) } else { (p.x + dx * 0.22, p.y + dy * 0.22) };
    let (x, y, spot) = (p.x, p.y, p.spot());
    drop(place);
    crate::commands::set_window_pos(window, x, y);
    let _ = app.emit_to(LABEL, "mascot-slid", spot);
    !there
}

/// False: its screen has changed, and it has to slide to where it can be seen.
fn still_right(window: &WebviewWindow) -> bool {
    let screens = crate::commands::free_screens(window);
    let mut place = lock(&PLACE);
    let (Some(p), false) = (place.as_mut(), screens.is_empty()) else { return true };
    if !screens.iter().any(|s| s.0 == p.free && s.1 == p.scale) {
        let half = p.side * p.scale / 2.0;
        if let Some((free, scale)) = screen_of(&screens, (p.x + half, p.y + half)) {
            (p.free, p.scale) = (free, scale);
            crate::diag::log("mascot", "the screens have changed");
            return false;
        }
    }
    let (x, y) = (p.x, p.y);
    drop(place);
    if let Some((rx, ry)) = crate::commands::corner_in_space(window) {
        if (rx - x).abs() > 2.0 || (ry - y).abs() > 2.0 {
            crate::diag::log("mascot", &format!("it lay {:.0},{:.0} beside its place", rx - x, ry - y));
            crate::commands::set_window_pos(window, x, y);
        }
    }
    true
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
        if let Some((free, scale, _)) = crate::commands::free_screens(window).into_iter().find(|s| s.2.contains(cx, cy)) {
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

    /// The Mac and the two displays of 2026-12-27.
    #[test]
    fn it_lies_on_one_screen_only() {
        let mac = Rect { x: 0.0, y: 33.0, w: 1728.0, h: 1017.0 };
        let right = Rect { x: 1728.0, y: -1003.0, w: 2560.0, h: 1440.0 };
        let above = Rect { x: -832.0, y: -1440.0, w: 2560.0, h: 1440.0 };
        let all = [(mac, 1.0, Rect { x: 0.0, y: 0.0, w: 1728.0, h: 1117.0 }), (right, 1.0, right), (above, 1.0, above)];
        assert_eq!(screen_of(&all, (1815.0, 425.0)).unwrap().0, right);
        assert_eq!(screen_of(&all, (1600.0, 425.0)).unwrap().0, mac);
        assert_eq!(screen_of(&all, (1700.0, 15.0)).unwrap().0, mac, "over the menu bar");
        assert_eq!(screen_of(&all, (9000.0, -500.0)).unwrap().0, right, "a display that is gone");
        // Let go at the left edge of the right one, low down: over both others.
        let p = Place { x: 1687.0, y: 298.0, side: 256.0, scale: 1.0, free: right };
        assert_eq!(p.inside(), (1728.0, 181.0));
        assert_eq!(Place { x: 2000.0, y: -300.0, ..p }.inside(), (2000.0, -300.0), "wholly on it already");
        // Smaller than the window: in the middle.
        assert_eq!(Place { side: 640.0, free: Rect { x: 0.0, y: 0.0, w: 600.0, h: 900.0 }, x: 50.0, y: 20.0, scale: 1.0 }.inside(), (-20.0, 20.0));
    }

    #[test]
    fn a_file_of_another_version_is_no_problem() {
        let k: Kept = serde_json::from_str(r#"{"on":true,"later":1}"#).unwrap();
        assert!(k.on && !k.plain_icon);
    }
}
