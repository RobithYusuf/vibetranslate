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
