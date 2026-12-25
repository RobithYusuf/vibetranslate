//! The words in the picture of a film's window. Many films bring a subtitle, and it is there when a
//! sentence begins, not when it was said. Which of the words are the subtitle is found out by the page
//! (src/utils/shownSubtitle.ts).
//!
//! Only while the subtitles are on, only the one window that plays, read on this computer by the
//! system's own text reader. No picture is kept, and what was read never goes into the log.
use crate::ocr::Line;
use serde::Serialize;

#[derive(Serialize)]
pub struct Read {
    text: String,
    /// In parts of the window, from its top left corner.
    x: f64,
    y: f64,
    w: f64,
    h: f64,
}

#[derive(Serialize, Default)]
pub struct Look {
    /// The window that was read, to be asked for the next time; none: no film can be seen.
    window: Option<i64>,
    lines: Vec<Read>,
}

/// Look once. `window`: the one of the last time. `stay`: its subtitle is followed, so it is that one
/// as long as it is there; else the one in front, for the film may be opened only now. `only`: the app
/// that is listened to. `part`: from where in its height, and how much of it. `languages`: the app's codes.
#[tauri::command]
pub async fn film_lines(only: Option<String>, window: Option<i64>, stay: bool, part: (f64, f64), languages: Vec<String>) -> Result<Look, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let from = part.0.clamp(0.0, 0.95);
        let part = (from, part.1.clamp(0.05, 1.0 - from));
        let Some((window, lines)) = imp::look(only.as_deref(), window, stay, part, &languages)? else { return Ok(Look::default()) };
        let lines = lines.into_iter().filter(|l| l.conf >= 0.3 && !l.text.trim().is_empty());
        Ok(Look { window: Some(window), lines: lines.map(|l| Read { text: l.text, x: l.x, y: part.0 + l.y * part.1, w: l.w, h: l.h * part.1 }).collect() })
    })
    .await
    .map_err(|e| e.to_string())?
}

/// Once it stayed with whatever was in front when the first word was heard: the film opened after that
/// was never read.
#[cfg_attr(not(any(target_os = "macos", target_os = "windows")), allow(dead_code))]
fn which<T>(stay: bool, last: Option<T>, front: Option<T>) -> Option<T> {
    if stay { last.or(front) } else { front.or(last) }
}

/// A window smaller than this is no film.
const LEAST: (f64, f64) = (400.0, 220.0);

#[cfg(target_os = "macos")]
mod imp {
    use super::{Line, LEAST};
    use cocoa::base::{id, nil, NO, YES};
    use cocoa::foundation::{NSPoint, NSRect, NSSize};
    use objc::rc::autoreleasepool;
    use objc::{class, msg_send, sel, sel_impl};
    use std::sync::{mpsc, Mutex};
    use std::time::{Duration, Instant};

    extern "C" {
        fn CGImageRelease(image: id);
        fn dlopen(path: *const std::ffi::c_char, how: i32) -> *mut std::ffi::c_void;
    }

    /// Loaded when it is needed and not with the app, which also starts on a macOS without it. What we
    /// use of it is there since macOS 14; the subtitles themselves need 14.2.
    fn there() -> bool {
        static LOADED: std::sync::Once = std::sync::Once::new();
        LOADED.call_once(|| unsafe {
            dlopen(c"/System/Library/Frameworks/ScreenCaptureKit.framework/ScreenCaptureKit".as_ptr(), 1);
        });
        objc::runtime::Class::get("SCScreenshotManager").is_some()
    }

    const PATIENCE: Duration = Duration::from_secs(3);

    /// A window that is being read: its number, its size, and what ScreenCaptureKit needs to take it.
    struct Taken {
        window: i64,
        size: (f64, f64),
        filter: usize,
    }

    impl Drop for Taken {
        fn drop(&mut self) {
            let _: () = unsafe { msg_send![self.filter as id, release] };
        }
    }

    static TAKEN: Mutex<Option<Taken>> = Mutex::new(None);

