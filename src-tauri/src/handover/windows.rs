//! The promise of Windows: a clipboard format without its data. Whoever fetches it makes Windows
//! ask the window that put it there (WM_RENDERFORMAT). That window is one of its own, on a thread
//! of its own, so that nobody's paste waits for a busy main thread.

use super::{in_time, offer_now, offered, taken, to_settle};
use std::sync::{mpsc, Mutex, OnceLock};
use std::time::Duration;
use windows::core::{w, PCWSTR};
use windows::Win32::Foundation::{GlobalFree, HANDLE, HINSTANCE, HWND, LPARAM, LRESULT, WPARAM};
use windows::Win32::System::DataExchange::{
    CloseClipboard, EmptyClipboard, GetClipboardOwner, IsClipboardFormatAvailable, OpenClipboard, RegisterClipboardFormatW, SetClipboardData,
};
use windows::Win32::System::LibraryLoader::GetModuleHandleW;
use windows::Win32::System::Memory::{GlobalAlloc, GlobalLock, GlobalUnlock, GMEM_MOVEABLE};
use windows::Win32::UI::WindowsAndMessaging::{
    CreateWindowExW, DefWindowProcW, DispatchMessageW, GetMessageW, PostMessageW, RegisterClassW, HMENU, HWND_MESSAGE, MSG, WINDOW_EX_STYLE,
    WINDOW_STYLE, WM_APP, WM_DESTROYCLIPBOARD, WM_RENDERFORMAT, WNDCLASSW,
};

const TEXT: u32 = 13; // CF_UNICODETEXT
const WORK: u32 = WM_APP + 1;

static JOBS: Mutex<Vec<Box<dyn FnOnce() + Send>>> = Mutex::new(Vec::new());

pub fn promise(_: &tauri::AppHandle, text: String) -> bool {
    on_its_thread(move |owner| unsafe {
        let written = Open::by(owner).map_or(false, |_open| {
            // Asks nobody but the clipboard history and other managers: leave this one alone, an
            // ordinary text follows. The last one is what Ditto and others look for.
            let _ = EmptyClipboard();
            put(RegisterClipboardFormatW(w!("ExcludeClipboardContentFromMonitorProcessing")), &[0; 4]);
            put(RegisterClipboardFormatW(w!("CanIncludeInClipboardHistory")), &[0; 4]);
            put(RegisterClipboardFormatW(w!("CanUploadToCloudClipboard")), &[0; 4]);
            put(RegisterClipboardFormatW(w!("Clipboard Viewer Ignore")), &[0; 4]);
            // No data is the promise. It answers "nothing" either way, so look whether it is there.
            let _ = SetClipboardData(TEXT, HANDLE::default());
            IsClipboardFormatAvailable(TEXT).is_ok()
        });
        offered(written.then_some(text));
        written
    })
}

/// The program whose window is in front.
pub fn app_in_front() -> Option<std::path::PathBuf> {
    use windows::Win32::Foundation::CloseHandle;
    use windows::Win32::System::Threading::{OpenProcess, QueryFullProcessImageNameW, PROCESS_NAME_WIN32, PROCESS_QUERY_LIMITED_INFORMATION};
    use windows::Win32::UI::WindowsAndMessaging::{GetForegroundWindow, GetWindowThreadProcessId};
    unsafe {
        let mut pid = 0u32;
        GetWindowThreadProcessId(GetForegroundWindow(), Some(&mut pid));
        let process = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, false, pid).ok()?;
        let mut buf = [0u16; 1024];
        let mut len = buf.len() as u32;
        let named = QueryFullProcessImageNameW(process, PROCESS_NAME_WIN32, windows::core::PWSTR(buf.as_mut_ptr()), &mut len);
        let _ = CloseHandle(process);
        named.ok()?;
        Some(String::from_utf16_lossy(&buf[..len as usize]).into())
    }
}

/// The same text again, as an ordinary one. Not when somebody copied since.
pub fn settle(_: &tauri::AppHandle, which: u64) {
    on_its_thread(move |owner| unsafe {
        let Some(text) = to_settle(which) else { return true };
        let Some(_open) = Open::by(owner) else { return false };
        if GetClipboardOwner().map_or(false, |now| now == owner) {
            let _ = EmptyClipboard();
            put(TEXT, &utf16(&text));
        }
        true
    });
}

