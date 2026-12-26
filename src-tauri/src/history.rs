//! Translation history, kept on this device only.
//!
//! One JSON file in the app's data folder (`history.json`), loaded once and rewritten
//! atomically on each change. Small by design: a few thousand short texts.
//!
//! Built to sync later without a rewrite. Every entry has a random id, its own `updated_at`
//! and a `deleted` tombstone instead of disappearing, so two devices can be merged entry by
//! entry ("newest updated_at wins"). A deleted entry keeps no text. The file also carries a
//! device id. Nothing here talks to a server: a sync adapter (accounts, end-to-end encrypted,
//! see the plan) would read `changes_since` and apply remote entries through `merge`.
//!
//! What was heard and shown by the subtitles is one entry for a film or a meeting. Its words are far too many
//! for this file, which is written anew with every change: they are in a file of their own, as a screenshot
//! is (`history-texts`), and lines are only ever added to it.
//!
//! Recording is gated HERE (`configure`), not in each window, so the voice overlay and the
//! main window obey the same switch.

use serde::{Deserialize, Serialize};
use std::path::PathBuf;
use std::sync::Mutex;
use tauri::{AppHandle, Emitter, Manager};

const FILE: &str = "history.json";
/// Hard cap on live entries; the oldest unpinned ones go first.
const MAX_ENTRIES: usize = 5000;
/// Tombstones are only needed until a sync could have seen them.
const TOMBSTONE_DAYS: i64 = 30;
/// One text field is never stored longer than this (characters).
const MAX_TEXT: usize = 20_000;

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

#[derive(Serialize, Deserialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct Entry {
    pub id: String,
    pub created_at: i64,
    pub updated_at: i64,
    #[serde(default)]
    pub deleted: bool,
    /// translate | popup | enhance | voice | voice-original | screenshot | subtitle
    pub kind: String,
    pub source: String,
    pub result: String,
    #[serde(default)]
    pub source_lang: String,
    #[serde(default)]
    pub target_lang: String,
    /// The app it happened in, and its window (a browser's tab title).
    #[serde(default)]
    pub app: String,
    #[serde(default)]
    pub window: String,
    #[serde(default)]
    pub pinned: bool,
    /// A screenshot entry's crop: a file name in the history images folder.
    #[serde(default)]
    pub image: String,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub made: Vec<Step>,
    /// Where the words of a film are: a file name in the folder for them. `source` and `result` hold how it begins.
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub text: String,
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

#[derive(Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
struct Store {
    version: u32,
    device_id: String,
    entries: Vec<Entry>,
}

struct State {
    path: Option<PathBuf>,
    store: Option<Store>,
    enabled: bool,
    days: i64,
    /// The words of films and meetings as well: only when somebody asked for it.
    subtitles: bool,
}

static STATE: Mutex<State> = Mutex::new(State { path: None, store: None, enabled: true, days: 90, subtitles: false });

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

fn load(app: &AppHandle, st: &mut State) {
    if st.store.is_some() {
        return;
    }
    let path = app.path().app_data_dir().ok().map(|d| d.join(FILE));
    let Some(store) = path.as_deref().map_or_else(|| Some(empty_store()), read_store) else {
        return; // unreadable right now: no store, so nothing is written over it either
    };
    st.path = path;
    st.store = Some(store);
}

fn empty_store() -> Store {
    Store { version: 1, device_id: random_id(), entries: Vec::new() }
}

/// The history on disk. A file that is there but cannot be used must never look like an empty
/// history: the next save would replace it, and sweep away every screenshot it points to.
/// None = it could not be read this time (locked by a backup or a virus scanner), try again
/// later. Damaged = moved aside as `history.json.damaged`, then start empty.
fn read_store(path: &std::path::Path) -> Option<Store> {
    let bytes = match std::fs::read(path) {
        Ok(b) => b,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Some(empty_store()),
        Err(e) => {
            crate::diag::log("history", &format!("not readable now: {:?}", e.kind()));
            return None;
        }
    };
    if let Ok(store) = serde_json::from_slice::<Store>(&bytes) {
        return Some(store);
    }
    crate::diag::log("history", "file damaged, moved aside");
    std::fs::rename(path, path.with_extension("json.damaged")).ok()?;
    Some(empty_store())
}

