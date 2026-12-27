use tauri::{AppHandle, Emitter, Manager, WebviewUrl, WebviewWindowBuilder};

#[cfg(target_os = "macos")]
use std::process::Command;

/// Actually leave the app. Settings > Quit used to call hide_settings_window, so choosing
/// Quit only closed the window: the app kept running in the tray, still holding Accessibility
/// and still answering global shortcuts. A user who picks Quit and later finds it alive
/// reasonably concludes it ignored them. Matches what the tray's Quit does.
/// Debug bridge for the overlay webviews. Their console.log goes nowhere visible in
/// `tauri dev` — the recording pill and transcript are separate windows with no devtools
/// attached in normal use — so voice bugs had to be diagnosed by inference. JS calls this
/// with one line; dlog prints it in debug builds and compiles to nothing in release.
#[tauri::command]
pub fn dev_log(msg: String) {
    crate::dlog!("[JS] {}", msg);
    let _ = msg; // dlog compiles away in release; keep the parameter used
}

#[tauri::command]
pub fn quit_app(app: AppHandle) {
    crate::sound_off::release_mute_if_held();
    // See the tray Quit handler: without this, Windows strands a ghost tray icon.
    app.cleanup_before_exit();
    std::process::exit(0);
}

/// Bring Settings to the front from anywhere: the tray icon, the tray menu, a Dock click
/// (RunEvent::Reopen) or the frontend.
///
/// Closing only hides it, and a minute later it is destroyed (SETTINGS_HIDDEN_AT), so it is
/// built here when it is gone. Showing it is not enough on macOS: an app that is not active gets its window ordered in BEHIND the app
/// the user is in, so the click looked like it did nothing ("sometimes it opens, sometimes
/// not"). Activate first, then show and focus, all on the main thread where AppKit expects it.
pub fn reveal_settings<R: tauri::Runtime>(app: &AppHandle<R>) {
    let handle = app.clone();
    let _ = app.run_on_main_thread(move || {
        #[cfg(target_os = "macos")]
        set_dock_icon(&handle, true);
        #[cfg(target_os = "macos")]
        activate_app();
        mark_hidden(&SETTINGS_HIDDEN_AT, false);
        if let Some(window) = handle.get_webview_window("settings") {
            let _ = window.unminimize();
            let _ = window.show();
            let _ = window.set_focus();
        } else {
            #[allow(unused_mut)]
            let mut builder = WebviewWindowBuilder::new(&handle, "settings", WebviewUrl::App("index.html".into()))
                // An update download keeps going with the window closed (hidden, until reaped).
                .background_throttling(tauri::utils::config::BackgroundThrottlingPolicy::Disabled)
                .title("VibeTranslate")
                // The whole first page, down to the languages; on a small screen what fits.
                .inner_size(1040.0, 820.0)
                .prevent_overflow_with_margin(tauri::LogicalSize::new(24.0, 24.0))
                .resizable(true)
                // The Files page takes dropped files itself; the page gets them, not a path.
                .disable_drag_drop_handler()
                // Below ~720px the settings grid collapses into overlapping columns.
                .min_inner_size(720.0, 480.0)
                .center()
                .focused(true);
            // macOS 26 look: no title bar strip; the window buttons sit inside the floating
            // sidebar's top row, and the page header is the drag area.
            #[cfg(target_os = "macos")]
            {
                builder = builder
                    .title_bar_style(tauri::TitleBarStyle::Overlay)
                    .hidden_title(true)
                    .traffic_light_position(tauri::LogicalPosition::new(22.0, 26.0));
            }
            // The page plays its opening once per run, not every time the window is rebuilt.
            if !SETTINGS_OPENED.swap(true, std::sync::atomic::Ordering::SeqCst) {
                builder = builder.initialization_script("window.__VT_FIRST_OPEN__ = true;");
            }
            let built = builder.build();
            // Windows lays a new window of an app that is not in front on top of the others, but leaves the
            // keyboard where it was: the window looked open, and was dead to the first key.
            #[cfg(target_os = "windows")]
            if let Ok(w) = &built {
                let _ = w.set_focus();
            }
            let _ = built;
        }
    });
}

/// A Settings window was built in this run of the app.
static SETTINGS_OPENED: std::sync::atomic::AtomicBool = std::sync::atomic::AtomicBool::new(false);

/// When Settings was last hidden (None while it is open). A minute later it is closed for good
/// (start_overlay_reaper): the window is rebuilt on the next open, and the app keeps no page
/// alive for it in between. Not while an update is downloading in it (SETTINGS_BUSY).
static SETTINGS_HIDDEN_AT: std::sync::Mutex<Option<std::time::Instant>> = std::sync::Mutex::new(None);
const SETTINGS_IDLE: std::time::Duration = std::time::Duration::from_secs(60);
static SETTINGS_BUSY: std::sync::atomic::AtomicBool = std::sync::atomic::AtomicBool::new(false);

/// Settings is downloading or installing an update: keep it, hidden or not.
#[tauri::command]
pub fn settings_busy(busy: bool) {
    SETTINGS_BUSY.store(busy, std::sync::atomic::Ordering::SeqCst);
}

/// The menu-bar menu's "Check for Updates…": Settings runs the check. A Settings window built
/// just now has no listener yet, so the request waits for it (take_update_check).
static UPDATE_CHECK_PENDING: std::sync::atomic::AtomicBool = std::sync::atomic::AtomicBool::new(false);

pub fn request_update_check<R: tauri::Runtime>(app: &AppHandle<R>) {
    if app.get_webview_window("settings").is_some() {
        let _ = app.emit("check-updates", ());
    } else {
        UPDATE_CHECK_PENDING.store(true, std::sync::atomic::Ordering::SeqCst);
    }
    reveal_settings(app);
}

#[tauri::command]
pub fn take_update_check() -> bool {
    UPDATE_CHECK_PENDING.swap(false, std::sync::atomic::Ordering::SeqCst)
}

#[tauri::command]
pub async fn show_settings_window(app: AppHandle) -> Result<(), String> {
    reveal_settings(&app);
    Ok(())
}

#[tauri::command]
pub async fn hide_settings_window(app: AppHandle) -> Result<(), String> {
    conceal_settings(&app);
    Ok(())
}

/// Hide Settings, and on macOS take the app out of the Dock with it.
///
/// VibeTranslate lives in the menu bar; the Dock icon only makes sense while its window is
/// open. Hiding the window (close button, Hide Window, Cmd+H) used to leave the icon sitting in
/// the Dock with nothing behind it. Opening Settings again (tray, Dock-less relaunch) brings
/// the icon back: see reveal_settings.
pub fn conceal_settings<R: tauri::Runtime>(app: &AppHandle<R>) {
    let handle = app.clone();
    let _ = app.run_on_main_thread(move || {
        if let Some(window) = handle.get_webview_window("settings") {
            let _ = window.hide();
            mark_hidden(&SETTINGS_HIDDEN_AT, true);
        }
        #[cfg(target_os = "macos")]
        set_dock_icon(&handle, false);
    });
}

/// Regular = Dock icon and app menu; Accessory = menu bar only (still activates, still shows
/// the overlays and popups).
#[cfg(target_os = "macos")]
pub fn set_dock_icon<R: tauri::Runtime>(app: &AppHandle<R>, visible: bool) {
    let policy = if visible { tauri::ActivationPolicy::Regular } else { tauri::ActivationPolicy::Accessory };
    let _ = app.set_activation_policy(policy);
}

/// The app menu's "Hide VibeTranslate" (Cmd+H) hides the whole app, not just Settings, and the
/// Dock icon stayed. Treat it as hiding Settings: conceal it, then unhide the app without
/// activating it, so the app is never left in AppKit's hidden state (a hidden app's overlays
/// would not show on the next shortcut).
#[cfg(target_os = "macos")]
pub fn watch_app_hide<R: tauri::Runtime>(app: &AppHandle<R>) {
    use block::ConcreteBlock;
    use cocoa::base::{id, nil};
    use cocoa::foundation::NSString;
    use objc::{class, msg_send, sel, sel_impl};
    let handle = app.clone();
    let block = ConcreteBlock::new(move |_note: id| {
        if let Some(window) = handle.get_webview_window("settings") {
            let _ = window.hide();
            mark_hidden(&SETTINGS_HIDDEN_AT, true);
        }
        set_dock_icon(&handle, false);
        unsafe {
            let ns_app: id = msg_send![class!(NSApplication), sharedApplication];
            let _: () = msg_send![ns_app, unhideWithoutActivation];
        }
    })
    .copy();
    unsafe {
        let center: id = msg_send![class!(NSNotificationCenter), defaultCenter];
        let name = NSString::alloc(nil).init_str("NSApplicationDidHideNotification");
        let queue: id = msg_send![class!(NSOperationQueue), mainQueue];
        let _: id = msg_send![center, addObserverForName: name object: nil queue: queue usingBlock: &*block];
    }
    // The observer lives as long as the app.
    std::mem::forget(block);
}

/// What the popup shows. Its page asks for this once it is ready: as an event alone, sent a third
/// and half a second after the window was built, a page that loaded slower than that (a busy
/// computer) never got it and said "Translating…" for good.
static POPUP_RESULT: std::sync::Mutex<Option<serde_json::Value>> = std::sync::Mutex::new(None);

#[tauri::command]
pub fn popup_result() -> Option<serde_json::Value> {
    POPUP_RESULT.lock().unwrap_or_else(|e| e.into_inner()).clone()
}

/// Room for a few paragraphs without scrolling, and still whole on a small laptop whose display
/// is scaled up (768 px at 125 % leaves about 570 above the taskbar).
fn popup_height(app: &AppHandle) -> f64 {
    let lowest = app
        .available_monitors()
        .unwrap_or_default()
        .iter()
        .map(|m| m.size().height as f64 / m.scale_factor().max(0.5))
        .fold(f64::INFINITY, f64::min);
    (lowest - 130.0).clamp(400.0, POPUP_TALLEST)
}

const POPUP_W: f64 = 560.0;
const POPUP_TALLEST: f64 = 620.0;
/// The bar, one line and the buttons.
const POPUP_LOWEST: f64 = 170.0;

/// About as tall as what it will show, for its first frame. The page measures it and says so
/// (popup_fit); without this a sentence began in a window made for a page.
fn popup_first_height(result: &serde_json::Value) -> f64 {
    let text = ["translated", "original"].iter().filter_map(|k| result[*k].as_str()).find(|t| !t.is_empty()).unwrap_or("");
    let lines: usize = text.lines().map(|l| l.chars().count() / 56 + 1).sum();
    let picture = if result["shot"].is_object() { 210.0 } else { 0.0 };
    165.0 + picture + lines.max(1) as f64 * 27.0
}

/// In the middle, with its top edge where the tallest one would have it: a short translation and a
/// long one begin at the same place, and it grows downwards while it is being read.
fn place_popup(app: &AppHandle, window: &tauri::WebviewWindow) {
    if let Some(monitor) = active_monitor(window) {
        let r = monitor_rect(&monitor);
        let (ww, _) = window_size_in_space(window);
        #[cfg(target_os = "macos")]
        let tallest = popup_height(app);
        #[cfg(not(target_os = "macos"))]
        let tallest = popup_height(app) * monitor.scale_factor();
        set_window_pos(window, r.x + ((r.w - ww) / 2.0).max(0.0), r.y + ((r.h - tallest) / 2.0).max(0.0));
    }
}

/// Make the popup as tall as its text, which the page measured. Its top edge stays; near the
/// bottom of the screen it moves up. Returns the height it has now (the page tells by it whether
/// the user changed the size, and then leaves it alone).
#[tauri::command]
pub async fn popup_fit(app: AppHandle, height: f64) -> Result<f64, String> {
    let window = app.get_webview_window("popup").ok_or("no popup")?;
    let height = height.clamp(POPUP_LOWEST, popup_height(&app)).round();
    #[cfg(target_os = "macos")]
    window
        .with_webview(move |webview| unsafe {
            use cocoa::base::{id, nil, YES};
            use cocoa::foundation::NSRect;
            use objc::{msg_send, sel, sel_impl};
            let ns = webview.ns_window() as id;
            if ns == nil {
                return;
            }
            // The page fills the whole window here: its bar is the title bar.
            let mut frame: NSRect = msg_send![ns, frame];
            frame.origin.y += frame.size.height - height;
            frame.size.height = height;
            let screen: id = msg_send![ns, screen];
            if screen != nil {
                let free: NSRect = msg_send![screen, visibleFrame];
                frame.origin.y = frame.origin.y.max(free.origin.y + 8.0).min(free.origin.y + free.size.height - height);
            }
            let _: () = msg_send![ns, setFrame: frame display: YES];
        })
        .map_err(|e| e.to_string())?;
    #[cfg(not(target_os = "macos"))]
    {
        let scale = window.scale_factor().unwrap_or(1.0).max(0.5);
        let width = window.inner_size().map(|s| s.width as f64 / scale).unwrap_or(POPUP_W);
        window.set_size(tauri::LogicalSize::new(width, height)).map_err(|e| e.to_string())?;
        if let (Ok(Some(m)), Ok(at)) = (window.current_monitor(), window.outer_position()) {
            let area = m.work_area();
            // The title bar comes on top of the page here.
            let whole = ((height + 40.0) * scale) as i32;
            let lowest = (area.position.y + area.size.height as i32 - whole).max(area.position.y);
            if at.y > lowest {
                let _ = window.set_position(tauri::PhysicalPosition::new(at.x, lowest));
            }
        }
    }
    Ok(height)
}

/// Show something else in the popup that is open: how far it is, the translation, or what went
/// wrong. False when it is not open (any more); it is never opened again by this.
#[tauri::command]
pub fn update_popup(app: AppHandle, result: serde_json::Value) -> bool {
    let mut shown = POPUP_RESULT.lock().unwrap_or_else(|e| e.into_inner());
    if shown.is_none() {
        return false;
    }
    *shown = Some(result.clone());
    drop(shown);
    let _ = app.emit_to("popup", "translation-result", result);
    true
}

/// "Replace the text": put `text` where the selection was that the popup translated, in the app
/// it was taken from. Returns what became of it, like simulate_paste.
#[tauri::command]
pub async fn paste_from_popup(app: AppHandle, text: String) -> Result<Option<String>, String> {
    // Written by a model: nothing in it may act instead of being shown.
    let text: String = text.replace("\r\n", "\n").chars().filter(|c| matches!(c, '\n' | '\t') || !c.is_control()).collect();
    if !crate::keyboard::aim_again() {
        return Err("Paste failed: no target".to_string());
    }
    if let Some(window) = app.get_webview_window("popup") {
        window.hide().map_err(|e| e.to_string())?;
        // Hiding is only asked for; this waits for the answer, so it is gone before the other app
        // is brought to the front.
        let _ = window.is_visible();
    }
    // Offered, so that it is known whether a text field took it (Linux cannot tell).
    #[cfg(any(target_os = "macos", target_os = "windows"))]
    let offered = crate::handover::offer_text(app.clone(), text.clone()).await;
    #[cfg(target_os = "linux")]
    let offered = false;
    if !offered {
        use tauri_plugin_clipboard_manager::ClipboardExt;
        app.clipboard().write_text(text).map_err(|e| e.to_string())?;
    }
    let landed = crate::keyboard::simulate_paste(app.clone()).await;
    crate::diag::log("ui", &format!("popup text put in place: {}", match &landed { Ok(None) => "yes", Ok(Some(how)) => how, Err(_) => "failed" }));
    // Not taken: the page shows it again and says so.
    if !matches!(&landed, Err(_)) && !matches!(&landed, Ok(Some(how)) if how == "untaken") {
        hide_popup(app).await?;
    }
    landed
}

#[tauri::command]
pub async fn show_popup(app: AppHandle, result: serde_json::Value) -> Result<(), String> {
    let first_height = popup_first_height(&result).clamp(POPUP_LOWEST, popup_height(&app));
    *POPUP_RESULT.lock().unwrap_or_else(|e| e.into_inner()) = Some(result.clone());
    // For a page that is already there; one still loading finds it with popup_result.
    let _ = app.emit_to("popup", "translation-result", result);
    // Popup mode ends here (no paste step follows) — release the target pin set at capture,
    // so the tracker resumes following the user instead of staying frozen for the full 60s.
    crate::keyboard::keep_aim();
    crate::keyboard::resume_tracker();
    mark_hidden(&POPUP_HIDDEN_AT, false);
    if let Some(window) = app.get_webview_window("popup") {
        // Follow the user across displays: if the popup sits on a DIFFERENT monitor than the one
        // the user is working on, bring it over (manual placement on the same display is kept).
        if let (Some(active), Ok(win_pos)) = (active_monitor(&window), window.outer_position()) {
            // Compare in the same coordinate space as monitor_rect (logical on macOS).
            let r = monitor_rect(&active);
            #[cfg(target_os = "macos")]
            let (wx, wy) = {
                let sc = window.scale_factor().unwrap_or(1.0).max(0.5);
                (win_pos.x as f64 / sc, win_pos.y as f64 / sc)
            };
            #[cfg(not(target_os = "macos"))]
            let (wx, wy) = (win_pos.x as f64, win_pos.y as f64);
            if !r.contains(wx, wy) {
                place_popup(&app, &window);
            }
        }
        #[cfg(target_os = "macos")]
        set_popup_spaces(&window);
        // Show WITHOUT focus. A focused popup is the root of the "jumps to the primary
        // monitor and copy fails" bug: the next translate hides the still-focused popup,
        // macOS hands key status to our main window (primary display), and the Cmd+C then
        // races an app-level refocus. The popup is click-driven (no keyboard handlers),
        // so it never needs focus — clicking a button focuses it on demand anyway.
        window.show().map_err(|e| e.to_string())?;
    } else {
        #[allow(unused_mut)]
        let mut builder = WebviewWindowBuilder::new(&app, "popup", WebviewUrl::App("index.html#/popup".into()))
            // WebKit freezes a hidden page after ~30 s by default (see keep_page_awake).
            .background_throttling(tauri::utils::config::BackgroundThrottlingPolicy::Disabled)
            .title("Translation")
            .inner_size(POPUP_W, first_height)
            .resizable(true)
            // Enough for a short paragraph plus the action buttons; anything narrower wraps
            // the buttons out of reach.
            .min_inner_size(360.0, POPUP_LOWEST)
            .decorations(true)
            .always_on_top(true)
            .focused(false)
            .accept_first_mouse(true)
            .center();
        // macOS: no separate grey title bar above the language bar. The bar IS the title bar
        // (draggable), with the window buttons centred in it.
        #[cfg(target_os = "macos")]
        {
            builder = builder
                .title_bar_style(tauri::TitleBarStyle::Overlay)
                .hidden_title(true)
                .traffic_light_position(tauri::LogicalPosition::new(16.0, 23.0));
        }

        let window = build_over_all(|| builder.build()).map_err(|e: tauri::Error| e.to_string())?;
        place_popup(&app, &window); // .center() targets the primary display
        #[cfg(not(target_os = "macos"))]
        dress_window(&window);
        #[cfg(target_os = "macos")]
        set_popup_spaces(&window);
        #[cfg(target_os = "macos")]
        keep_page_awake(&window);
    }
    Ok(())
}

/// Build one of our small windows without taking the user out of their app.
///
/// On macOS the web view library (wry) brings the whole app to the front whenever a page is
/// created, shown or not. Ours are built on demand, so the first shortcut after a few quiet
/// minutes took the focus away for a moment: enough to close a menu or an inline edit, and with
/// it the selected text. Settings, which the user opens, is built the ordinary way.
pub fn build_behind<T>(build: impl FnOnce() -> T) -> T {
    #[cfg(target_os = "macos")]
    {
        use std::sync::atomic::Ordering::SeqCst;
        static ONCE: std::sync::Once = std::sync::Once::new();
        ONCE.call_once(|| unsafe { stay_behind::install() });
        stay_behind::BUILDS.fetch_add(1, SeqCst);
        let built = build();
        stay_behind::BUILDS.fetch_sub(1, SeqCst);
        built
    }
    #[cfg(not(target_os = "macos"))]
    build()
}

/// The same for what lies over everything: the recording popup, its live text, "Translating…" and the
/// translation.
/// While Settings is open the app has a Dock icon, and then macOS keeps its ordinary windows out of
/// another app's full screen: the voice shortcut there took the user away from it (mac_panel.rs).
fn build_over_all<T>(build: impl FnOnce() -> T) -> T {
    #[cfg(target_os = "macos")]
    return build_behind(|| crate::mac_panel::built_as_panel(build));
    #[cfg(not(target_os = "macos"))]
    build_behind(build)
}

/// The one call wry makes for it (`activate`, before macOS 14 `activateIgnoringOtherApps:`) does
/// nothing while such a window is being built. Our own code uses the second one, so from macOS 14
/// on nothing else is held back.
#[cfg(target_os = "macos")]
mod stay_behind {
    use objc::runtime::{class_getInstanceMethod, method_getImplementation, method_setImplementation, Imp, Method, Object, Sel, BOOL};
    use objc::{class, sel, sel_impl};
    use std::sync::atomic::{AtomicUsize, Ordering::SeqCst};

