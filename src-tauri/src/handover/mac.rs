//! The Mac's promise: a pasteboard item with a data provider instead of the data.

use super::{in_time, offered, taken, to_settle};
use cocoa::base::{id, nil};
use cocoa::foundation::NSString;
use objc::declare::ClassDecl;
use objc::rc::autoreleasepool;
use objc::runtime::{Class, Object, Protocol, Sel};
use objc::{class, msg_send, sel, sel_impl};
use std::sync::atomic::{AtomicIsize, Ordering};
use std::sync::OnceLock;

const TEXT: &str = "public.utf8-plain-text";
/// nspasteboard.org: "will be replaced within seconds"; clipboard managers leave it alone.
const TRANSIENT: &str = "org.nspasteboard.TransientType";

/// The clipboard's change count with our promise on it. Another count: somebody copied since.
static OURS: AtomicIsize = AtomicIsize::new(-1);

pub fn promise(app: &tauri::AppHandle, text: String) -> bool {
    on_main(app, move || unsafe { promise_on(general(), text) })
}

/// The same text again, as an ordinary one. Not when somebody copied since.
pub fn settle(app: &tauri::AppHandle, which: u64) {
    on_main(app, move || unsafe {
        settle_on(general(), which);
        true
    });
}

fn on_main(app: &tauri::AppHandle, f: impl FnOnce() -> bool + Send + 'static) -> bool {
    in_time(|job| app.run_on_main_thread(job).is_ok(), move || autoreleasepool(f))
}

/// The bundle of the app in front ("/Applications/Safari.app").
pub fn app_in_front() -> Option<std::path::PathBuf> {
    autoreleasepool(|| unsafe {
        let ws: id = msg_send![class!(NSWorkspace), sharedWorkspace];
        bundle_of(msg_send![ws, frontmostApplication])
    })
}

/// None for a bare program that has no bundle to name (seen on macOS 15; macOS 26 named one).
unsafe fn bundle_of(app: id) -> Option<std::path::PathBuf> {
    if app == nil {
        return None;
    }
    let url: id = msg_send![app, bundleURL];
    if url == nil {
        return None;
    }
    let path: id = msg_send![url, path];
    if path == nil {
        return None;
    }
    let c: *const std::os::raw::c_char = msg_send![path, UTF8String];
    (!c.is_null()).then(|| std::ffi::CStr::from_ptr(c).to_string_lossy().into_owned().into())
}

unsafe fn general() -> id {
    msg_send![class!(NSPasteboard), generalPasteboard]
}

unsafe fn ns(text: &str) -> id {
    let s: id = NSString::alloc(nil).init_str(text);
    msg_send![s, autorelease]
}

extern "C" fn provide(_: &Object, _: Sel, _board: id, item: id, kind: id) {
    if let Some(text) = taken() {
        unsafe {
            let _: bool = msg_send![item, setString: ns(&text) forType: kind];
        }
    }
}

/// The object macOS asks. One for the life of the app: a promise can outlast its paste.
fn provider() -> id {
    static PROVIDER: OnceLock<usize> = OnceLock::new();
    *PROVIDER.get_or_init(|| unsafe {
        let class: &Class = match ClassDecl::new("VTTextProvider", class!(NSObject)) {
            Some(mut decl) => {
                if let Some(p) = Protocol::get("NSPasteboardItemDataProvider") {
                    decl.add_protocol(p);
                }
                decl.add_method(sel!(pasteboard:item:provideDataForType:), provide as extern "C" fn(&Object, Sel, id, id, id));
                decl.register()
            }
            None => class!(VTTextProvider),
        };
        let object: id = msg_send![class, new];
        object as usize
    }) as id
}

