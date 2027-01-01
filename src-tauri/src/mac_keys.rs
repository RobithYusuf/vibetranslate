//! ⌘C and ⌘V on macOS without starting a helper program.
//!
//! Copy and paste went through `osascript` (System Events): about 90 ms per keystroke, and an
//! Automation permission of its own. CGEvent posts the same keystroke from this process with
//! the Accessibility grant the app already needs.
//!
//! `osascript` stays as the way out: every function here reports false when it did not post,
//! and an empty file `keys-applescript.on` in the log folder turns this route off altogether.

use cocoa::base::{id, nil};
use core_foundation::base::{CFRelease, CFTypeRef};
use core_foundation::data::{CFDataGetBytePtr, CFDataRef};
use core_foundation::string::CFStringRef;
use objc::rc::autoreleasepool;
use objc::{class, msg_send, sel, sel_impl};
use std::ffi::c_void;
use std::sync::OnceLock;
use std::time::{Duration, Instant};

static APP: OnceLock<tauri::AppHandle> = OnceLock::new();

const FLAG_COMMAND: u64 = 0x0010_0000;
/// "The LEFT command key", as a real press carries it: some apps look at this bit.
const FLAG_LEFT_COMMAND: u64 = 0x8;
const FLAG_CONTROL: u64 = 0x0004_0000;
const FLAG_LEFT_CONTROL: u64 = 0x1;
const FLAG_OPTION: u64 = 0x0008_0000;
const FLAG_LEFT_OPTION: u64 = 0x20;
/// What a real arrow key carries: it is on the number pad, for macOS, and a function key.
const FLAG_ARROW: u64 = 0x0020_0000 | 0x0080_0000;
const LEFT_ARROW: u16 = 123;
const RIGHT_ARROW: u16 = 124;
const BACKSPACE: u16 = 51;
const SESSION_STATE: i32 = 0; // kCGEventSourceStateCombinedSessionState
const HARDWARE_STATE: i32 = 1; // kCGEventSourceStateHIDSystemState
const PRIVATE_STATE: i32 = -1;
const HID_TAP: u32 = 0; // kCGHIDEventTap

#[link(name = "CoreGraphics", kind = "framework")]
extern "C" {
    fn CGEventSourceCreate(state: i32) -> CFTypeRef;
    fn CGEventSourceSetLocalEventsSuppressionInterval(source: CFTypeRef, seconds: f64);
    fn CGEventCreateKeyboardEvent(source: CFTypeRef, code: u16, down: bool) -> CFTypeRef;
    fn CGEventSetFlags(event: CFTypeRef, flags: u64);
    fn CGEventPost(tap: u32, event: CFTypeRef);
    fn CGEventCreate(source: CFTypeRef) -> CFTypeRef;
    fn CGEventSetType(event: CFTypeRef, kind: u32);
    fn CGEventSourceFlagsState(state: i32) -> u64;
}

#[link(name = "ApplicationServices", kind = "framework")]
extern "C" {
    fn AXIsProcessTrusted() -> u8;
}

#[link(name = "Carbon", kind = "framework")]
extern "C" {
    static kTISPropertyUnicodeKeyLayoutData: CFStringRef;
    fn TISCopyCurrentKeyboardLayoutInputSource() -> CFTypeRef;
    fn TISGetInputSourceProperty(source: CFTypeRef, key: CFStringRef) -> *const c_void;
    fn LMGetKbdType() -> u8;
    fn UCKeyTranslate(
        layout: *const u8,
        code: u16,
        action: u16,
        modifiers: u32,
        keyboard: u32,
        options: u32,
        dead_keys: *mut u32,
        max: usize,
        len: *mut usize,
        out: *mut u16,
    ) -> i32;
}

pub fn init(app: &tauri::AppHandle) {
    let _ = APP.set(app.clone());
}

