// Global mouse-button hook (macOS + Windows).
//
// The webview only sees mouse events while ITS OWN window is focused — useless for a
// "press a mouse button while working in another app → translate" workflow. This installs a
// system-wide hook over ALL mouse buttons and turns bound presses into `global-mouse-button`
// events, swallowing them so the app underneath doesn't also act (e.g. a browser navigating back).
//
// Two kinds of mouse shortcut:
//   1. (keyboard-modifiers) + extra button      — e.g. "⌥+Back". Held modifiers come from the
//      keyboard; the extra button is the trigger.
//   2. hold an extra button + click             — e.g. "hold Back, left-click". The held extra
//      button acts like a modifier (fully swallowed, so it no longer navigates), and a following
//      left/right/other click is the trigger (also swallowed, so no context menu / stray click).
//
// Encoding (shared with utils/mouseShortcut.ts):
//   bits 0-7   = trigger button (DOM: left 0, middle 1, right 2, back 3, forward 4, side 5…)
//   bit 8      = Cmd/Ctrl primary   bit 9 = Shift   bit 10 = Alt   bit 11 = Control (mac secondary)
//   bit 12     = Super (Windows key)
//   bits 16-23 = HOLD extra button (0 = none; the mouse button held as a modifier for kind #2)
//   bit 24     = MODIFIER TAP: a lone modifier pressed twice ("DoubleTap+RightAlt"), bits 0-7 then
//                name WHICH physical modifier (1 LeftMeta, 2 RightMeta, 3 LeftShift, 4 RightShift,
//                5 LeftAlt, 6 RightAlt, 7 LeftControl, 8 RightControl). Left and right are told
//                apart, so a rarely used right-hand key can be a trigger without stealing the
//                left one. Keyboard events are only watched, never swallowed.
//
//   - macOS:  a raw CGEventTap (the core-graphics safe wrapper can't delete an event, only listen).
//             Needs Accessibility permission — the SAME one the app uses to simulate copy/paste.
//   - Windows: a WH_MOUSE_LL low-level mouse hook. No special permission required.

// ===================== shared state + commands (macOS + Windows) =====================

#[cfg(any(target_os = "macos", target_os = "windows"))]
use std::sync::atomic::{AtomicBool, AtomicU32, Ordering};
#[cfg(any(target_os = "macos", target_os = "windows"))]
use std::sync::{Mutex, OnceLock};

#[cfg(any(target_os = "macos", target_os = "windows"))]
static TAP_ACTIVE: AtomicBool = AtomicBool::new(false);
#[cfg(any(target_os = "macos", target_os = "windows"))]
static STARTED: AtomicBool = AtomicBool::new(false);
// Encoded keys currently bound to a feature — the ONLY presses the hook swallows + forwards.
#[cfg(any(target_os = "macos", target_os = "windows"))]
static BOUND: Mutex<Vec<u32>> = Mutex::new(Vec::new());
// Bitmask of extra buttons used as a HOLD modifier by some bound chord (bit N ⇒ button N).
#[cfg(any(target_os = "macos", target_os = "windows"))]
static HOLD_MASK: AtomicU32 = AtomicU32::new(0);
// The extra button currently held as a modifier (0 = none). Touched only by the hook thread.
#[cfg(any(target_os = "macos", target_os = "windows"))]
static CURRENT_HOLD: AtomicU32 = AtomicU32::new(0);
// Bitmask of buttons whose DOWN we swallowed, so we also swallow the matching UP.
#[cfg(any(target_os = "macos", target_os = "windows"))]
static SWALLOWED: AtomicU32 = AtomicU32::new(0);
// The key each button's DOWN fired, so its UP releases that same key. Rebuilding the key
// on UP from the live state broke hold-to-talk. If the user let go of the hold button or the
// keyboard modifier a moment before the trigger, the rebuilt key had no hold/modifier bits,
// matched no binding, and no release was sent, so the recording never stopped.
#[cfg(any(target_os = "macos", target_os = "windows"))]
const NO_KEY: u32 = u32::MAX;
#[cfg(any(target_os = "macos", target_os = "windows"))]
static FIRED: [AtomicU32; 32] = [const { AtomicU32::new(NO_KEY) }; 32];
#[cfg(any(target_os = "macos", target_os = "windows"))]
static APP: OnceLock<tauri::AppHandle> = OnceLock::new();

/// Whether the global mouse hook is currently running (⇒ permission granted, where applicable).
#[tauri::command]
pub fn mouse_hook_active() -> bool {
    #[cfg(any(target_os = "macos", target_os = "windows"))]
    {
        TAP_ACTIVE.load(Ordering::Relaxed)
    }
    #[cfg(not(any(target_os = "macos", target_os = "windows")))]
    {
        false
    }
}