    pub static BUILDS: AtomicUsize = AtomicUsize::new(0);
    static ORIGINAL: AtomicUsize = AtomicUsize::new(0);

    extern "C" fn activate(this: &Object, sel: Sel) {
        if BUILDS.load(SeqCst) == 0 {
            let original: extern "C" fn(&Object, Sel) = unsafe { std::mem::transmute(ORIGINAL.load(SeqCst)) };
            original(this, sel);
        }
    }

    extern "C" fn activate_ignoring(this: &Object, sel: Sel, others: BOOL) {
        if BUILDS.load(SeqCst) == 0 {
            let original: extern "C" fn(&Object, Sel, BOOL) = unsafe { std::mem::transmute(ORIGINAL.load(SeqCst)) };
            original(this, sel, others);
        }
    }

    pub unsafe fn install() {
        let app = class!(NSApplication);
        let newer = class_getInstanceMethod(app, sel!(activate));
        let (method, ours): (*const Method, Imp) = if !newer.is_null() {
            (newer, std::mem::transmute(activate as extern "C" fn(&Object, Sel)))
        } else {
            (
                class_getInstanceMethod(app, sel!(activateIgnoringOtherApps:)),
                std::mem::transmute(activate_ignoring as extern "C" fn(&Object, Sel, BOOL)),
            )
        };
        if method.is_null() {
            return;
        }
        ORIGINAL.store(method_getImplementation(method) as usize, SeqCst);
        method_setImplementation(method as *mut Method, ours);
    }
}

/// Keep a hidden page of ours at normal priority. About half a minute after a page is hidden
/// WebKit lets macOS nap its process, which drops it to background priority (4 instead of 47).
/// Unnoticeable on a quiet Mac; with the CPU full (a render, builds) such a page is served last:
/// measured 4 s to answer against 75 ms, so a shortcut opened the listening bar seconds late.
/// `background_throttling(Disabled)` only stops the freeze, not this: a page needs both. The pages are closed after a few idle minutes
/// anyway. Private WebKit setting, so it is only used where it exists.
#[cfg(target_os = "macos")]
pub fn keep_page_awake(window: &tauri::WebviewWindow) {
    use cocoa::base::{id, nil, BOOL, NO};
    use objc::{msg_send, sel, sel_impl};
    let _ = window.with_webview(|webview| unsafe {
        let wk = webview.inner() as id;
        if wk == nil {
            return;
        }
        let config: id = msg_send![wk, configuration];
        let prefs: id = msg_send![config, preferences];
        let known: BOOL = msg_send![prefs, respondsToSelector: sel!(_setPageVisibilityBasedProcessSuppressionEnabled:)];
        if known != NO {
            let _: () = msg_send![prefs, _setPageVisibilityBasedProcessSuppressionEnabled: NO];
        }
    });
}

// The popup is reused, and a normal macOS window belongs to the Space it was first shown on.
// Popup Translate on Desktop 3 then showed the result on Desktop 2, where the window had been
// created, and over a fullscreen app it never appeared at all. moveToActiveSpace brings it to
// the desktop the user is on; fullScreenAuxiliary lets it sit over a fullscreen app. Not
// canJoinAllSpaces like the overlays: this is an interactive window the user may leave open,
// and it should not follow them onto every desktop.
#[cfg(target_os = "macos")]
fn set_popup_spaces(window: &tauri::WebviewWindow) {
    use cocoa::base::id;
    use objc::{msg_send, sel, sel_impl};
    let _ = window.with_webview(|webview| unsafe {
        let ns_window = webview.ns_window() as id;
        let behavior: u64 = (1 << 1) | (1 << 8); // moveToActiveSpace | fullScreenAuxiliary
        let _: () = msg_send![ns_window, setCollectionBehavior: behavior];
    });
}

/// The latest screenshot, kept in the app cache while the popup shows its translation
/// (ocr.rs writes it, closing the popup removes it).
pub const SCREENSHOT_PREVIEW_FILE: &str = "last-screenshot.png";

#[tauri::command]
pub async fn hide_popup(app: AppHandle) -> Result<(), String> {
    *POPUP_RESULT.lock().unwrap_or_else(|e| e.into_inner()) = None;
    if let Some(window) = app.get_webview_window("popup") {
        window.hide().map_err(|e| e.to_string())?;
        mark_hidden(&POPUP_HIDDEN_AT, true);
        // Empty for the next one, which otherwise began with a glimpse of this one.
        let _ = app.emit_to("popup", "popup-closed", ());
    }
    // The screenshot shown beside a translation goes with it.
    if let Ok(dir) = app.path().app_cache_dir() {
        let _ = std::fs::remove_file(dir.join(SCREENSHOT_PREVIEW_FILE));
    }
    Ok(())
}

/// The popup's own close button: whatever it was still waiting for is not wanted any more.
pub fn popup_dismissed(app: &AppHandle) {
    let working = POPUP_RESULT.lock().unwrap_or_else(|e| e.into_inner()).as_ref().is_some_and(|r| matches!(r["stage"].as_str(), Some("reading" | "translating")));
    if working {
        let _ = app.emit("translation-cancel", ());
    }
    let app = app.clone();
    tauri::async_runtime::spawn(async move {
        let _ = hide_popup(app).await;
    });
}

#[tauri::command]
pub async fn show_loading(app: AppHandle, x: Option<f64>, y: Option<f64>, position: Option<String>, state: Option<serde_json::Value>) -> Result<(), String> {
    let position = position.unwrap_or_else(|| "center".into());
    let state = state.unwrap_or_else(|| serde_json::json!({ "status": "loading" }));
    keep_loading_state(&state);
    mark_hidden(&LOADING_HIDDEN_AT, false);
    #[cfg(target_os = "windows")]
    win_notch::fit(&app, "loading", position == "notch").await;
    if let Some(window) = app.get_webview_window("loading") {
        if let (Some(px), Some(py)) = (x, y) {
            let _ = window.set_position(tauri::Position::Physical(tauri::PhysicalPosition {
                x: px as i32,
                y: py as i32,
            }));
        } else {
            place_loading(&app, &window, &position);
        }
        let _ = window.set_always_on_top(true);
        // After it: on macOS it lowers the window to under the menu bar, where the indicator went
        // from its second showing on (out of sight altogether in the notch).
        #[cfg(target_os = "macos")]
        set_overlay_level(&window);
        appear(&app, &window, !loading_in_notch())?;
        #[cfg(target_os = "macos")]
        refresh_shadow(&window);
        // Resets its timer.
        let _ = app.emit_to("loading", "loading-show", state);
    } else {
        let base_builder = WebviewWindowBuilder::new(&app, "loading", WebviewUrl::App("index.html#/loading".into()))
            // WebKit freezes a hidden page after ~30 s by default (see keep_page_awake).
            .background_throttling(tauri::utils::config::BackgroundThrottlingPolicy::Disabled)
            .title("")
            .inner_size(LOADING_W, LOADING_H)
            .resizable(false)
            .decorations(false)
            .always_on_top(true)
            // Built hidden and shown once shaped: shown at once, its first frames were the
            // plain square window, before the rounding and the page's own fill arrived.
            .visible(false)
            // Never take focus: a focusable loading window ACTIVATES the app when shown, which
            // also raises the main settings window — the user only wants the indicator.
            .focused(false)
            .skip_taskbar(true);

        #[cfg(target_os = "macos")]
        let base_builder = base_builder.visible_on_all_workspaces(true);
        // Elsewhere showing a window makes it the active one, whatever focused(false) says: that
        // closed the menu or the inline edit the text came from. Its button still takes clicks.
        #[cfg(not(target_os = "macos"))]
        let base_builder = base_builder.focusable(false);
        #[cfg(target_os = "linux")]
        let base_builder = fixed_size(base_builder, LOADING_W, LOADING_H);
        #[cfg(target_os = "windows")]
        let base_builder = win_notch::shape(base_builder, "loading");

        let builder = if let (Some(px), Some(py)) = (x, y) {
            base_builder.position(px, py)
        } else {
            base_builder.center()
        };

        let window = build_over_all(|| builder.build()).map_err(|e: tauri::Error| e.to_string())?;
        #[cfg(not(target_os = "macos"))]
        dress_window(&window);
        // Same non-activating float treatment as the recording overlay.
        #[cfg(target_os = "macos")]
        set_overlay_level(&window);
        #[cfg(target_os = "macos")]
        round_hud_window(&window, LOADING_RADIUS);
        #[cfg(target_os = "macos")]
        crate::mac_pointer::watch(&window);
        #[cfg(target_os = "macos")]
        see_through_page(&window);
        #[cfg(target_os = "macos")]
        keep_page_awake(&window);
        if x.is_none() || y.is_none() {
            place_loading(&app, &window, &position);
        }
        // A beat for the page to paint its fill, then show (the timer starts on mount). Unless it
        // was hidden again already: a translation that failed at once left it on screen for good.
        let n = next_fade("loading");
        let w = window.clone();
        tauri::async_runtime::spawn(async move {
            tokio_sleep_ms(90).await;
            if !is_latest_fade("loading", n) {
                return;
            }
            let _ = appear(&app, &w, !loading_in_notch());
            #[cfg(target_os = "macos")]
            refresh_shadow(&w);
        });
    }
    Ok(())
}

async fn tokio_sleep_ms(ms: u64) {
    let _ = tauri::async_runtime::spawn_blocking(move || std::thread::sleep(std::time::Duration::from_millis(ms))).await;
}

/// Recompute the window's shadow from what it shows now, and again once the page has painted
/// its next frames: a shadow taken from a frame that was not drawn yet left a light line
/// along the top of the indicator for its first moments.
#[cfg(target_os = "macos")]
fn refresh_shadow(window: &tauri::WebviewWindow) {
    use cocoa::base::{id, nil};
    use objc::{msg_send, sel, sel_impl};
    let invalidate = |w: &tauri::WebviewWindow| {
        let _ = w.with_webview(|webview| unsafe {
            let ns: id = webview.ns_window() as id;
            if ns != nil {
                let _: () = msg_send![ns, invalidateShadow];
            }
        });
    };
    invalidate(window);
    let w = window.clone();
    tauri::async_runtime::spawn(async move {
        for ms in [60u64, 250] {
            tokio_sleep_ms(ms).await;
            invalidate(&w);
        }
    });
}

/// Room beside the notch for the translating indicator: the mark on the left, the status,
/// its time and the cancel button on the right.
#[cfg_attr(target_os = "linux", allow(dead_code))]
const LOADING_WING: f64 = 150.0;
static LOADING_LAYOUT: std::sync::Mutex<RecordingLayout> = std::sync::Mutex::new(PILL_LAYOUT);
static LOADING_IN_NOTCH: std::sync::atomic::AtomicBool = std::sync::atomic::AtomicBool::new(false);
#[cfg(target_os = "macos")]
static LOADING_FRAME: std::sync::Mutex<Option<(f64, f64, f64, f64, f64)>> = std::sync::Mutex::new(None);

fn loading_in_notch() -> bool {
    LOADING_IN_NOTCH.load(std::sync::atomic::Ordering::Relaxed)
}

/// Place the translating indicator: centred (the default), or where the voice popup goes when
/// the user chose "Same as voice popup" (top, bottom, or in the notch).
fn place_loading(app: &AppHandle, window: &tauri::WebviewWindow, position: &str) {
    #[allow(unused_mut)]
    let mut layout = PILL_LAYOUT;
    #[cfg(target_os = "macos")]
    {
        use std::sync::atomic::Ordering;
        let want = position == "notch";
        let mon = active_monitor(window).map(|m| monitor_rect(&m));
        if let (true, Ok(ptr), Some(r)) = (want || LOADING_IN_NOTCH.load(Ordering::Relaxed), window.ns_window(), mon) {
            let ns = ptr as usize;
            let (rx, ry, rw, rh) = (r.x, r.y, r.w, r.h);
            let got = on_main(app, move || unsafe {
                let (screens, primary_h) = notch_native::notch_screens();
                let near = |a: f64, b: f64| (a - b).abs() < 2.0;
                let hit = if !want {
                    None
                } else if let Some(i) = screens.iter().position(|s| near(s.x, rx) && near(s.y, ry) && near(s.w, rw)) {
                    Some(i)
                } else {
                    let same: Vec<usize> = (0..screens.len()).filter(|&i| near(screens[i].w, rw) && near(screens[i].h, rh)).collect();
                    if same.len() == 1 { Some(same[0]) } else { None }
                };
                match hit.map(|i| &screens[i]) {
                    Some(s) => {
                        let w = s.notch_w + 2.0 * LOADING_WING;
                        let x = s.x + (s.w - w) / 2.0;
                        notch_native::enter(ns as cocoa::base::id, x, s.y, w, s.notch_h, primary_h);
                        *LOADING_FRAME.lock().unwrap_or_else(|e| e.into_inner()) = Some((x, s.y, w, s.notch_h, primary_h));
                        Some((s.notch_w, s.notch_h, s.drawn))
                    }
                    None => {
                        notch_native::leave_with_radius(ns as cocoa::base::id, (LOADING_W, LOADING_H), LOADING_RADIUS);
                        None
                    }
                }
            })
            .flatten();
            LOADING_IN_NOTCH.store(got.is_some(), Ordering::Relaxed);
            if let Some((nw, nh, drawn)) = got {
                layout = RecordingLayout { notch: true, notch_width: nw, notch_height: nh, wing: LOADING_WING, drawn, ..PILL_LAYOUT };
            }
        }
    }
    #[cfg(target_os = "windows")]
    {
        if position == "notch" {
            layout = win_notch::place(window, LOADING_WING, 0.0, false).unwrap_or(PILL_LAYOUT);
        }
        LOADING_IN_NOTCH.store(layout.notch, std::sync::atomic::Ordering::Relaxed);
    }
    if !layout.notch {
        match position {
            "top" | "bottom" => position_recording_window(window, position),
            "notch" => position_recording_window(window, "top"),
            _ => center_on_active_monitor(window),
        }
    }
    if let Ok(mut g) = LOADING_LAYOUT.lock() {
        *g = layout;
    }
    let _ = app.emit_to("loading", "loading-layout", layout);
}

/// What the indicator says. Kept for a page that is still being built when it is told: it missed
/// the event, and went on saying "Translating" while a text was improved, or after a failure.
static LOADING_STATE: std::sync::Mutex<serde_json::Value> = std::sync::Mutex::new(serde_json::Value::Null);

fn keep_loading_state(state: &serde_json::Value) {
    *LOADING_STATE.lock().unwrap_or_else(|e| e.into_inner()) = state.clone();
}

#[tauri::command]
pub fn loading_state() -> serde_json::Value {
    LOADING_STATE.lock().unwrap_or_else(|e| e.into_inner()).clone()
}

/// Say something else in the indicator that is on screen (see services/loading.ts).
#[tauri::command]
pub fn set_loading_state(app: AppHandle, state: serde_json::Value) {
    keep_loading_state(&state);
    let _ = app.emit_to("loading", "loading-status", state);
}

/// In the notch, a row of its own for a sentence (see set_recording_expanded).
#[tauri::command]
pub async fn set_loading_expanded(app: AppHandle, expanded: bool) -> Result<(), String> {
    #[cfg(target_os = "macos")]
    {
        let frame = LOADING_FRAME.lock().ok().and_then(|g| *g);
        if let (true, Some((x, y, w, h, primary_h)), Some(win)) = (loading_in_notch(), frame, app.get_webview_window("loading")) {
            let ns = win.ns_window().map_err(|e| e.to_string())? as usize;
            let h = if expanded { h + NOTCH_MESSAGE_ROW } else { h };
            on_main(&app, move || unsafe {
                notch_native::set_frame_tl(ns as cocoa::base::id, x, y, w, h, primary_h)
            });
        }
    }
    #[cfg(target_os = "windows")]
    {
        let l = loading_layout();
        if let (true, Some(win)) = (l.notch, app.get_webview_window("loading")) {
            let height = l.notch_height + l.panel + if expanded { NOTCH_MESSAGE_ROW } else { 0.0 };
            win.set_size(tauri::Size::Logical(tauri::LogicalSize { width: l.notch_width + 2.0 * l.wing, height }))
                .map_err(|e| e.to_string())?;
        }
    }
    #[cfg(target_os = "linux")]
    let _ = (app, expanded);
    Ok(())
}

#[tauri::command]
pub fn loading_layout() -> RecordingLayout {
    LOADING_LAYOUT.lock().map(|g| *g).unwrap_or(PILL_LAYOUT)
}

/// The translating HUD: a capsule, not a square box.
const LOADING_W: f64 = 340.0;
const LOADING_H: f64 = 70.0;
#[cfg(target_os = "macos")]
const LOADING_RADIUS: f64 = 20.0;

/// A window without a title bar is still made with the room for one. The page gets that room as soon
/// as Windows works the frame out again, which was when the window came on screen: every popup that
/// was just built was 31 px too tall. So that is done now, and the size given again.
#[cfg(target_os = "windows")]
fn no_room_for_a_title(window: &tauri::WebviewWindow) {
    use windows::Win32::Foundation::HWND;
    use windows::Win32::UI::WindowsAndMessaging::{SetWindowPos, SWP_FRAMECHANGED, SWP_NOACTIVATE, SWP_NOMOVE, SWP_NOSIZE, SWP_NOZORDER};
    let (Ok(h), Ok(wanted)) = (window.hwnd(), window.inner_size()) else { return };
    unsafe {
        let _ = SetWindowPos(HWND(h.0 as *mut std::ffi::c_void), HWND::default(), 0, 0, 0, 0, SWP_FRAMECHANGED | SWP_NOMOVE | SWP_NOSIZE | SWP_NOZORDER | SWP_NOACTIVATE);
    }
    let _ = window.set_size(wanted);
}

/// The same care for the small windows on Windows and Linux. Their fill before the page has painted
/// (white until then: a flash on a dark desktop), and on Windows 11 the system's own rounded corners
/// and shadow, which a borderless window only gets by asking. Windows 10 has none and says no.
#[cfg(not(target_os = "macos"))]
fn dress_window(window: &tauri::WebviewWindow) {
    use tauri::window::Color;
    #[cfg(target_os = "windows")]
    no_room_for_a_title(window);
    #[cfg(target_os = "windows")]
    if win_notch::is_clear(window.label()) {
        return win_notch::undress(window);
    }
    let dark = matches!(window.theme(), Ok(tauri::Theme::Dark));
    let fill = if dark { Color(28, 28, 30, 255) } else { Color(255, 255, 255, 255) };
    let _ = window.set_background_color(Some(fill));
    #[cfg(target_os = "windows")]
    if let Ok(h) = window.hwnd() {
        use windows::Win32::Foundation::HWND;
        use windows::Win32::Graphics::Dwm::{DwmSetWindowAttribute, DWMWA_WINDOW_CORNER_PREFERENCE, DWMWCP_ROUND};
        let round = DWMWCP_ROUND;
        unsafe {
            let _ = DwmSetWindowAttribute(
                HWND(h.0 as *mut std::ffi::c_void),
                DWMWA_WINDOW_CORNER_PREFERENCE,
                &round as *const _ as *const std::ffi::c_void,
                std::mem::size_of_val(&round) as u32,
            );
        }
    }
}

/// Round a borderless overlay window natively, with the system shadow following the curve.
/// The page paints the fill and a hairline edge at the same radius. (The JS rounded-corners
/// plugin the overlays used to load never resolved in a release build, so the loading window
/// showed as a hard-edged square.)
#[cfg(target_os = "macos")]
fn round_hud_window(window: &tauri::WebviewWindow, radius: f64) {
    use cocoa::base::{id, nil, NO, YES};
    use objc::{class, msg_send, sel, sel_impl};
    let _ = window.with_webview(move |webview| unsafe {
        let ns: id = webview.ns_window() as id;
        if ns == nil {
            return;
        }
        let clear: id = msg_send![class!(NSColor), clearColor];
        let _: () = msg_send![ns, setBackgroundColor: clear];
        let _: () = msg_send![ns, setOpaque: NO];
        let view: id = msg_send![ns, contentView];
        if view != nil {
            let _: () = msg_send![view, setWantsLayer: YES];
            let layer: id = msg_send![view, layer];
            if layer != nil {
                let _: () = msg_send![layer, setCornerRadius: radius];
                let _: () = msg_send![layer, setMasksToBounds: YES];
            }
        }
        let _: () = msg_send![ns, setHasShadow: YES];
        let _: () = msg_send![ns, invalidateShadow];
    });
}

#[tauri::command]
pub async fn hide_loading(app: AppHandle, folded: Option<u64>) -> Result<(), String> {
    let Some(window) = app.get_webview_window("loading") else {
        return Ok(());
    };
    // In the notch its page folds the shape in first, then calls back with the number it was given.
    if let Some(n) = folded {
        return if is_latest_fade("loading", n) { window.hide().map_err(|e| e.to_string()) } else { Ok(()) };
    }
    mark_hidden(&LOADING_HIDDEN_AT, true);
    #[cfg(not(target_os = "linux"))]
    if loading_in_notch() {
        let n = next_fade("loading");
        let _ = app.emit_to("loading", "loading-hide", n);
        hide_later(&window, n, 900); // in case the page never answers
        return Ok(());
    }
    disappear(&app, &window)
}