/// The key that types `ch` while ⌘ is held, in this layout. Looked up instead of assumed: on
/// Dvorak the QWERTY position of V is another letter. Asking WITH ⌘ is what makes Cyrillic,
/// Greek or Arabic layouts answer with their Latin shortcut letters.
unsafe fn code_in_layout(source: CFTypeRef, ch: char) -> Option<u16> {
    const DISPLAY: u16 = 3;
    const COMMAND_HELD: u32 = 1; // cmdKey >> 8
    const NO_DEAD_KEYS: u32 = 1;
    let data = TISGetInputSourceProperty(source, kTISPropertyUnicodeKeyLayoutData) as CFDataRef;
    if data.is_null() {
        return None;
    }
    let layout = CFDataGetBytePtr(data);
    let keyboard = LMGetKbdType() as u32;
    (0..=50u16).find(|code| {
        let (mut dead, mut len, mut out) = (0u32, 0usize, [0u16; 4]);
        let err = UCKeyTranslate(layout, *code, DISPLAY, COMMAND_HELD, keyboard, NO_DEAD_KEYS, &mut dead, 4, &mut len, out.as_mut_ptr());
        err == 0 && len == 1 && char::from_u32(out[0] as u32) == Some(ch)
    })
}

struct OnMain {
    code: Option<u16>,
    /// A window of ours has the keyboard, so a keystroke would land there.
    we_have_keyboard: bool,
}

/// What only the main thread may ask macOS. None when it does not answer in time.
fn ask_main(ch: char) -> Option<OnMain> {
    let (tx, rx) = std::sync::mpsc::channel();
    APP.get()?
        .run_on_main_thread(move || {
            let answer = autoreleasepool(|| unsafe {
                let source = TISCopyCurrentKeyboardLayoutInputSource();
                let code = if source.is_null() { None } else { code_in_layout(source, ch) };
                if !source.is_null() {
                    CFRelease(source);
                }
                let app: id = msg_send![class!(NSApplication), sharedApplication];
                let key: id = msg_send![app, keyWindow];
                OnMain { code, we_have_keyboard: key != nil }
            });
            let _ = tx.send(answer);
        })
        .ok()?;
    rx.recv_timeout(Duration::from_millis(200)).ok()
}

unsafe fn key_event(source: CFTypeRef, code: u16, down: bool, flags: u64) -> CFTypeRef {
    let event = CGEventCreateKeyboardEvent(source, code, down);
    if !event.is_null() {
        CGEventSetFlags(event, flags);
    }
    event
}

/// ⇧, ⌃, ⌥ and ⌘, whichever side; not the lock for capitals.
const HELD: u64 = FLAG_COMMAND | FLAG_OPTION | FLAG_CONTROL | 0x0002_0000;
/// What to tell macOS afterwards: how it was. Nothing when somebody holds one of them: theirs comes up with their own hand.
fn as_before(before: u64) -> Option<u64> {
    (before & HELD == 0).then_some(before)
}
/// macOS takes the ⌘ that a key of ours says of itself for one that is held down, and goes on believing it until the next ⌘, ⇧,
/// ⌃ or ⌥ of the real keyboard: every app that asks hears "⌘ is down", and the user's next click is one with ⌘. So it is told that they
/// are up again as soon as this goes, whatever happened in between.
struct LetGo(Option<u64>);
impl LetGo {
    fn after() -> Self {
        LetGo(as_before(unsafe { CGEventSourceFlagsState(HARDWARE_STATE) }))
    }
}
impl Drop for LetGo {
    fn drop(&mut self) {
        let Some(flags) = self.0 else { return };
        unsafe {
            let source = CGEventSourceCreate(PRIVATE_STATE);
            let event = CGEventCreate(source);
            if !event.is_null() {
                CGEventSetType(event, 12); // kCGEventFlagsChanged
                CGEventSetFlags(event, flags);
                CGEventPost(HID_TAP, event);
                CFRelease(event);
            }
            if !source.is_null() {
                CFRelease(source);
            }
        }
    }
}

fn post_command(code: u16) -> bool {
    post(code, FLAG_COMMAND | FLAG_LEFT_COMMAND, 8)
}

/// Press one key and let it go after `held` ms.
fn post(code: u16, flags: u64, held: u64) -> bool {
    let _up = (flags & HELD != 0).then(LetGo::after);
    unsafe {
        let source = CGEventSourceCreate(SESSION_STATE);
        if source.is_null() {
            return false;
        }
        // Do not swallow what the user types right after this.
        CGEventSourceSetLocalEventsSuppressionInterval(source, 0.0);
        let (down, up) = (key_event(source, code, true, flags), key_event(source, code, false, flags));
        let ok = !down.is_null() && !up.is_null();
        if ok {
            CGEventPost(HID_TAP, down);
            std::thread::sleep(Duration::from_millis(held));
            CGEventPost(HID_TAP, up);
        }
        for e in [down, up, source] {
            if !e.is_null() {
                CFRelease(e);
            }
        }
        ok
    }
}

