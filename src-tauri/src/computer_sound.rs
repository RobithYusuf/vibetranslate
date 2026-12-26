//! What the computer is playing, as sound to listen to (subtitles.rs). Never the microphone.
//!
//! Windows can record what goes to the speakers, and cpal does that when an output device is opened
//! as an input. On a Mac cpal does it too, but only for a device without a microphone: for a USB
//! headset it would quietly record the microphone instead. So the Mac side asks the system itself
//! for a "tap" (macOS 14.2 and later) on everything that is played, whatever it is played on; or on
//! what one app plays, so that music goes on beside a film. A browser is one app: the system does not
//! know its tabs apart.
use std::sync::mpsc::SyncSender;
use std::sync::Arc;

use cpal::traits::{DeviceTrait, HostTrait, StreamTrait};

use crate::dub::Through;

pub enum Heard {
    /// Mono samples, at the rate of the capture.
    Sound(Vec<f32>),
    /// The device went away or changed: open it again.
    Gone(String),
}

/// Stops when dropped.
pub struct Capture {
    _stream: cpal::Stream,
    // After the stream: it reads from this.
    #[cfg(target_os = "macos")]
    _tap: mac::Tap,
    pub rate: usize,
}

/// An app that has something to do with sound, for the user to choose.
#[derive(serde::Serialize, Clone, PartialEq, Debug)]
pub struct Player {
    pub id: String,
    pub name: String,
    /// It plays at this moment.
    pub playing: bool,
}

/// Whether another app plays something at this moment. Where the system does not say, nobody does.
pub fn something_plays() -> bool {
    #[cfg(target_os = "macos")]
    return mac::plays();
    #[cfg(not(target_os = "macos"))]
    return false;
}

/// The apps that can be listened to on their own, those that play now first. Empty where that is not possible.
pub fn players() -> Vec<Player> {
    #[cfg(target_os = "macos")]
    return mac::players();
    #[cfg(not(target_os = "macos"))]
    return vec![];
}

/// Changes when a program starts or stops having to do with sound: cheap to ask, unlike parts_of.
pub fn programs() -> Vec<u32> {
    #[cfg(target_os = "macos")]
    return mac::objects();
    #[cfg(not(target_os = "macos"))]
    return vec![];
}

/// The parts of this app the sound system knows. None: it has not played anything yet, or was closed.
pub fn parts_of(app: &str) -> Vec<u32> {
    #[cfg(target_os = "macos")]
    return mac::parts_of(app);
    #[cfg(not(target_os = "macos"))]
    {
        let _ = app;
        vec![]
    }
}

/// How the tap's device is called: this process sees it among the microphones (native_audio.rs).
pub const TAP_NAME: &str = "VibeTranslate subtitles";

/// A hiccup of a busy computer, after which the sound goes on by itself. Everything else means that
/// the stream is over.
pub fn passing(e: &cpal::Error) -> bool {
    matches!(e.kind(), cpal::ErrorKind::Xrun | cpal::ErrorKind::RealtimeDenied)
}

/// Can this computer do it at all?
pub fn supported() -> bool {
    #[cfg(target_os = "macos")]
    return mac::functions().is_some();
    #[cfg(target_os = "windows")]
    return true;
    #[cfg(not(any(target_os = "macos", target_os = "windows")))]
    return false;
}

/// The device sound goes to now, to notice when it is another one.
pub fn output_name() -> String {
    cpal::default_host()
        .default_output_device()
        .and_then(|d| d.description().ok().map(|x| x.name().to_string()))
        .unwrap_or_default()
}

/// Can the sound be taken from the speakers, to be played on by us (dub.rs)? Only a Mac has that. On
/// Windows our own voice would be heard along with the film, and translated once more.
pub fn can_take_over() -> bool {
    cfg!(target_os = "macos") && supported()
}

/// With `through` the sound no longer goes to the speakers but there, to be played on. `only`: these
/// parts of one app (parts_of), and nothing else.
#[cfg(target_os = "macos")]
pub fn open(tx: SyncSender<Heard>, through: Option<Arc<Through>>, only: Option<&[u32]>) -> Result<Capture, String> {
    let tap = mac::Tap::new(through.is_some(), only)?;
    // The device is there at once, the sound it carries a moment later.
    let since = std::time::Instant::now();
    let (device, config) = loop {
        let device = cpal::default_host().input_devices().map_err(|e| e.to_string())?.find(|d| d.description().is_ok_and(|x| x.name() == tap.name));
        if let Some((d, Ok(config))) = device.map(|d| { let c = d.default_input_config(); (d, c) }) {
            break (d, config);
        }
        if since.elapsed().as_millis() > 2500 {
            return Err("the tap did not appear".into());
        }
        std::thread::sleep(std::time::Duration::from_millis(30));
    };
    let (stream, rate) = listen(&device, config, tx, through)?;
    Ok(Capture { _stream: stream, _tap: tap, rate })
}