const IMAGES: &str = "history-images";

fn is_image_name(n: &str) -> bool {
    n.starts_with("shot-") && n.ends_with(".png") && !n.contains('/') && !n.contains('\\') && !n.contains("..")
}

/// Where screenshot crops are kept, when history is on (else the capture discards its crop).
pub fn image_dir_if_enabled(app: &AppHandle) -> Option<PathBuf> {
    let st = STATE.lock().unwrap_or_else(|e| e.into_inner());
    if !st.enabled {
        return None;
    }
    app.path().app_data_dir().ok().map(|d| d.join(IMAGES))
}

/// Delete crops no live entry points to. Ten minutes' grace: a crop is written before its
/// translation finishes and the entry that keeps it is added.
fn sweep_images(st: &State) {
    let (Some(path), Some(store)) = (&st.path, &st.store) else { return };
    let Some(dir) = path.parent().map(|d| d.join(IMAGES)) else { return };
    let Ok(rd) = std::fs::read_dir(&dir) else { return };
    let keep: std::collections::HashSet<&str> =
        store.entries.iter().filter(|e| !e.deleted && !e.image.is_empty()).map(|e| e.image.as_str()).collect();
    for f in rd.flatten() {
        let name = f.file_name().to_string_lossy().into_owned();
        if !is_image_name(&name) || keep.contains(name.as_str()) {
            continue;
        }
        let old = f.metadata().and_then(|m| m.modified()).ok().and_then(|t| t.elapsed().ok()).map(|d| d.as_secs() > 600).unwrap_or(true);
        if old {
            let _ = std::fs::remove_file(f.path());
        }
    }
}

fn image_path(app: &AppHandle, id: &str) -> Option<PathBuf> {
    let mut st = STATE.lock().unwrap_or_else(|e| e.into_inner());
    load(app, &mut st);
    let name = st.store.as_ref()?.entries.iter().find(|e| e.id == id && !e.deleted)?.image.clone();
    if !is_image_name(&name) {
        return None;
    }
    let p = st.path.as_ref()?.parent()?.join(IMAGES).join(name);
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

fn save(st: &State) {
    sweep_images(st);
    if let (Some(dir), Some(store)) = (texts_dir(st), &st.store) {
        sweep_texts(&dir, store);
    }
    let (Some(path), Some(store)) = (&st.path, &st.store) else { return };
    if let Some(dir) = path.parent() {
        let _ = std::fs::create_dir_all(dir);
    }
    let Ok(bytes) = serde_json::to_vec(store) else { return };
    // Write then rename: a crash mid-write never leaves a half file behind.
    let tmp = path.with_extension("json.tmp");
    if std::fs::write(&tmp, bytes).is_ok() {
        // For this user of the computer only.
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let _ = std::fs::set_permissions(&tmp, std::fs::Permissions::from_mode(0o600));
        }
        let _ = std::fs::rename(&tmp, path);
    }
}

// ---- The words of a film or a meeting ----

const TEXTS: &str = "history-texts";
/// Ten hours of talk are about half of this.
const MAX_TEXT_FILE: u64 = 2 * 1024 * 1024;

fn is_text_name(n: &str) -> bool {
    n.strip_prefix("film-").and_then(|n| n.strip_suffix(".txt")).is_some_and(|id| !id.is_empty() && id.chars().all(|c| c.is_ascii_hexdigit()))
}

fn texts_dir(st: &State) -> Option<PathBuf> {
    st.path.as_ref()?.parent().map(|d| d.join(TEXTS))
}