/// Main thread. Put the text on `board` as a promise.
unsafe fn promise_on(board: id, text: String) -> bool {
    let item: id = msg_send![class!(NSPasteboardItem), new];
    let kinds: id = msg_send![class!(NSArray), arrayWithObject: ns(TEXT)];
    let promised: bool = msg_send![item, setDataProvider: provider() forTypes: kinds];
    let marked: bool = msg_send![item, setString: ns("") forType: ns(TRANSIENT)];
    let mut written = false;
    if promised && marked {
        let _: isize = msg_send![board, clearContents];
        let items: id = msg_send![class!(NSArray), arrayWithObject: item];
        written = msg_send![board, writeObjects: items];
    }
    let _: () = msg_send![item, release];
    OURS.store(msg_send![board, changeCount], Ordering::SeqCst);
    offered(written.then_some(text));
    written
}

/// Main thread.
unsafe fn settle_on(board: id, which: u64) {
    let Some(text) = to_settle(which) else { return };
    let count: isize = msg_send![board, changeCount];
    if count == OURS.load(Ordering::SeqCst) {
        let _: isize = msg_send![board, clearContents];
        let _: bool = msg_send![board, setString: ns(&text) forType: ns(TEXT)];
    }
}

#[cfg(test)]
mod tests {
    use super::super::{current, taken_within};
    use super::*;
    use std::time::Duration;

    unsafe fn read(board: id) -> Option<String> {
        let s: id = msg_send![board, stringForType: ns(TEXT)];
        (s != nil).then(|| std::ffi::CStr::from_ptr(NSString::UTF8String(s)).to_string_lossy().into_owned())
    }
    unsafe fn transient(board: id) -> bool {
        let types: id = msg_send![board, types];
        msg_send![types, containsObject: ns(TRANSIENT)]
    }

    fn now() -> u64 {
        current().unwrap()
    }

    /// Some of them have no bundle, and there may be no app in front at all.
    #[test]
    fn every_running_app_can_be_asked_for_its_bundle() {
        autoreleasepool(|| unsafe {
            assert_eq!(bundle_of(nil), None);
            let ws: id = msg_send![class!(NSWorkspace), sharedWorkspace];
            let all: id = msg_send![ws, runningApplications];
            let n: usize = msg_send![all, count];
            let named = (0..n).filter(|&i| bundle_of(msg_send![all, objectAtIndex: i]).is_some()).count();
            println!("{named} of {n} have one");
            assert!(named > 0);
        });
    }

    /// On a clipboard of its own, never the user's.
    #[test]
    fn knows_when_the_text_is_taken() {
        autoreleasepool(|| unsafe {
            let board: id = msg_send![class!(NSPasteboard), pasteboardWithUniqueName];
            assert!(promise_on(board, "halo, dunia — 你好".into()));
            assert!(transient(board));
            assert_eq!(taken_within(now(), Duration::from_millis(30)), Some(false), "looking at the kinds is not taking");
            assert_eq!(read(board).as_deref(), Some("halo, dunia — 你好"));
            assert_eq!(taken_within(now(), Duration::ZERO), Some(true));
            settle_on(board, now());
            assert!(!transient(board));
            assert_eq!(read(board).as_deref(), Some("halo, dunia — 你好"));

            // Never taken: the ordinary text all the same, and nothing left to wait for.
            assert!(promise_on(board, "kedua".into()));
            settle_on(board, now());
            assert_eq!(taken_within(now(), Duration::from_secs(5)), None);
            assert_eq!(read(board).as_deref(), Some("kedua"));

            // The thread of an older dictation leaves a newer one alone.
            let older = now();
            assert!(promise_on(board, "baru".into()));
            settle_on(board, older);
            assert!(transient(board));
            assert_eq!(taken_within(older, Duration::from_secs(5)), None);

            // Somebody copied something else meanwhile: that stays.
            assert!(promise_on(board, "ketiga".into()));
            let _: isize = msg_send![board, clearContents];
            let _: bool = msg_send![board, setString: ns("theirs") forType: ns(TEXT)];
            settle_on(board, now());
            assert_eq!(read(board).as_deref(), Some("theirs"));
            let _: () = msg_send![board, releaseGlobally];
        });
    }
}
