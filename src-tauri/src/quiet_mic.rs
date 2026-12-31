//! The microphone without what this Mac itself plays: Apple's voice processing (the audio unit "vpio", which calls use as well)
//! knows what goes to the loudspeaker and takes it out of what the microphone hears. For a page that listens while a
//! film goes on and may answer aloud. Other people in the room are heard as before. macOS only; without it, or when it cannot be
//! opened, the ordinary microphone is used (native_audio.rs).
use crate::native_audio::Msg;
use std::ffi::c_void;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::mpsc::SyncSender;

pub const RATE: usize = 48_000;
type Status = i32;
type Unit = *mut c_void;

const fn four(s: &[u8; 4]) -> u32 {
    u32::from_be_bytes(*s)
}
#[repr(C)]
struct Description {
    kind: u32,
    sub: u32,
    maker: u32,
    flags: u32,
    mask: u32,
}
#[repr(C)]
#[derive(Clone, Copy)]
struct Format {
    rate: f64,
    id: u32,
    flags: u32,
    bytes_per_packet: u32,
    frames_per_packet: u32,
    bytes_per_frame: u32,
    channels: u32,
    bits: u32,
    reserved: u32,
}
#[repr(C)]
struct Buffer {
    channels: u32,
    size: u32,
    data: *mut c_void,
}
#[repr(C)]
struct Buffers {
    count: u32,
    first: Buffer,
}
type Callback = extern "C" fn(*mut c_void, *mut u32, *const c_void, u32, u32, *mut Buffers) -> Status;
#[repr(C)]
struct CallbackAt {
    call: Callback,
    with: *mut c_void,
}
/// How much softer everything else gets meanwhile: as little as macOS allows.
#[repr(C)]
struct Ducking {
    advanced: u8,
    level: u32,
}
#[repr(C)]
struct Address {
    selector: u32,
    scope: u32,
    element: u32,
}

#[link(name = "AudioToolbox", kind = "framework")]
extern "C" {
    fn AudioComponentFindNext(after: *mut c_void, d: *const Description) -> *mut c_void;
    fn AudioComponentInstanceNew(c: *mut c_void, out: *mut Unit) -> Status;
    fn AudioComponentInstanceDispose(u: Unit) -> Status;
    fn AudioUnitSetProperty(u: Unit, id: u32, scope: u32, element: u32, data: *const c_void, size: u32) -> Status;
    fn AudioUnitInitialize(u: Unit) -> Status;
    fn AudioUnitUninitialize(u: Unit) -> Status;
    fn AudioUnitRender(u: Unit, flags: *mut u32, at: *const c_void, bus: u32, frames: u32, data: *mut Buffers) -> Status;
    fn AudioOutputUnitStart(u: Unit) -> Status;
    fn AudioOutputUnitStop(u: Unit) -> Status;
}
#[link(name = "CoreAudio", kind = "framework")]
extern "C" {
    fn AudioObjectGetPropertyDataSize(o: u32, a: *const Address, n: u32, q: *const c_void, size: *mut u32) -> Status;
    fn AudioObjectGetPropertyData(o: u32, a: *const Address, n: u32, q: *const c_void, size: *mut u32, data: *mut c_void) -> Status;
}

const GLOBAL: u32 = 0;
const INPUT: u32 = 1;
const OUTPUT: u32 = 2;
/// The two sides of the unit: what is played, and what is heard.
const PLAYS: u32 = 0;
const HEARS: u32 = 1;

struct Ear {
    unit: Unit,
    tx: SyncSender<Msg>,
    pieces: AtomicU64,
}
pub struct QuietMic {
    unit: Unit,
    ear: *mut Ear,
}

extern "C" fn hears(with: *mut c_void, flags: *mut u32, at: *const c_void, _: u32, frames: u32, _: *mut Buffers) -> Status {
    let ear = unsafe { &*(with as *const Ear) };
    let mut piece = vec![0f32; frames as usize];
    let mut to = Buffers { count: 1, first: Buffer { channels: 1, size: frames * 4, data: piece.as_mut_ptr().cast() } };
    let s = unsafe { AudioUnitRender(ear.unit, flags, at, HEARS, frames, &mut to) };
    if s == 0 {
        ear.pieces.fetch_add(1, Ordering::Relaxed);
        let _ = ear.tx.try_send(Msg::Data(piece));
    }
    s
}
/// Nothing is played through it, but it wants something to play.
extern "C" fn plays(_: *mut c_void, _: *mut u32, _: *const c_void, _: u32, _: u32, to: *mut Buffers) -> Status {
    unsafe {
        let all = std::slice::from_raw_parts_mut(std::ptr::addr_of_mut!((*to).first), (*to).count as usize);
        for b in all.iter().filter(|b| !b.data.is_null()) {
            std::ptr::write_bytes(b.data.cast::<u8>(), 0, b.size as usize);
        }
    }
    0
}

