//! Where the companion program lies, how it comes there, and whether it is really ours. It is not in the app's bundle: the app is whole
//! without it. It lies in the app's own folder, where any program of the user may write, so it is never started without a look at its
//! signature: our team and its name, or it stays where it is.
use sha2::{Digest, Sha256};
use std::path::{Path, PathBuf};
use tauri::{Emitter, Manager};

const NAME: &str = "vibetranslate-companion";
/// Only from here, and from nowhere that it is sent on to.
const FROM: &str = "https://api.vibetranslate.web.id/api/companion/file/";
/// Larger than this it is not what it should be, whatever the server says.
const AT_MOST: u64 = 80 * 1024 * 1024;
#[cfg(target_os = "macos")]
const OURS: &str = "identifier \"id.vibetranslate.companion\" and anchor apple generic and certificate leaf[subject.OU] = \"F4UMH3HPFU\" \
    and certificate 1[field.1.2.840.113635.100.6.2.6] exists and certificate leaf[field.1.2.840.113635.100.6.1.13] exists"; // Developer ID, not one for development
/// Older ones are not started any more, also when they are signed: raised when something was found in them.
const LOWEST: [u32; 3] = [1, 1, 2];
/// `says`: the program itself. The file "version" beside it anybody may write.
pub fn young_enough(says: &str) -> bool {
    let n: Vec<u32> = says.split('.').map_while(|x| x.parse().ok()).collect();
    n.len() == 3 && n.as_slice() >= LOWEST.as_slice()
}

fn folder(app: &tauri::AppHandle) -> Option<PathBuf> {
    Some(app.path().app_data_dir().ok()?.join("companion"))
}
/// The program, if it is there. While it is being built, another place can be named.
pub fn place(app: &tauri::AppHandle) -> Option<PathBuf> {
    #[cfg(debug_assertions)]
    if let Some(p) = std::env::var_os("VT_COMPANION") {
        return Some(PathBuf::from(p)).filter(|p| p.is_file());
    }
    folder(app).map(|f| f.join(format!("{NAME}{}", std::env::consts::EXE_SUFFIX))).filter(|p| p.is_file())
}