/// Deleted means gone: a file no live entry points to goes at once.
fn sweep_texts(dir: &std::path::Path, store: &Store) {
    let Ok(rd) = std::fs::read_dir(dir) else { return };
    let keep: std::collections::HashSet<&str> = store.entries.iter().filter(|e| !e.deleted && !e.text.is_empty()).map(|e| e.text.as_str()).collect();
    for f in rd.flatten() {
        let name = f.file_name().to_string_lossy().into_owned();
        if is_text_name(&name) && !keep.contains(name.as_str()) {
            let _ = std::fs::remove_file(f.path());
        }
    }
}

/// One line that was said: when, in seconds from the beginning, its translation and the words themselves.
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
pub struct Line {
    at: u32,
    out: String,
    said: String,
}

fn add_lines(file: &std::path::Path, lines: &[Line]) -> std::io::Result<()> {
    use std::io::Write;
    if let Some(dir) = file.parent() {
        std::fs::create_dir_all(dir)?;
    }
    let mut open = std::fs::OpenOptions::new();
    open.create(true).append(true);
    #[cfg(unix)]
    std::os::unix::fs::OpenOptionsExt::mode(&mut open, 0o600);
    let mut f = open.open(file)?;
    if f.metadata()?.len() > MAX_TEXT_FILE {
        return Ok(());
    }
    let flat = |s: &str| s.split_whitespace().collect::<Vec<_>>().join(" ");
    let all: String = lines.iter().map(|l| format!("{}\t{}\t{}\n", l.at, flat(&l.out), flat(&l.said))).collect();
    f.write_all(all.as_bytes())
}

fn read_lines(file: &std::path::Path) -> Vec<Line> {
    let text = std::fs::read(file).map(|b| String::from_utf8_lossy(&b).into_owned()).unwrap_or_default();
    text.lines()
        .filter_map(|l| {
            let mut parts = l.splitn(3, '\t');
            Some(Line { at: parts.next()?.parse().ok()?, out: parts.next()?.to_string(), said: parts.next().unwrap_or("").to_string() })
        })
        .collect()
}

/// How it begins, for the list.
fn beginning(lines: &[Line], of: impl Fn(&Line) -> &str) -> String {
    let text = lines.iter().flat_map(|l| of(l).split_whitespace()).collect::<Vec<_>>().join(" ");
    if text.chars().count() <= 300 { text } else { text.chars().take(300).chain(['…']).collect() }
}

/// Whether the words of a film are wanted at all; asked when the subtitles begin.
#[tauri::command(async)]
pub fn history_keeps_subtitles() -> bool {
    let st = STATE.lock().unwrap_or_else(|e| e.into_inner());
    st.enabled && st.subtitles
}

/// Lines of a film, added to its entry; the first ones make it. None: not wanted (any more), or deleted meanwhile.
#[tauri::command(async)]
pub fn history_film(app: AppHandle, id: Option<String>, entry: NewEntry, lines: Vec<Line>) -> Option<String> {
    let id = {
        let mut st = STATE.lock().unwrap_or_else(|e| e.into_inner());
        if !(st.enabled && st.subtitles) {
            return None;
        }
        load(&app, &mut st);
        let (dir, days) = (texts_dir(&st)?, st.days);
        let store = st.store.as_mut()?;
        let id = film(store, &dir, id, entry, &lines)?;
        prune(store, days);
        save(&st);
        id
    };
    changed(&app);
    Some(id)
}

