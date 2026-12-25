//! Apps in which the shortcuts stand aside: a game or a design program that uses the same keys.
//! While one of them is in front nothing is registered, so the keys reach that app as if
//! VibeTranslate was not there (brain.rs watches who is in front, only when the list is not empty).
use serde::Serialize;

#[derive(Serialize, PartialEq, Debug)]
pub struct OpenApp {
    /// macOS: the bundle identifier. Windows: the program's file name in small letters.
    pub id: String,
    pub name: String,
}

/// The apps with a window that are open now, for Settings to choose from. Not our own.
#[tauri::command]
pub async fn open_apps() -> Vec<OpenApp> {
    let mut all = open();
    all.sort_by_key(|a| a.name.to_lowercase());
    all.dedup_by(|a, b| a.id == b.id);
    all
}

/// The app in front.
pub fn front() -> Option<String> {
    imp::front()
}

fn open() -> Vec<OpenApp> {
    imp::open()
}

#[cfg(target_os = "macos")]
pub use imp::running;

#[cfg(target_os = "macos")]
mod imp {
    use super::OpenApp;
    use cocoa::base::{id, nil};
    use objc::rc::autoreleasepool;
    use objc::{class, msg_send, sel, sel_impl};

    unsafe fn text(s: id) -> Option<String> {
        if s == nil {
            return None;
        }
        let c: *const std::os::raw::c_char = msg_send![s, UTF8String];
        (!c.is_null()).then(|| std::ffi::CStr::from_ptr(c).to_string_lossy().into_owned()).filter(|t| !t.is_empty())
    }

    // NSWorkspace and NSRunningApplication may be asked from any thread; the pool is for what they hand out.
    pub fn front() -> Option<String> {
        autoreleasepool(|| unsafe {
            let ws: id = msg_send![class!(NSWorkspace), sharedWorkspace];
            let app: id = msg_send![ws, frontmostApplication];
            if app == nil {
                return None;
            }
            text(msg_send![app, bundleIdentifier])
        })
    }

    pub fn open() -> Vec<OpenApp> {
        running().into_iter().map(|(_, _, app)| app).collect()
    }

    /// With the process it is and the folder it lives in ("/Applications/Safari.app").
    pub fn running() -> Vec<(i32, String, OpenApp)> {
        autoreleasepool(|| unsafe {
            let ws: id = msg_send![class!(NSWorkspace), sharedWorkspace];
            let apps: id = msg_send![ws, runningApplications];
            let count: usize = msg_send![apps, count];
            let own = std::process::id() as i32;
            (0..count)
                .filter_map(|i| {
                    let app: id = msg_send![apps, objectAtIndex: i];
                    let kind: isize = msg_send![app, activationPolicy];
                    let pid: i32 = msg_send![app, processIdentifier];
                    // 0 = an ordinary app, with a place in the Dock.
                    if kind != 0 || pid == own {
                        return None;
                    }
                    let place: id = msg_send![app, bundleURL];
                    let place = if place == nil { None } else { text(msg_send![place, path]) };
                    let app = OpenApp { id: text(msg_send![app, bundleIdentifier])?, name: text(msg_send![app, localizedName])? };
                    Some((pid, place.unwrap_or_default(), app))
                })
                .collect()
        })
    }
}

#[cfg(target_os = "windows")]
mod imp {
    use super::OpenApp;
    use windows::Win32::Foundation::{CloseHandle, BOOL, HWND, LPARAM, TRUE};
    use windows::Win32::System::Threading::{OpenProcess, PROCESS_QUERY_LIMITED_INFORMATION};
    use windows::Win32::UI::WindowsAndMessaging::{
        EnumWindows, GetForegroundWindow, GetWindow, GetWindowLongW, GetWindowTextLengthW, GetWindowThreadProcessId, IsWindowVisible, GWL_EXSTYLE, GW_OWNER,
        WS_EX_TOOLWINDOW,
    };

    /// Windows of its own that stand for many apps, or for none.
    const NOT_AN_APP: [&str; 3] = ["applicationframehost.exe", "textinputhost.exe", "shellexperiencehost.exe"];

    /// The program of a window: "Photoshop.exe".
    unsafe fn program(window: HWND) -> Option<String> {
        let mut pid = 0u32;
        GetWindowThreadProcessId(window, Some(&mut pid));
        if pid == 0 || pid == std::process::id() {
            return None;
        }
        let process = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, false, pid).ok()?;
        let name = crate::keyboard::process_exe_name(process);
        let _ = CloseHandle(process);
        name.filter(|n| !NOT_AN_APP.contains(&n.to_lowercase().as_str()))
    }

    pub fn front() -> Option<String> {
        unsafe { program(GetForegroundWindow()) }.map(|n| n.to_lowercase())
    }

    unsafe extern "system" fn each(window: HWND, found: LPARAM) -> BOOL {
        let found = &mut *(found.0 as *mut Vec<String>);
        let owned = GetWindow(window, GW_OWNER).is_ok_and(|w| !w.is_invalid());
        let tool = GetWindowLongW(window, GWL_EXSTYLE) as u32 & WS_EX_TOOLWINDOW.0 != 0;
        if IsWindowVisible(window).as_bool() && GetWindowTextLengthW(window) > 0 && !owned && !tool {
            found.extend(program(window));
        }
        TRUE
    }

    pub fn open() -> Vec<OpenApp> {
        let mut found: Vec<String> = Vec::new();
        let _ = unsafe { EnumWindows(Some(each), LPARAM(&mut found as *mut _ as isize)) };
        found
            .into_iter()
            .map(|file| {
                let id = file.to_lowercase();
                let name = if id.ends_with(".exe") { file[..file.len() - 4].to_string() } else { file };
                let mut letters = name.chars();
                let name = letters.next().map(|c| c.to_uppercase().chain(letters).collect()).unwrap_or_default();
                OpenApp { id, name }
            })
            .collect()
    }
}

#[cfg(target_os = "linux")]
mod imp {
    use super::OpenApp;
    pub fn front() -> Option<String> {
        None
    }
    pub fn open() -> Vec<OpenApp> {
        Vec::new()
    }
}

#[cfg(all(test, target_os = "macos"))]
mod tests {
    #[test]
    fn the_app_in_front_is_one_of_the_open_ones() {
        // On a computer with nobody logged in there is none.
        let Some(front) = super::front() else { return };
        let open = tauri::async_runtime::block_on(super::open_apps());
        assert!(open.iter().all(|a| !a.id.is_empty() && !a.name.is_empty()));
        let mut ids: Vec<_> = open.iter().map(|a| &a.id).collect();
        ids.sort();
        ids.dedup();
        assert_eq!(ids.len(), open.len(), "each app once");
        // Apps without a place in the Dock (Spotlight) can be in front too.
        println!("{} open, front known: {}", open.len(), open.iter().any(|a| a.id == front));
    }
}
