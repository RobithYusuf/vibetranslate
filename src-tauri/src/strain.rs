//! How hard the computer has to work just now, for the live text to keep out of the way: it is only a
//! preview, and on a laptop that renders a film its model came before the popup and the microphone.
use std::sync::Mutex;
use std::time::{Duration, Instant};

/// Looked at this often. At the press itself it would be too late: opening the popup is work too.
const EVERY: Duration = Duration::from_secs(3);
/// All cores together at this much of what they can do.
const FULL: f64 = 0.9;

#[derive(Clone, Copy)]
struct Look {
    at: Instant,
    busy: u64,
    all: u64,
}
/// The one before the last, and the last.
static LOOKS: Mutex<Option<(Look, Look)>> = Mutex::new(None);

/// "memory": hardly any is left; "cpu": every core is busy; "none". Costs nothing: it was looked at before.
#[tauri::command]
pub fn computer_strain() -> &'static str {
    let mut looks = LOOKS.lock().unwrap_or_else(|e| e.into_inner());
    if memory_is_short() {
        return "memory";
    }
    let Some((busy, all)) = system::ticks() else { return "none" };
    let now = Look { at: Instant::now(), busy, all };
    let Some((before, _)) = *looks else {
        *looks = Some((now, now));
        std::thread::spawn(watch);
        return "none";
    };
    if share(before, now).is_some_and(|s| s >= FULL) { "cpu" } else { "none" }
}

fn watch() {
    loop {
        std::thread::sleep(EVERY);
        let Some((busy, all)) = system::ticks() else { return };
        let mut looks = LOOKS.lock().unwrap_or_else(|e| e.into_inner());
        let last = looks.map(|l| l.1);
        let now = Look { at: Instant::now(), busy, all };
        *looks = Some((last.unwrap_or(now), now));
    }
}

/// None when too little time lies between the two to say anything.
fn share(a: Look, b: Look) -> Option<f64> {
    let all = b.all.wrapping_sub(a.all);
    (b.at.duration_since(a.at) >= Duration::from_secs(2) && all > 0).then(|| b.busy.wrapping_sub(a.busy) as f64 / all as f64)
}

fn memory_is_short() -> bool {
    system::memory_is_short().unwrap_or(false)
}

#[cfg(target_os = "macos")]
mod system {
    use std::ffi::{c_char, c_void};
    extern "C" {
        fn mach_host_self() -> u32;
        fn host_statistics(host: u32, flavor: i32, info: *mut u32, count: *mut u32) -> i32;
        fn sysctlbyname(name: *const c_char, old: *mut c_void, len: *mut usize, new: *const c_void, new_len: usize) -> i32;
    }

    /// Ticks of all cores since the start: those with work, and all.
    pub fn ticks() -> Option<(u64, u64)> {
        const HOST_CPU_LOAD_INFO: i32 = 3;
        let (mut t, mut n) = ([0u32; 4], 4u32); // user, system, idle, nice
        if unsafe { host_statistics(mach_host_self(), HOST_CPU_LOAD_INFO, t.as_mut_ptr(), &mut n) } != 0 {
            return None;
        }
        let all = t.iter().map(|v| *v as u64).sum::<u64>();
        // What runs at the lowest priority gives way by itself.
        Some((t[0] as u64 + t[1] as u64, all))
    }

    /// macOS says so itself: 1 is normal, 2 a warning, 4 critical.
    pub fn memory_is_short() -> Option<bool> {
        let (mut level, mut len) = (0i32, 4usize);
        let r = unsafe { sysctlbyname(c"kern.memorystatus_vm_pressure_level".as_ptr(), &mut level as *mut i32 as *mut c_void, &mut len, std::ptr::null(), 0) };
        (r == 0).then_some(level >= 2)
    }
}

#[cfg(target_os = "windows")]
mod system {
    #[repr(C)]
    #[derive(Default)]
    struct FileTime {
        low: u32,
        high: u32,
    }
    #[repr(C)]
    #[derive(Default)]
    struct MemoryStatus {
        length: u32,
        load: u32,
        rest: [u64; 7],
    }
    #[link(name = "kernel32")]
    extern "system" {
        fn GetSystemTimes(idle: *mut FileTime, kernel: *mut FileTime, user: *mut FileTime) -> i32;
        fn GlobalMemoryStatusEx(status: *mut MemoryStatus) -> i32;
    }

    pub fn ticks() -> Option<(u64, u64)> {
        let (mut idle, mut kernel, mut user) = (FileTime::default(), FileTime::default(), FileTime::default());
        if unsafe { GetSystemTimes(&mut idle, &mut kernel, &mut user) } == 0 {
            return None;
        }
        let n = |t: &FileTime| (t.high as u64) << 32 | t.low as u64;
        // The kernel's time has the idle time in it.
        let all = n(&kernel) + n(&user);
        Some((all - n(&idle), all))
    }

    pub fn memory_is_short() -> Option<bool> {
        let mut m = MemoryStatus { length: std::mem::size_of::<MemoryStatus>() as u32, ..Default::default() };
        (unsafe { GlobalMemoryStatusEx(&mut m) } != 0).then_some(m.load >= 95)
    }
}

#[cfg(target_os = "linux")]
mod system {
    pub fn ticks() -> Option<(u64, u64)> {
        let stat = std::fs::read_to_string("/proc/stat").ok()?;
        let t: Vec<u64> = stat.lines().next()?.split_whitespace().skip(1).filter_map(|v| v.parse().ok()).take(8).collect();
        let all = t.iter().sum::<u64>();
        // Idle, waiting for the disk, and nice, which gives way by itself.
        Some((all - t.get(3)? - t.get(4)? - t.get(1)?, all))
    }

    pub fn memory_is_short() -> Option<bool> {
        let info = std::fs::read_to_string("/proc/meminfo").ok()?;
        let of = |name: &str| info.lines().find(|l| l.starts_with(name))?.split_whitespace().nth(1)?.parse::<u64>().ok();
        Some(of("MemAvailable:")? * 20 < of("MemTotal:")?)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_system_answers() {
        let (busy, all) = system::ticks().unwrap();
        assert!(busy > 0 && busy < all);
        assert!(system::memory_is_short().is_some());
        // macOS answers with the same numbers for a while when it is asked often.
        let (mut busier, mut more) = (busy, all);
        for _ in 0..30 {
            std::thread::sleep(Duration::from_millis(200));
            (busier, more) = system::ticks().unwrap();
            if more > all {
                break;
            }
        }
        assert!(more > all && busier - busy <= more - all, "{busy}/{all} then {busier}/{more}");
    }

    #[test]
    fn a_moment_says_nothing() {
        let at = Instant::now();
        let look = |s: u64, busy, all| Look { at: at + Duration::from_secs(s), busy, all };
        assert_eq!(share(look(0, 0, 0), look(1, 100, 100)), None);
        assert_eq!(share(look(0, 50, 100), look(4, 140, 200)), Some(0.9));
        assert_eq!(share(look(0, 50, 100), look(4, 50, 100)), None);
    }
}