/// What the signature must be. A build of our own for a trial may name its own certificate; one that is given to people cannot.
#[cfg(target_os = "macos")]
fn wanted() -> &'static str {
    #[cfg(debug_assertions)]
    if let Some(r) = option_env!("VT_COMPANION_TRUST") {
        return r;
    }
    OURS
}
#[cfg(target_os = "macos")]
mod seal {
    use core_foundation::base::{CFType, TCFType};
    use core_foundation::dictionary::CFDictionary;
    use core_foundation::number::CFNumber;
    use core_foundation::string::{CFString, CFStringRef};
    use core_foundation::url::CFURL;
    use std::ffi::c_void;
    use std::path::Path;
    type Ref = *const c_void;
    #[link(name = "Security", kind = "framework")]
    extern "C" {
        fn SecStaticCodeCreateWithPath(path: Ref, flags: u32, code: *mut Ref) -> i32;
        fn SecRequirementCreateWithString(text: CFStringRef, flags: u32, requirement: *mut Ref) -> i32;
        fn SecStaticCodeCheckValidity(code: Ref, flags: u32, requirement: Ref) -> i32;
        fn SecCodeCopyGuestWithAttributes(host: Ref, attributes: Ref, flags: u32, guest: *mut Ref) -> i32;
        fn SecCodeCheckValidity(code: Ref, flags: u32, requirement: Ref) -> i32;
        static kSecGuestAttributePid: CFStringRef;
    }
    /// Every kind of processor in it, and nothing that a strict look would not let pass.
    const ALL_AND_STRICT: u32 = 1 | 1 << 4;
    fn said(what: &str, status: i32) -> Result<(), String> {
        if status == 0 { Ok(()) } else { Err(format!("{what} ({status})")) }
    }
    unsafe fn requirement(text: &str) -> Result<CFType, String> {
        let mut r: Ref = std::ptr::null();
        said("no requirement", SecRequirementCreateWithString(CFString::new(text).as_concrete_TypeRef(), 0, &mut r))?;
        Ok(CFType::wrap_under_create_rule(r))
    }
    pub fn of_file(path: &Path, wanted: &str) -> Result<(), String> {
        let url = CFURL::from_path(path, false).ok_or("no path")?;
        unsafe {
            let (needs, mut code): (_, Ref) = (requirement(wanted)?, std::ptr::null());
            said("not signed", SecStaticCodeCreateWithPath(url.as_CFTypeRef(), 0, &mut code))?;
            let code = CFType::wrap_under_create_rule(code);
            said("not ours", SecStaticCodeCheckValidity(code.as_CFTypeRef(), ALL_AND_STRICT, needs.as_CFTypeRef()))
        }
    }
    /// The one that really runs: between the look at a file and its start the file could have been exchanged.
    pub fn of_process(pid: u32, wanted: &str) -> Result<(), String> {
        unsafe {
            let which = CFDictionary::from_CFType_pairs(&[(CFString::wrap_under_get_rule(kSecGuestAttributePid), CFNumber::from(pid as i32))]);
            let (needs, mut code): (_, Ref) = (requirement(wanted)?, std::ptr::null());
            said("not found", SecCodeCopyGuestWithAttributes(std::ptr::null(), which.as_CFTypeRef(), 0, &mut code))?;
            let code = CFType::wrap_under_create_rule(code);
            said("not ours", SecCodeCheckValidity(code.as_CFTypeRef(), 0, needs.as_CFTypeRef()))
        }
    }
}
#[cfg(target_os = "macos")]
pub fn trusted(file: &Path) -> Result<(), String> {
    seal::of_file(file, wanted())
}
#[cfg(target_os = "macos")]
pub fn trusted_process(pid: u32) -> Result<(), String> {
    seal::of_process(pid, wanted())
}
#[cfg(not(target_os = "macos"))]
pub fn trusted(_: &Path) -> Result<(), String> {
    Err("not on this computer".into())
}
#[cfg(not(target_os = "macos"))]
pub fn trusted_process(_: u32) -> Result<(), String> {
    Err("not on this computer".into())
}

