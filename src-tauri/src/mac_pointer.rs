//! The hand over the buttons of our small windows.
//!
//! WebKit changes the pointer only in the window that has the keyboard, and tells its page nothing of
//! the mouse in any other. The subtitle box, the pill and the "translating" bar leave the keyboard with
//! the film or the text field on purpose. So here macOS tells us where the mouse is over such a window,
//! the page says whether a button is there (useHandCursor.ts), and the pointer is changed from here.
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Mutex, OnceLock};
use std::time::Duration;

use cocoa::base::{id, nil, BOOL, NO};
use cocoa::foundation::{NSPoint, NSRect, NSSize};
use objc::declare::ClassDecl;
use objc::runtime::{Class, Object, Sel};
use objc::{class, msg_send, sel, sel_impl};
use tauri::{AppHandle, Emitter, Manager, WebviewWindow};

static APP: OnceLock<AppHandle> = OnceLock::new();
/// One for each window by name; a tracking area does not keep its own.
static WATCHERS: Mutex<Vec<(String, usize)>> = Mutex::new(Vec::new());
/// Every change of the pointer ends the watch over the one before.
static TURN: AtomicU64 = AtomicU64::new(0);

/// Tell this window's page where the mouse is over it ("pointer-at", or null once it has left).
pub fn watch(window: &WebviewWindow) {
    let _ = APP.set(window.app_handle().clone());
    let label = window.label().to_string();
    let _ = window.with_webview(move |wv| unsafe {
        let Ok(mut all) = WATCHERS.lock() else { return };
        let at = all.iter().position(|(l, _)| *l == label).unwrap_or_else(|| {
            let watcher: id = msg_send![class(), new];
            (*watcher).set_ivar("which", all.len());
            all.push((label, watcher as usize));
            all.len() - 1
        });
        let page = wv.inner() as id;
        let nowhere = NSRect::new(NSPoint::new(0.0, 0.0), NSSize::new(0.0, 0.0));
        let options: u64 = 0x01 | 0x02 | 0x80 | 0x200; // entered and left, moved, whatever app is in front, all of the view
        let area: id = msg_send![class!(NSTrackingArea), alloc];
        let area: id = msg_send![area, initWithRect: nowhere options: options owner: all[at].1 as id userInfo: nil];
        let _: () = msg_send![page, addTrackingArea: area];
        let _: () = msg_send![area, release];
    });
}

fn class() -> &'static Class {
    static CLASS: OnceLock<&'static Class> = OnceLock::new();
    CLASS.get_or_init(|| {
        let mut c = ClassDecl::new("VTPointerWatcher", class!(NSObject)).expect("made once");
        c.add_ivar::<usize>("which");
        unsafe {
            c.add_method(sel!(mouseMoved:), moved as extern "C" fn(&Object, Sel, id));
            c.add_method(sel!(mouseEntered:), moved as extern "C" fn(&Object, Sel, id));
            c.add_method(sel!(mouseExited:), left as extern "C" fn(&Object, Sel, id));
        }
        c.register()
    })
}

extern "C" fn moved(this: &Object, _: Sel, event: id) {
    unsafe {
        let window: id = msg_send![event, window];
        let at: NSPoint = msg_send![event, locationInWindow];
        tell(this, in_page(window, at));
    }
}

extern "C" fn left(this: &Object, _: Sel, _event: id) {
    tell(this, None);
}

fn tell(watcher: &Object, at: Option<(f64, f64)>) {
    let which: usize = unsafe { *watcher.get_ivar("which") };
    let label = WATCHERS.lock().ok().and_then(|all| all.get(which).map(|(l, _)| l.clone()));
    if let (Some(app), Some(label)) = (APP.get(), label) {
        let _ = app.emit_to(&label, "pointer-at", at);
    }
}

/// AppKit counts from the bottom, a page from the top. None when it is not in the window.
unsafe fn in_page(window: id, at: NSPoint) -> Option<(f64, f64)> {
    if window == nil {
        return None;
    }
    let content: id = msg_send![window, contentView];
    let size: NSRect = msg_send![content, bounds];
    let (w, h) = (size.size.width, size.size.height);
    (at.x >= 0.0 && at.y >= 0.0 && at.x < w && at.y < h).then_some((at.x, h - at.y))
}