#[cfg(target_os = "windows")]
pub fn open(tx: SyncSender<Heard>, _through: Option<Arc<Through>>, _only: Option<&[u32]>) -> Result<Capture, String> {
    let device = cpal::default_host().default_output_device().ok_or("no sound device")?;
    let config = device.default_output_config().map_err(|e| e.to_string())?;
    let (stream, rate) = listen(&device, config, tx, None)?;
    Ok(Capture { _stream: stream, rate })
}

#[cfg(not(any(target_os = "macos", target_os = "windows")))]
pub fn open(_tx: SyncSender<Heard>, _through: Option<Arc<Through>>, _only: Option<&[u32]>) -> Result<Capture, String> {
    Err("not on this system".into())
}

#[cfg_attr(not(any(target_os = "macos", target_os = "windows")), allow(dead_code))]
fn listen(device: &cpal::Device, config: cpal::SupportedStreamConfig, tx: SyncSender<Heard>, through: Option<Arc<Through>>) -> Result<(cpal::Stream, usize), String> {
    let (rate, channels, format) = (config.sample_rate() as usize, config.channels().max(1) as usize, config.sample_format());
    let config: cpal::StreamConfig = config.into();
    if let Some(t) = &through {
        t.rate.store(rate as u32, std::sync::atomic::Ordering::Relaxed);
    }
    let failed = tx.clone();
    let on_error = move |e: cpal::Error| {
        if passing(&e) {
            return;
        }
        let _ = failed.try_send(Heard::Gone(e.to_string()));
    };
    macro_rules! build {
        ($t:ty, $to:expr) => {
            device.build_input_stream::<$t, _, _>(
                config.clone(),
                // Full when the other side is far behind: then this piece is lost, not the player's sound.
                move |data: &[$t], _| {
                    if let Some(t) = &through {
                        t.write(data.chunks_exact(channels).map(|c| [$to(c[0]), $to(c[1.min(channels - 1)])]));
                    }
                    let mono = data.chunks_exact(channels).map(|c| c.iter().map(|&s| $to(s)).sum::<f32>() / channels as f32).collect();
                    let _ = tx.try_send(Heard::Sound(mono));
                },
                on_error,
                None,
            )
        };
    }
    let stream = match format {
        cpal::SampleFormat::F32 => build!(f32, |s: f32| s),
        cpal::SampleFormat::I16 => build!(i16, |s: i16| s as f32 / 32768.0),
        cpal::SampleFormat::I32 => build!(i32, |s: i32| s as f32 / 2147483648.0),
        other => return Err(format!("sound format {other:?}")),
    }
    .map_err(|e| e.to_string())?;
    stream.play().map_err(|e| e.to_string())?;
    Ok((stream, rate))
}

#[cfg(target_os = "macos")]
mod mac {
    use std::ffi::{c_char, c_void};
    use std::sync::atomic::{AtomicU32, Ordering};

    use cocoa::base::{id, nil, NO, YES};
    use cocoa::foundation::NSString;
    use objc::runtime::Class;
    use objc::{class, msg_send, sel, sel_impl};

    type CreateTap = unsafe extern "C" fn(id, *mut u32) -> i32;
    type DestroyTap = unsafe extern "C" fn(u32) -> i32;

    #[repr(C)]
    struct Address {
        selector: u32,
        scope: u32,
        element: u32,
    }

    #[link(name = "CoreAudio", kind = "framework")]
    extern "C" {
        fn AudioHardwareCreateAggregateDevice(description: id, device: *mut u32) -> i32;
        fn AudioHardwareDestroyAggregateDevice(device: u32) -> i32;
        fn AudioObjectGetPropertyDataSize(object: u32, address: *const Address, qualifier_size: u32, qualifier: *const c_void, size: *mut u32) -> i32;
        fn AudioObjectGetPropertyData(object: u32, address: *const Address, qualifier_size: u32, qualifier: *const c_void, size: *mut u32, data: *mut c_void) -> i32;
    }
    extern "C" {
        fn dlsym(handle: *mut c_void, name: *const c_char) -> *mut c_void;
        fn proc_pidpath(pid: i32, path: *mut c_void, size: u32) -> i32;
    }
    const DEFAULT: *mut c_void = -2isize as *mut c_void; // RTLD_DEFAULT

