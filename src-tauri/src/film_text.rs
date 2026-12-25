//! The captions of the YouTube video in the front window, with their times (subtitles.rs).
//!
//! What is only now being said can only be translated afterwards. But a video exists as a whole:
//! its captions, also translated, are there from its first second. The page listens along to know
//! where in them the film is, and shows and says everything exactly then.
//!
//! The video itself stays in the user's browser. Its address comes from the window (Accessibility,
//! which the app has anyway), the captions from the same page of YouTube, opened once in a window of
//! ours that is never shown, plays nothing (film_text.js) and is closed as soon as it has them.
//! That page gets no way to call the app: its answer is fetched from here, and Tauri refuses every
//! command of a page from elsewhere as long as no capability has a `remote` part. Never add one.
use std::sync::Mutex;
use std::time::{Duration, Instant};

use tauri::{AppHandle, Manager, WebviewUrl, WebviewWindowBuilder};

const LABEL: &str = "film-text";
const READ: &str = include_str!("film_text.js");
/// After this long the page is not going to answer.
const LONGEST: Duration = Duration::from_secs(20);
/// What can be listened to (src/utils/spokenLanguages.ts).
const LANGUAGES: [&str; 11] = ["en", "id", "ja", "ko", "zh", "es", "pt", "fr", "de", "ru", "ar"];
/// YouTube sends an old page to browsers it does not know.
#[cfg(target_os = "macos")]
const BROWSER: &str = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/26.0 Safari/605.1.15";

/// The last one: subtitles are often switched off and on again in the same film.
static LAST: Mutex<Option<([String; 3], String)>> = Mutex::new(None);

/// The video in this address, when it is the page of one.
pub fn video_in(url: &str) -> Option<String> {
    // The address field leaves the beginning out.
    let url = tauri::Url::parse(url).or_else(|_| tauri::Url::parse(&format!("https://{url}"))).ok()?;
    let host = url.host_str()?;
    let host = host.strip_prefix("www.").or_else(|| host.strip_prefix("m.")).unwrap_or(host);
    let mut path = url.path_segments()?;
    let id = match (host, path.next()?) {
        ("youtu.be", id) => id.to_string(),
        ("youtube.com", "watch") => url.query_pairs().find(|(k, _)| k == "v")?.1.into_owned(),
        ("youtube.com", "live" | "shorts" | "embed") => path.next()?.to_string(),
        _ => return None,
    };
    is_id(&id).then_some(id)
}

fn is_id(id: &str) -> bool {
    id.len() == 11 && id.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_')
}

/// The video the user is looking at. None: another page, another app, or it cannot be known here.
/// Empty: another video than before, and not which. `only`: only this app is listened to.
#[tauri::command]
pub async fn film_in_front(only: Option<String>) -> Option<String> {
    #[cfg(target_os = "macos")]
    {
        if only.is_some() && crate::quiet_apps::front() != only {
            return None;
        }
        use crate::keyboard::pid_focus;
        /// The last one, and what the window was called then.
        static SEEN: Mutex<Option<(String, String)>> = Mutex::new(None);
        let page = pid_focus::front_page(pid_focus::frontmost_pid()?, |loaded| loaded.contains("youtube.com/"))?;
        let mut seen = SEEN.lock().ok()?;
        let video = which(page.field.as_deref(), &page.loaded, &page.title, seen.as_ref());
        if let Some(v) = video.as_ref().filter(|v| !v.is_empty()) {
            *seen = Some((v.clone(), page.title));
        }
        video
    }
    #[cfg(not(target_os = "macos"))]
    {
        let _ = only;
        None
    }
}

