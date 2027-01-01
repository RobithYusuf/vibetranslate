use tauri::{
    image::Image,
    menu::{CheckMenuItem, IconMenuItem, Menu, MenuItem, PredefinedMenuItem},
    tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent},
    AppHandle, Listener, Wry,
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
    /// Empty: this computer cannot do it, or the shortcut was taken away.
    #[serde(rename = "screenText", default)]
    screen_text: String,
    /// The language of the app.
    #[serde(default)]
    lang: String,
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
            screen_text: String::new(),
            lang: String::new(),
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

fn show_settings(app: &AppHandle) {
    crate::commands::reveal_settings(app);
}

/// The pictures of the menu, in colours that can be seen on a light menu and on a dark one. A Mac and Linux draw them
/// at the size of the text, Windows as large as they are.
macro_rules! picture {
    ($name:literal) => {
        if cfg!(target_os = "windows") { include_bytes!(concat!("../icons/menu/", $name, "-16.png")).as_slice() } else { include_bytes!(concat!("../icons/menu/", $name, ".png")).as_slice() }
    };
}

// Build the tray menu: each feature with its shortcut shown as the accelerator, then the mascot, Settings and Quit.
//
// On a Mac a feature can be started from here: the menu leaves the app in front where it is, so the feature acts there,
// as with its shortcut. Elsewhere the taskbar has the keyboard while the menu is open, and most of them are only there to
// show their shortcut (disabled); the two that need no app in front work everywhere.
fn build_tray_menu(app: &AppHandle, s: &TrayShortcuts) -> tauri::Result<Menu<Wry>> {
    let id = s.lang == "id";
    let say = |en: &'static str, indonesian: &'static str| if id { indonesian } else { en };
    let anywhere = cfg!(target_os = "macos");
    let item = |key: &str, text: &str, on: bool, keys: &str, picture: &[u8]| {
        IconMenuItem::with_id(app, key, text, on, Image::from_bytes(picture).ok(), acc(keys))
    };
    let line = || PredefinedMenuItem::separator(app);
    let menu = Menu::new(app)?;
    if s.voice_enabled {
        menu.append(&item("do:voiceOriginal", say("Voice to text", "Suara ke teks"), anywhere, &s.voice_original, picture!("voice"))?)?;
        menu.append(&item("do:voice", say("Voice to text (translate)", "Suara ke teks (terjemah)"), anywhere, &s.voice, picture!("voicet"))?)?;
        menu.append(&item("do:voiceEdit", say("Edit by voice", "Edit pakai suara"), anywhere, &s.voice_edit, picture!("edit"))?)?;
        menu.append(&line()?)?;
    }
    menu.append(&item("do:translate", say("Translate & replace", "Terjemahkan & ganti"), anywhere, &s.translate, picture!("translate"))?)?;
    menu.append(&item("do:popup", say("Translate in a popup", "Terjemahkan di popup"), anywhere, &s.popup, picture!("popup"))?)?;
    menu.append(&item("do:enhance", say("Improve text", "Perbaiki teks"), anywhere, &s.enhance, picture!("improve"))?)?;
    menu.append(&line()?)?;
    // These need no app in front.
    if SUBTITLES.load(std::sync::atomic::Ordering::Relaxed) {
        menu.append(&item("do:subtitles", say("Live subtitles", "Subtitle langsung"), true, &s.subtitles, picture!("subtitles"))?)?;
    }
    if !s.screen_text.is_empty() {
        menu.append(&item("do:screenText", say("Copy text from the screen", "Salin teks dari layar"), true, &s.screen_text, picture!("screentext"))?)?;
    }
    menu.append(&line()?)?;
    if crate::mascot::supported() {
        menu.append(&CheckMenuItem::with_id(app, "mascot", say("Mascot on the screen", "Maskot melayang"), true, crate::mascot::is_on(app), None::<&str>)?)?;
        if crate::mascot::is_on(app) {
            menu.append(&MenuItem::with_id(app, "mascot_call", say("Call the mascot here", "Panggil maskot ke sini"), true, None::<&str>)?)?;
        }
        menu.append(&line()?)?;
    }
    // "Check for updates…", or, once a newer version is known, an offer to install it: the
    // update dialog lives in Settings, which is usually closed, so this is where it is seen.
    let update = match UPDATE_VERSION.lock().unwrap_or_else(|e| e.into_inner()).as_deref() {
        Some(v) => format!("{} {v}…", say("Update to", "Update ke")),
        None => say("Check for updates…", "Cek update…").to_string(),
    };
    menu.append(&item("settings", say("Open VibeTranslate", "Buka VibeTranslate"), true, "", picture!("open"))?)?;
    if !crate::packaged::is_packaged() {
        menu.append(&item("check_updates", &update, true, "", picture!("update"))?)?;
    }
    menu.append(&item("quit", say("Quit", "Keluar"), true, "", picture!("quit"))?)?;
    Ok(menu)
}

