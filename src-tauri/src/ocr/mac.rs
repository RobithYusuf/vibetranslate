use cocoa::base::{id, nil, BOOL, NO, YES};
use cocoa::foundation::{NSRect, NSString};
use objc::rc::autoreleasepool;
use objc::{class, msg_send, sel, sel_impl};

#[link(name = "CoreGraphics", kind = "framework")]
extern "C" {
    pub fn CGPreflightScreenCaptureAccess() -> bool;
    pub fn CGRequestScreenCaptureAccess() -> bool;
}
// Linked for their classes: VNImageRequestHandler and VNRecognizeTextRequest, CIImage,
// NLLanguageRecognizer.
#[link(name = "Vision", kind = "framework")]
extern "C" {}
#[link(name = "CoreImage", kind = "framework")]
extern "C" {}
#[link(name = "NaturalLanguage", kind = "framework")]
extern "C" {}

#[repr(C)]
#[derive(Clone, Copy)]
struct CGPoint {
    x: f64,
    y: f64,
}
extern "C" {
    fn CGEventCreate(source: *const std::ffi::c_void) -> *mut std::ffi::c_void;
    fn CGEventGetLocation(event: *mut std::ffi::c_void) -> CGPoint;
    fn CFRelease(cf: *const std::ffi::c_void);
    fn CGWindowListCopyWindowInfo(option: u32, relative_to: u32) -> id;
}

unsafe fn dict_f64(d: id, key: &str) -> Option<f64> {
    let k = NSString::alloc(nil).init_str(key);
    let v: id = msg_send![d, objectForKey: k];
    let _: () = msg_send![k, release];
    (v != nil).then(|| msg_send![v, doubleValue])
}

/// The id of the topmost ordinary window under the mouse pointer, not ours: what a one
/// press screenshot takes. Menus, the Dock and the menu bar (window levels 20 and up),
/// see-through and tiny windows are passed over.
pub(super) fn window_under_pointer() -> Option<u32> {
    autoreleasepool(|| unsafe {
        let ev = CGEventCreate(std::ptr::null());
        if ev.is_null() {
            return None;
        }
        // Global display coordinates, origin at the top left of the main display: the
        // same space as the windows' bounds.
        let at = CGEventGetLocation(ev);
        CFRelease(ev as *const _);
        // On screen only (1), without the desktop's own windows (16); front to back.
        let list = CGWindowListCopyWindowInfo(1 | 16, 0);
        if list == nil {
            return None;
        }
        let me = std::process::id() as f64;
        let n: usize = msg_send![list, count];
        let mut found = None;
        for i in 0..n {
            let w: id = msg_send![list, objectAtIndex: i];
            let layer = dict_f64(w, "kCGWindowLayer").unwrap_or(99.0);
            let alpha = dict_f64(w, "kCGWindowAlpha").unwrap_or(1.0);
            if layer >= 20.0 || alpha < 0.1 || dict_f64(w, "kCGWindowOwnerPID") == Some(me) {
                continue;
            }
            let k = NSString::alloc(nil).init_str("kCGWindowBounds");
            let b: id = msg_send![w, objectForKey: k];
            let _: () = msg_send![k, release];
            if b == nil {
                continue;
            }
            let (x, y) = (dict_f64(b, "X").unwrap_or(0.0), dict_f64(b, "Y").unwrap_or(0.0));
            let (bw, bh) = (dict_f64(b, "Width").unwrap_or(0.0), dict_f64(b, "Height").unwrap_or(0.0));
            if bw < 60.0 || bh < 30.0 {
                continue;
            }
            if at.x >= x && at.x < x + bw && at.y >= y && at.y < y + bh {
                found = dict_f64(w, "kCGWindowNumber").map(|v| v as u32);
                break;
            }
        }
        CFRelease(list as *const _);
        found
    })
}

#[repr(C)]
struct CGAffineTransform {
    a: f64,
    b: f64,
    c: f64,
    d: f64,
    tx: f64,
    ty: f64,
}

unsafe fn ns_to_string(s: id) -> Option<String> {
    if s == nil {
        return None;
    }
    let c: *const std::os::raw::c_char = msg_send![s, UTF8String];
    (!c.is_null()).then(|| std::ffi::CStr::from_ptr(c).to_string_lossy().into_owned())
}

