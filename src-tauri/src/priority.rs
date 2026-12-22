//! Quick on a busy computer (Windows).
//!
//! With every core taken, Windows lets programs wait their turn, and a hidden page of ours
//! (brain.rs, the popups before they show) can be put behind all the others. The popup then comes
//! late although the work it needs is a few milliseconds.
//!
//! So the app itself, which does nothing but wait for a shortcut, stands slightly in front of
//! ordinary programs. Its pages do so only from the press until nothing of ours is on screen any
//! more. "Above normal" is as far as it goes: "high" can hold up the system itself. The speech
//! models are real work for the processor and run in processes of their own, which stay ordinary.
//!
//! macOS has its own answer to the same problem: commands.rs, keep_page_awake.

use std::collections::BTreeSet;
use std::sync::{Condvar, Mutex};
use std::time::{Duration, Instant};
use tauri::{AppHandle, Manager};
use windows::Win32::Foundation::{CloseHandle, HANDLE};
use windows::Win32::System::Diagnostics::ToolHelp::{
    CreateToolhelp32Snapshot, Process32FirstW, Process32NextW, PROCESSENTRY32W, TH32CS_SNAPPROCESS,
};
use windows::Win32::System::Threading::{
    GetCurrentProcess, GetPriorityClass, OpenProcess, ProcessPowerThrottling, SetPriorityClass, SetProcessInformation,
    ABOVE_NORMAL_PRIORITY_CLASS, HIGH_PRIORITY_CLASS, NORMAL_PRIORITY_CLASS, PROCESS_POWER_THROTTLING_CURRENT_VERSION,
    PROCESS_POWER_THROTTLING_EXECUTION_SPEED, PROCESS_POWER_THROTTLING_STATE, PROCESS_QUERY_LIMITED_INFORMATION,
    PROCESS_SET_INFORMATION,
};

/// Long enough for a popup to be built and shown; from then on being on screen keeps it going.
const AFTER_PRESS: Duration = Duration::from_secs(8);

static UNTIL: Mutex<Option<Instant>> = Mutex::new(None);
static PRESSED: Condvar = Condvar::new();

pub fn init(app: &AppHandle) {
    // The trial on a real machine (scripts/smoke) compares with and without.
    if cfg!(debug_assertions) && std::env::var_os("VT_NO_PRIORITY").is_some() {
        return;
    }
    unsafe {
        let me = GetCurrentProcess();
        let _ = SetPriorityClass(me, ABOVE_NORMAL_PRIORITY_CLASS);
        full_speed(me, true);
    }
    let app = app.clone();
    let _ = std::thread::Builder::new().name("priority".into()).spawn(move || loop {
        {
            let mut until = UNTIL.lock().unwrap_or_else(|e| e.into_inner());
            while until.is_none() {
                until = PRESSED.wait(until).unwrap_or_else(|e| e.into_inner());
            }
        }
        let began = Instant::now();
        let mut raised = BTreeSet::new();
        loop {
            // Again and again: a popup's page may only now be starting, and the browser engine
            // sets the priority of a page itself when it is shown or hidden.
            raise(&mut raised);
            std::thread::sleep(Duration::from_millis(if began.elapsed() < Duration::from_secs(3) { 150 } else { 1000 }));
            let visible = ["recording", "loading", "popup"]
                .iter()
                .any(|l| app.get_webview_window(l).is_some_and(|w| w.is_visible().unwrap_or(false)));
            let mut until = UNTIL.lock().unwrap_or_else(|e| e.into_inner());
            if !visible && until.is_some_and(|t| t <= Instant::now()) {
                *until = None;
                break;
            }
        }
        lower(&raised);
    });
}

/// A shortcut was pressed. Only leaves a note: the mouse hook calls this and must not wait.
pub fn hurry() {
    *UNTIL.lock().unwrap_or_else(|e| e.into_inner()) = Some(Instant::now() + AFTER_PRESS);
    PRESSED.notify_one();
}

fn raise(raised: &mut BTreeSet<u32>) {
    for pid in page_processes() {
        with_process(pid, |h| unsafe {
            let now = GetPriorityClass(h);
            if now != 0 && now != ABOVE_NORMAL_PRIORITY_CLASS.0 && now != HIGH_PRIORITY_CLASS.0
                && SetPriorityClass(h, ABOVE_NORMAL_PRIORITY_CLASS).is_ok()
            {
                full_speed(h, true);
                raised.insert(pid);
            }
        });
    }
}

/// Back to ordinary, those that were raised here and are still ours.
fn lower(raised: &BTreeSet<u32>) {
    for pid in page_processes().into_iter().filter(|p| raised.contains(p)) {
        with_process(pid, |h| unsafe {
            let _ = SetPriorityClass(h, NORMAL_PRIORITY_CLASS);
            full_speed(h, false);
        });
    }
}

fn with_process(pid: u32, f: impl FnOnce(HANDLE)) {
    unsafe {
        if let Ok(h) = OpenProcess(PROCESS_SET_INFORMATION | PROCESS_QUERY_LIMITED_INFORMATION, false, pid) {
            f(h);
            let _ = CloseHandle(h);
        }
    }
}

/// On: never on the slow, power-saving cores, where Windows 11 puts programs without a visible
/// window. Off: Windows decides again. (Older versions do not know this and refuse it.)
unsafe fn full_speed(process: HANDLE, on: bool) {
    let state = PROCESS_POWER_THROTTLING_STATE {
        Version: PROCESS_POWER_THROTTLING_CURRENT_VERSION,
        ControlMask: if on { PROCESS_POWER_THROTTLING_EXECUTION_SPEED } else { 0 },
        StateMask: 0,
    };
    let _ = SetProcessInformation(
        process,
        ProcessPowerThrottling,
        &state as *const PROCESS_POWER_THROTTLING_STATE as *const core::ffi::c_void,
        std::mem::size_of::<PROCESS_POWER_THROTTLING_STATE>() as u32,
    );
}

/// The WebView2 processes this app started: the engine is our child, its pages are the engine's.
fn page_processes() -> Vec<u32> {
    let mut all: Vec<(u32, u32)> = Vec::new(); // (process, parent)
    unsafe {
        let Ok(list) = CreateToolhelp32Snapshot(TH32CS_SNAPPROCESS, 0) else { return Vec::new() };
        let mut e = PROCESSENTRY32W { dwSize: std::mem::size_of::<PROCESSENTRY32W>() as u32, ..Default::default() };
        let mut more = Process32FirstW(list, &mut e).is_ok();
        while more {
            let len = e.szExeFile.iter().position(|c| *c == 0).unwrap_or(e.szExeFile.len());
            if String::from_utf16_lossy(&e.szExeFile[..len]).eq_ignore_ascii_case("msedgewebview2.exe") {
                all.push((e.th32ProcessID, e.th32ParentProcessID));
            }
            more = Process32NextW(list, &mut e).is_ok();
        }
        let _ = CloseHandle(list);
    }
    let mut ours = vec![std::process::id()];
    let mut i = 0;
    while i < ours.len() {
        let parent = ours[i];
        ours.extend(all.iter().filter(|(p, up)| *up == parent && *p != parent).map(|(p, _)| *p).collect::<Vec<_>>());
        i += 1;
        if i > all.len() + 1 {
            break; // a reused process number could make a circle
        }
    }
    ours.split_off(1)
}
