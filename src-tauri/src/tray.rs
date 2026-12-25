use tauri::{
    image::Image,
    menu::{IsMenuItem, Menu, MenuItem, PredefinedMenuItem},
    tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent},
    AppHandle, Listener, Runtime,
};
use std::sync::Mutex;

// The menu is rebuilt from scratch whenever something on it changes, so it keeps the last
// shortcut set and the update it is offering (if any) here.
static LAST_SHORTCUTS: Mutex<Option<TrayShortcuts>> = Mutex::new(None);
/// This computer can listen to its own sound (set by main.rs before the menu is built).
pub static SUBTITLES: std::sync::atomic::AtomicBool = std::sync::atomic::AtomicBool::new(false);
static UPDATE_VERSION: Mutex<Option<String>> = Mutex::new(None);

// Current shortcut set + which optional features are on. Sent from the frontend (App.tsx)
// on settings load + whenever a shortcut/toggle changes, so the tray menu always shows the
// user's ACTUAL (customized) shortcuts — not hardcoded defaults.
#[derive(serde::Deserialize, Clone)]
struct TrayShortcuts {
    translate: String,
    popup: String,
    enhance: String,
    voice: String,
    #[serde(rename = "voiceOriginal")]
    voice_original: String,
    // Labels saved by an older version do not have it.
    #[serde(rename = "voiceEdit", default)]
    voice_edit: String,
    #[serde(default)]
    subtitles: String,
    #[serde(rename = "voiceEnabled")]
    voice_enabled: bool,
}

impl Default for TrayShortcuts {
    fn default() -> Self {
        Self {
            // Ctrl+Alt+T opens a terminal on most Linux desktops (constants.ts has the same rule).
            translate: if cfg!(target_os = "linux") { "CommandOrControl+Alt+R" } else { "CommandOrControl+Alt+T" }.into(),
            popup: "CommandOrControl+Alt+P".into(),
            enhance: "CommandOrControl+Alt+E".into(),
            voice: "CommandOrControl+Alt+V".into(),
            voice_original: "CommandOrControl+Alt+Shift+V".into(),
            voice_edit: "CommandOrControl+Alt+Shift+E".into(),
            subtitles: "CommandOrControl+Alt+Shift+U".into(),
            voice_enabled: true,
        }
    }
}

// Only a keyboard combo is a menu accelerator. A mouse button ("Mouse3", "Hold3+Mouse0") or a
// modifier tap ("DoubleTap+RightAlt", "Tap+RightAlt") fails to parse, and one bad accelerator made
// build_tray_menu fail, so the tray silently kept its old (default) shortcut labels.
fn acc(s: &str) -> Option<&str> {
    let native = s.split('+').any(|p| p.starts_with("Mouse") || p.starts_with("Hold") || p == "DoubleTap" || p == "Tap");
    if s.trim().is_empty() || native {
        None
    } else {
        Some(s)
    }
}

fn show_settings<R: Runtime>(app: &AppHandle<R>) {
    crate::commands::reveal_settings(app);
}