/// What the server offers.
#[derive(serde::Deserialize, Clone, Debug)]
pub struct Offer {
    version: String,
    size: u64,
    sha256: String,
    url: String,
}
fn fits(o: &Offer) -> bool {
    let plain = |s: &str| !s.is_empty() && s.len() <= 64 && s.bytes().all(|b| b.is_ascii_alphanumeric() || b".-/".contains(&b));
    let rest = o.url.strip_prefix(FROM);
    rest.is_some_and(|r| plain(r) && !r.contains("..")) && plain(&o.version) && young_enough(&o.version) && (1..=AT_MOST).contains(&o.size) && o.sha256.len() == 64 && o.sha256.bytes().all(|b| b.is_ascii_hexdigit())
}
/// The new one lies beside the old one until everything about it is right.
struct Coming {
    file: std::fs::File,
    path: PathBuf,
    hash: Sha256,
    has: u64,
}
impl Coming {
    fn new(folder: &Path) -> std::io::Result<Self> {
        std::fs::create_dir_all(folder)?;
        let path = folder.join(format!("{NAME}.new"));
        Ok(Self { file: std::fs::File::create(&path)?, path, hash: Sha256::new(), has: 0 })
    }
    fn take(&mut self, bytes: &[u8], size: u64) -> Result<(), String> {
        self.has += bytes.len() as u64;
        if self.has > size {
            return Err("larger than it was said to be".into());
        }
        self.hash.update(bytes);
        std::io::Write::write_all(&mut self.file, bytes).map_err(|e| e.to_string())
    }
    /// `looks`: at its signature. Then it takes the place of the old one, in one step; `held`: it waits beside it for `settle`.
    fn done(self, o: &Offer, held: bool, looks: impl Fn(&Path) -> Result<(), String>) -> Result<(), String> {
        let hash: String = self.hash.finalize().iter().map(|b| format!("{b:02x}")).collect();
        if self.has != o.size || !hash.eq_ignore_ascii_case(&o.sha256) {
            return Err("it did not arrive whole".into());
        }
        self.file.sync_all().map_err(|e| e.to_string())?;
        #[cfg(unix)]
        std::fs::set_permissions(&self.path, std::os::unix::fs::PermissionsExt::from_mode(0o700)).map_err(|e| e.to_string())?;
        looks(&self.path)?;
        let folder = self.path.parent().ok_or("no folder")?;
        if held {
            std::fs::rename(&self.path, folder.join(NEXT)).map_err(|e| e.to_string())?;
            return std::fs::write(folder.join("next"), &o.version).map_err(|e| e.to_string());
        }
        takes_its_place(&self.path, &o.version)
    }
}
/// The one that waits for the new app beside the old one.
const NEXT: &str = "vibetranslate-companion.next";
fn takes_its_place(new: &Path, version: &str) -> Result<(), String> {
    let folder = new.parent().ok_or("no folder")?;
    std::fs::rename(new, folder.join(format!("{NAME}{}", std::env::consts::EXE_SUFFIX))).map_err(|e| e.to_string())?;
    std::fs::write(folder.join("version"), version).map_err(|e| e.to_string())
}
/// The one that waits takes its place, or goes away. None waits: nothing happens. It has lain there for a while, so it is looked at again.
fn settle(folder: &Path, take: bool, looks: impl Fn(&Path) -> Result<(), String>) -> Result<(), String> {
    let (waits, version) = (folder.join(NEXT), std::fs::read_to_string(folder.join("next")).unwrap_or_default().trim().to_string());
    let done = if !take || !waits.is_file() {
        Ok(())
    } else if !young_enough(&version) {
        Err("too old".into())
    } else {
        looks(&waits).and_then(|()| takes_its_place(&waits, &version))
    };
    let _ = std::fs::remove_file(&waits);
    let _ = std::fs::remove_file(folder.join("next"));
    done
}