    /// The processes of the apps that play. Asked again every two seconds: that is not cheap.
    fn players(only: Option<&str>) -> Vec<i32> {
        static LAST: Mutex<Option<(Instant, Option<String>, Vec<i32>)>> = Mutex::new(None);
        let mut last = LAST.lock().unwrap_or_else(|e| e.into_inner());
        if let Some((at, of, pids)) = last.as_ref() {
            if at.elapsed() < Duration::from_secs(2) && of.as_deref() == only {
                return pids.clone();
            }
        }
        let playing: Vec<String> = match only {
            Some(app) => vec![app.to_string()],
            None => crate::computer_sound::players().into_iter().filter(|p| p.playing).map(|p| p.id).collect(),
        };
        let pids: Vec<i32> = crate::quiet_apps::running().into_iter().filter(|(_, _, app)| playing.contains(&app.id)).map(|(pid, _, _)| pid).collect();
        *last = Some((Instant::now(), only.map(str::to_string), pids.clone()));
        pids
    }

    pub fn look(only: Option<&str>, window: Option<i64>, stay: bool, part: (f64, f64), languages: &[String]) -> Result<Option<(i64, Vec<Line>)>, String> {
        look_at(&players(only), window, stay, part, languages)
    }

    pub fn look_at(pids: &[i32], window: Option<i64>, stay: bool, part: (f64, f64), languages: &[String]) -> Result<Option<(i64, Vec<Line>)>, String> {
        // Never the question of macOS from here: that comes when the user switches this on.
        if !crate::ocr::screen_recording_status() || !there() {
            return Err("not allowed".into());
        }
        let all = crate::ocr::windows_of(pids);
        let big = |s: (f64, f64)| s.0 >= LEAST.0 && s.1 >= LEAST.1;
        let found = super::which(stay, all.iter().find(|w| Some(w.0) == window), all.iter().find(|w| big(w.1)));
        let Some(&(window, size)) = found else { return Ok(None) };
        autoreleasepool(|| unsafe {
            let mut taken = TAKEN.lock().unwrap_or_else(|e| e.into_inner());
            if !taken.as_ref().is_some_and(|t| t.window == window && t.size == size) {
                *taken = filter(window)?.map(|filter| Taken { window, size, filter });
            }
            let Some(t) = taken.as_ref() else { return Ok(None) };
            let image = match picture(t.filter as id, size, part) {
                Ok(i) => i,
                Err(e) => {
                    *taken = None; // it may be another window by now
                    return Err(e);
                }
            };
            let lines = crate::ocr::read_picture(image, languages);
            CGImageRelease(image);
            Ok(Some((window, lines?)))
        })
    }

    /// Hand the answer of a completion handler to the one who waits for it. The object is kept for them.
    unsafe fn wait(keep: unsafe fn(id) -> id, ask: impl FnOnce(&block::Block<(id, id), ()>)) -> Result<id, String> {
        let (tx, rx) = mpsc::channel::<usize>();
        let done = block::ConcreteBlock::new(move |found: id, _error: id| {
            let kept = if found == nil { nil } else { unsafe { keep(found) } };
            if tx.send(kept as usize).is_err() && kept != nil {
                // Nobody waits any more: better a picture lost than one freed twice.
            }
        });
        let done = done.copy();
        ask(&done);
        match rx.recv_timeout(PATIENCE) {
            Ok(0) => Err("the window could not be taken".into()),
            Ok(found) => Ok(found as id),
            Err(_) => Err("the window did not come".into()),
        }
    }

    unsafe fn retained(o: id) -> id {
        msg_send![o, retain]
    }

    unsafe fn retained_image(o: id) -> id {
        extern "C" {
            fn CGImageRetain(image: id) -> id;
        }
        CGImageRetain(o)
    }

    /// Only this window, whatever lies over it: our own subtitles are never in the picture.
    unsafe fn filter(window: i64) -> Result<Option<usize>, String> {
        let all = wait(retained, |done| {
            let _: () = msg_send![class!(SCShareableContent), getShareableContentExcludingDesktopWindows: YES onScreenWindowsOnly: YES completionHandler: done];
        })?;
        let windows: id = msg_send![all, windows];
        let n: usize = msg_send![windows, count];
        let mut made = None;
        for i in 0..n {
            let w: id = msg_send![windows, objectAtIndex: i];
            let number: u32 = msg_send![w, windowID];
            if number as i64 == window {
                let f: id = msg_send![class!(SCContentFilter), alloc];
                let f: id = msg_send![f, initWithDesktopIndependentWindow: w];
                made = (f != nil).then_some(f as usize);
                break;
            }
        }
        let _: () = msg_send![all, release];
        Ok(made)
    }