/// Set which mouse combos are currently bound, as encoded keys (see the module header). Only these
/// are swallowed + forwarded; everything else passes through. Also derives which extra buttons are
/// hold-modifiers so the hook knows to swallow them.
#[tauri::command]
pub fn set_mouse_bindings(keys: Vec<u32>) {
    #[cfg(any(target_os = "macos", target_os = "windows"))]
    {
        // The left (0) or right (2) button alone would be swallowed in every app: nobody could click it back.
        let keys: Vec<u32> = keys.into_iter().filter(|k| !matches!(k, 0 | 2)).collect();
        let mut hold_mask = 0u32;
        for &k in &keys {
            let hold = (k >> 16) & 0xFF;
            if hold > 0 && hold < 32 {
                hold_mask |= 1 << hold;
            }
        }
        if let Ok(mut b) = BOUND.lock() {
            *b = keys;
        }
        HOLD_MASK.store(hold_mask, Ordering::Relaxed);
        // A binding change can't leave a stale hold latched.
        CURRENT_HOLD.store(0, Ordering::Relaxed);
        let any_tap = BOUND.lock().map(|b| b.iter().any(|k| k & MOD_TAP != 0)).unwrap_or(false);
        MOD_TAP_BOUND.store(any_tap, Ordering::Relaxed);
        #[cfg(target_os = "macos")]
        imp::rebuild_if_mode_changed();
    }
    #[cfg(not(any(target_os = "macos", target_os = "windows")))]
    {
        let _ = keys;
    }
}

/// Take the macOS event tap out of the input chain (no-op elsewhere). See imp::release_tap.
pub fn release_tap(reason: &str) {
    #[cfg(target_os = "macos")]
    imp::release_tap(reason);
    #[cfg(not(target_os = "macos"))]
    let _ = reason;
}

/// Retry starting the hook (e.g. right after the user grants Accessibility on macOS).
#[tauri::command]
pub fn restart_mouse_hook(app: tauri::AppHandle) {
    start(app);
}

/// Whether any binding is a mouse button, i.e. a press the hook must be able to SWALLOW.
/// Double-tapped modifiers are only listened to.
#[cfg(target_os = "macos")]
fn mouse_bound() -> bool {
    BOUND.lock().map(|b| b.iter().any(|k| k & MOD_TAP == 0)).unwrap_or(false)
}

/// Whether anything is bound at all. With no mouse button and no double-tapped modifier
/// there is nothing to watch, and macOS then has no tap of ours in its input chain.
#[cfg(target_os = "macos")]
fn anything_bound() -> bool {
    BOUND.lock().map(|b| !b.is_empty()).unwrap_or(false)
}

#[cfg(any(target_os = "macos", target_os = "windows"))]
fn is_bound(key: u32) -> bool {
    BOUND.lock().ok().map(|b| b.contains(&key)).unwrap_or(false)
}

// Core state machine, shared by both platforms. `dom` is the DOM button number, `kb_mods` is the
// raw modifier bits (bit0 primary, 1 shift, 2 alt, 3 ctrl-secondary, 4 super). Returns true if the
// event should be SWALLOWED (deleted).
#[cfg(any(target_os = "macos", target_os = "windows"))]
fn handle_mouse(dom: i64, kb_mods: u32, is_down: bool) -> bool {
    use tauri::Emitter;
    let d = (dom as u32) & 0xFF;
    let dbit = if d < 32 { 1u32 << d } else { 0 };

    if is_down {
        let held = CURRENT_HOLD.load(Ordering::Relaxed);
        if held != 0 {
            // A hold is active → this click may complete a chord.
            let key = d | (kb_mods << 8) | (held << 16);
            if is_bound(key) {
                if let Some(app) = APP.get() {
                    let _ = app.emit("global-mouse-button", key);
                }
                if let Some(f) = FIRED.get(d as usize) {
                    f.store(key, Ordering::Relaxed);
                }
                SWALLOWED.fetch_or(dbit, Ordering::Relaxed);
                return true;
            }
            return false; // unbound click while holding: let it through
        }
        // No hold active. Is this button a hold-modifier?
        if dbit != 0 && (HOLD_MASK.load(Ordering::Relaxed) & dbit) != 0 {
            CURRENT_HOLD.store(d, Ordering::Relaxed);
            SWALLOWED.fetch_or(dbit, Ordering::Relaxed);
            return true; // swallow the hold button so it doesn't navigate
        }
        // Plain (keyboard-modifier + button) shortcut.
        let key = d | (kb_mods << 8);
        if is_bound(key) {
            if let Some(app) = APP.get() {
                let _ = app.emit("global-mouse-button", key);
            }
            if let Some(f) = FIRED.get(d as usize) {
                f.store(key, Ordering::Relaxed);
            }
            SWALLOWED.fetch_or(dbit, Ordering::Relaxed);
            return true;
        }
        false
    } else {
        // UP: swallow if we swallowed the matching DOWN; end any hold this button owns.
        let mut swallow = false;
        if SWALLOWED.load(Ordering::Relaxed) & dbit != 0 {
            SWALLOWED.fetch_and(!dbit, Ordering::Relaxed);
            swallow = true;
        }
        // Tell the frontend about the release of a trigger, with the exact key its DOWN fired
        // (see FIRED). A hold button's own DOWN never fires, so releasing it sends nothing.
        let fired = FIRED
            .get(d as usize)
            .map(|f| f.swap(NO_KEY, Ordering::Relaxed))
            .unwrap_or(NO_KEY);
        if fired != NO_KEY {
            if let Some(app) = APP.get() {
                let _ = app.emit("global-mouse-button-release", fired);
            }
        }
        let held = CURRENT_HOLD.load(Ordering::Relaxed);
        if d != 0 && held == d {
            CURRENT_HOLD.store(0, Ordering::Relaxed);
        }
        swallow
    }

}
// ===================== double-tapped modifier (macOS + Windows) =====================

