//! # Keyboard Module
//! 
//! This module handles keyboard simulation for copy/paste operations across different platforms.
//! 
//! ## Key Features:
//! - Cross-platform support (Windows & macOS)
//! - Smart terminal detection with different copy strategies per terminal type
//! - HWND (Window Handle) tracking for accurate focus management on Windows
//! - Background app tracker to monitor active windows
//! 
//! ## Terminal Copy Strategies (Windows):
//! - **VS Code**: Uses standard Ctrl+C (selection persists after focus loss)
//! - **Windows Terminal**: Uses Ctrl+Shift+C/V (modern terminal shortcuts)
//! - **Legacy Console (CMD/PowerShell)**: Uses Right-Click in QuickEdit mode
//! - **Unknown/CLI Tools**: Uses Right-Click for terminal mode, Ctrl+C for normal mode

#[cfg(target_os = "macos")]
use std::process::Command;
use std::sync::Mutex;
use std::thread;
use std::time::Duration;
#[cfg(target_os = "linux")]
fn linux_send_key_combo(key: char, shift: bool) -> Result<(), String> {
    use enigo::{Direction, Enigo, Key, Keyboard, Settings};

    let mut enigo = Enigo::new(&Settings::default())
        .map_err(|e| format!("Failed to init Linux keyboard: {e}"))?;

    // Global shortcuts may still be held when this function runs. Release the
    // modifiers first so a synthetic Ctrl+C/V cannot inherit the trigger chord.
    let _ = enigo.key(Key::Control, Direction::Release);
    let _ = enigo.key(Key::Alt, Direction::Release);
    let _ = enigo.key(Key::Shift, Direction::Release);
    std::thread::sleep(Duration::from_millis(80));

    enigo.key(Key::Control, Direction::Press).map_err(|e| e.to_string())?;
    if shift {
        enigo.key(Key::Shift, Direction::Press).map_err(|e| e.to_string())?;
    }
    enigo.key(Key::Unicode(key), Direction::Click).map_err(|e| e.to_string())?;
    if shift {
        enigo.key(Key::Shift, Direction::Release).map_err(|e| e.to_string())?;
    }
    enigo.key(Key::Control, Direction::Release).map_err(|e| e.to_string())?;
    Ok(())
}

/// The window the user is in, on X11 (and for X11 apps under Wayland). Everything here answers
/// "unknown" when there is no X server to ask; the callers then do what they did before.
#[cfg(target_os = "linux")]
mod linux_x11 {
    use std::sync::Mutex;
    use x11rb::connection::Connection;
    use x11rb::protocol::xproto::{AtomEnum, ClientMessageEvent, ConnectionExt, EventMask, Window};
    use x11rb::rust_connection::RustConnection;

    /// The window (and its class) a shortcut was pressed in.
    static TARGET: Mutex<Option<(Window, String)>> = Mutex::new(None);

    fn atom(conn: &RustConnection, name: &[u8]) -> Option<u32> {
        Some(conn.intern_atom(false, name).ok()?.reply().ok()?.atom)
    }

    fn active(conn: &RustConnection, root: Window) -> Option<Window> {
        let a = atom(conn, b"_NET_ACTIVE_WINDOW")?;
        let reply = conn.get_property(false, root, a, AtomEnum::WINDOW, 0, 1).ok()?.reply().ok()?;
        let win = reply.value32()?.next()?;
        (win != 0).then_some(win)
    }

    /// WM_CLASS is "instance\0Class\0"; the class is the program ("Gnome-terminal").
    fn class(conn: &RustConnection, win: Window) -> Option<String> {
        let reply = conn.get_property(false, win, AtomEnum::WM_CLASS, AtomEnum::STRING, 0, 256).ok()?.reply().ok()?;
        let text = String::from_utf8_lossy(&reply.value).into_owned();
        text.split('\0').filter(|p| !p.is_empty()).last().map(str::to_string)
    }

    /// Remembers the window in front, unless it is ours, and returns the program's name.
    pub fn capture() -> Option<String> {
        let (conn, screen) = x11rb::connect(None).ok()?;
        let root = conn.setup().roots.get(screen)?.root;
        let win = active(&conn, root)?;
        let name = class(&conn, win)?;
        let mut target = TARGET.lock().unwrap_or_else(|e| e.into_inner());
        if super::is_our_app(&name) {
            return target.as_ref().map(|t| t.1.clone());
        }
        *target = Some((win, name.clone()));
        Some(name)
    }

    pub fn target_is_terminal() -> bool {
        let target = TARGET.lock().unwrap_or_else(|e| e.into_inner());
        target.as_ref().is_some_and(|t| super::is_linux_terminal(&t.1))
    }

    /// The process behind a window, as the X server knows it (no window property needed).
    fn pid(conn: &RustConnection, win: Window) -> Option<u32> {
        use x11rb::protocol::res::{ClientIdMask, ClientIdSpec, ConnectionExt as _};
        let spec = ClientIdSpec { client: win, mask: ClientIdMask::LOCAL_CLIENT_PID };
        let reply = conn.res_query_client_ids(&[spec]).ok()?.reply().ok()?;
        reply.ids.iter().find_map(|i| i.value.first().copied()).filter(|p| *p != 0)
    }

    /// The text selected in the target window. X11 keeps it apart from the clipboard (it is what
    /// the middle button pastes), so nothing has to be pressed: a terminal with nothing selected
    /// hands Ctrl+Shift+C to the running program, which takes it for an interrupt.
    pub fn selected_text() -> Option<String> {
        use arboard::{Clipboard, GetExtLinux, LinuxClipboardKind};
        let (win, _) = TARGET.lock().unwrap_or_else(|e| e.into_inner()).clone()?;
        let (conn, _) = x11rb::connect(None).ok()?;
        let owner = conn.get_selection_owner(AtomEnum::PRIMARY.into()).ok()?.reply().ok()?.owner;
        // Another program's selection is not what the user is looking at.
        if owner == 0 || pid(&conn, owner)? != pid(&conn, win)? {
            return None;
        }
        let text = Clipboard::new().ok()?.get().clipboard(LinuxClipboardKind::Primary).text().ok()?;
        (!text.trim().is_empty()).then_some(text)
    }

    /// Brings that window back in front and waits (briefly) until it is.
    pub fn refocus() {
        let Some((win, _)) = TARGET.lock().unwrap_or_else(|e| e.into_inner()).clone() else { return };
        let Ok((conn, screen)) = x11rb::connect(None) else { return };
        let Some(root) = conn.setup().roots.get(screen).map(|r| r.root) else { return };
        if active(&conn, root) == Some(win) {
            return;
        }
        let Some(a) = atom(&conn, b"_NET_ACTIVE_WINDOW") else { return };
        // Source 2 = asked for by the user, so the window manager does not hold it back.
        let ev = ClientMessageEvent::new(32, win, a, [2, 0, 0, 0, 0]);
        let mask = EventMask::SUBSTRUCTURE_REDIRECT | EventMask::SUBSTRUCTURE_NOTIFY;
        if conn.send_event(false, root, mask, ev).is_err() || conn.flush().is_err() {
            return;
        }
        for _ in 0..20 {
            std::thread::sleep(std::time::Duration::from_millis(20));
            if active(&conn, root) == Some(win) {
                break;
            }
        }
        std::thread::sleep(std::time::Duration::from_millis(40)); // the app takes the keys a moment later
    }
}

#[cfg(any(target_os = "linux", test))]
fn is_linux_terminal(class: &str) -> bool {
    let c = class.to_lowercase();
    // "terminal" covers GNOME, Xfce, MATE, LXTerminal, Deepin and Windows-style names.
    ["terminal", "konsole", "xterm", "urxvt", "alacritty", "kitty", "terminator", "tilix", "wezterm", "ghostty", "ptyxis", "kgx",
     "org.gnome.console", "guake", "yakuake", "tilda", "terminology", "blackbox", "warp", "tabby", "hyper", "rio", "foot"]
        .iter()
        .any(|t| if t.len() <= 5 { c == *t } else { c.contains(t) })
        || c.starts_with("st-")
}

#[cfg(target_os = "linux")]
fn linux_clear_line(chars: usize) -> Result<(), String> {
    use enigo::{Direction, Enigo, Key, Keyboard, Settings};

    // The usual 12 ms after every key would take a minute for a long text.
    let mut enigo = Enigo::new(&Settings { linux_delay: 2, ..Settings::default() })
        .map_err(|e| format!("Failed to init Linux keyboard: {e}"))?;
    enigo.key(Key::End, Direction::Click).map_err(|e| e.to_string())?;
    for _ in 0..chars {
        enigo.key(Key::Backspace, Direction::Click).map_err(|e| e.to_string())?;
    }
    Ok(())
}
use once_cell::sync::Lazy;

// Windows Ctrl+C / Ctrl+V by VIRTUAL key, not by character. Key::Unicode('c') makes enigo look
// the character up in the active keyboard layout (VkKeyScanW); Russian, Ukrainian, Greek,
// Arabic, Hebrew and Thai layouts have no Latin "c", so every copy and paste failed with a
// mapping error. Applications match Ctrl shortcuts on the virtual key, which exists in every
// layout.
#[cfg(target_os = "windows")]
const KEY_C: enigo::Key = enigo::Key::Other(0x43); // VK_C
#[cfg(target_os = "windows")]
const KEY_V: enigo::Key = enigo::Key::Other(0x56); // VK_V

/// Escape a string for safe interpolation inside an AppleScript double-quoted literal.
/// Without this, an app name containing `"` could close the string and inject
/// `do shell script "..."` → arbitrary code execution. We escape `\` and `"`, strip all
/// control chars (newlines/CR), and cap the length. Applied to every app/process name
/// that reaches an `osascript` `tell application/process "{}"` interpolation.
#[cfg(target_os = "macos")]
fn escape_applescript(s: &str) -> String {
    let mut out = String::with_capacity(s.len());
    for c in s.chars().filter(|c| !c.is_control()).take(200) {
        match c {
            '\\' => out.push_str("\\\\"),
            '"' => out.push_str("\\\""),
            other => out.push(other),
        }
    }
    out
}

// =============================================================================
// CONSTANTS
// =============================================================================

/// Windows Console selection state flags (from wincon.h)
/// Used with GetConsoleSelectionInfo API
#[cfg(target_os = "windows")]
#[allow(dead_code)]
const CONSOLE_SELECTION_NONE: u32 = 0x0000;

#[cfg(target_os = "windows")]
#[allow(dead_code)]
const CONSOLE_SELECTION_IN_PROGRESS: u32 = 0x0001;

#[cfg(target_os = "windows")]
const CONSOLE_SELECTION_NOT_EMPTY: u32 = 0x0002;

// =============================================================================
// GLOBAL STATE
// =============================================================================

/// Stores the name of the last active application (excluding our own app windows).
/// Used primarily on macOS for app activation.
static LAST_ACTIVE_APP: Lazy<Mutex<Option<String>>> = Lazy::new(|| Mutex::new(None));

/// Flag to track if the background window tracker has been started.
/// Prevents multiple tracker threads from running simultaneously.
static TRACKER_STARTED: Lazy<Mutex<bool>> = Lazy::new(|| Mutex::new(false));

/// Windows-specific: Stores the HWND (window handle) of the last active window.
/// Stored as isize for thread-safety (HWND is a pointer type).
/// This is critical for restoring focus after copy/paste operations.
#[cfg(target_os = "windows")]
static LAST_ACTIVE_HWND: Lazy<Mutex<isize>> = Lazy::new(|| Mutex::new(0));

/// macOS: screen position of the frontmost WINDOW captured at operation start. App-level
/// `activate` lets macOS pick ANY of the app's windows (it prefers one on the active Space/
/// display) — with several windows of the same app across monitors the wrong one gets focus.
/// Position survives as an identifier even when all windows share a title, so the paste can
/// AXRaise exactly the window the user was in.
static LAST_ACTIVE_WIN_POS: Lazy<Mutex<Option<(i32, i32)>>> = Lazy::new(|| Mutex::new(None));

/// macOS: process id of the captured target. The NAME is not unique: a second Chrome started
/// with its own profile (a test or automation browser, a WhatsApp-Web profile) is another
/// process also called "Google Chrome", and `first application process whose name is ...`
/// picked whichever came first, so the paste landed in a different browser than the one the
/// user was typing in. The pid names exactly one process.
#[cfg(target_os = "macos")]
static LAST_ACTIVE_PID: Lazy<Mutex<Option<i32>>> = Lazy::new(|| Mutex::new(None));

#[cfg(target_os = "macos")]
pub(crate) fn last_target_pid() -> Option<i32> {
    LAST_ACTIVE_PID.lock().ok().and_then(|g| *g)
}

#[cfg(target_os = "macos")]
fn set_last_target_pid(pid: Option<i32>) {
    if let Ok(mut g) = LAST_ACTIVE_PID.lock() {
        *g = pid;
    }
}

// Frontend snapshot of the captured process id (voice keeps it for the whole recording, like
// the window position below).
#[tauri::command]
pub async fn get_captured_target_pid() -> Option<i32> {
    #[cfg(target_os = "macos")]
    {
        last_target_pid()
    }
    #[cfg(not(target_os = "macos"))]
    {
        None
    }
}

// The captured target window's top-left (global logical points) — the "lock". Window
// placement (commands.rs) anchors overlays/popup to the display this window is on, so
// they follow where the user is WORKING even when the cursor is parked on another screen.
#[cfg(target_os = "macos")]
pub fn last_target_win_pos() -> Option<(i32, i32)> {
    LAST_ACTIVE_WIN_POS.lock().ok().and_then(|g| *g)
}

// Frontend snapshot of the captured window position (voice stores it in its start payload).
#[tauri::command]
pub async fn get_captured_target_pos() -> Option<(i32, i32)> {
    #[cfg(target_os = "macos")]
    {
        last_target_win_pos()
    }
    #[cfg(not(target_os = "macos"))]
    {
        None
    }
}

/// While "now" is before this instant, the background tracker PAUSES updating LAST_ACTIVE_APP/HWND,
/// so the target captured at the start of a translate stays PINNED through the API round-trip and
/// paste. Without this, a Cmd-Tab (or an overlay stealing focus) mid-operation redirects the paste
/// to the wrong app. It auto-expires as a safety net if a paste never resumes it.
static TRACKER_RESUME_AT: Lazy<Mutex<Option<std::time::Instant>>> = Lazy::new(|| Mutex::new(None));

/// Restores the mouse pointer to where the user left it, when dropped. Deliberately held
/// across the right-click that the console copy performs — restoring at the end of the
/// positioning block would move the pointer back BEFORE the click fires.
#[cfg(target_os = "windows")]
struct CursorRestore(Option<windows::Win32::Foundation::POINT>);
#[cfg(target_os = "windows")]
impl Drop for CursorRestore {
    fn drop(&mut self) {
        if let Some(p) = self.0 {
            unsafe { let _ = windows::Win32::UI::WindowsAndMessaging::SetCursorPos(p.x, p.y); }
        }
    }
}
#[cfg(target_os = "windows")]
fn scopeguard_restore(had: bool, p: windows::Win32::Foundation::POINT) -> CursorRestore {
    CursorRestore(if had { Some(p) } else { None })
}

fn pause_tracker(secs: u64) {
    if let Ok(mut g) = TRACKER_RESUME_AT.lock() {
        *g = Some(std::time::Instant::now() + Duration::from_secs(secs));
    }
}

pub fn resume_tracker() {
    if let Ok(mut g) = TRACKER_RESUME_AT.lock() {
        *g = None;
    }
}

/// Where a text was taken from: app, window position, process, window handle.
type Aim = (Option<String>, Option<(i32, i32)>, Option<i32>, isize);
/// The target of the translation in the popup. Its "Replace the text" is pressed later, when the
/// user may have been in other apps since.
static POPUP_AIM: Mutex<Option<Aim>> = Mutex::new(None);

pub fn keep_aim() {
    fn now<T: Clone>(slot: &Mutex<T>) -> T {
        slot.lock().unwrap_or_else(|e| e.into_inner()).clone()
    }
    #[cfg(target_os = "macos")]
    let (pid, hwnd) = (last_target_pid(), 0);
    #[cfg(target_os = "windows")]
    let (pid, hwnd) = (None, now(&LAST_ACTIVE_HWND));
    #[cfg(target_os = "linux")]
    let (pid, hwnd) = (None, 0);
    *POPUP_AIM.lock().unwrap_or_else(|e| e.into_inner()) = Some((now(&LAST_ACTIVE_APP), now(&LAST_ACTIVE_WIN_POS), pid, hwnd));
}

/// Aim at that place again, for the paste that follows. False when there is none.
pub fn aim_again() -> bool {
    let Some((app, pos, pid, hwnd)) = POPUP_AIM.lock().unwrap_or_else(|e| e.into_inner()).clone() else { return false };
    pause_tracker(10);
    *LAST_ACTIVE_APP.lock().unwrap_or_else(|e| e.into_inner()) = app;
    *LAST_ACTIVE_WIN_POS.lock().unwrap_or_else(|e| e.into_inner()) = pos;
    #[cfg(target_os = "macos")]
    set_last_target_pid(pid);
    #[cfg(target_os = "windows")]
    {
        *LAST_ACTIVE_HWND.lock().unwrap_or_else(|e| e.into_inner()) = hwnd;
    }
    // Linux keeps the window itself (linux_x11), and only a shortcut changes it.
    let _ = (pid, hwnd);
    true
}

fn tracker_is_paused() -> bool {
    TRACKER_RESUME_AT
        .lock()
        .ok()
        .and_then(|g| *g)
        .map(|t| std::time::Instant::now() < t)
        .unwrap_or(false)
}

// Wait until the user has physically RELEASED all modifier keys (up to `timeout_ms`).
// The copy shortcut itself contains modifiers (e.g. Option+P): if the synthetic Cmd+C fires
// while Option is still held, the target app receives Cmd+Opt+C — usually NOT a copy command —
// so the copy silently produces nothing. Every serious selection-grabbing tool waits like this.
#[cfg(target_os = "macos")]
fn wait_modifiers_released(timeout_ms: u64) {
    #[link(name = "CoreGraphics", kind = "framework")]
    extern "C" {
        fn CGEventSourceFlagsState(state: i32) -> u64;
    }
    const MODS: u64 = 0x0002_0000 | 0x0004_0000 | 0x0008_0000 | 0x0010_0000; // shift|ctrl|alt|cmd
    let deadline = std::time::Instant::now() + std::time::Duration::from_millis(timeout_ms);
    loop {
        let flags = unsafe { CGEventSourceFlagsState(0) }; // combined session state
        if flags & MODS == 0 {
            return;
        }
        if std::time::Instant::now() >= deadline {
            dlog!("[CopyDebug] modifiers still held after {}ms - sending copy anyway", timeout_ms);
            return;
        }
        std::thread::sleep(std::time::Duration::from_millis(15));
    }
}