/// For which kind of computer: as the server calls them.
#[tauri::command]
pub fn companion_arch() -> &'static str {
    if cfg!(target_arch = "aarch64") { "arm64" } else { "x64" }
}
/// Which one is here; none: it is not.
#[tauri::command]
pub fn companion_version(app: tauri::AppHandle) -> Option<String> {
    place(&app)?;
    let version = std::fs::read_to_string(folder(&app)?.join("version")).unwrap_or_default().trim().to_string();
    // One that would not be started is as good as none: a newer one is fetched in its place.
    (version.is_empty() || young_enough(&version)).then_some(version)
}
/// One is here that is not started any more: it is to be exchanged, not fetched for the first time.
#[tauri::command]
pub fn companion_outdated(app: tauri::AppHandle) -> bool {
    place(&app).is_some() && companion_version(app).is_none()
}
/// What the server gave for the program: for how long it may be used on this computer. The app passes it on, and does not read it.
pub fn ticket(app: &tauri::AppHandle) -> Option<serde_json::Value> {
    serde_json::from_str(&std::fs::read_to_string(folder(app)?.join("ticket")).ok()?).ok()
}
pub fn keep_ticket(app: &tauri::AppHandle, ticket: &serde_json::Value) -> Result<(), String> {
    let folder = folder(app).ok_or("no folder")?;
    std::fs::create_dir_all(&folder).and_then(|()| std::fs::write(folder.join("ticket"), ticket.to_string())).map_err(|e| e.to_string())
}
static FETCHES: tauri::async_runtime::Mutex<()> = tauri::async_runtime::Mutex::const_new(());
/// Fetches what the server offers, with the headers that say who asks. The one that is here stays until the new one has passed.
/// `held`: it comes with an update of the app, and waits until that is in its place (`companion_settle`).
#[tauri::command]
pub async fn companion_get(app: tauri::AppHandle, offer: Offer, headers: std::collections::HashMap<String, String>, held: Option<bool>) -> Result<(), String> {
    let held = held.unwrap_or(false);
    if !fits(&offer) {
        return Err("not from us".into());
    }
    if !held && busy(&app) {
        return Err("busy".into());
    }
    // Two windows may want it at once. The second one waits, and finds it there.
    let _one = FETCHES.lock().await;
    if companion_version(app.clone()).as_deref() == Some(offer.version.as_str()) {
        return Ok(());
    }
    let folder = folder(&app).ok_or("no folder")?;
    let got = fetched(&app, &offer, headers, &folder, held).await;
    if let Err(e) = &got {
        let _ = std::fs::remove_file(folder.join(format!("{NAME}.new")));
        crate::diag::log("app", &format!("the companion was not fetched: {e}"));
    }
    got
}
async fn fetched(app: &tauri::AppHandle, offer: &Offer, headers: std::collections::HashMap<String, String>, folder: &Path, held: bool) -> Result<(), String> {
    let client = reqwest::Client::builder().redirect(reqwest::redirect::Policy::none()).connect_timeout(std::time::Duration::from_secs(15)).read_timeout(std::time::Duration::from_secs(30)).build().map_err(|e| e.to_string())?;
    let ask = headers.iter().fold(client.get(&offer.url), |r, (k, v)| r.header(k, v));
    let mut answer = ask.send().await.map_err(|_| "no connection")?;
    if answer.status() != reqwest::StatusCode::OK {
        return Err(format!("answered {}", answer.status().as_u16()));
    }
    let (mut coming, mut told) = (Coming::new(folder).map_err(|e| e.to_string())?, 0);
    while let Some(piece) = answer.chunk().await.map_err(|_| "the connection broke")? {
        coming.take(&piece, offer.size)?;
        let now = coming.has * 100 / offer.size;
        if now != told {
            told = now;
            let _ = app.emit("companion-coming", now);
        }
    }
    let offer = offer.clone();
    tauri::async_runtime::spawn_blocking(move || coming.done(&offer, held, trusted)).await.map_err(|e| e.to_string())?
}
/// The app was updated: the one that came with it takes its place. `take` false: the update failed, and the old two stay together.
#[tauri::command]
pub async fn companion_settle(app: tauri::AppHandle, take: bool) -> Result<(), String> {
    let _one = FETCHES.lock().await;
    let folder = folder(&app).ok_or("no folder")?;
    tauri::async_runtime::spawn_blocking(move || settle(&folder, take, trusted)).await.map_err(|e| e.to_string())?
}
/// The popup is on the screen: whatever works there is not taken away under the user's hands.
fn busy(app: &tauri::AppHandle) -> bool {
    shown(app, "recording")
}
fn shown(app: &tauri::AppHandle, window: &str) -> bool {
    app.get_webview_window(window).is_some_and(|w| w.is_visible().unwrap_or(false))
}
/// Somebody may be looking at a page of it, or work with it.
pub fn in_use(app: &tauri::AppHandle) -> bool {
    busy(app) || shown(app, "settings")
}

