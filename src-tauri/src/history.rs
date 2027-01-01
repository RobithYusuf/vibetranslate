//! The history, kept on this device only: what was translated, written down from speech or read from a
//! picture, and (when it was asked for) what the subtitles of a film or a meeting said.
//!
//! One SQLite file in the app's data folder (`history.db`), built into the app: nothing to install, no server.
//! It is outside the app itself, so an update leaves it alone. Screenshots are files beside it.
//!
//! Until 1.0.128 it was a JSON file, written anew with every change, and the words of films were files of their
//! own. `move_in` brings all of that over once, in one piece or not at all, and keeps the old file for a while.
//!
//! Built to sync later without a rewrite. Every entry has a random id, its own `updated_at` and a `deleted`
//! mark instead of disappearing, so two devices can be merged entry by entry ("newest updated_at wins"). A
//! deleted entry keeps no text. Nothing here talks to a server.
//!
//! Recording is gated HERE (`configure`), not in each window, so the voice overlay and the main window obey the
//! same switch.

use rusqlite::{params, Connection, ErrorCode, OptionalExtension, Row};
use serde::{Deserialize, Serialize};
use std::path::{Path, PathBuf};
use std::sync::Mutex;
use tauri::{AppHandle, Emitter, Manager};

const FILE: &str = "history.db";
/// Hard cap on live entries; the oldest unpinned ones go first.
const MAX_ENTRIES: i64 = 5000;
/// The marks of deleted entries are only needed until a sync could have seen them.
const TOMBSTONE_DAYS: i64 = 30;
/// One text field is never stored longer than this (characters).
const MAX_TEXT: usize = 20_000;
/// Lines of one film: ten hours of talk are about half of this.
const MAX_LINES: i64 = 20_000;
/// How long the file from before is kept after it was moved.
const OLD_FILE_DAYS: i64 = 14;
const DAY: i64 = 86_400_000;

/// One step of how a result came about (src/utils/made.ts): heard, read, translated... by which model, where.
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
pub struct Step {
    did: String,
    #[serde(default)]
    by: String,
    #[serde(default)]
    at: String,
    #[serde(default)]
    ms: u32,
}

/// Names only, and short: nothing of what was said or read may end up here.
fn steps(made: Vec<Step>) -> Vec<Step> {
    let short = |s: String| s.chars().take(80).collect::<String>();
    made.into_iter().take(6).map(|s| Step { did: short(s.did), by: short(s.by), at: short(s.at), ms: s.ms }).collect()
}

#[derive(Serialize, Clone, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Entry {
    pub id: String,
    pub created_at: i64,
    pub updated_at: i64,
    /// translate | popup | enhance | voice | voice-original | voice-edit | screenshot | subtitle
    pub kind: String,
    /// Of a film these two are how it begins; all of it is in `lines`.
    pub source: String,
    pub result: String,
    pub source_lang: String,
    pub target_lang: String,
    /// The app it happened in, and its window (a browser's tab title).
    pub app: String,
    pub window: String,
    pub pinned: bool,
    /// A screenshot entry's crop: a file name in the history images folder.
    pub image: String,
    pub made: Vec<Step>,
}

#[derive(Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct NewEntry {
    pub kind: String,
    pub source: String,
    pub result: String,
    #[serde(default)]
    pub source_lang: String,
    #[serde(default)]
    pub target_lang: String,
    #[serde(default)]
    pub app: String,
    #[serde(default)]
    pub window: String,
    #[serde(default)]
    pub image: String,
    #[serde(default)]
    pub made: Vec<Step>,
}

struct State {
    dir: Option<PathBuf>,
    db: Option<Connection>,
    enabled: bool,
    days: i64,
    /// The words of films and meetings as well: only when somebody asked for it.
    subtitles: bool,
}

static STATE: Mutex<State> = Mutex::new(State { dir: None, db: None, enabled: true, days: 90, subtitles: false });

fn now_ms() -> i64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_millis() as i64)
        .unwrap_or(0)
}

/// 128 random bits as hex. RandomState is seeded from the OS per instance, which is enough
/// for ids that only have to be unique, not secret.
fn random_id() -> String {
    use std::hash::{BuildHasher, Hasher};
    let mut out = String::with_capacity(32);
    for salt in 0..2u64 {
        let mut h = std::collections::hash_map::RandomState::new().build_hasher();
        h.write_i64(now_ms());
        h.write_u64(salt);
        out.push_str(&format!("{:016x}", h.finish()));
    }
    out
}

fn clip(s: &str) -> String {
    if s.chars().count() <= MAX_TEXT {
        s.to_string()
    } else {
        s.chars().take(MAX_TEXT).collect()
    }
}