    unsafe fn picture(filter: id, (w, h): (f64, f64), part: (f64, f64)) -> Result<id, String> {
        let how: id = msg_send![class!(SCStreamConfiguration), new];
        // Letters twice as large are read without a mistake; more than this only takes longer.
        let k = (2400.0 / w).clamp(1.0, 2.0);
        let _: () = msg_send![how, setSourceRect: NSRect::new(NSPoint::new(0.0, h * part.0), NSSize::new(w, h * part.1))];
        let _: () = msg_send![how, setWidth: (w * k) as usize];
        let _: () = msg_send![how, setHeight: ((h * part.1 * k) as usize).max(1)];
        // Without this a screen that is no Retina one leaves it as it is, in a corner of an empty picture:
        // the text is then looked for where it does not stand.
        let _: () = msg_send![how, setScalesToFit: YES];
        let _: () = msg_send![how, setShowsCursor: NO];
        let image = wait(retained_image, |done| {
            let _: () = msg_send![class!(SCScreenshotManager), captureImageWithFilter: filter configuration: how completionHandler: done];
        });
        let _: () = msg_send![how, release];
        image
    }
}

#[cfg(target_os = "windows")]
mod imp {
    use super::{Line, LEAST};

    /// Windows does not tell which app plays: it is the window in front.
    pub fn look(_only: Option<&str>, window: Option<i64>, stay: bool, part: (f64, f64), languages: &[String]) -> Result<Option<(i64, Vec<Line>)>, String> {
        let (last, front) = crate::ocr::film_windows(window, LEAST);
        let Some(window) = super::which(stay, last, front) else { return Ok(None) };
        Ok(Some((window, crate::ocr::read_window(window, part, languages)?)))
    }
}

#[cfg(not(any(target_os = "macos", target_os = "windows")))]
mod imp {
    use super::Line;
    pub fn look(_only: Option<&str>, _window: Option<i64>, _stay: bool, _part: (f64, f64), _languages: &[String]) -> Result<Option<(i64, Vec<Line>)>, String> {
        let _ = super::LEAST;
        Ok(None)
    }
}

#[cfg(test)]
mod which_window {
    use super::which;

    #[test]
    fn the_film_opened_later_is_found_and_then_kept() {
        assert_eq!(which(false, Some("chat"), Some("film")), Some("film"), "looked for: the one in front");
        assert_eq!(which(true, Some("film"), Some("chat")), Some("film"), "followed: whatever comes in front of it");
        assert_eq!(which(false, Some("film"), None), Some("film"), "a window of ours is in front");
        assert_eq!(which(true, None, Some("chat")), Some("chat"), "closed");
    }
}

#[cfg(all(test, target_os = "macos"))]
mod tests {
    /// Reads the window of one process some times, as the page does: FILM_PID=<our own test browser>
    /// cargo test --bin vibetranslate reads_a_window -- --ignored --nocapture
    #[test]
    #[ignore]
    fn reads_a_window() {
        // Without an app of its own a test is not known to the window server.
        let _: cocoa::base::id = unsafe { cocoa::appkit::NSApplication::sharedApplication(cocoa::base::nil) };
        let pid: i32 = std::env::var("FILM_PID").unwrap().parse().unwrap();
        let languages = ["id".to_string(), "en".to_string()];
        let (mut last, mut took) = (String::new(), vec![]);
        let end = std::time::Instant::now() + std::time::Duration::from_secs(18);
        let (mut window, mut part) = (None, (0.25, 0.75));
        while std::time::Instant::now() < end {
            let now = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).unwrap().as_millis();
            let t = std::time::Instant::now();
            let (w, lines) = super::imp::look_at(&[pid], window, true, part, &languages).unwrap().expect("no window");
            took.push(t.elapsed().as_millis());
            window = Some(w);
            let text: Vec<String> = lines.iter().map(|l| format!("{:.3} {}", part.0 + l.y * part.1, l.text)).collect();
            let text = text.join(" | ");
            if text != last {
                println!("{now} +{} {text}", took.last().unwrap());
                last = text;
            }
            if took.len() == 25 {
                part = (0.5, 0.3); // as when it is followed
            }
            std::thread::sleep(std::time::Duration::from_millis(220));
        }
        let (mut a, mut b) = (took[..25].to_vec(), took[25..].to_vec());
        a.sort();
        b.sort();
        println!("a look: whole half {} most {}, strip half {} most {}", a[a.len() / 2], a[a.len() - 1], b[b.len() / 2], b[b.len() - 1]);
    }
}