fn on_its_thread(f: impl FnOnce(HWND) -> bool + Send + 'static) -> bool {
    let Some(owner) = window() else { return false };
    in_time(
        move |job| {
            JOBS.lock().unwrap_or_else(|e| e.into_inner()).push(job);
            unsafe { PostMessageW(HWND(owner as _), WORK, WPARAM(0), LPARAM(0)).is_ok() }
        },
        move || f(HWND(owner as _)),
    )
}

/// The window Windows asks, made on first use. It lives as long as the app.
fn window() -> Option<isize> {
    static WINDOW: OnceLock<Option<isize>> = OnceLock::new();
    *WINDOW.get_or_init(|| {
        let (tx, rx) = mpsc::channel();
        std::thread::Builder::new().name("handover".into()).spawn(move || unsafe { listen(tx) }).ok()?;
        rx.recv_timeout(Duration::from_secs(2)).ok().flatten()
    })
}

unsafe fn listen(ready: mpsc::Sender<Option<isize>>) {
    let name = w!("VibeTranslateHandover");
    let here: HINSTANCE = GetModuleHandleW(PCWSTR::null()).map(Into::into).unwrap_or_default();
    RegisterClassW(&WNDCLASSW { lpfnWndProc: Some(answer), hInstance: here, lpszClassName: name, ..Default::default() });
    let made = CreateWindowExW(WINDOW_EX_STYLE(0), name, PCWSTR::null(), WINDOW_STYLE(0), 0, 0, 0, 0, HWND_MESSAGE, HMENU::default(), here, None);
    let _ = ready.send(made.as_ref().ok().map(|w| w.0 as isize));
    if made.is_err() {
        return;
    }
    let mut msg = MSG::default();
    while GetMessageW(&mut msg, HWND::default(), 0, 0).0 > 0 {
        DispatchMessageW(&msg);
    }
}

unsafe extern "system" fn answer(hwnd: HWND, msg: u32, w: WPARAM, l: LPARAM) -> LRESULT {
    match msg {
        WORK => loop {
            let job = {
                let mut jobs = JOBS.lock().unwrap_or_else(|e| e.into_inner());
                if jobs.is_empty() { break } else { jobs.remove(0) }
            };
            job();
        },
        // The one who asks has the clipboard open: only put the data there.
        WM_RENDERFORMAT if w.0 as u32 == TEXT => {
            if let Some(text) = taken() {
                put(TEXT, &utf16(&text));
            }
        }
        // Somebody copied (or we write again): nothing of the old promise is left.
        WM_DESTROYCLIPBOARD => offer_now(|o| {
            if let Some(o) = o {
                o.settled = true;
            }
        }),
        _ => return DefWindowProcW(hwnd, msg, w, l),
    }
    LRESULT(0)
}

/// The clipboard, open until this is dropped. Another app can have it for a moment.
struct Open;
impl Open {
    unsafe fn by(owner: HWND) -> Option<Open> {
        (0..25).any(|n| {
            if n > 0 {
                std::thread::sleep(Duration::from_millis(10));
            }
            OpenClipboard(owner).is_ok()
        })
        .then_some(Open)
    }
}
impl Drop for Open {
    fn drop(&mut self) {
        unsafe {
            let _ = CloseClipboard();
        }
    }
}

fn utf16(text: &str) -> Vec<u8> {
    text.encode_utf16().chain([0]).flat_map(u16::to_le_bytes).collect()
}

unsafe fn put(format: u32, bytes: &[u8]) {
    let Ok(memory) = GlobalAlloc(GMEM_MOVEABLE, bytes.len()) else { return };
    let at = GlobalLock(memory) as *mut u8;
    if !at.is_null() {
        std::ptr::copy_nonoverlapping(bytes.as_ptr(), at, bytes.len());
        let _ = GlobalUnlock(memory);
        // From here on it belongs to Windows.
        if SetClipboardData(format, HANDLE(memory.0)).is_ok() {
            return;
        }
    }
    let _ = GlobalFree(memory);
}