// ---------- Multi-monitor helpers ----------
//
// macOS reports MIXED units (verified on real hardware): the global cursor position comes back
// as logical-points x PRIMARY scale, while each monitor's position/size are logical x THAT
// monitor's own scale. With a 2x Retina primary + 1x externals nothing lines up in "physical"
// space, so containment always missed and every overlay fell back to the primary display.
// The only consistent space on macOS is LOGICAL points: normalize everything into it and
// position windows with Position::Logical. Windows reports true physical for both cursor and
// monitors, so there the raw physical math is the correct one.

#[derive(Clone, Copy, PartialEq, Debug)]
pub(crate) struct Rect {
    pub x: f64,
    pub y: f64,
    pub w: f64,
    pub h: f64,
}

impl Rect {
    pub fn contains(&self, x: f64, y: f64) -> bool {
        x >= self.x && x < self.x + self.w && y >= self.y && y < self.y + self.h
    }
}

// A monitor's bounds in the coordinate space we do math in (logical on macOS, physical elsewhere).
fn monitor_rect(m: &tauri::Monitor) -> Rect {
    #[cfg(target_os = "macos")]
    {
        let s = m.scale_factor().max(0.5);
        Rect {
            x: m.position().x as f64 / s,
            y: m.position().y as f64 / s,
            w: m.size().width as f64 / s,
            h: m.size().height as f64 / s,
        }
    }
    #[cfg(not(target_os = "macos"))]
    {
        Rect {
            x: m.position().x as f64,
            y: m.position().y as f64,
            w: m.size().width as f64,
            h: m.size().height as f64,
        }
    }
}

// Cursor position in the same space as monitor_rect.
pub(crate) fn cursor_in_space(window: &tauri::WebviewWindow) -> Option<(f64, f64)> {
    let app = window.app_handle();
    let pos = app.cursor_position().ok()?;
    #[cfg(target_os = "macos")]
    {
        let primary_scale = window
            .primary_monitor()
            .ok()
            .flatten()
            .map(|m| m.scale_factor())
            .unwrap_or(1.0)
            .max(0.5);
        Some((pos.x / primary_scale, pos.y / primary_scale))
    }
    #[cfg(not(target_os = "macos"))]
    {
        Some((pos.x, pos.y))
    }
}

/// The upper left corner of a window as the system has it, in the same space.
pub(crate) fn corner_in_space(window: &tauri::WebviewWindow) -> Option<(f64, f64)> {
    let at = window.outer_position().ok()?;
    let unit = if cfg!(target_os = "macos") { window.scale_factor().ok()?.max(0.5) } else { 1.0 };
    Some((at.x as f64 / unit, at.y as f64 / unit))
}

/// The mouse is on the voice popup or on the live text that belongs to it.
#[cfg(target_os = "macos")]
pub(crate) fn pointer_on_popup(app: &AppHandle) -> bool {
    ["recording", "transcript"].iter().filter_map(|l| app.get_webview_window(l)).filter(|w| w.is_visible().unwrap_or(false)).any(|w| {
        let (Some((cx, cy)), Ok(at)) = (cursor_in_space(&w), w.outer_position()) else { return false };
        let (scale, (width, height)) = (w.scale_factor().unwrap_or(1.0).max(0.5), window_size_in_space(&w));
        let (x, y) = (at.x as f64 / scale, at.y as f64 / scale);
        cx >= x && cx < x + width && cy >= y && cy < y + height
    })
}

// Move a window so its top-left is at (x, y) in our math space.
pub(crate) fn set_window_pos(window: &tauri::WebviewWindow, x: f64, y: f64) {
    #[cfg(target_os = "macos")]
    let _ = window.set_position(tauri::Position::Logical(tauri::LogicalPosition { x, y }));
    #[cfg(not(target_os = "macos"))]
    let _ = window.set_position(tauri::Position::Physical(tauri::PhysicalPosition {
        x: x as i32,
        y: y as i32,
    }));
}

// The window's own size in our math space.
fn window_size_in_space(window: &tauri::WebviewWindow) -> (f64, f64) {
    // GTK knows the size of a window only while it is on screen (1x1, or some default, before):
    // the small popups started at the middle of the screen instead of being centred there.
    #[cfg(target_os = "linux")]
    if let Some((w, h)) = match window.label() {
        "loading" => Some((LOADING_W, LOADING_H)),
        "recording" => Some(pill_size()),
        _ => None,
    } {
        let s = window.scale_factor().unwrap_or(1.0).max(0.5);
        return (w * s, h * s);
    }
    // A popup that was just given its other size does not say so at once.
    #[cfg(not(target_os = "linux"))]
    if window.label() == "recording" && !recording_layout().notch {
        let (w, h) = pill_size();
        let s = if cfg!(target_os = "macos") { 1.0 } else { window.scale_factor().unwrap_or(1.0).max(0.5) };
        return (w * s, h * s);
    }
    let size = window.outer_size().unwrap_or(tauri::PhysicalSize {
        width: 0,
        height: 0,
    });
    #[cfg(target_os = "macos")]
    {
        let s = window.scale_factor().unwrap_or(1.0).max(0.5);
        (size.width as f64 / s, size.height as f64 / s)
    }
    #[cfg(not(target_os = "macos"))]
    {
        (size.width as f64, size.height as f64)
    }
}

// The monitor the user is actively working on. Preference order:
// 1. The display of the captured target window (the "lock") — where the copy/paste is
//    aimed. Immune to a cursor parked on another screen and to other apps stealing focus
//    mid-operation; keeps overlays, popup and paste all on the same display.
// 2. The cursor's display (also the pre-capture / Windows behavior).
// 3. The primary monitor.
fn active_monitor(window: &tauri::WebviewWindow) -> Option<tauri::Monitor> {
    let monitors = window.available_monitors().ok();
    #[cfg(target_os = "macos")]
    if let (Some((wx, wy)), Some(monitors)) =
        (crate::keyboard::last_target_win_pos(), monitors.as_ref())
    {
        // Small inset: a window dragged between displays can have its exact corner
        // sitting on the neighbouring screen.
        let (px, py) = (wx as f64 + 10.0, wy as f64 + 10.0);
        for m in monitors {
            if monitor_rect(m).contains(px, py) {
                return Some(m.clone());
            }
        }
    }
    if let (Some((cx, cy)), Some(monitors)) = (cursor_in_space(window), monitors.as_ref()) {
        for m in monitors {
            if monitor_rect(m).contains(cx, cy) {
                return Some(m.clone());
            }
        }
        dlog!(
            "[MonDebug] no monitor contains cursor ({:.0},{:.0}) -> primary fallback",
            cx, cy
        );
    }
    window.primary_monitor().ok().flatten()
}

// Center a floating window on the active (cursor) monitor.
fn center_on_active_monitor(window: &tauri::WebviewWindow) {
    if let Some(monitor) = active_monitor(window) {
        let r = monitor_rect(&monitor);
        let (ww, wh) = window_size_in_space(window);
        set_window_pos(window, r.x + ((r.w - ww) / 2.0).max(0.0), r.y + ((r.h - wh) / 2.0).max(0.0));
    }
}

// Position the overlay centered horizontally, at the top / vertical-center / bottom of the
// ACTIVE screen depending on the user's preference ("top" | "center" | "bottom").
fn position_recording_window(window: &tauri::WebviewWindow, position: &str) {
    if let Some(monitor) = active_monitor(window) {
        let r = monitor_rect(&monitor);
        let (ww, wh) = window_size_in_space(window);
        let x = r.x + ((r.w - ww) / 2.0).max(0.0);
        let margin = (r.h / 12.0).max(20.0);
        let y = r.y
            + match position {
                "center" => (r.h - wh) / 2.0,
                "bottom" => r.h - wh - margin,
                _ => r.h / 12.0, // "top" (default)
            }
            .max(20.0);
        set_window_pos(window, x, y);
    }
}

// ---- Recording popup: "notch" position (MacBooks with a camera housing) ----
//
// The popup grows out of the notch: a black shape flush with the top of the built-in display,
// as wide as the notch plus a "wing" on each side for the level meter, timer and buttons. The
// notch itself covers the middle, so nothing is drawn there.
//
// Only where a notch exists. On a screen without one (an external monitor, or the lid closed)
// the popup falls back to the ordinary "top" pill, so the setting is never a dead end.
//
// The window has to be BORDERLESS while it sits there: macOS keeps titled windows out of the
// menu bar, and the rounded-corner plugin makes this window titled. Verified on a notched
// MacBook: a titled window asked for the notch strip was moved 830pt down, a borderless one
// stayed put. So the pill's chrome is saved, swapped for a borderless one while in the notch,
// and restored exactly when the popup goes back to being a pill.
//
// Windows has no camera housing: there the notch is always drawn, at the top edge (win_notch).

/// Space beside the notch on each side, in points. Fits the timer and both buttons, or a
/// status word ("Transcribing…") and the cancel button.
#[cfg_attr(target_os = "linux", allow(dead_code))]
const NOTCH_WING: f64 = 128.0;
/// Extra height below the notch for an error message (the wings have no room for one).
#[cfg_attr(target_os = "linux", allow(dead_code))]
const NOTCH_MESSAGE_ROW: f64 = 26.0;
// Three sizes with about the same step between them.
const PILL_SIZE: (f64, f64) = (300.0, 52.0);
/// The big popup (Settings › Appearance): the sound of the voice across its whole width, for a
/// stream, a recording of the screen, or a screen far away. The medium one is the same, but smaller.
const BIG_PILL_SIZE: (f64, f64) = (460.0, 114.0);
const MEDIUM_PILL_SIZE: (f64, f64) = (376.0, 86.0);

/// What the user chose: "compact", "medium" or "big".
#[derive(Clone, Copy, PartialEq)]
#[repr(u8)]
enum PopupSize {
    Compact,
    Medium,
    Big,
}
static RECORDING_SIZE: std::sync::atomic::AtomicU8 = std::sync::atomic::AtomicU8::new(PopupSize::Compact as u8);

fn set_recording_size(size: Option<&str>) {
    let size = match size {
        Some("big") => PopupSize::Big,
        Some("medium") => PopupSize::Medium,
        _ => PopupSize::Compact,
    };
    RECORDING_SIZE.store(size as u8, std::sync::atomic::Ordering::SeqCst);
}
fn recording_size() -> PopupSize {
    match RECORDING_SIZE.load(std::sync::atomic::Ordering::SeqCst) {
        2 => PopupSize::Big,
        1 => PopupSize::Medium,
        _ => PopupSize::Compact,
    }
}
/// It has the wave across it.
fn recording_big() -> bool {
    recording_size() != PopupSize::Compact
}
fn pill_size() -> (f64, f64) {
    match recording_size() {
        PopupSize::Compact => PILL_SIZE,
        PopupSize::Medium => MEDIUM_PILL_SIZE,
        PopupSize::Big => BIG_PILL_SIZE,
    }
}
/// The words are larger in the bigger ones.
#[cfg_attr(target_os = "linux", allow(dead_code))]
fn notch_wing() -> f64 {
    match recording_size() {
        PopupSize::Compact => NOTCH_WING,
        PopupSize::Medium => 138.0,
        PopupSize::Big => 152.0,
    }
}
/// How much the notch reaches below its bar all the time: the wave.
#[cfg_attr(target_os = "linux", allow(dead_code))]
fn notch_panel() -> f64 {
    match recording_size() {
        PopupSize::Compact => 0.0,
        PopupSize::Medium => 44.0,
        PopupSize::Big => 74.0,
    }
}

/// What the overlay should draw. Sent on every show (event "recording-layout") and readable
/// on mount (recording_layout), so the webview never guesses its window's shape.
#[derive(Clone, Copy, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RecordingLayout {
    notch: bool,
    notch_width: f64,
    notch_height: f64,
    wing: f64,
    /// No camera housing here: the page draws the notch, and brings it in from the screen's edge.
    drawn: bool,
    /// With the wave across it; in the notch, `panel` is how much it reaches below its bar.
    big: bool,
    /// The smaller one of those two.
    medium: bool,
    /// It may be dragged, and comes back where it was left.
    movable: bool,
    panel: f64,
}

const PILL_LAYOUT: RecordingLayout = RecordingLayout { notch: false, notch_width: 0.0, notch_height: 0.0, wing: 0.0, drawn: false, big: false, medium: false, movable: false, panel: 0.0 };
static RECORDING_LAYOUT: std::sync::Mutex<RecordingLayout> = std::sync::Mutex::new(PILL_LAYOUT);
/// While in the notch: the window's frame (top-left x, y, width, base height) and the primary
/// screen's height for AppKit's bottom-left coordinates. None while it is a pill.
#[cfg(target_os = "macos")]
static NOTCH_FRAME: std::sync::Mutex<Option<(f64, f64, f64, f64, f64)>> = std::sync::Mutex::new(None);

#[cfg(target_os = "macos")]
fn in_notch() -> bool {
    NOTCH_FRAME.lock().map(|g| g.is_some()).unwrap_or(false)
}

/// Window level: one above the status-item windows while in the notch, so menu-bar icons
/// never draw over the popup; the usual floating level otherwise.
#[cfg(target_os = "macos")]
fn overlay_level_for(label: &str) -> i64 {
    let notch = match label {
        "recording" => in_notch(),
        "loading" => LOADING_IN_NOTCH.load(std::sync::atomic::Ordering::Relaxed),
        _ => false,
    };
    if notch { 26 } else { 25 }
}

/// Run `f` on the main thread (AppKit window and screen calls belong there) and wait for it,
/// bounded. Never call this FROM the main thread.
#[cfg(target_os = "macos")]
fn on_main<T: Send + 'static>(app: &AppHandle, f: impl FnOnce() -> T + Send + 'static) -> Option<T> {
    let (tx, rx) = std::sync::mpsc::channel();
    app.run_on_main_thread(move || {
        let _ = tx.send(f());
    })
    .ok()?;
    rx.recv_timeout(std::time::Duration::from_millis(500)).ok()
}

#[cfg(target_os = "macos")]
mod notch_native {
    use cocoa::base::{id, nil, BOOL, NO, YES};
    use cocoa::foundation::{NSPoint, NSRect, NSSize};
    use objc::{class, msg_send, sel, sel_impl};

    #[repr(C)]
    #[derive(Clone, Copy)]
    struct NSEdgeInsets {
        top: f64,
        left: f64,
        bottom: f64,
        right: f64,
    }

    /// A display with a camera housing, in the top-left-origin point space window positions
    /// use, plus the housing's size.
    pub struct NotchScreen {
        pub x: f64,
        pub y: f64,
        pub w: f64,
        pub h: f64,
        pub notch_w: f64,
        pub notch_h: f64,
        /// Not a camera housing but a shape of our own.
        pub drawn: bool,
    }

    /// Width of the notch drawn on a display that has none, about a MacBook's.
    const VIRTUAL_NOTCH_W: f64 = 180.0;
    /// How far a drawn notch reaches below the menu bar.
    const VIRTUAL_NOTCH_EXTRA: f64 = 8.0;

    /// Every display with its notch (a drawn one where there is no camera notch), and the
    /// primary display's height (for converting to AppKit's bottom-left coordinates). Main thread.
    pub unsafe fn notch_screens() -> (Vec<NotchScreen>, f64) {
        let mut out = Vec::new();
        let screens: id = msg_send![class!(NSScreen), screens];
        if screens == nil {
            return (out, 0.0);
        }
        let n: usize = msg_send![screens, count];
        if n == 0 {
            return (out, 0.0);
        }
        let primary: id = msg_send![screens, objectAtIndex: 0usize];
        let pf: NSRect = msg_send![primary, frame];
        for i in 0..n {
            let s: id = msg_send![screens, objectAtIndex: i];
            // safeAreaInsets and the auxiliary areas are macOS 12+; this app supports 10.15,
            // where sending them would raise an exception.
            let has_insets: BOOL = msg_send![s, respondsToSelector: sel!(safeAreaInsets)];
            let has_aux: BOOL = msg_send![s, respondsToSelector: sel!(auxiliaryTopLeftArea)];
            if has_insets != YES || has_aux != YES {
                continue;
            }
            let f: NSRect = msg_send![s, frame];
            let y = pf.size.height - (f.origin.y + f.size.height);
            let insets: NSEdgeInsets = msg_send![s, safeAreaInsets];
            let left: NSRect = msg_send![s, auxiliaryTopLeftArea];
            let right: NSRect = msg_send![s, auxiliaryTopRightArea];
            let notch_w = f.size.width - left.size.width - right.size.width;
            if insets.top > 0.0 && notch_w > 0.0 && notch_w <= f.size.width / 2.0 {
                out.push(NotchScreen { x: f.origin.x, y, w: f.size.width, h: f.size.height, notch_w, notch_h: insets.top, drawn: false });
            } else {
                // No camera notch (an external monitor): draw one. Centred in the menu bar
                // and as tall as it, so "Notch" sits at the very top on every display instead
                // of falling back to the pill under the menu bar. The menu bar of a display
                // has nothing in its middle; its menus and icons stay clear on both sides.
                let vf: NSRect = msg_send![s, visibleFrame];
                let bar = (f.origin.y + f.size.height) - (vf.origin.y + vf.size.height);
                // A little deeper than the bar: exactly as tall, the content sat pressed against
                // the top edge of a large external display. A camera notch hangs below the
                // menu bar the same way.
                let bar = if bar >= 22.0 && bar <= 44.0 { bar } else { 24.0 };
                let notch_h = bar + VIRTUAL_NOTCH_EXTRA;
                out.push(NotchScreen { x: f.origin.x, y, w: f.size.width, h: f.size.height, notch_w: VIRTUAL_NOTCH_W, notch_h, drawn: true });
            }
        }
        (out, pf.size.height)
    }

    // Each window's own chrome (style mask, retained background colour), kept while it is in
    // the notch, by window. Two windows can use the notch: the voice popup and the
    // translating indicator.
    static SAVED: std::sync::Mutex<Vec<(usize, u64, usize)>> = std::sync::Mutex::new(Vec::new());

    pub unsafe fn set_frame_tl(ns: id, x: f64, y: f64, w: f64, h: f64, primary_h: f64) {
        let r = NSRect::new(NSPoint::new(x, primary_h - (y + h)), NSSize::new(w, h));
        let _: () = msg_send![ns, setFrame: r display: YES];
    }

    /// Back to its place, at the size it has. True when it was somewhere else.
    pub unsafe fn hold(ns: id, x: f64, y: f64, primary_h: f64) -> bool {
        let f: NSRect = msg_send![ns, frame];
        let top = primary_h - (f.origin.y + f.size.height);
        let moved = (f.origin.x - x).abs() > 0.5 || (top - y).abs() > 0.5;
        if moved {
            set_frame_tl(ns, x, y, f.size.width, f.size.height, primary_h);
        }
        moved
    }

    unsafe fn style_layer(ns: id, radius: f64, bottom_only: bool) {
        let view: id = msg_send![ns, contentView];
        if view == nil {
            return;
        }
        let _: () = msg_send![view, setWantsLayer: YES];
        let layer: id = msg_send![view, layer];
        if layer == nil {
            return;
        }
        // CACornerMask is in the layer's own geometry: with flipped contents MinY is the top.
        let flipped: BOOL = msg_send![layer, contentsAreFlipped];
        let corners: u64 = if !bottom_only {
            1 | 2 | 4 | 8
        } else if flipped == YES {
            4 | 8
        } else {
            1 | 2
        };
        let _: () = msg_send![layer, setCornerRadius: radius];
        let _: () = msg_send![layer, setMaskedCorners: corners];
        let _: () = msg_send![layer, setMasksToBounds: YES];
    }

    /// Borderless, square top, rounded bottom, no shadow, at the given frame.
    pub unsafe fn enter(ns: id, x: f64, y: f64, w: f64, h: f64, primary_h: f64) {
        let mut saved = SAVED.lock().unwrap_or_else(|e| e.into_inner());
        if !saved.iter().any(|s| s.0 == ns as usize) {
            let mask: u64 = msg_send![ns, styleMask];
            let bg: id = msg_send![ns, backgroundColor];
            let bg: id = if bg != nil { msg_send![bg, retain] } else { nil };
            saved.push((ns as usize, mask, bg as usize));
        }
        // Borderless, and still a panel that does not bring its app to the front (mac_panel.rs).
        let mask: u64 = msg_send![ns, styleMask];
        let _: () = msg_send![ns, setStyleMask: mask & crate::mac_panel::NONACTIVATING];
        let clear: id = msg_send![class!(NSColor), clearColor];
        let _: () = msg_send![ns, setBackgroundColor: clear];
        let _: () = msg_send![ns, setOpaque: NO];
        let _: () = msg_send![ns, setHasShadow: NO];
        let _: () = msg_send![ns, setLevel: 26i64];
        style_layer(ns, 12.0, true);
        set_frame_tl(ns, x, y, w, h, primary_h);
    }

    /// Back to the pill's own chrome and size (top-left kept; the caller re-centres it).
    /// False when it was not in the notch.
    pub unsafe fn leave(ns: id, pill: (f64, f64)) -> bool {
        leave_with_radius(ns, pill, 14.0)
    }

