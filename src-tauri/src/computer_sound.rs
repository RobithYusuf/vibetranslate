//! What the computer is playing, as sound to listen to (subtitles.rs). Never the microphone.
//!
//! Windows can record what goes to the speakers, and cpal does that when an output device is opened
//! as an input. On a Mac cpal does it too, but only for a device without a microphone: for a USB
//! headset it would quietly record the microphone instead. So the Mac side asks the system itself
//! for a "tap" (macOS 14.2 and later) on everything that is played, whatever it is played on.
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

/// With `through` the sound no longer goes to the speakers but there, to be played on.
#[cfg(target_os = "macos")]
pub fn open(tx: SyncSender<Heard>, through: Option<Arc<Through>>) -> Result<Capture, String> {
    let tap = mac::Tap::new(through.is_some())?;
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
pub fn open(tx: SyncSender<Heard>, _through: Option<Arc<Through>>) -> Result<Capture, String> {
    let device = cpal::default_host().default_output_device().ok_or("no sound device")?;
    let config = device.default_output_config().map_err(|e| e.to_string())?;
    let (stream, rate) = listen(&device, config, tx, None)?;
    Ok(Capture { _stream: stream, rate })
}

#[cfg(not(any(target_os = "macos", target_os = "windows")))]
pub fn open(_tx: SyncSender<Heard>, _through: Option<Arc<Through>>) -> Result<Capture, String> {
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
        fn AudioObjectGetPropertyData(object: u32, address: *const Address, qualifier_size: u32, qualifier: *const c_void, size: *mut u32, data: *mut c_void) -> i32;
    }
    extern "C" {
        fn dlsym(handle: *mut c_void, name: *const c_char) -> *mut c_void;
    }

    /// Looked up while running: an older macOS does not have them, and the app has to start there.
    pub fn functions() -> Option<(CreateTap, DestroyTap)> {
        const DEFAULT: *mut c_void = -2isize as *mut c_void; // RTLD_DEFAULT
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

    impl Tap {
        /// Without what we play ourselves. `take`: it is no longer heard on the speakers.
        pub fn new(take: bool) -> Result<Self, String> {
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
                    let not: id = msg_send![class!(NSMutableArray), array];
                    if let Some(me) = me {
                        let me: id = msg_send![class!(NSNumber), numberWithUnsignedInt: me];
                        let _: () = msg_send![not, addObject: me];
                    }
                    let what: id = msg_send![class!(CATapDescription), alloc];
                    let what: id = msg_send![what, initStereoGlobalTapButExcludeProcesses: not];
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