#[cfg(any(target_os = "macos", target_os = "windows"))]
pub(crate) const MOD_TAP: u32 = 1 << 24;
// With MOD_TAP: pressed ONCE ("Tap+RightAlt"), fired when the clean tap is let go.
#[cfg(any(target_os = "macos", target_os = "windows"))]
const MOD_TAP_SINGLE: u32 = 1 << 25;
// Any modifier-tap binding at all; when none, keyboard events return at once.
#[cfg(any(target_os = "macos", target_os = "windows"))]
static MOD_TAP_BOUND: AtomicBool = AtomicBool::new(false);

// A tap is a lone modifier pressed and released quickly with nothing else in between; the second
// press of the same key soon after the first tap fires. Firing on the second PRESS (not release)
// makes it feel instant and lets hold-to-talk work as "tap, then tap and hold".
#[cfg(any(target_os = "macos", target_os = "windows"))]
const TAP_MAX_HOLD_MS: u128 = 350; // longer than this is a held modifier, not a tap
#[cfg(any(target_os = "macos", target_os = "windows"))]
const TAP_MAX_GAP_MS: u128 = 400; // first release -> second press

#[cfg(any(target_os = "macos", target_os = "windows"))]
struct TapState {
    down: u8,               // modifier id currently held alone (0 none)
    down_at: Option<std::time::Instant>,
    clean: bool,            // nothing else pressed since `down`
    last_tap: u8,           // id of the last clean tap (0 none)
    last_tap_at: Option<std::time::Instant>,
    fired: u32,             // key fired by the second press, released on its key-up
    fired_id: u8,
}

#[cfg(any(target_os = "macos", target_os = "windows"))]
static TAP_STATE: Mutex<TapState> = Mutex::new(TapState {
    down: 0,
    down_at: None,
    clean: false,
    last_tap: 0,
    last_tap_at: None,
    fired: NO_KEY,
    fired_id: 0,
});

/// A modifier went down or up. `others` = another modifier is held at the same time (then it is a
/// chord like Cmd+Shift, never a tap).
#[cfg(any(target_os = "macos", target_os = "windows"))]
fn handle_modifier(id: u8, is_down: bool, others: bool) {
    use tauri::Emitter;
    if !MOD_TAP_BOUND.load(Ordering::Relaxed) || id == 0 {
        return;
    }
    let Ok(mut st) = TAP_STATE.lock() else { return };
    let now = std::time::Instant::now();
    if is_down {
        if others {
            st.clean = false;
            st.last_tap = 0;
            return;
        }
        let quick = st.last_tap == id
            && st.last_tap_at.is_some_and(|t| now.duration_since(t).as_millis() <= TAP_MAX_GAP_MS);
        st.last_tap = 0;
        st.down = id;
        st.down_at = Some(now);
        if quick {
            st.clean = false; // this press is the trigger, its release is not a new first tap
            let key = MOD_TAP | id as u32;
            if is_bound(key) {
                if let Some(app) = APP.get() {
                    let _ = app.emit("global-mouse-button", key);
                }
                st.fired = key;
                st.fired_id = id;
            }
        } else {
            st.clean = true;
        }
    } else {
        if st.fired != NO_KEY && st.fired_id == id {
            let key = std::mem::replace(&mut st.fired, NO_KEY);
            st.fired_id = 0;
            if let Some(app) = APP.get() {
                let _ = app.emit("global-mouse-button-release", key);
            }
        }
        let tap = st.down == id
            && st.clean
            && st.down_at.is_some_and(|t| now.duration_since(t).as_millis() <= TAP_MAX_HOLD_MS);
        if tap {
            st.last_tap = id;
            st.last_tap_at = Some(now);
            // Pressed once: fire now, on the release (so Option+E, which presses E while
            // Option is down, is never a tap).
            let key = MOD_TAP | MOD_TAP_SINGLE | id as u32;
            if is_bound(key) {
                if let Some(app) = APP.get() {
                    let _ = app.emit("global-mouse-button", key);
                }
            }
        } else if st.down == id {
            st.last_tap = 0;
        }
        if st.down == id {
            st.down = 0;
        }
    }
}

/// Whether letting go of `id` now ends a press of it alone, and it is a shortcut of ours.
#[cfg(target_os = "windows")]
fn ends_our_tap(id: u8) -> bool {
    let alone = TAP_STATE.lock().map(|st| (st.down == id && st.clean) || (st.fired != NO_KEY && st.fired_id == id)).unwrap_or(false);
    alone && (is_bound(MOD_TAP | id as u32) || is_bound(MOD_TAP | MOD_TAP_SINGLE | id as u32))
}

/// Any other key or a mouse click: the modifier being held is part of a shortcut (Option+E,
/// Cmd+click), so it is no tap, and a pending first tap is forgotten.
#[cfg(any(target_os = "macos", target_os = "windows"))]
fn handle_other_input() {
    if !MOD_TAP_BOUND.load(Ordering::Relaxed) {
        return;
    }
    if let Ok(mut st) = TAP_STATE.lock() {
        st.clean = false;
        st.last_tap = 0;
    }
}

// ===================== macOS: CGEventTap =====================

#[cfg(target_os = "macos")]
mod imp {
    use super::{anything_bound, handle_modifier, handle_mouse, handle_other_input, mouse_bound, CURRENT_HOLD, STARTED, SWALLOWED, TAP_ACTIVE, APP};
    use std::sync::atomic::AtomicBool;
    use std::os::raw::c_void;
    use std::sync::atomic::{AtomicPtr, Ordering};

