use cocoa::base::{id, nil, BOOL, NO, YES};
use cocoa::foundation::{NSPoint, NSRect, NSSize};
use objc::{class, msg_send, sel, sel_impl};

#[repr(C)]
#[derive(Clone, Copy)]
struct NSEdgeInsets {
    top: f64,
    left: f64,
    bottom: f64,
    right: f64,
}

/// A display with a camera housing, in the top-left-origin point space window positions
/// use, plus the housing's size.
pub struct NotchScreen {
    pub x: f64,
    pub y: f64,
    pub w: f64,
    pub h: f64,
    pub notch_w: f64,
    pub notch_h: f64,
    /// Not a camera housing but a shape of our own.
    pub drawn: bool,
}

/// Width of the notch drawn on a display that has none, about a MacBook's.
const VIRTUAL_NOTCH_W: f64 = 180.0;
/// How far a drawn notch reaches below the menu bar.
const VIRTUAL_NOTCH_EXTRA: f64 = 8.0;

/// Every display with its notch (a drawn one where there is no camera notch), and the
/// primary display's height (for converting to AppKit's bottom-left coordinates). Main thread.
pub unsafe fn notch_screens() -> (Vec<NotchScreen>, f64) {
    let mut out = Vec::new();
    let screens: id = msg_send![class!(NSScreen), screens];
    if screens == nil {
        return (out, 0.0);
    }
    let n: usize = msg_send![screens, count];
    if n == 0 {
        return (out, 0.0);
    }
    let primary: id = msg_send![screens, objectAtIndex: 0usize];
    let pf: NSRect = msg_send![primary, frame];
    for i in 0..n {
        let s: id = msg_send![screens, objectAtIndex: i];
        // safeAreaInsets and the auxiliary areas are macOS 12+; this app supports 10.15,
        // where sending them would raise an exception.
        let has_insets: BOOL = msg_send![s, respondsToSelector: sel!(safeAreaInsets)];
        let has_aux: BOOL = msg_send![s, respondsToSelector: sel!(auxiliaryTopLeftArea)];
        if has_insets != YES || has_aux != YES {
            continue;
        }
        let f: NSRect = msg_send![s, frame];
        let y = pf.size.height - (f.origin.y + f.size.height);
        let insets: NSEdgeInsets = msg_send![s, safeAreaInsets];
        let left: NSRect = msg_send![s, auxiliaryTopLeftArea];
        let right: NSRect = msg_send![s, auxiliaryTopRightArea];
        let notch_w = f.size.width - left.size.width - right.size.width;
        if insets.top > 0.0 && notch_w > 0.0 && notch_w <= f.size.width / 2.0 {
            out.push(NotchScreen { x: f.origin.x, y, w: f.size.width, h: f.size.height, notch_w, notch_h: insets.top, drawn: false });
        } else {
            // No camera notch (an external monitor): draw one. Centred in the menu bar
            // and as tall as it, so "Notch" sits at the very top on every display instead
            // of falling back to the pill under the menu bar. The menu bar of a display
            // has nothing in its middle; its menus and icons stay clear on both sides.
            let vf: NSRect = msg_send![s, visibleFrame];
            let bar = (f.origin.y + f.size.height) - (vf.origin.y + vf.size.height);
            // A little deeper than the bar: exactly as tall, the content sat pressed against
            // the top edge of a large external display. A camera notch hangs below the
            // menu bar the same way.
            let bar = if bar >= 22.0 && bar <= 44.0 { bar } else { 24.0 };
            let notch_h = bar + VIRTUAL_NOTCH_EXTRA;
            out.push(NotchScreen { x: f.origin.x, y, w: f.size.width, h: f.size.height, notch_w: VIRTUAL_NOTCH_W, notch_h, drawn: true });
        }
    }
    (out, pf.size.height)
}

// Each window's own chrome (style mask, retained background colour), kept while it is in
// the notch, by window. Two windows can use the notch: the voice popup and the
// translating indicator.
static SAVED: std::sync::Mutex<Vec<(usize, u64, usize)>> = std::sync::Mutex::new(Vec::new());