fn enabled() -> bool {
    // Without the grant macOS drops posted events silently; osascript reports it as an error.
    unsafe { AXIsProcessTrusted() != 0 && !crate::diag::flag("keys-applescript.on") }
}

/// Press ⌘ + `ch` for whatever has the keyboard. False when nothing was sent.
pub fn command(ch: char) -> bool {
    enabled() && ask_main(ch).and_then(|m| m.code).map_or(false, post_command)
}

/// Press ⌘ + `ch` only when no window of ours would receive it. False when nothing was sent.
pub fn command_outside(ch: char) -> bool {
    enabled() && ask_main(ch).filter(|m| !m.we_have_keyboard).and_then(|m| m.code).map_or(false, post_command)
}

/// Press ⌘⌥← or ⌘⌥→, "back" and "forward" in Orca, only when no window of ours would receive it.
/// False when nothing was sent.
pub fn history_outside(back: bool) -> bool {
    let flags = FLAG_COMMAND | FLAG_LEFT_COMMAND | FLAG_OPTION | FLAG_LEFT_OPTION | FLAG_ARROW;
    enabled() && !we_have_keyboard() && post(if back { LEFT_ARROW } else { RIGHT_ARROW }, flags, 8)
}

/// Take the last `n` characters of what was typed in a terminal back, and paste. None when nothing
/// was pressed, so that the caller can go another way; false when `there` (asked again and again)
/// said that the terminal is no longer in front, and nothing was pasted.
///
/// Right arrow first: some terminals give the next key to the selection. Then ⌃E, the end of the
/// line in every shell and agent (the End key only scrolls the window of a Mac terminal). Never ⌃U,
/// which also takes what stood before the selected text, and never ⌃C, which ends the program.
pub fn replace_typed(n: usize, there: impl Fn() -> bool) -> Option<bool> {
    if !enabled() {
        return None;
    }
    let (end, paste) = (ask_main('e').filter(|m| !m.we_have_keyboard)?.code?, ask_main('v')?.code?);
    let pause = |ms| std::thread::sleep(Duration::from_millis(ms));
    if n > 0 {
        post(RIGHT_ARROW, 0, 8);
        pause(30);
        post(end, FLAG_CONTROL | FLAG_LEFT_CONTROL, 8);
        pause(50);
        for i in 0..n {
            if i % 40 == 0 && !there() {
                return Some(false);
            }
            post(BACKSPACE, 0, 1);
        }
        pause(80);
    }
    if !there() {
        return Some(false);
    }
    Some(post_command(paste))
}

/// A window of ours has the keyboard. True as well when the main thread does not say.
pub fn we_have_keyboard() -> bool {
    ask_main('v').map_or(true, |m| m.we_have_keyboard)
}

pub fn clipboard_count() -> isize {
    autoreleasepool(|| unsafe {
        let board: id = msg_send![class!(NSPasteboard), generalPasteboard];
        if board == nil {
            return 0;
        }
        msg_send![board, changeCount]
    })
}

/// Wait until the clipboard is no longer at `before`, at most `max`.
pub fn wait_clipboard(before: isize, max: Duration) {
    let end = Instant::now() + max;
    while clipboard_count() == before && Instant::now() < end {
        std::thread::sleep(Duration::from_millis(5));
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn keys_go_back_to_how_they_were() {
        assert_eq!((as_before(0), as_before(0x1_0000)), (Some(0), Some(0x1_0000)), "the lock for capitals stays on");
        for own in [FLAG_COMMAND, FLAG_COMMAND | FLAG_LEFT_COMMAND, 0x0002_0002, FLAG_CONTROL, FLAG_OPTION] {
            assert_eq!(as_before(own), None, "held by the user: theirs is left alone");
        }
    }
    /// Presses ⌘F15, which no app knows, in whatever is in front. `cargo test -- --ignored --nocapture nothing_stays_held`.
    #[test]
    #[ignore]
    fn nothing_stays_held() {
        let held = || { std::thread::sleep(Duration::from_millis(90)); unsafe { CGEventSourceFlagsState(HARDWARE_STATE) & HELD } };
        assert_eq!(held(), 0, "a key is held now, or one was left behind: press and let go of Command");
        assert!(post(113, FLAG_COMMAND | FLAG_LEFT_COMMAND, 8));
        assert_eq!(held(), 0);
    }
}
