//! The computer's sound is off while we record, so that the microphone hears the user alone.
//!
//! That is a state of the whole computer and it outlives us, so it may never be forgotten:
//! - it is given back to the output it was taken from, also when another one is in use by then;
//! - it lasts only as long as somebody records: a thread looks, whatever the pages do (`watch`);
//! - when the app dies, a second process that did nothing but wait for that gives it back (`guard`);
//! - when that one died as well, or the power went, the next start does: what is off is written
//!   down before it is turned off (`Book::note`).

use std::path::PathBuf;
use std::sync::Mutex;
use std::time::{Duration, Instant};

use serde::{Deserialize, Serialize};

pub const GUARD_ARG: &str = "--sound-guard";

/// So long the sound stays off without a sign that a page still records …
const LEASE: Duration = Duration::from_secs(20);
/// … and so long after the recorder has ended.
const AFTER: Duration = Duration::from_secs(2);

/// The outputs of this computer, by a name that stays the same when they are plugged in again.
trait Speakers {
    /// The one in use.
    fn current(&self) -> Option<String>;
    fn here(&self, id: &str) -> bool;
    /// None: it has no such switch.
    fn muted(&self, id: &str) -> Option<bool>;
    fn set_muted(&self, id: &str, on: bool);
    /// None: it cannot be turned down.
    fn volume(&self, id: &str) -> Option<f32>;
    fn set_volume(&self, id: &str, to: f32);
}

/// An output that we turned off. It was audible before.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
struct Off {
    id: String,
    /// It has no mute and was turned down instead (many screens): how loud it was.
    volume: Option<f32>,
}

#[derive(Debug, PartialEq)]
enum Quiet {
    Muted,
    TurnedDown,
    /// The user has it off: nothing of ours, so nothing to give back.
    Already,
}

struct Book<S> {
    speakers: S,
    note: Option<PathBuf>,
    /// Off for the recording that runs.
    off: Vec<Off>,
    /// To be given back, but the output is not there (headphones that were pulled out).
    owed: Vec<Off>,
}

impl<S: Speakers> Book<S> {
    const fn new(speakers: S) -> Self {
        Book { speakers, note: None, off: Vec::new(), owed: Vec::new() }
    }

    /// What an earlier run left off is ours to give back.
    fn open(&mut self, note: PathBuf) {
        self.owed = std::fs::read(&note).ok().and_then(|b| serde_json::from_slice(&b).ok()).unwrap_or_default();
        self.note = Some(note);
    }

    fn write(&self) {
        let Some(path) = &self.note else { return };
        let all: Vec<&Off> = self.off.iter().chain(&self.owed).collect();
        if all.is_empty() {
            let _ = std::fs::remove_file(path);
            return;
        }
        let kept = serde_json::to_vec(&all).map_err(std::io::Error::from).and_then(|text| {
            use std::io::Write;
            let mut f = std::fs::File::create(path)?;
            f.write_all(&text)?;
            f.sync_all()
        });
        if let Err(e) = kept {
            crate::diag::log("audio", &format!("what is muted could not be written down: {}", e.kind()));
        }
    }

    fn silence(&mut self) -> Result<Quiet, &'static str> {
        // First, or an output that we still owe its sound looks as if the user had muted it.
        self.give_back();
        let id = self.speakers.current().ok_or("no output device")?;
        if let Some(o) = self.off.iter().find(|o| o.id == id) {
            match o.volume {
                Some(_) => self.speakers.set_volume(&id, 0.0),
                None => self.speakers.set_muted(&id, true),
            }
            return Ok(if o.volume.is_some() { Quiet::TurnedDown } else { Quiet::Muted });
        }
        match self.speakers.muted(&id) {
            Some(true) => return Ok(Quiet::Already),
            Some(false) => {
                self.off.push(Off { id: id.clone(), volume: None });
                self.write(); // before it is off: from here on it cannot be forgotten
                self.speakers.set_muted(&id, true);
                // Read back: an output can take the order and ignore it.
                if self.speakers.muted(&id) == Some(true) {
                    return Ok(Quiet::Muted);
                }
                self.off.pop();
                self.write();
            }
            None => {}
        }
        match self.speakers.volume(&id) {
            Some(v) if v > 0.0 => {
                self.off.push(Off { id: id.clone(), volume: Some(v) });
                self.write();
                self.speakers.set_volume(&id, 0.0);
                Ok(Quiet::TurnedDown)
            }
            Some(_) => Ok(Quiet::Already),
            None => Err("output can be neither muted nor turned down"),
        }
    }

    /// The recording is over. False when something could not be given back yet.
    fn sound_on(&mut self) -> bool {
        self.owed.append(&mut self.off);
        self.give_back()
    }

    fn give_back(&mut self) -> bool {
        if self.owed.is_empty() {
            return true;
        }
        let speakers = &self.speakers;
        self.owed.retain(|o| !(0..3).any(|again| {
            if again > 0 {
                std::thread::sleep(Duration::from_millis(60));
            }
            speakers.here(&o.id) && restored(speakers, o)
        }));
        self.write();
        self.owed.is_empty()
    }
}