/// How the file became what it is, one step after the other. A file remembers how many it has had (`user_version`) and
/// gets the missing ones when it is opened, each whole or not at all.
///
/// For whoever changes something here:
/// - Never touch a step that is out: files that had it do not get it again. Add one at the end.
/// - Only add: `ALTER TABLE entries ADD COLUMN x TEXT NOT NULL DEFAULT ''`. With a default, for the app of before must
///   still be able to write here: people go back a version, and two versions can share the file (website and Store).
///   So nothing is renamed or taken away, and what is no longer needed stays empty.
/// - Then COLUMNS, `entry_of` and the INSERT, which name their columns for the same reason.
/// `a_file_from_every_version_opens_with_all_it_had` holds one file of each kind that was ever out: add one there too.
const SCHEMA: &[&str] = &[r#"
CREATE TABLE IF NOT EXISTS entries (
  id TEXT PRIMARY KEY, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL, deleted INTEGER NOT NULL DEFAULT 0,
  kind TEXT NOT NULL, source TEXT NOT NULL, result TEXT NOT NULL, source_lang TEXT NOT NULL, target_lang TEXT NOT NULL,
  app TEXT NOT NULL, title TEXT NOT NULL, pinned INTEGER NOT NULL DEFAULT 0, image TEXT NOT NULL, made TEXT NOT NULL);
CREATE INDEX IF NOT EXISTS entries_by_time ON entries (deleted, created_at);
CREATE TABLE IF NOT EXISTS lines (entry TEXT NOT NULL, at INTEGER NOT NULL, out TEXT NOT NULL, said TEXT NOT NULL);
CREATE INDEX IF NOT EXISTS lines_of ON lines (entry);
CREATE TABLE IF NOT EXISTS about (name TEXT PRIMARY KEY, value TEXT NOT NULL);
"#];

const COLUMNS: &str = "id, created_at, updated_at, kind, source, result, source_lang, target_lang, app, title, pinned, image, made";

fn entry_of(r: &Row) -> rusqlite::Result<Entry> {
    Ok(Entry {
        id: r.get(0)?,
        created_at: r.get(1)?,
        updated_at: r.get(2)?,
        kind: r.get(3)?,
        source: r.get(4)?,
        result: r.get(5)?,
        source_lang: r.get(6)?,
        target_lang: r.get(7)?,
        app: r.get(8)?,
        window: r.get(9)?,
        pinned: r.get(10)?,
        image: r.get(11)?,
        made: serde_json::from_str(&r.get::<_, String>(12)?).unwrap_or_default(),
    })
}

/// The file, ready to use. For this user of the computer only, and what is deleted is overwritten in it.
fn open_file(path: &Path) -> rusqlite::Result<Connection> {
    #[cfg(unix)]
    {
        use std::os::unix::fs::{OpenOptionsExt, PermissionsExt};
        let _ = std::fs::OpenOptions::new().create(true).append(true).mode(0o600).open(path);
        let _ = std::fs::set_permissions(path, std::fs::Permissions::from_mode(0o600));
    }
    let db = Connection::open(path)?;
    db.busy_timeout(std::time::Duration::from_secs(3))?;
    db.execute_batch("PRAGMA auto_vacuum = FULL; PRAGMA secure_delete = ON;")?;
    bring_up(&db, SCHEMA)?;
    // SQLite's own LIKE only knows the letters of English in both cases.
    let flags = rusqlite::functions::FunctionFlags::SQLITE_UTF8 | rusqlite::functions::FunctionFlags::SQLITE_DETERMINISTIC;
    db.create_scalar_function("has", 2, flags, |c| Ok(c.get_raw(0).as_str().unwrap_or("").to_lowercase().contains(c.get_raw(1).as_str().unwrap_or(""))))?;
    Ok(db)
}

/// The steps this file has not had yet. A file of a newer app has had more than we know, and is left as it is.
fn bring_up(db: &Connection, all: &[&str]) -> rusqlite::Result<()> {
    let had = || db.query_row("PRAGMA user_version", [], |r| r.get::<_, i64>(0)).map(|n| n.max(0) as usize);
    while had()? < all.len() {
        // Asked again once nobody else can write: a second copy of the app may have been faster.
        db.execute_batch("BEGIN IMMEDIATE")?;
        let step = had().and_then(|n| match all.get(n) {
            Some(sql) => db.execute_batch(sql).and_then(|_| db.execute_batch(&format!("PRAGMA user_version = {}", n + 1))),
            None => Ok(()),
        });
        if let Err(e) = step.and_then(|_| db.execute_batch("COMMIT")) {
            let _ = db.execute_batch("ROLLBACK");
            return Err(e);
        }
    }
    Ok(())
}

fn damaged(e: &rusqlite::Error) -> bool {
    matches!(e.sqlite_error_code(), Some(ErrorCode::NotADatabase | ErrorCode::DatabaseCorrupt))
}

/// The history of this folder. None: it cannot be used right now (locked by a backup or a virus scanner), so
/// nothing is written either, and the next call tries again. A damaged file is moved aside, never written over,
/// and what the file from before still has comes back.
fn open_history(dir: &Path) -> Option<Connection> {
    let _ = std::fs::create_dir_all(dir);
    let path = dir.join(FILE);
    let db = match open_file(&path) {
        Ok(db) => db,
        Err(e) if damaged(&e) => {
            crate::diag::log("history", "file damaged, moved aside");
            std::fs::rename(&path, path.with_extension("db.damaged")).ok()?;
            open_file(&path).ok()?
        }
        Err(e) => {
            crate::diag::log("history", &format!("not usable now: {:?}", e.sqlite_error_code()));
            return None;
        }
    };
    match old::move_in(&db, dir) {
        Ok(()) => Some(db),
        Err(why) => {
            crate::diag::log("history", &format!("the one from before was not moved: {why}"));
            None
        }
    }
}

/// The history as it was until 1.0.128.
mod old {
    use super::*;

    pub const FILE: &str = "history.json";
    /// What it is called once everything is in the new file.
    pub const MOVED: &str = "history.json.moved";
    pub const TEXTS: &str = "history-texts";

    #[derive(Deserialize)]
    #[serde(rename_all = "camelCase")]
    struct Entry {
        id: String,
        created_at: i64,
        updated_at: i64,
        #[serde(default)]
        deleted: bool,
        kind: String,
        source: String,
        result: String,
        #[serde(default)]
        source_lang: String,
        #[serde(default)]
        target_lang: String,
        #[serde(default)]
        app: String,
        #[serde(default)]
        window: String,
        #[serde(default)]
        pinned: bool,
        #[serde(default)]
        image: String,
        #[serde(default)]
        made: Vec<Step>,
        /// The file with the words of a film.
        #[serde(default)]
        text: String,
    }

    #[derive(Deserialize)]
    #[serde(rename_all = "camelCase")]
    struct Store {
        #[serde(default)]
        device_id: String,
        entries: Vec<Entry>,
    }

    fn lines(file: &Path) -> Vec<Line> {
        let text = std::fs::read(file).map(|b| String::from_utf8_lossy(&b).into_owned()).unwrap_or_default();
        text.lines()
            .filter_map(|l| {
                let mut parts = l.splitn(3, '\t');
                Some(Line { at: parts.next()?.parse().ok()?, out: parts.next()?.to_string(), said: parts.next().unwrap_or("").to_string() })
            })
            .collect()
    }

    /// All of it, once. Either every entry is in the new file afterwards or nothing has changed, and the old
    /// file is still there. An error: try again next time.
    pub fn move_in(db: &Connection, dir: &Path) -> Result<(), String> {
        let said = |e: rusqlite::Error| format!("{:?}", e.sqlite_error_code());
        let done: Option<String> = db.query_row("SELECT value FROM about WHERE name = 'moved'", [], |r| r.get(0)).optional().map_err(said)?;
        if done.is_some() {
            return Ok(());
        }
        // The new file was lost or damaged: what the old one had comes back.
        let from = [FILE, MOVED].into_iter().map(|n| dir.join(n)).find(|p| p.exists());
        let bytes = match &from {
            None => vec![],
            Some(p) => std::fs::read(p).map_err(|e| format!("not readable: {:?}", e.kind()))?,
        };
        let store = match serde_json::from_slice::<Store>(&bytes) {
            Ok(s) => s,
            Err(_) => {
                if let Some(p) = &from {
                    crate::diag::log("history", "the file from before was damaged, moved aside");
                    std::fs::rename(p, dir.join("history.json.damaged")).map_err(|e| format!("{:?}", e.kind()))?;
                }
                Store { device_id: String::new(), entries: vec![] }
            }
        };
        let all = db.unchecked_transaction().map_err(said)?;
        for e in &store.entries {
            let made = serde_json::to_string(&e.made).unwrap_or_else(|_| "[]".into());
            all.execute(
                "INSERT OR IGNORE INTO entries (id, created_at, updated_at, deleted, kind, source, result, source_lang, target_lang, app, title, pinned, image, made)
                 VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14)",
                params![e.id, e.created_at, e.updated_at, e.deleted, e.kind, e.source, e.result, e.source_lang, e.target_lang, e.app, e.window, e.pinned, e.image, made],
            )
            .map_err(said)?;
            let bare = e.text.strip_prefix("film-").and_then(|n| n.strip_suffix(".txt")).is_some_and(|id| !id.is_empty() && id.chars().all(|c| c.is_ascii_hexdigit()));
            if bare && !e.deleted {
                put_lines(&all, &e.id, &lines(&dir.join(TEXTS).join(&e.text))).map_err(said)?;
            }
        }
        let ids: std::collections::HashSet<&str> = store.entries.iter().map(|e| e.id.as_str()).collect();
        let there: i64 = all.query_row("SELECT count(*) FROM entries", [], |r| r.get(0)).map_err(said)?;
        if there < ids.len() as i64 {
            return Err(format!("{there} of {} entries", ids.len())); // dropped here: nothing has changed
        }
        let device = if store.device_id.is_empty() { random_id() } else { store.device_id };
        all.execute("INSERT OR REPLACE INTO about (name, value) VALUES ('device', ?1), ('moved', ?2)", params![device, now_ms().to_string()]).map_err(said)?;
        all.commit().map_err(said)?;
        if from.is_some() {
            crate::diag::log("history", &format!("moved to its new file: {} entries", ids.len()));
            // Not being able to is no harm: it is never read again as long as the new one is there.
            let _ = std::fs::rename(dir.join(FILE), dir.join(MOVED));
        }
        Ok(())
    }

    /// The old files go after a while, and at once when something is deleted: deleted means gone.
    pub fn clear_out(db: &Connection, dir: &Path, now_at_once: bool) {
        let moved: i64 = db.query_row("SELECT value FROM about WHERE name = 'moved'", [], |r| r.get::<_, String>(0)).ok().and_then(|v| v.parse().ok()).unwrap_or(i64::MAX);
        if !now_at_once && now_ms().saturating_sub(moved) < OLD_FILE_DAYS * DAY {
            return;
        }
        for name in [FILE, MOVED, "history.json.damaged", "history.db.damaged"] {
            let _ = std::fs::remove_file(dir.join(name));
        }
        if let Ok(rd) = std::fs::read_dir(dir.join(TEXTS)) {
            for f in rd.flatten().filter(|f| f.file_name().to_string_lossy().starts_with("film-")) {
                let _ = std::fs::remove_file(f.path());
            }
            let _ = std::fs::remove_dir(dir.join(TEXTS)); // only when nothing else is in it
        }
    }
}