#[derive(Clone, Copy, PartialEq)]
pub enum Shape {
    Arrow,
    Hand,
    /// Where the window can be taken and moved.
    Open,
    /// Over the left and right edge of what can be made wider.
    Sides,
    /// Over its corners: from the lower left to the upper right, and the other way.
    Rising,
    Falling,
}

/// The page says that there is a button or an edge under the mouse, or not any more.
pub fn shape(window: &WebviewWindow, shape: Shape) {
    let turn = TURN.fetch_add(1, Ordering::SeqCst) + 1;
    let (app, label) = (window.app_handle().clone(), window.label().to_string());
    let _ = app.run_on_main_thread(move || show(shape));
    if shape == Shape::Arrow {
        return;
    }
    // The window may close under the mouse, or the button go: nobody says so then, and the hand
    // would stay on the screen, over the app behind.
    std::thread::spawn(move || loop {
        std::thread::sleep(Duration::from_millis(200));
        if TURN.load(Ordering::SeqCst) != turn {
            return;
        }
        let (tell, name) = (app.clone(), label.clone());
        let _ = app.run_on_main_thread(move || {
            let at = tell.get_webview_window(&name).and_then(|w| w.ns_window().ok()).and_then(|ns| unsafe {
                let ns = ns as id;
                let visible: BOOL = msg_send![ns, isVisible];
                let at: NSPoint = msg_send![ns, mouseLocationOutsideOfEventStream];
                (visible != NO).then(|| in_page(ns, at)).flatten()
            });
            if TURN.load(Ordering::SeqCst) != turn {
                return;
            }
            // An edge that is being dragged may be a little behind the mouse.
            let dragged: u64 = unsafe { msg_send![class!(NSEvent), pressedMouseButtons] };
            if at.is_none() && dragged & 1 == 1 {
                return;
            }
            if at.is_none() {
                TURN.fetch_add(1, Ordering::SeqCst);
                show(Shape::Arrow);
            } else {
                // After the window was moved macOS shows its arrow again, and the page knows of no change.
                show(shape);
            }
            let _ = tell.emit_to(&name, "pointer-at", at);
        });
    });
}

/// An app that is not in front may only change the pointer when it says so to the window server
/// first (there is no public way). It is said for as long as the hand is there.
fn show(shape: Shape) {
    let allow = |yes: bool| unsafe {
        type Main = unsafe extern "C" fn() -> i32;
        type Set = unsafe extern "C" fn(i32, i32, id, id) -> i32;
        extern "C" {
            fn dlsym(from: *mut std::ffi::c_void, name: *const std::ffi::c_char) -> *mut std::ffi::c_void;
        }
        const ANYWHERE: *mut std::ffi::c_void = -2isize as *mut std::ffi::c_void; // RTLD_DEFAULT
        let (main, set) = (dlsym(ANYWHERE, c"CGSMainConnectionID".as_ptr()), dlsym(ANYWHERE, c"CGSSetConnectionProperty".as_ptr()));
        if main.is_null() || set.is_null() {
            return;
        }
        let ours = std::mem::transmute::<*mut std::ffi::c_void, Main>(main)();
        let key: id = msg_send![class!(NSString), stringWithUTF8String: c"SetsCursorInBackground".as_ptr()];
        let value: id = msg_send![class!(NSNumber), numberWithBool: yes as BOOL];
        std::mem::transmute::<*mut std::ffi::c_void, Set>(set)(ours, ours, key, value);
    };
    allow(true);
    unsafe {
        // Since macOS 15 the arrows of a corner can be had; before, those of the sides do.
        let corner = |position: u64| -> id {
            let known: BOOL = msg_send![class!(NSCursor), respondsToSelector: sel!(frameResizeCursorFromPosition:inDirections:)];
            if known == NO { msg_send![class!(NSCursor), resizeLeftRightCursor] } else { msg_send![class!(NSCursor), frameResizeCursorFromPosition: position inDirections: 3u64] }
        };
        let cursor: id = match shape {
            Shape::Arrow => msg_send![class!(NSCursor), arrowCursor],
            Shape::Hand => msg_send![class!(NSCursor), pointingHandCursor],
            Shape::Open => msg_send![class!(NSCursor), openHandCursor],
            Shape::Sides => msg_send![class!(NSCursor), resizeLeftRightCursor],
            Shape::Rising => corner(1 | 8),  // top, right
            Shape::Falling => corner(1 | 2), // top, left
        };
        let _: () = msg_send![cursor, set];
    }
    if shape == Shape::Arrow {
        allow(false);
    }
}