    /// Looked up while running: an older macOS does not have them, and the app has to start there.
    pub fn functions() -> Option<(CreateTap, DestroyTap)> {
        Class::get("CATapDescription")?;
        unsafe {
            let create = dlsym(DEFAULT, c"AudioHardwareCreateProcessTap".as_ptr());
            let destroy = dlsym(DEFAULT, c"AudioHardwareDestroyProcessTap".as_ptr());
            if create.is_null() || destroy.is_null() {
                return None;
            }
            Some((std::mem::transmute::<*mut c_void, CreateTap>(create), std::mem::transmute::<*mut c_void, DestroyTap>(destroy)))
        }
    }

    /// Everything that is played, offered as a private input device only this process sees.
    pub struct Tap {
        tap: u32,
        device: u32,
        pub name: String,
    }

    unsafe fn text(s: &str) -> id {
        let s: id = NSString::alloc(nil).init_str(s);
        msg_send![s, autorelease]
    }

    /// This process as the sound system knows it; not before it has played something.
    fn ourselves() -> Option<u32> {
        // 'id2p' (process of a pid), in general, of the system object (1).
        let address = Address { selector: u32::from_be_bytes(*b"id2p"), scope: u32::from_be_bytes(*b"glob"), element: 0 };
        let (pid, mut object, mut size) = (std::process::id() as i32, 0u32, 4u32);
        let status = unsafe { AudioObjectGetPropertyData(1, &address, 4, (&pid as *const i32).cast(), &mut size, (&mut object as *mut u32).cast()) };
        (status == 0 && object != 0).then_some(object)
    }

    /// One property of a process as the sound system knows it.
    fn about(object: u32, what: &[u8; 4]) -> Option<u32> {
        let address = Address { selector: u32::from_be_bytes(*what), scope: u32::from_be_bytes(*b"glob"), element: 0 };
        let (mut value, mut size) = (0u32, 4u32);
        let status = unsafe { AudioObjectGetPropertyData(object, &address, 0, std::ptr::null(), &mut size, (&mut value as *mut u32).cast()) };
        (status == 0).then_some(value)
    }

    /// Every process that has to do with sound, by its number there.
    pub fn objects() -> Vec<u32> {
        let address = Address { selector: u32::from_be_bytes(*b"prs#"), scope: u32::from_be_bytes(*b"glob"), element: 0 };
        let mut size = 0u32;
        if unsafe { AudioObjectGetPropertyDataSize(1, &address, 0, std::ptr::null(), &mut size) } != 0 {
            return vec![];
        }
        let mut all = vec![0u32; size as usize / 4];
        if unsafe { AudioObjectGetPropertyData(1, &address, 0, std::ptr::null(), &mut size, all.as_mut_ptr().cast()) } != 0 {
            return vec![];
        }
        all.truncate(size as usize / 4);
        all
    }

    fn program(pid: i32) -> String {
        let mut path = [0u8; 4096];
        let n = unsafe { proc_pidpath(pid, path.as_mut_ptr().cast(), path.len() as u32) };
        String::from_utf8_lossy(&path[..n.max(0) as usize]).into_owned()
    }

    /// The process macOS holds responsible: Safari, for the part of the system that plays its films.
    fn responsible(pid: i32) -> Option<i32> {
        let f = unsafe { dlsym(DEFAULT, c"responsibility_get_pid_responsible_for_pid".as_ptr()) };
        if f.is_null() {
            return None;
        }
        let f = unsafe { std::mem::transmute::<*mut c_void, unsafe extern "C" fn(i32) -> i32>(f) };
        Some(unsafe { f(pid) }).filter(|&p| p > 0)
    }

    /// Which of the apps with these pids and folders this process belongs to. Browsers play through a
    /// helper that lives inside the app; what was started from a terminal has its own folder first.
    pub(super) fn owner(pid: i32, program: &str, responsible: Option<i32>, apps: &[(i32, &str)]) -> Option<usize> {
        apps.iter()
            .position(|a| a.0 == pid)
            .or_else(|| apps.iter().position(|a| !a.1.is_empty() && program.strip_prefix(a.1).is_some_and(|rest| rest.starts_with('/'))))
            .or_else(|| apps.iter().position(|a| Some(a.0) == responsible))
    }

