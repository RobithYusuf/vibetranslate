use super::{active_monitor, tokio_sleep_ms, RecordingLayout};
use std::collections::BTreeSet;
use std::sync::Mutex;
use tauri::{AppHandle, Manager, WebviewWindow, WebviewWindowBuilder};

/// The empty middle between the two wings, and the height: as on a Mac without a camera notch.
const MIDDLE: f64 = 180.0;
const HEIGHT: f64 = 34.0;

/// The windows that are (to be) built see-through.
static CLEAR: Mutex<BTreeSet<&'static str>> = Mutex::new(BTreeSet::new());

pub fn is_clear(label: &str) -> bool {
    CLEAR.lock().unwrap_or_else(|e| e.into_inner()).contains(label)
}

/// A window is see-through from its creation or never. So the pill keeps the solid window it
/// always had, and the window is built again when the position changes to or from the notch.
pub async fn fit(app: &AppHandle, label: &'static str, notch: bool) {
    {
        let mut clear = CLEAR.lock().unwrap_or_else(|e| e.into_inner());
        let changed = if notch { clear.insert(label) } else { clear.remove(label) };
        if !changed {
            return;
        }
    }
    let Some(old) = app.get_webview_window(label) else { return };
    let _ = old.destroy();
    // Its name is free once the main thread has let go of it.
    for _ in 0..100 {
        if app.get_webview_window(label).is_none() {
            return;
        }
        tokio_sleep_ms(10).await;
    }
    crate::diag::log("ui", &format!("{label} window did not close for the notch"));
}

pub fn shape<'a>(
    builder: WebviewWindowBuilder<'a, tauri::Wry, AppHandle>,
    label: &str,
) -> WebviewWindowBuilder<'a, tauri::Wry, AppHandle> {
    if is_clear(label) { clear(builder) } else { builder }
}

pub fn clear<'a>(builder: WebviewWindowBuilder<'a, tauri::Wry, AppHandle>) -> WebviewWindowBuilder<'a, tauri::Wry, AppHandle> {
    // The page is see-through from its very first frame: its own background, there before
    // anything is drawn, showed as a white box for a moment, longer on a busy computer.
    builder.transparent(true).no_redirection_bitmap(true).shadow(false).initialization_script(
            "{ const s = new CSSStyleSheet(); s.replaceSync('html, body { background: transparent !important }'); document.adoptedStyleSheets = [s]; }",
    )
}

/// Nothing of the system's own around it: no round corners, no hairline, no opening animation
/// (the shape has its own). Windows 10 knows only the last one and says no to the others.
pub fn undress(window: &WebviewWindow) {
    use windows::Win32::Foundation::HWND;
    use windows::Win32::Graphics::Dwm::{
        DwmSetWindowAttribute, DWMWA_BORDER_COLOR, DWMWA_TRANSITIONS_FORCEDISABLED, DWMWA_WINDOW_CORNER_PREFERENCE, DWMWCP_DONOTROUND,
    };
    const NO_COLOR: u32 = 0xFFFF_FFFE; // DWMWA_COLOR_NONE
    let Ok(h) = window.hwnd() else { return };
    for (what, value) in [
        (DWMWA_WINDOW_CORNER_PREFERENCE, DWMWCP_DONOTROUND.0 as u32),
        (DWMWA_BORDER_COLOR, NO_COLOR),
        (DWMWA_TRANSITIONS_FORCEDISABLED, 1),
    ] {
        unsafe {
            let _ = DwmSetWindowAttribute(HWND(h.0 as *mut std::ffi::c_void), what, &value as *const u32 as *const std::ffi::c_void, 4);
        }
    }
}

/// At the top edge of the screen being worked on (under a taskbar that sits up there).
/// `panel`: how much it reaches below its bar.
pub fn place(window: &WebviewWindow, wing: f64, panel: f64, movable: bool) -> Option<RecordingLayout> {
    let monitor = active_monitor(window)?;
    let scale = monitor.scale_factor().max(0.5);
    let area = monitor.work_area();
    let w = ((MIDDLE + 2.0 * wing) * scale).round();
    let x = area.position.x + ((area.size.width as f64 - w) / 2.0).round() as i32;
    let at = tauri::Position::Physical(tauri::PhysicalPosition { x, y: area.position.y });
    // Placed twice: arriving on a screen with another scale, Windows resizes the window.
    let _ = window.set_position(at);
    let _ = window.set_size(tauri::Size::Physical(tauri::PhysicalSize { width: w as u32, height: ((HEIGHT + panel) * scale).round() as u32 }));
    let _ = window.set_position(at);
    Some(RecordingLayout { notch: true, notch_width: MIDDLE, notch_height: HEIGHT, wing, drawn: true, big: panel > 0.0, medium: super::recording_size() == super::PopupSize::Medium, movable, panel, talk: false, step: 0 })
}