fn restored(speakers: &impl Speakers, o: &Off) -> bool {
    let Some(before) = o.volume else {
        speakers.set_muted(&o.id, false);
        return speakers.muted(&o.id) == Some(false);
    };
    // Turned up by the user in the meantime: it stays as they want it.
    if speakers.volume(&o.id).is_some_and(|now| now > 0.0) {
        return true;
    }
    speakers.set_volume(&o.id, before);
    speakers.volume(&o.id).is_some_and(|now| now > 0.0)
}

/// Whether the recording that the sound is off for still runs.
struct Lease {
    until: Instant,
    /// The app's own recorder was seen running, …
    recorded: bool,
    /// … and is not any more, since then.
    ended: Option<Instant>,
}

impl Lease {
    fn new(now: Instant) -> Self {
        Lease { until: now + LEASE, recorded: false, ended: None }
    }

    /// Why the sound has to come back now, if it has to.
    fn over(&mut self, now: Instant, recording: bool) -> Option<&'static str> {
        if recording {
            self.recorded = true;
            self.ended = None;
        } else if self.recorded && now.duration_since(*self.ended.get_or_insert(now)) >= AFTER {
            return Some("the recording had ended");
        }
        (now >= self.until).then_some("nobody said that it still records")
    }
}

struct State {
    book: Book<Real>,
    lease: Option<Lease>,
    since: Option<Instant>,
    recording: fn() -> bool,
    watched: bool,
}

static STATE: Mutex<State> =
    Mutex::new(State { book: Book::new(Real), lease: None, since: None, recording: || false, watched: false });

/// One at a time, and never lost to a panic elsewhere: the sound has to come back.
fn state() -> std::sync::MutexGuard<'static, State> {
    STATE.lock().unwrap_or_else(|e| e.into_inner())
}

/// At the start of the app. `recording`: whether its own recorder runs.
pub fn init(dir: PathBuf, recording: fn() -> bool) {
    let _ = std::fs::create_dir_all(&dir);
    let mut s = state();
    s.recording = recording;
    s.book.open(dir.join("sound-off.json"));
    if s.book.owed.is_empty() {
        return;
    }
    drop(s);
    std::thread::spawn(|| {
        let on = state().book.give_back();
        crate::diag::log("audio", if on { "the sound was still off from the last time: back on" } else { "the sound is still off from the last time, on an output that is not here" });
        pay_later();
    });
}

fn silence() -> Result<(), String> {
    let mut s = state();
    let r = s.book.silence();
    crate::diag::log("audio", &match &r {
        Ok(Quiet::Muted) => "mute ok".to_string(),
        Ok(Quiet::TurnedDown) => "mute unsupported by output device, volume set to 0".to_string(),
        Ok(Quiet::Already) => "was muted already, left alone".to_string(),
        Err(why) => format!("mute failed: {why}"),
    });
    if !s.book.off.is_empty() {
        s.lease = Some(Lease::new(Instant::now()));
        s.since.get_or_insert_with(Instant::now);
        if !std::mem::replace(&mut s.watched, true) {
            std::thread::spawn(watch);
        }
    }
    r.map(|_| ()).map_err(String::from)
}

/// Give the sound back if we have it. Does nothing otherwise: what the user muted stays muted.
fn sound_on(why: Option<&str>) {
    let mut s = state();
    if s.book.off.is_empty() {
        return;
    }
    let on = s.book.sound_on();
    let long = s.since.take().map_or(0.0, |t| t.elapsed().as_secs_f32());
    s.lease = None;
    crate::diag::log("audio", &format!(
        "sound {} after {long:.1}s{}",
        if on { "back on" } else { "NOT back on yet: the output is gone or does not answer" },
        why.map(|w| format!(" ({w})")).unwrap_or_default(),
    ));
}