    type CFMachPortRef = *mut c_void;
    type CGEventRef = *mut c_void;
    type CGEventTapProxy = *const c_void;

    type CGEventTapCallBack = unsafe extern "C" fn(
        proxy: CGEventTapProxy,
        etype: u32,
        event: CGEventRef,
        user_info: *mut c_void,
    ) -> CGEventRef;

    #[link(name = "CoreGraphics", kind = "framework")]
    extern "C" {
        fn CGEventTapCreate(
            tap: u32,
            place: u32,
            options: u32,
            events_of_interest: u64,
            callback: CGEventTapCallBack,
            user_info: *mut c_void,
        ) -> CFMachPortRef;
        fn CGEventTapEnable(tap: CFMachPortRef, enable: bool);
        fn CGEventGetIntegerValueField(event: CGEventRef, field: u32) -> i64;
        fn CGEventGetFlags(event: CGEventRef) -> u64;
    }

    // CGEventType values.
    const LEFT_DOWN: u32 = 1;
    const LEFT_UP: u32 = 2;
    const RIGHT_DOWN: u32 = 3;
    const RIGHT_UP: u32 = 4;
    const OTHER_DOWN: u32 = 25;
    const OTHER_UP: u32 = 26;
    const KEY_DOWN: u32 = 10;
    const FLAGS_CHANGED: u32 = 12;
    const KEYBOARD_EVENT_KEYCODE: u32 = 9;
    const TAP_DISABLED_BY_TIMEOUT: u32 = 0xFFFF_FFFE;
    const TAP_DISABLED_BY_USER_INPUT: u32 = 0xFFFF_FFFF;
    const MOUSE_EVENT_BUTTON_NUMBER: u32 = 3;

    const SESSION_EVENT_TAP: u32 = 1;
    const HEAD_INSERT_EVENT_TAP: u32 = 0;
    const TAP_OPTION_DEFAULT: u32 = 0; // active: can swallow, and every event WAITS for it
    const TAP_OPTION_LISTEN_ONLY: u32 = 1; // events are copied to it and never wait

    /// The tap that is running is an active one (it can swallow, and holds up input while
    /// its callback runs). Only true while a mouse button is bound.
    static TAP_IS_ACTIVE_MODE: AtomicBool = AtomicBool::new(false);

    #[link(name = "System")]
    extern "C" {
        fn pthread_set_qos_class_self_np(qos: u32, relative_priority: i32) -> i32;
    }
    const QOS_CLASS_USER_INTERACTIVE: u32 = 0x21;

    /// The bindings changed. No tap is kept while nothing is bound; one is built once a
    /// mouse button or a double-tapped modifier is bound; and a running tap is rebuilt when
    /// the bindings move between "a mouse button is bound" (active) and "only keys are"
    /// (listen-only). A running tap is released (its thread ends) before a new one starts.
    pub fn rebuild_if_mode_changed() {
        let running = !TAP_PORT.load(Ordering::SeqCst).is_null();
        if !anything_bound() {
            if running {
                release_tap("no mouse or double-tap shortcut bound");
            }
            return;
        }
        if !running {
            if !STARTED.load(Ordering::SeqCst) {
                if let Some(app) = APP.get() {
                    start(app.clone());
                }
            }
            return;
        }
        if TAP_IS_ACTIVE_MODE.load(Ordering::SeqCst) == mouse_bound() {
            return;
        }
        release_tap("bindings changed, switching tap mode");
        std::thread::spawn(|| {
            for _ in 0..40 {
                if !STARTED.load(Ordering::SeqCst) {
                    break;
                }
                std::thread::sleep(std::time::Duration::from_millis(25));
            }
            if let Some(app) = APP.get() {
                start(app.clone());
            }
        });
    }

    static TAP_PORT: AtomicPtr<c_void> = AtomicPtr::new(std::ptr::null_mut());
    static TAP_RUNLOOP: AtomicPtr<c_void> = AtomicPtr::new(std::ptr::null_mut());

    #[link(name = "ApplicationServices", kind = "framework")]
    extern "C" {
        fn AXIsProcessTrusted() -> u8;
    }
    #[link(name = "CoreFoundation", kind = "framework")]
    extern "C" {
        fn CFMachPortInvalidate(port: CFMachPortRef);
        fn CFRunLoopStop(rl: *mut c_void);
    }

    fn trusted() -> bool {
        unsafe { AXIsProcessTrusted() != 0 }
    }

    /// Take the tap out of the event chain NOW. An active tap sits in front of every click and
    /// key press of the whole session; once Accessibility is switched off or the app's entry is
    /// removed, macOS stops delivering to it but the tap is still in the chain, and the Mac's
    /// mouse and keyboard stall until the app quits (seen as a frozen Mac that needed a forced
    /// restart). So a tap that lost its permission is never re-enabled: it is disabled,
    /// invalidated and its run loop stopped; the next start() builds a fresh one once
    /// Accessibility is back.
    pub fn release_tap(reason: &str) {
        let port = TAP_PORT.swap(std::ptr::null_mut(), Ordering::SeqCst);
        if port.is_null() {
            return;
        }
        unsafe {
            CGEventTapEnable(port, false);
            CFMachPortInvalidate(port);
        }
        let rl = TAP_RUNLOOP.swap(std::ptr::null_mut(), Ordering::SeqCst);
        if !rl.is_null() {
            unsafe { CFRunLoopStop(rl) };
        }
        TAP_ACTIVE.store(false, Ordering::SeqCst);
        CURRENT_HOLD.store(0, Ordering::SeqCst);
        SWALLOWED.store(0, Ordering::SeqCst);
        crate::diag::log("mouse", &format!("hook released ({reason})"));
    }