fn film(store: &mut Store, dir: &std::path::Path, id: Option<String>, entry: NewEntry, lines: &[Line]) -> Option<String> {
    let now = now_ms();
    if let Some(id) = id {
        let e = store.entries.iter_mut().find(|e| e.id == id && !e.deleted && is_text_name(&e.text))?;
        add_lines(&dir.join(&e.text), lines).ok()?;
        e.made = steps(entry.made);
        e.updated_at = now;
        return Some(id);
    }
    if lines.is_empty() {
        return None;
    }
    let id = random_id();
    let text = format!("film-{id}.txt");
    add_lines(&dir.join(&text), lines).ok()?;
    store.entries.push(Entry {
        id: id.clone(),
        // It began with its first line, not when that was written down.
        created_at: now - i64::from(lines[lines.len() - 1].at) * 1000,
        updated_at: now,
        deleted: false,
        kind: "subtitle".into(),
        source: beginning(lines, |l| &l.said),
        result: beginning(lines, |l| &l.out),
        source_lang: entry.source_lang,
        target_lang: entry.target_lang,
        app: entry.app.chars().take(200).collect(),
        window: entry.window.chars().take(300).collect(),
        pinned: false,
        image: String::new(),
        made: steps(entry.made),
        text,
    });
    Some(id)
}

#[tauri::command(async)]
pub fn history_film_lines(app: AppHandle, id: String) -> Vec<Line> {
    let mut st = STATE.lock().unwrap_or_else(|e| e.into_inner());
    load(&app, &mut st);
    let name = st.store.as_ref().and_then(|s| s.entries.iter().find(|e| e.id == id && !e.deleted)).map(|e| e.text.clone()).unwrap_or_default();
    texts_dir(&st).filter(|_| is_text_name(&name)).map(|d| read_lines(&d.join(name))).unwrap_or_default()
}

/// Wipe an entry's content and mark it deleted (kept as a tombstone for a later sync).
fn tombstone(e: &mut Entry, now: i64) {
    e.deleted = true;
    e.source.clear();
    e.result.clear();
    e.window.clear();
    e.image.clear();
    e.made.clear();
    e.text.clear();
    e.pinned = false;
    e.updated_at = now;
}

/// Retention: unpinned entries older than `days` become tombstones, tombstones older than
/// TOMBSTONE_DAYS are dropped, and the live set is capped at MAX_ENTRIES.
fn prune(store: &mut Store, days: i64) {
    let now = now_ms();
    let day = 86_400_000i64;
    for e in store.entries.iter_mut() {
        if !e.deleted && !e.pinned && now - e.created_at > days * day {
            tombstone(e, now);
        }
    }
    store.entries.retain(|e| !(e.deleted && now - e.updated_at > TOMBSTONE_DAYS * day));
    let live = store.entries.iter().filter(|e| !e.deleted).count();
    if live > MAX_ENTRIES {
        let mut extra = live - MAX_ENTRIES;
        // Entries are kept oldest first.
        for e in store.entries.iter_mut() {
            if extra == 0 {
                break;
            }
            if !e.deleted && !e.pinned {
                tombstone(e, now);
                extra -= 1;
            }
        }
    }
}

fn changed(app: &AppHandle) {
    let _ = app.emit("history-changed", ());
}

/// The switch and retention from Settings. Turning history off keeps what is stored; the
/// user clears it with "Clear history".
#[tauri::command(async)]
pub fn history_configure(app: AppHandle, enabled: bool, days: i64, subtitles: Option<bool>) {
    let mut st = STATE.lock().unwrap_or_else(|e| e.into_inner());
    st.enabled = enabled;
    st.subtitles = subtitles.unwrap_or(false);
    st.days = days.clamp(1, 3650);
    load(&app, &mut st);
    let days = st.days;
    if let Some(store) = st.store.as_mut() {
        prune(store, days);
    }
    save(&st);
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
        let mut st = STATE.lock().unwrap_or_else(|e| e.into_inner());
        if !st.enabled {
            return None;
        }
        load(&app, &mut st);
        let days = st.days;
        let store = st.store.as_mut()?;
        let now = now_ms();
        let id = random_id();
        store.entries.push(Entry {
            id: id.clone(),
            created_at: now,
            updated_at: now,
            deleted: false,
            kind: entry.kind,
            source: clip(&entry.source),
            result: clip(&entry.result),
            source_lang: entry.source_lang,
            target_lang: entry.target_lang,
            app: entry.app.chars().take(200).collect(),
            window: entry.window.chars().take(300).collect(),
            pinned: false,
            // Only a bare name the capture made (shot-*.png): never a path from outside.
            image: if is_image_name(&entry.image) { entry.image } else { String::new() },
            made: steps(entry.made),
            text: String::new(),
        });
        prune(store, days);
        save(&st);
        id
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
    let mut st = STATE.lock().unwrap_or_else(|e| e.into_inner());
    if !st.enabled {
        return None;
    }
    load(&app, &mut st);
    newest(st.store.as_ref()?)
}