/// NLLanguageRecognizer's best guess, kept only above 80 %, mapped to the app's codes. `among`: only
/// these are possible; then 60 % is enough.
pub fn dominant_language(text: &str, among: &[String]) -> String {
    if text.trim().chars().count() < 3 {
        return String::new();
    }
    autoreleasepool(|| unsafe {
        let rec: id = msg_send![class!(NLLanguageRecognizer), alloc];
        let rec: id = msg_send![rec, init];
        if rec == nil {
            return String::new();
        }
        if !among.is_empty() {
            let codes: Vec<id> = among
                .iter()
                .map(|c| NSString::alloc(nil).init_str(if c == "zh" { "zh-Hans" } else { c.as_str() }))
                .collect();
            let all: id = msg_send![class!(NSArray), arrayWithObjects: codes.as_ptr() count: codes.len()];
            let _: () = msg_send![rec, setLanguageConstraints: all];
            for c in codes {
                let _: () = msg_send![c, release];
            }
        }
        let ns = NSString::alloc(nil).init_str(text);
        let _: () = msg_send![rec, processString: ns];
        let _: () = msg_send![ns, release];
        let hyp: id = msg_send![rec, languageHypothesesWithMaximum: 1usize];
        let mut out = String::new();
        if hyp != nil {
            let keys: id = msg_send![hyp, allKeys];
            let n: usize = if keys != nil { msg_send![keys, count] } else { 0 };
            if n > 0 {
                let key: id = msg_send![keys, objectAtIndex: 0usize];
                let p: id = msg_send![hyp, objectForKey: key];
                let prob: f64 = if p != nil { msg_send![p, doubleValue] } else { 0.0 };
                if prob >= if among.is_empty() { 0.8 } else { 0.6 } {
                    if let Some(code) = ns_to_string(key) {
                        // BCP-47: "zh-Hans" -> "zh", "pt-BR" -> "pt"; "und" = unknown.
                        let base = code.split('-').next().unwrap_or("").to_string();
                        if base != "und" {
                            out = base;
                        }
                    }
                }
            }
        }
        let _: () = msg_send![rec, release];
        out
    })
}

#[cfg(test)]
#[test]
fn one_word_is_told_among_the_languages_in_use() {
    let two = ["id".to_string(), "en".to_string()];
    for (word, lang) in [("schedule", "en"), ("Stealth.", "en"), ("queue", "en"), ("besok", "id"), ("rapat", "id")] {
        assert_eq!(dominant_language(word, &two), lang, "{word}");
    }
}

extern "C" {
    fn kill(pid: i32, signal: i32) -> i32;
}

/// The selection that is open, as the process id of the system's tool.
pub(super) static SELECTING: std::sync::Mutex<Option<u32>> = std::sync::Mutex::new(None);

/// Run the system's screenshot tool, and end the one that is still open. A selection left
/// open (its crosshair is easily missed on a second display) kept the shortcut from doing
/// anything at all.
pub(super) fn run_alone(cmd: &mut std::process::Command) -> Result<std::process::ExitStatus, String> {
    let selecting = || SELECTING.lock().unwrap_or_else(|e| e.into_inner());
    let mut child = {
        let mut open = selecting();
        if let Some(old) = open.take() {
            // Still running: it is taken out below in the same step that sees it end.
            unsafe { kill(old as i32, 15) }; // SIGTERM
        }
        let child = cmd.spawn().map_err(|e| format!("screencapture: {e}"))?;
        *open = Some(child.id());
        child
    };
    loop {
        {
            let mut open = selecting();
            // Looked at under the lock, so that no other call ends a process that is gone.
            if let Some(status) = child.try_wait().map_err(|e| format!("screencapture: {e}"))? {
                if *open == Some(child.id()) {
                    *open = None;
                }
                return Ok(status);
            }
        }
        std::thread::sleep(std::time::Duration::from_millis(20));
    }
}