pub unsafe fn set_frame_tl(ns: id, x: f64, y: f64, w: f64, h: f64, primary_h: f64) {
    let r = NSRect::new(NSPoint::new(x, primary_h - (y + h)), NSSize::new(w, h));
    let _: () = msg_send![ns, setFrame: r display: YES];
}

/// Back to its place, at the size it has. True when it was somewhere else.
pub unsafe fn hold(ns: id, x: f64, y: f64, primary_h: f64) -> bool {
    let f: NSRect = msg_send![ns, frame];
    let top = primary_h - (f.origin.y + f.size.height);
    let moved = (f.origin.x - x).abs() > 0.5 || (top - y).abs() > 0.5;
    if moved {
        set_frame_tl(ns, x, y, f.size.width, f.size.height, primary_h);
    }
    moved
}

unsafe fn style_layer(ns: id, radius: f64, bottom_only: bool) {
    let view: id = msg_send![ns, contentView];
    if view == nil {
        return;
    }
    let _: () = msg_send![view, setWantsLayer: YES];
    let layer: id = msg_send![view, layer];
    if layer == nil {
        return;
    }
    // CACornerMask is in the layer's own geometry: with flipped contents MinY is the top.
    let flipped: BOOL = msg_send![layer, contentsAreFlipped];
    let corners: u64 = if !bottom_only {
        1 | 2 | 4 | 8
    } else if flipped == YES {
        4 | 8
    } else {
        1 | 2
    };
    let _: () = msg_send![layer, setCornerRadius: radius];
    let _: () = msg_send![layer, setMaskedCorners: corners];
    let _: () = msg_send![layer, setMasksToBounds: YES];
}

/// Borderless, square top, rounded bottom, no shadow, at the given frame.
pub unsafe fn enter(ns: id, x: f64, y: f64, w: f64, h: f64, primary_h: f64) {
    let mut saved = SAVED.lock().unwrap_or_else(|e| e.into_inner());
    if !saved.iter().any(|s| s.0 == ns as usize) {
        let mask: u64 = msg_send![ns, styleMask];
        let bg: id = msg_send![ns, backgroundColor];
        let bg: id = if bg != nil { msg_send![bg, retain] } else { nil };
        saved.push((ns as usize, mask, bg as usize));
    }
    // Borderless, and still a panel that does not bring its app to the front (mac_panel.rs).
    let mask: u64 = msg_send![ns, styleMask];
    let _: () = msg_send![ns, setStyleMask: mask & crate::mac_panel::NONACTIVATING];
    let clear: id = msg_send![class!(NSColor), clearColor];
    let _: () = msg_send![ns, setBackgroundColor: clear];
    let _: () = msg_send![ns, setOpaque: NO];
    let _: () = msg_send![ns, setHasShadow: NO];
    let _: () = msg_send![ns, setLevel: 26i64];
    style_layer(ns, 12.0, true);
    set_frame_tl(ns, x, y, w, h, primary_h);
}

/// Back to the pill's own chrome and size (top-left kept; the caller re-centres it).
/// False when it was not in the notch.
pub unsafe fn leave(ns: id, pill: (f64, f64)) -> bool {
    leave_with_radius(ns, pill, 14.0)
}

pub unsafe fn leave_with_radius(ns: id, pill: (f64, f64), radius: f64) -> bool {
    let found = {
        let mut saved = SAVED.lock().unwrap_or_else(|e| e.into_inner());
        saved.iter().position(|s| s.0 == ns as usize).map(|i| saved.remove(i))
    };
    let Some((_, mask, bg)) = found else {
        return false;
    };
    let _: () = msg_send![ns, setStyleMask: mask];
    if bg != 0 {
        let _: () = msg_send![ns, setBackgroundColor: bg as id];
        let _: () = msg_send![bg as id, release];
    }
    let _: () = msg_send![ns, setHasShadow: YES];
    let _: () = msg_send![ns, setLevel: 25i64];
    style_layer(ns, radius, false);
    // Synchronously, here: a deferred resize would let the caller centre the pill using
    // the notch-wide frame it still had.
    let f: NSRect = msg_send![ns, frame];
    let top = f.origin.y + f.size.height;
    let r = NSRect::new(NSPoint::new(f.origin.x, top - pill.1), NSSize::new(pill.0, pill.1));
    let _: () = msg_send![ns, setFrame: r display: NO];
    true
}