fn newest(store: &Store) -> Option<LastResult> {
    // A film is not something to paste.
    let live = store.entries.iter().filter(|e| !e.deleted && e.kind != "subtitle" && !e.result.trim().is_empty());
    live.max_by_key(|e| e.created_at).map(|e| LastResult { kind: e.kind.clone(), text: e.result.clone() })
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
    total: usize,
}

/// Newest first. `query` matches the texts, the app and the window title, case-insensitively.
/// `kind` filters by kind; "pinned" lists pinned entries.
#[tauri::command(async)]
pub fn history_list(app: AppHandle, query: Option<String>, kind: Option<String>, offset: Option<usize>, limit: Option<usize>) -> Page {
    let mut st = STATE.lock().unwrap_or_else(|e| e.into_inner());
    load(&app, &mut st);
    let Some(store) = st.store.as_ref() else { return Page { items: vec![], total: 0 } };
    let q = query.unwrap_or_default().trim().to_lowercase();
    let kind = kind.unwrap_or_default();
    let texts = texts_dir(&st);
    let in_film = |e: &Entry| is_text_name(&e.text) && texts.as_ref().and_then(|d| std::fs::read(d.join(&e.text)).ok()).is_some_and(|b| String::from_utf8_lossy(&b).to_lowercase().contains(&q));
    let matches: Vec<&Entry> = store
        .entries
        .iter()
        .rev()
        .filter(|e| !e.deleted)
        .filter(|e| match kind.as_str() {
            "" | "all" => true,
            "pinned" => e.pinned,
            "voice" => e.kind.starts_with("voice"),
            "text" => matches!(e.kind.as_str(), "translate" | "popup" | "enhance"),
            k => e.kind == k,
        })
        .filter(|e| {
            q.is_empty()
                || e.source.to_lowercase().contains(&q)
                || e.result.to_lowercase().contains(&q)
                || e.app.to_lowercase().contains(&q)
                || e.window.to_lowercase().contains(&q)
                || in_film(e)
        })
        .collect();
    let total = matches.len();
    let offset = offset.unwrap_or(0);
    let limit = limit.unwrap_or(50).min(500);
    Page { items: matches.into_iter().skip(offset).take(limit).cloned().collect(), total }
}

#[tauri::command(async)]
pub fn history_delete(app: AppHandle, id: String) {
    {
        let mut st = STATE.lock().unwrap_or_else(|e| e.into_inner());
        load(&app, &mut st);
        let now = now_ms();
        if let Some(e) = st.store.as_mut().and_then(|s| s.entries.iter_mut().find(|e| e.id == id)) {
            forget_last(Some(&e.result));
            tombstone(e, now);
        }
        save(&st);
    }
    changed(&app);
}

/// A misheard word was put right: the entry, and what "paste the last result again" pastes.
#[tauri::command(async)]
pub fn history_correct(app: AppHandle, id: String, source: String, result: String) {
    {
        let mut st = STATE.lock().unwrap_or_else(|e| e.into_inner());
        load(&app, &mut st);
        if let Some(e) = st.store.as_mut().and_then(|s| s.entries.iter_mut().find(|e| e.id == id && !e.deleted)) {
            if let Some(last) = LAST.lock().unwrap_or_else(|e| e.into_inner()).as_mut().filter(|l| l.text == e.result) {
                last.text = result.clone();
            }
            e.source = clip(&source);
            e.result = clip(&result);
            e.updated_at = now_ms();
        }
        save(&st);
    }
    changed(&app);
}