// Same answer as get_frontmost_app_and_window(), obtained WITHOUT spawning a process.
//
// Why this exists: the background tracker used to run the osascript version roughly twice a
// second for the entire life of the app — about 180ms wall and a whole fork+exec each time,
// ~180,000 processes a day on an app that is meant to sit quietly in the menu bar. It never
// showed up in the app's own CPU column because the cost was billed to short-lived children,
// so it would have been reported as "the battery drains and I don't know why".
//
// CGWindowListCopyWindowInfo returns on-screen windows in front-to-back order, with the owner
// name and the bounds, in-process. Window TITLES would need Screen Recording permission; the
// owner name and bounds do not, and titles are not needed here.
//
// The frontmost application's name, in-process and effectively free.
//
// Why this exists: the background tracker used to spawn `osascript` roughly twice a second for
// the entire life of the app — a fork+exec and ~175ms each time, on something meant to sit
// quietly in the menu bar. It never appeared in the app's own CPU column, because the cost was
// billed to short-lived children; it would have been reported as "the battery drains and I
// don't know why".
//
// Measured on this machine, per call: this 0.086ms, `osascript` 174.7ms — about 2000x. Both
// returned the same name. NSRunningApplication is documented as safe to use from any thread.
//
// NAME ONLY, deliberately. An earlier attempt also read the window position here, via
// CGWindowListCopyWindowInfo, and it disagreed with System Events: for the same window it gave
// (-761, -85) where System Events gave (-760, -1410) — the two measure from different display
// origins. Positions are compared against System Events readings elsewhere (simulate_copy
// re-checks that the frontmost window is still the captured one), so mixing the two would
// silently break window matching on a multi-monitor setup, which is the very bug this tracker
// exists to prevent.
// The frontmost application's process id, same in-process route as frontmost_name_fast.
#[cfg(target_os = "macos")]
fn frontmost_pid_fast() -> Option<i32> {
    use cocoa::base::{id, nil};
    use objc::rc::autoreleasepool;
    use objc::{class, msg_send, sel, sel_impl};
    autoreleasepool(|| unsafe {
        let ws: id = msg_send![class!(NSWorkspace), sharedWorkspace];
        if ws == nil {
            return None;
        }
        let app: id = msg_send![ws, frontmostApplication];
        if app == nil {
            return None;
        }
        let pid: i32 = msg_send![app, processIdentifier];
        Some(pid)
    })
}

/// The frontmost application's name and process id, in-process.
///
/// The name is the executable's file name because that is what System Events calls a process
/// (checked on 245 running processes, 2026-12-22: all equal, while localizedName matched 63).
/// Everything that compares or focuses by name was written against the System Events names.
#[cfg(target_os = "macos")]
fn frontmost_process() -> Option<(String, i32)> {
    use cocoa::base::{id, nil};
    use objc::rc::autoreleasepool;
    use objc::{class, msg_send, sel, sel_impl};
    autoreleasepool(|| unsafe {
        let ws: id = msg_send![class!(NSWorkspace), sharedWorkspace];
        if ws == nil {
            return None;
        }
        let app: id = msg_send![ws, frontmostApplication];
        if app == nil {
            return None;
        }
        let pid: i32 = msg_send![app, processIdentifier];
        let url: id = msg_send![app, executableURL];
        if url == nil {
            return None;
        }
        let name: id = msg_send![url, lastPathComponent];
        if name == nil {
            return None;
        }
        let c: *const std::os::raw::c_char = msg_send![name, UTF8String];
        if c.is_null() {
            return None;
        }
        let name = std::ffi::CStr::from_ptr(c).to_string_lossy().into_owned();
        (!name.trim().is_empty()).then_some((name, pid))
    })
}

#[cfg(target_os = "macos")]
fn frontmost_name_fast() -> Option<String> {
    use cocoa::base::{id, nil};
    use objc::rc::autoreleasepool;
    use objc::{class, msg_send, sel, sel_impl};
    // The pool is not optional. This runs on a plain std::thread that lives for the whole
    // process, several times a second: every returned NSRunningApplication and NSString is
    // autoreleased, and without a pool to drain them they accumulate for the life of that
    // thread — hundreds of thousands a day. An owned Rust String is copied out before the pool
    // drains, so nothing borrowed escapes it.
    autoreleasepool(|| unsafe {
        let ws: id = msg_send![class!(NSWorkspace), sharedWorkspace];
        if ws == nil {
            return None;
        }
        let app: id = msg_send![ws, frontmostApplication];
        if app == nil {
            return None;
        }
        let name: id = msg_send![app, localizedName];
        if name == nil {
            return None;
        }
        let c: *const std::os::raw::c_char = msg_send![name, UTF8String];
        if c.is_null() {
            return None;
        }
        Some(std::ffi::CStr::from_ptr(c).to_string_lossy().into_owned())
    })
}

// Frontmost app AND its front window's screen position.
#[cfg(target_os = "macos")]
fn get_frontmost_app_and_window() -> Result<(String, Option<(i32, i32)>), String> {
    get_frontmost_target().map(|(app, pos, _)| (app, pos))
}

// Frontmost app, its front window's position, and its process id.
//
// Asked in-process. This ran `osascript` until 1.0.92: ~240 of the ~310 ms between a shortcut
// and its overlay were spent waiting for that answer.
#[cfg(target_os = "macos")]
fn get_frontmost_target() -> Result<(String, Option<(i32, i32)>, Option<i32>), String> {
    match frontmost_process() {
        Some((app, pid)) => Ok((app, pid_focus::front_window_pos(pid), Some(pid))),
        None => get_frontmost_target_script(),
    }
}

// The same through System Events, for the rare process macOS gives no executable for.
#[cfg(target_os = "macos")]
fn get_frontmost_target_script() -> Result<(String, Option<(i32, i32)>, Option<i32>), String> {
    let script = r#"tell application "System Events"
        set p to first application process whose frontmost is true
        set out to name of p
        try
            set posn to position of front window of p
            set out to out & "||" & (item 1 of posn) & "||" & (item 2 of posn)
        end try
        return out
    end tell"#;
    // The query can transiently report our own just-spawned "osascript" helper as the
    // frontmost process (it races the real answer). That noise reading broke both capture
    // ("No app tracked" right after launch) and the frontmost-at-copy check — retry briefly
    // before accepting it.
    let mut last: (String, Option<(i32, i32)>, Option<i32>) = (String::new(), None, None);
    for attempt in 0..3 {
        if attempt > 0 {
            std::thread::sleep(std::time::Duration::from_millis(40));
        }
        let output = Command::new("osascript")
            .arg("-e")
            .arg(script)
            .output()
            .map_err(|e| format!("Failed to get active app: {}", e))?;
        if !output.status.success() {
            return Err("Failed to get frontmost app".to_string());
        }
        let raw = String::from_utf8_lossy(&output.stdout).trim().to_string();
        let mut parts = raw.split("||");
        let app = parts.next().unwrap_or_default().trim().to_string();
        let script_pos = match (parts.next(), parts.next()) {
            (Some(x), Some(y)) => match (x.trim().parse::<i32>(), y.trim().parse::<i32>()) {
                (Ok(x), Ok(y)) => Some((x, y)),
                _ => None,
            },
            _ => None,
        };
        // System Events resolves a process by NAME, so with two instances of one app (a second
        // Chrome profile) it reports the OTHER instance's pid and front window. Read both
        // natively from the process that is really frontmost; the script's position is only
        // a fallback when Accessibility gives no window.
        let pid = pid_focus::frontmost_pid();
        let pos = pid.and_then(pid_focus::front_window_pos).or(script_pos);
        let transient = app == "osascript";
        last = (app, pos, pid);
        if !transient {
            break;
        }
    }
    Ok(last)
}

// AppleScript prelude that focuses the SPECIFIC captured window: bring the app's process
// frontmost, then AXRaise the window whose position matches the captured one. Falls back to
// plain app focus when no position is stored or the window moved/closed.
#[cfg(target_os = "macos")]
fn activate_target_prelude(app: &str) -> String {
    activate_target_prelude_at(app, LAST_ACTIVE_WIN_POS.lock().ok().and_then(|g| *g), last_target_pid())
}

// Like activate_target_prelude, but with the window position supplied by the CALLER — used by
// voice paste, whose target was captured at recording START: the global slot may have been
// overwritten since (e.g. a translate run in another window while the recording was live).
#[cfg(target_os = "macos")]
fn activate_target_prelude_at(app: &str, pos: Option<(i32, i32)>, pid: Option<i32>) -> String {
    // Native, by process id, whenever we know it. AppleScript cannot do this: System Events
    // looks processes up by name, so `whose unix id is N` returns the FIRST process with that
    // name (verified: asking for a test-Chrome's pid returned the main Chrome's). The focus
    // happens here, so the returned AppleScript prelude is empty.
    if let Some(pid) = pid {
        if pid_focus::focus(pid, pos) {
            return String::new();
        }
    }
    let app_esc = escape_applescript(app);
    match pos {
        Some((x, y)) => format!(
            r#"tell application "System Events"
                set p to first application process whose name is "{app}"
                set frontmost of p to true
                try
                    set matched to false
                    repeat with w in windows of p
                        set posn to position of w
                        if ((item 1 of posn) = {x}) and ((item 2 of posn) = {y}) then
                            perform action "AXRaise" of w
                            set matched to true
                            exit repeat
                        end if
                    end repeat
                    if matched then
                        log "AXRaise matched at {x},{y}"
                    else
                        log "AXRaise NO MATCH at {x},{y} (window moved?) - app focus only"
                    end if
                end try
            end tell
            delay 0.15
"#,
            app = app_esc,
            x = x,
            y = y
        ),
        None => format!(
            "tell application \"{}\" to activate\n            delay 0.15\n",
            app_esc
        ),
    }
}

/// Paste right away when the target window is already in front, which is the usual case: our
/// overlay never takes the focus. Activating it anyway costs a 150 ms settle. False when that
/// is not certain (another app or window in front, a window of ours holding the keyboard), and
/// the caller focuses the target first.
#[cfg(target_os = "macos")]
fn paste_in_place(pid: Option<i32>, pos: Option<(i32, i32)>) -> bool {
    let (Some(pid), Some(pos)) = (pid, pos) else { return false };
    frontmost_pid_fast() == Some(pid)
        && pid_focus::front_window_pos(pid) == Some(pos)
        && crate::mac_keys::command_outside('v')
}

/// Native window targeting by process id (NSRunningApplication + the Accessibility API).
#[cfg(target_os = "macos")]
pub(crate) mod pid_focus {
    use cocoa::base::{id, nil, BOOL, YES};
    use core_foundation::array::{CFArrayGetCount, CFArrayGetValueAtIndex, CFArrayRef};
    use core_foundation::base::{CFEqual, CFRelease, CFTypeRef, TCFType};
    use core_foundation::boolean::CFBoolean;
    use core_foundation::number::CFNumber;
    use core_foundation::string::{CFString, CFStringRef};
    use objc::rc::autoreleasepool;
    use objc::{class, msg_send, sel, sel_impl};
    use std::ffi::c_void;
    use std::ptr;

    #[repr(C)]
    #[derive(Default, Clone, Copy)]
    struct CGPoint {
        x: f64,
        y: f64,
    }
    const AX_VALUE_CGPOINT: u32 = 1;
    const ACTIVATE_IGNORING_OTHER_APPS: u64 = 1 << 1;

    #[link(name = "ApplicationServices", kind = "framework")]
    extern "C" {
        fn AXUIElementCreateApplication(pid: i32) -> CFTypeRef;
        fn AXUIElementCopyAttributeValue(el: CFTypeRef, attr: CFStringRef, value: *mut CFTypeRef) -> i32;
        fn AXUIElementSetAttributeValue(el: CFTypeRef, attr: CFStringRef, value: CFTypeRef) -> i32;
        fn AXUIElementPerformAction(el: CFTypeRef, action: CFStringRef) -> i32;
        fn AXValueGetValue(value: CFTypeRef, kind: u32, out: *mut c_void) -> u8;
        fn AXUIElementSetMessagingTimeout(el: CFTypeRef, timeout: f32) -> i32;
    }

    /// The longest any question to another app may take. macOS waits about 6 s by default, and
    /// an app busy redrawing (an editor streaming output) answers that slowly: every overlay and
    /// popup of ours waited with it (a voice overlay shown 6 s late, 2026-12-21).
    const AX_TIMEOUT_SECS: f32 = 0.5;

    /// The process's accessibility element, with AX_TIMEOUT_SECS on every query made through it.
    unsafe fn app_element(pid: i32) -> CFTypeRef {
        let ax = AXUIElementCreateApplication(pid);
        if !ax.is_null() {
            AXUIElementSetMessagingTimeout(ax, AX_TIMEOUT_SECS);
        }
        ax
    }

    /// Pid of the frontmost application (NSWorkspace: exact, unlike System Events).
    pub fn frontmost_pid() -> Option<i32> {
        super::frontmost_pid_fast()
    }

    unsafe fn copy_attr(el: CFTypeRef, name: &'static str) -> Option<CFTypeRef> {
        let mut v: CFTypeRef = ptr::null();
        let key = CFString::from_static_string(name);
        if AXUIElementCopyAttributeValue(el, key.as_concrete_TypeRef(), &mut v) == 0 && !v.is_null() {
            Some(v)
        } else {
            None
        }
    }

    unsafe fn window_pos(w: CFTypeRef) -> Option<(i32, i32)> {
        let v = copy_attr(w, "AXPosition")?;
        let mut pt = CGPoint::default();
        let ok = AXValueGetValue(v, AX_VALUE_CGPOINT, &mut pt as *mut CGPoint as *mut c_void);
        CFRelease(v);
        if ok != 0 {
            Some((pt.x.round() as i32, pt.y.round() as i32))
        } else {
            None
        }
    }

    /// Top-left of the process's focused (else main, else first) window, in the same global
    /// coordinates System Events reports, so it compares against positions read either way.
    pub fn front_window_pos(pid: i32) -> Option<(i32, i32)> {
        unsafe {
            let ax = app_element(pid);
            if ax.is_null() {
                return None;
            }
            let w = copy_attr(ax, "AXFocusedWindow").or_else(|| copy_attr(ax, "AXMainWindow"));
            let pos = match w {
                Some(w) => {
                    let p = window_pos(w);
                    CFRelease(w);
                    p
                }
                None => copy_attr(ax, "AXWindows").and_then(|wins| {
                    let p = if CFArrayGetCount(wins as CFArrayRef) > 0 {
                        window_pos(CFArrayGetValueAtIndex(wins as CFArrayRef, 0) as CFTypeRef)
                    } else {
                        None
                    };
                    CFRelease(wins);
                    p
                }),
            };
            CFRelease(ax);
            pos
        }
    }

    /// Title of the process's focused (else main) window. For a browser this is the tab's
    /// title. Needs the Accessibility grant the app already has; None without it.
    pub fn front_window_title(pid: i32) -> Option<String> {
        unsafe {
            let ax = app_element(pid);
            if ax.is_null() {
                return None;
            }
            let title = copy_attr(ax, "AXFocusedWindow").or_else(|| copy_attr(ax, "AXMainWindow")).and_then(|w| {
                let t = copy_attr(w, "AXTitle").and_then(|v| {
                    let is_str = core_foundation::base::CFGetTypeID(v) == core_foundation::string::CFString::type_id();
                    let out = if is_str { Some(CFString::wrap_under_get_rule(v as CFStringRef).to_string()) } else { None };
                    CFRelease(v);
                    out
                });
                CFRelease(w);
                t
            });
            CFRelease(ax);
            title.filter(|t| !t.trim().is_empty())
        }
    }

    /// What the front window of a browser says about the page it shows.
    #[allow(dead_code)] // only the app itself asks (film_text.rs), not the library
    #[derive(Default)]
    pub struct Page {
        pub title: String,
        /// Where the window was when the page was loaded: a page that turns into another one without
        /// loading, as YouTube does with every video, still has the old address here.
        pub loaded: String,
        /// What stands in the address field; not while somebody types there.
        pub field: Option<String>,
    }

    /// `look`: whether a page loaded from there is worth looking for the address field.
    #[allow(dead_code)]
    pub fn front_page(pid: i32, look: fn(&str) -> bool) -> Option<Page> {
        unsafe {
            let ax = app_element(pid);
            if ax.is_null() {
                return None;
            }
            let page = copy_attr(ax, "AXFocusedWindow").or_else(|| copy_attr(ax, "AXMainWindow")).and_then(|w| {
                AXUIElementSetMessagingTimeout(w, AX_TIMEOUT_SECS);
                let page = text_attr(w, "AXDocument").map(|loaded| Page {
                    title: text_attr(w, "AXTitle").unwrap_or_default(),
                    field: if look(&loaded) { address_field(w) } else { None },
                    loaded,
                });
                CFRelease(w);
                page
            });
            CFRelease(ax);
            page
        }
    }

    unsafe fn address_field(window: CFTypeRef) -> Option<String> {
        let mut field = None;
        search_bars(window, std::time::Duration::from_millis(300), |el, role| {
            if !matches!(role, "AXTextField" | "AXComboBox") {
                return Look::Inside;
            }
            let typing = copy_attr(el, "AXFocused").is_some_and(|v| {
                let yes = CFEqual(v, CFBoolean::true_value().as_CFTypeRef()) != 0;
                CFRelease(v);
                yes
            });
            field = text_attr(el, "AXValue").filter(|v| !typing && v.contains('.') && !v.contains(' '));
            if field.is_some() { Look::Found } else { Look::Past }
        });
        field
    }

    enum Look {
        Inside,
        Past,
        Found,
    }