/// The address field knows best. In full screen there is none: then the address the page was loaded
/// from, unless the title says that the film has changed since.
#[cfg_attr(not(target_os = "macos"), allow(dead_code))]
fn which(field: Option<&str>, loaded: &str, title: &str, seen: Option<&(String, String)>) -> Option<String> {
    if let Some(f) = field {
        if let Some(v) = video_in(f) {
            return Some(v);
        }
        // Safari shows only the name of the site.
        if f.contains('/') || !f.contains("youtu") {
            return None;
        }
    }
    let loaded = video_in(loaded);
    // "(3) Title - YouTube": the number is that of the messages waiting.
    let named = |t: &str| {
        let t = t.trim();
        let t = if t.starts_with('(') { t.split_once(") ").map_or(t, |(_, rest)| rest) } else { t };
        t.contains(" - YouTube").then(|| t.to_string())
    };
    match (seen, named(title)) {
        (Some((v, was)), Some(now)) if named(was).as_ref() == Some(&now) => Some(v.clone()),
        (Some((v, was)), Some(_)) if named(was).is_some() && loaded.as_ref() == Some(v) => Some(String::new()),
        _ => loaded,
    }
}

/// Its captions as they are said in the language `from`, and those somebody wrote in `to` if there
/// are any, as JSON, or `{"why": …}`.
#[tauri::command]
pub async fn film_text(app: AppHandle, video: String, from: String, to: String) -> Result<String, String> {
    if !is_id(&video) || ![&from, &to].iter().all(|l| LANGUAGES.contains(&l.as_str())) {
        return Err("no such film".into());
    }
    let wanted = [video, from, to];
    if let Some((_, text)) = LAST.lock().map_err(|e| e.to_string())?.as_ref().filter(|(w, _)| *w == wanted) {
        return Ok(text.clone());
    }
    let t0 = Instant::now();
    let text = read(&app, &wanted).await;
    if let Some(w) = app.get_webview_window(LABEL) {
        let _ = w.destroy();
    }
    let text = text?;
    // Never which film: only how it went.
    let v: serde_json::Value = serde_json::from_str(&text).map_err(|e| e.to_string())?;
    let count = |k: &str| v[k].as_array().map_or(0, |a| a.len());
    crate::diag::log("subtitles", &match v["why"].as_str() {
        Some(why) => format!("film text: {why} {} after {}ms ({})", v["note"].as_str().unwrap_or(""), t0.elapsed().as_millis(), v["asked"].as_str().unwrap_or("")),
        None => format!("film text: {} lines, {} words, after {}ms ({})", count("cues"), count("words"), t0.elapsed().as_millis(), v["asked"].as_str().unwrap_or("")),
    });
    if v["why"].is_null() {
        *LAST.lock().map_err(|e| e.to_string())? = Some((wanted, text.clone()));
    }
    Ok(text)
}

async fn read(app: &AppHandle, [video, from, to]: &[String; 3]) -> Result<String, String> {
    if let Some(w) = app.get_webview_window(LABEL) {
        let _ = w.destroy();
        tokio_pause(120).await;
    }
    let url = tauri::Url::parse(&format!("https://www.youtube.com/watch?v={video}")).map_err(|e| e.to_string())?;
    let builder = WebviewWindowBuilder::new(app, LABEL, WebviewUrl::External(url))
        .title("")
        .inner_size(640.0, 400.0)
        .visible(false)
        .focused(false)
        .skip_taskbar(true)
        // Nothing of it is kept, and it knows nothing of the user.
        .incognito(true)
        .on_navigation(|to| to.host_str().is_some_and(|h| h == "youtube.com" || h.ends_with(".youtube.com")) || to.scheme() == "about")
        .initialization_script(READ.replace("__FROM__", from).replace("__TO__", to));
    #[cfg(target_os = "macos")]
    let builder = builder.user_agent(BROWSER);
    let window = builder.build().map_err(|e| e.to_string())?;
    // A page nobody sees is put to sleep otherwise.
    #[cfg(target_os = "macos")]
    crate::commands::keep_page_awake(&window);
    let t0 = Instant::now();
    while t0.elapsed() < LONGEST {
        tokio_pause(120).await;
        let (tx, rx) = std::sync::mpsc::channel();
        window
            .eval_with_callback("(window.__vtFilm && window.__vtFilm.done) || null", move |r| { let _ = tx.send(r); })
            .map_err(|e| e.to_string())?;
        let answer = tauri::async_runtime::spawn_blocking(move || rx.recv_timeout(Duration::from_secs(3)).ok()).await.ok().flatten();
        // A string inside JSON: the page's own JSON.
        if let Some(text) = answer.and_then(|a| serde_json::from_str::<Option<String>>(&a).ok().flatten()) {
            return Ok(text);
        }
    }
    // How far it came: only for the log, and never which film.
    let (tx, rx) = std::sync::mpsc::channel();
    let _ = window.eval_with_callback("window.__vtFilm ? `${window.__vtFilm.at}, ${document.readyState}` : `no script, ${location.pathname}, ${document.readyState}`", move |r| { let _ = tx.send(r); });
    let at = tauri::async_runtime::spawn_blocking(move || rx.recv_timeout(Duration::from_secs(1)).ok()).await.ok().flatten();
    let at = at.and_then(|a| serde_json::from_str::<String>(&a).ok()).unwrap_or_else(|| "no answer".into());
    Ok(serde_json::json!({ "why": "slow", "note": at }).to_string())
}