/// Does something with the history. None: it cannot be used right now, or it went wrong.
fn with<T>(app: &AppHandle, st: &mut State, f: impl FnOnce(&Connection, &Path) -> rusqlite::Result<T>) -> Option<T> {
    if st.dir.is_none() {
        st.dir = app.path().app_data_dir().ok();
    }
    let dir = st.dir.clone()?;
    if st.db.is_none() {
        st.db = open_history(&dir);
    }
    match f(st.db.as_ref()?, &dir) {
        Ok(v) => Some(v),
        Err(e) => {
            crate::diag::log("history", &format!("failed: {:?}", e.sqlite_error_code()));
            if damaged(&e) {
                st.db = None; // looked at again, and moved aside, with the next call
            }
            None
        }
    }
}

fn state() -> std::sync::MutexGuard<'static, State> {
    STATE.lock().unwrap_or_else(|e| e.into_inner())
}

const IMAGES: &str = "history-images";

fn is_image_name(n: &str) -> bool {
    n.starts_with("shot-") && n.ends_with(".png") && !n.contains('/') && !n.contains('\\') && !n.contains("..")
}

/// Where screenshot crops are kept, when history is on (else the capture discards its crop).
pub fn image_dir_if_enabled(app: &AppHandle) -> Option<PathBuf> {
    if !state().enabled {
        return None;
    }
    app.path().app_data_dir().ok().map(|d| d.join(IMAGES))
}

/// Delete crops no live entry points to. Ten minutes' grace: a crop is written before its
/// translation finishes and the entry that keeps it is added.
fn sweep_images(db: &Connection, dir: &Path) -> rusqlite::Result<()> {
    let Ok(rd) = std::fs::read_dir(dir.join(IMAGES)) else { return Ok(()) };
    let mut q = db.prepare("SELECT image FROM entries WHERE deleted = 0 AND image <> ''")?;
    let keep = q.query_map([], |r| r.get::<_, String>(0))?.collect::<rusqlite::Result<std::collections::HashSet<_>>>()?;
    for f in rd.flatten() {
        let name = f.file_name().to_string_lossy().into_owned();
        if !is_image_name(&name) || keep.contains(&name) {
            continue;
        }
        let old = f.metadata().and_then(|m| m.modified()).ok().and_then(|t| t.elapsed().ok()).map(|d| d.as_secs() > 600).unwrap_or(true);
        if old {
            let _ = std::fs::remove_file(f.path());
        }
    }
    Ok(())
}

fn image_path(app: &AppHandle, id: &str) -> Option<PathBuf> {
    let p = with(app, &mut state(), |db, dir| {
        let name: Option<String> = db.query_row("SELECT image FROM entries WHERE id = ?1 AND deleted = 0", [id], |r| r.get(0)).optional()?;
        Ok(name.filter(|n| is_image_name(n)).map(|n| dir.join(IMAGES).join(n)))
    })??;
    p.exists().then_some(p)
}

/// A screenshot entry's crop as a data URL, for its thumbnail.
#[tauri::command(async)]
pub fn history_image(app: AppHandle, id: String) -> Option<String> {
    use base64::Engine;
    let bytes = std::fs::read(image_path(&app, &id)?).ok()?;
    Some(format!("data:image/png;base64,{}", base64::engine::general_purpose::STANDARD.encode(bytes)))
}

/// Open the crop full size in the default viewer (Preview).
#[tauri::command]
pub fn history_open_image(app: AppHandle, id: String) {
    if let Some(p) = image_path(&app, &id) {
        #[cfg(target_os = "macos")]
        if let Ok(mut c) = std::process::Command::new("/usr/bin/open").arg(&p).spawn() {
            std::thread::spawn(move || {
                let _ = c.wait();
            });
        }
        #[cfg(not(target_os = "macos"))]
        let _ = p;
    }
}

// ---- The words of a film or a meeting ----

/// One line that was said: when, in seconds from the beginning, its translation and the words themselves.
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
pub struct Line {
    at: u32,
    out: String,
    said: String,
}

fn put_lines(db: &Connection, entry: &str, lines: &[Line]) -> rusqlite::Result<()> {
    let there: i64 = db.query_row("SELECT count(*) FROM lines WHERE entry = ?1", [entry], |r| r.get(0))?;
    let mut put = db.prepare_cached("INSERT INTO lines (entry, at, out, said) VALUES (?1, ?2, ?3, ?4)")?;
    let flat = |s: &str| s.split_whitespace().collect::<Vec<_>>().join(" ");
    for l in lines.iter().take((MAX_LINES - there).max(0) as usize) {
        put.execute(params![entry, l.at, flat(&l.out), flat(&l.said)])?;
    }
    Ok(())
}

/// How it begins, for the list.
fn beginning(lines: &[Line], of: impl Fn(&Line) -> &str) -> String {
    let text = lines.iter().flat_map(|l| of(l).split_whitespace()).collect::<Vec<_>>().join(" ");
    if text.chars().count() <= 300 { text } else { text.chars().take(300).chain(['…']).collect() }
}

/// Whether the words of a film are wanted at all; asked when the subtitles begin.
#[tauri::command(async)]
pub fn history_keeps_subtitles() -> bool {
    let st = state();
    st.enabled && st.subtitles
}

/// Lines of a film, added to its entry; the first ones make it. None: not wanted (any more), or deleted meanwhile.
#[tauri::command(async)]
pub fn history_film(app: AppHandle, id: Option<String>, entry: NewEntry, lines: Vec<Line>) -> Option<String> {
    let id = {
        let mut st = state();
        if !(st.enabled && st.subtitles) {
            return None;
        }
        let days = st.days;
        with(&app, &mut st, |db, _| {
            let id = film(db, id, entry, &lines)?;
            prune(db, days)?;
            Ok(id)
        })??
    };
    changed(&app);
    Some(id)
}

