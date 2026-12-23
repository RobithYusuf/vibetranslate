//! Which windows are ours (Windows).
//!
//! The title does not tell. While one of our pages gets the keyboard, Windows can name its inner
//! window as the one in front: "Chrome Legacy Window", of a WebView2 process. Taken for the app the
//! user works in, it got the next dictation, and the words were gone (a trial run, 2026-12-23).

use windows::Win32::Foundation::{CloseHandle, HWND};
use windows::Win32::System::Diagnostics::ToolHelp::{
    CreateToolhelp32Snapshot, Process32FirstW, Process32NextW, PROCESSENTRY32W, TH32CS_SNAPPROCESS,
};
use windows::Win32::UI::WindowsAndMessaging::GetWindowThreadProcessId;

/// A window of this app or of one of its pages. Other apps built on WebView2 are not ours.
pub fn is_ours(hwnd: HWND) -> bool {
    let mut pid = 0u32;
    unsafe { GetWindowThreadProcessId(hwnd, Some(&mut pid)) };
    pid != 0 && (pid == std::process::id() || page_processes().contains(&pid))
}

/// The WebView2 processes this app started: the engine is our child, its pages are the engine's.
pub fn page_processes() -> Vec<u32> {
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
