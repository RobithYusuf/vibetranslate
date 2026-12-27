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