    pub unsafe fn leave_with_radius(ns: id, pill: (f64, f64), radius: f64) -> bool {
        let found = {
            let mut saved = SAVED.lock().unwrap_or_else(|e| e.into_inner());
            saved.iter().position(|s| s.0 == ns as usize).map(|i| saved.remove(i))
        };
        let Some((_, mask, bg)) = found else {
            return false;
        };
        let _: () = msg_send![ns, setStyleMask: mask];
        if bg != 0 {
            let _: () = msg_send![ns, setBackgroundColor: bg as id];
            let _: () = msg_send![bg as id, release];
        }
        let _: () = msg_send![ns, setHasShadow: YES];
        let _: () = msg_send![ns, setLevel: 25i64];
        style_layer(ns, radius, false);
        // Synchronously, here: a deferred resize would let the caller centre the pill using
        // the notch-wide frame it still had.
        let f: NSRect = msg_send![ns, frame];
        let top = f.origin.y + f.size.height;
        let r = NSRect::new(NSPoint::new(f.origin.x, top - pill.1), NSSize::new(pill.0, pill.1));
        let _: () = msg_send![ns, setFrame: r display: NO];
        true
    }
}

/// The notch on Windows: a black shape that comes down from the top edge of the screen, over
/// whatever is there. Its window is see-through, so only the shape is seen.
#[cfg(target_os = "windows")]
mod win_notch {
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
        Some(RecordingLayout { notch: true, notch_width: MIDDLE, notch_height: HEIGHT, wing, drawn: true, big: panel > 0.0, medium: super::recording_size() == super::PopupSize::Medium, movable, panel })
    }
}

/// Shape and place the recording popup for `position`, then tell its webview which layout
/// it got. "notch" lands in the notch of the display being worked on when it has one, and is
/// the "top" pill everywhere else.
fn apply_recording_layout(app: &AppHandle, window: &tauri::WebviewWindow, position: &str, place: Option<Place>) {
    #[allow(unused_mut)]
    let mut layout = RecordingLayout { big: recording_big(), medium: recording_size() == PopupSize::Medium, movable: recording_big() && place.is_some(), ..PILL_LAYOUT };
    #[cfg(target_os = "macos")]
    {
        let want = position == "notch";
        let mon = active_monitor(window).map(|m| monitor_rect(&m));
        // Nothing to do natively unless the notch is wanted or still has to be left: the
        // other positions keep their old, main-thread-free path to the voice start.
        if let (true, Ok(ptr), Some(r)) = (want || in_notch(), window.ns_window(), mon) {
            let ns = ptr as usize;
            let (rx, ry, rw, rh) = (r.x, r.y, r.w, r.h);
            let (wing, panel) = (notch_wing(), notch_panel());
            let frame = on_main(app, move || unsafe {
                let (screens, primary_h) = notch_native::notch_screens();
                let near = |a: f64, b: f64| (a - b).abs() < 2.0;
                // The display being worked on, by position; by size if the two coordinate
                // sources disagree on a mixed-resolution setup and only one display fits.
                let hit = if !want {
                    None
                } else if let Some(i) = screens.iter().position(|s| near(s.x, rx) && near(s.y, ry) && near(s.w, rw)) {
                    Some(i)
                } else {
                    let same_size: Vec<usize> =
                        (0..screens.len()).filter(|&i| near(screens[i].w, rw) && near(screens[i].h, rh)).collect();
                    if same_size.len() == 1 { Some(same_size[0]) } else { None }
                };
                match hit.map(|i| &screens[i]) {
                    Some(s) => {
                        let w = s.notch_w + 2.0 * wing;
                        let x = s.x + (s.w - w) / 2.0;
                        notch_native::enter(ns as cocoa::base::id, x, s.y, w, s.notch_h + panel, primary_h);
                        Some((x, s.y, w, s.notch_h + panel, primary_h, s.notch_w, s.drawn))
                    }
                    None => {
                        notch_native::leave(ns as cocoa::base::id, pill_size());
                        None
                    }
                }
            })
            .flatten();
            if let Ok(mut g) = NOTCH_FRAME.lock() {
                *g = frame.map(|(x, y, w, h, ph, ..)| (x, y, w, h, ph));
            }
            if let Some((_, _, _, h, _, notch_w, drawn)) = frame {
                layout = RecordingLayout { notch: true, notch_width: notch_w, notch_height: h - panel, wing, drawn, big: panel > 0.0, movable: layout.movable, panel, ..layout };
            }
            crate::diag::log("voice", &format!("popup position={position} notch={}", layout.notch));
        }
    }
    #[cfg(target_os = "windows")]
    if position == "notch" {
        layout = win_notch::place(window, notch_wing(), notch_panel(), layout.movable).unwrap_or(layout);
    }
    // First, because placing it reads the size it has.
    if let Ok(mut g) = RECORDING_LAYOUT.lock() {
        *g = layout;
    }
    if !layout.notch {
        fit_pill(window);
        match place.filter(|_| layout.movable) {
            Some(Place { at: Some(at) }) => place_recording(window, at),
            _ => position_recording_window(window, if position == "notch" { "top" } else { position }),
        }
    }
    let _ = app.emit_to("recording", "recording-layout", layout);
}

/// The large popup may be dragged. `at`: where it was left, as a part of the room there is on a
/// screen (0 is the left or top edge, 1 the right or bottom one), so it is the same place on every
/// screen; None: never dragged yet.
#[derive(Clone, Copy, serde::Deserialize)]
pub struct Place {
    at: Option<(f64, f64)>,
}

fn place_recording(window: &tauri::WebviewWindow, at: (f64, f64)) {
    if let Some(monitor) = active_monitor(window) {
        let r = monitor_rect(&monitor);
        let (w, h) = window_size_in_space(window);
        let along = |from: f64, room: f64, part: f64| from + room.max(0.0) * if part.is_finite() { part.clamp(0.0, 1.0) } else { 0.5 };
        set_window_pos(window, along(r.x, r.w - w, at.0), along(r.y, r.h - h, at.1));
    }
}

/// It is being dragged: the live text goes with it. Where it is now, for `Place`.
#[tauri::command]
pub async fn recording_moved(app: AppHandle) -> Option<(f64, f64)> {
    let window = app.get_webview_window("recording")?;
    if recording_layout().notch {
        return None; // the notch has no place of its own
    }
    // Closing, it glides towards its edge: kept as its place, it came back a little higher.
    #[cfg(target_os = "macos")]
    if overlay_motion::LEAVING.load(std::sync::atomic::Ordering::SeqCst) {
        return None;
    }
    if app.get_webview_window("transcript").is_some_and(|t| t.is_visible().unwrap_or(false)) {
        position_transcript_window(&app);
    }
    let ((x, y), (w, h)) = (window_place(&window)?, window_size_in_space(&window));
    let screen = window.available_monitors().ok()?.iter().map(monitor_rect).find(|r| r.contains(x + w / 2.0, y + h / 2.0))?;
    let part = |from: f64, room: f64, at: f64| if room > 1.0 { ((at - from) / room).clamp(0.0, 1.0) } else { 0.5 };
    Some((part(screen.x, screen.w - w, x), part(screen.y, screen.h - h, y)))
}

/// The notch is pulled away from the edge: from now on it is the popup that can be put anywhere,
/// under the pointer. `grab`: where it was taken hold of, as a part of its size.
#[tauri::command]
pub async fn recording_leave_notch(app: AppHandle, grab: (f64, f64)) -> Option<RecordingLayout> {
    let window = app.get_webview_window("recording")?;
    let was = recording_layout();
    if !was.notch || !was.movable {
        return None;
    }
    let (x, y) = cursor_in_space(&window)?;
    let under = |w: f64, h: f64| (x - w * grab.0.clamp(0.0, 1.0), y - h * grab.1.clamp(0.0, 1.0));
    let layout = RecordingLayout { big: true, medium: recording_size() == PopupSize::Medium, movable: true, ..PILL_LAYOUT };
    if let Ok(mut g) = RECORDING_LAYOUT.lock() {
        *g = layout;
    }
    #[cfg(target_os = "macos")]
    {
        let ns = window.ns_window().ok()? as usize;
        let (.., primary_h) = NOTCH_FRAME.lock().ok().and_then(|mut g| g.take())?;
        let (w, h) = pill_size();
        let (left, top) = under(w, h);
        on_main(&app, move || unsafe {
            notch_native::leave(ns as cocoa::base::id, (w, h));
            notch_native::set_frame_tl(ns as cocoa::base::id, left, top, w, h, primary_h);
        })?;
        *overlay_motion::SHAPE.lock().unwrap_or_else(|e| e.into_inner()) = (false, false);
    }
    #[cfg(not(target_os = "macos"))]
    {
        fit_pill(&window);
        let (w, h) = window_size_in_space(&window);
        let (left, top) = under(w, h);
        set_window_pos(&window, left, top);
    }
    crate::diag::log("voice", "popup pulled out of the notch");
    Some(layout)
}

/// Give the popup the size chosen for it, when it still has the other one.
fn fit_pill(window: &tauri::WebviewWindow) {
    let (width, height) = pill_size();
    let size = tauri::LogicalSize { width, height };
    let has = window.inner_size().map(|s| s.to_logical::<f64>(window.scale_factor().unwrap_or(1.0)));
    if has.is_ok_and(|h| (h.width - width).abs() < 1.0 && (h.height - height).abs() < 1.0) {
        return;
    }
    #[cfg(target_os = "linux")]
    {
        // Its limits hold it at one size (fixed_size): the larger limit first.
        let _ = window.set_max_size(Some(size));
        let _ = window.set_min_size(Some(size));
    }
    let _ = window.set_size(size);
}

/// macOS may push a window that comes on screen out from under the menu bar (seen once, on a very
/// slow Mac): the notch then hung below it, away from the edge, and pointing at the edge missed it.
#[cfg(target_os = "macos")]
fn hold_in_notch(app: &AppHandle, window: &tauri::WebviewWindow) {
    let (Some((x, y, _, _, primary_h)), Ok(ptr)) = (NOTCH_FRAME.lock().ok().and_then(|g| *g), window.ns_window()) else { return };
    let ns = ptr as usize;
    if on_main(app, move || unsafe { notch_native::hold(ns as cocoa::base::id, x, y, primary_h) }) == Some(true) {
        crate::diag::log("voice", "the notch had been moved, put back");
    }
}

#[tauri::command]
pub fn recording_layout() -> RecordingLayout {
    RECORDING_LAYOUT.lock().map(|g| *g).unwrap_or(PILL_LAYOUT)
}

/// In the notch, grow down by one row to show an error message, and shrink back after.
#[tauri::command]
pub async fn set_recording_expanded(app: AppHandle, expanded: bool) -> Result<(), String> {
    #[cfg(target_os = "macos")]
    {
        let frame = NOTCH_FRAME.lock().ok().and_then(|g| *g);
        if let (Some((x, y, w, h, primary_h)), Some(win)) = (frame, app.get_webview_window("recording")) {
            let ns = win.ns_window().map_err(|e| e.to_string())? as usize;
            let h = if expanded { h + NOTCH_MESSAGE_ROW } else { h };
            on_main(&app, move || unsafe {
                notch_native::set_frame_tl(ns as cocoa::base::id, x, y, w, h, primary_h)
            });
        }
    }
    #[cfg(target_os = "windows")]
    {
        let l = recording_layout();
        if let (true, Some(win)) = (l.notch, app.get_webview_window("recording")) {
            let height = l.notch_height + l.panel + if expanded { NOTCH_MESSAGE_ROW } else { 0.0 };
            win.set_size(tauri::Size::Logical(tauri::LogicalSize { width: l.notch_width + 2.0 * l.wing, height }))
                .map_err(|e| e.to_string())?;
        }
    }
    #[cfg(target_os = "linux")]
    let _ = (app, expanded);
    Ok(())
}

/// The notch sits over the tabs of a browser, or over the menu bar. So while dictating it draws
/// itself small (RecordingOverlay), and clicks go through to what is under it. Pointing at it for
/// a moment brings the whole notch back, with its buttons, until the pointer has left it.
///
/// Each change ends the watch before it: only the latest one may still act.
static NOTCH_WATCH: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(0);
static NOTCH_LETS_CLICKS_THROUGH: std::sync::atomic::AtomicBool = std::sync::atomic::AtomicBool::new(false);

#[cfg_attr(target_os = "linux", allow(dead_code))]
const NOTCH_WATCH_EVERY_MS: u64 = 80;
/// On the way to a tab the pointer crosses the small notch; only staying on it counts.
#[cfg_attr(target_os = "linux", allow(dead_code))]
const NOTCH_POINTED_AT_MS: u64 = 240;
#[cfg_attr(target_os = "linux", allow(dead_code))]
const NOTCH_LEFT_ALONE_MS: u64 = 600;

fn notch_clicks_through(window: &tauri::WebviewWindow, through: bool) {
    if NOTCH_LETS_CLICKS_THROUGH.swap(through, std::sync::atomic::Ordering::SeqCst) != through {
        clicks_through(window, through);
    }
}

/// Let the mouse through to what lies under this window, or not.
pub(crate) fn clicks_through(window: &tauri::WebviewWindow, through: bool) {
    // Not set_ignore_cursor_events: tao shows the window again after every such change, in the way
    // that also hands it the keyboard, away from wherever the user has gone meanwhile.
    #[cfg(target_os = "windows")]
    if let Ok(h) = window.hwnd() {
        use windows::Win32::Foundation::{COLORREF, HWND};
        use windows::Win32::UI::WindowsAndMessaging::{
            GetWindowLongPtrW, SetLayeredWindowAttributes, SetWindowLongPtrW, GWL_EXSTYLE, LWA_ALPHA, WS_EX_LAYERED, WS_EX_TRANSPARENT,
        };
        let h = HWND(h.0 as *mut std::ffi::c_void);
        let both = (WS_EX_TRANSPARENT.0 | WS_EX_LAYERED.0) as isize;
        unsafe {
            let now = GetWindowLongPtrW(h, GWL_EXSTYLE);
            SetWindowLongPtrW(h, GWL_EXSTYLE, if through { now | both } else { now & !both });
            if through {
                // A layered window is not drawn until it is told how.
                let _ = SetLayeredWindowAttributes(h, COLORREF(0), 255, LWA_ALPHA);
            }
        }
    }
    #[cfg(not(target_os = "windows"))]
    let _ = window.set_ignore_cursor_events(through);
}

/// The popup is shown or hidden: whole again, and it takes clicks.
fn end_small_notch(window: &tauri::WebviewWindow) -> u64 {
    let watch = NOTCH_WATCH.fetch_add(1, std::sync::atomic::Ordering::SeqCst) + 1;
    notch_clicks_through(window, false);
    watch
}

/// A button or an edge of a window without the keyboard is under the mouse (its CSS cursor), or not
/// any more (mac_pointer.rs).
#[tauri::command]
pub fn pointer_shape(window: tauri::WebviewWindow, cursor: String) {
    #[cfg(target_os = "macos")]
    {
        use crate::mac_pointer::Shape;
        crate::mac_pointer::shape(&window, match cursor.as_str() {
            "pointer" => Shape::Hand,
            "grab" => Shape::Open,
            "ew-resize" => Shape::Sides,
            "nesw-resize" => Shape::Rising,
            "nwse-resize" => Shape::Falling,
            _ => Shape::Arrow,
        });
    }
    #[cfg(not(target_os = "macos"))]
    let _ = (window, cursor);
}

/// The window goes with the mouse until the button is let go. `grab`: where it was taken, as a part of its
/// size.
///
/// On a Mac we move it ourselves. macOS's own way arranges a window that is dragged to an edge of the
/// screen: the popup that was to go back into the notch landed in the middle, subtitles in a half. And
/// Tauri hands it whatever event came last: when that was none of the mouse, the window jumped.
#[tauri::command]
pub async fn move_with_mouse(app: AppHandle, window: tauri::WebviewWindow, grab: (f64, f64)) {
    #[cfg(target_os = "macos")]
    {
        use cocoa::base::id;
        use cocoa::foundation::{NSPoint, NSRect};
        use objc::{class, msg_send, sel, sel_impl};
        use std::sync::atomic::{AtomicU64, Ordering};
        #[link(name = "CoreGraphics", kind = "framework")]
        extern "C" {
            fn CGEventSourceSecondsSinceLastEventType(state: i32, event: u32) -> f64;
        }
        static TURN: AtomicU64 = AtomicU64::new(0);
        let turn = TURN.fetch_add(1, Ordering::SeqCst) + 1;
        let Ok(ns) = window.ns_window().map(|ns| ns as usize) else { return };
        // Kept until the end: the window may be closed on the way.
        let first = on_main(&app, move || unsafe {
            let ns = ns as id;
            let _: id = msg_send![ns, retain];
            let mouse: NSPoint = msg_send![class!(NSEvent), mouseLocation];
            let r: NSRect = msg_send![ns, frame];
            let at = (r.size.width * grab.0.clamp(0.0, 1.0), r.size.height * (1.0 - grab.1.clamp(0.0, 1.0)));
            // On a busy Mac the mouse is farther by now: the place that was taken comes under it again.
            // (The page counts in whole points: less than two is no reason to move.)
            let now = (mouse.x - r.origin.x, mouse.y - r.origin.y);
            if (now.0 - at.0).abs() < 2.0 && (now.1 - at.1).abs() < 2.0 { now } else { at }
        });
        let Some(at) = first else { return };
        std::thread::spawn(move || {
            let mut was = (f64::NAN, f64::NAN);
            loop {
                let step = on_main(&app, move || unsafe {
                    let ns = ns as id;
                    let pressed: u64 = msg_send![class!(NSEvent), pressedMouseButtons];
                    let shown: cocoa::base::BOOL = msg_send![ns, isVisible];
                    let held = pressed & 1 == 1;
                    // Let go: it still goes to where that happened, but not after a mouse that went on without it.
                    let ago = |event| CGEventSourceSecondsSinceLastEventType(0, event);
                    let there = held || ago(2) <= ago(5); // the button came up after the last move without it
                    let mouse: NSPoint = msg_send![class!(NSEvent), mouseLocation];
                    let r: NSRect = msg_send![ns, frame];
                    let mut to = (mouse.x - at.0, mouse.y - at.1);
                    // Not out of the top of the screen: that is where the words are.
                    let screens: id = msg_send![class!(NSScreen), screens];
                    let many: u64 = msg_send![screens, count];
                    for i in 0..many {
                        let screen: id = msg_send![screens, objectAtIndex: i];
                        let s: NSRect = msg_send![screen, frame];
                        let (x, y) = (mouse.x - s.origin.x, mouse.y - s.origin.y);
                        if x >= 0.0 && x <= s.size.width && y >= 0.0 && y <= s.size.height {
                            to.1 = to.1.min(s.origin.y + s.size.height - r.size.height);
                            break;
                        }
                    }
                    if to != was && there && shown != cocoa::base::NO {
                        let _: () = msg_send![ns, setFrameOrigin: NSPoint::new(to.0, to.1)];
                    }
                    (held && shown != cocoa::base::NO).then_some(to)
                });
                match step {
                    Some(Some(to)) if TURN.load(Ordering::SeqCst) == turn => was = to,
                    None if TURN.load(Ordering::SeqCst) == turn => {} // too busy to answer: once more
                    _ => break,
                }
                std::thread::sleep(std::time::Duration::from_millis(7));
            }
            on_main(&app, move || unsafe {
                let ns = ns as id;
                // Let go over two screens, macOS would put it somewhere else a moment later (see mascot.rs, `inside`).
                if !was.0.is_nan() && TURN.load(Ordering::SeqCst) == turn {
                    let r: NSRect = msg_send![ns, frame];
                    let screens: id = msg_send![class!(NSScreen), screens];
                    let many: u64 = msg_send![screens, count];
                    let all: Vec<Rect> = (0..many).map(|i| {
                        let screen: id = msg_send![screens, objectAtIndex: i];
                        let s: NSRect = msg_send![screen, frame];
                        Rect { x: s.origin.x, y: s.origin.y, w: s.size.width, h: s.size.height }
                    }).collect();
                    let lies = Rect { x: was.0, y: was.1, w: r.size.width, h: r.size.height };
                    if let Some((x, y)) = onto_one_screen(lies, (was.0 + at.0, was.1 + at.1), &all) {
                        let _: () = msg_send![ns, setFrameOrigin: NSPoint::new(x, y)];
                    }
                }
                let _: () = msg_send![ns, release];
            });
        });
    }
    #[cfg(not(target_os = "macos"))]
    {
        let _ = (app, grab);
        let _ = window.start_dragging();
    }
}

/// The page draws the notch small (`width` wide, in the middle of its window), or whole again.
#[tauri::command]
pub async fn set_recording_small(app: AppHandle, small: bool, width: f64) {
    let Some(window) = app.get_webview_window("recording") else { return };
    let watch = end_small_notch(&window);
    #[cfg(not(target_os = "linux"))]
    if small && recording_layout().notch {
        notch_clicks_through(&window, true);
        std::thread::spawn(move || watch_small_notch(&app, &window, width, watch));
    }
    #[cfg(target_os = "linux")]
    let _ = (small, width, watch);
}