/// While the sound is off.
fn watch() {
    let guard = Guard::start();
    loop {
        std::thread::sleep(Duration::from_millis(250));
        let mut s = state();
        if s.book.off.is_empty() {
            s.watched = false;
            break;
        }
        let recording = (s.recording)();
        let over = s.lease.as_mut().and_then(|l| l.over(Instant::now(), recording));
        drop(s);
        if over.is_some() {
            sound_on(over);
        }
    }
    drop(guard);
    pay_later();
}

/// An output that was not there comes back muted: until then, look for it now and then.
fn pay_later() {
    let mut wait = 2.0f32;
    loop {
        {
            let mut s = state();
            // A recording that runs has a thread of its own, which comes here afterwards.
            if s.watched || s.book.owed.is_empty() {
                return;
            }
            if s.book.give_back() {
                crate::diag::log("audio", "the output is here again: its sound is back on");
                return;
            }
        }
        std::thread::sleep(Duration::from_secs_f32(wait));
        wait = (wait * 1.3).min(60.0);
    }
}

/// The process that outlives us. Dropped: it is not needed any more.
struct Guard(std::process::Child);

impl Guard {
    fn start() -> Option<Self> {
        let note = state().book.note.clone()?;
        let mut cmd = std::process::Command::new(std::env::current_exe().ok()?);
        cmd.arg(GUARD_ARG).arg(note).stdin(std::process::Stdio::piped()).stdout(std::process::Stdio::null()).stderr(std::process::Stdio::null());
        #[cfg(unix)]
        {
            // What ends the app ends its whole group, and this one has to stay.
            use std::os::unix::process::CommandExt;
            cmd.process_group(0);
        }
        #[cfg(windows)]
        {
            use std::os::windows::process::CommandExt;
            cmd.creation_flags(0x0800_0000); // CREATE_NO_WINDOW
        }
        cmd.spawn().map(Guard).map_err(|e| crate::diag::log("audio", &format!("no guard: {}", e.kind()))).ok()
    }
}

impl Drop for Guard {
    fn drop(&mut self) {
        use std::io::Write;
        // A word means that all is well. Without one the pipe just ends: the app is dead.
        if let Some(mut pipe) = self.0.stdin.take() {
            let _ = pipe.write_all(b".");
        }
        let _ = self.0.wait();
    }
}

/// The guard's whole life. Called from main() before anything else.
pub fn guard(note: PathBuf) -> ! {
    use std::io::Read;
    if matches!(std::io::stdin().read(&mut [0u8]), Ok(0) | Err(_)) {
        let mut book = Book::new(Real);
        book.open(note);
        book.give_back();
    }
    std::process::exit(0)
}

/// Turn the sound of the computer off while the user speaks, and on again afterwards.
#[tauri::command]
pub async fn set_audio_muted(mute: bool) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || {
        if mute {
            return silence();
        }
        sound_on(None);
        Ok(())
    })
    .await
    .map_err(|e| e.to_string())?
}

/// The page that records says so every few seconds. Never turns anything off.
#[tauri::command]
pub fn audio_still_muted() {
    if let Some(l) = state().lease.as_mut() {
        l.until = Instant::now() + LEASE;
    }
}

/// On every way out of the app.
pub fn release_mute_if_held() {
    sound_on(Some("the app ends"));
}

struct Real;

#[cfg(target_os = "macos")]
mod mac {
    use core_foundation::base::TCFType;
    use core_foundation::string::{CFString, CFStringRef};
    use std::os::raw::c_void;

    #[repr(C)]
    struct Addr {
        selector: u32,
        scope: u32,
        element: u32,
    }
    #[link(name = "CoreAudio", kind = "framework")]
    extern "C" {
        fn AudioObjectGetPropertyData(id: u32, a: *const Addr, qs: u32, qd: *const c_void, size: *mut u32, data: *mut c_void) -> i32;
        fn AudioObjectSetPropertyData(id: u32, a: *const Addr, qs: u32, qd: *const c_void, size: u32, data: *const c_void) -> i32;
        fn AudioObjectIsPropertySettable(id: u32, a: *const Addr, settable: *mut u8) -> i32;
    }
    const SYSTEM: u32 = 1;
    const fn addr(what: &[u8; 4], scope: &[u8; 4]) -> Addr {
        Addr { selector: u32::from_be_bytes(*what), scope: u32::from_be_bytes(*scope), element: 0 }
    }
    const MUTE: Addr = addr(b"mute", b"outp");
    /// The one volume of the whole output, also where each side has its own: what the keys change.
    const VOLUME: Addr = addr(b"vmvc", b"outp");