    /// Watches the permission while a tap runs, twice a second (AXIsProcessTrusted is a cheap
    /// local check). Losing it releases the tap before input can pile up behind it.
    fn watch_permission() {
        static WATCHING: std::sync::atomic::AtomicBool = std::sync::atomic::AtomicBool::new(false);
        if WATCHING.swap(true, Ordering::SeqCst) {
            return;
        }
        std::thread::spawn(|| loop {
            std::thread::sleep(std::time::Duration::from_millis(500));
            if !TAP_PORT.load(Ordering::SeqCst).is_null() && !trusted() {
                release_tap("Accessibility was turned off");
            }
        });
    }

    fn kb_mods(flags: u64) -> u32 {
        let mut m = 0u32;
        if flags & 0x0010_0000 != 0 {
            m |= 1; // Command → primary
        }
        if flags & 0x0002_0000 != 0 {
            m |= 2; // Shift
        }
        if flags & 0x0008_0000 != 0 {
            m |= 4; // Alternate (Option)
        }
        if flags & 0x0004_0000 != 0 {
            m |= 8; // Control → secondary
        }
        m
    }

    unsafe extern "C" fn tap_callback(
        _proxy: CGEventTapProxy,
        etype: u32,
        event: CGEventRef,
        _user_info: *mut c_void,
    ) -> CGEventRef {
        if etype == TAP_DISABLED_BY_TIMEOUT || etype == TAP_DISABLED_BY_USER_INPUT {
            // Re-enabling a tap that has lost Accessibility is what keeps the Mac's input stuck
            // behind it: release it instead.
            if !trusted() {
                release_tap("disabled by macOS without Accessibility");
                return event;
            }
            let port = TAP_PORT.load(Ordering::SeqCst);
            if !port.is_null() {
                CGEventTapEnable(port, true);
            }
            // A disabled tap may have missed UP events — clear latched state.
            CURRENT_HOLD.store(0, Ordering::SeqCst);
            SWALLOWED.store(0, Ordering::SeqCst);
            return event;
        }

        if etype == KEY_DOWN {
            handle_other_input();
            return event; // keyboard is only watched, never swallowed
        }
        if etype == FLAGS_CHANGED {
            // Which physical key changed (left and right have their own key codes), and the
            // device-dependent flag bits say whether THAT side is now down.
            let code = CGEventGetIntegerValueField(event, KEYBOARD_EVENT_KEYCODE);
            let (id, bit): (u8, u64) = match code {
                55 => (1, 0x08),   // left Command
                54 => (2, 0x10),   // right Command
                56 => (3, 0x02),   // left Shift
                60 => (4, 0x04),   // right Shift
                58 => (5, 0x20),   // left Option
                61 => (6, 0x40),   // right Option
                59 => (7, 0x01),   // left Control
                62 => (8, 0x2000), // right Control
                _ => return event, // Fn, Caps Lock: not offered
            };
            let flags = CGEventGetFlags(event);
            let all_sides = 0x08 | 0x10 | 0x02 | 0x04 | 0x20 | 0x40 | 0x01 | 0x2000u64;
            handle_modifier(id, flags & bit != 0, flags & all_sides & !bit != 0);
            return event;
        }

        let button_number = || {
            let b = CGEventGetIntegerValueField(event, MOUSE_EVENT_BUTTON_NUMBER);
            if b == 2 {
                1
            } else {
                b
            } // CGEvent middle = 2 → DOM 1
        };
        let (dom, is_down) = match etype {
            LEFT_DOWN => (0i64, true),
            LEFT_UP => (0, false),
            RIGHT_DOWN => (2, true),
            RIGHT_UP => (2, false),
            OTHER_DOWN => (button_number(), true),
            OTHER_UP => (button_number(), false),
            _ => return event,
        };

        if is_down {
            handle_other_input(); // Cmd+click is not a tap of Cmd
        }
        let kb = kb_mods(CGEventGetFlags(event));
        if handle_mouse(dom, kb, is_down) {
            std::ptr::null_mut()
        } else {
            event
        }
    }

