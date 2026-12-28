//! What the whole app takes just now: this process, those that listen and speak, and the ones the system runs for our
//! pages. Shown in Settings › About, and noted now and then, so that a report of a slow computer says whether it was us.
use std::time::{Duration, Instant};

const EVERY: Duration = Duration::from_secs(15 * 60);
/// So long between two looks for the share of the processor.
const APART: Duration = Duration::from_millis(1200);

#[derive(serde::Serialize, Clone, Copy, Debug)]
pub struct Weight {
    /// Megabytes.
    memory: u64,
    /// Percent of the whole computer, all its cores together.
    processor: f64,
    processes: usize,
}

/// Memory in bytes and processor time so far, of each process of ours.
struct Look {
    at: Instant,
    all: Vec<(u32, u64, Duration)>,
}

fn look() -> Look {
    Look { at: Instant::now(), all: system::ours().into_iter().filter_map(|p| system::of(p).map(|(m, t)| (p, m, t))).collect() }
}

fn between(a: &Look, b: &Look, cores: usize) -> Weight {
    // One that is new since then counts with all it has done, one that is gone not at all.
    let worked: f64 = b.all.iter().map(|(p, _, t)| t.saturating_sub(a.all.iter().find(|x| x.0 == *p).map_or(Duration::ZERO, |x| x.2)).as_secs_f64()).sum();
    let time = b.at.duration_since(a.at).as_secs_f64().max(0.001);
    Weight { memory: b.all.iter().map(|x| x.1).sum::<u64>() / (1024 * 1024), processor: (worked / time / cores.max(1) as f64 * 1000.0).round() / 10.0, processes: b.all.len() }
}

fn cores() -> usize {
    std::thread::available_parallelism().map_or(1, |n| n.get())
}

#[tauri::command]
pub async fn app_weight() -> Weight {
    let first = look();
    std::thread::sleep(APART);
    between(&first, &look(), cores())
}

pub fn note_now_and_then() {
    let _ = std::thread::Builder::new().name("weight".into()).spawn(|| {
        std::thread::sleep(Duration::from_secs(120));
        let mut last = look();
        loop {
            std::thread::sleep(EVERY);
            let now = look();
            let w = between(&last, &now, cores());
            crate::diag::log("weight", &format!("{} MB in {} processes, {:.1} % of the processor since the last look", w.memory, w.processes, w.processor));
            last = now;
        }
    });
}

#[cfg(target_os = "macos")]
mod system {
    use std::ffi::{c_char, c_void};
    use std::time::Duration;

    #[repr(C)]
    #[derive(Default)]
    struct Usage {
        uuid: [u8; 16],
        user: u64,
        system: u64,
        _wakeups: [u64; 3],
        _wired: u64,
        _resident: u64,
        /// What Activity Monitor calls memory.
        footprint: u64,
        _began: u64,
        _ended: u64,
    }
    #[repr(C)]
    struct Timebase {
        numer: u32,
        denom: u32,
    }
    extern "C" {
        fn proc_listallpids(buffer: *mut c_void, size: i32) -> i32;
        fn proc_pid_rusage(pid: i32, flavor: i32, usage: *mut Usage) -> i32;
        fn mach_timebase_info(info: *mut Timebase) -> i32;
        fn dlsym(handle: *mut c_void, name: *const c_char) -> *mut c_void;
    }

    /// The pages of a window are drawn by processes of the system, which it books on the app they work for.
    pub fn ours() -> Vec<u32> {
        let me = std::process::id() as i32;
        let mut pids = vec![0i32; 8192];
        let n = unsafe { proc_listallpids(pids.as_mut_ptr().cast(), (pids.len() * 4) as i32) };
        pids.truncate(n.max(0) as usize);
        const DEFAULT: *mut c_void = -2isize as *mut c_void;
        let whose = unsafe { dlsym(DEFAULT, c"responsibility_get_pid_responsible_for_pid".as_ptr()) };
        if whose.is_null() {
            return vec![me as u32];
        }
        let whose: extern "C" fn(i32) -> i32 = unsafe { std::mem::transmute(whose) };
        // Started from a terminal, that terminal is the responsible one: then only this process is surely ours.
        let mut all: Vec<u32> = pids.into_iter().filter(|p| *p > 0 && *p != me && whose(*p) == me).map(|p| p as u32).collect();
        all.push(me as u32);
        all
    }

    pub fn of(pid: u32) -> Option<(u64, Duration)> {
        let mut u = Usage::default();
        if unsafe { proc_pid_rusage(pid as i32, 0, &mut u) } != 0 {
            return None;
        }
        let mut b = Timebase { numer: 1, denom: 1 };
        unsafe { mach_timebase_info(&mut b) };
        Some((u.footprint, Duration::from_nanos(((u.user + u.system) as u128 * b.numer as u128 / b.denom.max(1) as u128) as u64)))
    }
}

/// Itself and whatever it started, and what those started.
#[cfg(not(target_os = "macos"))]
fn family(all: &[(u32, u32)], me: u32) -> Vec<u32> {
    let mut found = vec![me];
    let mut i = 0;
    while i < found.len() {
        let parent = found[i];
        found.extend(all.iter().filter(|(p, of)| *of == parent && *p != parent).map(|x| x.0).filter(|p| !found.contains(p)).collect::<Vec<_>>());
        i += 1;
    }
    found
}