    fn get<T: Copy>(id: u32, a: &Addr, mut value: T) -> Option<T> {
        let mut size = std::mem::size_of::<T>() as u32;
        let status = unsafe { AudioObjectGetPropertyData(id, a, 0, std::ptr::null(), &mut size, &mut value as *mut T as *mut c_void) };
        (status == 0).then_some(value)
    }
    fn set<T>(id: u32, a: &Addr, value: T) {
        unsafe { AudioObjectSetPropertyData(id, a, 0, std::ptr::null(), std::mem::size_of::<T>() as u32, &value as *const T as *const c_void) };
    }
    fn settable(id: u32, a: &Addr) -> bool {
        let mut yes = 0u8;
        unsafe { AudioObjectIsPropertySettable(id, a, &mut yes) == 0 && yes != 0 }
    }

    fn device(uid: &str) -> Option<u32> {
        let name = CFString::new(uid); // has to outlive the question
        let uid = name.as_concrete_TypeRef();
        let (mut id, mut size) = (0u32, 4u32);
        let status = unsafe {
            AudioObjectGetPropertyData(SYSTEM, &addr(b"uidd", b"glob"), std::mem::size_of::<CFStringRef>() as u32, &uid as *const CFStringRef as *const c_void, &mut size, &mut id as *mut u32 as *mut c_void)
        };
        (status == 0 && id != 0).then_some(id)
    }

    impl super::Speakers for super::Real {
        fn current(&self) -> Option<String> {
            let id = get(SYSTEM, &addr(b"dOut", b"glob"), 0u32).filter(|id| *id != 0)?;
            let uid: CFStringRef = get(id, &addr(b"uid ", b"glob"), std::ptr::null()).filter(|u: &CFStringRef| !u.is_null())?;
            Some(unsafe { CFString::wrap_under_create_rule(uid) }.to_string())
        }
        fn here(&self, id: &str) -> bool {
            device(id).is_some()
        }
        fn muted(&self, id: &str) -> Option<bool> {
            let d = device(id).filter(|d| settable(*d, &MUTE))?;
            get(d, &MUTE, 0u32).map(|v| v != 0)
        }
        fn set_muted(&self, id: &str, on: bool) {
            if let Some(d) = device(id) {
                set(d, &MUTE, on as u32);
            }
        }
        fn volume(&self, id: &str) -> Option<f32> {
            let d = device(id).filter(|d| settable(*d, &VOLUME))?;
            get(d, &VOLUME, 0f32)
        }
        fn set_volume(&self, id: &str, to: f32) {
            if let Some(d) = device(id) {
                set(d, &VOLUME, to.clamp(0.0, 1.0));
            }
        }
    }
}

#[cfg(target_os = "windows")]
mod win {
    use windows::core::{Result, HSTRING};
    use windows::Win32::Media::Audio::Endpoints::IAudioEndpointVolume;
    use windows::Win32::Media::Audio::{eConsole, eRender, IMMDeviceEnumerator, MMDeviceEnumerator};
    use windows::Win32::System::Com::{CoCreateInstance, CoInitializeEx, CoTaskMemFree, CoUninitialize, CLSCTX_ALL, COINIT_MULTITHREADED};

    fn with<T>(f: impl FnOnce(IMMDeviceEnumerator) -> Result<T>) -> Option<T> {
        unsafe {
            let com = CoInitializeEx(None, COINIT_MULTITHREADED).is_ok();
            let r = CoCreateInstance(&MMDeviceEnumerator, None, CLSCTX_ALL).and_then(f);
            if com {
                CoUninitialize();
            }
            r.ok()
        }
    }
    /// The switch in the volume flyout. An output that is not plugged in has none.
    fn switch(id: &str, all: &IMMDeviceEnumerator) -> Result<IAudioEndpointVolume> {
        unsafe { all.GetDevice(&HSTRING::from(id))?.Activate(CLSCTX_ALL, None) }
    }

