use cocoa::base::{id, nil, YES};
use cocoa::foundation::{NSPoint, NSRect, NSSize};
use objc::{class, msg_send, sel, sel_impl};

pub const IN_SECS: f64 = 0.34;
pub const OUT_SECS: f64 = 0.24;
/// Arrive: quick to start, long soft landing. Leave: eases at both ends. (It used to speed up
/// to the last frame, so most of the fade fell in the final few and it looked cut off.)
pub const IN_CURVE: Curve = (0.16, 1.0, 0.3, 1.0);
pub const OUT_CURVE: Curve = (0.4, 0.0, 0.4, 1.0);
pub const FADE_IN_SECS: f64 = 0.16;
pub const FADE_OUT_SECS: f64 = 0.2;
pub type Curve = (f32, f32, f32, f32);

/// Bumped by every show and hide: a hide that waited for its exit animation gives up if
/// a newer show or hide came in meanwhile, so it can never hide the NEXT session.
pub static GEN: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(0);
/// How the current popup came in, so it leaves the same way: (in the notch, at the
/// bottom of the screen). The notch is animated by the page itself (its shape opens out
/// of the camera housing over a transparent window); only the pill moves natively.
pub static SHAPE: std::sync::Mutex<(bool, bool)> = std::sync::Mutex::new((false, false));
/// It glides away, or is gone: that movement is not the user's (recording_moved).
pub static LEAVING: std::sync::atomic::AtomicBool = std::sync::atomic::AtomicBool::new(false);

/// Where the pill starts its entrance / ends its exit: a little toward its screen edge.
pub fn offset(frame: NSRect, from_below: bool) -> NSRect {
    let dy = if from_below { -12.0 } else { 12.0 }; // AppKit's y grows upwards
    NSRect::new(NSPoint::new(frame.origin.x, frame.origin.y + dy), NSSize::new(frame.size.width, frame.size.height))
}

/// Main thread. Moves the window (the pill keeps its size, so the page inside never has to
/// lay out again mid-move) along a cubic-bezier curve.
pub unsafe fn animate(ns: id, to: NSRect, alpha: f64, secs: f64, curve: Curve) {
    begin(secs, curve);
    let anim: id = msg_send![ns, animator];
    let _: () = msg_send![anim, setFrame: to display: YES];
    let _: () = msg_send![anim, setAlphaValue: alpha];
    let _: () = msg_send![class!(NSAnimationContext), endGrouping];
}

/// Main thread. Fades the window where it is.
pub unsafe fn fade(ns: id, alpha: f64, secs: f64) {
    begin(secs, (0.4, 0.0, 0.6, 1.0));
    let anim: id = msg_send![ns, animator];
    let _: () = msg_send![anim, setAlphaValue: alpha];
    let _: () = msg_send![class!(NSAnimationContext), endGrouping];
}

unsafe fn begin(secs: f64, curve: Curve) {
    let _: () = msg_send![class!(NSAnimationContext), beginGrouping];
    let ctx: id = msg_send![class!(NSAnimationContext), currentContext];
    let _: () = msg_send![ctx, setDuration: secs];
    let tf: id = match objc::runtime::Class::get("CAMediaTimingFunction") {
        Some(cls) => objc::Message::send_message(
            cls,
            objc::runtime::Sel::register("functionWithControlPoints::::"),
            (curve.0, curve.1, curve.2, curve.3),
        )
        .unwrap_or(nil),
        None => nil,
    };
    if tf != nil {
        let _: () = msg_send![ctx, setTimingFunction: tf];
    }
}