async fn tokio_pause(ms: u64) {
    let _ = tauri::async_runtime::spawn_blocking(move || std::thread::sleep(Duration::from_millis(ms))).await;
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_video_in_front() {
        let (a, b) = ("aircAruvnKk", "2odaikqmdSY");
        let url = |v: &str| format!("https://www.youtube.com/watch?v={v}");
        let seen = |v: &str, t: &str| Some((v.to_string(), t.to_string()));
        // Clicked in a list: the window still has the address of the list, or of the film before.
        assert_eq!(which(Some(&format!("youtube.com/watch?v={b}")), &url(a), "B - YouTube", None).as_deref(), Some(b));
        assert_eq!(which(Some(&format!("youtube.com/watch?v={b}&t=3s")), "https://www.youtube.com/results?q=x", "B - YouTube", None).as_deref(), Some(b));
        assert_eq!(which(Some("youtube.com/results?q=x"), &url(a), "x - YouTube", None), None, "back at the list");
        // Full screen: no field.
        assert_eq!(which(None, &url(a), "A - YouTube", None).as_deref(), Some(a));
        assert_eq!(which(None, &url(a), "(2) B - YouTube", seen(b, "B - YouTube").as_ref()).as_deref(), Some(b), "the title is that of the one we knew");
        assert_eq!(which(None, &url(a), "C - YouTube", seen(a, "A - YouTube").as_ref()).as_deref(), Some(""), "the next one began by itself");
        assert_eq!(which(None, &url(b), "B - YouTube", seen(a, "A - YouTube").as_ref()).as_deref(), Some(b));
        assert_eq!(which(Some("youtube.com"), &url(a), "A", None).as_deref(), Some(a), "Safari");
        assert_eq!(which(None, "https://example.com/", "x", None), None);
    }

    #[test]
    fn a_video_is_known_by_its_address() {
        let id = Some("aircAruvnKk".to_string());
        for url in [
            "https://www.youtube.com/watch?v=aircAruvnKk",
            "https://www.youtube.com/watch?list=PL123&v=aircAruvnKk&t=42s",
            "https://m.youtube.com/watch?v=aircAruvnKk",
            "https://youtu.be/aircAruvnKk?si=x",
            "https://www.youtube.com/live/aircAruvnKk",
            "youtube.com/watch?v=aircAruvnKk&pp=x",
        ] {
            assert_eq!(video_in(url), id, "{url}");
        }
        for url in ["https://www.youtube.com/", "https://www.youtube.com/watch?v=short", "https://example.com/watch?v=aircAruvnKk", "https://youtube.com.example.com/watch?v=aircAruvnKk", "not an address"] {
            assert_eq!(video_in(url), None, "{url}");
        }
    }
}
