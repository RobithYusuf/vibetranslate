//! How often each feature was used on this computer, a number a day for each. Only after the user said yes to it
//! (Settings › About, prefs.counts); without that nothing is written down at all. The page sends the days that are over
//! (services/counts.ts), and then they are forgotten here.
use std::collections::BTreeMap;
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Mutex;
use std::time::{Duration, Instant};
use tauri::{AppHandle, Manager};

const FILE: &str = "counts.json";
/// What could not be sent for so many days is let go of.
const KEEP: usize = 10;
const MOST: u32 = 2000;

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
    let _ = std::thread::Builder::new().name("counts".into()).spawn(move || loop {
        std::thread::sleep(Duration::from_secs(60));
        if CHANGED.swap(false, Ordering::SeqCst) {
            save(&app);
        }
    });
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
    if today.len() < 80 || today.contains_key(name) {
        let n = today.entry(name.to_string()).or_default();
        *n = (*n + 1).min(MOST);
    }
    while days.len() > KEEP {
        days.pop_first();
    }
}

pub fn one(name: &str) {
    if WANTED.load(Ordering::SeqCst) {
        add(&mut tally(), &crate::diag::today(), name);
        CHANGED.store(true, Ordering::SeqCst);
    }
}

#[tauri::command]
pub fn count(name: String) {
    one(&name);
}

#[derive(serde::Serialize)]
pub struct Day {
    day: String,
    counts: BTreeMap<String, u32>,
}

fn lend(lent: &mut Option<Instant>) -> bool {
    let free = lent.map_or(true, |at| at.elapsed() > LENT_FOR);
    if free {
        *lent = Some(Instant::now());
    }
    free
}

/// The days that are over.
#[tauri::command]
pub fn counts_due() -> Vec<Day> {
    if !WANTED.load(Ordering::SeqCst) {
        return vec![];
    }
    let today = crate::diag::today();
    let days: Vec<Day> = tally().iter().filter(|(d, _)| **d < today).map(|(d, c)| Day { day: d.clone(), counts: c.clone() }).collect();
    if days.is_empty() || !lend(&mut LENT.lock().unwrap_or_else(|e| e.into_inner())) {
        return vec![];
    }
    days
}

#[tauri::command]
pub fn counts_sent(app: AppHandle, day: String) {
    tally().remove(&day);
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
    fn nothing_is_counted_without_a_yes() {
        one("voice");
        assert!(tally().is_empty() && counts_due().is_empty());
    }
}