#[cfg(not(target_os = "linux"))]
fn watch_small_notch(app: &AppHandle, window: &tauri::WebviewWindow, width: f64, watch: u64) {
    let current = || NOTCH_WATCH.load(std::sync::atomic::Ordering::SeqCst) == watch;
    let Ok(at) = window.outer_position() else { return };
    let scale = window.scale_factor().unwrap_or(1.0).max(0.5);
    let (w, h) = window_size_in_space(window);
    // The space of cursor_in_space: points on macOS, pixels on Windows.
    let (x, y, small) = if cfg!(target_os = "macos") {
        (at.x as f64 / scale, at.y as f64 / scale, width)
    } else {
        (at.x as f64, at.y as f64, width * scale)
    };
    let on_it = |wide: f64| {
        cursor_in_space(window).is_some_and(|(cx, cy)| (cx - (x + w / 2.0)).abs() <= wide / 2.0 && cy >= y - 1.0 && cy < y + h)
    };
    let mut whole = false;
    let mut for_ms = 0;
    while current() {
        std::thread::sleep(std::time::Duration::from_millis(NOTCH_WATCH_EVERY_MS));
        // Small: is it pointed at? Whole: has the pointer left?
        for_ms = if on_it(if whole { w } else { small }) != whole { for_ms + NOTCH_WATCH_EVERY_MS } else { 0 };
        if for_ms < if whole { NOTCH_LEFT_ALONE_MS } else { NOTCH_POINTED_AT_MS } || !current() {
            continue;
        }
        whole = !whole;
        for_ms = 0;
        notch_clicks_through(window, !whole);
        // The popup went away in this very moment: it must take clicks the next time.
        if !current() {
            notch_clicks_through(window, false);
            return;
        }
        let _ = app.emit_to("recording", "recording-pointed-at", whole);
    }
}

/// Whether the popup can be a notch here (Settings only offers the position then): on every
/// Windows screen, and on macOS where a display is known.
#[tauri::command]
pub async fn notch_available(app: AppHandle) -> bool {
    #[cfg(target_os = "macos")]
    {
        on_main(&app, || unsafe { !notch_native::notch_screens().0.is_empty() }).unwrap_or(false)
    }
    #[cfg(not(target_os = "macos"))]
    {
        let _ = app;
        cfg!(target_os = "windows")
    }
}

// Make the overlay float above everything on every Space (macOS), without
// changing focus. Applied once when the window is created.
#[cfg(target_os = "macos")]
fn set_overlay_level(window: &tauri::WebviewWindow) {
    use cocoa::base::id;
    use objc::{msg_send, sel, sel_impl};
    let level = overlay_level_for(window.label());
    let _ = window.with_webview(move |webview| unsafe {
        let ns_window = webview.ns_window() as id;
        let _: () = msg_send![ns_window, setLevel: level]; // NSStatusWindowLevel: stays above other apps/fullscreen spaces
        let behavior: u64 = (1 << 0) | (1 << 4) | (1 << 8); // allSpaces|stationary|fsAux
        let _: () = msg_send![ns_window, setCollectionBehavior: behavior];
    });
}

// Bring the whole app to the foreground (active). Required for voice capture: WebKit
// mutes getUserMedia when the owning app is NOT the active/frontmost app. When the main
// window is closed to the tray VibeTranslate is a background app, so just showing +
// focusing the (non-activating) overlay isn't enough — the mic stays silent. Activating
// the app makes the overlay the active window so the mic actually delivers audio.
#[cfg(target_os = "macos")]
fn activate_app() {
    use cocoa::base::{id, YES};
    use objc::{class, msg_send, sel, sel_impl};
    unsafe {
        let ns_app: id = msg_send![class!(NSApplication), sharedApplication];
        let _: () = msg_send![ns_app, activateIgnoringOtherApps: YES];
    }
}

// Activating the app is unavoidable — WebKit gives a background app a silent microphone — but
// `activateIgnoringOtherApps:` raises EVERY visible window we own, not just the one being
// shown. With Settings left open on another display, triggering voice made the whole settings
// UI jump to the front on that screen: "the popup appears, but the main page opens too".
//
// So: activate, then immediately order our OTHER windows back down. They stay open exactly
// where the user left them; only the overlay comes forward. AppKit window ordering must run on
// the main thread.
#[cfg(target_os = "macos")]
fn order_back_other_windows(app: &AppHandle, keep: &'static str, beside: bool) {
    let app = app.clone();
    let _ = app.clone().run_on_main_thread(move || {
        use cocoa::base::{id, nil};
        use objc::{msg_send, sel, sel_impl};
        for (label, w) in app.webview_windows() {
            if label == keep || (beside && label == "settings") || !w.is_visible().unwrap_or(false) {
                continue;
            }
            if let Ok(ptr) = w.ns_window() {
                unsafe {
                    let ns: id = ptr as id;
                    let _: () = msg_send![ns, orderBack: nil];
                }
            }
        }
    });
}

// Show the overlay on the Space the user is on, THEN activate the app. Everything runs on the
// main thread, in this order, and the caller waits for it to finish.
//
// Why the order matters: with "switch to a Space with open windows for the application" (the
// macOS default), activating the app while its frontmost window sits on another desktop makes
// macOS jump to that desktop. With Settings left open on Desktop 2, pressing the voice
// shortcut on Desktop 3 took the user to Desktop 2, and the overlay never showed where they
// were working. The old code called `activateIgnoringOtherApps:` straight from the command
// thread, while `show()` had only been QUEUED for the main thread. So activation won the race
// and the Settings window was still the app's frontmost window when macOS picked a Space.
//
// This version queues behind that `show()`, pushes our other windows to the back, and orders
// the all-Spaces overlay front and key. Only then does it activate, so the app's frontmost
// window is already on the current desktop and macOS has no reason to switch.
// Windows of ours that present_overlay_on_active_space took off screen, by label, so
// hide_recording can put them back.
#[cfg(target_os = "macos")]
static HIDDEN_FOR_OVERLAY: std::sync::Mutex<Vec<String>> = std::sync::Mutex::new(Vec::new());

// Put back (behind everything, without activating) the windows the overlay hid. A window the
// user reopened meanwhile (Dock, tray) is visible again and is left where it is.
#[cfg(target_os = "macos")]
fn restore_hidden_for_overlay(app: &AppHandle) {
    let labels = std::mem::take(&mut *HIDDEN_FOR_OVERLAY.lock().unwrap_or_else(|e| e.into_inner()));
    if labels.is_empty() {
        return;
    }
    let ptrs: Vec<usize> = labels
        .iter()
        .filter_map(|l| app.get_webview_window(l))
        .filter_map(|w| w.ns_window().ok().map(|p| p as usize))
        .collect();
    let _ = app.run_on_main_thread(move || {
        use cocoa::base::{id, nil, BOOL, YES};
        use objc::{msg_send, sel, sel_impl};
        unsafe {
            for ptr in &ptrs {
                let ns = *ptr as id;
                let visible: BOOL = msg_send![ns, isVisible];
                if visible != YES {
                    let _: () = msg_send![ns, orderBack: nil];
                }
            }
        }
    });
}

// The recording popup's own entrance and exit, done by AppKit on the window itself (the page
// inside is opaque, so CSS cannot move the window's edges). The notch grows sideways out of
// the camera housing and shrinks back into it; the pill slides in from its edge and fades.
#[cfg(target_os = "macos")]
mod overlay_motion {
    use cocoa::base::{id, nil, YES};
    use cocoa::foundation::{NSPoint, NSRect, NSSize};
    use objc::{class, msg_send, sel, sel_impl};

    pub const IN_SECS: f64 = 0.34;
    pub const OUT_SECS: f64 = 0.24;
    /// Arrive: quick to start, long soft landing. Leave: eases at both ends. (It used to speed up
    /// to the last frame, so most of the fade fell in the final few and it looked cut off.)
    pub const IN_CURVE: Curve = (0.16, 1.0, 0.3, 1.0);
    pub const OUT_CURVE: Curve = (0.4, 0.0, 0.4, 1.0);
    pub const FADE_IN_SECS: f64 = 0.16;
    pub const FADE_OUT_SECS: f64 = 0.2;
    pub type Curve = (f32, f32, f32, f32);

    /// Bumped by every show and hide: a hide that waited for its exit animation gives up if
    /// a newer show or hide came in meanwhile, so it can never hide the NEXT session.
    pub static GEN: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(0);
    /// How the current popup came in, so it leaves the same way: (in the notch, at the
    /// bottom of the screen). The notch is animated by the page itself (its shape opens out
    /// of the camera housing over a transparent window); only the pill moves natively.
    pub static SHAPE: std::sync::Mutex<(bool, bool)> = std::sync::Mutex::new((false, false));
    /// It glides away, or is gone: that movement is not the user's (recording_moved).
    pub static LEAVING: std::sync::atomic::AtomicBool = std::sync::atomic::AtomicBool::new(false);

    /// Where the pill starts its entrance / ends its exit: a little toward its screen edge.
    pub fn offset(frame: NSRect, from_below: bool) -> NSRect {
        let dy = if from_below { -12.0 } else { 12.0 }; // AppKit's y grows upwards
        NSRect::new(NSPoint::new(frame.origin.x, frame.origin.y + dy), NSSize::new(frame.size.width, frame.size.height))
    }

    /// Main thread. Moves the window (the pill keeps its size, so the page inside never has to
    /// lay out again mid-move) along a cubic-bezier curve.
    pub unsafe fn animate(ns: id, to: NSRect, alpha: f64, secs: f64, curve: Curve) {
        begin(secs, curve);
        let anim: id = msg_send![ns, animator];
        let _: () = msg_send![anim, setFrame: to display: YES];
        let _: () = msg_send![anim, setAlphaValue: alpha];
        let _: () = msg_send![class!(NSAnimationContext), endGrouping];
    }

    /// Main thread. Fades the window where it is.
    pub unsafe fn fade(ns: id, alpha: f64, secs: f64) {
        begin(secs, (0.4, 0.0, 0.6, 1.0));
        let anim: id = msg_send![ns, animator];
        let _: () = msg_send![anim, setAlphaValue: alpha];
        let _: () = msg_send![class!(NSAnimationContext), endGrouping];
    }

    unsafe fn begin(secs: f64, curve: Curve) {
        let _: () = msg_send![class!(NSAnimationContext), beginGrouping];
        let ctx: id = msg_send![class!(NSAnimationContext), currentContext];
        let _: () = msg_send![ctx, setDuration: secs];
        let tf: id = match objc::runtime::Class::get("CAMediaTimingFunction") {
            Some(cls) => objc::Message::send_message(
                cls,
                objc::runtime::Sel::register("functionWithControlPoints::::"),
                (curve.0, curve.1, curve.2, curve.3),
            )
            .unwrap_or(nil),
            None => nil,
        };
        if tf != nil {
            let _: () = msg_send![ctx, setTimingFunction: tf];
        }
    }
}

/// The live text and the "Translating" indicator fade in and out, on the window itself: a page
/// cannot fade its own edge and shadow. Both used to be there, or gone, from one frame to the
/// next. Every show and hide counts up, so the end of an older fade can never hide a window that
/// has been shown again since.
static FADES: std::sync::Mutex<std::collections::BTreeMap<String, u64>> = std::sync::Mutex::new(std::collections::BTreeMap::new());

fn next_fade(label: &str) -> u64 {
    let mut all = FADES.lock().unwrap_or_else(|e| e.into_inner());
    let n = all.entry(label.to_string()).or_insert(0);
    *n += 1;
    *n
}

fn is_latest_fade(label: &str, n: u64) -> bool {
    FADES.lock().unwrap_or_else(|e| e.into_inner()).get(label) == Some(&n)
}

/// Show a window that floats over the user's work. macOS: faded in (`fade`), and without the
/// keyboard, which show() would hand to it.
fn appear(app: &AppHandle, window: &tauri::WebviewWindow, fade: bool) -> Result<(), String> {
    next_fade(window.label());
    #[cfg(target_os = "macos")]
    if let Ok(ptr) = window.ns_window() {
        let ns = ptr as usize;
        return app
            .run_on_main_thread(move || unsafe {
                use cocoa::base::{id, BOOL, NO, YES};
                use objc::{msg_send, sel, sel_impl};
                let ns = ns as id;
                let visible: BOOL = msg_send![ns, isVisible];
                // Shown again while it was fading out: carry on from where it is.
                if !fade {
                    let _: () = msg_send![ns, setAlphaValue: 1.0f64];
                } else if visible != YES {
                    let _: () = msg_send![ns, setAlphaValue: 0.0f64];
                }
                let _: () = msg_send![ns, setIgnoresMouseEvents: NO];
                let _: () = msg_send![ns, orderFrontRegardless];
                if fade {
                    overlay_motion::fade(ns, 1.0, overlay_motion::FADE_IN_SECS);
                }
            })
            .map_err(|e| e.to_string());
    }
    let _ = (app, fade);
    window.show().map_err(|e| e.to_string())
}

/// Take it off screen again. Returns at once: nothing waits for the fade (a paste comes next).
fn disappear(app: &AppHandle, window: &tauri::WebviewWindow) -> Result<(), String> {
    let n = next_fade(window.label());
    #[cfg(target_os = "macos")]
    if let Ok(ptr) = window.ns_window() {
        let ns = ptr as usize;
        app.run_on_main_thread(move || unsafe {
            use cocoa::base::{id, nil, BOOL, YES};
            use objc::{msg_send, sel, sel_impl};
            let ns = ns as id;
            let key: BOOL = msg_send![ns, isKeyWindow];
            if key == YES {
                // It holds the keyboard: hand that back now, not after the fade.
                let _: () = msg_send![ns, orderOut: nil];
                return;
            }
            let _: () = msg_send![ns, setIgnoresMouseEvents: YES];
            overlay_motion::fade(ns, 0.0, overlay_motion::FADE_OUT_SECS);
        })
        .map_err(|e| e.to_string())?;
        hide_later(window, n, (overlay_motion::FADE_OUT_SECS * 1000.0) as u64 + 30);
        return Ok(());
    }
    let _ = (app, n);
    window.hide().map_err(|e| e.to_string())
}

/// Hide `window` in `ms`, unless it has been shown (or hidden) again by then.
#[cfg(not(target_os = "linux"))]
fn hide_later(window: &tauri::WebviewWindow, n: u64, ms: u64) {
    let w = window.clone();
    tauri::async_runtime::spawn(async move {
        tokio_sleep_ms(ms).await;
        if is_latest_fade(w.label(), n) {
            let _ = w.hide();
        }
    });
}

#[cfg(target_os = "macos")]
fn present_overlay_on_active_space(app: &AppHandle, keep: &'static str, beside: bool, keyboard: bool) {
    // Collect the raw NSWindow pointers here: tauri getters called from inside the main-thread
    // closure would block waiting on the main thread itself.
    let mut overlay: Option<usize> = None;
    let mut others: Vec<(String, usize)> = Vec::new();
    for (label, w) in app.webview_windows() {
        if let Ok(ptr) = w.ns_window() {
            if label == keep {
                overlay = Some(ptr as usize);
            } else if !keyboard {
                // Our app stays behind, and its windows with it.
            } else if label != "transcript" && !(beside && label == "settings") {
                // The live transcript panel belongs to the overlay; it is shown after this.
                others.push((label, ptr as usize));
            }
        }
    }
    let level = overlay_level_for(keep);
    let shape = *overlay_motion::SHAPE.lock().unwrap_or_else(|e| e.into_inner());
    let (tx, rx) = std::sync::mpsc::channel::<Vec<String>>();
    let _ = app.run_on_main_thread(move || {
        use cocoa::base::{id, nil, BOOL, NO, YES};
        use objc::{class, msg_send, sel, sel_impl};
        let mut hidden: Vec<String> = Vec::new();
        unsafe {
            let ns_app: id = msg_send![class!(NSApplication), sharedApplication];
            // From another app, activation brings every visible window of ours to the front,
            // and pushing them back afterwards was too late: Settings flashed up for a moment
            // before "Listening" on every voice shortcut. Take them off screen BEFORE activating
            // (hide_recording puts them back). If the user is already in our app, leave them.
            let we_are_active: BOOL = msg_send![ns_app, isActive];
            for (label, ptr) in &others {
                let ns = *ptr as id;
                let visible: BOOL = msg_send![ns, isVisible];
                if visible == YES {
                    if we_are_active == YES {
                        let _: () = msg_send![ns, orderBack: nil];
                    } else {
                        let _: () = msg_send![ns, orderOut: nil];
                        hidden.push(label.clone());
                    }
                }
            }
            let mut resting: Option<cocoa::foundation::NSRect> = None;
            if let Some(ptr) = overlay {
                let ns = ptr as id;
                let _: () = msg_send![ns, setLevel: level];
                let behavior: u64 = (1 << 0) | (1 << 4) | (1 << 8); // allSpaces|stationary|fsAux
                let _: () = msg_send![ns, setCollectionBehavior: behavior];
                // The pill is ordered in transparent and a little off, and glides in after
                // activation below. The notch comes in at once: its page opens the shape.
                if shape.0 {
                    let _: () = msg_send![ns, setAlphaValue: 1.0f64];
                } else {
                    let frame: cocoa::foundation::NSRect = msg_send![ns, frame];
                    let start = overlay_motion::offset(frame, shape.1);
                    let _: () = msg_send![ns, setAlphaValue: 0.0f64];
                    let _: () = msg_send![ns, setFrame: start display: NO];
                    resting = Some(frame);
                }
                let _: () = msg_send![ns, orderFrontRegardless];
                if keyboard {
                    let _: () = msg_send![ns, makeKeyWindow];
                }
            }
            if keyboard {
                let _: () = msg_send![ns_app, activateIgnoringOtherApps: YES];
            }
            // Activation may hand key status back to the app's previous main window.
            if let Some(ptr) = overlay {
                if keyboard {
                    let _: () = msg_send![ptr as id, makeKeyAndOrderFront: nil];
                }
                if let Some(to) = resting {
                    overlay_motion::animate(ptr as id, to, 1.0, overlay_motion::IN_SECS, overlay_motion::IN_CURVE);
                }
            }
        }
        let _ = tx.send(hidden);
    });
    // Bounded: a wedged main thread must not hang the voice start forever.
    if let Ok(hidden) = rx.recv_timeout(std::time::Duration::from_millis(500)) {
        if !hidden.is_empty() {
            let mut slot = HIDDEN_FOR_OVERLAY.lock().unwrap_or_else(|e| e.into_inner());
            for l in hidden {
                if !slot.contains(&l) {
                    slot.push(l);
                }
            }
        }
    }
}

/// When the recording overlay was last hidden (None while it is in use). Between dictations it
/// costs a whole WebKit content process (40-150MB, and WebKit never gives back the memory a
/// page once used), so after OVERLAY_IDLE unused it is destroyed, with the transcript window,
/// and built again on the next dictation (see prepare_recording_window).
static OVERLAY_HIDDEN_AT: std::sync::Mutex<Option<std::time::Instant>> = std::sync::Mutex::new(None);
const OVERLAY_IDLE: std::time::Duration = std::time::Duration::from_secs(3 * 60);
/// Live dictation is on, so the transcript window is built along with the overlay.
static TRANSCRIPT_WANTED: std::sync::atomic::AtomicBool = std::sync::atomic::AtomicBool::new(false);

/// The translation popup and the "Translating" indicator: built on first use (show_popup,
/// show_loading) and, like the voice overlay, closed again after OVERLAY_IDLE hidden. Each is a
/// WebKit content process of its own (20-40MB) that otherwise stayed all day after one use.
static POPUP_HIDDEN_AT: std::sync::Mutex<Option<std::time::Instant>> = std::sync::Mutex::new(None);
static LOADING_HIDDEN_AT: std::sync::Mutex<Option<std::time::Instant>> = std::sync::Mutex::new(None);

fn mark_hidden(slot: &std::sync::Mutex<Option<std::time::Instant>>, hidden: bool) {
    *slot.lock().unwrap_or_else(|e| e.into_inner()) = hidden.then(std::time::Instant::now);
}

/// Close `label` when it has been hidden for `idle` (and is still not on screen).
fn reap_hidden(app: &AppHandle, label: &str, slot: &std::sync::Mutex<Option<std::time::Instant>>, idle: std::time::Duration) {
    let mut hidden = slot.lock().unwrap_or_else(|e| e.into_inner());
    if !hidden.is_some_and(|t| t.elapsed() >= idle) {
        return;
    }
    *hidden = None;
    if let Some(w) = app.get_webview_window(label) {
        if !w.is_visible().unwrap_or(true) && w.destroy().is_ok() {
            crate::diag::log("ui", &format!("{label} window closed after idle"));
        }
    }
}