/// The number of the microphone with this name.
fn device(name: &str) -> Option<u32> {
    let at = |selector: &[u8; 4], scope: &[u8; 4]| Address { selector: four(selector), scope: four(scope), element: 0 };
    let mut size = 0u32;
    let all = at(b"dev#", b"glob");
    unsafe {
        if AudioObjectGetPropertyDataSize(1, &all, 0, std::ptr::null(), &mut size) != 0 {
            return None;
        }
        let mut ids = vec![0u32; size as usize / 4];
        if AudioObjectGetPropertyData(1, &all, 0, std::ptr::null(), &mut size, ids.as_mut_ptr().cast()) != 0 {
            return None;
        }
        ids.into_iter().find(|id| {
            // Something with the same name can also be a loudspeaker: it has to have an input.
            let mut n = 0u32;
            if AudioObjectGetPropertyDataSize(*id, &at(b"stm#", b"inpt"), 0, std::ptr::null(), &mut n) != 0 || n == 0 {
                return false;
            }
            let (mut s, mut size): (core_foundation::string::CFStringRef, u32) = (std::ptr::null(), 8);
            if AudioObjectGetPropertyData(*id, &at(b"lnam", b"glob"), 0, std::ptr::null(), &mut size, std::ptr::addr_of_mut!(s).cast()) != 0 || s.is_null() {
                return false;
            }
            use core_foundation::base::TCFType;
            core_foundation::string::CFString::wrap_under_create_rule(s) == name
        })
    }
}

impl QuietMic {
    /// `name`: the microphone that is wanted. What it hears comes at `RATE`, one channel.
    pub fn open(name: &str, tx: SyncSender<Msg>) -> Result<Self, String> {
        let find = Description { kind: four(b"auou"), sub: four(b"vpio"), maker: four(b"appl"), flags: 0, mask: 0 };
        let mut unit: Unit = std::ptr::null_mut();
        unsafe {
            let c = AudioComponentFindNext(std::ptr::null_mut(), &find);
            if c.is_null() || AudioComponentInstanceNew(c, &mut unit) != 0 || unit.is_null() {
                return Err("no voice processing here".into());
            }
        }
        let ear = Box::into_raw(Box::new(Ear { unit, tx, pieces: AtomicU64::new(0) }));
        // From here on whatever goes wrong is put away by dropping it.
        let mic = Self { unit, ear };
        fn set<T>(unit: Unit, id: u32, scope: u32, element: u32, v: &T) -> Status {
            unsafe { AudioUnitSetProperty(unit, id, scope, element, (v as *const T).cast(), std::mem::size_of::<T>() as u32) }
        }
        let must = |what: &str, s: Status| if s == 0 { Ok(()) } else { Err(format!("{what} {s}")) };
        let id = device(name).ok_or("the microphone is not there")?;
        must("device", set(unit, 2000, GLOBAL, HEARS, &id))?;
        // Float, native, packed, each channel by itself.
        let one = Format { rate: RATE as f64, id: four(b"lpcm"), flags: 1 | 8 | 32, bytes_per_packet: 4, frames_per_packet: 1, bytes_per_frame: 4, channels: 1, bits: 32, reserved: 0 };
        must("format heard", set(unit, 8, OUTPUT, HEARS, &one))?;
        must("format played", set(unit, 8, INPUT, PLAYS, &one))?;
        must("ear", set(unit, 2005, GLOBAL, HEARS, &CallbackAt { call: hears, with: ear.cast() }))?;
        must("mouth", set(unit, 23, INPUT, PLAYS, &CallbackAt { call: plays, with: std::ptr::null_mut() }))?;
        // It would make faint leftovers of a film loud again; how loud a voice is made is our own affair. Neither is a reason to give up.
        let _ = set(unit, 2101, GLOBAL, HEARS, &0u32);
        let ducks = set(unit, 2108, GLOBAL, PLAYS, &Ducking { advanced: 0, level: 10 });
        unsafe {
            must("start", AudioUnitInitialize(unit))?;
            must("start", AudioOutputUnitStart(unit))?;
        }
        if ducks != 0 {
            crate::diag::log("audio", "other sound may get softer meanwhile");
        }
        Ok(mic)
    }
    /// How many pieces it has heard: with none it is deaf.
    pub fn pieces(&self) -> u64 {
        unsafe { (*self.ear).pieces.load(Ordering::Relaxed) }
    }
}
/// Until `stop`. It can fall silent when another loudspeaker is chosen or headphones are put in: then it is opened anew.
pub fn keep(first: QuietMic, name: &str, tx: &SyncSender<Msg>, stop: &AtomicBool) {
    use std::time::{Duration, Instant};
    let (mut mic, mut had, mut since, mut deaf) = (Some(first), 0, Instant::now(), 0);
    while !stop.load(Ordering::SeqCst) {
        std::thread::sleep(Duration::from_millis(20));
        let now = mic.as_ref().map_or(0, |m| m.pieces());
        if now != had {
            (had, since, deaf) = (now, Instant::now(), 0);
        } else if since.elapsed() > Duration::from_millis(2500) {
            drop(mic.take());
            deaf += 1;
            if deaf > 2 {
                let _ = tx.try_send(Msg::Gone("it hears nothing".into())); // said, instead of listening to nothing for ever
                return;
            }
            crate::diag::log("audio", "it fell silent, and is opened again");
            match QuietMic::open(name, tx.clone()) {
                Ok(m) => (mic, had, since) = (Some(m), 0, Instant::now()),
                Err(e) => {
                    let _ = tx.try_send(Msg::Gone(e));
                    return;
                }
            }
        }
    }
}