    impl super::Speakers for super::Real {
        fn current(&self) -> Option<String> {
            with(|all| unsafe {
                let id = all.GetDefaultAudioEndpoint(eRender, eConsole)?.GetId()?;
                let text = id.to_string();
                CoTaskMemFree(Some(id.0 as *const _));
                Ok(text.ok())
            })?
        }
        fn here(&self, id: &str) -> bool {
            self.muted(id).is_some()
        }
        fn muted(&self, id: &str) -> Option<bool> {
            with(|all| unsafe { Ok(switch(id, &all)?.GetMute()?.as_bool()) })
        }
        fn set_muted(&self, id: &str, on: bool) {
            with(|all| unsafe { switch(id, &all)?.SetMute(on, std::ptr::null()) });
        }
        // Every output has a mute here.
        fn volume(&self, _: &str) -> Option<f32> {
            None
        }
        fn set_volume(&self, _: &str, _: f32) {}
    }
}

/// No common way across PipeWire, PulseAudio and ALSA: nothing is turned off.
#[cfg(target_os = "linux")]
impl Speakers for Real {
    fn current(&self) -> Option<String> {
        None
    }
    fn here(&self, _: &str) -> bool {
        false
    }
    fn muted(&self, _: &str) -> Option<bool> {
        None
    }
    fn set_muted(&self, _: &str, _: bool) {}
    fn volume(&self, _: &str) -> Option<f32> {
        None
    }
    fn set_volume(&self, _: &str, _: f32) {}
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Reads the outputs of this computer and changes nothing.
    #[test]
    fn the_real_outputs_can_be_asked() {
        assert!(!Real.here("no such output"));
        assert_eq!((Real.muted("no such output"), Real.volume("no such output")), (None, None));
        if let Some(id) = Real.current() {
            assert!(Real.here(&id) || cfg!(windows));
            println!("muted {:?}, volume {:?}", Real.muted(&id), Real.volume(&id));
        }
    }

    use std::cell::RefCell;
    use std::collections::HashMap;

    /// Outputs that exist only here: whether each is muted (None: cannot be) and how loud it is.
    #[derive(Default)]
    struct Pretend {
        current: RefCell<&'static str>,
        all: RefCell<HashMap<&'static str, (Option<bool>, Option<f32>)>>,
    }
    impl Pretend {
        fn put(&self, id: &'static str, muted: Option<bool>, volume: Option<f32>) {
            self.all.borrow_mut().insert(id, (muted, volume));
        }
        fn is(&self, id: &str) -> (Option<bool>, Option<f32>) {
            self.all.borrow()[id]
        }
    }
    impl Speakers for &Pretend {
        fn current(&self) -> Option<String> {
            Some(self.current.borrow().to_string()).filter(|s| !s.is_empty())
        }
        fn here(&self, id: &str) -> bool {
            self.all.borrow().contains_key(id)
        }
        fn muted(&self, id: &str) -> Option<bool> {
            self.all.borrow().get(id)?.0
        }
        fn set_muted(&self, id: &str, on: bool) {
            if let Some((Some(m), _)) = self.all.borrow_mut().get_mut(id) {
                *m = on;
            }
        }
        fn volume(&self, id: &str) -> Option<f32> {
            self.all.borrow().get(id)?.1
        }
        fn set_volume(&self, id: &str, to: f32) {
            if let Some((_, Some(v))) = self.all.borrow_mut().get_mut(id) {
                *v = to;
            }
        }
    }