    /// Each process that belongs to an ordinary app, with that app.
    fn by_app() -> Vec<(u32, String, String)> {
        let running = crate::quiet_apps::running();
        let apps: Vec<(i32, &str)> = running.iter().map(|(pid, place, _)| (*pid, place.as_str())).collect();
        objects()
            .into_iter()
            .filter_map(|object| {
                let pid = about(object, b"ppid")? as i32;
                let app = &running[owner(pid, &program(pid), responsible(pid), &apps)?].2;
                Some((object, app.id.clone(), app.name.clone()))
            })
            .collect()
    }

    /// Asked at the press of a shortcut, so without looking up whose sound it is.
    pub fn plays() -> bool {
        let me = ourselves();
        objects().into_iter().any(|object| Some(object) != me && about(object, b"piro") == Some(1))
    }

    pub fn players() -> Vec<super::Player> {
        let mut all: Vec<super::Player> = vec![];
        for (object, id, name) in by_app() {
            let playing = about(object, b"piro") == Some(1);
            match all.iter_mut().find(|p| p.id == id) {
                Some(p) => p.playing |= playing,
                None => all.push(super::Player { id, name, playing }),
            }
        }
        all.sort_by_key(|p| (!p.playing, p.name.to_lowercase()));
        all
    }

    pub fn parts_of(app: &str) -> Vec<u32> {
        by_app().into_iter().filter(|(_, id, _)| id == app).map(|(object, _, _)| object).collect()
    }

    impl Tap {
        /// Everything but what we play ourselves, or `only` these processes. `take`: it is no longer
        /// heard on the speakers.
        pub fn new(take: bool, only: Option<&[u32]>) -> Result<Self, String> {
            static COUNT: AtomicU32 = AtomicU32::new(0);
            let (create, destroy) = functions().ok_or("this macOS is too old")?;
            let name = format!("{} {}.{}", super::TAP_NAME, std::process::id(), COUNT.fetch_add(1, Ordering::Relaxed));
            // Our own stream was started just before: the system needs a moment to know us.
            let since = std::time::Instant::now();
            let mut me = ourselves();
            while take && me.is_none() && since.elapsed().as_millis() < 1500 {
                std::thread::sleep(std::time::Duration::from_millis(20));
                me = ourselves();
            }
            if take && me.is_none() {
                return Err("we are not known as a player yet".into());
            }
            unsafe {
                let pool: id = msg_send![class!(NSAutoreleasePool), new];
                let made = (|| {
                    let these: id = msg_send![class!(NSMutableArray), array];
                    for &one in only.unwrap_or(me.as_slice()) {
                        let one: id = msg_send![class!(NSNumber), numberWithUnsignedInt: one];
                        let _: () = msg_send![these, addObject: one];
                    }
                    let what: id = msg_send![class!(CATapDescription), alloc];
                    let what: id = if only.is_some() {
                        msg_send![what, initStereoMixdownOfProcesses: these]
                    } else {
                        msg_send![what, initStereoGlobalTapButExcludeProcesses: these]
                    };
                    if what == nil {
                        return Err("no tap description".to_string());
                    }
                    let what: id = msg_send![what, autorelease];
                    let _: () = msg_send![what, setPrivate: YES];
                    let _: () = msg_send![what, setName: text(&name)];
                    let _: () = msg_send![what, setMuteBehavior: if take { 2isize } else { 0isize }]; // 2: silent for as long as we listen
                    let uuid: id = msg_send![what, UUID];
                    let uuid: id = msg_send![uuid, UUIDString];

                    let mut tap = 0;
                    let status = create(what, &mut tap);
                    if status != 0 || tap == 0 {
                        return Err(format!("tap refused ({status})"));
                    }
                    let yes: id = msg_send![class!(NSNumber), numberWithBool: YES];
                    let no: id = msg_send![class!(NSNumber), numberWithBool: NO];
                    let one: id = msg_send![class!(NSMutableDictionary), dictionary];
                    let _: () = msg_send![one, setObject: uuid forKey: text("uid")];
                    let _: () = msg_send![one, setObject: yes forKey: text("drift")];
                    let taps: id = msg_send![class!(NSArray), arrayWithObject: one];
                    let all: id = msg_send![class!(NSMutableDictionary), dictionary];
                    let uid = text(&format!("id.vibetranslate.{name}"));
                    let _: () = msg_send![all, setObject: uid forKey: text("uid")];
                    let _: () = msg_send![all, setObject: text(&name) forKey: text("name")];
                    let _: () = msg_send![all, setObject: yes forKey: text("private")];
                    let _: () = msg_send![all, setObject: no forKey: text("tapautostart")];
                    let _: () = msg_send![all, setObject: taps forKey: text("taps")];
                    let mut device = 0;
                    let status = AudioHardwareCreateAggregateDevice(all, &mut device);
                    if status != 0 || device == 0 {
                        destroy(tap);
                        return Err(format!("tap device refused ({status})"));
                    }
                    Ok((tap, device))
                })();
                let _: () = msg_send![pool, drain];
                made.map(|(tap, device)| Self { tap, device, name })
            }
        }
    }