/// What is fetched and what gives the right to it. Whatever else lies there is the program's own, and stays.
fn clear(folder: &Path) -> std::io::Result<()> {
    for name in ["version", "ticket", "next", NEXT] {
        let _ = std::fs::remove_file(folder.join(name));
    }
    match std::fs::remove_file(folder.join(format!("{NAME}{}", std::env::consts::EXE_SUFFIX))) {
        Err(e) if e.kind() != std::io::ErrorKind::NotFound => Err(e),
        _ => Ok(()),
    }
}
/// The server said that it is not theirs any more (src/services/companion.ts). Not while it works, and not from behind the settings:
/// those ask for themselves, and show at once what is there instead.
#[tauri::command]
pub fn companion_remove(app: tauri::AppHandle, window: tauri::WebviewWindow) -> Result<(), String> {
    if busy(&app) || (window.label() != "settings" && shown(&app, "settings")) {
        return Err("busy".into());
    }
    crate::companion::ends();
    clear(&folder(&app).ok_or("no folder")?).map_err(|e| e.to_string())?;
    crate::diag::log("app", "the companion was taken away: no plan");
    Ok(())
}

/// Signed out, or somebody else signed in: its ticket was for another one. The program itself stays.
#[tauri::command]
pub fn companion_forget(app: tauri::AppHandle) {
    if let Some(folder) = folder(&app) {
        let _ = std::fs::remove_file(folder.join("ticket"));
    }
    // What works just now may finish: without a ticket it does not start again.
    if !busy(&app) {
        std::thread::spawn(crate::companion::ends);
    }
    crate::diag::log("app", "the companion has no ticket any more: another account");
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn taken_away_with_its_right_and_nothing_else() {
        let dir = std::env::temp_dir().join(format!("vt-clear-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let program = format!("{NAME}{}", std::env::consts::EXE_SUFFIX);
        for name in ["version", "ticket", "next", NEXT, program.as_str(), "companion-seen", "settings.json"] {
            std::fs::write(dir.join(name), "x").unwrap();
        }
        clear(&dir).unwrap();
        let mut left: Vec<String> = std::fs::read_dir(&dir).unwrap().map(|e| e.unwrap().file_name().into_string().unwrap()).collect();
        left.sort();
        assert_eq!(left, ["companion-seen", "settings.json"]);
        clear(&dir).expect("nothing there: nothing to do");
        std::fs::remove_dir_all(&dir).unwrap();
    }
    fn offer(url: &str, bytes: &[u8]) -> Offer {
        Offer { version: LOWEST.map(|n| n.to_string()).join("."), size: bytes.len() as u64, sha256: Sha256::digest(bytes).iter().map(|b| format!("{b:02x}")).collect(), url: url.into() }
    }

    #[test]
    fn only_from_our_own_address() {
        let ok = format!("{FROM}1.0.0/arm64");
        assert!(fits(&offer(&ok, b"x")));
        for bad in ["http://api.vibetranslate.web.id/api/companion/file/1/arm64", "https://api.vibetranslate.web.id.example.com/api/companion/file/1/arm64", "https://api.vibetranslate.web.id/api/companion/file/../../x", "https://api.vibetranslate.web.id/api/companion/file/", "https://api.vibetranslate.web.id/api/companion/file/a?b=@c"] {
            assert!(!fits(&offer(bad, b"x")), "{bad}");
        }
        assert!(!fits(&Offer { size: AT_MOST + 1, ..offer(&ok, b"x") }));
        assert!(!fits(&Offer { sha256: "zz".into(), ..offer(&ok, b"x") }));
        assert!(!fits(&Offer { version: "1.1.1".into(), ..offer(&ok, b"x") }), "one that would not be started is not fetched either");
    }

    #[test]
    fn one_that_is_too_old_is_not_started() {
        assert!(young_enough("1.1.2") && young_enough("1.1.10") && young_enough("2.0.0") && !young_enough("0.0.2") && !young_enough("1.1.1"));
        for old in ["0.0.0", "", "1", "1.0", "1.0.x", "9.9.9.9"] {
            assert!(!young_enough(old), "{old}");
        }
    }

    #[test]
    fn the_old_one_stays_until_the_new_one_has_passed() {
        let dir = std::env::temp_dir().join(format!("vt-companion-file-{}", std::process::id()));
        let there = dir.join(format!("{NAME}{}", std::env::consts::EXE_SUFFIX));
        std::fs::create_dir_all(&dir).unwrap();
        std::fs::write(&there, b"old").unwrap();
        let o = offer(&format!("{FROM}1.0.0/arm64"), b"new one");
        let come = |bytes: &[u8]| { let mut c = Coming::new(&dir).unwrap(); c.take(bytes, o.size).map(|_| c) };
        assert!(come(b"far more than was said").is_err());
        assert!(come(b"new on").unwrap().done(&o, false, |_| Ok(())).is_err(), "cut off");
        assert!(come(b"new 0ne").unwrap().done(&o, false, |_| Ok(())).is_err(), "another one");
        assert!(come(b"new one").unwrap().done(&o, false, |_| Err("not ours".into())).is_err());
        assert_eq!(std::fs::read(&there).unwrap(), b"old");
        // One that comes with an update of the app waits for it, and is gone when that fails.
        let (read, held) = (|| std::fs::read(&there).unwrap(), || come(b"new one").unwrap().done(&o, true, |_| Ok(())).unwrap());
        held();
        assert_eq!(read(), b"old", "it waits");
        settle(&dir, false, |_| Ok(())).unwrap();
        settle(&dir, true, |_| Ok(())).unwrap();
        assert_eq!(read(), b"old", "the update failed, and nothing waits any more");
        held();
        assert!(settle(&dir, true, |_| Err("not ours".into())).is_err(), "exchanged while it waited");
        assert_eq!(read(), b"old");
        held();
        std::fs::write(dir.join("next"), "1.0.0").unwrap();
        assert!(settle(&dir, true, |_| Ok(())).is_err(), "too old");
        held();
        settle(&dir, true, |_| Ok(())).unwrap();
        assert_eq!((read(), dir.join(NEXT).exists(), dir.join("next").exists()), (b"new one".to_vec(), false, false));
        std::fs::write(&there, b"old").unwrap();
        come(b"new one").unwrap().done(&o, false, |_| Ok(())).unwrap();
        assert_eq!((std::fs::read(&there).unwrap(), std::fs::read_to_string(dir.join("version")).unwrap()), (b"new one".to_vec(), "1.1.2".into()));
        std::fs::remove_dir_all(dir).unwrap();
    }

    #[cfg(target_os = "macos")]
    #[test]
    fn a_program_of_somebody_else_is_not_ours() {
        let (ls, apples) = (Path::new("/bin/ls"), "identifier \"com.apple.ls\" and anchor apple");
        assert_eq!(seal::of_file(ls, apples), Ok(()), "what is right passes, so the look works");
        assert!(seal::of_file(ls, OURS).is_err());
        // Signed, and changed afterwards.
        let copy = std::env::temp_dir().join(format!("vt-ls-{}", std::process::id()));
        let mut bytes = std::fs::read(ls).unwrap();
        // In what it uses: behind its signature lies filler that nothing counts.
        let word = b"COLUMNS";
        let at: Vec<usize> = (0..bytes.len() - word.len()).filter(|&i| bytes[i..].starts_with(word)).collect();
        assert!(!at.is_empty());
        at.iter().for_each(|&i| bytes[i] = b'K');
        std::fs::write(&copy, bytes).unwrap();
        assert!(seal::of_file(&copy, apples).is_err());
        std::fs::write(&copy, b"#!/bin/sh\n").unwrap();
        assert!(seal::of_file(&copy, OURS).is_err(), "not signed at all");
        std::fs::remove_file(copy).unwrap();
        let mut runs = std::process::Command::new("/bin/sleep").arg("5").spawn().unwrap();
        assert_eq!(seal::of_process(runs.id(), "anchor apple"), Ok(()));
        assert!(seal::of_process(runs.id(), OURS).is_err());
        runs.kill().unwrap();
        runs.wait().unwrap();
    }
}