/// The same menu beside the bird.
pub fn popup(app: &AppHandle, window: &tauri::WebviewWindow) {
    let s = LAST_SHORTCUTS.lock().unwrap_or_else(|e| e.into_inner()).clone().unwrap_or_default();
    if let Err(e) = build_tray_menu(app, &s).and_then(|m| window.popup_menu(&m)) {
        crate::diag::log("mascot", &format!("menu: {e}"));
    }
}

/// The language of the app, as far as it is known here ("" before a page has said it).
pub fn language() -> String {
    LAST_SHORTCUTS.lock().unwrap_or_else(|e| e.into_inner()).as_ref().map(|s| s.lang.clone()).unwrap_or_default()
}

/// Something on the menu changed that it does not hear of by itself.
pub fn refresh(app: &AppHandle) {
    rebuild_menu(app);
}

/// The bird in the menu bar, or the one-coloured picture that macOS paints to match the bar. The taskbar of Windows
/// and the panels of Linux keep the app's own icon.
#[cfg_attr(not(target_os = "macos"), allow(unused_variables))]
pub fn show_icon(app: &AppHandle, plain: bool) {
    #[cfg(target_os = "macos")]
    if let Some(tray) = app.tray_by_id("main") {
        let _ = tray.set_icon_with_as_template(mac_icon(plain), plain);
    }
}

#[cfg(target_os = "macos")]
fn mac_icon(plain: bool) -> Option<Image<'static>> {
    Image::from_bytes(if plain { include_bytes!("../icons/tray-icon.png").as_slice() } else { include_bytes!("../icons/tray-bird.png").as_slice() }).ok()
}

pub fn setup_tray(app: &tauri::App) -> Result<(), Box<dyn std::error::Error>> {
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
    let plain = crate::mascot::plain_icon(&handle);
    #[cfg(target_os = "macos")]
    let icon = mac_icon(plain).unwrap_or_else(|| app.default_window_icon().unwrap().clone());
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
            "mascot" => {
                let on = !crate::mascot::is_on(app);
                tauri::async_runtime::spawn(crate::mascot::mascot_set(app.clone(), on));
            }
            "mascot_call" => crate::mascot::call(app),
            id if id.starts_with("do:") => crate::brain::press(app, &id[3..]),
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
                crate::counts::ended(app);
                app.cleanup_before_exit();
                std::process::exit(0);
            }
            _ => {}
        });

    // Template icon on macOS (auto-adjusts to menu bar colour).
    #[cfg(target_os = "macos")]
    {
        builder = builder.icon_as_template(plain);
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
pub fn restore_shortcuts(app: &AppHandle, value: serde_json::Value) {
    if let Ok(s) = serde_json::from_value::<TrayShortcuts>(value) {
        *LAST_SHORTCUTS.lock().unwrap_or_else(|e| e.into_inner()) = Some(s);
        rebuild_menu(app);
    }
}

fn rebuild_menu(app: &AppHandle) {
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
pub fn set_tray_update(app: AppHandle, version: Option<String>) -> Result<(), String> {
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
pub fn set_tray_attention(app: AppHandle, on: bool) -> Result<(), String> {
    if let Some(tray) = app.tray_by_id("main") {
        #[cfg(target_os = "macos")]
        let _ = tray.set_title(if on { Some("!") } else { None });
        let _ = tray.set_tooltip(Some(if on { "VibeTranslate — permission needed" } else { "VibeTranslate" }));
    }
    Ok(())
}