fn film(db: &Connection, id: Option<String>, entry: NewEntry, lines: &[Line]) -> rusqlite::Result<Option<String>> {
    let now = now_ms();
    let made = serde_json::to_string(&steps(entry.made.clone())).unwrap_or_else(|_| "[]".into());
    let all = db.unchecked_transaction()?;
    if let Some(id) = id {
        if all.execute("UPDATE entries SET made = ?2, updated_at = ?3 WHERE id = ?1 AND deleted = 0 AND kind = 'subtitle'", params![id, made, now])? == 0 {
            return Ok(None);
        }
        put_lines(&all, &id, lines)?;
        all.commit()?;
        return Ok(Some(id));
    }
    let Some(last) = lines.last() else { return Ok(None) };
    let e = NewEntry { kind: "subtitle".into(), source: beginning(lines, |l| &l.said), result: beginning(lines, |l| &l.out), ..entry };
    // It began with its first line, not when that was written down.
    let id = put(&all, e, now - i64::from(last.at) * 1000, now)?;
    put_lines(&all, &id, lines)?;
    all.commit()?;
    Ok(Some(id))
}

fn lines_of(db: &Connection, id: &str) -> rusqlite::Result<Vec<Line>> {
    let mut q = db.prepare("SELECT at, out, said FROM lines WHERE entry = ?1 ORDER BY rowid")?;
    let all = q.query_map([id], |r| Ok(Line { at: r.get(0)?, out: r.get(1)?, said: r.get(2)? }))?;
    all.collect()
}

#[tauri::command(async)]
pub fn history_film_lines(app: AppHandle, id: String) -> Vec<Line> {
    with(&app, &mut state(), |db, _| lines_of(db, &id)).unwrap_or_default()
}

// ---- Adding, looking, deleting ----

fn put(db: &Connection, e: NewEntry, created_at: i64, now: i64) -> rusqlite::Result<String> {
    let id = random_id();
    let short = |s: &str, n: usize| s.chars().take(n).collect::<String>();
    // Only a bare name the capture made (shot-*.png): never a path from outside.
    let image = if is_image_name(&e.image) { e.image.as_str() } else { "" };
    let made = serde_json::to_string(&steps(e.made)).unwrap_or_else(|_| "[]".into());
    db.execute(
        "INSERT INTO entries (id, created_at, updated_at, deleted, kind, source, result, source_lang, target_lang, app, title, pinned, image, made)
         VALUES (?1, ?2, ?3, 0, ?4, ?5, ?6, ?7, ?8, ?9, ?10, 0, ?11, ?12)",
        params![id, created_at, now, e.kind, clip(&e.source), clip(&e.result), e.source_lang, e.target_lang, short(&e.app, 200), short(&e.window, 300), image, made],
    )?;
    Ok(id)
}

/// The pictures of these entries (`which` as in `wipe`), to be deleted with them. At once: the sweep
/// spares what is younger than ten minutes.
fn pictures(db: &Connection, which: &str, value: &dyn rusqlite::ToSql) -> rusqlite::Result<Vec<String>> {
    let mut q = db.prepare(&format!("SELECT image FROM entries WHERE deleted = 0 AND image <> '' AND ({which})"))?;
    let all = q.query_map([value], |r| r.get(0))?.collect();
    all
}

fn remove_pictures(dir: &Path, names: &[String]) {
    for name in names.iter().filter(|n| is_image_name(n)) {
        let _ = std::fs::remove_file(dir.join(IMAGES).join(name));
    }
}

/// Wipes what these entries held and marks them deleted (kept as a mark for a later sync). `which` is ours,
/// never something typed: a condition on the entries, with `?1` for `value`.
fn wipe(db: &Connection, which: &str, value: &dyn rusqlite::ToSql) -> rusqlite::Result<usize> {
    let now = now_ms();
    db.execute(&format!("DELETE FROM lines WHERE entry IN (SELECT id FROM entries WHERE deleted = 0 AND ({which}))"), [value])?;
    db.execute(
        &format!("UPDATE entries SET deleted = 1, source = '', result = '', app = '', title = '', image = '', made = '[]', pinned = 0, updated_at = {now} WHERE deleted = 0 AND ({which})"),
        [value],
    )
}

/// Retention: unpinned entries older than `days` are wiped, the marks of deleted ones go after TOMBSTONE_DAYS,
/// and there are never more than MAX_ENTRIES.
fn prune(db: &Connection, days: i64) -> rusqlite::Result<()> {
    let now = now_ms();
    wipe(db, "pinned = 0 AND created_at < ?1", &(now - days * DAY))?;
    db.execute("DELETE FROM entries WHERE deleted = 1 AND updated_at < ?1", [now - TOMBSTONE_DAYS * DAY])?;
    let live: i64 = db.query_row("SELECT count(*) FROM entries WHERE deleted = 0", [], |r| r.get(0))?;
    if live > MAX_ENTRIES {
        wipe(db, "id IN (SELECT id FROM entries WHERE deleted = 0 AND pinned = 0 ORDER BY created_at, rowid LIMIT ?1)", &(live - MAX_ENTRIES))?;
    }
    Ok(())
}

fn changed(app: &AppHandle) {
    let _ = app.emit("history-changed", ());
}

/// The switch and retention from Settings. Turning history off keeps what is stored; the
/// user clears it with "Clear history".
#[tauri::command(async)]
pub fn history_configure(app: AppHandle, enabled: bool, days: i64, subtitles: Option<bool>) {
    let mut st = state();
    st.enabled = enabled;
    st.subtitles = subtitles.unwrap_or(false);
    st.days = days.clamp(1, 3650);
    let days = st.days;
    with(&app, &mut st, |db, dir| {
        prune(db, days)?;
        old::clear_out(db, dir, false);
        sweep_images(db, dir)
    });
}

#[tauri::command(async)]
pub fn history_add(app: AppHandle, entry: NewEntry) -> Option<String> {
    if entry.source.trim().is_empty() && entry.result.trim().is_empty() {
        return None;
    }
    if !entry.result.trim().is_empty() {
        *LAST.lock().unwrap_or_else(|e| e.into_inner()) = Some(LastResult { kind: entry.kind.clone(), text: entry.result.clone() });
    }
    let id = {
        let mut st = state();
        if !st.enabled {
            return None;
        }
        let days = st.days;
        with(&app, &mut st, |db, _| {
            let now = now_ms();
            let id = put(db, entry, now, now)?;
            prune(db, days)?;
            Ok(id)
        })?
    };
    changed(&app);
    Some(id)
}

/// The last result, for "paste the last result again". In memory only, so it is there when no
/// history is kept, and gone when the app quits.
static LAST: Mutex<Option<LastResult>> = Mutex::new(None);

#[derive(Serialize, Clone, Debug, PartialEq)]
pub struct LastResult {
    kind: String,
    text: String,
}

/// After a restart: the newest entry of the history, if one is kept.
#[tauri::command(async)]
pub fn last_result(app: AppHandle) -> Option<LastResult> {
    if let Some(last) = LAST.lock().unwrap_or_else(|e| e.into_inner()).clone() {
        return Some(last);
    }
    let mut st = state();
    if !st.enabled {
        return None;
    }
    with(&app, &mut st, |db, _| newest(db))?
}

/// A film is not something to paste.
fn newest(db: &Connection) -> rusqlite::Result<Option<LastResult>> {
    db.query_row("SELECT kind, result FROM entries WHERE deleted = 0 AND kind <> 'subtitle' AND trim(result) <> '' ORDER BY created_at DESC, rowid DESC LIMIT 1", [], |r| {
        Ok(LastResult { kind: r.get(0)?, text: r.get(1)? })
    })
    .optional()
}