#[tauri::command(async)]
pub fn history_set_pinned(app: AppHandle, id: String, pinned: bool) {
    {
        let mut st = STATE.lock().unwrap_or_else(|e| e.into_inner());
        load(&app, &mut st);
        let now = now_ms();
        if let Some(e) = st.store.as_mut().and_then(|s| s.entries.iter_mut().find(|e| e.id == id && !e.deleted)) {
            e.pinned = pinned;
            e.updated_at = now;
        }
        save(&st);
    }
    changed(&app);
}

/// Delete everything (pinned too): every entry becomes a content-free tombstone.
#[tauri::command(async)]
pub fn history_clear(app: AppHandle) {
    {
        let mut st = STATE.lock().unwrap_or_else(|e| e.into_inner());
        load(&app, &mut st);
        let now = now_ms();
        if let Some(store) = st.store.as_mut() {
            for e in store.entries.iter_mut().filter(|e| !e.deleted) {
                tombstone(e, now);
            }
        }
        forget_last(None);
        save(&st);
    }
    changed(&app);
}

// ---- For a future sync adapter (unused until accounts exist) ----

/// Every entry, tombstones included, changed after `since` (ms).
#[allow(dead_code)]
pub fn changes_since(app: &AppHandle, since: i64) -> Vec<Entry> {
    let mut st = STATE.lock().unwrap_or_else(|e| e.into_inner());
    load(app, &mut st);
    st.store
        .as_ref()
        .map(|s| s.entries.iter().filter(|e| e.updated_at > since).cloned().collect())
        .unwrap_or_default()
}

/// Apply entries from another device: newest `updated_at` wins, per id.
#[allow(dead_code)]
pub fn merge(app: &AppHandle, remote: Vec<Entry>) {
    {
        let mut st = STATE.lock().unwrap_or_else(|e| e.into_inner());
        load(app, &mut st);
        let Some(store) = st.store.as_mut() else { return };
        for r in remote {
            match store.entries.iter_mut().find(|e| e.id == r.id) {
                Some(e) if r.updated_at > e.updated_at => *e = r,
                Some(_) => {}
                None => store.entries.push(r),
            }
        }
        store.entries.sort_by_key(|e| e.created_at);
        save(&st);
    }
    changed(app);
}

#[cfg(test)]
mod tests {
    use super::{film, newest, read_lines, read_store, steps, sweep_texts, tombstone, Entry, Line, NewEntry, Step, Store};

