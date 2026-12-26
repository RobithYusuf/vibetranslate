//! A window that macOS also shows over another app's full screen film.
//!
//! An ordinary window built while the app has a Dock icon (Settings is open) is kept out of the
//! full screen desktops of other apps, whatever its level and collection behaviour. A panel that
//! does not activate its app is let in, always. tao only makes ordinary windows, and changing one
//! afterwards is too late: WebKit observes the window by then, which gives it a class of its own.
//! So tao's class hands out a panel from the start, when it is asked to (`built_as_panel`).
use cocoa::foundation::NSRect;
use objc::runtime::{
    class_addIvar, class_addMethod, method_getName, objc_allocateClassPair, objc_disposeClassPair, objc_registerClassPair, Class, Imp, Ivar, Method, Object, Sel, BOOL, NO,
};
use objc::{class, msg_send, sel, sel_impl};
use std::os::raw::c_char;
use std::sync::atomic::{AtomicBool, AtomicU32, Ordering::SeqCst};
use std::sync::OnceLock;

extern "C" {
    fn method_getTypeEncoding(method: *const Method) -> *const c_char;
    fn ivar_getTypeEncoding(ivar: *const Ivar) -> *const c_char;
    fn ivar_getName(ivar: *const Ivar) -> *const c_char;
}

pub const NONACTIVATING: u64 = 1 << 7; // NSWindowStyleMaskNonactivatingPanel
const NAME: &str = "VTPanel";

/// The next window tao makes is to be a panel.
static WANTED: AtomicBool = AtomicBool::new(false);
static PANEL: OnceLock<Option<&'static Class>> = OnceLock::new();
/// How often a mouse button went down on one of these panels, and what tao itself did with an event.
static TOUCHES: AtomicU32 = AtomicU32::new(0);
static SEND: OnceLock<Option<Imp>> = OnceLock::new();

/// None when our windows are ordinary ones, which do not count.
pub fn touches() -> Option<u32> {
    PANEL.get().copied().flatten().map(|_| TOUCHES.load(SeqCst))
}

/// Runs `build`, which makes one window, so that it is such a panel. When that cannot be done it is
/// an ordinary window, as before.
pub fn built_as_panel<T>(build: impl FnOnce() -> T) -> T {
    // Tao makes its class with its first window; Settings is there from the start.
    if let Some(tao) = Class::get("TaoWindow") {
        let panel = PANEL.get_or_init(|| unsafe { panel_like(tao).filter(|_| hand_out_from(tao)) });
        WANTED.store(panel.is_some(), SeqCst);
    }
    let built = build();
    WANTED.store(false, SeqCst);
    built
}

pub fn is_panel(ns: *mut Object) -> bool {
    !ns.is_null() && Class::get(NAME).is_some_and(|c| unsafe { let is: BOOL = msg_send![ns, isKindOfClass: c]; is != NO })
}