impl Drop for QuietMic {
    fn drop(&mut self) {
        unsafe {
            AudioOutputUnitStop(self.unit);
            AudioUnitUninitialize(self.unit);
            // No call comes any more after this.
            AudioComponentInstanceDispose(self.unit);
            drop(Box::from_raw(self.ear));
        }
    }
}

/// macOS can leave out other people and noise as well ("Voice Isolation"), but only the user may choose that, in a menu of its own.
/// What is chosen: "standard", "wide" or "voice".
#[tauri::command]
pub fn mic_mode() -> &'static str {
    use objc::{msg_send, sel, sel_impl};
    let Some(cls) = objc::runtime::Class::get("AVCaptureDevice") else { return "standard" };
    let has: objc::runtime::BOOL = unsafe { msg_send![cls, respondsToSelector: sel!(activeMicrophoneMode)] };
    if has == objc::runtime::NO {
        return "standard"; // before macOS 12
    }
    match unsafe { msg_send![cls, activeMicrophoneMode] } {
        2i64 => "voice",
        1i64 => "wide",
        _ => "standard",
    }
}
#[tauri::command]
pub fn mic_mode_choose(app: tauri::AppHandle) {
    let _ = app.run_on_main_thread(|| {
        use objc::{msg_send, sel, sel_impl};
        let Some(cls) = objc::runtime::Class::get("AVCaptureDevice") else { return };
        unsafe {
            let has: objc::runtime::BOOL = msg_send![cls, respondsToSelector: sel!(showSystemUserInterface:)];
            if has != objc::runtime::NO {
                let _: () = msg_send![cls, showSystemUserInterface: 2i64]; // the modes of the microphone
            }
        }
    });
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::time::{Duration, Instant};

    fn loud(all: &[f32]) -> f64 {
        20.0 * (all.iter().map(|x| (*x as f64).powi(2)).sum::<f64>() / all.len().max(1) as f64).sqrt().max(1e-9).log10()
    }
    /// Plays a clip on the loudspeaker and hears it, with and without: QUIET_CLIP=<wav> QUIET_MIC=<name> QUIET_OUT=<folder>.
    #[test]
    #[ignore = "plays sound and uses the microphone"]
    fn what_the_mac_plays_is_not_heard() {
        let (Ok(clip), Ok(name), Ok(out)) = (std::env::var("QUIET_CLIP"), std::env::var("QUIET_MIC"), std::env::var("QUIET_OUT")) else { return };
        for quiet in [false, true] {
            let (tx, rx) = std::sync::mpsc::sync_channel(4096);
            let t = Instant::now();
            let (_a, _b, rate) = if quiet {
                let m = QuietMic::open(&name, tx).expect("it opens");
                (Some(m), None, RATE)
            } else {
                let (s, r) = crate::native_audio::plain_for_test(&name, tx).expect("it opens");
                (None, Some(s), r)
            };
            println!("quiet {quiet}: open after {} ms", t.elapsed().as_millis());
            std::thread::sleep(Duration::from_millis(1500));
            let before: Vec<f32> = rx.try_iter().filter_map(|m| if let Msg::Data(d) = m { Some(d) } else { None }).flatten().collect();
            let mut play = std::process::Command::new("/usr/bin/afplay").arg(&clip).spawn().unwrap();
            // QUIET_VOICE="<another loudspeaker>|<a sentence>": somebody who speaks meanwhile; what comes from there is not taken out.
            if let Some((at, text)) = std::env::var("QUIET_VOICE").ok().as_deref().and_then(|v| v.split_once('|')) {
                std::thread::sleep(Duration::from_millis(2500));
                let _ = std::process::Command::new("/usr/bin/say").args(["-a", at, "-v", "Damayanti", text]).status();
            }
            let _ = play.wait();
            let during: Vec<f32> = rx.try_iter().filter_map(|m| if let Msg::Data(d) = m { Some(d) } else { None }).flatten().collect();
            println!("quiet {quiet}: {rate} Hz, room {:.1} dB, while it plays {:.1} dB, {:.1} s", loud(&before[before.len() / 2..]), loud(&during), during.len() as f64 / rate as f64);
            let pcm: Vec<u8> = during.iter().flat_map(|x| ((x.clamp(-1.0, 1.0) * 32767.0) as i16).to_le_bytes()).collect();
            std::fs::write(format!("{out}/{}.s16", if quiet { "quiet" } else { "plain" }), pcm).unwrap();
        }
    }
}
