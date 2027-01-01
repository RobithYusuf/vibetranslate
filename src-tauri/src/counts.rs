//! How often each feature was used on this computer, a number a day for each. Only after the
//! welcome page told of it, where it can be switched off (also Settings › About, prefs.counts); without that nothing is written down. The page sends the days that are over
//! (services/counts.ts), and then they are forgotten here.
use std::collections::BTreeMap;
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Mutex;
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};
use tauri::{AppHandle, Manager};

const FILE: &str = "counts.json";
/// What could not be sent for so many days is let go of.
const KEEP: usize = 10;
const MOST: u32 = 2000;
/// So many names a day.
const NAMES: usize = 120;
const VERSION: &str = env!("CARGO_PKG_VERSION");
/// Lies there while the app runs (`ended`).
const RUNNING: &str = "running.txt";

/// By the day and the version that counted, "2027-01-02 1.0.160": what failed belongs to the one it failed in.
type Days = BTreeMap<String, BTreeMap<String, u32>>;
static WANTED: AtomicBool = AtomicBool::new(false);
static CHANGED: AtomicBool = AtomicBool::new(false);
/// Two pages of ours may ask at the same moment: only one of them gets the days, else they would be counted twice.
static LENT: Mutex<Option<Instant>> = Mutex::new(None);
const LENT_FOR: Duration = Duration::from_secs(120);
static TALLY: Mutex<Days> = Mutex::new(BTreeMap::new());

fn tally() -> std::sync::MutexGuard<'static, Days> {
    TALLY.lock().unwrap_or_else(|e| e.into_inner())
}

fn file(app: &AppHandle) -> Option<PathBuf> {
    app.path().app_data_dir().ok().map(|d| d.join(FILE))
}

pub fn init(app: &AppHandle) {
    let app = app.clone();
    let _ = std::thread::Builder::new().name("counts".into()).spawn(move || {
        // By then it is known whether anything may be counted (brain::init).
        std::thread::sleep(Duration::from_secs(10));
        if let Some(note) = note_of(&app).and_then(|f| std::fs::read_to_string(f).ok()) {
            if ended_by_itself(&note, now(), up_for()) {
                crate::diag::log("app", "the last run ended without being closed");
                one("crashed");
            }
        }
        for minute in 0u32.. {
            if minute % 5 == 0 {
                running(&app);
            }
            std::thread::sleep(Duration::from_secs(60));
            if CHANGED.swap(false, Ordering::SeqCst) {
                save(&app);
            }
        }
    });
}

static ENDED: AtomicBool = AtomicBool::new(false);

fn note_of(app: &AppHandle) -> Option<PathBuf> {
    app.path().app_data_dir().ok().map(|d| d.join(RUNNING))
}

fn now() -> u64 {
    SystemTime::now().duration_since(UNIX_EPOCH).map(|d| d.as_secs()).unwrap_or(0)
}

fn running(app: &AppHandle) {
    let Some(f) = note_of(app) else { return };
    if WANTED.load(Ordering::SeqCst) && !ENDED.load(Ordering::SeqCst) {
        let _ = std::fs::write(f, format!("{VERSION} {}", now()));
    } else {
        let _ = std::fs::remove_file(f);
    }
}

/// The app is closed as it should be: on every way out.
pub fn ended(app: &AppHandle) {
    ENDED.store(true, Ordering::SeqCst);
    if let Some(f) = note_of(app) {
        let _ = std::fs::remove_file(f);
    }
}

/// The note of the last run is still there. Not when the computer itself went off in between, not after an update (an
/// installer may end the app), and not when it is long ago: then nobody can tell. Rather too few than too many.
fn ended_by_itself(note: &str, now: u64, up: Option<u64>) -> bool {
    let Some((version, at)) = note.trim().split_once(' ') else { return false };
    let Ok(at) = at.parse::<u64>() else { return false };
    let ago = now.saturating_sub(at);
    version == VERSION && at <= now && ago < 1800 && up.is_some_and(|up| up > ago)
}

/// For how many seconds the computer has been on.
fn up_for() -> Option<u64> {
    #[cfg(target_os = "macos")]
    {
        extern "C" {
            fn sysctlbyname(name: *const std::ffi::c_char, old: *mut std::ffi::c_void, len: *mut usize, new: *mut std::ffi::c_void, new_len: usize) -> i32;
        }
        let mut began = [0i64; 2]; // a timeval: seconds first
        let mut len = std::mem::size_of_val(&began);
        let ok = unsafe { sysctlbyname(c"kern.boottime".as_ptr(), began.as_mut_ptr().cast(), &mut len, std::ptr::null_mut(), 0) };
        (ok == 0 && began[0] > 0).then(|| now().saturating_sub(began[0] as u64))
    }
    #[cfg(target_os = "windows")]
    {
        #[link(name = "kernel32")]
        extern "system" {
            fn GetTickCount64() -> u64;
        }
        Some(unsafe { GetTickCount64() } / 1000)
    }
    #[cfg(not(any(target_os = "macos", target_os = "windows")))]
    {
        std::fs::read_to_string("/proc/uptime").ok()?.split('.').next()?.parse().ok()
    }
}

fn save(app: &AppHandle) {
    let Some(f) = file(app) else { return };
    let days = tally().clone();
    if days.is_empty() {
        let _ = std::fs::remove_file(f);
    } else if let Ok(text) = serde_json::to_string(&days) {
        let _ = std::fs::write(f, text);
    }
}