    #[test]
    fn a_film_is_one_entry_and_its_words_go_with_it() {
        let d = std::env::temp_dir().join(format!("vt-films-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&d);
        let line = |at: u32, out: &str, said: &str| Line { at, out: out.into(), said: said.into() };
        let mut store = Store { version: 1, device_id: "a".into(), entries: vec![] };
        let new = || NewEntry { app: "Player".into(), ..Default::default() };
        assert_eq!(film(&mut store, &d, None, new(), &[]), None, "nothing was said");
        let id = film(&mut store, &d, None, new(), &[line(3, "Halo.\tApa\nkabar?", "Hello. How are you?"), line(6, "Baik.", "Fine.")]).unwrap();
        assert_eq!(film(&mut store, &d, Some(id.clone()), new(), &[line(65, "Sampai jumpa.", "See you.")]).as_ref(), Some(&id));
        assert_eq!(store.entries.len(), 1);
        let e = store.entries[0].clone();
        assert_eq!((e.kind.as_str(), e.result.as_str(), e.source.as_str()), ("subtitle", "Halo. Apa kabar? Baik.", "Hello. How are you? Fine."));
        assert!(e.updated_at - e.created_at >= 6000, "it began with its first line");
        let file = d.join(&e.text);
        assert_eq!(read_lines(&file), [line(3, "Halo. Apa kabar?", "Hello. How are you?"), line(6, "Baik.", "Fine."), line(65, "Sampai jumpa.", "See you.")]);
        #[cfg(unix)]
        assert_eq!(std::os::unix::fs::PermissionsExt::mode(&std::fs::metadata(&file).unwrap().permissions()) & 0o777, 0o600);
        assert_eq!(newest(&store), None, "not something to paste again");
        // Somebody else's file in there stays, whatever happens to ours.
        std::fs::write(d.join("notes.txt"), "x").unwrap();
        sweep_texts(&d, &store);
        assert!(file.exists());
        tombstone(&mut store.entries[0], 9);
        sweep_texts(&d, &store);
        assert!(!file.exists() && d.join("notes.txt").exists());
        assert_eq!(film(&mut store, &d, Some(id), new(), &[line(70, "a", "b")]), None, "deleted while it went on: nothing is written any more");
        assert!(!file.exists());
        // A name from outside never leads anywhere else.
        assert!(!super::is_text_name("film-../../x.txt") && !super::is_text_name("film-.txt") && super::is_text_name("film-0a1f.txt"));
        let _ = std::fs::remove_dir_all(&d);
    }

    #[test]
    fn how_it_was_made_is_kept_and_goes_with_the_entry() {
        // An entry from before has none, and is written back as it was.
        let old = serde_json::json!({ "id": "1", "createdAt": 1, "updatedAt": 1, "kind": "voice", "source": "a", "result": "b" });
        let mut e: Entry = serde_json::from_value(old).unwrap();
        assert!(e.made.is_empty() && !serde_json::to_string(&e).unwrap().contains("made"));
        let heard = serde_json::json!([{ "did": "heard", "by": "live-id", "at": "here", "ms": 210 }, { "did": "translated", "by": "x".repeat(500), "at": "free" }]);
        e.made = steps(serde_json::from_value::<Vec<Step>>(heard).unwrap());
        assert_eq!((e.made.len(), e.made[0].ms, e.made[1].by.len(), e.made[1].ms), (2, 210, 80, 0));
        let back: Entry = serde_json::from_str(&serde_json::to_string(&e).unwrap()).unwrap();
        assert_eq!(back.made, e.made);
        tombstone(&mut e, 9);
        assert!(e.made.is_empty());
    }

    #[test]
    fn the_last_result_after_a_restart_is_the_newest_that_was_kept() {
        let entry = |at: i64, result: &str| -> Entry {
            serde_json::from_value(serde_json::json!({ "id": at.to_string(), "createdAt": at, "updatedAt": at, "kind": "voice-original", "source": "", "result": result })).unwrap()
        };
        let mut store = Store { version: 1, device_id: "a".into(), entries: vec![entry(1, "first"), entry(3, "third"), entry(2, "second"), entry(4, " ")] };
        assert_eq!(newest(&store).unwrap().text, "third");
        tombstone(&mut store.entries[1], 9);
        assert_eq!(newest(&store).unwrap().text, "second");
        store.entries.clear();
        assert_eq!(newest(&store), None);
    }

    #[test]
    fn a_damaged_history_is_kept_aside_not_replaced() {
        let d = std::env::temp_dir().join(format!("vt-history-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&d);
        std::fs::create_dir_all(&d).unwrap();
        let p = d.join("history.json");
        assert!(read_store(&p).unwrap().entries.is_empty()); // first run
        std::fs::write(&p, r#"{"version":1,"deviceId":"a","entries":[{"id":"1","#).unwrap();
        assert!(read_store(&p).unwrap().entries.is_empty());
        assert!(!p.exists() && d.join("history.json.damaged").exists());
        std::fs::create_dir(&p).unwrap(); // there, but not readable
        assert!(read_store(&p).is_none());
        let _ = std::fs::remove_dir_all(&d);
    }
}