    /// Breadth first through the bars of the window, never into the page. About 60 parts in 20 ms.
    /// True when every part has answered: one that does not costs a third of the time there is.
    unsafe fn search_bars(window: CFTypeRef, within: std::time::Duration, mut look: impl FnMut(CFTypeRef, &str) -> Look) -> bool {
        const MOST: usize = 300;
        let since = std::time::Instant::now();
        let mut found = false;
        let mut queue = std::collections::VecDeque::from([(core_foundation::base::CFRetain(window), 0)]);
        let mut looked = 0;
        while let Some((el, deep)) = queue.pop_front() {
            looked += 1;
            if !found && looked <= MOST && since.elapsed() < within {
                AXUIElementSetMessagingTimeout(el, within.as_secs_f32() / 3.0);
                let role = text_attr(el, "AXRole").unwrap_or_default();
                let next = if role == "AXWebArea" { Look::Past } else { look(el, &role) };
                match next {
                    Look::Found => found = true,
                    Look::Inside if deep < 14 => {
                        if let Some(all) = copy_attr(el, "AXChildren") {
                            if core_foundation::base::CFGetTypeID(all) == core_foundation::array::CFArrayGetTypeID() {
                                for i in 0..CFArrayGetCount(all as CFArrayRef).min(40) {
                                    let child = CFArrayGetValueAtIndex(all as CFArrayRef, i) as CFTypeRef;
                                    queue.push_back((core_foundation::base::CFRetain(child), deep + 1));
                                }
                            }
                            CFRelease(all);
                        }
                    }
                    _ => {}
                }
            }
            CFRelease(el);
        }
        looked <= MOST && since.elapsed() < within / 3
    }

    /// A tab of a browser, held so that it can be chosen again.
    pub struct Tab {
        el: CFTypeRef,
        /// It was the only one: Safari shows no tabs then. `el` is its window and this the name of the
        /// page. When others are opened they come behind it.
        alone: Option<String>,
    }
    // As for a Field.
    unsafe impl Send for Tab {}
    impl Drop for Tab {
        fn drop(&mut self) {
            unsafe { CFRelease(self.el) }
        }
    }

    /// The tab in front of the front window. None when the bars do not name one. Not on a thread that
    /// somebody waits for: a browser on a busy Mac answers late, or not the first time.
    pub fn selected_tab(pid: i32) -> Option<Tab> {
        (0..3).find_map(|again| {
            std::thread::sleep(std::time::Duration::from_millis(300 * again));
            tab_in_bars(pid)
        })
        .or_else(|| if bundle(pid).is_some_and(|app| app.ends_with("Safari.app")) { alone_in_window(pid) } else { None })
    }

    fn alone_in_window(pid: i32) -> Option<Tab> {
        let el = front_window(pid)?;
        // Closes the handle when there is no name to find it by.
        let mut tab = Tab { el, alone: None };
        tab.alone = Some(unsafe { text_attr(el, "AXTitle") }.filter(|name| !name.trim().is_empty())?);
        Some(tab)
    }

    fn front_window(pid: i32) -> Option<CFTypeRef> {
        unsafe {
            let ax = app_element(pid);
            if ax.is_null() {
                return None;
            }
            // A browser that has not been in front yet names neither.
            let window = copy_attr(ax, "AXFocusedWindow").or_else(|| copy_attr(ax, "AXMainWindow")).or_else(|| {
                let all = copy_attr(ax, "AXWindows")?;
                let first = (CFArrayGetCount(all as CFArrayRef) > 0)
                    .then(|| core_foundation::base::CFRetain(CFArrayGetValueAtIndex(all as CFArrayRef, 0) as CFTypeRef));
                CFRelease(all);
                first
            });
            CFRelease(ax);
            window
        }
    }

    fn tab_in_bars(pid: i32) -> Option<Tab> {
        let window = front_window(pid)?;
        unsafe {
            AXUIElementSetMessagingTimeout(window, AX_TIMEOUT_SECS);
            let mut tab = None;
            search_bars(window, std::time::Duration::from_secs(2), |el, role| {
                if role != "AXRadioButton" {
                    return Look::Inside;
                }
                if !chosen(el).unwrap_or(false) {
                    return Look::Past;
                }
                tab = Some(Tab { el: core_foundation::base::CFRetain(el), alone: None });
                Look::Found
            });
            CFRelease(window);
            tab
        }
    }

    /// Whether a tab or another button of a group is the one in use. None when it is no more.
    unsafe fn chosen(el: CFTypeRef) -> Option<bool> {
        let v = copy_attr(el, "AXValue")?;
        let kind = core_foundation::base::CFGetTypeID(v);
        let yes = if kind == CFBoolean::type_id() {
            Some(CFEqual(v, CFBoolean::true_value().as_CFTypeRef()) != 0)
        } else if kind == CFNumber::type_id() {
            CFNumber::wrap_under_get_rule(v as _).to_i64().map(|n| n != 0)
        } else {
            None
        };
        CFRelease(v);
        yes
    }

    impl Tab {
        /// The tab it has become, now that the window shows some. Err: it shows none.
        fn first(&self, page: &str) -> Result<Option<Tab>, ()> {
            let mut first = Err(());
            let all = unsafe {
                search_bars(self.el, std::time::Duration::from_millis(1500), |el, role| {
                    if role != "AXRadioButton" {
                        return Look::Inside;
                    }
                    // Another page at its place: moved, or something else was opened in it. With
                    // profiles the window has the name of the profile before that of the page.
                    let same = text_attr(el, "AXTitle").is_some_and(|name| !name.trim().is_empty() && page.ends_with(name.trim()));
                    first = Ok(same.then(|| Tab { el: core_foundation::base::CFRetain(el), alone: None }));
                    Look::Found
                })
            };
            // Not everything was seen: then it is not known to be alone.
            if all { first } else { first.or(Ok(None)) }
        }

        /// None when it is no more.
        pub fn selected(&self) -> Option<bool> {
            match &self.alone {
                None => unsafe { chosen(self.el) },
                Some(page) => match self.first(page) {
                    Err(()) => Some(true), // still alone
                    Ok(tab) => Some(tab.and_then(|t| t.selected()).unwrap_or(false)),
                },
            }
        }

        /// Bring the tab to the front. True when it is there.
        pub fn select(&self) -> bool {
            if let Some(page) = &self.alone {
                return matches!(self.first(page), Ok(Some(tab)) if tab.select());
            }
            let t = std::time::Instant::now();
            unsafe {
                AXUIElementPerformAction(self.el, CFString::from_static_string("AXPress").as_concrete_TypeRef());
            }
            let there = (0..15).any(|_| {
                std::thread::sleep(std::time::Duration::from_millis(20));
                self.selected() == Some(true)
            });
            if there {
                // The page takes the keyboard a moment after its tab, and later on a busy computer: a paste
                // before that went nowhere. The tab itself shows how busy it is.
                std::thread::sleep((t.elapsed() * 3).clamp(std::time::Duration::from_millis(120), std::time::Duration::from_millis(900)));
            }
            there
        }
    }

    unsafe fn text_attr(el: CFTypeRef, name: &'static str) -> Option<String> {
        let v = copy_attr(el, name)?;
        let text = (core_foundation::base::CFGetTypeID(v) == CFString::type_id())
            .then(|| CFString::wrap_under_get_rule(v as CFStringRef).to_string());
        CFRelease(v);
        text
    }

    /// What a terminal shows and what is selected in it. Terminal, iTerm2 and Ghostty say so; None
    /// for the others.
    pub fn terminal_text(pid: i32) -> (Option<String>, Option<String>) {
        unsafe {
            let Some(el) = focused_element(pid) else { return (None, None) };
            AXUIElementSetMessagingTimeout(el, AX_TIMEOUT_SECS);
            let is_text = text_attr(el, "AXRole").as_deref() == Some("AXTextArea");
            let seen = if is_text { (text_attr(el, "AXValue"), text_attr(el, "AXSelectedText")) } else { (None, None) };
            CFRelease(el);
            seen
        }
    }

    /// The program file of a running app.
    pub fn executable(pid: i32) -> Option<std::path::PathBuf> {
        autoreleasepool(|| unsafe {
            let app: id = msg_send![class!(NSRunningApplication), runningApplicationWithProcessIdentifier: pid];
            if app == nil {
                return None;
            }
            let url: id = msg_send![app, executableURL];
            if url == nil {
                return None;
            }
            let path: id = msg_send![url, path];
            if path == nil {
                return None;
            }
            let c: *const std::os::raw::c_char = msg_send![path, UTF8String];
            (!c.is_null()).then(|| std::ffi::CStr::from_ptr(c).to_string_lossy().into_owned().into())
        })
    }

    /// The bundle of a running app: "/Applications/Notes.app".
    pub fn bundle(pid: i32) -> Option<std::path::PathBuf> {
        let exe = executable(pid)?;
        exe.ancestors().find(|p| p.extension().is_some_and(|e| e == "app")).map(Into::into)
    }

    /// A text field of another app, held so that the keyboard can be put back into it.
    pub struct Field {
        el: CFTypeRef,
        pid: i32,
    }
    // An accessibility element may be used and released from any thread.
    unsafe impl Send for Field {}
    impl Drop for Field {
        fn drop(&mut self) {
            unsafe { CFRelease(self.el) }
        }
    }

    unsafe fn focused_element(pid: i32) -> Option<CFTypeRef> {
        let ax = app_element(pid);
        if ax.is_null() {
            return None;
        }
        let el = copy_attr(ax, "AXFocusedUIElement");
        CFRelease(ax);
        el
    }

    /// The text field that has the keyboard in `pid`. None for anything else, and for apps that
    /// do not say (Chromium and Electron, unless a screen reader is on).
    pub fn text_field(pid: i32) -> Option<Field> {
        unsafe {
            let field = Field { el: focused_element(pid)?, pid };
            AXUIElementSetMessagingTimeout(field.el, AX_TIMEOUT_SECS);
            let role = text_attr(field.el, "AXRole")?;
            matches!(role.as_str(), "AXTextArea" | "AXTextField" | "AXComboBox").then_some(field)
        }
    }

    impl Field {
        pub fn has_keyboard(&self) -> bool {
            unsafe {
                focused_element(self.pid).map_or(false, |now| {
                    let same = CFEqual(now, self.el) != 0;
                    CFRelease(now);
                    same
                })
            }
        }

        /// Put the keyboard back into the field. True when it is there.
        pub fn focus(&self) -> bool {
            if self.has_keyboard() {
                return true;
            }
            unsafe {
                // Its window first: a tab of a Mac app is a window of its own.
                if let Some(w) = copy_attr(self.el, "AXWindow") {
                    AXUIElementPerformAction(w, CFString::from_static_string("AXRaise").as_concrete_TypeRef());
                    CFRelease(w);
                }
                let key = CFString::from_static_string("AXFocused");
                AXUIElementSetAttributeValue(self.el, key.as_concrete_TypeRef(), CFBoolean::true_value().as_CFTypeRef());
            }
            (0..15).any(|_| {
                std::thread::sleep(std::time::Duration::from_millis(20));
                self.has_keyboard()
            })
        }
    }

    /// Bring process `pid` to the front and, when `pos` is known, raise its window at that
    /// position. False when the process is gone: the caller falls back to the name.
    pub fn focus(pid: i32, pos: Option<(i32, i32)>) -> bool {
        let asked = autoreleasepool(|| unsafe {
            let app: id = msg_send![class!(NSRunningApplication), runningApplicationWithProcessIdentifier: pid];
            if app == nil {
                return None;
            }
            let ok: BOOL = msg_send![app, activateWithOptions: ACTIVATE_IGNORING_OTHER_APPS];
            Some(ok == YES)
        });
        // Turned down (NO) is not the end: there is a second way below.
        let Some(activated) = asked else { return false };
        if let Some((x, y)) = pos {
            let mut matched = false;
            unsafe {
                let ax = app_element(pid);
                if !ax.is_null() {
                    if let Some(wins) = copy_attr(ax, "AXWindows") {
                        let n = CFArrayGetCount(wins as CFArrayRef);
                        for i in 0..n {
                            let w = CFArrayGetValueAtIndex(wins as CFArrayRef, i) as CFTypeRef;
                            if window_pos(w) == Some((x, y)) {
                                let raise = CFString::from_static_string("AXRaise");
                                AXUIElementPerformAction(w, raise.as_concrete_TypeRef());
                                let main = CFString::from_static_string("AXMain");
                                AXUIElementSetAttributeValue(w, main.as_concrete_TypeRef(), CFBoolean::true_value().as_CFTypeRef());
                                matched = true;
                                break;
                            }
                        }
                        CFRelease(wins);
                    }
                    CFRelease(ax);
                }
            }
            dlog!("[Focus] pid {} window at {},{}: {}", pid, x, y, if matched { "raised" } else { "not found, app focus only" });
        }
        // Same settle time the AppleScript prelude gives the window server before the keystroke.
        std::thread::sleep(std::time::Duration::from_millis(150));
        // macOS may turn down an app that asks for another one while it is not in front itself.
        // The keystroke would then go to whatever the user is looking at.
        if frontmost_pid() != Some(pid) {
            unsafe {
                let ax = app_element(pid);
                if !ax.is_null() {
                    let front = CFString::from_static_string("AXFrontmost");
                    AXUIElementSetAttributeValue(ax, front.as_concrete_TypeRef(), CFBoolean::true_value().as_CFTypeRef());
                    CFRelease(ax);
                }
            }
            let there = (0..15).any(|_| {
                std::thread::sleep(std::time::Duration::from_millis(20));
                frontmost_pid() == Some(pid)
            });
            crate::diag::log("keys", if there { "the app came to the front at the second try" } else { "the app did not come to the front" });
            return activated || there;
        }
        true
    }
}

// Get active app without saving (just query) - macOS only
#[cfg(target_os = "macos")]
fn get_frontmost_app() -> Result<String, String> {
    get_frontmost_app_and_window().map(|(app, _)| app)
}

// Check if an app/window should be excluded from tracking
fn is_our_app(name: &str) -> bool {
    // Exclude windows with empty titles (our loading and recording windows have none).
    if name.trim().is_empty() {
        return true;
    }
    // Windows reports window TITLES here, and very short ones are overlays or system chrome.
    // macOS reports app NAMES, where a short one is a real app ("QQ") that was never tracked,
    // so the translate copied from and pasted into the previous app instead.
    #[cfg(target_os = "windows")]
    if name.trim().chars().count() < 3 {
        return true;
    }
    let lower = name.to_lowercase();
    
    // Browser names - if title contains these, it's a browser showing a website, NOT our app
    let browsers = ["brave", "chrome", "firefox", "edge", "safari", "opera", "vivaldi", "arc"];
    let is_browser = browsers.iter().any(|b| lower.contains(b));
    
    // If it's a browser, DON'T exclude it (even if showing vibetranslate.id website)
    if is_browser {
        return false;
    }
    
    // Exclude our app windows (only EXACT matches, not browser tabs)
    // Settings window: "VibeTranslate"
    if lower == "vibetranslate" || lower == "vibe translate" {
        return true;
    }
    // Our own AppleScript helper: during a copy/paste run the spawned osascript process can
    // momentarily read as the frontmost application process — capturing it as the "target app"
    // then makes every subsequent 'tell application "osascript"' fail (-1728).
    if lower == "osascript" {
        return true;
    }
    // Popup window: "Translation"
    if lower == "translation" {
        return true;
    }
    // Exclude Windows notification windows that can steal focus. Whole-title matches only: a
    // substring rule rejected real work ("Toast.tsx - Visual Studio Code") as "ours".
    if lower.contains("new notification") || lower == "notification" || lower == "toast" {
        return true;
    }
    // Exclude DevTools windows (they steal focus in dev mode). Prefix only, for the same
    // reason: "devtools.ts - Visual Studio Code" is the user's editor.
    if lower.starts_with("devtools") || lower.starts_with("developer tools") {
        return true;
    }
    // Exclude Tauri dev windows
    if lower.contains("localhost:") || lower.contains("127.0.0.1:") {
        return true;
    }
    false
}

// Start background tracker that polls frontmost app every 300ms
pub fn start_app_tracker() {
    let mut started = TRACKER_STARTED.lock().unwrap();
    if *started {
        dlog!("[AppTracker] Already started, skipping");
        return;
    }
    *started = true;
    drop(started);
    
    dlog!("[AppTracker] Starting background tracker...");
    
    thread::spawn(|| {
        // ~5 seconds at the 300ms tick below.
        #[cfg(target_os = "macos")]
        const REFRESH_EVERY_TICKS: u32 = 16;
        #[cfg(target_os = "macos")]
        let mut ticks_since_reading: u32 = 0;
        // The cheap name seen at the last full reading. The fast check must compare cheap to
        // cheap: NSWorkspace's localizedName differs from the System Events name for some apps
        // ("IntelliJ IDEA" vs "idea", "Android Studio" vs "studio", every localized system app
        // on a non-English Mac). Against LAST_ACTIVE_APP those never matched, so the tracker
        // ran osascript on every tick for as long as such an app was in front.
        #[cfg(target_os = "macos")]
        let mut last_cheap: Option<String> = None;
        #[cfg(target_os = "macos")]
        let mut last_cheap_pid: Option<i32> = None;
        loop {
            // While an operation has pinned the target, don't overwrite it.
            if tracker_is_paused() {
                thread::sleep(Duration::from_millis(100));
                continue;
            }
            #[cfg(target_os = "macos")]
            {
                // Cheap check first: the in-process name tells us whether anything changed at
                // all. When it has not — which is almost always, since this loops several times
                // a second while the user works in one window — we do not ask the other app for
                // its window position.
                let cheap_name = frontmost_name_fast();

                // Our own window being frontmost is not a change worth chasing: LAST_ACTIVE_APP
                // deliberately holds the last OTHER app, because that is what a paste needs.
                // Without this branch the name could never match the cache and we would pay for
                // the expensive reading on every tick the whole time Settings is open.
                if cheap_name.as_deref().map(is_our_app).unwrap_or(false) {
                    thread::sleep(Duration::from_millis(300));
                    continue;
                }

                // Same name is not the same app: two Chrome instances share one name.
                let cheap_pid = frontmost_pid_fast();
                let unchanged = cheap_pid == last_cheap_pid && (cheap_name.is_some() && cheap_name == last_cheap
                    || match (&cheap_name, LAST_ACTIVE_APP.lock().ok().as_deref()) {
                        (Some(now), Some(Some(prev))) => now == prev,
                        _ => false,
                    });
                let have_pos = LAST_ACTIVE_WIN_POS.lock().ok().map(|g| g.is_some()).unwrap_or(false);
                // Moving a window WITHIN one app changes its position without changing the name,
                // and nothing tells us about it. A slow refresh bounds how stale that can get at
                // a few seconds, while still costing a fraction of the old every-tick polling.
                let due_refresh = ticks_since_reading >= REFRESH_EVERY_TICKS;
                if unchanged && have_pos && !due_refresh {
                    ticks_since_reading += 1;
                    thread::sleep(Duration::from_millis(300));
                    continue;
                }
                ticks_since_reading = 0;
                // Something moved, or we have no position yet: take the full reading.
                if let Ok((app, pos, pid)) = get_frontmost_target() {
                    if !is_our_app(&app) {
                        last_cheap = cheap_name.clone();
                        last_cheap_pid = cheap_pid;
                        set_last_target_pid(pid);
                        if let Ok(mut guard) = LAST_ACTIVE_APP.lock() {
                            let prev = guard.clone();
                            *guard = Some(app.clone());
                            if prev.as_ref() != Some(&app) {
                                dlog!("[AppTracker] macOS: {} -> {}", prev.unwrap_or_default(), app);
                            }
                        }
                        // Window position too — pastes use it to AXRaise the exact window
                        // (one app can have windows on several monitors).
                        if let Ok(mut g) = LAST_ACTIVE_WIN_POS.lock() {
                            *g = pos;
                        }
                    }
                }
            }
            
            #[cfg(target_os = "windows")]
            {
                // Use proper Windows API to get foreground window and its HWND
                use windows::Win32::UI::WindowsAndMessaging::GetForegroundWindow;
                
                let hwnd = unsafe { GetForegroundWindow() };
                let hwnd_val = hwnd.0 as isize;
                
                if hwnd_val != 0 {
                    // Get window title to check if it's our app
                    if let Ok(app) = get_window_title_windows(hwnd) {
                        // Whose it is takes a look at all processes: only when it is a new one.
                        let known = LAST_ACTIVE_HWND.lock().is_ok_and(|g| *g == hwnd_val);
                        if !known && !is_our_window(hwnd, &app) {
                            // Store HWND
                            if let Ok(mut hwnd_guard) = LAST_ACTIVE_HWND.lock() {
                                let prev_hwnd = *hwnd_guard;
                                if prev_hwnd != hwnd_val {
                                    *hwnd_guard = hwnd_val;
                                    dlog!("[AppTracker] Windows HWND: {} -> {} ('{}')", prev_hwnd, hwnd_val, app);
                                    // Also store app name
                                    if let Ok(mut guard) = LAST_ACTIVE_APP.lock() {
                                        *guard = Some(app_name_windows(hwnd, &app));
                                    }
                                }
                            }
                        }
                    }
                }
            }
            
            thread::sleep(Duration::from_millis(300));
        }
    });
}