    impl Drop for Tap {
        fn drop(&mut self) {
            unsafe {
                AudioHardwareDestroyAggregateDevice(self.device);
                if let Some((_, destroy)) = functions() {
                    destroy(self.tap);
                }
            }
        }
    }
}

#[cfg(all(test, target_os = "macos"))]
mod tests {
    use super::mac::owner;

    #[test]
    fn a_helper_belongs_to_its_app() {
        let apps = [(10, "/Applications/Orca.app"), (20, "/Applications/Google Chrome.app"), (30, "/Applications/Safari.app"), (40, "")];
        let of = |pid, program, responsible| owner(pid, program, responsible, &apps);
        assert_eq!(of(20, "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome", Some(20)), Some(1));
        // Started from a terminal in Orca: still Chrome.
        assert_eq!(of(21, "/Applications/Google Chrome.app/Contents/Frameworks/x/Helper.app/Contents/MacOS/Helper", Some(10)), Some(1));
        assert_eq!(of(31, "/System/Library/Frameworks/WebKit.framework/x/com.apple.WebKit.GPU", Some(30)), Some(2));
        assert_eq!(of(11, "/usr/bin/afplay", Some(10)), Some(0));
        assert_eq!(of(50, "/Applications/Safari.app.old/x", None), None);
        assert_eq!(of(51, "/usr/sbin/systemsoundserverd", Some(51)), None);
    }

    /// `cargo test --bin vibetranslate who_plays -- --nocapture`: counts only, no names.
    #[test]
    fn who_plays() {
        let t0 = std::time::Instant::now();
        let all = super::players();
        println!("{} apps, {} playing, {:?}", all.len(), all.iter().filter(|p| p.playing).count(), t0.elapsed());
        for p in &all {
            assert!(!super::parts_of(&p.id).is_empty());
        }
        assert!(super::parts_of("no.such.app").is_empty());
        let t0 = std::time::Instant::now();
        assert!(!super::programs().is_empty());
        println!("the list alone {:?}", t0.elapsed());
    }

    /// Plays VT_SOUND nearly inaudibly and listens to that player alone: only how loud it was, whatever
    /// else plays. `VT_SOUND=<file> cargo test --bin vibetranslate hears_one -- --ignored --nocapture`
    #[test]
    #[ignore]
    fn hears_one() {
        let before = super::programs();
        let mut player = std::process::Command::new("afplay").args(["-v", "0.001", &std::env::var("VT_SOUND").unwrap()]).spawn().unwrap();
        std::thread::sleep(std::time::Duration::from_millis(800));
        let its: Vec<u32> = super::programs().into_iter().filter(|p| !before.contains(p)).collect();
        assert_eq!(its.len(), 1, "the player alone is new");
        let loudest = |only: &[u32]| {
            let (tx, rx) = std::sync::mpsc::sync_channel(4096);
            let _c = super::open(tx, None, Some(only)).unwrap();
            let t0 = std::time::Instant::now();
            let (mut n, mut peak) = (0, 0f32);
            while t0.elapsed().as_secs() < 3 {
                if let Ok(super::Heard::Sound(x)) = rx.recv_timeout(std::time::Duration::from_millis(200)) {
                    (n, peak) = (n + x.len(), x.iter().fold(peak, |m, v| m.max(v.abs())));
                }
            }
            (n, peak)
        };
        let (n, peak) = loudest(&its);
        println!("the player: {n} samples, loudest {peak}");
        let others: Vec<(bool, (usize, f32))> = super::players().iter().map(|p| (p.playing, loudest(&super::parts_of(&p.id)))).collect();
        println!("other apps (plays now, samples and loudest): {others:?}");
        let _ = player.kill();
        let _ = player.wait();
        assert!(n > 0 && peak > 0.0 && peak < 0.0015);
        assert!(others.iter().all(|(playing, (_, peak))| *playing || *peak == 0.0), "what does not play is silent");
    }
}