/// Deleted from the history: then it is not pasted again either.
fn forget_last(text: Option<&str>) {
    let mut last = LAST.lock().unwrap_or_else(|e| e.into_inner());
    if text.is_none() || last.as_ref().is_some_and(|l| Some(l.text.as_str()) == text) {
        *last = None;
    }
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Page {
    items: Vec<Entry>,
    total: i64,
}

/// Newest first. `query` matches the texts, the app and the window title, and every word of a film, in capitals
/// or not. `kind` filters by kind; "pinned" lists pinned entries.
fn list(db: &Connection, query: &str, kind: &str, offset: i64, limit: i64) -> rusqlite::Result<Page> {
    const WHICH: &str = "deleted = 0
        AND CASE ?1 WHEN '' THEN 1 WHEN 'all' THEN 1 WHEN 'pinned' THEN pinned WHEN 'voice' THEN kind LIKE 'voice%' WHEN 'text' THEN kind IN ('translate', 'popup', 'enhance') ELSE kind = ?1 END
        AND (?2 = '' OR has(source, ?2) OR has(result, ?2) OR has(app, ?2) OR has(title, ?2)
             OR (kind = 'subtitle' AND EXISTS (SELECT 1 FROM lines WHERE entry = id AND (has(out, ?2) OR has(said, ?2)))))";
    let q = query.trim().to_lowercase();
    let total = db.query_row(&format!("SELECT count(*) FROM entries WHERE {WHICH}"), params![kind, q], |r| r.get(0))?;
    let mut all = db.prepare(&format!("SELECT {COLUMNS} FROM entries WHERE {WHICH} ORDER BY created_at DESC, rowid DESC LIMIT ?3 OFFSET ?4"))?;
    let items = all.query_map(params![kind, q, limit, offset], entry_of)?.collect::<rusqlite::Result<_>>()?;
    Ok(Page { items, total })
}

#[tauri::command(async)]
pub fn history_list(app: AppHandle, query: Option<String>, kind: Option<String>, offset: Option<i64>, limit: Option<i64>) -> Page {
    let (query, kind) = (query.unwrap_or_default(), kind.unwrap_or_default());
    with(&app, &mut state(), |db, _| list(db, &query, &kind, offset.unwrap_or(0).max(0), limit.unwrap_or(50).clamp(0, 500))).unwrap_or(Page { items: vec![], total: 0 })
}

/// Something that is new, different or deleted since a moment, for the copy on the website (src/services/historyCopy.ts).
#[derive(Serialize, Debug)]
#[serde(rename_all = "camelCase")]
pub struct Change {
    id: String,
    created_at: i64,
    updated_at: i64,
    deleted: bool,
    kind: String,
    source: String,
    result: String,
    source_lang: String,
    target_lang: String,
    app: String,
    made: Vec<Step>,
}

/// The oldest change first, after the one that is named. Films stay here, and so do window titles and pictures.
fn changes(db: &Connection, since: i64, after: &str, limit: i64) -> rusqlite::Result<Vec<Change>> {
    let mut all = db.prepare(
        "SELECT id, created_at, updated_at, deleted, kind, source, result, source_lang, target_lang, app, made FROM entries
         WHERE kind <> 'subtitle' AND (updated_at, id) > (?1, ?2) ORDER BY updated_at, id LIMIT ?3",
    )?;
    let found = all
        .query_map(params![since, after, limit], |r| {
            Ok(Change {
                id: r.get(0)?,
                created_at: r.get(1)?,
                updated_at: r.get(2)?,
                deleted: r.get(3)?,
                kind: r.get(4)?,
                source: r.get(5)?,
                result: r.get(6)?,
                source_lang: r.get(7)?,
                target_lang: r.get(8)?,
                app: r.get(9)?,
                made: serde_json::from_str(&r.get::<_, String>(10)?).unwrap_or_default(),
            })
        })?
        .collect();
    found
}

#[tauri::command(async)]
pub fn history_changes(app: AppHandle, since: i64, after: String, limit: i64) -> Vec<Change> {
    with(&app, &mut state(), |db, _| changes(db, since, &after, limit.clamp(1, 200))).unwrap_or_default()
}

/// One dictation, as it was heard.
#[derive(Serialize)]
pub struct Dictation {
    at: i64,
    app: String,
    text: String,
}

/// The newest dictations, for the map of what is said (utils/wordMap.ts).
fn dictations(db: &Connection) -> rusqlite::Result<Vec<Dictation>> {
    let mut all = db.prepare("SELECT created_at, app, substr(CASE source WHEN '' THEN result ELSE source END, 1, 4000) FROM entries WHERE deleted = 0 AND kind IN ('voice', 'voice-original') ORDER BY created_at DESC, rowid DESC LIMIT 3000")?;
    let found = all.query_map([], |r| Ok(Dictation { at: r.get(0)?, app: r.get(1)?, text: r.get(2)? }))?.collect();
    found
}

#[tauri::command(async)]
pub fn history_dictations(app: AppHandle) -> Vec<Dictation> {
    with(&app, &mut state(), |db, _| dictations(db)).unwrap_or_default()
}

#[tauri::command(async)]
pub fn history_delete(app: AppHandle, id: String) {
    with(&app, &mut state(), |db, dir| {
        let text: Option<String> = db.query_row("SELECT result FROM entries WHERE id = ?1 AND deleted = 0", [&id], |r| r.get(0)).optional()?;
        if let Some(text) = text {
            forget_last(Some(&text));
        }
        let shown = pictures(db, "id = ?1", &id)?;
        wipe(db, "id = ?1", &id)?;
        remove_pictures(dir, &shown);
        old::clear_out(db, dir, true);
        sweep_images(db, dir)
    });
    changed(&app);
}

/// A misheard word was put right: the entry, and what "paste the last result again" pastes.
#[tauri::command(async)]
pub fn history_correct(app: AppHandle, id: String, source: String, result: String) {
    with(&app, &mut state(), |db, _| {
        let was: Option<String> = db.query_row("SELECT result FROM entries WHERE id = ?1 AND deleted = 0", [&id], |r| r.get(0)).optional()?;
        if let Some(last) = LAST.lock().unwrap_or_else(|e| e.into_inner()).as_mut().filter(|l| Some(&l.text) == was.as_ref()) {
            last.text = result.clone();
        }
        db.execute("UPDATE entries SET source = ?2, result = ?3, updated_at = ?4 WHERE id = ?1 AND deleted = 0", params![id, clip(&source), clip(&result), now_ms()])
    });
    changed(&app);
}

#[tauri::command(async)]
pub fn history_set_pinned(app: AppHandle, id: String, pinned: bool) {
    with(&app, &mut state(), |db, _| db.execute("UPDATE entries SET pinned = ?2, updated_at = ?3 WHERE id = ?1 AND deleted = 0", params![id, pinned, now_ms()]));
    changed(&app);
}

/// Delete everything (pinned too): every entry becomes a mark without content.
#[tauri::command(async)]
pub fn history_clear(app: AppHandle) {
    with(&app, &mut state(), |db, dir| {
        let shown = pictures(db, "?1", &1)?;
        wipe(db, "?1", &1)?;
        remove_pictures(dir, &shown);
        old::clear_out(db, dir, true);
        sweep_images(db, dir)
    });
    forget_last(None);
    changed(&app);
}

#[cfg(test)]
mod tests {
    use super::*;

    /// A folder of its own, gone at the end.
    struct Dir(PathBuf);
    impl Dir {
        fn new(name: &str) -> Self {
            let d = std::env::temp_dir().join(format!("vt-history-{name}-{}", std::process::id()));
            let _ = std::fs::remove_dir_all(&d);
            std::fs::create_dir_all(&d).unwrap();
            Dir(d)
        }
        fn has(&self, name: &str) -> bool {
            self.0.join(name).exists()
        }
    }
    impl Drop for Dir {
        fn drop(&mut self) {
            let _ = std::fs::remove_dir_all(&self.0);
        }
    }
    fn new(kind: &str, source: &str, result: &str) -> NewEntry {
        NewEntry { kind: kind.into(), source: source.into(), result: result.into(), ..Default::default() }
    }
    fn line(at: u32, out: &str, said: &str) -> Line {
        Line { at, out: out.into(), said: said.into() }
    }
    fn found(db: &Connection, query: &str, kind: &str) -> Vec<String> {
        list(db, query, kind, 0, 500).unwrap().items.into_iter().map(|e| e.result).collect()
    }

    /// As 1.0.128 wrote it: ordinary, pinned, with a crop, deleted, and a film with its file.
    fn as_before(d: &Dir) {
        let now = now_ms();
        let e = |id: &str, at: i64, more: serde_json::Value| {
            let mut v = serde_json::json!({ "id": id, "createdAt": now - at, "updatedAt": now - at, "kind": "voice", "source": "asal", "result": format!("hasil {id}") });
            v.as_object_mut().unwrap().extend(more.as_object().unwrap().clone());
            v
        };
        let store = serde_json::json!({ "version": 1, "deviceId": "dev", "entries": [
            e("a", 5000, serde_json::json!({ "pinned": true, "sourceLang": "id", "targetLang": "en", "app": "Slack", "window": "umum" })),
            e("b", 4000, serde_json::json!({ "image": "shot-1.png", "kind": "screenshot", "made": [{ "did": "heard", "by": "live-id", "at": "here", "ms": 210 }] })),
            e("c", 3000, serde_json::json!({ "deleted": true, "source": "", "result": "" })),
            e("f0", 2000, serde_json::json!({ "kind": "subtitle", "text": "film-f0.txt", "result": "Halo." })),
            e("g", 1000, serde_json::json!({ "kind": "subtitle", "text": "film-../../etc.txt", "result": "Aneh." })),
        ] });
        std::fs::write(d.0.join(old::FILE), store.to_string()).unwrap();
        std::fs::create_dir_all(d.0.join(old::TEXTS)).unwrap();
        std::fs::write(d.0.join(old::TEXTS).join("film-f0.txt"), "3\tHalo.\tHello.\n65\tCuaca buruk.\tBad weather.\nnot a line\n").unwrap();
    }

    #[test]
    fn what_changed_is_told_once_and_never_a_film() {
        let d = Dir::new("changes");
        let db = open_history(&d.0).unwrap();
        for (id, kind, at) in [("b", "voice", 10), ("a", "translate", 10), ("c", "popup", 20), ("f", "subtitle", 15)] {
            db.execute("INSERT INTO entries (id, created_at, updated_at, kind, source, result, source_lang, target_lang, app, title, image, made) VALUES (?1, 1, ?3, ?2, 'asal', 'hasil', 'id', 'en', 'Slack', 'rahasia', '', '[{\"did\":\"heard\",\"by\":\"live-id\",\"at\":\"here\",\"ms\":210}]')", params![id, kind, at]).unwrap();
        }
        let ids = |since, after: &str, limit| changes(&db, since, after, limit).unwrap().into_iter().map(|c| c.id).collect::<Vec<_>>();
        assert_eq!(ids(0, "", 50), ["a", "b", "c"]);
        assert_eq!((ids(0, "", 1), ids(10, "a", 50), ids(20, "c", 50)), (vec!["a".into()], vec!["b".to_string(), "c".into()], vec![]));
        assert!(!serde_json::to_string(&changes(&db, 0, "", 50).unwrap()).unwrap().contains("rahasia"), "window titles stay here");
        assert_eq!(changes(&db, 0, "", 1).unwrap()[0].made, [Step { did: "heard".into(), by: "live-id".into(), at: "here".into(), ms: 210 }]);
        wipe(&db, "id = ?1", &"a").unwrap();
        let gone = changes(&db, 20, "c", 50).unwrap();
        assert!(gone.len() == 1 && gone[0].id == "a" && gone[0].deleted && gone[0].source.is_empty(), "deleted: told, without what it said");
    }

    #[test]
    fn the_history_from_before_is_moved_whole_and_only_once() {
        let d = Dir::new("move");
        as_before(&d);
        let db = open_history(&d.0).unwrap();
        assert!(!d.has(old::FILE) && d.has(old::MOVED), "the old file is kept, under another name");
        let page = list(&db, "", "", 0, 50).unwrap();
        assert_eq!((page.total, page.items.iter().map(|e| e.id.as_str()).collect::<Vec<_>>()), (4, vec!["g", "f0", "b", "a"]), "newest first, the deleted one not");
        let (b, a) = (&page.items[2], &page.items[3]);
        assert_eq!((a.pinned, a.source_lang.as_str(), a.target_lang.as_str(), a.app.as_str(), a.window.as_str(), a.source.as_str()), (true, "id", "en", "Slack", "umum", "asal"));
        assert_eq!((b.image.as_str(), b.kind.as_str(), b.made[0].by.as_str(), b.made[0].ms), ("shot-1.png", "screenshot", "live-id", 210));
        assert_eq!(lines_of(&db, "f0").unwrap(), [line(3, "Halo.", "Hello."), line(65, "Cuaca buruk.", "Bad weather.")]);
        assert!(lines_of(&db, "g").unwrap().is_empty(), "a name that leads elsewhere is not followed");
        let mark: i64 = db.query_row("SELECT count(*) FROM entries WHERE deleted = 1", [], |r| r.get(0)).unwrap();
        assert_eq!(mark, 1);
        // Something new, and the app starts again: nothing comes twice, nothing is lost.
        put(&db, new("voice", "", "baru"), now_ms(), now_ms()).unwrap();
        drop(db);
        let db = open_history(&d.0).unwrap();
        assert_eq!(list(&db, "", "", 0, 50).unwrap().total, 5);
        assert_eq!(lines_of(&db, "f0").unwrap().len(), 2);
        #[cfg(unix)]
        assert_eq!(std::os::unix::fs::PermissionsExt::mode(&std::fs::metadata(d.0.join(FILE)).unwrap().permissions()) & 0o777, 0o600);
    }

    #[test]
    fn a_new_file_that_breaks_gives_back_what_the_old_one_had() {
        let d = Dir::new("break");
        as_before(&d);
        drop(open_history(&d.0).unwrap());
        std::fs::write(d.0.join(FILE), "this is not a database, it is something else altogether".repeat(200)).unwrap();
        let db = open_history(&d.0).unwrap();
        assert!(d.has("history.db.damaged"), "kept aside, not written over");
        assert_eq!(list(&db, "", "", 0, 50).unwrap().total, 4);
        assert_eq!(lines_of(&db, "f0").unwrap().len(), 2);
    }

    #[test]
    fn what_cannot_be_read_is_never_taken_for_an_empty_history() {
        let d = Dir::new("read");
        std::fs::create_dir(d.0.join(old::FILE)).unwrap(); // there, but not readable
        assert!(open_history(&d.0).is_none());
        std::fs::remove_dir(d.0.join(old::FILE)).unwrap();
        // Readable the next time: it is moved then.
        as_before(&d);
        assert_eq!(list(&open_history(&d.0).unwrap(), "", "", 0, 50).unwrap().total, 4);

        let d = Dir::new("half");
        std::fs::write(d.0.join(old::FILE), r#"{"version":1,"deviceId":"a","entries":[{"id":"1","#).unwrap();
        assert_eq!(list(&open_history(&d.0).unwrap(), "", "", 0, 50).unwrap().total, 0);
        assert!(d.has("history.json.damaged") && !d.has(old::FILE));

        // And somebody who never had one.
        let d = Dir::new("first");
        assert_eq!(list(&open_history(&d.0).unwrap(), "", "", 0, 50).unwrap().total, 0);
        assert!(d.has(FILE) && !d.has(old::MOVED));
    }

    /// Files as they were made by the versions that are out: never changed, only added to.
    const MADE_BY: &[(&str, &str)] = &[("1.0.129 to 1.0.139", r#"
        CREATE TABLE entries (
          id TEXT PRIMARY KEY, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL, deleted INTEGER NOT NULL DEFAULT 0,
          kind TEXT NOT NULL, source TEXT NOT NULL, result TEXT NOT NULL, source_lang TEXT NOT NULL, target_lang TEXT NOT NULL,
          app TEXT NOT NULL, title TEXT NOT NULL, pinned INTEGER NOT NULL DEFAULT 0, image TEXT NOT NULL, made TEXT NOT NULL);
        CREATE INDEX entries_by_time ON entries (deleted, created_at);
        CREATE TABLE lines (entry TEXT NOT NULL, at INTEGER NOT NULL, out TEXT NOT NULL, said TEXT NOT NULL);
        CREATE INDEX lines_of ON lines (entry);
        CREATE TABLE about (name TEXT PRIMARY KEY, value TEXT NOT NULL);
        INSERT INTO about VALUES ('device', 'd'), ('moved', '1');
        INSERT INTO entries VALUES ('a1', 5, 6, 0, 'voice', 'kucing', 'a cat', 'id', 'en', 'Mail', 'Inbox', 1, '', '[{"did":"heard","by":"x","at":"here","ms":7}]');
        INSERT INTO entries VALUES ('a2', 4, 4, 0, 'subtitle', 'Hello.', 'Halo.', 'en', 'id', '', '', 0, '', '[]');
        INSERT INTO lines VALUES ('a2', 3, 'Halo.', 'Hello.');"#)];

    #[test]
    fn a_file_from_every_version_opens_with_all_it_had() {
        for (version, sql) in MADE_BY {
            let d = Dir::new("versions");
            Connection::open(d.0.join(FILE)).unwrap().execute_batch(sql).unwrap();
            for _ in 0..2 {
                let db = open_history(&d.0).expect(version);
                let all = list(&db, "", "", 0, 9).unwrap().items;
                assert_eq!(all.iter().map(|e| (e.id.as_str(), e.result.as_str(), e.pinned)).collect::<Vec<_>>(), [("a1", "a cat", true), ("a2", "Halo.", false)], "{version}");
                assert_eq!((all[0].window.as_str(), all[0].made[0].ms, lines_of(&db, "a2").unwrap().len()), ("Inbox", 7, 1), "{version}");
                assert_eq!(db.query_row("PRAGMA user_version", [], |r| r.get::<_, i64>(0)).unwrap(), SCHEMA.len() as i64);
            }
            put(&open_history(&d.0).unwrap(), new("voice", "", "baru"), 10, 10).unwrap();
        }
    }

    #[test]
    fn a_file_of_a_newer_app_can_still_be_used() {
        let d = Dir::new("newer");
        put(&open_history(&d.0).unwrap(), new("voice", "", "lama"), 1_000, 1_000).unwrap();
        Connection::open(d.0.join(FILE)).unwrap().execute_batch(
            "ALTER TABLE entries ADD COLUMN mood TEXT NOT NULL DEFAULT ''; ALTER TABLE lines ADD COLUMN who TEXT NOT NULL DEFAULT ''; ALTER TABLE about ADD COLUMN x INTEGER;
             CREATE TABLE later (a TEXT); PRAGMA user_version = 99;").unwrap();
        let db = open_history(&d.0).unwrap();
        let id = put(&db, new("subtitle", "", "baru"), 2_000, 2_000).unwrap();
        put_lines(&db, &id, &[Line { at: 1, out: "Halo.".into(), said: String::new() }]).unwrap();
        assert_eq!(found(&db, "", ""), ["baru", "lama"]);
        assert_eq!(lines_of(&db, &id).unwrap().len(), 1);
        assert_eq!(db.query_row("PRAGMA user_version", [], |r| r.get::<_, i64>(0)).unwrap(), 99, "not turned back");
    }

    #[test]
    fn a_step_is_done_whole_or_not_at_all() {
        let d = Dir::new("step");
        let db = open_history(&d.0).unwrap();
        put(&db, new("voice", "", "tetap ada"), 1_000, 1_000).unwrap();
        let version = || db.query_row("PRAGMA user_version", [], |r| r.get::<_, i64>(0)).unwrap();
        let had = version();
        let columns = || db.query_row("SELECT count(*) FROM pragma_table_info('entries')", [], |r| r.get::<_, i64>(0)).unwrap();
        let before = columns();
        let with = |last: &'static str| { let mut all = SCHEMA.to_vec(); all.push(last); all };
        assert!(bring_up(&db, &with("ALTER TABLE entries ADD COLUMN mood TEXT NOT NULL DEFAULT ''; UPDATE nowhere SET a = 1;")).is_err());
        assert_eq!((version(), columns(), found(&db, "", "").len()), (had, before, 1), "as if nothing had been tried");
        bring_up(&db, &with("ALTER TABLE entries ADD COLUMN mood TEXT NOT NULL DEFAULT 'calm';")).unwrap();
        bring_up(&db, &with("this is not looked at again")).unwrap();
        assert_eq!((version(), columns()), (had + 1, before + 1));
        assert_eq!(db.query_row("SELECT mood FROM entries", [], |r| r.get::<_, String>(0)).unwrap(), "calm");
        assert_eq!(found(&db, "", ""), ["tetap ada"]);
        // Something is kept in another way from now on: beside the old one and filled from it. The app of before goes on.
        let mut all = with("");
        all.push("ALTER TABLE entries ADD COLUMN words INTEGER NOT NULL DEFAULT 0; UPDATE entries SET words = 1 + length(result) - length(replace(result, ' ', ''));");
        bring_up(&db, &all).unwrap();
        let words = |text: &str| db.query_row("SELECT words FROM entries WHERE result = ?1", [text], |r| r.get::<_, i64>(0)).unwrap();
        put(&db, new("voice", "", "dari versi lama"), 2_000, 2_000).unwrap();
        assert_eq!((words("tetap ada"), words("dari versi lama")), (2, 0), "filled for what was there, its default for what an older app adds");
        assert_eq!(found(&db, "", ""), ["dari versi lama", "tetap ada"]);
    }

    #[test]
    fn deleted_means_gone_from_every_file() {
        let d = Dir::new("gone");
        as_before(&d);
        let db = open_history(&d.0).unwrap();
        let id = put(&db, new("translate", "rahasiakukuku", "mysecretsecret"), now_ms(), now_ms()).unwrap();
        old::clear_out(&db, &d.0, false);
        assert!(d.has(old::MOVED), "not yet");
        wipe(&db, "id = ?1", &id).unwrap();
        old::clear_out(&db, &d.0, true);
        assert!(!d.has(old::MOVED) && !d.has(old::TEXTS));
        assert_eq!(list(&db, "secret", "", 0, 50).unwrap().total, 0);
        wipe(&db, "?1", &1).unwrap();
        let left: (i64, i64) = db.query_row("SELECT (SELECT count(*) FROM entries WHERE source || result || app || title || image <> ''), (SELECT count(*) FROM lines)", [], |r| Ok((r.get(0)?, r.get(1)?))).unwrap();
        assert_eq!(left, (0, 0));
        drop(db);
        let bytes = std::fs::read(d.0.join(FILE)).unwrap();
        for word in ["rahasiakukuku", "mysecretsecret", "Cuaca buruk"] {
            assert!(!bytes.windows(word.len()).any(|w| w == word.as_bytes()), "{word} is still in the file");
        }
    }

    #[test]
    fn a_film_is_one_entry_and_is_found_by_any_word_in_it() {
        let d = Dir::new("film");
        let db = open_history(&d.0).unwrap();
        let player = || NewEntry { app: "Player".into(), made: vec![Step { did: "heard".into(), by: "live-en".into(), at: "here".into(), ms: 5 }], ..Default::default() };
        assert_eq!(film(&db, None, player(), &[]).unwrap(), None, "nothing was said");
        let id = film(&db, None, player(), &[line(3, "Halo.\tApa\nkabar?", "Hello. How are you?"), line(6, "Baik.", "Fine.")]).unwrap().unwrap();
        assert_eq!(film(&db, Some(id.clone()), player(), &[line(65, "Sampai jumpa di Élysée.", "See you.")]).unwrap().as_ref(), Some(&id));
        let page = list(&db, "", "subtitle", 0, 50).unwrap();
        let e = &page.items[0];
        assert_eq!((page.total, e.result.as_str(), e.source.as_str(), e.app.as_str(), e.made[0].by.as_str()), (1, "Halo. Apa kabar? Baik.", "Hello. How are you? Fine.", "Player", "live-en"));
        assert!(e.updated_at - e.created_at >= 6000, "it began with its first line");
        assert_eq!(lines_of(&db, &id).unwrap()[0], line(3, "Halo. Apa kabar?", "Hello. How are you?"));
        for q in ["jumpa", "SEE YOU", "élysée", "ÉLYSÉE", "player"] {
            assert_eq!(list(&db, q, "", 0, 50).unwrap().total, 1, "{q}");
        }
        assert_eq!(list(&db, "bandung", "", 0, 50).unwrap().total, 0);
        assert_eq!(newest(&db).unwrap(), None, "not something to paste again");
        wipe(&db, "id = ?1", &id).unwrap();
        assert_eq!(film(&db, Some(id), player(), &[line(70, "a", "b")]).unwrap(), None, "deleted while it went on: nothing is written any more");
        assert_eq!(db.query_row("SELECT count(*) FROM lines", [], |r| r.get::<_, i64>(0)).unwrap(), 0);
    }

    #[test]
    fn found_by_kind_words_and_page() {
        let d = Dir::new("list");
        let db = open_history(&d.0).unwrap();
        for (i, (kind, text)) in [("translate", "satu"), ("popup", "DUA %"), ("voice", "tiga"), ("voice-original", "empat"), ("screenshot", "lima_"), ("enhance", "enam 100%")].iter().enumerate() {
            put(&db, new(kind, "", text), 1_000 + i as i64, 1).unwrap();
        }
        assert_eq!(found(&db, "", "text"), ["enam 100%", "DUA %", "satu"]);
        assert_eq!(found(&db, "", "voice"), ["empat", "tiga"]);
        assert_eq!(found(&db, " dua ", ""), ["DUA %"]);
        assert_eq!(found(&db, "%", ""), ["enam 100%", "DUA %"], "the sign itself, not anything");
        assert_eq!(found(&db, "'; DROP TABLE entries; --", ""), Vec::<String>::new());
        assert_eq!(list(&db, "", "all", 1, 2).unwrap().items.iter().map(|e| e.result.as_str()).collect::<Vec<_>>(), ["lima_", "empat"]);
        assert_eq!(newest(&db).unwrap().unwrap().text, "enam 100%");
        put(&db, new("voice", "yang terdengar", "what was heard"), 2_000, 1).unwrap();
        assert_eq!(dictations(&db).unwrap().iter().map(|d| (d.at, d.text.as_str())).collect::<Vec<_>>(), [(2_000, "yang terdengar"), (1_003, "empat"), (1_002, "tiga")], "as it was said, no other kind");
    }

    #[test]
    fn old_ones_go_pinned_ones_stay_and_there_is_an_end() {
        let d = Dir::new("prune");
        let db = open_history(&d.0).unwrap();
        let now = now_ms();
        let keep = put(&db, new("voice", "", "disematkan"), now - 400 * DAY, now).unwrap();
        db.execute("UPDATE entries SET pinned = 1 WHERE id = ?1", [&keep]).unwrap();
        put(&db, new("voice", "", "lama"), now - 91 * DAY, now).unwrap();
        put(&db, new("voice", "", "baru"), now - 89 * DAY, now).unwrap();
        prune(&db, 90).unwrap();
        assert_eq!(found(&db, "", ""), ["baru", "disematkan"]);
        db.execute("UPDATE entries SET updated_at = ?1 WHERE deleted = 1", [now - 31 * DAY]).unwrap();
        prune(&db, 90).unwrap();
        assert_eq!(db.query_row("SELECT count(*) FROM entries", [], |r| r.get::<_, i64>(0)).unwrap(), 2, "the mark is gone as well");
        let all = db.unchecked_transaction().unwrap();
        for i in 0..MAX_ENTRIES + 3 {
            put(&all, new("voice", "asal kalimat yang biasa", &format!("n{i}")), now - 80 * DAY + i, now).unwrap();
        }
        all.commit().unwrap();
        let t = std::time::Instant::now();
        prune(&db, 90).unwrap();
        assert_eq!(list(&db, "", "", 0, 1).unwrap().total, MAX_ENTRIES);
        assert!(found(&db, "disematkan", "").len() == 1 && found(&db, "baru", "").is_empty(), "the oldest first, never a pinned one");
        println!("cut to size and searched {MAX_ENTRIES} entries three times in {:?}", t.elapsed());
        let t = std::time::Instant::now();
        put(&db, new("voice", "", "satu lagi"), now, now).unwrap();
        prune(&db, 90).unwrap();
        println!("one more entry with {MAX_ENTRIES} there: {:?}", t.elapsed());
    }

    #[test]
    fn how_it_was_made_is_kept_short() {
        let made = steps(vec![Step { did: "heard".into(), by: "x".repeat(500), at: "here".into(), ms: 9 }; 9]);
        assert_eq!((made.len(), made[0].by.len(), made[0].ms), (6, 80, 9));
    }
}