/// What the user chose. A no forgets what was counted.
pub fn allow(app: &AppHandle, yes: bool) {
    if WANTED.swap(yes, Ordering::SeqCst) == yes {
        if !yes {
            if let Some(f) = file(app) {
                let _ = std::fs::remove_file(f);
            }
        }
        return;
    }
    let old = if yes { file(app).and_then(|f| serde_json::from_str::<Days>(&std::fs::read_to_string(f).ok()?).ok()) } else { None };
    *tally() = old.unwrap_or_default();
    if !yes {
        save(app);
    }
}

fn add(days: &mut Days, day: &str, name: &str) {
    if name.is_empty() || name.len() > 24 || !name.bytes().all(|b| b.is_ascii_alphabetic()) {
        return;
    }
    let today = days.entry(day.to_string()).or_default();
    if today.len() < NAMES || today.contains_key(name) {
        let n = today.entry(name.to_string()).or_default();
        *n = (*n + 1).min(MOST);
    }
    while days.len() > KEEP {
        days.pop_first();
    }
}

fn key() -> String {
    format!("{} {VERSION}", crate::diag::today())
}

pub fn one(name: &str) {
    if WANTED.load(Ordering::SeqCst) {
        add(&mut tally(), &key(), name);
        CHANGED.store(true, Ordering::SeqCst);
    }
}

#[tauri::command]
pub fn count(name: String) {
    one(&name);
}

/// How the welcome page went, told when it is left, with the choice made there.
#[tauri::command]
pub fn count_first(app: AppHandle, names: Vec<String>) {
    allow(&app, true);
    names.iter().take(8).for_each(|n| one(n));
}

#[derive(serde::Serialize)]
pub struct Day {
    /// What it is called here, for `counts_sent`.
    key: String,
    day: String,
    /// Empty for what a version before 1.0.160 counted.
    version: String,
    counts: BTreeMap<String, u32>,
}

fn lend(lent: &mut Option<Instant>) -> bool {
    let free = lent.map_or(true, |at| at.elapsed() > LENT_FOR);
    if free {
        *lent = Some(Instant::now());
    }
    free
}

fn over(days: &Days, today: &str) -> Vec<Day> {
    days.iter()
        .map(|(key, counts)| {
            let (day, version) = key.split_once(' ').unwrap_or((key, ""));
            Day { key: key.clone(), day: day.into(), version: version.into(), counts: counts.clone() }
        })
        .filter(|d| d.day.as_str() < today)
        .collect()
}

/// The days that are over.
#[tauri::command]
pub fn counts_due() -> Vec<Day> {
    if !WANTED.load(Ordering::SeqCst) {
        return vec![];
    }
    let days = over(&tally(), &crate::diag::today());
    if days.is_empty() || !lend(&mut LENT.lock().unwrap_or_else(|e| e.into_inner())) {
        return vec![];
    }
    days
}

#[tauri::command]
pub fn counts_sent(app: AppHandle, key: String) {
    tally().remove(&key);
    save(&app);
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn numbers_and_known_kinds_of_names_only() {
        let mut d = Days::new();
        for name in ["voice", "voice", "popup", "", "what I said", "a@b.c", "abcdefghijklmnopqrstuvwxyz"] {
            add(&mut d, "2026-12-29", name);
        }
        assert_eq!(serde_json::to_string(&d).unwrap(), r#"{"2026-12-29":{"popup":1,"voice":2}}"#);
        for i in 10..30 {
            add(&mut d, &format!("2027-01-{i}"), "voice");
        }
        assert_eq!((d.len(), d.keys().next().unwrap().as_str()), (KEEP, "2027-01-20"));
    }

    #[test]
    fn only_one_page_gets_the_days() {
        let mut lent = None;
        assert!(lend(&mut lent) && !lend(&mut lent));
    }

    #[test]
    fn each_version_keeps_its_own_numbers() {
        let mut d = Days::new();
        for (key, name) in [("2026-12-31", "voice"), ("2027-01-02 1.0.160", "paste"), ("2027-01-02 1.0.161", "popup"), ("2027-01-03 1.0.161", "popup")] {
            add(&mut d, key, name);
        }
        let sent: Vec<_> = over(&d, "2027-01-03").into_iter().map(|d| (d.key, d.day, d.version)).collect();
        let is = |k: &str, d: &str, v: &str| (k.to_string(), d.to_string(), v.to_string());
        assert_eq!(sent, [is("2026-12-31", "2026-12-31", ""), is("2027-01-02 1.0.160", "2027-01-02", "1.0.160"), is("2027-01-02 1.0.161", "2027-01-02", "1.0.161")]);
    }

    #[test]
    fn a_run_that_was_not_closed() {
        let note = |at: u64| format!("{VERSION} {at}");
        assert!(ended_by_itself(&note(10_000), 10_400, Some(90_000)));
        // The computer was started again since, or it is long ago, or another version, or nothing one can read.
        assert!(!ended_by_itself(&note(10_000), 10_400, Some(200)));
        assert!(!ended_by_itself(&note(10_000), 20_000, Some(90_000)));
        assert!(!ended_by_itself("1.0.1 10000", 10_400, Some(90_000)));
        assert!(!ended_by_itself(&note(10_000), 10_400, None));
        assert!(!ended_by_itself(&note(10_000), 9_000, Some(90_000)));
        assert!(!ended_by_itself("", 10_400, Some(90_000)) && !ended_by_itself("x y", 10_400, Some(90_000)));
        assert!(up_for().is_some_and(|s| s > 0));
    }

    #[test]
    fn nothing_is_counted_without_a_yes() {
        one("voice");
        assert!(tally().is_empty() && counts_due().is_empty());
    }
}