// Build the tray menu: an app-name header, then each feature with its shortcut shown as the
// accelerator (feature rows are DISABLED = informational — they exist so you can see what each
// shortcut does; the real trigger is the global shortcut, since clicking here would act on the
// tray, not your target app), then Open Settings + Quit.
fn build_tray_menu<R: Runtime>(app: &AppHandle<R>, s: &TrayShortcuts) -> tauri::Result<Menu<R>> {
    let title = MenuItem::with_id(app, "title", "VibeTranslate", false, None::<&str>)?;
    let sep1 = PredefinedMenuItem::separator(app)?;
    let f_translate = MenuItem::with_id(app, "f_translate", "Translate & Replace", false, acc(&s.translate))?;
    let f_popup = MenuItem::with_id(app, "f_popup", "Popup Translate", false, acc(&s.popup))?;
    let f_enhance = MenuItem::with_id(app, "f_enhance", "Improve Text", false, acc(&s.enhance))?;
    let f_voice = MenuItem::with_id(app, "f_voice", "Voice → Translate", false, acc(&s.voice))?;
    let f_voice_orig = MenuItem::with_id(app, "f_voice_orig", "Voice → Dictation", false, acc(&s.voice_original))?;
    let f_voice_edit = MenuItem::with_id(app, "f_voice_edit", "Voice → Edit Selection", false, acc(&s.voice_edit))?;
    let sep2 = PredefinedMenuItem::separator(app)?;
    // The one feature that needs no app in front: it can be started from here.
    let subtitles = MenuItem::with_id(app, "subtitles", "Live Subtitles", true, acc(&s.subtitles))?;
    let sep3 = PredefinedMenuItem::separator(app)?;
    // "Check for Updates…", or, once a newer version is known, an offer to install it: the
    // update dialog lives in Settings, which is usually closed, so this is where it is seen.
    let update_label = match UPDATE_VERSION.lock().unwrap_or_else(|e| e.into_inner()).as_deref() {
        Some(v) => format!("Update to {v}…"),
        None => "Check for Updates…".to_string(),
    };
    let updates = MenuItem::with_id(app, "check_updates", update_label, true, None::<&str>)?;
    let open = MenuItem::with_id(app, "settings", "Open Settings", true, None::<&str>)?;
    let quit = MenuItem::with_id(app, "quit", "Quit", true, None::<&str>)?;

    let mut items: Vec<&dyn IsMenuItem<R>> = vec![&title, &sep1, &f_translate, &f_popup, &f_enhance];
    if s.voice_enabled {
        items.push(&f_voice);
        items.push(&f_voice_orig);
        items.push(&f_voice_edit);
    }
    items.push(&sep2);
    if SUBTITLES.load(std::sync::atomic::Ordering::Relaxed) {
        items.push(&subtitles);
        items.push(&sep3);
    }
    items.push(&updates);
    items.push(&open);
    items.push(&quit);

    Menu::with_items(app, &items)
}

pub fn setup_tray<R: Runtime>(app: &tauri::App<R>) -> Result<(), Box<dyn std::error::Error>> {
    let handle = app.handle().clone();
    let menu = build_tray_menu(&handle, &TrayShortcuts::default())?;

    // Load the tray icon. EMBED it at compile time (include_bytes! resolves relative to THIS
    // source file, so it always finds src-tauri/icons/tray-icon.png) instead of a runtime
    // relative path — the old from_path("icons/tray-icon.png") resolved against the process CWD,
    // which in a bundled app isn't the icons dir, so it silently fell back to the full-colour
    // app icon and rendered as a blank box under macOS template mode.
    // macOS gets the black glyph as a TEMPLATE (the OS recolours it per menu-bar theme).
    // Windows has no template concept, and its taskbar is light or dark: the black glyph was
    // invisible on a dark one, the white one on a light one (the Windows 11 default). The app's
    // own icon brings its background along. Linux panels are dark: the white glyph.
    #[cfg(target_os = "macos")]
    let icon = Image::from_bytes(include_bytes!("../icons/tray-icon.png"))
        .unwrap_or_else(|_| app.default_window_icon().unwrap().clone());
    #[cfg(target_os = "windows")]
    let icon = Image::from_bytes(include_bytes!("../icons/32x32.png"))
        .unwrap_or_else(|_| app.default_window_icon().unwrap().clone());
    #[cfg(target_os = "linux")]
    let icon = Image::from_bytes(include_bytes!("../icons/tray-icon-light.png"))
        .unwrap_or_else(|_| app.default_window_icon().unwrap().clone());

    #[allow(unused_mut)] // mut needed for macOS icon_as_template
    let mut builder = TrayIconBuilder::with_id("main")
        .icon(icon)
        .tooltip("VibeTranslate")
        .menu(&menu)
        // Left-click opens the app directly (the natural primary action); the menu appears on right-click.
        .show_menu_on_left_click(false)
        .on_tray_icon_event(|tray, event| {
            if let TrayIconEvent::Click {
                button: MouseButton::Left,
                button_state: MouseButtonState::Up,
                ..
            } = event
            {
                show_settings(tray.app_handle());
            }
        })
        .on_menu_event(|app, event| match event.id.as_ref() {
            "settings" => {
                show_settings(app);
            }
            "subtitles" => {
                let _ = tauri::Emitter::emit(app, "tray-subtitles", ()); // main.rs opens or closes them
            }
            "check_updates" => {
                // Settings runs the check and shows the update dialog (or "up to date").
                crate::commands::request_update_check(app);
            }
            "quit" => {
                // Same reason as commands::quit_app: never leave the machine muted.
                crate::sound_off::release_mute_if_held();
                // process::exit never unwinds, so the TrayIcon is never dropped — and on
                // Windows dropping it is what issues Shell_NotifyIcon(NIM_DELETE). Without
                // this, every quit stranded a ghost icon in the notification area.
                app.cleanup_before_exit();
                std::process::exit(0);
            }
            _ => {}
        });

    // Template icon on macOS (auto-adjusts to menu bar colour).
    #[cfg(target_os = "macos")]
    {
        builder = builder.icon_as_template(true);
    }

    let _tray = builder.build(app)?;

    // Rebuild the menu with the user's real shortcuts whenever the frontend emits them.
    let listen_handle = app.handle().clone();
    app.listen("tray-shortcuts", move |event| {
        if let Ok(s) = serde_json::from_str::<TrayShortcuts>(event.payload()) {
            *LAST_SHORTCUTS.lock().unwrap_or_else(|e| e.into_inner()) = Some(s);
            rebuild_menu(&listen_handle);
        }
    });

    Ok(())
}