pub fn capture_and_read(
    keep: Option<std::path::PathBuf>,
    preview: Option<std::path::PathBuf>,
    one_press: bool,
    taken: impl Fn(bool),
) -> Result<Option<super::Shot>, String> {
    unsafe {
        if !CGPreflightScreenCaptureAccess() {
            // Switched on while the app runs: nothing to allow any more.
            if super::switched_on() {
                return Err("permission: open again".into());
            }
            // Shows the system prompt the first time; later it only lists the app in
            // System Settings › Privacy & Security › Screen Recording.
            CGRequestScreenCaptureAccess();
            return Err("permission".into());
        }
    }
    let ms = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_millis())
        .unwrap_or(0);
    let path = std::env::temp_dir().join(format!("vt-shot-{}-{}.png", std::process::id(), ms));
    // One press: -l <id> takes that window as it is, even partly covered. Otherwise -i,
    // the interactive region (Space toggles window mode). -x no shutter sound, -o no
    // window shadow.
    let window = if one_press { window_under_pointer() } else { None };
    let started = std::time::Instant::now();
    let mut cmd = std::process::Command::new("/usr/sbin/screencapture");
    match window {
        Some(id) => {
            taken(false); // only that window is in the picture, so nothing of ours can be
            cmd.args(["-x", "-o"]).arg(format!("-l{id}"))
        }
        None => cmd.args(["-i", "-x", "-o"]),
    };
    let status = run_alone(cmd.arg(&path))?;
    if !status.success() || !path.exists() {
        let _ = std::fs::remove_file(&path);
        if window.is_some() {
            return Err("the window could not be captured".into());
        }
        crate::diag::log("screenshot", "nothing selected (Esc, or the shortcut again)");
        return Ok(None);
    }
    let took = started.elapsed().as_millis();
    // For the popup, which shows it while it is being read (it replaces the last one).
    let shown = preview.is_some_and(|p| {
        if let Some(dir) = p.parent() {
            let _ = std::fs::create_dir_all(dir);
        }
        std::fs::copy(&path, &p).is_ok()
    });
    if shown || window.is_none() {
        taken(shown);
    }
    let reading = std::time::Instant::now();
    let text = recognize(path.to_string_lossy().as_ref()).map(|(l, w, h)| super::assemble(l, w, h));
    let how = if window.is_some() { "window taken in" } else { "region chosen in" };
    crate::diag::log("screenshot", &format!("{how} {took}ms, read in {}ms", reading.elapsed().as_millis()));
    let found = matches!(&text, Ok(t) if !t.trim().is_empty());
    // A copy for the history entry, when history is on.
    let mut image = String::new();
    if let (true, Some(dir)) = (found, keep) {
        if std::fs::create_dir_all(&dir).is_ok() {
            let name = format!("shot-{ms}.png");
            if std::fs::copy(&path, dir.join(&name)).is_ok() {
                image = name;
            }
        }
    }
    let _ = std::fs::remove_file(&path);
    let text = text?;
    let lang = if found { super::detect_language(&text) } else { String::new() };
    Ok(Some(super::Shot {
        text: if found { text } else { String::new() },
        image,
        lang,
        preview: shown,
        mode: if window.is_some() { "window" } else { "region" }.into(),
    }))
}

/// Every piece of text Vision finds in the image at `path`, unordered, and the image's
/// size in pixels.
///
/// The image is read enlarged (2× up to ~2200 px, 1.5× up to ~3500 px): at screen size
/// Vision dropped words at the start of lines ("If you obtained" read "you obtained",
/// "unknown" read "known", flipping the meaning). Enlarged it read them, no slower.
pub(super) fn recognize(path: &str) -> Result<(Vec<super::Line>, f64, f64), String> {
    autoreleasepool(|| unsafe {
        let ns_path = NSString::alloc(nil).init_str(path);
        let url: id = msg_send![class!(NSURL), fileURLWithPath: ns_path];
        let _: () = msg_send![ns_path, release];
        if url == nil {
            return Err("bad path".into());
        }
        let image: id = msg_send![class!(CIImage), imageWithContentsOfURL: url];
        if image == nil {
            return Err("unreadable image".into());
        }
        let extent: NSRect = msg_send![image, extent];
        let (w, h) = (extent.size.width, extent.size.height);
        let long = w.max(h);
        let k = if long <= 2200.0 { 2.0 } else if long <= 3500.0 { 1.5 } else { 1.0 };
        let image: id = if k > 1.0 {
            let t = CGAffineTransform { a: k, b: 0.0, c: 0.0, d: k, tx: 0.0, ty: 0.0 };
            msg_send![image, imageByApplyingTransform: t]
        } else {
            image
        };
        let opts: id = msg_send![class!(NSDictionary), dictionary];
        let handler: id = msg_send![class!(VNImageRequestHandler), alloc];
        let handler: id = msg_send![handler, initWithCIImage: image options: opts];
        Ok((read(handler, &[])?, w, h))
    })
}

/// The number and the size of every window of these processes that can be seen, the topmost first.
pub fn windows_of(pids: &[i32]) -> Vec<(i64, (f64, f64))> {
    if pids.is_empty() {
        return vec![];
    }
    autoreleasepool(|| unsafe {
        let list = CGWindowListCopyWindowInfo(1 | 16, 0); // as in window_under_pointer
        if list == nil {
            return vec![];
        }
        let n: usize = msg_send![list, count];
        let mut all = vec![];
        for i in 0..n {
            let w: id = msg_send![list, objectAtIndex: i];
            let whose = dict_f64(w, "kCGWindowOwnerPID").unwrap_or(0.0) as i32;
            if !pids.contains(&whose) || dict_f64(w, "kCGWindowLayer").unwrap_or(99.0) >= 20.0 || dict_f64(w, "kCGWindowAlpha").unwrap_or(1.0) < 0.1 {
                continue;
            }
            let k = NSString::alloc(nil).init_str("kCGWindowBounds");
            let b: id = msg_send![w, objectForKey: k];
            let _: () = msg_send![k, release];
            if b == nil {
                continue;
            }
            if let (Some(number), Some(bw), Some(bh)) = (dict_f64(w, "kCGWindowNumber"), dict_f64(b, "Width"), dict_f64(b, "Height")) {
                all.push((number as i64, (bw, bh)));
            }
        }
        CFRelease(list as *const _);
        all
    })
}