#[cfg(target_os = "windows")]
mod system {
    use std::time::Duration;
    use windows::Win32::Foundation::{CloseHandle, FILETIME};
    use windows::Win32::System::Diagnostics::ToolHelp::{CreateToolhelp32Snapshot, Process32FirstW, Process32NextW, PROCESSENTRY32W, TH32CS_SNAPPROCESS};
    use windows::Win32::System::ProcessStatus::{GetProcessMemoryInfo, PROCESS_MEMORY_COUNTERS, PROCESS_MEMORY_COUNTERS_EX};
    use windows::Win32::System::Threading::{GetProcessTimes, OpenProcess, PROCESS_QUERY_LIMITED_INFORMATION};

    pub fn ours() -> Vec<u32> {
        let mut all = vec![];
        unsafe {
            if let Ok(snap) = CreateToolhelp32Snapshot(TH32CS_SNAPPROCESS, 0) {
                let mut e = PROCESSENTRY32W { dwSize: std::mem::size_of::<PROCESSENTRY32W>() as u32, ..Default::default() };
                let mut more = Process32FirstW(snap, &mut e).is_ok();
                while more {
                    all.push((e.th32ProcessID, e.th32ParentProcessID));
                    more = Process32NextW(snap, &mut e).is_ok();
                }
                let _ = CloseHandle(snap);
            }
        }
        super::family(&all, std::process::id())
    }

    pub fn of(pid: u32) -> Option<(u64, Duration)> {
        unsafe {
            let p = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, false, pid).ok()?;
            let mut m = PROCESS_MEMORY_COUNTERS_EX::default();
            let size = std::mem::size_of::<PROCESS_MEMORY_COUNTERS_EX>() as u32;
            let memory = GetProcessMemoryInfo(p, (&mut m as *mut PROCESS_MEMORY_COUNTERS_EX).cast::<PROCESS_MEMORY_COUNTERS>(), size);
            let (mut a, mut b, mut kernel, mut user) = (FILETIME::default(), FILETIME::default(), FILETIME::default(), FILETIME::default());
            let times = GetProcessTimes(p, &mut a, &mut b, &mut kernel, &mut user);
            let _ = CloseHandle(p);
            memory.ok()?;
            times.ok()?;
            let n = |t: FILETIME| (t.dwHighDateTime as u64) << 32 | t.dwLowDateTime as u64;
            Some((m.PrivateUsage as u64, Duration::from_nanos((n(kernel) + n(user)) * 100)))
        }
    }
}

#[cfg(target_os = "linux")]
mod system {
    use std::time::Duration;

    /// The fields of /proc/<pid>/stat after the name, which may have blanks and brackets in it.
    fn stat(pid: u32) -> Option<Vec<String>> {
        let s = std::fs::read_to_string(format!("/proc/{pid}/stat")).ok()?;
        Some(s.rsplit_once(')')?.1.split_whitespace().map(str::to_string).collect())
    }

    pub fn ours() -> Vec<u32> {
        let pids = std::fs::read_dir("/proc").into_iter().flatten().flatten().filter_map(|d| d.file_name().to_str()?.parse::<u32>().ok());
        let all: Vec<(u32, u32)> = pids.filter_map(|p| Some((p, stat(p)?.get(1)?.parse().ok()?))).collect();
        super::family(&all, std::process::id())
    }

    pub fn of(pid: u32) -> Option<(u64, Duration)> {
        let s = stat(pid)?;
        let ticks = s.get(11)?.parse::<u64>().ok()? + s.get(12)?.parse::<u64>().ok()?;
        // What it does not share with others would be fairer, but reading that is slow.
        let resident = std::fs::read_to_string(format!("/proc/{pid}/statm")).ok()?.split_whitespace().nth(1)?.parse::<u64>().ok()? * 4096;
        Some((resident, Duration::from_millis(ticks * 10)))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn this_process_has_a_weight() {
        let a = look();
        let me = std::process::id();
        assert!(a.all.iter().any(|x| x.0 == me));
        // Some work, to be seen in the time.
        let until = Instant::now() + Duration::from_millis(400);
        let mut x = 0u64;
        while Instant::now() < until {
            x = x.wrapping_mul(31).wrapping_add(7);
        }
        std::hint::black_box(x);
        let w = between(&a, &look(), 1);
        assert!((1..4000).contains(&w.memory) && w.processor > 20.0 && w.processes >= 1, "{w:?}");
    }

    #[test]
    fn a_new_one_counts_and_a_gone_one_does_not() {
        let at = Instant::now();
        let s = Duration::from_secs;
        let a = Look { at, all: vec![(1, 0, s(5)), (2, 0, s(50))] };
        let b = Look { at: at + s(10), all: vec![(1, 3 << 20, s(6)), (3, 1 << 20, s(1))] };
        let w = between(&a, &b, 4);
        assert_eq!((w.memory, w.processor, w.processes), (4, 5.0, 2));
    }
}