/// Ours by its title, or by the process it belongs to.
#[cfg(target_os = "windows")]
fn is_our_window(hwnd: windows::Win32::Foundation::HWND, title: &str) -> bool {
    if is_our_app(title) {
        return true;
    }
    let ours = crate::own_windows::is_ours(hwnd);
    if ours {
        dlog!("[is_our_window] '{}' is a part of ours", title);
    }
    ours
}

// Get window title from HWND using Windows API
#[cfg(target_os = "windows")]
fn get_window_title_windows(hwnd: windows::Win32::Foundation::HWND) -> Result<String, String> {
    use windows::Win32::UI::WindowsAndMessaging::{GetWindowTextW, GetWindowTextLengthW};
    
    unsafe {
        let len = GetWindowTextLengthW(hwnd);
        if len == 0 {
            return Ok(String::new());
        }
        
        let mut buffer: Vec<u16> = vec![0; (len + 1) as usize];
        let copied = GetWindowTextW(hwnd, &mut buffer);
        if copied == 0 {
            return Ok(String::new());
        }
        
        Ok(String::from_utf16_lossy(&buffer[..copied as usize]))
    }
}

// =============================================================================
// TERMINAL TYPE DETECTION (Windows)
// =============================================================================

/// Represents different terminal types that require different copy/paste strategies.
/// 
/// ## Why Different Strategies?
/// - GUI apps retain text selection when focus shifts
/// - Legacy console (CMD/PowerShell) LOSES selection when focus shifts
/// - Each terminal type has different keyboard shortcuts for copy/paste
#[cfg(target_os = "windows")]
#[derive(Debug, Clone, Copy, PartialEq)]
enum TerminalType {
    /// VS Code integrated terminal.
    /// - Copy: Ctrl+C (standard)
    /// - Selection: PERSISTS after focus loss (VS Code keeps selection state)
    VSCode,
    
    /// Windows Terminal (wt.exe) - the modern terminal.
    /// - Copy: Ctrl+Shift+C
    /// - Paste: Ctrl+Shift+V
    /// - Selection: Usually persists
    WindowsTerminal,
    
    /// Legacy console host (conhost.exe) running CMD or PowerShell.
    /// - Copy: RIGHT-CLICK in QuickEdit mode (selection lost on focus shift)
    /// - Paste: Ctrl+C (clear line) + Ctrl+V
    /// - Selection: DISAPPEARS when focus is lost - this is the core challenge!
    LegacyConsole,
    
    /// Unknown terminal or non-terminal application.
    /// - In terminal mode (Ctrl+Alt+Q): treated as LegacyConsole (Right-Click)
    /// - In normal mode (Ctrl+Alt+T): uses standard Ctrl+C
    Unknown,
}

/// Detects the terminal type based on window handle (HWND).
/// 
/// # Detection Strategy:
/// 1. Get window title and process name from HWND
/// 2. Match against known terminal patterns
/// 3. Return appropriate TerminalType for copy/paste strategy selection
/// 
/// # Arguments
/// * `hwnd` - Windows handle to the target window
/// 
/// # Returns
/// * `TerminalType` - The detected terminal type
#[cfg(target_os = "windows")]
fn detect_terminal_type(hwnd: windows::Win32::Foundation::HWND) -> TerminalType {
    // Step 1: Get window title (lowercased for case-insensitive matching)
    let window_title = get_window_title_windows(hwnd)
        .unwrap_or_default()
        .to_lowercase();
    
    // Step 2: Get process name from HWND
    let process_name = get_process_name_from_hwnd(hwnd);
    
    dlog!("[detect_terminal_type] Title: '{}', Process: '{}'", window_title, process_name);
    
    // The process name is authoritative when we have it. Window titles are what the user or
    // the running program set: a Chrome tab titled "Terminal - GitHub" is not a terminal, and
    // Windows Terminal's title is usually the shell's ("Windows PowerShell"), which the title
    // rules below would misread as a legacy console. Titles are only a fallback for when the
    // process could not be queried.
    let known = !process_name.is_empty();

    // --- VS Code Detection (and its forks) ---
    // VS Code terminal retains selection even after focus loss.
    // Check first because VS Code title may contain project paths.
    let vscode_proc = matches!(
        process_name.as_str(),
        "code.exe" | "code - insiders.exe" | "vscodium.exe" | "cursor.exe" | "windsurf.exe"
    );
    if vscode_proc
        || (!known && (window_title.contains("visual studio code") || window_title.contains("- code")))
    {
        dlog!("[detect_terminal_type] Detected: VSCode");
        return TerminalType::VSCode;
    }

    // --- Windows Terminal Detection ---
    // Modern terminal with Ctrl+Shift+C/V support
    if process_name == "windowsterminal.exe"
        || process_name == "wt.exe"
        || (!known && window_title.contains("windows terminal"))
    {
        dlog!("[detect_terminal_type] Detected: WindowsTerminal");
        return TerminalType::WindowsTerminal;
    }

    // --- Legacy Console Detection ---
    // CMD.exe or PowerShell running in conhost (legacy console host).
    // Title often shows full path: "C:\WINDOWS\system32\cmd.exe"
    let is_legacy_console = matches!(
        process_name.as_str(),
        "conhost.exe" | "openconsole.exe" | "cmd.exe" | "powershell.exe" | "pwsh.exe"
    ) || (!known
        && (window_title.contains("cmd.exe")
            || window_title.contains("command prompt")
            || (window_title.contains("powershell") && !window_title.contains("windows terminal"))));

    if is_legacy_console {
        dlog!("[detect_terminal_type] Detected: LegacyConsole");
        return TerminalType::LegacyConsole;
    }

    // --- Fallback: Generic "terminal" in title (process unknown only) ---
    // Assume modern Windows Terminal if just "terminal" appears
    if !known && window_title.contains("terminal") {
        dlog!("[detect_terminal_type] Detected: WindowsTerminal (from title fallback)");
        return TerminalType::WindowsTerminal;
    }
    
    dlog!("[detect_terminal_type] Detected: Unknown");
    TerminalType::Unknown
}

/// The program a window belongs to, as people know it ("Microsoft Word"). Its title used to be
/// passed around as the app's name: a Word document called "report pdf.docx" was then taken for a
/// PDF reader, and any YouTube comment box for a media player, and got the popup instead.
#[cfg(target_os = "windows")]
fn app_name_windows(hwnd: windows::Win32::Foundation::HWND, title: &str) -> String {
    match windows_app_name(&get_process_name_from_hwnd(hwnd)) {
        Some(name) => name,
        None => title.to_string(),
    }
}

/// None for a program that cannot be told (elevated, or the shared host of Store apps).
#[cfg(any(target_os = "windows", test))]
fn windows_app_name(exe: &str) -> Option<String> {
    let exe = exe.to_lowercase();
    let stem = exe.strip_suffix(".exe").unwrap_or(&exe);
    Some(match stem {
        "" | "applicationframehost" => return None,
        "chrome" => "Google Chrome".into(),
        "msedge" => "Microsoft Edge".into(),
        "firefox" => "Firefox".into(),
        "brave" => "Brave".into(),
        "winword" => "Microsoft Word".into(),
        "excel" => "Microsoft Excel".into(),
        "powerpnt" => "Microsoft PowerPoint".into(),
        "outlook" | "olk" => "Microsoft Outlook".into(),
        "onenote" => "OneNote".into(),
        "ms-teams" | "teams" => "Microsoft Teams".into(),
        "code" => "Visual Studio Code".into(),
        "windowsterminal" => "Windows Terminal".into(),
        "whatsapp" | "whatsapp.root" => "WhatsApp".into(),
        "acrobat" | "acrord32" => "Adobe Acrobat".into(),
        other => {
            let mut c = other.chars();
            c.next().map(|f| f.to_uppercase().chain(c).collect()).unwrap_or_default()
        }
    })
}

/// The program of the window the text came from ("code.exe"). Empty when it cannot be told.
#[cfg(target_os = "windows")]
pub(crate) fn target_process() -> String {
    match LAST_ACTIVE_HWND.lock().map(|g| *g).unwrap_or(0) {
        0 => String::new(),
        hwnd => get_process_name_from_hwnd(windows::Win32::Foundation::HWND(hwnd as *mut std::ffi::c_void)),
    }
}

/// Helper function to get process name from HWND.
/// 
/// Uses Windows APIs: GetWindowThreadProcessId → OpenProcess → QueryFullProcessImageNameW
#[cfg(target_os = "windows")]
fn get_process_name_from_hwnd(hwnd: windows::Win32::Foundation::HWND) -> String {
    use windows::Win32::UI::WindowsAndMessaging::GetWindowThreadProcessId;
    use windows::Win32::System::Threading::{OpenProcess, PROCESS_QUERY_LIMITED_INFORMATION};
    
    unsafe {
        // Get process ID from window handle
        let mut process_id: u32 = 0;
        GetWindowThreadProcessId(hwnd, Some(&mut process_id));
        
        if process_id == 0 {
            return String::new();
        }
        
        // Open process with limited query access
        let process_handle = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, false, process_id);
        
        match process_handle {
            Ok(handle) => {
                let name = process_exe_name(handle);
                let _ = windows::Win32::Foundation::CloseHandle(handle);
                name.map(|n| n.to_lowercase()).unwrap_or_default()
            }
            Err(_) => String::new()
        }
    }
}

// Executable file name ("WindowsTerminal.exe") of an opened process.
//
// GetModuleBaseNameW needs PROCESS_QUERY_INFORMATION | PROCESS_VM_READ, but callers open the
// process with PROCESS_QUERY_LIMITED_INFORMATION (the only right that works on elevated and
// protected processes). It failed every time, so every process-name check was dead and
// terminal detection ran on window titles alone: a Chrome tab titled "Terminal - GitHub" got
// Ctrl+Shift+C, which opens DevTools. QueryFullProcessImageNameW works with the limited right.
#[cfg(target_os = "windows")]
pub(crate) unsafe fn process_exe_name(handle: windows::Win32::Foundation::HANDLE) -> Option<String> {
    use windows::Win32::System::Threading::{QueryFullProcessImageNameW, PROCESS_NAME_WIN32};
    let mut buf = [0u16; 1024];
    let mut len = buf.len() as u32;
    QueryFullProcessImageNameW(handle, PROCESS_NAME_WIN32, windows::core::PWSTR(buf.as_mut_ptr()), &mut len).ok()?;
    let full = String::from_utf16_lossy(&buf[..len as usize]);
    full.rsplit(|c| c == '\\' || c == '/').next().filter(|n| !n.is_empty()).map(|n| n.to_string())
}

/// Whether the captured target window is a terminal, judged by its PROCESS (see
/// detect_terminal_type). The frontend used to decide this by matching the window title
/// against "cmd"/"terminal"/"powershell", so an editor showing cmd.go, or a browser tab about
/// Windows Terminal, took the terminal-replace path: End + backspaces erased the end of the
/// user's line, and the copy sent Ctrl+Shift+C (DevTools in a browser).
///
/// VS Code and its forks are NOT terminals here: the window is mostly an editor, and that same
/// path ate the end of the user's line and pasted the translation without its line breaks. Their
/// built-in terminal is told apart after the copy (terminal::copied_in_editor_terminal).
#[tauri::command]
pub async fn target_is_terminal() -> bool {
    #[cfg(target_os = "windows")]
    {
        let hwnd_val = LAST_ACTIVE_HWND.lock().map(|g| *g).unwrap_or(0);
        if hwnd_val == 0 {
            return false;
        }
        let hwnd = windows::Win32::Foundation::HWND(hwnd_val as *mut std::ffi::c_void);
        !matches!(detect_terminal_type(hwnd), TerminalType::Unknown | TerminalType::VSCode)
    }
    #[cfg(target_os = "linux")]
    {
        linux_x11::target_is_terminal()
    }
    #[cfg(target_os = "macos")]
    {
        false
    }
}

/// How many times the clipboard has changed. Comparing it before and after a copy tells
/// "nothing was selected" from "the same text again" without writing anything to the clipboard.
/// None where the system does not count.
#[tauri::command]
pub async fn clipboard_serial() -> Option<i64> {
    #[cfg(target_os = "macos")]
    {
        use objc::{class, msg_send, sel, sel_impl};
        objc::rc::autoreleasepool(|| unsafe {
            let board: cocoa::base::id = msg_send![class!(NSPasteboard), generalPasteboard];
            if board.is_null() {
                return None;
            }
            let count: isize = msg_send![board, changeCount];
            Some(count as i64)
        })
    }
    #[cfg(target_os = "windows")]
    {
        // 0 = no access to the clipboard: say "not counted" rather than "never changes".
        let n = unsafe { windows::Win32::System::DataExchange::GetClipboardSequenceNumber() };
        (n != 0).then_some(n as i64)
    }
    #[cfg(target_os = "linux")]
    {
        None
    }
}

