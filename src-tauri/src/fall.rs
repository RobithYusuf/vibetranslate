//! Nobody said anything, and who rode on the wave of the recording popup falls out of it (src/looks/tumble.ts).
//! Outside of the popup that is drawn in a window of its own: over the popup and a good deal further down, clear,
//! deaf to the mouse, and gone again after a second.
use std::sync::atomic::{AtomicU64, Ordering::SeqCst};

use tauri::{AppHandle, Manager};

const LABEL: &str = "fall";
/// So far below the popup it can be seen, in points.
const BELOW: f64 = 240.0;
static TURN: AtomicU64 = AtomicU64::new(0);

/// False: there is no such window here, and it falls inside the popup.
#[tauri::command]
pub async fn fall_open(app: AppHandle) -> Result<bool, String> {
    if cfg!(target_os = "linux") {
        return Ok(false);
    }
    let Some(popup) = app.get_webview_window("recording").filter(|w| w.is_visible().unwrap_or(false)) else { return Ok(false) };
    close(&app);
    let turn = TURN.fetch_add(1, SeqCst) + 1;
    crate::commands::build_fall(&app, LABEL, &popup, BELOW).map_err(|e| e.to_string())?;
    // Whatever becomes of its page: nothing stays over the screen.
    std::thread::spawn(move || {
        std::thread::sleep(std::time::Duration::from_secs(4));
        if TURN.load(SeqCst) == turn {
            close(&app);
        }
    });
    Ok(true)
}

#[tauri::command]
pub async fn fall_over(app: AppHandle) {
    close(&app);
}

fn close(app: &AppHandle) {
    if let Some(w) = app.get_webview_window(LABEL) {
        let _ = w.destroy();
        crate::diag::log("ui", "the window below the popup is gone");
    }
}