    pub fn start(app: tauri::AppHandle) {
        use core_foundation::base::TCFType;
        use core_foundation::mach_port::CFMachPort;
        use core_foundation::runloop::CFRunLoop;
        use core_foundation_sys::runloop::kCFRunLoopCommonModes;

        let _ = APP.set(app);
        // Nothing to watch: no tap. set_mouse_bindings builds one when a binding arrives (the
        // bindings reach us from the frontend shortly after launch, after this first call).
        if !anything_bound() {
            return;
        }
        if STARTED.swap(true, Ordering::SeqCst) {
            return;
        }

        std::thread::spawn(move || unsafe {
            // The tap thread must never wait behind other work: in active mode every click and
            // key press of the whole Mac waits for its callback.
            pthread_set_qos_class_self_np(QOS_CLASS_USER_INTERACTIVE, 0);
            // ACTIVE only when a mouse button is bound, because only those presses are
            // swallowed. Otherwise LISTEN-ONLY: macOS copies events to it and never holds input
            // back, so a stalled callback, a busy Mac or Accessibility being switched off
            // cannot freeze the mouse and keyboard (seen on an M1 Pro under load: every click
            // waited behind active taps for seconds, and the Mac stopped responding).
            let active = mouse_bound();
            TAP_IS_ACTIVE_MODE.store(active, Ordering::SeqCst);
            // Tap all button down/up so hold-modifiers + click triggers can be tracked + swallowed.
            let mask = (1u64 << LEFT_DOWN)
                | (1u64 << LEFT_UP)
                | (1u64 << RIGHT_DOWN)
                | (1u64 << RIGHT_UP)
                | (1u64 << OTHER_DOWN)
                | (1u64 << OTHER_UP)
                // Keyboard, watched only (returned unchanged), for double-tapped modifiers.
                | (1u64 << KEY_DOWN)
                | (1u64 << FLAGS_CHANGED);
            let port = CGEventTapCreate(
                SESSION_EVENT_TAP,
                HEAD_INSERT_EVENT_TAP,
                if active { TAP_OPTION_DEFAULT } else { TAP_OPTION_LISTEN_ONLY },
                mask,
                tap_callback,
                std::ptr::null_mut(),
            );

            if port.is_null() {
                TAP_ACTIVE.store(false, Ordering::SeqCst);
                STARTED.store(false, Ordering::SeqCst);
                // Retried on every Settings focus until Accessibility is granted: log it once.
                static LOGGED: std::sync::atomic::AtomicBool = std::sync::atomic::AtomicBool::new(false);
                if !LOGGED.swap(true, Ordering::SeqCst) {
                    crate::diag::log("mouse", "hook unavailable (Accessibility not granted?)");
                }
                return;
            }
            crate::diag::log("mouse", if active { "hook active (mouse button bound: can swallow)" } else { "hook active (listen-only)" });

            TAP_PORT.store(port, Ordering::SeqCst);
            let mach_port = CFMachPort::wrap_under_create_rule(port as _);
            match mach_port.create_runloop_source(0) {
                Ok(source) => {
                    let current = CFRunLoop::get_current();
                    current.add_source(&source, kCFRunLoopCommonModes);
                    TAP_RUNLOOP.store(current.as_concrete_TypeRef() as *mut c_void, Ordering::SeqCst);
                    CGEventTapEnable(port, true);
                    TAP_ACTIVE.store(true, Ordering::SeqCst);
                    watch_permission();
                    CFRunLoop::run_current(); // runs until release_tap stops it
                    TAP_RUNLOOP.store(std::ptr::null_mut(), Ordering::SeqCst);
                    TAP_ACTIVE.store(false, Ordering::SeqCst);
                }
                Err(_) => {
                    TAP_ACTIVE.store(false, Ordering::SeqCst);
                }
            }
            TAP_PORT.store(std::ptr::null_mut(), Ordering::SeqCst);
            STARTED.store(false, Ordering::SeqCst);
        });
    }
}

// ===================== Windows: WH_MOUSE_LL =====================

#[cfg(target_os = "windows")]
mod imp {
    use super::{ends_our_tap, handle_modifier, handle_mouse, handle_other_input, STARTED, TAP_ACTIVE, APP};
    use std::sync::atomic::{AtomicU32, Ordering};
    use windows::Win32::Foundation::{HINSTANCE, HWND, LPARAM, LRESULT, WPARAM};
    use windows::Win32::System::LibraryLoader::GetModuleHandleW;
    use windows::Win32::UI::Input::KeyboardAndMouse::{
        GetAsyncKeyState, SendInput, INPUT, INPUT_0, INPUT_KEYBOARD, KEYBDINPUT, KEYBD_EVENT_FLAGS,
        KEYEVENTF_KEYUP, VIRTUAL_KEY, VK_CONTROL, VK_LWIN, VK_MENU, VK_RWIN, VK_SHIFT,
    };
    use windows::Win32::UI::WindowsAndMessaging::{
        CallNextHookEx, GetMessageW, SetWindowsHookExW, HHOOK, KBDLLHOOKSTRUCT, LLKHF_INJECTED, MSG,
        MSLLHOOKSTRUCT, WH_KEYBOARD_LL, WH_MOUSE_LL, WM_KEYDOWN, WM_KEYUP, WM_LBUTTONDOWN,
        WM_LBUTTONUP, WM_MBUTTONDOWN, WM_MBUTTONUP, WM_RBUTTONDOWN, WM_RBUTTONUP, WM_SYSKEYDOWN,
        WM_SYSKEYUP, WM_XBUTTONDOWN, WM_XBUTTONUP,
    };

    // Side-specific modifiers held right now (bit = modifier id), to drop auto-repeat key-downs
    // and to tell a lone press from a chord.
    static KB_DOWN: AtomicU32 = AtomicU32::new(0);

    /// The keys of `held` that really are still down. A key let go on the lock screen (Win+L) or
    /// at an administrator prompt never reaches this hook, and one modifier believed to be held
    /// turned every later lone press into a "chord", so the one-key shortcut went dead. For the
    /// key of the event itself this still answers with its state BEFORE the event.
    fn still_down(held: u32) -> u32 {
        [(1, 0x5B), (2, 0x5C), (3, 0xA0), (4, 0xA1), (5, 0xA4), (6, 0xA5), (7, 0xA2), (8, 0xA3)]
            .into_iter()
            .filter(|&(id, vk)| held & (1u32 << id) != 0 && down(vk))
            .fold(0, |m, (id, _)| m | (1u32 << id))
    }