// Get selected text from terminal using Console APIs
// This uses AttachConsole + GetConsoleSelectionInfo + ReadConsoleOutputCharacter
// Must be called BEFORE focus changes to get the selection
#[cfg(target_os = "windows")]
fn get_terminal_selection_from_hwnd(hwnd: windows::Win32::Foundation::HWND) -> Result<String, String> {
    use windows::Win32::Foundation::HANDLE;
    use windows::Win32::UI::WindowsAndMessaging::GetWindowThreadProcessId;
    use windows::Win32::System::Console::{
        AttachConsole, FreeConsole,
        GetStdHandle, STD_OUTPUT_HANDLE,
    };
    use windows::core::PCWSTR;
    
    dlog!("[get_terminal_selection_from_hwnd] === ENTERING FUNCTION ===");
    dlog!("[get_terminal_selection_from_hwnd] HWND: {:?}", hwnd.0);
    
    unsafe {
        // Step 1: Get process ID from HWND
        let mut process_id: u32 = 0;
        dlog!("[get_terminal_selection] Getting process ID from HWND...");
        GetWindowThreadProcessId(hwnd, Some(&mut process_id));
        
        if process_id == 0 {
            dlog!("[get_terminal_selection] ERROR: Process ID is 0!");
            return Err("Could not get process ID from HWND".to_string());
        }
        
        dlog!("[get_terminal_selection] Process ID: {}", process_id);
        
        // Step 2: Try to attach to the target console
        // In dev mode (cargo run), we already have a console attached
        // FreeConsole would disconnect our stdout and cause hangs
        // So we use a different strategy: spawn a helper or skip in dev mode
        dlog!("[get_terminal_selection] Attempting AttachConsole({})...", process_id);
        
        let attach_result = AttachConsole(process_id);
        if attach_result.is_err() {
            let error_code = std::io::Error::last_os_error().raw_os_error().unwrap_or(0);
            dlog!("[get_terminal_selection] AttachConsole failed, error code: {}", error_code);
            
            // ERROR_ACCESS_DENIED (5) = already have a console (dev mode)
            // ERROR_INVALID_HANDLE (6) = process doesn't have a console
            // ERROR_GEN_FAILURE (31) = device not functioning
            // ERROR_INVALID_PARAMETER (87) = process doesn't exist
            if error_code == 5 {
                // In dev mode, we can't use Console API because FreeConsole
                // would disconnect our stdout. Return error and fallback to Ctrl+C
                dlog!("[get_terminal_selection] App already has console (dev mode) - Console API not available");
                return Err("Console API not available in dev mode (app already has console)".to_string());
            } else if error_code == 6 || error_code == 31 {
                // Target process doesn't have a console (e.g., Windows Terminal uses ConPTY)
                dlog!("[get_terminal_selection] Target process doesn't have a traditional console");
                return Err(format!("Target process has no console (error {})", error_code));
            } else {
                let err_msg = format!("AttachConsole failed with error code {}", error_code);
                dlog!("[get_terminal_selection] {}", err_msg);
                return Err(err_msg);
            }
        }
        
        dlog!("[get_terminal_selection] AttachConsole SUCCESS - attached to PID {}", process_id);
        
        // Step 4: Get console selection info using raw Windows API
        // CONSOLE_SELECTION_INFO struct:
        // DWORD dwFlags
        // COORD dwSelectionAnchor (2x SHORT)
        // SMALL_RECT srSelection (4x SHORT)
        #[repr(C)]
        #[derive(Default)]
        struct CONSOLE_SELECTION_INFO {
            dw_flags: u32,
            dw_selection_anchor_x: i16,
            dw_selection_anchor_y: i16,
            sr_selection_left: i16,
            sr_selection_top: i16,
            sr_selection_right: i16,
            sr_selection_bottom: i16,
        }
        
        // Load kernel32 dynamically to call GetConsoleSelectionInfo
        type GetConsoleSelectionInfoFn = unsafe extern "system" fn(*mut CONSOLE_SELECTION_INFO) -> i32;
        
        let kernel32_name: Vec<u16> = "kernel32.dll\0".encode_utf16().collect();
        let kernel32 = windows::Win32::System::LibraryLoader::LoadLibraryW(
            PCWSTR::from_raw(kernel32_name.as_ptr())
        );
        
        if kernel32.is_err() {
            let _ = FreeConsole();
            return Err("Could not load kernel32.dll".to_string());
        }
        
        let kernel32 = kernel32.unwrap();
        
        let proc_name = std::ffi::CString::new("GetConsoleSelectionInfo").unwrap();
        let get_selection_fn = windows::Win32::System::LibraryLoader::GetProcAddress(
            kernel32,
            windows::core::PCSTR::from_raw(proc_name.as_ptr() as *const u8)
        );
        
        if get_selection_fn.is_none() {
            let _ = FreeConsole();
            // Note: Not calling FreeLibrary as it's not available in the features we have
            return Err("GetConsoleSelectionInfo not found".to_string());
        }
        
        let get_console_selection_info: GetConsoleSelectionInfoFn = 
            std::mem::transmute(get_selection_fn.unwrap());
        
        let mut selection_info = CONSOLE_SELECTION_INFO::default();
        let result = get_console_selection_info(&mut selection_info);
        
        if result == 0 {
            let error = std::io::Error::last_os_error();
            let _ = FreeConsole();
            return Err(format!("GetConsoleSelectionInfo failed: {}", error));
        }
        
        dlog!("[get_terminal_selection] Selection flags: 0x{:04X}", selection_info.dw_flags);
        dlog!("[get_terminal_selection] Selection rect: ({},{}) - ({},{})", 
            selection_info.sr_selection_left, selection_info.sr_selection_top,
            selection_info.sr_selection_right, selection_info.sr_selection_bottom);
        
        // Check if there's a selection
        if (selection_info.dw_flags & CONSOLE_SELECTION_NOT_EMPTY) == 0 {
            let _ = FreeConsole();
            return Err("No text selected in terminal".to_string());
        }
        
        // Step 5: Read the selected text using ReadConsoleOutputCharacterW
        let stdout_handle = GetStdHandle(STD_OUTPUT_HANDLE);
        if stdout_handle.is_err() {
            let _ = FreeConsole();
            return Err("Could not get stdout handle".to_string());
        }
        let stdout_handle = stdout_handle.unwrap();
        
        // Calculate selection dimensions
        let left = selection_info.sr_selection_left;
        let top = selection_info.sr_selection_top;
        let right = selection_info.sr_selection_right;
        let bottom = selection_info.sr_selection_bottom;
        let width = (right - left + 1) as usize;
        let height = (bottom - top + 1) as usize;
        
        dlog!("[get_terminal_selection] Reading {}x{} chars starting at ({},{})", 
            width, height, left, top);
        
        // Read each row using ReadConsoleOutputCharacterW
        // COORD is packed as: X in low word, Y in high word
        type ReadConsoleOutputCharacterWFn = unsafe extern "system" fn(
            HANDLE, *mut u16, u32, u32, *mut u32
        ) -> i32;
        
        let proc_name2 = std::ffi::CString::new("ReadConsoleOutputCharacterW").unwrap();
        let read_fn = windows::Win32::System::LibraryLoader::GetProcAddress(
            kernel32,
            windows::core::PCSTR::from_raw(proc_name2.as_ptr() as *const u8)
        );
        
        if read_fn.is_none() {
            let _ = FreeConsole();
            return Err("ReadConsoleOutputCharacterW not found".to_string());
        }
        
        let read_console_output_character_w: ReadConsoleOutputCharacterWFn = 
            std::mem::transmute(read_fn.unwrap());
        
        let mut result_text = String::new();
        
        for row in 0..height {
            let y = top + row as i16;
            // COORD is packed: low word = X, high word = Y
            let coord: u32 = ((y as u16 as u32) << 16) | (left as u16 as u32);
            
            let mut buffer: Vec<u16> = vec![0; width + 1];
            let mut chars_read: u32 = 0;
            
            let success = read_console_output_character_w(
                stdout_handle,
                buffer.as_mut_ptr(),
                width as u32,
                coord,
                &mut chars_read
            );
            
            if success != 0 && chars_read > 0 {
                let line = String::from_utf16_lossy(&buffer[..chars_read as usize]);
                result_text.push_str(line.trim_end());
                if row < height - 1 {
                    result_text.push('\n');
                }
            }
        }
        
        // Cleanup
        let _ = FreeConsole();
        
        let trimmed = result_text.trim().to_string();
        if trimmed.is_empty() {
            return Err("Selection was empty".to_string());
        }
        
        dlog!("[get_terminal_selection] Read {} chars: '{}'", 
            trimmed.len(), 
            if trimmed.len() > 50 { format!("{}...", trimmed.chars().take(50).collect::<String>()) } else { trimmed.clone() });
        
        Ok(trimmed)
    }
}

// Try to get terminal selection - wrapper that handles errors gracefully
// Uses the SAVED HWND from background tracker, not current foreground!
#[cfg(target_os = "windows")]
fn try_get_terminal_selection() -> Option<String> {
    use windows::Win32::Foundation::HWND;
    
    // Use the SAVED hwnd from tracker, NOT current foreground
    // This is critical because by the time this function is called,
    // focus may have already shifted to our app
    let hwnd_val = {
        let guard = LAST_ACTIVE_HWND.lock().ok()?;
        *guard
    };
    
    if hwnd_val == 0 {
        dlog!("[try_get_terminal_selection] No saved HWND");
        return None;
    }
    
    let hwnd = HWND(hwnd_val as *mut std::ffi::c_void);
    
    // Get window title to check if it's a terminal
    let title = get_window_title_windows(hwnd).unwrap_or_default();
    let lower_title = title.to_lowercase();
    
    dlog!("[try_get_terminal_selection] Saved HWND: {} title: '{}'", hwnd_val, title);
    
    // Only try console APIs for terminal windows
    let is_terminal = lower_title.contains("cmd") 
        || lower_title.contains("powershell")
        || lower_title.contains("windows terminal")
        || lower_title.contains("command prompt")
        || lower_title.contains("administrator:")
        || lower_title.contains("conhost");
    
    if !is_terminal {
        dlog!("[try_get_terminal_selection] Not a terminal window: '{}'", title);
        return None;
    }
    
    dlog!("[try_get_terminal_selection] Detected terminal: '{}'", title);
    
    match get_terminal_selection_from_hwnd(hwnd) {
        Ok(text) => {
            dlog!("[try_get_terminal_selection] SUCCESS! Got: '{}'", 
                if text.chars().count() > 30 { format!("{}...", text.chars().take(30).collect::<String>()) } else { text.clone() });
            Some(text)
        }
        Err(e) => {
            dlog!("[try_get_terminal_selection] Failed: {}", e);
            None
        }
    }
}

// Restore focus to saved HWND using Windows API
// Uses AttachThreadInput trick to bypass Windows focus-stealing prevention
#[cfg(target_os = "windows")]
fn restore_foreground_window() -> Result<(), String> {
    use windows::Win32::Foundation::HWND;
    use windows::Win32::UI::WindowsAndMessaging::{
        SetForegroundWindow, IsIconic, ShowWindow, SW_RESTORE,
        GetWindowThreadProcessId, GetForegroundWindow
    };
    use windows::Win32::System::Threading::GetCurrentThreadId;
    
    let hwnd_val = {
        let guard = LAST_ACTIVE_HWND.lock().map_err(|e| e.to_string())?;
        *guard
    };
    
    if hwnd_val == 0 {
        return Err("No saved HWND".to_string());
    }
    
    unsafe {
        let hwnd = HWND(hwnd_val as *mut std::ffi::c_void);
        
        // Only restore if window is minimized (IsIconic), NOT if maximized
        if IsIconic(hwnd).as_bool() {
            dlog!("[restore_foreground_window] Window is minimized, restoring...");
            let _ = ShowWindow(hwnd, SW_RESTORE);
            std::thread::sleep(std::time::Duration::from_millis(50));
        }
        
        // Get current foreground window's thread
        let foreground = GetForegroundWindow();
        let foreground_thread = GetWindowThreadProcessId(foreground, None);
        let current_thread = GetCurrentThreadId();
        let target_thread = GetWindowThreadProcessId(hwnd, None);
        
        dlog!("[restore_foreground_window] Threads: current={}, foreground={}, target={}", 
                 current_thread, foreground_thread, target_thread);
        
        // Attach input threads to allow SetForegroundWindow to work
        // This bypasses Windows focus-stealing prevention
        use windows::Win32::System::Threading::AttachThreadInput;
        
        let mut attached_current = false;
        let mut attached_target = false;
        
        if current_thread != foreground_thread {
            if AttachThreadInput(current_thread, foreground_thread, true).as_bool() {
                attached_current = true;
            }
        }
        if target_thread != foreground_thread && target_thread != current_thread {
            if AttachThreadInput(target_thread, foreground_thread, true).as_bool() {
                attached_target = true;
            }
        }
        
        // Now SetForegroundWindow should work
        let result = SetForegroundWindow(hwnd);
        
        // Detach threads
        if attached_current {
            let _ = AttachThreadInput(current_thread, foreground_thread, false);
        }
        if attached_target {
            let _ = AttachThreadInput(target_thread, foreground_thread, false);
        }
        
        if result.as_bool() {
            dlog!("[restore_foreground_window] Success: HWND {}", hwnd_val);
            Ok(())
        } else {
            dlog!("[restore_foreground_window] SetForegroundWindow returned false for HWND {}", hwnd_val);
            Ok(())
        }
    }
}

/// The app we paste into, in front, and still there a moment later. Hiding a window of ours that had
/// the keyboard makes Windows hand it on, and that can come after we have asked for the app: then
/// our own Settings window was in front, and the text went nowhere (a trial run, 2026-12-24).
#[cfg(target_os = "windows")]
#[must_use]
fn bring_target_to_front(target: isize) -> bool {
    use windows::Win32::Foundation::HWND;
    use windows::Win32::UI::WindowsAndMessaging::{GetForegroundWindow, GetWindowThreadProcessId};
    let process = |hwnd: HWND| {
        let mut pid = 0u32;
        unsafe { GetWindowThreadProcessId(hwnd, Some(&mut pid)) };
        pid
    };
    let wanted = if target == 0 { 0 } else { process(HWND(target as *mut std::ffi::c_void)) };
    if target != 0 && wanted == 0 {
        crate::diag::log("keys", "the window to paste into is gone");
        return false;
    }
    for again in 0..8 {
        if let Err(e) = restore_foreground_window() {
            dlog!("[simulate_paste] Could not restore foreground ({}), proceeding anyway", e);
        }
        std::thread::sleep(Duration::from_millis(100));
        // Any window of that app will do: it may have a dialog of its own in front.
        if wanted == 0 || process(unsafe { GetForegroundWindow() }) == wanted {
            if again > 0 {
                crate::diag::log("keys", &format!("the app to paste into came to the front at try {}", again + 1));
            }
            return true;
        }
    }
    crate::diag::log("keys", "the app to paste into did not come to the front");
    false
}

#[cfg(target_os = "windows")]
fn get_frontmost_app_windows() -> Result<String, String> {
    use std::os::windows::process::CommandExt;
    const CREATE_NO_WINDOW: u32 = 0x08000000;
    
    // Simple PowerShell command to get foreground window process name
    let output = std::process::Command::new(r"C:\Windows\System32\WindowsPowerShell\v1.0\powershell.exe")
        .args([
            "-NoProfile", 
            "-Command",
            "(Get-Process -Id (Get-CimInstance Win32_Process | Where-Object { $_.ProcessId -eq [System.Diagnostics.Process]::GetCurrentProcess().Id }).ParentProcessId -EA 0).ProcessName; (Get-Process | Where-Object { $_.MainWindowHandle -ne 0 } | Sort-Object -Property CPU -Descending | Select-Object -First 1).ProcessName"
        ])
        .creation_flags(CREATE_NO_WINDOW)
        .output();
    
    match output {
        Ok(out) if out.status.success() => {
            let result = String::from_utf8_lossy(&out.stdout)
                .lines()
                .filter(|l| !l.trim().is_empty())
                .last()
                .unwrap_or("")
                .trim()
                .to_string();
            
            if result.is_empty() {
                Err("Empty detection result".to_string())
            } else {
                Ok(result)
            }
        }
        Ok(out) => {
            let stderr = String::from_utf8_lossy(&out.stderr);
            Err(format!("PS error: {}", stderr.chars().take(50).collect::<String>()))
        }
        Err(e) => Err(format!("Failed: {}", e))
    }
}

#[tauri::command]
pub async fn save_active_app() -> Result<String, String> {
    #[cfg(target_os = "macos")]
    {
        let app_name = get_frontmost_app()?;
        
        // Only save if it's NOT our app
        if !is_our_app(&app_name) {
            let mut guard = LAST_ACTIVE_APP.lock().map_err(|e| e.to_string())?;
            *guard = Some(app_name.clone());
            Ok(app_name)
        } else {
            // Return previously saved app if available
            let guard = LAST_ACTIVE_APP.lock().map_err(|e| e.to_string())?;
            if let Some(ref prev) = *guard {
                Ok(prev.clone())
            } else {
                Err("No previous app saved".to_string())
            }
        }
    }
    
    #[cfg(target_os = "windows")]
    {
        // On Windows, DON'T query PowerShell (it detects itself)
        // Just return the background-tracked app
        let guard = LAST_ACTIVE_APP.lock().map_err(|e| e.to_string())?;
        if let Some(ref saved) = *guard {
            Ok(saved.clone())
        } else {
            Err("No app tracked yet - please click on another app first".to_string())
        }
    }
    #[cfg(target_os = "linux")]
    {
        let app = "Linux".to_string();
        if let Ok(mut guard) = LAST_ACTIVE_APP.lock() {
            *guard = Some(app.clone());
        }
        Ok(app)
    }
}

// Capture foreground HWND immediately - call this at the START of translate
// before any windows are shown or focus changes
#[tauri::command]
pub async fn capture_foreground_hwnd(live: bool, long_pin: Option<bool>) -> Result<String, String> {
    // Pin the target: from here until the paste, the background tracker won't overwrite it, so a
    // Cmd-Tab (or an overlay) mid-operation can't redirect the paste to the wrong app. The paste
    // (or a cancel) lifts the pin; the expiry is only a safety net for an op that died. It must
    // outlast the OPERATION: 60s covers a slow translation, but a voice dictation legally runs to
    // 15 minutes, and on Windows the paste re-reads the live tracker slot — with a 60s pin the
    // tracker resumed mid-dictation and a final transcript aimed at Slack landed in the browser
    // the user had alt-tabbed to.
    //
    // The pin length is its own flag, not `live`: voice switched to live=true (a fresh reading
    // of the frontmost window), which silently cut its pin to 60s and brought that bug back.
    pause_tracker(if long_pin.unwrap_or(!live) { 16 * 60 } else { 60 });

    #[cfg(target_os = "macos")]
    {
        // live=true (translate): query the LIVE frontmost app so a Cmd-Tab right before the
        // shortcut is respected. live=false: read the ≤300ms tracker cache instead.
        if live {
            if let Ok((app, pos, pid)) = get_frontmost_target() {
                if !is_our_app(&app) {
                    // A dictation is long enough to go elsewhere in the same window meanwhile.
                    if let (Some(true), Some(pid)) = (long_pin, pid) {
                        crate::origin::remember(pid);
                    }
                    set_last_target_pid(pid);
                    if let Ok(mut guard) = LAST_ACTIVE_APP.lock() {
                        *guard = Some(app.clone());
                    }
                    if let Ok(mut g) = LAST_ACTIVE_WIN_POS.lock() {
                        *g = pos;
                    }
                    return Ok(app);
                }
            }
        }
        let guard = LAST_ACTIVE_APP.lock().map_err(|e| e.to_string())?;
        guard.clone().ok_or_else(|| "No app tracked".to_string())
    }
    
    #[cfg(target_os = "windows")]
    {
        let _ = live; // GetForegroundWindow is instant on Windows — always query live
        use windows::Win32::UI::WindowsAndMessaging::GetForegroundWindow;

        // DEBUG: Get saved values FIRST for comparison
        let saved_hwnd = LAST_ACTIVE_HWND.lock().map(|g| *g).unwrap_or(0);
        let saved_app = LAST_ACTIVE_APP.lock().map(|g| g.clone()).unwrap_or(None);
        
        // Get the CURRENT foreground window RIGHT NOW
        let hwnd = unsafe { GetForegroundWindow() };
        let hwnd_val = hwnd.0 as isize;
        
        // Get window title
        let title = if hwnd_val != 0 {
            get_window_title_windows(hwnd).unwrap_or_default()
        } else {
            String::new()
        };
        
        // DEBUG: Log comprehensive state
        dlog!("[capture_foreground_hwnd] === DEBUG STATE ===");
        dlog!("[capture_foreground_hwnd] Current foreground HWND: {} title: '{}'", hwnd_val, title);
        dlog!("[capture_foreground_hwnd] Saved HWND: {} app: '{}'", saved_hwnd, saved_app.clone().unwrap_or_default());
        let ours = is_our_window(hwnd, &title);
        dlog!("[capture_foreground_hwnd] is_our_window('{}') = {}", title, ours);
        
        if hwnd_val == 0 {
            dlog!("[capture_foreground_hwnd] ERROR: No foreground window, returning saved: '{}'", saved_app.clone().unwrap_or_default());
            return saved_app.ok_or_else(|| "No foreground window and no saved app".to_string());
        }
        
        // Only save if not our app
        if !ours {
            // Update HWND
            if let Ok(mut guard) = LAST_ACTIVE_HWND.lock() {
                *guard = hwnd_val;
            }
            let name = app_name_windows(hwnd, &title);
            if let Ok(mut guard) = LAST_ACTIVE_APP.lock() {
                *guard = Some(name.clone());
            }
            dlog!("[capture_foreground_hwnd] RESULT: Using CURRENT foreground '{}'", name);
            Ok(name)
        } else {
            // Return existing saved app
            dlog!("[capture_foreground_hwnd] RESULT: Current is our app, returning SAVED '{}'", saved_app.clone().unwrap_or_default());
            saved_app.ok_or_else(|| "No previous app saved".to_string())
        }
    }
    #[cfg(target_os = "linux")]
    {
        let _ = live;
        pause_tracker(16 * 60);
        let app = linux_x11::capture().unwrap_or_else(|| "Linux".to_string());
        if let Ok(mut guard) = LAST_ACTIVE_APP.lock() {
            *guard = Some(app.clone());
        }
        Ok(app)
    }
}