/// The labels saved with the shortcut bindings (brain.rs), so the menu shows the user's own
/// shortcuts from launch, before any page has sent them.
pub fn restore_shortcuts<R: Runtime>(app: &AppHandle<R>, value: serde_json::Value) {
    if let Ok(s) = serde_json::from_value::<TrayShortcuts>(value) {
        *LAST_SHORTCUTS.lock().unwrap_or_else(|e| e.into_inner()) = Some(s);
        rebuild_menu(app);
    }
}

fn rebuild_menu<R: Runtime>(app: &AppHandle<R>) {
    let s = LAST_SHORTCUTS.lock().unwrap_or_else(|e| e.into_inner()).clone().unwrap_or_default();
    if let Some(tray) = app.tray_by_id("main") {
        if let Ok(menu) = build_tray_menu(app, &s) {
            let _ = tray.set_menu(Some(menu));
        }
    }
}

/// Settings reports a newer version it found (or None once there is none to offer), and the
/// menu-bar menu offers it.
#[tauri::command]
pub fn set_tray_update<R: Runtime>(app: tauri::AppHandle<R>, version: Option<String>) -> Result<(), String> {
    {
        let mut cur = UPDATE_VERSION.lock().unwrap_or_else(|e| e.into_inner());
        if *cur == version {
            return Ok(());
        }
        *cur = version;
    }
    rebuild_menu(&app);
    Ok(())
}

// A "!" beside the menu-bar icon while a permission VibeTranslate needs is missing, so it is
// noticed with the Settings window closed. Settings sends it whenever the state changes.
// (Windows tray icons have no title; the tooltip says it there.)
#[tauri::command]
pub fn set_tray_attention<R: Runtime>(app: tauri::AppHandle<R>, on: bool) -> Result<(), String> {
    if let Some(tray) = app.tray_by_id("main") {
        #[cfg(target_os = "macos")]
        let _ = tray.set_title(if on { Some("!") } else { None });
        let _ = tray.set_tooltip(Some(if on { "VibeTranslate — permission needed" } else { "VibeTranslate" }));
    }
    Ok(())
}