    /// Alt pressed and let go alone opens the front app's menu (in Word, its ribbon keys), and
    /// Win opens Start: with one of them as the shortcut, what we paste next landed there. A key
    /// that means nothing, sent before the release, makes it no longer "alone". It carries the
    /// injected flag, so this hook passes it on without looking at it.
    unsafe fn mask_menu() {
        let key = |flags: KEYBD_EVENT_FLAGS| INPUT {
            r#type: INPUT_KEYBOARD,
            Anonymous: INPUT_0 { ki: KEYBDINPUT { wVk: VIRTUAL_KEY(0xE8), wScan: 0, dwFlags: flags, time: 0, dwExtraInfo: 0 } },
        };
        SendInput(&[key(KEYBD_EVENT_FLAGS(0)), key(KEYEVENTF_KEYUP)], std::mem::size_of::<INPUT>() as i32);
    }

    // Keyboard is only watched (always passed on), for double-tapped modifiers. Injected events
    // (our own simulated Ctrl+C / Ctrl+V) are ignored.
    unsafe extern "system" fn kb_proc(code: i32, wparam: WPARAM, lparam: LPARAM) -> LRESULT {
        if code >= 0 {
            let k = &*(lparam.0 as *const KBDLLHOOKSTRUCT);
            if k.flags.0 & LLKHF_INJECTED.0 == 0 {
                let msg = wparam.0 as u32;
                let down = msg == WM_KEYDOWN || msg == WM_SYSKEYDOWN;
                let up = msg == WM_KEYUP || msg == WM_SYSKEYUP;
                let id: u8 = match k.vkCode {
                    0x5B => 1, // left Win
                    0x5C => 2, // right Win
                    0xA0 => 3, // left Shift
                    0xA1 => 4, // right Shift
                    0xA4 => 5, // left Alt
                    0xA5 => 6, // right Alt
                    0xA2 => 7, // left Ctrl
                    0xA3 => 8, // right Ctrl
                    _ => 0,
                };
                // AltGr (right Alt on many layouts) first sends a fake left Ctrl with scan code
                // 0x21D; counting it would make every AltGr press a Ctrl+Alt chord.
                let altgr_ctrl = k.vkCode == 0xA2 && k.scanCode == 0x21D;
                if id != 0 && !altgr_ctrl {
                    let bit = 1u32 << id;
                    if down {
                        let held = still_down(KB_DOWN.load(Ordering::Relaxed));
                        KB_DOWN.store(held | bit, Ordering::Relaxed);
                        if held & bit == 0 {
                            handle_modifier(id, true, held != 0);
                        }
                    } else if up {
                        KB_DOWN.fetch_and(!bit, Ordering::Relaxed);
                        if matches!(id, 1 | 2 | 5 | 6) && ends_our_tap(id) {
                            mask_menu();
                        }
                        handle_modifier(id, false, false);
                    }
                } else if id == 0 && down {
                    handle_other_input();
                }
            }
        }
        CallNextHookEx(HHOOK(std::ptr::null_mut()), code, wparam, lparam)
    }

    fn down(vk: i32) -> bool {
        unsafe { (GetAsyncKeyState(vk) as u16) & 0x8000 != 0 }
    }

    fn kb_mods() -> u32 {
        let mut m = 0u32;
        if down(VK_CONTROL.0 as i32) {
            m |= 1; // Ctrl → primary
        }
        if down(VK_SHIFT.0 as i32) {
            m |= 2;
        }
        if down(VK_MENU.0 as i32) {
            m |= 4; // Alt
        }
        if down(VK_LWIN.0 as i32) || down(VK_RWIN.0 as i32) {
            m |= 16; // Super
        }
        m
    }

    unsafe extern "system" fn hook_proc(code: i32, wparam: WPARAM, lparam: LPARAM) -> LRESULT {
        if code >= 0 {
            let msg = wparam.0 as u32;
            let xbtn = || ((*(lparam.0 as *const MSLLHOOKSTRUCT)).mouseData >> 16) & 0xFFFF;
            let mapped: Option<(i64, bool)> = if msg == WM_LBUTTONDOWN {
                Some((0, true))
            } else if msg == WM_LBUTTONUP {
                Some((0, false))
            } else if msg == WM_RBUTTONDOWN {
                Some((2, true))
            } else if msg == WM_RBUTTONUP {
                Some((2, false))
            } else if msg == WM_MBUTTONDOWN {
                Some((1, true))
            } else if msg == WM_MBUTTONUP {
                Some((1, false))
            } else if msg == WM_XBUTTONDOWN {
                Some((if xbtn() == 2 { 4 } else { 3 }, true)) // XBUTTON1=Back(3), XBUTTON2=Forward(4)
            } else if msg == WM_XBUTTONUP {
                Some((if xbtn() == 2 { 4 } else { 3 }, false))
            } else {
                None
            };

            if let Some((dom, is_down)) = mapped {
                if is_down {
                    handle_other_input(); // Ctrl+click is not a tap of Ctrl
                }
                if handle_mouse(dom, kb_mods(), is_down) {
                    return LRESULT(1); // swallow
                }
            }
        }
        CallNextHookEx(HHOOK(std::ptr::null_mut()), code, wparam, lparam)
    }