// Capture foreground HWND AND immediately send Ctrl+C in one atomic operation
// This is critical for terminal mode where focus shifts quickly
// Returns the window title of the captured window
#[tauri::command]
pub async fn capture_and_copy() -> Result<String, String> {
    #[cfg(target_os = "macos")]
    {
        // On macOS, capture then copy
        let title = {
            let guard = LAST_ACTIVE_APP.lock().map_err(|e| e.to_string())?;
            guard.clone().unwrap_or_default()
        };
        
        // Send Cmd+C
        let script = r#"
            tell application "System Events"
                keystroke "c" using command down
            end tell
            delay 0.15
        "#;
        
        let output = std::process::Command::new("osascript")
            .arg("-e")
            .arg(script)
            .output()
            .map_err(|e| format!("Failed to run AppleScript: {}", e))?;
        
        if !output.status.success() {
            let stderr = String::from_utf8_lossy(&output.stderr);
            return Err(format!("Copy failed: {}", stderr));
        }
        
        Ok(title)
    }
    
    #[cfg(target_os = "windows")]
    {
        use windows::Win32::UI::WindowsAndMessaging::GetForegroundWindow;
        use enigo::{Direction, Enigo, Key, Keyboard, Settings};
        
        dlog!("[capture_and_copy] === ATOMIC CAPTURE + COPY ===");
        
        // Step 1: Capture HWND immediately
        let hwnd = unsafe { GetForegroundWindow() };
        let hwnd_val = hwnd.0 as isize;
        
        if hwnd_val == 0 {
            return Err("No foreground window".to_string());
        }
        
        let title = get_window_title_windows(hwnd).unwrap_or_default();
        dlog!("[capture_and_copy] Captured: HWND={} title='{}'", hwnd_val, title);
        
        // Save HWND for later restore
        if !is_our_window(hwnd, &title) {
            if let Ok(mut guard) = LAST_ACTIVE_HWND.lock() {
                *guard = hwnd_val;
            }
            if let Ok(mut guard) = LAST_ACTIVE_APP.lock() {
                *guard = Some(title.clone());
            }
        }
        
        // Step 2: Wait for shortcut keys to be released
        dlog!("[capture_and_copy] Waiting 150ms for shortcut release...");
        std::thread::sleep(std::time::Duration::from_millis(150));
        
        // Step 3: RESTORE focus to captured HWND before sending Ctrl+C
        // This is critical because focus may have shifted during the wait
        dlog!("[capture_and_copy] Restoring focus to captured HWND...");
        match restore_foreground_window() {
            Ok(_) => dlog!("[capture_and_copy] Focus restored OK"),
            Err(e) => dlog!("[capture_and_copy] Focus restore failed: {}", e),
        }
        
        // Small delay for focus to settle
        std::thread::sleep(std::time::Duration::from_millis(50));
        
        // Step 4: Send Ctrl+C to the now-focused window
        dlog!("[capture_and_copy] Sending Ctrl+C...");
        let mut enigo = Enigo::new(&Settings::default())
            .map_err(|e| format!("Failed to init keyboard: {}", e))?;
        
        enigo.key(Key::Control, Direction::Press).map_err(|e| e.to_string())?;
        std::thread::sleep(std::time::Duration::from_millis(30));
        enigo.key(KEY_C, Direction::Press).map_err(|e| e.to_string())?;
        std::thread::sleep(std::time::Duration::from_millis(30));
        enigo.key(KEY_C, Direction::Release).map_err(|e| e.to_string())?;
        std::thread::sleep(std::time::Duration::from_millis(30));
        enigo.key(Key::Control, Direction::Release).map_err(|e| e.to_string())?;
        
        // Wait for clipboard to update
        std::thread::sleep(std::time::Duration::from_millis(100));
        dlog!("[capture_and_copy] Done");
        
        Ok(title)
    }
    #[cfg(target_os = "linux")]
    {
        let title = "Linux".to_string();
        if let Ok(mut guard) = LAST_ACTIVE_APP.lock() {
            *guard = Some(title.clone());
        }
        linux_send_key_combo('c', false)?;
        std::thread::sleep(std::time::Duration::from_millis(120));
        Ok(title)
    }
}

// Get target app - ALWAYS get current frontmost, don't use cached
#[tauri::command]
pub async fn get_target_app() -> Result<String, String> {
    dlog!("[get_target_app] Called");
    
    #[cfg(target_os = "macos")]
    {
        // Always get current frontmost app
        let frontmost = get_frontmost_app()?;
        dlog!("[get_target_app] macOS frontmost: {}", frontmost);
        
        // If frontmost is our app, use the background-tracked app
        if is_our_app(&frontmost) {
            let guard = LAST_ACTIVE_APP.lock().map_err(|e| e.to_string())?;
            if let Some(ref saved) = *guard {
                dlog!("[get_target_app] Using cached (our app is frontmost): {}", saved);
                return Ok(saved.clone());
            }
            return Err("No target app - please click on another app first".to_string());
        }
        
        // Save and return current frontmost
        let mut guard = LAST_ACTIVE_APP.lock().map_err(|e| e.to_string())?;
        *guard = Some(frontmost.clone());
        dlog!("[get_target_app] Returning frontmost: {}", frontmost);
        Ok(frontmost)
    }
    
    #[cfg(target_os = "windows")]
    {
        // On Windows, ALWAYS use background-tracked app
        // Because querying foreground window via PowerShell is unreliable
        // (PowerShell itself or our loading window might be detected)
        let guard = LAST_ACTIVE_APP.lock().map_err(|e| e.to_string())?;
        let cached = guard.clone();
        dlog!("[get_target_app] Windows cached LAST_ACTIVE_APP: {:?}", cached);
        
        if let Some(ref saved) = *guard {
            dlog!("[get_target_app] Returning cached app: '{}'", saved);
            return Ok(saved.clone());
        }
        
        // Fallback: try to get current (might be inaccurate)
        drop(guard);
        dlog!("[get_target_app] No cached app, trying fallback detection...");
        let frontmost = get_frontmost_app_windows()?;
        dlog!("[get_target_app] Fallback detected: '{}'", frontmost);
        
        // Only skip our own app - let terminals through so isTerminalApp() can detect them
        if !is_our_app(&frontmost) {
            let mut guard = LAST_ACTIVE_APP.lock().map_err(|e| e.to_string())?;
            *guard = Some(frontmost.clone());
            dlog!("[get_target_app] Fallback stored and returning: '{}'", frontmost);
            return Ok(frontmost);
        }
        
        dlog!("[get_target_app] Fallback rejected (is our app)");
        Err("Could not detect foreground app".to_string())
    }
    #[cfg(target_os = "linux")]
    {
        let mut guard = LAST_ACTIVE_APP.lock().map_err(|e| e.to_string())?;
        let app = guard.get_or_insert_with(|| "Linux".to_string()).clone();
        Ok(app)
    }
}

// =============================================================================
// TERMINAL REPLACE/PASTE COMMAND
// =============================================================================

/// The longest text that is taken back from a prompt, as long as the longest that is translated.
const MOST_BACKSPACES: usize = 5000;

/// Replaces the end of what was typed in a terminal: the last `clear_chars` characters go, and
/// the clipboard is pasted.
///
/// Backspace is the one key that every shell and every agent takes the same way, and it cannot
/// stop a running program. Tried in Claude Code, Codex, OpenCode, omp, zsh and bash (2026-12-25):
/// what stands before the selected text stays. Never ⌃C: that is SIGINT, and with a task running it
/// kills the task. Never ⌃U: it takes the whole line.
#[tauri::command]
pub async fn simulate_terminal_replace(clear_chars: Option<usize>) -> Result<(), String> {
    let n = clear_chars.unwrap_or(0).min(MOST_BACKSPACES);
    #[cfg(target_os = "macos")]
    {
        use std::process::Command;
        // Hold-to-talk and mouse "⌥+Back" stops can reach the paste while Cmd/Opt are still
        // physically held, and the target then gets Cmd+Opt+V, which is not paste.
        wait_modifiers_released(800);
        let app_name = LAST_ACTIVE_APP.lock().ok().and_then(|g| g.clone());
        let pid = last_target_pid();
        let pos = LAST_ACTIVE_WIN_POS.lock().ok().and_then(|g| *g);
        resume_tracker(); // pinned target consumed — let the tracker resume
        // Without this the keys land on whatever is in front. Not needed when it is the terminal,
        // which is the usual case: our windows do not take the focus.
        let in_front = pid.is_some() && frontmost_pid_fast() == pid && pid.and_then(pid_focus::front_window_pos) == pos;
        let activate = match app_name {
            Some(ref app) if !in_front && !app.trim().is_empty() => activate_target_prelude(app.trim()),
            _ => String::new(),
        };
        if activate.is_empty() {
            match crate::mac_keys::replace_typed(n, || pid.is_none() || frontmost_pid_fast() == pid) {
                Some(true) => return Ok(()),
                Some(false) => return Err("Terminal replace failed: another window came in front".to_string()),
                None => crate::diag::log("keys", "terminal: the keys go through AppleScript"),
            }
        }
        // The same keys, through System Events.
        let take_back = if n > 0 {
            format!("key code 124\n delay 0.05\n keystroke \"e\" using control down\n delay 0.05\n repeat {n} times\n key code 51\n end repeat\n delay 0.08\n")
        } else {
            String::new()
        };
        let script = format!("{activate}tell application \"System Events\"\n{take_back}keystroke \"v\" using command down\nend tell");

        let output = Command::new("osascript")
            .arg("-e")
            .arg(&script)
            .output()
            .map_err(|e| format!("Failed to run AppleScript: {}", e))?;

        if !output.status.success() {
            let stderr = String::from_utf8_lossy(&output.stderr);
            if stderr.contains("not allowed") || stderr.contains("assistive") {
                return Err("Accessibility permission required".to_string());
            }
            return Err(format!("Terminal replace failed: {}", stderr));
        }

        Ok(())
    }
    
    #[cfg(target_os = "windows")]
    {
        resume_tracker(); // pinned target consumed — macOS does this too; without it the
                          // tracker stayed frozen for the rest of the pin after every CLI Translate

        use windows::Win32::Foundation::HWND;
        use enigo::{Direction, Enigo, Key, Keyboard, Settings};
        
        dlog!("[terminal_replace] === START ===");
        
        // --- Step 1: Detect terminal type ---
        let hwnd_val = {
            let guard = LAST_ACTIVE_HWND.lock().map_err(|e| e.to_string())?;
            *guard
        };
        
        let terminal_type = if hwnd_val != 0 {
            let hwnd = HWND(hwnd_val as *mut std::ffi::c_void);
            detect_terminal_type(hwnd)
        } else {
            TerminalType::Unknown
        };
        
        dlog!("[terminal_replace] Type: {:?}", terminal_type);
        
        // --- Step 2: Wait for shortcut keys to release ---
        std::thread::sleep(std::time::Duration::from_millis(150));
        
        // --- Step 3: Restore focus to terminal ---
        dlog!("[terminal_replace] Restoring focus...");
        match restore_foreground_window() {
            Ok(_) => dlog!("[terminal_replace] Focus OK"),
            Err(e) => dlog!("[terminal_replace] Focus failed: {}", e),
        }
        std::thread::sleep(std::time::Duration::from_millis(100));
        
        // --- Step 4: Execute paste based on terminal type ---
        let mut enigo = Enigo::new(&Settings::default())
            .map_err(|e| format!("Failed to init keyboard: {}", e))?;

        // --- Step 4a: Take the selected text back, the same way macOS does ---
        // End drops any selection and goes to the end of the input; then one Backspace for
        // every character.
        if n > 0 {
            dlog!("[terminal_replace] clearing {} chars with End + backspace", n);
            enigo.key(Key::End, Direction::Click).map_err(|e| e.to_string())?;
            std::thread::sleep(std::time::Duration::from_millis(20));
            for i in 0..n {
                // The user may have gone elsewhere: there these keys would eat other text.
                if i % 40 == 0 {
                    let front = unsafe { windows::Win32::UI::WindowsAndMessaging::GetForegroundWindow() }.0 as isize;
                    if hwnd_val != 0 && front != hwnd_val {
                        return Err("Terminal replace failed: another window came in front".to_string());
                    }
                    std::thread::sleep(std::time::Duration::from_millis(1));
                }
                enigo.key(Key::Backspace, Direction::Click).map_err(|e| e.to_string())?;
            }
            std::thread::sleep(std::time::Duration::from_millis(30));
        }

        match terminal_type {
            TerminalType::VSCode => {
                // VS Code: Standard Ctrl+V
                dlog!("[terminal_replace] VSCode: Ctrl+V");
                enigo.key(Key::Control, Direction::Press).map_err(|e| e.to_string())?;
                std::thread::sleep(std::time::Duration::from_millis(30));
                enigo.key(KEY_V, Direction::Press).map_err(|e| e.to_string())?;
                std::thread::sleep(std::time::Duration::from_millis(30));
                enigo.key(KEY_V, Direction::Release).map_err(|e| e.to_string())?;
                std::thread::sleep(std::time::Duration::from_millis(30));
                enigo.key(Key::Control, Direction::Release).map_err(|e| e.to_string())?;
            }
            
            TerminalType::WindowsTerminal => {
                // Windows Terminal: Ctrl+Shift+V (avoids bracket paste mode)
                dlog!("[terminal_replace] WindowsTerminal: Ctrl+Shift+V");
                enigo.key(Key::Control, Direction::Press).map_err(|e| e.to_string())?;
                enigo.key(Key::Shift, Direction::Press).map_err(|e| e.to_string())?;
                std::thread::sleep(std::time::Duration::from_millis(30));
                enigo.key(KEY_V, Direction::Press).map_err(|e| e.to_string())?;
                std::thread::sleep(std::time::Duration::from_millis(30));
                enigo.key(KEY_V, Direction::Release).map_err(|e| e.to_string())?;
                std::thread::sleep(std::time::Duration::from_millis(30));
                enigo.key(Key::Shift, Direction::Release).map_err(|e| e.to_string())?;
                enigo.key(Key::Control, Direction::Release).map_err(|e| e.to_string())?;
            }
            
            TerminalType::LegacyConsole | TerminalType::Unknown => {
                // The line was already cleared with backspaces in step 4a. Ctrl+C used to live
                // here as the "line clear" and must never come back: it is SIGINT.
                dlog!("[terminal_replace] Legacy/Unknown: Ctrl+V");
                enigo.key(Key::Control, Direction::Press).map_err(|e| e.to_string())?;
                std::thread::sleep(std::time::Duration::from_millis(50));
                enigo.key(KEY_V, Direction::Press).map_err(|e| e.to_string())?;
                std::thread::sleep(std::time::Duration::from_millis(50));
                enigo.key(KEY_V, Direction::Release).map_err(|e| e.to_string())?;
                std::thread::sleep(std::time::Duration::from_millis(50));
                enigo.key(Key::Control, Direction::Release).map_err(|e| e.to_string())?;
            }
        }
        
        dlog!("[terminal_replace] === DONE ===");
        Ok(())
    }
    #[cfg(target_os = "linux")]
    {
        if n > 0 {
            linux_clear_line(n)?;
        }
        // Terminals paste with Ctrl+Shift+V; plain Ctrl+V is readline's quoted-insert, so the
        // line was cleared and nothing was pasted (GNOME Terminal, Konsole, xterm-likes).
        linux_send_key_combo('v', true)
    }
}