/// The text in a picture (a CGImage), read as these languages.
pub fn read_picture(image: id, languages: &[String]) -> Result<Vec<super::Line>, String> {
    autoreleasepool(|| unsafe {
        let opts: id = msg_send![class!(NSDictionary), dictionary];
        let handler: id = msg_send![class!(VNImageRequestHandler), alloc];
        let handler: id = msg_send![handler, initWithCGImage: image options: opts];
        read(handler, languages)
    })
}

/// What Vision calls our languages.
fn vision_names(code: &str) -> &'static [&'static str] {
    match code {
        "en" => &["en-US"],
        "id" => &["id-ID"],
        "ja" => &["ja-JP"],
        "ko" => &["ko-KR"],
        "zh" => &["zh-Hans", "zh-Hant"],
        "es" => &["es-ES"],
        "pt" => &["pt-BR"],
        "fr" => &["fr-FR"],
        "de" => &["de-DE"],
        "ru" => &["ru-RU"],
        "ar" => &["ar-SA"],
        _ => &[],
    }
}

/// Lets go of the handler. Without languages Vision finds out by itself which it is.
unsafe fn read(handler: id, languages: &[String]) -> Result<Vec<super::Line>, String> {
    let req: id = msg_send![class!(VNRecognizeTextRequest), alloc];
    let req: id = msg_send![req, init];
    if handler == nil || req == nil {
        return Err("vision unavailable".into());
    }
    let _: () = msg_send![req, setRecognitionLevel: 0i64]; // accurate
    let _: () = msg_send![req, setUsesLanguageCorrection: YES];
    // macOS 13+: pick the script per image (Chinese, Japanese, Korean...). Earlier
    // systems read Latin scripts only.
    let can_detect: BOOL = msg_send![req, respondsToSelector: sel!(setAutomaticallyDetectsLanguage:)];
    // The other scripts first: with those Vision reads Latin letters too, and not the other way round.
    let mut names: Vec<&str> = languages.iter().flat_map(|l| vision_names(l)).copied().collect();
    names.sort_by_key(|n| !matches!(&n[..2], "ja" | "ko" | "zh" | "ru" | "ar"));
    let known: id = if names.is_empty() { nil } else { msg_send![req, supportedRecognitionLanguagesAndReturnError: std::ptr::null_mut::<id>()] };
    let wanted: id = msg_send![class!(NSMutableArray), array];
    for n in names {
        let n = NSString::alloc(nil).init_str(n);
        // One it does not know (Indonesian, before macOS 26) would end the reading.
        let knows: BOOL = if known == nil { NO } else { msg_send![known, containsObject: n] };
        if knows == YES {
            let _: () = msg_send![wanted, addObject: n];
        }
        let _: () = msg_send![n, release];
    }
    let chosen: usize = msg_send![wanted, count];
    if chosen > 0 {
        let _: () = msg_send![req, setRecognitionLanguages: wanted];
    } else if can_detect == YES {
        let _: () = msg_send![req, setAutomaticallyDetectsLanguage: YES];
    }
    let reqs: id = msg_send![class!(NSArray), arrayWithObject: req];
    let mut err: id = nil;
    let ok: BOOL = msg_send![handler, performRequests: reqs error: &mut err];
    let mut lines: Vec<super::Line> = Vec::new();
    if ok == YES {
        let results: id = msg_send![req, results];
        let n: usize = if results != nil { msg_send![results, count] } else { 0 };
        for i in 0..n {
            let obs: id = msg_send![results, objectAtIndex: i];
            let cands: id = msg_send![obs, topCandidates: 1usize];
            let best: id = if cands != nil { msg_send![cands, firstObject] } else { nil };
            if best == nil {
                continue;
            }
            let s: id = msg_send![best, string];
            if s == nil {
                continue;
            }
            let c: *const std::os::raw::c_char = msg_send![s, UTF8String];
            if c.is_null() {
                continue;
            }
            let text = std::ffi::CStr::from_ptr(c).to_string_lossy().into_owned();
            let conf: f32 = msg_send![best, confidence];
            // Normalised, origin bottom-left: turned to origin top-left here.
            let bb: NSRect = msg_send![obs, boundingBox];
            lines.push(super::Line {
                text,
                conf,
                x: bb.origin.x,
                y: 1.0 - bb.origin.y - bb.size.height,
                w: bb.size.width,
                h: bb.size.height,
            });
        }
    }
    let _: () = msg_send![req, release];
    let _: () = msg_send![handler, release];
    if ok != YES {
        return Err("recognition failed".into());
    }
    Ok(lines)
}
