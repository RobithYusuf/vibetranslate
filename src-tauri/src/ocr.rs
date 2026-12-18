//! Screenshot → text: the user drags a region, the text in it is read on this device.
//!
//! macOS only for now. The region is picked with the system's own `screencapture -i` (the
//! same crosshair as ⌘⇧4, every display, Esc cancels), and read with Apple's Vision text
//! recognizer: offline, free, Latin scripts plus Chinese, Japanese and Korean on macOS 13+.
//! Nothing leaves the machine until the text is translated like any other selection.
//!
//! It needs the Screen Recording permission. Without it macOS hands screencapture only the
//! wallpaper, so the grant is checked first and requested (once) instead of reading nothing.

/// What a capture gave: the text read, and the image kept for the history entry (a bare
/// file name in the history images folder; empty when history is off).
#[derive(serde::Serialize)]
pub struct Shot {
    pub text: String,
    pub image: String,
}

/// Ok(None) = the user cancelled the selection. An empty text = the region held none.
/// Err("permission") = Screen Recording is not granted yet; macOS has been asked.
#[tauri::command]
pub async fn screenshot_text(app: tauri::AppHandle) -> Result<Option<Shot>, String> {
    #[cfg(target_os = "macos")]
    {
        let keep = crate::history::image_dir_if_enabled(&app);
        tauri::async_runtime::spawn_blocking(move || mac::capture_and_read(keep))
            .await
            .map_err(|e| e.to_string())?
    }
    #[cfg(not(target_os = "macos"))]
    {
        let _ = app;
        Err("unsupported".into())
    }
}

/// Whether Screen Recording is granted (always true off macOS: nothing to ask).
#[tauri::command]
pub fn screen_recording_status() -> bool {
    #[cfg(target_os = "macos")]
    unsafe {
        mac::CGPreflightScreenCaptureAccess()
    }
    #[cfg(not(target_os = "macos"))]
    true
}

/// Ask for Screen Recording now (Settings, when the feature is switched on), so the first
/// shortcut press just works. macOS shows its prompt once; later calls only report.
#[tauri::command]
pub fn request_screen_recording() -> bool {
    #[cfg(target_os = "macos")]
    unsafe {
        if mac::CGPreflightScreenCaptureAccess() {
            return true;
        }
        mac::CGRequestScreenCaptureAccess()
    }
    #[cfg(not(target_os = "macos"))]
    true
}

#[cfg(target_os = "macos")]
mod mac {
    use cocoa::base::{id, nil, BOOL, YES};
    use cocoa::foundation::{NSRect, NSString};
    use objc::rc::autoreleasepool;
    use objc::{class, msg_send, sel, sel_impl};

    #[link(name = "CoreGraphics", kind = "framework")]
    extern "C" {
        pub fn CGPreflightScreenCaptureAccess() -> bool;
        pub fn CGRequestScreenCaptureAccess() -> bool;
    }
    // Linked for its classes (VNImageRequestHandler, VNRecognizeTextRequest).
    #[link(name = "Vision", kind = "framework")]
    extern "C" {}

    pub fn capture_and_read(keep: Option<std::path::PathBuf>) -> Result<Option<super::Shot>, String> {
        unsafe {
            if !CGPreflightScreenCaptureAccess() {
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
        // -i interactive region (Space toggles window mode), -x no shutter sound,
        // -o no window shadow in window mode.
        let status = std::process::Command::new("/usr/sbin/screencapture")
            .args(["-i", "-x", "-o"])
            .arg(&path)
            .status()
            .map_err(|e| format!("screencapture: {e}"))?;
        if !status.success() || !path.exists() {
            let _ = std::fs::remove_file(&path);
            return Ok(None); // Esc
        }
        let text = recognize(path.to_string_lossy().as_ref());
        // Keep the crop for the history entry (moved, not copied); otherwise it goes.
        let mut image = String::new();
        if let (Ok(t), Some(dir)) = (&text, keep) {
            if !t.trim().is_empty() && std::fs::create_dir_all(&dir).is_ok() {
                let name = format!("shot-{ms}.png");
                let dest = dir.join(&name);
                if std::fs::rename(&path, &dest).is_ok() || std::fs::copy(&path, &dest).is_ok() {
                    image = name;
                }
            }
        }
        let _ = std::fs::remove_file(&path);
        let text = text?;
        Ok(Some(super::Shot { text: if text.trim().is_empty() { String::new() } else { text }, image }))
    }

    /// Text in the image at `path`, line by line, top to bottom.
    fn recognize(path: &str) -> Result<String, String> {
        autoreleasepool(|| unsafe {
            let ns_path = NSString::alloc(nil).init_str(path);
            let url: id = msg_send![class!(NSURL), fileURLWithPath: ns_path];
            let _: () = msg_send![ns_path, release];
            if url == nil {
                return Err("bad path".into());
            }
            let opts: id = msg_send![class!(NSDictionary), dictionary];
            let handler: id = msg_send![class!(VNImageRequestHandler), alloc];
            let handler: id = msg_send![handler, initWithURL: url options: opts];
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
            if can_detect == YES {
                let _: () = msg_send![req, setAutomaticallyDetectsLanguage: YES];
            }
            let reqs: id = msg_send![class!(NSArray), arrayWithObject: req];
            let mut err: id = nil;
            let ok: BOOL = msg_send![handler, performRequests: reqs error: &mut err];
            let mut lines: Vec<(f64, f64, String)> = Vec::new();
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
                    // Normalised, origin bottom-left: higher y = nearer the top.
                    let bb: NSRect = msg_send![obs, boundingBox];
                    lines.push((bb.origin.y + bb.size.height, bb.origin.x, text));
                }
            }
            let _: () = msg_send![req, release];
            let _: () = msg_send![handler, release];
            if ok != YES {
                return Err("recognition failed".into());
            }
            // Top to bottom; within one line (tops within ~1% of the image), left to right.
            lines.sort_by(|a, b| {
                if (a.0 - b.0).abs() < 0.01 {
                    a.1.partial_cmp(&b.1).unwrap_or(std::cmp::Ordering::Equal)
                } else {
                    b.0.partial_cmp(&a.0).unwrap_or(std::cmp::Ordering::Equal)
                }
            });
            Ok(lines.into_iter().map(|l| l.2).collect::<Vec<_>>().join("\n"))
        })
    }
}

/// System Settings at Privacy & Security › Screen Recording.
#[tauri::command]
pub async fn open_screen_recording_settings() -> Result<(), String> {
    #[cfg(target_os = "macos")]
    {
        let mut child = std::process::Command::new("open")
            .arg("x-apple.systempreferences:com.apple.preference.security?Privacy_ScreenCapture")
            .spawn()
            .map_err(|e| e.to_string())?;
        std::thread::spawn(move || {
            let _ = child.wait();
        });
    }
    Ok(())
}