/// tao's window class once more, on top of NSPanel (which adds nothing to NSWindow in memory). None
/// when the two do not match.
unsafe fn panel_like(window: &'static Class) -> Option<&'static Class> {
    let above = window.superclass()?;
    let panel = class!(NSPanel);
    if above.name() != "NSWindow" || above.instance_size() != panel.instance_size() {
        return None;
    }
    let name = std::ffi::CString::new(NAME).ok()?;
    let made = objc_allocateClassPair(panel, name.as_ptr(), 0);
    if made.is_null() {
        return None;
    }
    for ivar in window.instance_variables().iter() {
        // tao has one, a Bool. Anything else is a tao we do not know.
        let kind = std::ffi::CStr::from_ptr(ivar_getTypeEncoding(*ivar)).to_bytes();
        if !matches!(kind, b"B" | b"c") || class_addIvar(made, ivar_getName(*ivar), 1, 0, ivar_getTypeEncoding(*ivar)) == NO {
            objc_disposeClassPair(made);
            return None;
        }
    }
    // Before those of tao, for the first one of a name stays.
    let send = sel!(sendEvent:);
    let sent: extern "C" fn(&Object, Sel, *mut Object) = send_event;
    SEND.get_or_init(|| window.instance_methods().iter().find(|m| method_getName(**m) == send).map(|m| m.implementation()));
    class_addMethod(made, send, std::mem::transmute::<_, Imp>(sent), method_getTypeEncoding(panel.instance_method(send)?));
    for method in window.instance_methods().iter() {
        class_addMethod(made, method_getName(*method), method.implementation(), method_getTypeEncoding(*method));
    }
    let born: extern "C" fn(&Object, Sel, NSRect, u64, u64, BOOL) -> *mut Object = init;
    let sel = sel!(initWithContentRect:styleMask:backing:defer:);
    let types = method_getTypeEncoding(panel.instance_method(sel)?);
    class_addMethod(made, sel, std::mem::transmute::<_, Imp>(born), types);
    objc_registerClassPair(made);
    Some(&*made)
}

/// Every event for the panel passes here first.
extern "C" fn send_event(this: &Object, sel: Sel, event: *mut Object) {
    const LEFT_DOWN: u64 = 1;
    const RIGHT_DOWN: u64 = 3;
    unsafe {
        let kind: u64 = msg_send![event, type];
        if kind == LEFT_DOWN || kind == RIGHT_DOWN {
            TOUCHES.fetch_add(1, SeqCst);
        }
        match SEND.get().copied().flatten() {
            Some(tao) => std::mem::transmute::<Imp, extern "C" fn(&Object, Sel, *mut Object)>(tao)(this, sel, event),
            None => msg_send![super(this, class!(NSPanel)), sendEvent: event],
        }
    }
}

extern "C" fn init(this: &Object, _: Sel, rect: NSRect, mask: u64, backing: u64, defer: BOOL) -> *mut Object {
    unsafe {
        let ns: *mut Object = msg_send![super(this, class!(NSPanel)), initWithContentRect: rect styleMask: mask | NONACTIVATING backing: backing defer: defer];
        if !ns.is_null() {
            // A panel goes away with its app by default.
            let _: () = msg_send![ns, setHidesOnDeactivate: NO];
        }
        ns
    }
}

/// From now on `[TaoWindow alloc]` gives a panel when one is wanted.
unsafe fn hand_out_from(tao: &'static Class) -> bool {
    let ours: extern "C" fn(&Class, Sel) -> *mut Object = alloc;
    class_addMethod(tao.metaclass() as *const Class as *mut Class, sel!(alloc), std::mem::transmute::<_, Imp>(ours), c"@@:".as_ptr()) != NO
}

extern "C" fn alloc(this: &Class, sel: Sel) -> *mut Object {
    unsafe {
        if WANTED.swap(false, SeqCst) {
            if let Some(Some(panel)) = PANEL.get() {
                return msg_send![*panel, alloc];
            }
        }
        // What NSWindow would have done with it.
        let usual = class!(NSWindow).metaclass().instance_method(sel).map(|m| m.implementation());
        match usual {
            Some(usual) => std::mem::transmute::<Imp, extern "C" fn(&Class, Sel) -> *mut Object>(usual)(this, sel),
            None => std::ptr::null_mut(),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use objc::declare::ClassDecl;

    extern "C" fn focusable(this: &Object, _: Sel) -> BOOL {
        unsafe { *this.get_ivar("focusable") }
    }

    #[test]
    fn a_class_like_the_one_of_tao_fits_on_a_panel() {
        unsafe {
            let mut like_tao = ClassDecl::new("VTTestWindow", class!(NSWindow)).unwrap();
            like_tao.add_ivar::<BOOL>("focusable");
            like_tao.add_method(sel!(canBecomeKeyWindow), focusable as extern "C" fn(&Object, Sel) -> BOOL);
            let window = like_tao.register();
            let panel = panel_like(window).expect("NSPanel no longer matches NSWindow");
            assert_eq!(panel.superclass().unwrap().name(), "NSPanel");
            assert!(panel.instance_variable("focusable").is_some());
            let imp = |c: &Class| c.instance_method(sel!(canBecomeKeyWindow)).unwrap().implementation() as usize;
            assert_eq!(imp(panel), imp(window));
        }
    }
}