    fn laptop() -> Pretend {
        let p = Pretend::default();
        p.put("laptop", Some(false), Some(0.5));
        *p.current.borrow_mut() = "laptop";
        p
    }
    fn note(name: &str) -> PathBuf {
        let p = std::env::temp_dir().join(format!("vt-sound-off-{}-{name}.json", std::process::id()));
        let _ = std::fs::remove_file(&p);
        p
    }
    fn book<'a>(p: &'a Pretend, note: &std::path::Path) -> Book<&'a Pretend> {
        let mut b = Book::new(p);
        b.open(note.into());
        b
    }

    #[test]
    fn off_and_on_again() {
        let (p, n) = (laptop(), note("plain"));
        let mut b = book(&p, &n);
        assert_eq!(b.silence(), Ok(Quiet::Muted));
        assert_eq!(p.is("laptop").0, Some(true));
        assert!(n.exists());
        assert_eq!(b.silence(), Ok(Quiet::Muted), "pressed again while it is off");
        assert!(b.sound_on());
        assert_eq!(p.is("laptop"), (Some(false), Some(0.5)));
        assert!(!n.exists());
    }

    #[test]
    fn what_the_user_muted_stays_muted() {
        let (p, n) = (laptop(), note("user"));
        p.put("laptop", Some(true), Some(0.5));
        let mut b = book(&p, &n);
        assert_eq!(b.silence(), Ok(Quiet::Already));
        assert!(!n.exists());
        assert!(b.sound_on());
        assert_eq!(p.is("laptop").0, Some(true));
    }

    #[test]
    fn headphones_come_in_the_middle_and_the_laptop_gets_its_sound_back() {
        let (p, n) = (laptop(), note("other"));
        let mut b = book(&p, &n);
        b.silence().unwrap();
        p.put("headphones", Some(false), Some(0.3));
        *p.current.borrow_mut() = "headphones";
        b.silence().unwrap(); // the next dictation began before the first had given it back
        assert!(b.sound_on());
        assert_eq!((p.is("laptop").0, p.is("headphones").0), (Some(false), Some(false)));
    }

    #[test]
    fn headphones_pulled_out_are_not_forgotten() {
        let (p, n) = (laptop(), note("gone"));
        p.put("headphones", Some(false), None);
        *p.current.borrow_mut() = "headphones";
        let mut b = book(&p, &n);
        b.silence().unwrap();
        p.all.borrow_mut().remove("headphones");
        *p.current.borrow_mut() = "laptop";
        assert!(!b.sound_on());
        assert!(n.exists());
        // They come back as they were, and the user dictates at once.
        p.put("headphones", Some(true), None);
        *p.current.borrow_mut() = "headphones";
        assert_eq!(b.silence(), Ok(Quiet::Muted), "not taken for the user's own mute");
        assert!(b.sound_on());
        assert_eq!(p.is("headphones").0, Some(false));
        assert!(!n.exists());
    }

    #[test]
    fn the_app_dies_and_another_run_gives_it_back() {
        let (p, n) = (laptop(), note("crash"));
        book(&p, &n).silence().unwrap();
        assert_eq!(p.is("laptop").0, Some(true));
        let mut later = book(&p, &n);
        assert!(later.give_back());
        assert_eq!(p.is("laptop").0, Some(false));
        assert!(!n.exists());
        // The guard that comes after it finds nothing to do, also when the user has muted it since.
        p.put("laptop", Some(true), Some(0.5));
        assert!(book(&p, &n).give_back());
        assert_eq!(p.is("laptop").0, Some(true));
    }

    #[test]
    fn a_screen_without_mute_is_turned_down_and_up() {
        let (p, n) = (laptop(), note("screen"));
        p.put("screen", None, Some(0.7));
        *p.current.borrow_mut() = "screen";
        let mut b = book(&p, &n);
        assert_eq!(b.silence(), Ok(Quiet::TurnedDown));
        assert_eq!(p.is("screen").1, Some(0.0));
        assert!(b.sound_on());
        assert_eq!(p.is("screen").1, Some(0.7));
        // Turned up by the user in the middle: left alone.
        b.silence().unwrap();
        p.put("screen", None, Some(0.2));
        assert!(b.sound_on());
        assert_eq!(p.is("screen").1, Some(0.2));
        p.put("screen", None, None);
        assert!(b.silence().is_err());
        assert!(!n.exists());
    }

    #[test]
    fn a_broken_note_is_no_note() {
        let (p, n) = (laptop(), note("broken"));
        std::fs::write(&n, b"[{\"id\":").unwrap();
        let mut b = book(&p, &n);
        assert!(b.owed.is_empty());
        b.silence().unwrap();
        assert!(b.sound_on());
        assert!(!n.exists());
    }

    #[test]
    fn it_lasts_only_as_long_as_somebody_records() {
        let t = Instant::now();
        let at = |s: f32| t + Duration::from_secs_f32(s);
        let mut l = Lease::new(t);
        assert!(l.over(at(3.0), false).is_none(), "the microphone may take a while to open");
        assert!(l.over(at(4.0), true).is_none());
        l.until = at(15.0) + LEASE; // the page said so
        assert!(l.over(at(30.0), true).is_none());
        assert!(l.over(at(30.5), false).is_none());
        assert!(l.over(at(32.4), false).is_none());
        assert!(l.over(at(32.6), false).is_some(), "the recorder has ended and nobody turned the sound on");
        // The page died while it recorded.
        let mut l = Lease::new(t);
        assert!(l.over(at(19.0), true).is_none());
        assert!(l.over(at(20.5), true).is_some());
        // The microphone never opened.
        assert!(Lease::new(t).over(at(20.5), false).is_some());
    }
}