/// Destroys the overlay windows once they have sat unused for OVERLAY_IDLE.
pub fn start_overlay_reaper(app: AppHandle) {
    let _ = std::thread::Builder::new().name("overlay-reaper".into()).spawn(move || loop {
        std::thread::sleep(std::time::Duration::from_secs(20));
        reap_hidden(&app, "popup", &POPUP_HIDDEN_AT, OVERLAY_IDLE);
        reap_hidden(&app, "loading", &LOADING_HIDDEN_AT, OVERLAY_IDLE);
        if !SETTINGS_BUSY.load(std::sync::atomic::Ordering::SeqCst) {
            reap_hidden(&app, "settings", &SETTINGS_HIDDEN_AT, SETTINGS_IDLE);
        }
        let mut hidden = OVERLAY_HIDDEN_AT.lock().unwrap_or_else(|e| e.into_inner());
        if !hidden.is_some_and(|t| t.elapsed() >= OVERLAY_IDLE) {
            continue;
        }
        *hidden = None;
        let mut closed = false;
        for label in ["recording", "transcript"] {
            if let Some(w) = app.get_webview_window(label) {
                if label == "recording" && w.is_visible().unwrap_or(true) {
                    break; // on screen after all: leave both
                }
                closed |= w.destroy().is_ok();
            }
        }
        if closed {
            crate::diag::log("voice", "overlay closed after idle (built again on the next dictation)");
        }
    });
}

/// Build the overlay (and, with live dictation on, the transcript window) ahead of showing it.
/// true = it was just built: the caller waits for the page's 'recording-ready' before showing
/// it and sending 'voice-start'. Also marks the overlay in use, so the reaper leaves it alone.
#[tauri::command]
pub async fn prepare_recording_window(app: AppHandle, position: Option<String>, size: Option<String>) -> Result<bool, String> {
    set_recording_size(size.as_deref());
    *OVERLAY_HIDDEN_AT.lock().unwrap_or_else(|e| e.into_inner()) = None;
    #[cfg(target_os = "windows")]
    win_notch::fit(&app, "recording", position.as_deref() == Some("notch")).await;
    #[cfg(not(target_os = "windows"))]
    let _ = position;
    let created = app.get_webview_window("recording").is_none();
    ensure_recording_window(&app);
    if TRANSCRIPT_WANTED.load(std::sync::atomic::Ordering::SeqCst) {
        ensure_transcript_window(&app);
    }
    Ok(created)
}

/// GTK gives a window that is not resizable the size its content asks for, and a web page asks
/// for 200 px: the small overlays became tall white boxes. A resizable window keeps the size it
/// was given, and equal limits hold it there.
#[cfg(target_os = "linux")]
fn fixed_size<'a>(
    builder: WebviewWindowBuilder<'a, tauri::Wry, AppHandle>,
    w: f64,
    h: f64,
) -> WebviewWindowBuilder<'a, tauri::Wry, AppHandle> {
    builder.resizable(true).min_inner_size(w, h).max_inner_size(w, h)
}

// Build the recording overlay (hidden): on the first dictation, and again after the reaper
// closed it (see prepare_recording_window).
pub fn ensure_recording_window(app: &AppHandle) {
    if app.get_webview_window("recording").is_some() {
        return;
    }
    #[allow(unused_mut)]
    let mut builder = WebviewWindowBuilder::new(app, "recording", WebviewUrl::App("index.html#/recording".into()))
        // Hidden between dictations, and WebKit suspends a hidden web view by default: the next
        // 'voice-start' then waited for it to wake. See the settings window in tauri.conf.json.
        .background_throttling(tauri::utils::config::BackgroundThrottlingPolicy::Disabled)
        .title("")
        .inner_size(pill_size().0, pill_size().1)
        .resizable(false)
        .decorations(false)
        .always_on_top(true)
        .focused(false)
        // Pass the first click through to Done/Cancel when the overlay is inactive.
        // macOS otherwise uses that click only to activate the floating window.
        .accept_first_mouse(true)
        .skip_taskbar(true)
        .visible(false);
    // The machines of the smoke test ask for less movement, and then nobody falls out of the popup. Debug builds only.
    #[cfg(debug_assertions)]
    if std::env::var_os("VT_MOVES").is_some() {
        builder = builder.initialization_script(
            "{ const was = window.matchMedia.bind(window); window.matchMedia = (q) => { const m = was(q); if (/reduced-motion/.test(q)) Object.defineProperty(m, 'matches', { value: false }); return m; }; }",
        );
    }

    #[cfg(target_os = "macos")]
    {
        builder = builder.visible_on_all_workspaces(true);
    }
    #[cfg(target_os = "linux")]
    {
        builder = fixed_size(builder, pill_size().0, pill_size().1);
    }
    #[cfg(target_os = "windows")]
    {
        builder = win_notch::shape(builder, "recording");
    }

    if let Ok(window) = build_over_all(|| builder.build()) {
        position_recording_window(&window, "top"); // startup default; repositioned on show
        #[cfg(not(target_os = "macos"))]
        dress_window(&window);
        #[cfg(target_os = "macos")]
        set_overlay_level(&window);
        // The pill's own shape; the notch path swaps it for a square top while it sits there.
        #[cfg(target_os = "macos")]
        round_hud_window(&window, 14.0);
        #[cfg(target_os = "macos")]
        crate::mac_pointer::watch(&window);
        #[cfg(target_os = "macos")]
        keep_page_awake(&window);
        #[cfg(target_os = "macos")]
        see_through_page(&window);
    }
}

/// Let the page be see-through where it draws nothing: in the notch the window is clear and the
/// page opens its black shape out of the camera housing. (The pill and the capsule paint their
/// whole window, so they look the same as before.)
#[cfg(target_os = "macos")]
fn see_through_page(window: &tauri::WebviewWindow) {
    let _ = window.with_webview(|wv| unsafe {
        use cocoa::base::{id, nil, NO};
        use cocoa::foundation::NSString;
        use objc::{class, msg_send, sel, sel_impl};
        let wk = wv.inner() as id;
        if wk != nil {
            let no: id = msg_send![class!(NSNumber), numberWithBool: NO];
            let key = NSString::alloc(nil).init_str("drawsBackground");
            let _: () = msg_send![wk, setValue: no forKey: key];
        }
    });
}

/// The window of the bird (mascot.rs): clear, over the windows of other apps and under our own popups.
pub(crate) fn build_mascot(app: &AppHandle, label: &str) -> tauri::Result<tauri::WebviewWindow> {
    #[allow(unused_mut)]
    let mut builder = WebviewWindowBuilder::new(app, label, WebviewUrl::App("mascot.html".into()))
        .background_throttling(tauri::utils::config::BackgroundThrottlingPolicy::Disabled)
        .title("")
        .inner_size(342.0, 342.0)
        .resizable(false)
        .decorations(false)
        .always_on_top(true)
        .focused(false)
        .focusable(false)
        .accept_first_mouse(true)
        .skip_taskbar(true)
        .visible(false);
    #[cfg(target_os = "macos")]
    {
        builder = builder.visible_on_all_workspaces(true);
    }
    #[cfg(target_os = "windows")]
    {
        builder = win_notch::clear(builder);
    }
    let window = build_over_all(|| builder.build())?;
    #[cfg(target_os = "macos")]
    {
        round_hud_window(&window, 0.0);
        let _ = window.set_shadow(false);
        see_through_page(&window);
        keep_page_awake(&window);
        crate::mac_pointer::watch(&window);
        let _ = window.with_webview(|wv| unsafe {
            use cocoa::base::{id, nil, BOOL, NO, YES};
            use objc::{msg_send, sel, sel_impl};
            let ns = wv.ns_window() as id;
            if ns == nil {
                return;
            }
            let _: () = msg_send![ns, setLevel: 24i64]; // one below the popups
            // On every desktop, but not over the full screen of another app, and not in the list of windows.
            let behavior: u64 = (1 << 0) | (1 << 4) | (1 << 6); // allSpaces|stationary|ignoresCycle
            let _: () = msg_send![ns, setCollectionBehavior: behavior];
            // A click on it leaves the app that is in front where it is.
            let known: BOOL = msg_send![ns, respondsToSelector: sel!(_setPreventsActivation:)];
            if known != NO {
                let _: () = msg_send![ns, _setPreventsActivation: YES];
            }
        });
    }
    #[cfg(target_os = "windows")]
    {
        no_room_for_a_title(&window);
        win_notch::undress(&window);
    }
    Ok(window)
}

/// Where a window has to go to lie wholly on the screen that `mouse` is on. None: it lies on no more than one, and may
/// stay where it is, also partly out of sight.
#[cfg(any(target_os = "macos", test))]
fn onto_one_screen(lies: Rect, mouse: (f64, f64), screens: &[Rect]) -> Option<(f64, f64)> {
    let over = |s: &&Rect| lies.x < s.x + s.w - 1.0 && lies.x + lies.w > s.x + 1.0 && lies.y < s.y + s.h - 1.0 && lies.y + lies.h > s.y + 1.0;
    if screens.iter().filter(over).count() < 2 {
        return None;
    }
    let s = screens.iter().find(|s| s.contains(mouse.0, mouse.1))?;
    let fit = |v: f64, long: f64, from: f64, room: f64| if room <= long { from } else { v.clamp(from, from + room - long) };
    Some((fit(lies.x, lies.w, s.x, s.w), fit(lies.y, lies.h, s.y, s.h)))
}

/// The window somebody falls through out of the recording popup (fall.rs): over the popup, `below` points longer, clear,
/// and whatever is clicked there arrives at what lies under it.
#[cfg_attr(target_os = "linux", allow(unused_variables, unused_mut))]
pub(crate) fn build_fall(app: &AppHandle, label: &str, popup: &tauri::WebviewWindow, below: f64) -> tauri::Result<tauri::WebviewWindow> {
    let mut builder = WebviewWindowBuilder::new(app, label, WebviewUrl::App("fall.html".into()))
        .background_throttling(tauri::utils::config::BackgroundThrottlingPolicy::Disabled)
        .title("")
        .inner_size(376.0, 330.0)
        .resizable(false)
        .decorations(false)
        .always_on_top(true)
        .focused(false)
        .focusable(false)
        .skip_taskbar(true)
        .visible(false);
    #[cfg(target_os = "windows")]
    {
        builder = win_notch::clear(builder);
    }
    let window = build_over_all(|| builder.build())?;
    #[cfg(target_os = "macos")]
    {
        round_hud_window(&window, 0.0);
        let _ = window.set_shadow(false);
        see_through_page(&window);
        keep_page_awake(&window);
        clicks_through(&window, true);
        let under = popup.ns_window()? as usize;
        let level = overlay_level_for("recording") + 1;
        let _ = window.with_webview(move |wv| unsafe {
            use cocoa::base::{id, nil, YES};
            use cocoa::foundation::NSRect;
            use objc::{msg_send, sel, sel_impl};
            let ns = wv.ns_window() as id;
            if ns == nil {
                return;
            }
            let mut place: NSRect = msg_send![under as id, frame];
            // From below: the lower edge goes down, the upper one stays. Not onto the next screen: macOS puts a window
            // that lies on two of them somewhere else.
            let screen: id = msg_send![under as id, screen];
            let floor = if screen == nil { f64::MIN } else { let s: NSRect = msg_send![screen, frame]; s.origin.y };
            let below = below.min(place.origin.y - floor).max(0.0);
            place.origin.y -= below;
            place.size.height += below;
            let _: () = msg_send![ns, setLevel: level];
            let behavior: u64 = (1 << 0) | (1 << 4) | (1 << 6) | (1 << 8); // allSpaces|stationary|ignoresCycle|fsAux
            let _: () = msg_send![ns, setCollectionBehavior: behavior];
            let _: () = msg_send![ns, setFrame: place display: YES];
            let _: () = msg_send![ns, orderFrontRegardless];
        });
    }
    #[cfg(target_os = "windows")]
    {
        no_room_for_a_title(&window);
        win_notch::undress(&window);
        let (at, size, scale) = (popup.outer_position()?, popup.outer_size()?, popup.scale_factor()?);
        let floor = popup.current_monitor()?.map_or(i32::MAX, |m| m.position().y + m.size().height as i32);
        let below = ((below * scale) as i32).min(floor.saturating_sub(at.y + size.height as i32)).max(0);
        let long = tauri::PhysicalSize { width: size.width, height: size.height + below as u32 };
        // Placed twice: arriving on a screen with another scale, Windows resizes the window.
        window.set_position(at)?;
        window.set_size(long)?;
        window.set_position(at)?;
        clicks_through(&window, true);
        let _ = appear(app, &window, true);
        clicks_through(&window, true);
    }
    Ok(window)
}

/// The free part of every screen (no menu bar, Dock or taskbar) in the space of `cursor_in_space`, the first screen
/// first, with how many of its units make a point of a page there, and all of the screen.
pub(crate) fn free_screens(window: &tauri::WebviewWindow) -> Vec<(Rect, f64, Rect)> {
    let mut all = window.available_monitors().unwrap_or_default();
    let first = window.primary_monitor().ok().flatten().map(|m| *m.position());
    all.sort_by_key(|m| Some(*m.position()) != first);
    all.iter()
        .map(|m| {
            let (area, scale) = (m.work_area(), m.scale_factor().max(0.5));
            let (unit, point) = if cfg!(target_os = "macos") { (scale, 1.0) } else { (1.0, scale) };
            let v = |n: f64| n / unit;
            let whole = Rect { x: v(m.position().x as f64), y: v(m.position().y as f64), w: v(m.size().width as f64), h: v(m.size().height as f64) };
            (Rect { x: v(area.position.x as f64), y: v(area.position.y as f64), w: v(area.size.width as f64), h: v(area.size.height as f64) }, point, whole)
        })
        .collect()
}

/// `side` points wide and high, its corner at x, y in the space of `cursor_in_space`.
pub(crate) fn show_mascot(app: &AppHandle, window: &tauri::WebviewWindow, side: f64, x: f64, y: f64) -> Result<(), String> {
    let size = tauri::Size::Logical(tauri::LogicalSize { width: side, height: side });
    // Placed twice: arriving on a screen with another scale, Windows resizes the window.
    set_window_pos(window, x, y);
    window.set_size(size).map_err(|e| e.to_string())?;
    set_window_pos(window, x, y);
    if window.is_visible().unwrap_or(false) { Ok(()) } else { appear(app, window, true) }
}

pub(crate) fn hide_mascot(app: &AppHandle, window: &tauri::WebviewWindow, away: bool) {
    let _ = if away { disappear(app, window) } else { appear(app, window, true) };
}

/// Something fills the whole screen: a film, a game, a talk with slides.
#[cfg_attr(target_os = "linux", allow(unused_variables))]
pub(crate) fn screen_is_full(app: &AppHandle) -> bool {
    #[cfg(target_os = "macos")]
    return on_main(app, || unsafe {
        use cocoa::base::id;
        use objc::{class, msg_send, sel, sel_impl};
        let ns_app: id = msg_send![class!(NSApplication), sharedApplication];
        // What the app in front asked of the whole system.
        let now: u64 = msg_send![ns_app, currentSystemPresentationOptions];
        now & (1 << 10) != 0 // NSApplicationPresentationFullScreen
    })
    .unwrap_or(false);
    #[cfg(target_os = "windows")]
    return unsafe {
        use windows::Win32::UI::Shell::{SHQueryUserNotificationState, QUNS_BUSY, QUNS_PRESENTATION_MODE, QUNS_RUNNING_D3D_FULL_SCREEN};
        SHQueryUserNotificationState().is_ok_and(|s| s == QUNS_BUSY || s == QUNS_PRESENTATION_MODE || s == QUNS_RUNNING_D3D_FULL_SCREEN)
    };
    #[cfg(target_os = "linux")]
    false
}

/// The left button of the mouse, whichever window it went down in. (Which button that is can be swapped in Windows.)
pub(crate) fn button_is_down() -> bool {
    #[cfg(target_os = "macos")]
    unsafe {
        use objc::{class, msg_send, sel, sel_impl};
        let pressed: u64 = msg_send![class!(NSEvent), pressedMouseButtons];
        pressed & 1 == 1
    }
    #[cfg(target_os = "windows")]
    unsafe {
        use windows::Win32::UI::Input::KeyboardAndMouse::{GetAsyncKeyState, VK_LBUTTON, VK_RBUTTON};
        GetAsyncKeyState(VK_LBUTTON.0 as i32) < 0 || GetAsyncKeyState(VK_RBUTTON.0 as i32) < 0
    }
    #[cfg(target_os = "linux")]
    true
}

/// Opens Settings, brings it to the front, or puts it away when it is there already.
pub(crate) fn toggle_settings(app: &AppHandle) {
    let front = app.get_webview_window("settings").is_some_and(|w| w.is_visible().unwrap_or(false) && !w.is_minimized().unwrap_or(false) && (w.is_focused().unwrap_or(false) || lies_on_top(&w)));
    if front { conceal_settings(app) } else { reveal_settings(app) }
}

/// Nothing of another app covers it. Windows does not always give the keyboard to a window that it lays on top, and
/// then a second click on the bird opened what was open.
#[cfg(target_os = "windows")]
fn lies_on_top(window: &tauri::WebviewWindow) -> bool {
    use windows::Win32::Foundation::{HWND, RECT};
    use windows::Win32::Graphics::Dwm::{DwmGetWindowAttribute, DWMWA_CLOAKED};
    use windows::Win32::UI::WindowsAndMessaging::{GetWindow, GetWindowLongPtrW, GetWindowRect, GetWindowThreadProcessId, IsWindowVisible, GWL_EXSTYLE, GW_HWNDPREV, WS_EX_TOPMOST};
    let Ok(h) = window.hwnd() else { return false };
    let ours = HWND(h.0 as *mut std::ffi::c_void);
    let place = |h: HWND| {
        let mut r = RECT::default();
        unsafe { GetWindowRect(h, &mut r) }.is_ok().then_some(r)
    };
    let Some(r) = place(ours) else { return false };
    let mut above = ours;
    // From this one up. (An end, in case the order changes meanwhile.)
    for _ in 0..500 {
        let Ok(next) = (unsafe { GetWindow(above, GW_HWNDPREV) }) else { return true };
        if next.is_invalid() {
            return true;
        }
        above = next;
        let mut process = 0;
        let mut hidden = 0u32;
        unsafe {
            GetWindowThreadProcessId(above, Some(&mut process));
            let _ = DwmGetWindowAttribute(above, DWMWA_CLOAKED, &mut hidden as *mut u32 as *mut std::ffi::c_void, 4);
        }
        // The taskbar and the like lie over everything, always.
        let always = unsafe { GetWindowLongPtrW(above, GWL_EXSTYLE) } & WS_EX_TOPMOST.0 as isize != 0;
        if process == std::process::id() || hidden != 0 || always || !unsafe { IsWindowVisible(above) }.as_bool() {
            continue;
        }
        if place(above).is_some_and(|o| o.left < r.right && o.right > r.left && o.top < r.bottom && o.bottom > r.top) {
            return false;
        }
    }
    false
}
#[cfg(not(target_os = "windows"))]
fn lies_on_top(_window: &tauri::WebviewWindow) -> bool {
    false
}

/// The subtitle window (subtitles.rs): over full screen films too, dark glass with round corners.
pub fn dress_subtitles(window: &tauri::WebviewWindow) {
    #[cfg(target_os = "macos")]
    {
        let _ = window.with_webview(|wv| {
            if !crate::mac_panel::is_panel(wv.ns_window() as *mut objc::runtime::Object) {
                crate::diag::log("subtitles", "an ordinary window: not over full screen films while Settings is open");
            }
        });
        set_overlay_level(window);
        round_hud_window(window, 14.0);
        // The system draws a line and a shadow around what is there, and they stay over the film
        // when the box goes and only the words or the buttons are left.
        let _ = window.set_shadow(false);
        crate::mac_pointer::watch(window);
        keep_page_awake(window);
        see_through_page(window);
        // A click on its buttons does not bring our app to the front, away from the film.
        let _ = window.with_webview(|wv| unsafe {
            use cocoa::base::{id, nil, BOOL, NO, YES};
            use objc::{msg_send, sel, sel_impl};
            let ns = wv.ns_window() as id;
            if ns == nil {
                return;
            }
            // Said and not left as it is: else a click where nothing is drawn goes to the film, and
            // the window can only be taken by its words.
            let _: () = msg_send![ns, setIgnoresMouseEvents: NO];
            let known: BOOL = msg_send![ns, respondsToSelector: sel!(_setPreventsActivation:)];
            if known != NO {
                let _: () = msg_send![ns, _setPreventsActivation: YES];
            }
        });
    }
    #[cfg(not(target_os = "macos"))]
    dress_window(window);
}

/// How far something that begins at `from` and is so long has to be pushed to lie between `lo` and `hi`.
/// Is it longer than that, its beginning is what counts.
fn push(from: f64, long: f64, lo: f64, hi: f64) -> f64 {
    if from + long > hi { (hi - from - long).max(lo - from) } else { (lo - from).max(0.0) }
}

/// Where the options were put, because at the place of the words they did not fit on the screen, and how
/// far that is from there: the words go back to where they stood.
static ASIDE: std::sync::Mutex<Option<((f64, f64), (f64, f64))>> = std::sync::Mutex::new(None);