#[tauri::command]
pub async fn simulate_copy() -> Result<(), String> {
    #[cfg(target_os = "macos")]
    {
        // The trigger shortcut's own modifiers (Option/Cmd/Shift) must be UP before the
        // synthetic Cmd+C, or the app receives Cmd+Opt+C etc. and copies nothing.
        wait_modifiers_released(800);
        let app_name = {
            let guard = LAST_ACTIVE_APP.lock().map_err(|e| e.to_string())?;
            guard.clone()
        };
        
        // Try using Edit > Copy menu click instead of keystroke
        // This might work better with browsers that block synthetic keystrokes
        let target = app_name.clone().unwrap_or_default();
        
        if target.is_empty() {
            return Err("No target app saved".to_string());
        }
        
        // Strategy: keystroke Cmd+C FIRST — it is exactly what a human press does, and it is
        // the path that provably works everywhere (incl. Chrome's PDF viewer, where the Edit
        // menu's Copy command reports success but never reaches the plugin's selection). The
        // menu click is only a fallback for apps that swallow synthetic keystrokes.
        // wait_modifiers_released() above already guaranteed the shortcut's own modifiers are
        // up, so the keystroke arrives as a CLEAN Cmd+C.
        let esc = escape_applescript(&target);
        // If the target is already frontmost, send a bare Cmd+C — no activate. A redundant
        // activate is not a no-op (with a Quick Look panel it shifts the key window off the
        // panel), and skipping it is faster. If the target is NOT frontmost, something stole
        // focus between the shortcut and now — re-raise the EXACT captured window by its
        // position (AXRaise), never a plain `activate`: multi-window apps raise their
        // last-focused window, which can sit on another monitor and holds no selection.
        let (front, front_pos, front_pid) = get_frontmost_target().unwrap_or_default();
        let stored_pos = LAST_ACTIVE_WIN_POS.lock().ok().and_then(|g| *g);
        // An app-level match is not enough: after a popup interaction the right APP can be
        // frontmost with the WRONG window key (another Brave window on another monitor) — a
        // bare Cmd+C then copies nothing. Compare the front window's position against the
        // captured one too; on mismatch, AXRaise the captured window first. A stubborn
        // "osascript" reading is our own helper racing the query — the capture an instant ago
        // verified the target, so treat it as a match (AXRaising on that noise would e.g.
        // yank focus off a Quick Look panel).
        let win_matches = match (front_pos, stored_pos) {
            (Some(a), Some(b)) => a == b,
            _ => true, // position unknown on either side -> trust the app-level match
        };
        dlog!(
            "[CopyDebug] frontmost at copy = '{}' win={:?} (target '{}' win={:?})",
            front, front_pos, target, stored_pos
        );
        // Same name, different process (another Chrome instance) is NOT the target.
        let pid_matches = match (front_pid, last_target_pid()) {
            (Some(a), Some(b)) => a == b,
            _ => true,
        };
        let in_front = (front == target && win_matches && pid_matches) || front == "osascript";
        let prelude = if in_front { String::new() } else { activate_target_prelude(&target) };
        // An empty prelude means the target is in front now: press the keys ourselves.
        if prelude.is_empty() {
            let before = crate::mac_keys::clipboard_count();
            if crate::mac_keys::command('c') {
                crate::mac_keys::wait_clipboard(before, std::time::Duration::from_millis(150));
                return Ok(());
            }
        }
        let keystroke = if in_front {
            r#"
            tell application "System Events"
                key code 8 using command down
            end tell
        "#
            .to_string()
        } else {
            format!(
                r#"
            {prelude}
            tell application "System Events"
                key code 8 using command down
            end tell
        "#,
                prelude = prelude
            )
        };

        let output = Command::new("osascript")
            .arg("-e")
            .arg(&keystroke)
            .output()
            .map_err(|e| format!("AppleScript failed: {}", e))?;

        let copy_stderr = String::from_utf8_lossy(&output.stderr);
        if !copy_stderr.trim().is_empty() {
            dlog!("[CopyDebug] {}", copy_stderr.trim());
        }
        if !output.status.success() {
            dlog!("[simulate_copy] Keystroke FAILED, falling back to Edit > Copy menu click");
            if copy_stderr.contains("not allowed") || copy_stderr.contains("assistive") {
                return Err("Accessibility permission required".to_string());
            }

            let menu_click = format!(r#"
                tell application "{}"
                    activate
                end tell
                delay 0.15
                tell application "System Events"
                    tell process "{}"
                        click menu item "Copy" of menu "Edit" of menu bar 1
                    end tell
                end tell
            "#, esc, esc);

            let output2 = Command::new("osascript")
                .arg("-e")
                .arg(&menu_click)
                .output()
                .map_err(|e| format!("Fallback failed: {}", e))?;

            if !output2.status.success() {
                let stderr2 = String::from_utf8_lossy(&output2.stderr);
                if stderr2.contains("not allowed") || stderr2.contains("assistive") {
                    return Err("Accessibility permission required".to_string());
                }
                return Err(format!("Copy failed: {}", stderr2));
            }
        }

        std::thread::sleep(std::time::Duration::from_millis(150));
        Ok(())
    }
    
    #[cfg(target_os = "windows")]
    {
        use windows::Win32::Foundation::HWND;
        use enigo::{Direction, Enigo, Key, Keyboard, Settings, Mouse, Button};
        
        dlog!("[simulate_copy] Windows: Starting with HWND restore...");
        
        // Get saved HWND to detect terminal type
        let hwnd_val = {
            let guard = LAST_ACTIVE_HWND.lock().map_err(|e| e.to_string())?;
            *guard
        };
        
        // Detect if target is a terminal
        let terminal_type = if hwnd_val != 0 {
            let hwnd = HWND(hwnd_val as *mut std::ffi::c_void);
            detect_terminal_type(hwnd)
        } else {
            TerminalType::Unknown
        };
        
        let is_terminal = matches!(terminal_type, TerminalType::VSCode | TerminalType::WindowsTerminal | TerminalType::LegacyConsole);
        dlog!("[simulate_copy] Terminal type: {:?}, is_terminal: {}", terminal_type, is_terminal);
        
        // IMPORTANT: Wait for user to fully release the shortcut keys (Ctrl+Alt+T/P)
        // Increased from 150ms to 250ms for apps like Telegram that need more time
        dlog!("[simulate_copy] Waiting 250ms for shortcut key release...");
        std::thread::sleep(std::time::Duration::from_millis(250));
        
        // Restore focus to the previously active window using saved HWND
        // This is critical for terminal/other apps that might lose focus
        dlog!("[simulate_copy] Restoring foreground window...");
        match restore_foreground_window() {
            Ok(_) => dlog!("[simulate_copy] Foreground window restored"),
            Err(e) => dlog!("[simulate_copy] Could not restore foreground ({}), proceeding anyway", e),
        }
        
        // Wait for focus to settle
        std::thread::sleep(std::time::Duration::from_millis(100));
        
        let mut enigo = Enigo::new(&Settings::default())
            .map_err(|e| format!("Failed to init keyboard: {}", e))?;
        
        // IMPORTANT: Release all modifier keys first to avoid conflicts with shortcut keys
        // This ensures Ctrl, Alt, Shift are not "stuck" from the global shortcut
        dlog!("[simulate_copy] Releasing all modifier keys first...");
        let _ = enigo.key(Key::Control, Direction::Release);
        let _ = enigo.key(Key::Alt, Direction::Release);
        let _ = enigo.key(Key::Shift, Direction::Release);
        std::thread::sleep(std::time::Duration::from_millis(50));
        
        // Use different copy method based on terminal type
        // IMPORTANT: Ctrl+C in terminal = SIGINT (cancel), so we need Ctrl+Shift+C
        match terminal_type {
            TerminalType::VSCode => {
                // VS Code terminal uses Ctrl+C for copy (not SIGINT) and retains selection
                dlog!("[simulate_copy] VS Code detected: Using Ctrl+C...");
                enigo.key(Key::Control, Direction::Press).map_err(|e| e.to_string())?;
                std::thread::sleep(std::time::Duration::from_millis(30));
                enigo.key(KEY_C, Direction::Press).map_err(|e| e.to_string())?;
                std::thread::sleep(std::time::Duration::from_millis(30));
                enigo.key(KEY_C, Direction::Release).map_err(|e| e.to_string())?;
                std::thread::sleep(std::time::Duration::from_millis(30));
                enigo.key(Key::Control, Direction::Release).map_err(|e| e.to_string())?;
            }
            TerminalType::WindowsTerminal => {
                // Windows Terminal supports Ctrl+Shift+C for copy (avoids SIGINT)
                dlog!("[simulate_copy] Windows Terminal: Using Ctrl+Shift+C...");
                enigo.key(Key::Control, Direction::Press).map_err(|e| e.to_string())?;
                enigo.key(Key::Shift, Direction::Press).map_err(|e| e.to_string())?;
                std::thread::sleep(std::time::Duration::from_millis(30));
                enigo.key(KEY_C, Direction::Press).map_err(|e| e.to_string())?;
                std::thread::sleep(std::time::Duration::from_millis(30));
                enigo.key(KEY_C, Direction::Release).map_err(|e| e.to_string())?;
                std::thread::sleep(std::time::Duration::from_millis(30));
                enigo.key(Key::Shift, Direction::Release).map_err(|e| e.to_string())?;
                enigo.key(Key::Control, Direction::Release).map_err(|e| e.to_string())?;
            }
            TerminalType::LegacyConsole => {
                // Legacy console - use RIGHT-CLICK to copy in QuickEdit mode
                dlog!("[simulate_copy] Legacy Console: Using Right-Click (QuickEdit copy)...");
                
                // Move mouse to terminal window first
                if hwnd_val != 0 {
                    use windows::Win32::UI::WindowsAndMessaging::GetWindowRect;
                    use windows::Win32::Foundation::RECT;
                    
                    let hwnd = HWND(hwnd_val as *mut std::ffi::c_void);
                    let mut rect = RECT::default();
                    let got_rect = unsafe { GetWindowRect(hwnd, &mut rect) };
                    // Declared OUTSIDE the if: the guard restores the pointer when it drops,
                    // and that must happen AFTER the right-click below, not at the if's end.
                    let mut _restore: Option<CursorRestore> = None;
                    
                    if got_rect.is_ok() {
                        let center_x = (rect.left + rect.right) / 2;
                        let center_y = (rect.top + rect.bottom) / 2;
                        dlog!("[simulate_copy] Moving mouse to window center: ({}, {})", center_x, center_y);
                        
                        // NOT enigo Abs: it normalises against the PRIMARY display only, so a
                        // terminal on a second monitor clamped to the primary's edge and the
                        // right-click landed on whatever app sat there. SetCursorPos takes the
                        // same virtual-desktop coordinates GetWindowRect returned; the guard
                        // above puts the pointer back after the click.
                        use windows::Win32::UI::WindowsAndMessaging::{GetCursorPos, SetCursorPos};
                        use windows::Win32::Foundation::POINT;
                        let mut prev = POINT::default();
                        let had_prev = unsafe { GetCursorPos(&mut prev) }.is_ok();
                        unsafe { let _ = SetCursorPos(center_x, center_y); }
                        std::thread::sleep(std::time::Duration::from_millis(50));
                        _restore = Some(scopeguard_restore(had_prev, prev));
                    }
                }
                
                enigo.button(Button::Right, Direction::Click).map_err(|e| e.to_string())?;
                std::thread::sleep(std::time::Duration::from_millis(150));
            }
            TerminalType::Unknown => {
                // Normal apps (not terminal) - use standard Ctrl+C
                dlog!("[simulate_copy] Normal app: Using Ctrl+C...");
                enigo.key(Key::Control, Direction::Press).map_err(|e| e.to_string())?;
                std::thread::sleep(std::time::Duration::from_millis(30));
                enigo.key(KEY_C, Direction::Press).map_err(|e| e.to_string())?;
                std::thread::sleep(std::time::Duration::from_millis(30));
                enigo.key(KEY_C, Direction::Release).map_err(|e| e.to_string())?;
                std::thread::sleep(std::time::Duration::from_millis(30));
                enigo.key(Key::Control, Direction::Release).map_err(|e| e.to_string())?;
            }
        }
        
        // Wait for clipboard to update
        std::thread::sleep(std::time::Duration::from_millis(100));
        dlog!("[simulate_copy] Done");
        Ok(())
    }
    #[cfg(target_os = "linux")]
    {
        // Never in a terminal, where it can interrupt the running program (see selected_text).
        if linux_x11::target_is_terminal() {
            return Err("In a terminal the selected text is read directly".to_string());
        }
        linux_send_key_combo('c', false)
    }
}

// Direct copy - sends Ctrl+C to currently focused window WITHOUT restoring foreground
// Use this for terminal mode where the user already has terminal focused
#[tauri::command]
pub async fn simulate_copy_direct() -> Result<(), String> {
    #[cfg(target_os = "macos")]
    {
        // On macOS, just send Cmd+C to current app
        let script = r#"
            tell application "System Events"
                keystroke "c" using command down
            end tell
            delay 0.15
        "#;
        
        let output = std::process::Command::new("osascript")
            .arg("-e")
            .arg(script)
            .output()
            .map_err(|e| format!("Failed to run AppleScript: {}", e))?;
        
        if !output.status.success() {
            let stderr = String::from_utf8_lossy(&output.stderr);
            return Err(format!("Copy failed: {}", stderr));
        }
        
        std::thread::sleep(std::time::Duration::from_millis(200));
        Ok(())
    }
    
    #[cfg(target_os = "windows")]
    {
        use enigo::{Direction, Enigo, Key, Keyboard, Settings};
        
        // For terminal mode: DON'T do any focus management!
        // The terminal should already be focused when user presses shortcut.
        // Any SetForegroundWindow call might actually BREAK things by switching to wrong window.
        
        dlog!("[simulate_copy_direct] Windows: Pure direct mode (NO focus management)...");
        
        // Wait for user to release shortcut keys - this is critical
        // User is holding Ctrl+Alt+Shift+T, we need them to release before we send Ctrl+C
        dlog!("[simulate_copy_direct] Waiting 200ms for shortcut key release...");
        std::thread::sleep(std::time::Duration::from_millis(200));
        
        let mut enigo = Enigo::new(&Settings::default())
            .map_err(|e| format!("Failed to init keyboard: {}", e))?;
        
        // Send Ctrl+C directly to whatever has keyboard focus (should be terminal)
        dlog!("[simulate_copy_direct] Sending Ctrl+C to focused window...");
        enigo.key(Key::Control, Direction::Press).map_err(|e| e.to_string())?;
        std::thread::sleep(std::time::Duration::from_millis(50));
        enigo.key(KEY_C, Direction::Press).map_err(|e| e.to_string())?;
        std::thread::sleep(std::time::Duration::from_millis(50));
        enigo.key(KEY_C, Direction::Release).map_err(|e| e.to_string())?;
        std::thread::sleep(std::time::Duration::from_millis(50));
        enigo.key(Key::Control, Direction::Release).map_err(|e| e.to_string())?;
        
        // Wait longer for clipboard to update (terminal might be slower)
        std::thread::sleep(std::time::Duration::from_millis(150));
        dlog!("[simulate_copy_direct] Done");
        Ok(())
    }
    #[cfg(target_os = "linux")]
    {
        linux_send_key_combo('c', false)
    }
}

// Terminal copy: Smart detection of terminal type and use appropriate copy method
// - VS Code terminal: Ctrl+C (retains selection, uses Ctrl+C for copy)
// =============================================================================
// TERMINAL COPY COMMAND (Triggered by Ctrl+Alt+Q)
// =============================================================================

/// Simulates copy operation in terminal windows using smart detection.
/// 
/// # Strategy by Terminal Type:
/// - **VS Code**: Standard Ctrl+C (selection persists)
/// - **Windows Terminal**: Ctrl+Shift+C (modern shortcut)
/// - **Legacy Console**: RIGHT-CLICK in QuickEdit mode (selection lost workaround)
/// - **Unknown**: Treated as Legacy (Right-Click) since most CLI tools use conhost
/// 
/// # Why Right-Click for Legacy Console?
/// Legacy console (CMD/PowerShell) loses text selection when window loses focus.
/// When user presses Ctrl+Alt+Q, our app receives focus → selection gone!
/// Right-Click in QuickEdit mode copies selection even after focus returns.
/// 
/// # Mouse Position Management
/// Right-Click occurs at current mouse position, so we move cursor to window
/// center before clicking to ensure it hits the terminal window.
#[tauri::command]
pub async fn simulate_terminal_copy() -> Result<(), String> {
    #[cfg(target_os = "macos")]
    {
        use std::process::Command;
        let script = r#"
            tell application "System Events"
                keystroke "c" using command down
            end tell
            delay 0.15
        "#;
        
        let output = Command::new("osascript")
            .arg("-e")
            .arg(script)
            .output()
            .map_err(|e| format!("Failed to run AppleScript: {}", e))?;
        
        if !output.status.success() {
            return Err("Terminal copy failed".to_string());
        }
        Ok(())
    }
    
    #[cfg(target_os = "windows")]
    {
        use windows::Win32::Foundation::HWND;
        use enigo::{Direction, Enigo, Key, Keyboard, Settings, Mouse, Button};
        
        dlog!("[terminal_copy] === START ===");
        
        // --- Step 1: Get saved window handle ---
        let hwnd_val = {
            let guard = LAST_ACTIVE_HWND.lock().map_err(|e| e.to_string())?;
            *guard
        };
        
        if hwnd_val == 0 {
            return Err("No saved HWND for terminal".to_string());
        }
        
        let hwnd = HWND(hwnd_val as *mut std::ffi::c_void);
        
        // --- Step 2: Detect terminal type ---
        let terminal_type = detect_terminal_type(hwnd);
        dlog!("[terminal_copy] Type: {:?}", terminal_type);
        
        // --- Step 3: Wait for shortcut keys to release ---
        // User pressed Ctrl+Alt+Q, we need keys to be released before sending new ones
        dlog!("[terminal_copy] Waiting for key release...");
        std::thread::sleep(std::time::Duration::from_millis(150));
        
        // --- Step 4: Restore focus to terminal ---
        dlog!("[terminal_copy] Restoring focus...");
        match restore_foreground_window() {
            Ok(_) => dlog!("[terminal_copy] Focus OK"),
            Err(e) => dlog!("[terminal_copy] Focus failed: {}", e),
        }
        std::thread::sleep(std::time::Duration::from_millis(50));
        
        // --- Step 5: Execute copy based on terminal type ---
        let mut enigo = Enigo::new(&Settings::default())
            .map_err(|e| format!("Failed to init keyboard: {}", e))?;
        
        match terminal_type {
            TerminalType::VSCode => {
                // VS Code: Standard Ctrl+C (selection persists after focus change)
                dlog!("[terminal_copy] VSCode: Ctrl+C");
                enigo.key(Key::Control, Direction::Press).map_err(|e| e.to_string())?;
                std::thread::sleep(std::time::Duration::from_millis(30));
                enigo.key(KEY_C, Direction::Press).map_err(|e| e.to_string())?;
                std::thread::sleep(std::time::Duration::from_millis(30));
                enigo.key(KEY_C, Direction::Release).map_err(|e| e.to_string())?;
                std::thread::sleep(std::time::Duration::from_millis(30));
                enigo.key(Key::Control, Direction::Release).map_err(|e| e.to_string())?;
            }
            
            TerminalType::WindowsTerminal => {
                // Windows Terminal: Ctrl+Shift+C (modern terminal shortcut)
                dlog!("[terminal_copy] WindowsTerminal: Ctrl+Shift+C");
                enigo.key(Key::Control, Direction::Press).map_err(|e| e.to_string())?;
                enigo.key(Key::Shift, Direction::Press).map_err(|e| e.to_string())?;
                std::thread::sleep(std::time::Duration::from_millis(30));
                enigo.key(KEY_C, Direction::Press).map_err(|e| e.to_string())?;
                std::thread::sleep(std::time::Duration::from_millis(30));
                enigo.key(KEY_C, Direction::Release).map_err(|e| e.to_string())?;
                std::thread::sleep(std::time::Duration::from_millis(30));
                enigo.key(Key::Shift, Direction::Release).map_err(|e| e.to_string())?;
                enigo.key(Key::Control, Direction::Release).map_err(|e| e.to_string())?;
            }
            
            TerminalType::LegacyConsole | TerminalType::Unknown => {
                // Legacy Console / Unknown: RIGHT-CLICK in QuickEdit mode
                // This is the BREAKTHROUGH solution for CMD/PowerShell selection problem!
                // QuickEdit mode (default ON): Right-Click with selection = copy to clipboard
                dlog!("[terminal_copy] Legacy/Unknown: Right-Click copy");
                
                // Move mouse to window center first (Right-Click hits mouse position)
                use windows::Win32::UI::WindowsAndMessaging::GetWindowRect;
                use windows::Win32::Foundation::RECT;
                
                let mut rect = RECT::default();
                let mut _restore: Option<CursorRestore> = None;
                if unsafe { GetWindowRect(hwnd, &mut rect) }.is_ok() {
                    let center_x = (rect.left + rect.right) / 2;
                    let center_y = (rect.top + rect.bottom) / 2;
                    dlog!("[terminal_copy] Mouse → ({}, {})", center_x, center_y);
                    
                    // Same multi-monitor + restore reasoning as the simulate_copy site above.
                    use windows::Win32::UI::WindowsAndMessaging::{GetCursorPos, SetCursorPos};
                    use windows::Win32::Foundation::POINT;
                    let mut prev = POINT::default();
                    let had_prev = unsafe { GetCursorPos(&mut prev) }.is_ok();
                    unsafe { let _ = SetCursorPos(center_x, center_y); }
                    std::thread::sleep(std::time::Duration::from_millis(50));
                    _restore = Some(scopeguard_restore(had_prev, prev));
                } else {
                    dlog!("[terminal_copy] WARN: Could not get window rect");
                }
                
                // Right-Click to copy
                enigo.button(Button::Right, Direction::Click).map_err(|e| e.to_string())?;
                std::thread::sleep(std::time::Duration::from_millis(150));
            }
        }
        
        // --- Step 6: Wait for clipboard update ---
        std::thread::sleep(std::time::Duration::from_millis(100));
        dlog!("[terminal_copy] === DONE ===");
        Ok(())
    }
    #[cfg(target_os = "linux")]
    {
        // Any copy key can reach the running program as an interrupt (see selected_text).
        Err("In a terminal the selected text is read directly".to_string())
    }
}

// Paste into a SPECIFIC app captured earlier (e.g. the window focused when the
// voice shortcut was first pressed), bypassing the live foreground tracker so
// the result always lands where the user started.
//
// `text` is what is on the clipboard, and `left` says that the user went elsewhere since the
// start. Either way the text goes back to the very field, tab or session (see origin.rs). Returns "shown" when it was
// written into a terminal that is on the screen now, "terminal" when it may not be, so nothing
// shows it arrived;
// "untaken" when nothing took it, so there is no text field in front, and "unsure" when a browser
// does not let us know (see handover.rs); "gone"
// when the field it started in is no longer there, and nothing was pressed.
#[tauri::command]
pub async fn simulate_paste_to_app(handle: tauri::AppHandle, app: String, win_x: Option<i32>, win_y: Option<i32>, pid: Option<i32>, text: Option<String>, left: Option<bool>, stay: Option<bool>) -> Result<Option<String>, String> {
    // The popup gives its keys back before anything is pasted. Who still has the keyboard where the
    // dictation started did not leave.
    #[cfg(target_os = "macos")]
    let stayed = crate::popup_keys::end(&handle);
    #[cfg(not(target_os = "macos"))]
    let stayed = false;
    // Where the user is now, to be left there when they asked for it (macOS).
    let stay = stay.unwrap_or(false);
    #[cfg(target_os = "macos")]
    let now = frontmost_pid_fast().filter(|p| stay && Some(*p) != pid && *p != std::process::id() as i32);
    let landed = paste_to_app(app, win_x, win_y, pid, text, left, stayed, stay).await;
    #[cfg(any(target_os = "macos", target_os = "windows"))]
    {
        match landed.as_ref().map(|to| to.as_deref()) {
            Ok(None) => {
                let became = crate::handover::what_became(&handle).map(Into::into);
                #[cfg(target_os = "macos")]
                if let Some(now) = now {
                    pid_focus::focus(now, None);
                }
                return Ok(became);
            }
            Ok(Some("gone")) => crate::handover::watch_on(&handle),
            _ => crate::handover::make_ordinary(&handle),
        }
    }
    #[cfg(target_os = "linux")]
    let _ = handle;
    landed
}

async fn paste_to_app(app: String, win_x: Option<i32>, win_y: Option<i32>, pid: Option<i32>, text: Option<String>, left: Option<bool>, stayed: bool, stay: bool) -> Result<Option<String>, String> {
    resume_tracker(); // uses the explicit target, so the pin (from capture) can lift now
    #[cfg(target_os = "macos")]
    {
        let t = std::time::Instant::now();
        wait_modifiers_released(800); // see simulate_terminal_replace
        let done = |how: &str| crate::diag::log("keys", &format!("paste {how} {}ms", t.elapsed().as_millis()));
        let trimmed = app.trim();
        let prelude = if trimmed.is_empty() {
            String::new()
        } else {
            // Window-precise: raise the exact window captured at OPERATION START. The caller
            // passes the position snapshotted then — the global slot may have been clobbered
            // by another operation while a long voice recording was in flight.
            let pos = match (win_x, win_y) {
                (Some(x), Some(y)) => Some((x, y)),
                _ => LAST_ACTIVE_WIN_POS.lock().ok().and_then(|g| *g),
            };
            let pid = pid.or_else(last_target_pid);
            if let (Some(pid), Some(text)) = (pid, text.as_deref()) {
                let left = !stayed && (left.unwrap_or(false) || !crate::mac_keys::we_have_keyboard());
                let show = || {
                    if frontmost_pid_fast() != Some(pid) || crate::mac_keys::we_have_keyboard() {
                        pid_focus::focus(pid, pos);
                    }
                    frontmost_pid_fast() == Some(pid)
                };
                match crate::origin::go_back(pid, text, left, stay, show) {
                    crate::origin::Outcome::Shown => {
                        done("to the terminal it started in, now on the screen");
                        return Ok(Some("shown".to_string()));
                    }
                    crate::origin::Outcome::Sent => {
                        done("to the terminal it started in");
                        return Ok(Some("terminal".to_string()));
                    }
                    crate::origin::Outcome::Gone => {
                        done("not done: the place it started in is gone");
                        return Ok(Some("gone".to_string()));
                    }
                    crate::origin::Outcome::Paste => {}
                }
            }
            if paste_in_place(pid, pos) {
                done("in place");
                return Ok(None);
            }
            activate_target_prelude_at(trimmed, pos, pid)
        };
        if prelude.is_empty() && crate::mac_keys::command('v') {
            done("after focus");
            return Ok(None);
        }
        let script = format!("{prelude}tell application \"System Events\" to keystroke \"v\" using command down");

        let output = Command::new("osascript")
            .arg("-e")
            .arg(&script)
            .output()
            .map_err(|e| format!("Failed to run AppleScript: {}", e))?;

        let stderr = String::from_utf8_lossy(&output.stderr);
        if !stderr.trim().is_empty() {
            dlog!("[PasteDebug:voice] {}", stderr.trim());
        }
        if !output.status.success() {
            if stderr.contains("not allowed") || stderr.contains("assistive") {
                return Err("Accessibility permission required".to_string());
            }
            return Err(format!("Paste failed: {}", stderr));
        }
        done("by script");
        Ok(None)
    }

    #[cfg(not(target_os = "macos"))]
    {
        let _ = (app, win_x, win_y, pid, text, left, stayed, stay); // Windows uses HWND-based restore in simulate_paste
        paste_here().await.map(|_| None)
    }
}

// Return focus to the app the user was in — WITHOUT pasting. Used on voice cancel/error/no-speech:
// the app was activated to the foreground to un-mute the mic (WebKit mutes getUserMedia for a
// background app), and on those paths nothing pastes, so VibeTranslate would otherwise stay in
// front. If the target app is unknown, hide ourselves so focus returns to whatever was behind us.
#[tauri::command]
pub async fn restore_focus_to_app(handle: tauri::AppHandle, app: String, pid: Option<i32>) -> Result<(), String> {
    resume_tracker(); // voice cancel/error: lift the pin the capture set
    #[cfg(not(target_os = "macos"))]
    let _ = &handle;
    #[cfg(target_os = "macos")]
    {
        // Nobody took the keyboard away: bringing the app to the front could close the very field.
        if crate::popup_keys::end(&handle) {
            return Ok(());
        }
        let trimmed = app.trim();
        // Empty target = voice was triggered while VibeTranslate itself was frontmost (there's
        // nowhere else to return to), so do NOTHING. Do NOT hide the app — `NSApp hide:` wedges it
        // in a hidden state where the overlay/settings won't re-show and voice stops working.
        if !trimmed.is_empty() {
            // By process id when known: `tell application X to activate` picks any instance
            // of a multi-instance app (a second Chrome profile), so a cancelled dictation
            // handed focus to a different browser window than the one the user was in.
            let script = activate_target_prelude_at(trimmed, None, pid.or_else(last_target_pid));
            if !script.is_empty() {
                let _ = Command::new("osascript").arg("-e").arg(&script).output();
            }
        }
        Ok(())
    }
    #[cfg(target_os = "windows")]
    {
        let _ = (app, pid); // Windows restores the saved target window by HWND, not by name
        restore_foreground_window()
    }
    #[cfg(target_os = "linux")]
    {
        let _ = (app, pid);
        linux_x11::refocus();
        Ok(())
    }
}

#[tauri::command]
pub async fn simulate_paste(handle: tauri::AppHandle) -> Result<Option<String>, String> {
    let pasted = paste_here().await;
    #[cfg(any(target_os = "macos", target_os = "windows"))]
    {
        if pasted.is_err() {
            crate::handover::make_ordinary(&handle);
        }
        pasted.map(|_| crate::handover::what_became(&handle).map(Into::into))
    }
    #[cfg(target_os = "linux")]
    {
        let _ = handle;
        pasted.map(|_| None)
    }
}

async fn paste_here() -> Result<(), String> {
    #[cfg(target_os = "macos")]
    {
        wait_modifiers_released(800); // see simulate_terminal_replace
        let app_name = {
            let guard = LAST_ACTIVE_APP.lock().map_err(|e| e.to_string())?;
            guard.clone()
        };
        // The pinned target has been read for pasting — let the tracker resume.
        resume_tracker();

        let prelude = match app_name {
            Some(app) => {
                if paste_in_place(last_target_pid(), LAST_ACTIVE_WIN_POS.lock().ok().and_then(|g| *g)) {
                    return Ok(());
                }
                // Focus the EXACT captured window (AXRaise by position), then Cmd+V. App-level
                // activate alone lets macOS pick any window of the app — wrong one on multi-monitor.
                activate_target_prelude(&app)
            }
            None => String::new(), // just send Cmd+V to the current app
        };
        if prelude.is_empty() && crate::mac_keys::command('v') {
            return Ok(());
        }
        let script = format!("{prelude}tell application \"System Events\" to keystroke \"v\" using command down");

        let output = Command::new("osascript")
            .arg("-e")
            .arg(&script)
            .output()
            .map_err(|e| format!("Failed to run AppleScript: {}", e))?;
        
        let stderr = String::from_utf8_lossy(&output.stderr);
        if !stderr.trim().is_empty() {
            dlog!("[PasteDebug] {}", stderr.trim());
        }
        if !output.status.success() {
            if stderr.contains("not allowed") || stderr.contains("assistive") {
                return Err("Accessibility permission required".to_string());
            }
            return Err(format!("Paste failed: {}", stderr));
        }

        Ok(())
    }
    
    #[cfg(target_os = "windows")]
    {
        use windows::Win32::Foundation::HWND;
        use enigo::{Direction, Enigo, Key, Keyboard, Settings};
        
        dlog!("[simulate_paste] Windows: Starting with HWND restore...");
        
        // Get saved HWND to detect terminal type
        let hwnd_val = {
            let guard = LAST_ACTIVE_HWND.lock().map_err(|e| e.to_string())?;
            *guard
        };
        // The pinned target has been read for pasting — let the tracker resume.
        resume_tracker();

        let terminal_type = if hwnd_val != 0 {
            let hwnd = HWND(hwnd_val as *mut std::ffi::c_void);
            detect_terminal_type(hwnd)
        } else {
            TerminalType::Unknown
        };
        
        dlog!("[simulate_paste] Terminal type: {:?}", terminal_type);
        
        // Another window is in front: the text would go there, and a console would run its lines.
        if !bring_target_to_front(hwnd_val) {
            return Err("Paste failed: the window is not there any more".to_string());
        }
        
        let mut enigo = Enigo::new(&Settings::default())
            .map_err(|e| format!("Failed to init keyboard: {}", e))?;
        
        // IMPORTANT: Release all modifier keys first to avoid conflicts
        dlog!("[simulate_paste] Releasing all modifier keys first...");
        let _ = enigo.key(Key::Control, Direction::Release);
        let _ = enigo.key(Key::Alt, Direction::Release);
        let _ = enigo.key(Key::Shift, Direction::Release);
        std::thread::sleep(std::time::Duration::from_millis(50));
        
        // Use different paste method based on terminal type
        match terminal_type {
            TerminalType::WindowsTerminal => {
                // Windows Terminal uses Ctrl+Shift+V for paste
                dlog!("[simulate_paste] Windows Terminal: Using Ctrl+Shift+V...");
                enigo.key(Key::Control, Direction::Press).map_err(|e| e.to_string())?;
                enigo.key(Key::Shift, Direction::Press).map_err(|e| e.to_string())?;
                std::thread::sleep(std::time::Duration::from_millis(30));
                enigo.key(KEY_V, Direction::Press).map_err(|e| e.to_string())?;
                std::thread::sleep(std::time::Duration::from_millis(30));
                enigo.key(KEY_V, Direction::Release).map_err(|e| e.to_string())?;
                std::thread::sleep(std::time::Duration::from_millis(30));
                enigo.key(Key::Shift, Direction::Release).map_err(|e| e.to_string())?;
                enigo.key(Key::Control, Direction::Release).map_err(|e| e.to_string())?;
            }
            _ => {
                // VS Code, Legacy console, and normal apps use Ctrl+V
                dlog!("[simulate_paste] Using standard Ctrl+V...");
                enigo.key(Key::Control, Direction::Press).map_err(|e| e.to_string())?;
                std::thread::sleep(std::time::Duration::from_millis(30));
                enigo.key(KEY_V, Direction::Press).map_err(|e| e.to_string())?;
                std::thread::sleep(std::time::Duration::from_millis(30));
                enigo.key(KEY_V, Direction::Release).map_err(|e| e.to_string())?;
                std::thread::sleep(std::time::Duration::from_millis(30));
                enigo.key(Key::Control, Direction::Release).map_err(|e| e.to_string())?;
            }
        }
        
        dlog!("[simulate_paste] Done");
        Ok(())
    }
    #[cfg(target_os = "linux")]
    {
        resume_tracker();
        // Our own window may be in front (the listening bar takes the keys while it records).
        linux_x11::refocus();
        linux_send_key_combo('v', linux_x11::target_is_terminal())
    }
}

// Get terminal selection using Console APIs (AttachConsole + GetConsoleSelectionInfo)
// This must be called IMMEDIATELY when shortcut is pressed, before any focus change
// Returns the selected text if successful, or error message
#[tauri::command]
pub async fn get_terminal_selection() -> Result<String, String> {
    #[cfg(target_os = "macos")]
    {
        // macOS doesn't use Console APIs
        Err("Terminal selection API not available on macOS".to_string())
    }
    
    #[cfg(target_os = "windows")]
    {
        use windows::Win32::Foundation::HWND;
        
        dlog!("[get_terminal_selection] === ATTEMPTING CONSOLE API SELECTION ===");
        
        // Get saved HWND info for debugging
        let hwnd_val = {
            match LAST_ACTIVE_HWND.lock() {
                Ok(guard) => *guard,
                Err(_) => 0,
            }
        };
        dlog!("[get_terminal_selection] Saved HWND: {}", hwnd_val);
        
        if hwnd_val != 0 {
            let hwnd = HWND(hwnd_val as *mut std::ffi::c_void);
            let title = get_window_title_windows(hwnd).unwrap_or_default();
            dlog!("[get_terminal_selection] Window title: '{}'", title);
        }
        
        match try_get_terminal_selection() {
            Some(text) => {
                dlog!("[get_terminal_selection] SUCCESS via Console API: {} chars", text.len());
                Ok(text)
            }
            None => {
                dlog!("[get_terminal_selection] FAILED - returning error");
                Err("Could not get terminal selection via Console API".to_string())
            }
        }
    }
    #[cfg(target_os = "linux")]
    {
        linux_x11::selected_text().ok_or_else(|| "Nothing is selected in the terminal".to_string())
    }
}

/// Where a translation happened: the frontmost app and its focused window's title (a browser's
/// is the tab title). Kept with the history entry so it can say "Slack · #design". Read only;
/// empty strings when unknown.
#[derive(serde::Serialize, Default)]
pub struct ForegroundContext {
    pub app: String,
    pub window: String,
}

#[tauri::command]
pub async fn foreground_context() -> ForegroundContext {
    #[cfg(target_os = "macos")]
    {
        let app = frontmost_name_fast().unwrap_or_default();
        let window = frontmost_pid_fast().and_then(pid_focus::front_window_title).unwrap_or_default();
        return ForegroundContext { app, window };
    }
    #[cfg(target_os = "windows")]
    {
        use windows::Win32::UI::WindowsAndMessaging::GetForegroundWindow;
        let hwnd = unsafe { GetForegroundWindow() };
        let window = get_window_title_windows(hwnd).unwrap_or_default();
        return ForegroundContext { app: app_name_windows(hwnd, ""), window };
    }
    #[allow(unreachable_code)]
    ForegroundContext::default()
}

#[cfg(all(test, target_os = "macos"))]
mod pid_focus_tests {
    /// Prints the native and the System Events answer for whatever is in front, and their cost.
    /// Needs a desktop session: cargo test frontmost_matches -- --ignored --nocapture
    #[test]
    #[ignore]
    fn frontmost_matches_system_events() {
        for _ in 0..5 {
            let t = std::time::Instant::now();
            let native = super::get_frontmost_target().unwrap();
            let fast = t.elapsed();
            let t = std::time::Instant::now();
            let script = super::get_frontmost_target_script().unwrap();
            println!("native {native:?} in {fast:?}; System Events {script:?} in {:?}", t.elapsed());
            assert_eq!(native, script);
        }
    }

    /// 1.0.89 shipped app_element calling itself: every query about the window in front spun
    /// forever and no shortcut got past its start. Each query must come back, whatever it finds.
    #[test]
    fn window_queries_return() {
        let pid = std::process::id() as i32;
        let (tx, rx) = std::sync::mpsc::channel();
        std::thread::spawn(move || {
            let _ = super::pid_focus::front_window_pos(pid);
            let _ = super::pid_focus::front_window_title(pid);
            let _ = tx.send(());
        });
        assert!(rx.recv_timeout(std::time::Duration::from_secs(5)).is_ok(), "an accessibility query never returned");
    }
}

#[cfg(test)]
mod app_name_tests {
    #[test]
    fn programs_are_named_not_titled() {
        let name = super::windows_app_name;
        assert_eq!(name("WINWORD.EXE").as_deref(), Some("Microsoft Word"));
        assert_eq!(name("msedge.exe").as_deref(), Some("Microsoft Edge"));
        assert_eq!(name("notepad.exe").as_deref(), Some("Notepad"));
        assert_eq!(name(""), None);
        assert_eq!(name("ApplicationFrameHost.exe"), None);
    }

    #[test]
    fn linux_terminals_are_recognised() {
        for t in ["Gnome-terminal", "XTerm", "konsole", "Xfce4-terminal", "kitty", "org.gnome.Ptyxis", "st-256color", "Alacritty"] {
            assert!(super::is_linux_terminal(t), "{t}");
        }
        for t in ["firefox", "Google-chrome", "Code", "libreoffice-writer", "Gedit", "Mousepad", "Audacious", "Portfolio"] {
            assert!(!super::is_linux_terminal(t), "{t}");
        }
    }
}