    pub fn start(app: tauri::AppHandle) {
        let _ = APP.set(app);
        if STARTED.swap(true, Ordering::SeqCst) {
            return;
        }

        std::thread::spawn(move || unsafe {
            let hmod = GetModuleHandleW(None).unwrap_or_default();
            match SetWindowsHookExW(WH_MOUSE_LL, Some(hook_proc), HINSTANCE(hmod.0), 0) {
                Ok(_hook) => {
                    TAP_ACTIVE.store(true, Ordering::SeqCst);
                    // Same thread, so the one message loop below serves both hooks.
                    if let Err(e) = SetWindowsHookExW(WH_KEYBOARD_LL, Some(kb_proc), HINSTANCE(hmod.0), 0) {
                        crate::diag::log("mouse", &format!("keyboard hook failed: {e}"));
                    }
                    // A low-level hook only fires while the installing thread pumps messages.
                    let mut msg = MSG::default();
                    // GetMessageW returns -1 on error, and BOOL(-1).as_bool() is TRUE — an error
        // therefore span a hot loop with no message to process. 0 (WM_QUIT) and -1 both end it.
        loop {
            let r = GetMessageW(&mut msg, HWND(std::ptr::null_mut()), 0, 0);
            if r.0 <= 0 { break; }
                        // no dispatch needed; the hook runs on this thread
                    }
                    TAP_ACTIVE.store(false, Ordering::SeqCst);
                }
                Err(e) => {
                    TAP_ACTIVE.store(false, Ordering::SeqCst);
                    crate::diag::log("mouse", &format!("hook failed: {e}"));
                }
            }
            STARTED.store(false, Ordering::SeqCst);
        });
    }
}

// ===================== dispatch =====================

/// Start the global mouse hook. Safe to call repeatedly — a no-op once running.
pub fn start(app: tauri::AppHandle) {
    #[cfg(any(target_os = "macos", target_os = "windows"))]
    {
        imp::start(app);
    }
    #[cfg(not(any(target_os = "macos", target_os = "windows")))]
    {
        let _ = app;
    }
}

#[cfg(all(test, any(target_os = "macos", target_os = "windows")))]
mod tests {
    use super::*;
    use std::thread::sleep;
    use std::time::Duration;

    const RIGHT_ALT: u8 = 6;
    const LEFT_ALT: u8 = 5;

    fn fired() -> u32 {
        TAP_STATE.lock().unwrap().fired
    }
    fn reset() {
        let mut st = TAP_STATE.lock().unwrap();
        *st = TapState { down: 0, down_at: None, clean: false, last_tap: 0, last_tap_at: None, fired: NO_KEY, fired_id: 0 };
    }

    #[test]
    fn double_tap_fires_only_on_a_clean_quick_second_press() {
        set_mouse_bindings(vec![MOD_TAP | RIGHT_ALT as u32]);

        // tap, tap -> fires on the second press, released on its key-up
        reset();
        handle_modifier(RIGHT_ALT, true, false);
        handle_modifier(RIGHT_ALT, false, false);
        handle_modifier(RIGHT_ALT, true, false);
        assert_eq!(fired(), MOD_TAP | RIGHT_ALT as u32, "double tap");
        handle_modifier(RIGHT_ALT, false, false);
        assert_eq!(fired(), NO_KEY, "released");

        // Option+E (a key pressed while held) is no tap
        reset();
        handle_modifier(RIGHT_ALT, true, false);
        handle_other_input();
        handle_modifier(RIGHT_ALT, false, false);
        handle_modifier(RIGHT_ALT, true, false);
        assert_eq!(fired(), NO_KEY, "chord with a key");

        // held too long is no tap
        reset();
        handle_modifier(RIGHT_ALT, true, false);
        sleep(Duration::from_millis(TAP_MAX_HOLD_MS as u64 + 50));
        handle_modifier(RIGHT_ALT, false, false);
        handle_modifier(RIGHT_ALT, true, false);
        assert_eq!(fired(), NO_KEY, "long hold");

        // second press too late
        reset();
        handle_modifier(RIGHT_ALT, true, false);
        handle_modifier(RIGHT_ALT, false, false);
        sleep(Duration::from_millis(TAP_MAX_GAP_MS as u64 + 50));
        handle_modifier(RIGHT_ALT, true, false);
        assert_eq!(fired(), NO_KEY, "slow second press");

        // left then right is not a double tap of right
        reset();
        handle_modifier(LEFT_ALT, true, false);
        handle_modifier(LEFT_ALT, false, false);
        handle_modifier(RIGHT_ALT, true, false);
        assert_eq!(fired(), NO_KEY, "left then right");

        // with another modifier held (Shift+Option) it is a chord
        reset();
        handle_modifier(RIGHT_ALT, true, true);
        handle_modifier(RIGHT_ALT, false, false);
        handle_modifier(RIGHT_ALT, true, true);
        assert_eq!(fired(), NO_KEY, "chord with a modifier");

        // the left key alone is not bound -> nothing fires
        reset();
        handle_modifier(LEFT_ALT, true, false);
        handle_modifier(LEFT_ALT, false, false);
        handle_modifier(LEFT_ALT, true, false);
        assert_eq!(fired(), NO_KEY, "unbound left");

        // a triple tap fires once (the third press starts fresh)
        reset();
        for _ in 0..2 {
            handle_modifier(RIGHT_ALT, true, false);
            handle_modifier(RIGHT_ALT, false, false);
        }
        handle_modifier(RIGHT_ALT, true, false);
        assert_eq!(fired(), NO_KEY, "third press after a fired double tap");

        set_mouse_bindings(vec![]);
    }
}