/// How far aside the window is at this place. Moved since, by hand: then that is its place.
fn aside((x, y): (f64, f64)) -> (f64, f64) {
    let last = ASIDE.lock().map(|a| *a).unwrap_or_default();
    last.filter(|(put, _)| (put.0 - x).abs() < 2.0 && (put.1 - y).abs() < 2.0).map_or((0.0, 0.0), |(_, by)| by)
}

/// Where a box of this size goes: it grows upwards and to both sides from the window as it is now
/// (`now`), or stands `at` a place; and it stays inside the screen, if one is given. All from the top left.
fn subtitle_spot(now: Rect, w: f64, h: f64, screen: Option<Rect>) -> (f64, f64) {
    let by = aside((now.x, now.y));
    let (x, y) = (now.x - by.0 + (now.w - w) / 2.0, now.y - by.1 + now.h - h);
    let by = screen.map_or((0.0, 0.0), |s| (push(x, w, s.x, s.x + s.w), push(y, h, s.y, s.y + s.h)));
    let spot = (x + by.0, y + by.1);
    if let Ok(mut a) = ASIDE.lock() {
        *a = (by != (0.0, 0.0)).then_some((spot, by));
    }
    spot
}

/// Where the words stand, also while the options had to go aside.
pub fn subtitles_home(window: &tauri::WebviewWindow) -> Option<(f64, f64)> {
    let (x, y) = window_place(window)?;
    let by = aside((x, y));
    Some((x - by.0, y - by.1))
}

/// `inside`: all of it has to be on the screen, for there is something to press in it. The words may
/// hang over an edge, where somebody has put them.
pub fn place_subtitles(app: &AppHandle, window: &tauri::WebviewWindow, width: f64, height: f64, at: Option<(f64, f64)>, inside: bool) -> Result<(), String> {
    let first = !window.is_visible().unwrap_or(false);
    // Without the frame Windows lays around it, unseen: set_size leaves that out too, and with it the
    // window went a few pixels to the side with every other size.
    let before = (window_place(window), window.inner_size().map(|s| (s.width as f64, s.height as f64)).unwrap_or_default());
    // Its size and its place in one step: in two it jumps while somebody drags its edge.
    #[cfg(target_os = "macos")]
    if !first {
        return window
            .with_webview(move |wv| unsafe {
                use cocoa::base::{id, nil, YES};
                use cocoa::foundation::NSRect;
                use objc::{class, msg_send, sel, sel_impl};
                let ns = wv.ns_window() as id;
                if ns == nil {
                    return;
                }
                let mut r: NSRect = msg_send![ns, frame];
                // A Mac counts from the bottom of the first screen, everything else here from its top.
                let screens: id = msg_send![class!(NSScreen), screens];
                let first: id = msg_send![screens, firstObject];
                let screen: id = msg_send![ns, screen];
                if first == nil {
                    return;
                }
                let high = { let f: NSRect = msg_send![first, frame]; f.size.height };
                let from_top = |r: NSRect| Rect { x: r.origin.x, y: high - r.origin.y - r.size.height, w: r.size.width, h: r.size.height };
                let around = (inside && screen != nil).then(|| {
                    let (all, free): (NSRect, NSRect) = (msg_send![screen, frame], msg_send![screen, visibleFrame]);
                    // Not under the menu bar, where the camera is; the Dock does no harm.
                    let (all, top) = (from_top(all), from_top(free).y);
                    Rect { y: top, h: all.y + all.h - top, ..all }
                });
                let (x, y) = subtitle_spot(from_top(r), width, height, around);
                (r.origin.x, r.origin.y, r.size.width, r.size.height) = (x, high - y - height, width, height);
                let _: () = msg_send![ns, setFrame: r display: YES];
            })
            .map_err(|e| e.to_string());
    }
    window.set_size(tauri::Size::Logical(tauri::LogicalSize { width, height })).map_err(|e| e.to_string())?;
    let scale = if cfg!(target_os = "macos") { 1.0 } else { window.scale_factor().unwrap_or(1.0).max(0.5) };
    let (w, h) = (width * scale, height * scale);
    // Left where a screen still is, else it is placed anew.
    let screens: Vec<Rect> = window.available_monitors().unwrap_or_default().iter().map(monitor_rect).collect();
    let on = |x: f64, y: f64| screens.iter().find(|r| r.contains(x + w / 2.0, y + h / 2.0)).copied();
    let on_screen = |(x, y): &(f64, f64)| on(*x, *y).is_some();
    let middle = || {
        active_monitor(window).map(|m| {
            let r = monitor_rect(&m);
            // Above the bar with the buttons of most players.
            (r.x + (r.w - w) / 2.0, r.y + r.h - h - (r.h * 0.12))
        })
    };
    let now = if first {
        // What was aside belongs to a window that is gone.
        if let Ok(mut a) = ASIDE.lock() {
            *a = None;
        }
        at.filter(on_screen).or_else(middle).map(|(x, y)| Rect { x, y, w, h })
    } else {
        // Another size: it grows upwards and to both sides.
        let ((x, y), (w, h)) = (before.0.unwrap_or_default(), before.1);
        Some(Rect { x, y, w, h })
    };
    if let Some(now) = now {
        let around = if inside { screens.iter().find(|r| r.contains(now.x + now.w / 2.0, now.y + now.h / 2.0)).copied() } else { None };
        let (x, y) = subtitle_spot(now, w, h, around);
        set_window_pos(window, x, y);
    }
    if first { appear(app, window, true) } else { Ok(()) }
}

/// The top left corner, in the space set_window_pos takes.
pub fn window_place(window: &tauri::WebviewWindow) -> Option<(f64, f64)> {
    let p = window.outer_position().ok()?;
    let s = if cfg!(target_os = "macos") { window.scale_factor().unwrap_or(1.0).max(0.5) } else { 1.0 };
    Some((p.x as f64 / s, p.y as f64 / s))
}

/// Build the transcript overlay ahead of its first use.
///
/// Called when live dictation is ENABLED — at startup if the setting is already on, and the
/// moment the toggle is switched on — not when a dictation begins. It costs a whole WebKit
/// content process (~25MB) and only live mode ever shows it, so users who never turn live
/// dictation on never pay for it; but building it 1.4s before it is shown was too late, and
/// the window appeared as a blank white rectangle while React was still mounting.
#[tauri::command]
pub async fn prepare_transcript_window(app: AppHandle) -> Result<(), String> {
    TRANSCRIPT_WANTED.store(true, std::sync::atomic::Ordering::SeqCst);
    // Built together with the overlay; only right away if the overlay is already there.
    if app.get_webview_window("recording").is_some() {
        ensure_transcript_window(&app);
    }
    Ok(())
}

// Live-transcript overlay: its OWN window, sitting just below the listening pill.
//
// The first attempt grew the pill itself to fit the text. It worked, but the text crowded the
// level bars and the done/cancel buttons — the thing the user is actually looking at while
// speaking. Keeping them separate means the listening indicator is byte-for-byte what it was
// before live dictation existed, and the transcript can be as tall as it likes.
pub fn ensure_transcript_window(app: &AppHandle) {
    if app.get_webview_window("transcript").is_some() {
        return;
    }
    #[allow(unused_mut)]
    let mut builder =
        WebviewWindowBuilder::new(app, "transcript", WebviewUrl::App("index.html#/transcript".into()))
            // WebKit freezes a hidden page after ~30 s by default (see keep_page_awake).
            .background_throttling(tauri::utils::config::BackgroundThrottlingPolicy::Disabled)
            .title("")
            .inner_size(520.0, 74.0)
            .resizable(false)
            .decorations(false)
            .always_on_top(true)
            .focused(false)
            .skip_taskbar(true)
            // Paint the native window in the overlay's own colour BEFORE any web content
            // exists. Without it a window shown before React has mounted is a blank WHITE
            // rectangle — which is exactly what a user saw the moment this window stopped
            // being created at startup.
            .background_color(tauri::window::Color(28, 28, 30, 255))
            .visible(false);

    #[cfg(target_os = "macos")]
    {
        builder = builder.visible_on_all_workspaces(true);
    }
    // Never takes the keys from the app being dictated into (see show_loading).
    #[cfg(not(target_os = "macos"))]
    {
        builder = builder.focusable(false);
    }
    // Its height follows the text (see fixed_size for why it has to be resizable).
    #[cfg(target_os = "linux")]
    {
        builder = builder.resizable(true);
    }

    if let Ok(_window) = build_over_all(|| builder.build()) {
        #[cfg(not(target_os = "macos"))]
        dress_window(&_window);
        #[cfg(target_os = "macos")]
        set_overlay_level(&_window);
        #[cfg(target_os = "macos")]
        round_hud_window(&_window, 16.0);
        #[cfg(target_os = "macos")]
        keep_page_awake(&_window);
    }
}

/// Place it under the listening pill, centred on the same monitor.
fn position_transcript_window(app: &AppHandle) {
    let (Some(rec), Some(tr)) = (
        app.get_webview_window("recording"),
        app.get_webview_window("transcript"),
    ) else {
        return;
    };
    let Some(monitor) = active_monitor(&rec) else { return };
    let (rw, rh) = window_size_in_space(&rec);
    let (tw, th) = window_size_in_space(&tr);

    // Read the pill's actual position rather than recomputing it: the user can choose top,
    // centre or bottom, and guessing would put the transcript in the wrong place for two of
    // the three.
    let (rx, ry) = match rec.outer_position() {
        Ok(p) => {
            #[cfg(target_os = "macos")]
            {
                let sc = rec.scale_factor().unwrap_or(1.0).max(0.5);
                (p.x as f64 / sc, p.y as f64 / sc)
            }
            #[cfg(not(target_os = "macos"))]
            {
                (p.x as f64, p.y as f64)
            }
        }
        Err(_) => {
            let mr = monitor_rect(&monitor);
            (mr.x + (mr.w - rw) / 2.0, mr.y + mr.h / 12.0)
        }
    };
    // Clamp against the monitor CONTAINING the pill, not active_monitor's cursor-based
    // pick: on Windows the cursor may have wandered to another display while the user
    // speaks, and the transcript would detach from the pill onto that display.
    let r = app
        .available_monitors()
        .ok()
        .and_then(|ms| {
            ms.into_iter().map(|m| monitor_rect(&m)).find(|mr| {
                rx >= mr.x && rx < mr.x + mr.w && ry >= mr.y && ry < mr.y + mr.h
            })
        })
        .unwrap_or_else(|| monitor_rect(&monitor));
    let x = (rx + (rw - tw) / 2.0).max(r.x);
    // Below the pill when there is room; above it when the pill sits at the bottom of the
    // screen (the "bottom" popup position) — otherwise the transcript landed off-screen.
    let below = ry + rh + 8.0;
    let y = if below + th <= r.y + r.h { below } else { (ry - th - 8.0).max(r.y) };
    set_window_pos(&tr, x, y);
}

#[tauri::command]
pub async fn show_transcript(app: AppHandle) -> Result<(), String> {
    ensure_transcript_window(&app);
    position_transcript_window(&app);
    if let Some(w) = app.get_webview_window("transcript") {
        let _ = w.set_always_on_top(true);
        #[cfg(target_os = "macos")]
        set_overlay_level(&w);
        #[cfg(target_os = "macos")]
        let _ = w.set_focusable(!crate::popup_keys::quiet());
        // Without the keyboard: the listening pill is where Enter and Esc belong. (Showing it used
        // to take the keyboard, and giving it back brought our app to the front again, over
        // whatever the user had clicked on since starting to speak.) Elsewhere the window
        // is not focusable at all.
        appear(&app, &w, true)?;
    }
    Ok(())
}

/// Grow or shrink the transcript window to fit its text (the webview measures it), clamped,
/// then re-place it: under the pill, or above it when the pill sits at the bottom of the
/// screen, so a taller window never covers the pill or runs off-screen.
#[tauri::command]
pub async fn resize_transcript_window(app: AppHandle, height: f64) -> Result<(), String> {
    if let Some(w) = app.get_webview_window("transcript") {
        // At most ~30% of the screen it is on: a fixed cap was a third of a laptop screen and
        // a sliver of a 4K one. Past the cap the text scrolls inside, always showing the tail.
        let screen_h = w
            .current_monitor()
            .ok()
            .flatten()
            .map(|m| m.size().height as f64 / m.scale_factor().max(0.5))
            .unwrap_or(900.0);
        let max_h = (screen_h * 0.3).clamp(120.0, 320.0);
        let h = height.clamp(74.0, max_h);
        let cur = window_size_in_space(&w).1;
        if (cur - h).abs() < 2.0 {
            return Ok(()); // unchanged: skip the native resize + reposition
        }
        w.set_size(tauri::Size::Logical(tauri::LogicalSize { width: 520.0, height: h }))
            .map_err(|e| e.to_string())?;
        position_transcript_window(&app);
    }
    Ok(())
}

#[tauri::command]
pub async fn hide_transcript(app: AppHandle) -> Result<(), String> {
    match app.get_webview_window("transcript") {
        Some(w) => disappear(&app, &w),
        None => Ok(()),
    }
}

// Recording overlay: small non-activating indicator. `position` = "top" | "center" | "bottom"
// | "notch" (see apply_recording_layout). `beside`: it is being tried in Settings, which stays
// where it is, because the words appear there.
#[tauri::command]
pub async fn show_recording(app: AppHandle, position: Option<String>, size: Option<String>, place: Option<Place>, beside: Option<bool>) -> Result<(), String> {
    #[cfg(target_os = "macos")]
    let beside = beside.unwrap_or(false);
    #[cfg(not(target_os = "macos"))]
    let _ = beside;
    set_recording_size(size.as_deref());
    *OVERLAY_HIDDEN_AT.lock().unwrap_or_else(|e| e.into_inner()) = None;
    #[cfg(target_os = "windows")]
    win_notch::fit(&app, "recording", position.as_deref() == Some("notch")).await;
    ensure_recording_window(&app);
    if let Some(window) = app.get_webview_window("recording") {
        end_small_notch(&window);
        apply_recording_layout(&app, &window, position.as_deref().unwrap_or("top"), place);
        let _ = window.set_always_on_top(true);
        #[cfg(target_os = "macos")]
        {
            overlay_motion::GEN.fetch_add(1, std::sync::atomic::Ordering::SeqCst);
            let layout = RECORDING_LAYOUT.lock().map(|g| *g).unwrap_or(PILL_LAYOUT);
            let shape = (layout.notch, position.as_deref() == Some("bottom"));
            *overlay_motion::SHAPE.lock().unwrap_or_else(|e| e.into_inner()) = shape;
        }
        // macOS orders the window in itself (collapsed, then opening out): show() here would
        // put it on screen at full size for a frame first.
        #[cfg(target_os = "macos")]
        if window.ns_window().is_err() {
            window.show().map_err(|e| e.to_string())?;
        }
        #[cfg(not(target_os = "macos"))]
        window.show().map_err(|e| e.to_string())?;
        // macOS: the app underneath keeps the keyboard, and the popup borrows the few keys it needs
        // (popup_keys.rs). Where that cannot be, our app comes to the front with the popup.
        #[cfg(target_os = "macos")]
        let keyboard = beside || !crate::popup_keys::borrow(&app);
        #[cfg(target_os = "macos")]
        {
            crate::popup_keys::set_quiet(!keyboard);
            let _ = window.set_focusable(keyboard); // its buttons take clicks all the same
        }
        #[cfg(not(target_os = "macos"))]
        let keyboard = true;
        #[cfg(target_os = "macos")]
        {
            // Activate only after the overlay is on screen on THIS desktop. Otherwise macOS
            // switches to the desktop that holds the Settings window. See the function above.
            present_overlay_on_active_space(&app, "recording", beside, keyboard);
            overlay_motion::LEAVING.store(false, std::sync::atomic::Ordering::SeqCst);
        }
        if keyboard {
            let _ = window.set_focus();
        }
        #[cfg(target_os = "macos")]
        set_overlay_level(&window); // keep it floating above everything
        #[cfg(target_os = "macos")]
        hold_in_notch(&app, &window);
        // Re-focus shortly after: activation is asynchronous, and if another of our windows
        // (e.g. settings) grabs key status first, Enter/Esc would land there instead. The
        // same asynchrony can let a raised window slip back up, so re-apply the ordering too.
        let w = window.clone();
        #[cfg(target_os = "macos")]
        let app2 = app.clone();
        std::thread::spawn(move || {
            std::thread::sleep(std::time::Duration::from_millis(200));
            if keyboard {
                let _ = w.set_focus();
            }
            #[cfg(target_os = "macos")]
            {
                if keyboard {
                    order_back_other_windows(&app2, "recording", beside);
                }
                hold_in_notch(&app2, &w);
            }
        });
    }
    Ok(())
}

#[tauri::command]
pub async fn hide_recording(app: AppHandle) -> Result<(), String> {
    #[cfg(target_os = "macos")]
    crate::popup_keys::end(&app);
    if let Some(window) = app.get_webview_window("recording") {
        // Leave the way it came (see overlay_motion), then hide. A show that arrives during the
        // exit wins: this hide then does nothing.
        #[cfg(target_os = "macos")]
        {
            use std::sync::atomic::Ordering;
            let gen = overlay_motion::GEN.fetch_add(1, Ordering::SeqCst) + 1;
            overlay_motion::LEAVING.store(true, Ordering::SeqCst);
            let shape = *overlay_motion::SHAPE.lock().unwrap_or_else(|e| e.into_inner());
            if let Ok(ptr) = window.ns_window() {
                let ns = ptr as usize;
                let animating = on_main(&app, move || unsafe {
                    use cocoa::base::{id, BOOL, YES};
                    use objc::{msg_send, sel, sel_impl};
                    let ns = ns as id;
                    let visible: BOOL = msg_send![ns, isVisible];
                    // The notch's page has already folded its shape away before asking to hide.
                    if visible != YES || shape.0 {
                        return false;
                    }
                    let frame: cocoa::foundation::NSRect = msg_send![ns, frame];
                    let to = overlay_motion::offset(frame, shape.1);
                    overlay_motion::animate(ns, to, 0.0, overlay_motion::OUT_SECS, overlay_motion::OUT_CURVE);
                    true
                })
                .unwrap_or(false);
                if animating {
                    std::thread::sleep(std::time::Duration::from_millis((overlay_motion::OUT_SECS * 1000.0) as u64 + 20));
                    if overlay_motion::GEN.load(Ordering::SeqCst) != gen {
                        return Ok(());
                    }
                }
            }
        }
        window.hide().map_err(|e| e.to_string())?;
        end_small_notch(&window);
        *OVERLAY_HIDDEN_AT.lock().unwrap_or_else(|e| e.into_inner()) = Some(std::time::Instant::now());
    }
    #[cfg(target_os = "macos")]
    restore_hidden_for_overlay(&app);
    Ok(())
}

/// System sounds a user can pick for the voice start and finish cues (Settings › Voice).
/// Names only, matched against this list, so a stored setting can never become a path.
#[cfg(target_os = "macos")]
const MAC_SOUNDS: &[&str] = &[
    "Tink", "Pop", "Ping", "Glass", "Purr", "Bottle", "Frog", "Funk", "Hero", "Morse", "Submarine", "Blow", "Sosumi", "Basso",
];
#[cfg(target_os = "windows")]
const WIN_SOUNDS: &[(&str, &str)] = &[
    ("Tink", "Windows Notify System Generic.wav"),
    ("Pop", "Windows Ding.wav"),
    ("Ping", "Windows Notify Email.wav"),
    ("Glass", "Windows Notify Calendar.wav"),
    ("Purr", "Windows Notify Messaging.wav"),
    ("Hero", "tada.wav"),
    ("Basso", "Windows Critical Stop.wav"),
];

// Play system sound for feedback. `name` picks a specific sound (falls back to the type's
// default when it is unknown); `wait` returns only once it has played, bounded, for a caller
// that must not cut it short (voice start mutes the system output right after its chime).
/// How much of the start chime plays before the voice start mutes the Mac (play_sound wait).
#[cfg(target_os = "macos")]
const CHIME_HEARD_MS: u64 = 380;

/// Plays a sound file in-process with NSSound on the main thread. Returns its duration in
/// seconds once playback has started, or None when NSSound cannot play it (afplay is used
/// then). Each file's NSSound is kept: releasing it would stop playback. NSSound itself only goes
/// softer, so above 100 percent the sound is read, made louder and played from memory.
#[cfg(target_os = "macos")]
async fn play_nssound(app: &tauri::AppHandle, path: &str) -> Option<f64> {
    use cocoa::base::{id, nil, NO, YES};
    use cocoa::foundation::NSString;
    use objc::{class, msg_send, sel, sel_impl};
    use std::collections::HashMap;
    use std::sync::Mutex;
    /// By file: the level it was made for (100 = the file itself) and the NSSound.
    static SOUNDS: Mutex<Option<HashMap<String, (u32, usize)>>> = Mutex::new(None);

    let percent = crate::sound::percent();
    let level = percent.max(100);
    let volume: f32 = crate::sound::gain(percent).min(1.0);
    let ready = SOUNDS.lock().unwrap_or_else(|e| e.into_inner()).as_ref().and_then(|m| m.get(path)).is_some_and(|s| s.0 == level);
    let louder = if level > 100 && !ready {
        std::fs::read(path).ok().and_then(|file| crate::sound::at_level(&file, crate::sound::gain(level)))
    } else {
        None
    };

    let (tx, rx) = std::sync::mpsc::channel::<Option<f64>>();
    let path = path.to_string();
    let ran = app.run_on_main_thread(move || {
        let result = unsafe {
            let mut cache = SOUNDS.lock().unwrap_or_else(|e| e.into_inner());
            let map = cache.get_or_insert_with(HashMap::new);
            let snd: id = match map.get(&path) {
                Some(&(made, p)) if made == level => p as id,
                old => {
                    if let Some(&(_, p)) = old {
                        let old = p as id;
                        let _: cocoa::base::BOOL = msg_send![old, stop];
                        let _: () = msg_send![old, release];
                        map.remove(&path);
                    }
                    let alloc: id = msg_send![class!(NSSound), alloc];
                    let snd: id = if let Some(wav) = &louder {
                        let data: id = msg_send![class!(NSData), dataWithBytes: wav.as_ptr() as *const std::ffi::c_void length: wav.len()];
                        msg_send![alloc, initWithData: data]
                    } else {
                        let ns_path = NSString::alloc(nil).init_str(&path);
                        let snd: id = msg_send![alloc, initWithContentsOfFile: ns_path byReference: YES];
                        let _: () = msg_send![ns_path, release];
                        snd
                    };
                    if snd != nil {
                        map.insert(path.clone(), (level, snd as usize));
                    }
                    snd
                }
            };
            if snd == nil {
                None
            } else {
                // Still playing from a quick re-press: restart it from the top.
                let _: cocoa::base::BOOL = msg_send![snd, stop];
                let _: () = msg_send![snd, setVolume: volume];
                let ok: cocoa::base::BOOL = msg_send![snd, play];
                let duration: f64 = msg_send![snd, duration];
                if ok == NO { None } else { Some(duration) }
            }
        };
        let _ = tx.send(result);
    });
    if ran.is_err() {
        return None;
    }
    // The main thread is normally idle; never hold a voice start behind a busy one.
    tauri::async_runtime::spawn_blocking(move || rx.recv_timeout(std::time::Duration::from_millis(400)).ok().flatten())
        .await
        .ok()
        .flatten()
}

/// The files behind the sounds a user can pick, for the test that every one can change its level.
#[cfg(all(test, target_os = "macos"))]
pub fn sound_files() -> Vec<String> {
    MAC_SOUNDS.iter().map(|n| format!("/System/Library/Sounds/{n}.aiff")).collect()
}
#[cfg(all(test, target_os = "windows"))]
pub fn sound_files() -> Vec<String> {
    WIN_SOUNDS.iter().map(|(_, f)| format!(r"C:\Windows\Media\{f}")).collect()
}

/// How loud the app's own sounds are, in percent (Settings). The computer's volume stays as it is.
#[tauri::command]
pub fn set_sound_volume(percent: u32) {
    crate::sound::set_percent(percent);
}

#[tauri::command]
#[cfg_attr(not(target_os = "macos"), allow(unused_variables))]
pub async fn play_sound(app: tauri::AppHandle, sound_type: String, name: Option<String>, wait: Option<bool>) -> Result<(), String> {
    let default = match sound_type.as_str() {
        "start" => "Tink",
        "success" => "Glass",
        "error" => "Basso",
        _ => "Pop",
    };
    #[cfg(target_os = "macos")]
    {
        let sound_name = name
            .as_deref()
            .filter(|n| MAC_SOUNDS.contains(n))
            .unwrap_or(default);

        let path = format!("/System/Library/Sounds/{}.aiff", sound_name);

        // In-process first (NSSound). afplay is a new process that also has to wake the audio
        // device: it measured 0.9-1.4s from spawn to exit for the 0.56s "Tink", and the voice
        // start waits for this call before it mutes the Mac. Music then kept playing for one
        // to two seconds after the shortcut, by a different amount every time. NSSound starts
        // in tens of milliseconds, and its start time is known, so `wait` can be a fixed
        // stretch of the chime instead of the life of a process.
        if let Some(duration) = play_nssound(&app, &path).await {
            if wait.unwrap_or(false) {
                // Long enough for the chime to be heard (its attack is in the first ~100ms),
                // short enough that background audio is muted almost at once.
                let ms = (duration * 1000.0).clamp(0.0, CHIME_HEARD_MS as f64) as u64;
                let _ = tauri::async_runtime::spawn_blocking(move || std::thread::sleep(std::time::Duration::from_millis(ms))).await;
            }
            return Ok(());
        }

        // afplay directly. Going through osascript -> sh -> afplay cost three processes and
        // ~175ms of AppleScript start-up before the sound, which made the "start" cue land
        // after the action it was announcing.

        // Reap it. Rust's Child has no Drop that waits, so a spawn-and-forget leaves a zombie
        // for the lifetime of the app — and this fires on every translate start, success and
        // error. A long-running menu-bar app accumulates them until fork() starts failing for
        // the whole login session, which then breaks unrelated programs and looks like
        // anything but a sound effect.
        if let Ok(mut child) = Command::new("/usr/bin/afplay").arg("-v").arg(crate::sound::gain(crate::sound::percent()).to_string()).arg(&path).spawn() {
            let (tx, rx) = std::sync::mpsc::channel();
            std::thread::spawn(move || {
                let _ = child.wait();
                let _ = tx.send(());
            });
            if wait.unwrap_or(false) {
                // Bounded: the longest picker sound is ~1.5s; never hold a voice start longer.
                let _ = tauri::async_runtime::spawn_blocking(move || rx.recv_timeout(std::time::Duration::from_millis(1600))).await;
            }
        }
    }

    #[cfg(target_os = "windows")]
    {
        let file = name
            .as_deref()
            .and_then(|n| WIN_SOUNDS.iter().find(|(k, _)| *k == n).map(|(_, f)| *f))
            .unwrap_or(match sound_type.as_str() {
                "start" => "Windows Notify System Generic.wav",
                "success" => "Windows Notify Calendar.wav",
                "error" => "Windows Critical Stop.wav",
                _ => "Windows Ding.wav",
            });
        let _ = default;
        let sound_file = format!(r"C:\Windows\Media\{}", file);
        // In-process: starting PowerShell for each sound took most of a second, so the start
        // sound came after the moment it announces.
        let (tx, rx) = std::sync::mpsc::channel();
        std::thread::spawn(move || {
            use windows::Win32::Foundation::HMODULE;
            use windows::Win32::Media::Audio::{PlaySoundW, SND_FILENAME, SND_MEMORY, SND_NODEFAULT, SND_SYNC};
            // PlaySound has no volume of its own: another level is played from a copy in memory.
            let percent = crate::sound::percent();
            let changed = if percent == 100 {
                None
            } else {
                std::fs::read(&sound_file).ok().and_then(|file| crate::sound::at_level(&file, crate::sound::gain(percent)))
            };
            let _ = unsafe {
                match &changed {
                    // SND_SYNC: the copy is in use until this returns.
                    Some(wav) => PlaySoundW(windows::core::PCWSTR(wav.as_ptr().cast()), HMODULE::default(), SND_MEMORY | SND_SYNC | SND_NODEFAULT),
                    None => PlaySoundW(&windows::core::HSTRING::from(sound_file), HMODULE::default(), SND_FILENAME | SND_SYNC | SND_NODEFAULT),
                }
            };
            let _ = tx.send(());
        });
        if wait.unwrap_or(false) {
            // Long enough to be heard; the caller mutes the speakers next.
            let _ = tauri::async_runtime::spawn_blocking(move || rx.recv_timeout(std::time::Duration::from_millis(450))).await;
        }
        dlog!("[play_sound] Windows: Playing sound type: {}", sound_type);
    }

    #[cfg(not(any(target_os = "macos", target_os = "windows")))]
    let _ = (default, name, wait);

    Ok(())
}

/// What macOS currently grants us. Reported so Settings can show the truth instead of a
/// permanent "if it isn't working, try…" paragraph that is wrong half the time.
///
/// This matters more here than in a normally-signed app. Read straight out of the TCC
/// database, our microphone grant stores this requirement:
///
///   FADE0C00 00000028 00000001 00000008 00000014 C9A1BC25…   (opcode 8 = cdhash, 20 bytes)
///
/// while every certificate-signed app on the same machine stores opcode 2 — an identifier
/// plus certificate anchor. Ours is bound to the binary's own hash, so every update looks
/// like a different app: the row survives with auth_value=2, System Settings keeps drawing
/// the toggle ON, and the system denies anyway because it evaluates the requirement rather
/// than the row. These APIs run that same evaluation, so they report the truth the settings
/// panel does not.
///
/// Caveat for dev builds: a binary launched from a terminal has its TCC request attributed
/// to the RESPONSIBLE process (the terminal), so `pnpm tauri:dev` reports the terminal's
/// grants, not its own. Users never hit that path.
#[derive(serde::Serialize, Default)]
pub struct PermissionStatus {
    /// Accessibility (keystroke simulation). false = shortcuts cannot type into other apps.
    pub accessibility: bool,
    /// "granted" | "denied" | "restricted" | "undetermined" | "unknown". Anything other
    /// than "granted" means voice will record silence.
    pub microphone: String,
}

#[tauri::command]
pub fn permission_status() -> PermissionStatus {
    #[cfg(target_os = "macos")]
    {
        use objc::runtime::Object;
        use objc::{msg_send, sel, sel_impl};

        // AXIsProcessTrusted asks without prompting; the prompting variant would pop a dialog
        // every time Settings opened. Apple declares it Boolean — an unsigned byte, not _Bool.
        #[link(name = "ApplicationServices", kind = "framework")]
        extern "C" {
            fn AXIsProcessTrusted() -> u8;
        }
        // Referencing the exported AVMediaTypeAudio constant does two jobs: it IS the media
        // type string without allocating one — the alloc/init NSString it replaces was +1
        // retained and never released, leaking once per poll — and it is a real linker
        // symbol, so AVFoundation cannot silently fail to link the way an empty extern block
        // permits.
        #[link(name = "AVFoundation", kind = "framework")]
        extern "C" {
            static AVMediaTypeAudio: *const Object;
        }
        let accessibility = unsafe { AXIsProcessTrusted() != 0 };

        // authorizationStatusForMediaType: only READS the stored decision. Opening the mic is
        // what triggers the permission prompt, and that must stay tied to the user pressing
        // the shortcut, never to viewing a settings page.
        //
        // Class::get, not class!(): the macro PANICS on a missing class, and this crate builds
        // with panic = "abort", so one absent class would take the entire app down — on a path
        // the Settings window polls. Reporting "unknown" is the honest failure.
        let microphone = objc::rc::autoreleasepool(|| unsafe {
            match objc::runtime::Class::get("AVCaptureDevice") {
                None => "unknown".to_string(),
                Some(cls) => {
                    // AVAuthorizationStatus is NS_ENUM(NSInteger, …): isize is right by
                    // construction rather than by 64-bit coincidence.
                    let status: isize =
                        msg_send![cls, authorizationStatusForMediaType: AVMediaTypeAudio];
                    match status {
                        0 => "undetermined",
                        1 => "restricted", // policy/MDM — the user CANNOT grant this one
                        2 => "denied",
                        3 => "granted",
                        _ => "unknown",
                    }
                    .to_string()
                }
            }
        });

        return PermissionStatus { accessibility, microphone };
    }

    #[cfg(not(target_os = "macos"))]
    {
        // Windows and Linux have no equivalent gate for either capability.
        PermissionStatus { accessibility: true, microphone: "granted".into() }
    }
}

/// Ask macOS for microphone access NOW, so the permission prompt appears from Settings instead
/// of in the middle of a first dictation. Native (AVCaptureDevice) rather than getUserMedia in
/// the Settings webview, which can fail without ever showing the prompt. Does nothing visible
/// when the grant was already decided either way; the Settings card handles those states.
#[tauri::command]
pub async fn request_microphone_access() -> Result<(), String> {
    #[cfg(target_os = "macos")]
    unsafe {
        use block::ConcreteBlock;
        use objc::runtime::{Object, BOOL, YES};
        use objc::{msg_send, sel, sel_impl};
        #[link(name = "AVFoundation", kind = "framework")]
        extern "C" {
            static AVMediaTypeAudio: *const Object;
        }
        // Class::get, not class!(): the macro panics on a missing class, and release builds
        // abort on panic.
        let Some(cls) = objc::runtime::Class::get("AVCaptureDevice") else {
            return Err("AVCaptureDevice unavailable".into());
        };
        let handler = ConcreteBlock::new(|granted: BOOL| {
            crate::diag::log("perm", if granted == YES { "microphone allowed from prompt" } else { "microphone refused from prompt" });
        })
        .copy();
        let _: () = msg_send![cls, requestAccessForMediaType: AVMediaTypeAudio completionHandler: &*handler];
    }
    Ok(())
}

/// Ask for Accessibility in one step, the first time and after an old grant went stale.
///
/// macOS ties the grant to the app's code signature. When that signature changes (an
/// ad-hoc local build, or an update from before the stable certificate), the entry stays in
/// the list with its switch on, but macOS no longer honours it; switching it off and on does
/// not help, only removing it with − and adding it again does. This does the − part itself:
/// `tccutil reset` drops this app's entry, then the prompt adds it back for the running
/// build, so the user only has to switch it on in the list that opens.
/// Never touches a grant that works: it returns at once when the app is already trusted.
#[tauri::command]
pub async fn request_accessibility(app: AppHandle) -> Result<bool, String> {
    #[cfg(target_os = "macos")]
    {
        use core_foundation::base::TCFType;
        use core_foundation::boolean::CFBoolean;
        use core_foundation::dictionary::CFDictionary;
        use core_foundation::string::{CFString, CFStringRef};
        use core_foundation_sys::dictionary::CFDictionaryRef;
        #[link(name = "ApplicationServices", kind = "framework")]
        extern "C" {
            fn AXIsProcessTrusted() -> u8;
            fn AXIsProcessTrustedWithOptions(options: CFDictionaryRef) -> u8;
            static kAXTrustedCheckOptionPrompt: CFStringRef;
        }
        if unsafe { AXIsProcessTrusted() } != 0 {
            return Ok(true);
        }
        // A tap left over from when the grant still worked must be out of the input chain
        // before the entry is reset, or the Mac's clicks and keys stall behind it.
        crate::mouse_hook::release_tap("resetting Accessibility");
        let id = app.config().identifier.clone();
        let reset = tauri::async_runtime::spawn_blocking(move || {
            Command::new("/usr/bin/tccutil").args(["reset", "Accessibility", &id]).output()
        })
        .await
        .map_err(|e| e.to_string())?;
        match reset {
            Ok(out) if out.status.success() => crate::diag::log("perm", "accessibility entry reset"),
            Ok(out) => crate::diag::log("perm", &format!("accessibility reset refused ({})", out.status)),
            Err(e) => crate::diag::log("perm", &format!("tccutil failed to start: {e}")),
        }
        // The prompting check is what puts the running build back in the list.
        let trusted = unsafe {
            let key = CFString::wrap_under_get_rule(kAXTrustedCheckOptionPrompt);
            let opts = CFDictionary::from_CFType_pairs(&[(key.as_CFType(), CFBoolean::true_value().as_CFType())]);
            AXIsProcessTrustedWithOptions(opts.as_concrete_TypeRef()) != 0
        };
        if !trusted {
            open_accessibility_settings().await?;
        }
        return Ok(trusted);
    }
    #[cfg(not(target_os = "macos"))]
    {
        let _ = app;
        Ok(true)
    }
}

// Open macOS Accessibility Settings
#[tauri::command]
pub async fn open_accessibility_settings() -> Result<(), String> {
    #[cfg(target_os = "macos")]
    {
        let mut child = Command::new("open")
            .arg("x-apple.systempreferences:com.apple.preference.security?Privacy_Accessibility")
            .spawn()
            .map_err(|e| e.to_string())?;
        std::thread::spawn(move || {
            let _ = child.wait();
        });
    }
    
    #[cfg(not(target_os = "macos"))]
    {
        // No-op on other platforms
    }
    
    Ok(())
}

/// "Allow microphone" when the grant reads as denied. Like Accessibility, the grant is keyed to
/// the code signature: after it changes, the switch in System Settings can still be on while
/// macOS answers "denied" for this build. Dropping this app's entry (`tccutil reset`, this app
/// only) makes the next request show macOS's own Allow prompt again, so nobody has to remove
/// and re-add anything. If the reset is refused, the Microphone page opens instead.
#[tauri::command]
pub async fn fix_microphone(app: AppHandle) -> Result<(), String> {
    #[cfg(target_os = "macos")]
    {
        let id = app.config().identifier.clone();
        let ok = tauri::async_runtime::spawn_blocking(move || {
            Command::new("/usr/bin/tccutil").args(["reset", "Microphone", &id]).output()
        })
        .await
        .map_err(|e| e.to_string())?
        .map(|o| o.status.success())
        .unwrap_or(false);
        crate::diag::log("perm", if ok { "microphone entry reset" } else { "microphone reset refused" });
        if !ok {
            return open_microphone_settings().await;
        }
        return request_microphone_access().await;
    }
    #[cfg(not(target_os = "macos"))]
    {
        let _ = app;
        Ok(())
    }
}

/// Open System Settings at Privacy & Security › Microphone. Used by the permission banner
/// when the grant was denied (an unsigned update used to revoke it silently).
#[tauri::command]
pub async fn open_microphone_settings() -> Result<(), String> {
    #[cfg(target_os = "macos")]
    {
        let mut child = Command::new("open")
            .arg("x-apple.systempreferences:com.apple.preference.security?Privacy_Microphone")
            .spawn()
            .map_err(|e| e.to_string())?;
        std::thread::spawn(move || {
            let _ = child.wait();
        });
    }
    #[cfg(target_os = "windows")]
    crate::files::explorer().arg("ms-settings:privacy-microphone").spawn().map_err(|e| e.to_string())?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    /// A Mac, one display to its right and one above it, from below as macOS counts.
    #[test]
    fn a_window_let_go_over_two_screens() {
        let all = [Rect { x: 0.0, y: 0.0, w: 1728.0, h: 1117.0 }, Rect { x: 1728.0, y: 680.0, w: 2560.0, h: 1440.0 }, Rect { x: -832.0, y: 1117.0, w: 2560.0, h: 1440.0 }];
        let popup = |x, y| Rect { x, y, w: 376.0, h: 86.0 };
        assert_eq!(onto_one_screen(popup(1600.0, 900.0), (1800.0, 950.0), &all), Some((1728.0, 900.0)), "to the right one");
        assert_eq!(onto_one_screen(popup(1600.0, 900.0), (1700.0, 950.0), &all), Some((1352.0, 900.0)), "back to the Mac");
        assert_eq!(onto_one_screen(popup(400.0, 1080.0), (500.0, 1100.0), &all), Some((400.0, 1031.0)), "below the one above");
        assert_eq!(onto_one_screen(popup(400.0, 300.0), (500.0, 350.0), &all), None);
        assert_eq!(onto_one_screen(popup(-200.0, 300.0), (50.0, 350.0), &all), None, "partly out of sight, but on one screen");
    }

    #[test]
    fn the_options_stay_on_the_screen_and_the_words_come_back() {
        let screen = Rect { x: 0.0, y: 30.0, w: 1440.0, h: 870.0 };
        let (words, options) = ((620.0, 118.0), (520.0, 330.0));
        let at = |(x, y): (f64, f64), (w, h): (f64, f64)| Rect { x, y, w, h };
        // Low in the middle, at the top, at the left, at the right, hanging below the bottom, and in a corner.
        for home in [(410.0, 640.0), (410.0, 34.0), (-200.0, 400.0), (1200.0, 400.0), (410.0, 850.0), (1300.0, 40.0)] {
            let (x, y) = subtitle_spot(at(home, words), options.0, options.1, Some(screen));
            assert!(x >= 0.0 && x + options.0 <= 1440.0 && y >= 30.0 && y + options.1 <= 900.0, "{home:?}: {x}, {y}");
            // One of the lists is higher still, and then the words again.
            let list = subtitle_spot(at((x, y), options), 520.0, 390.0, Some(screen));
            assert!(list.1 >= 30.0 && list.1 + 390.0 <= 900.0);
            assert_eq!(subtitle_spot(at(list, (520.0, 390.0)), words.0, words.1, None), home);
        }
        // Low in the middle nothing is pushed: it grows upwards and to both sides.
        assert_eq!(subtitle_spot(at((410.0, 640.0), words), options.0, options.1, Some(screen)), (460.0, 428.0));
        // Dragged while the options were aside: that is its place now.
        let put = subtitle_spot(at((410.0, 34.0), words), options.0, options.1, Some(screen));
        assert_eq!(aside(put), (0.0, 30.0 - (34.0 + 118.0 - 330.0)));
        assert_eq!(subtitle_spot(at((700.0, 300.0), options), words.0, words.1, None), (650.0, 512.0));
        assert_eq!(aside((700.0, 300.0)), (0.0, 0.0));
        // Longer than the screen: its beginning is seen.
        assert_eq!(push(-50.0, 2000.0, 0.0, 1440.0), 50.0);
    }
}
