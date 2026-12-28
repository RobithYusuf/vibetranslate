//! The app as a package of the Microsoft Store (MSIX, scripts/msix).
//!
//! It is the same program. Windows says at run time whether it belongs to a package, and then four
//! things are different: the Store brings new versions, so our own updater must not run; starting at
//! login is a task named in the package, for what we write into the registry stays inside it; new
//! files under AppData lie in a folder of the package, where other programs do not find them by the
//! path we know; and all of it goes away when the app is removed.
use std::path::{Path, PathBuf};
#[cfg(windows)]
use std::sync::OnceLock;

/// The package this program belongs to, as Windows names its folder. None for the ordinary app.
#[cfg(windows)]
fn family() -> Option<&'static str> {
    use windows::core::PWSTR;
    use windows::Win32::Foundation::ERROR_SUCCESS;
    use windows::Win32::Storage::Packaging::Appx::GetCurrentPackageFamilyName;
    static FAMILY: OnceLock<Option<String>> = OnceLock::new();
    FAMILY
        .get_or_init(|| {
            // PACKAGE_FAMILY_NAME_MAX_LENGTH is 64; without a package it is APPMODEL_ERROR_NO_PACKAGE.
            let mut name = [0u16; 128];
            let mut len = name.len() as u32;
            let said = unsafe { GetCurrentPackageFamilyName(&mut len, PWSTR(name.as_mut_ptr())) };
            (said == ERROR_SUCCESS && len > 1).then(|| String::from_utf16_lossy(&name[..len as usize - 1]))
        })
        .as_deref()
}

#[cfg(not(windows))]
fn family() -> Option<&'static str> {
    None
}

/// Whether the app came as a package, and gets its new versions that way.
#[tauri::command]
pub fn is_packaged() -> bool {
    family().is_some()
}

/// Before anything is written: whatever the app keeps lies in the folder of the package, which goes when the app is
/// removed. Windows leads our files there only when their folder is there already, and the browser inside the app, a
/// program of its own, never does: it is told where. (Without this, its files and our log were left behind.)
pub fn keep_inside() {
    let (Some(family), Some(local)) = (family(), std::env::var_os("LOCALAPPDATA")) else { return };
    let cache = Path::new(&local).join("Packages").join(family).join("LocalCache");
    for part in ["Local", "Roaming"] {
        let _ = std::fs::create_dir_all(cache.join(part).join(OURS));
    }
    std::env::set_var("WEBVIEW2_USER_DATA_FOLDER", cache.join("Local").join(OURS));
}
/// The app's folder under AppData (tauri.conf.json, identifier).
const OURS: &str = "id.vibetranslate.desktop";

/// Where another program finds a file of ours. What was there before the package was installed (from
/// the app of the website) stays in its place, so the folder of the package is only taken if it is there.
pub fn seen_by_others(path: &Path) -> PathBuf {
    let Some(family) = family() else { return path.to_path_buf() };
    let folder = |name| std::env::var_os(name).map(PathBuf::from);
    let (Some(local), Some(roaming)) = (folder("LOCALAPPDATA"), folder("APPDATA")) else { return path.to_path_buf() };
    inside(path, &local, &roaming, family).filter(|p| p.exists()).unwrap_or_else(|| path.to_path_buf())
}

fn inside(path: &Path, local: &Path, roaming: &Path, family: &str) -> Option<PathBuf> {
    let cache = local.join("Packages").join(family).join("LocalCache");
    if path.starts_with(local.join("Packages")) {
        return None; // already the real one
    }
    let part = |root: &Path, name: &str| path.strip_prefix(root).ok().map(|rest| cache.join(name).join(rest));
    part(roaming, "Roaming").or_else(|| part(local, "Local"))
}

/// The name of the task in the package (AppxManifest.xml).
#[cfg(windows)]
const TASK: &str = "StartAtLogin";

/// Whether Windows starts the packaged app at login.
#[tauri::command(async)]
pub fn packaged_starts_at_login() -> Result<bool, String> {
    #[cfg(windows)]
    {
        use windows::ApplicationModel::{StartupTask, StartupTaskState};
        let state = StartupTask::GetAsync(&TASK.into()).and_then(|t| t.get()).and_then(|t| t.State()).map_err(|e| e.message())?;
        Ok(state == StartupTaskState::Enabled || state == StartupTaskState::EnabledByPolicy)
    }
    #[cfg(not(windows))]
    Err("only in a package".into())
}

/// Switches it. The answer is what Windows made of it: once somebody has switched the app off in the
/// Task Manager or in the settings of Windows, only they can switch it on again, and there.
#[tauri::command(async)]
pub fn packaged_start_at_login(on: bool) -> Result<bool, String> {
    #[cfg(windows)]
    {
        use windows::ApplicationModel::{StartupTask, StartupTaskState};
        let set = || -> windows::core::Result<StartupTaskState> {
            let task = StartupTask::GetAsync(&TASK.into())?.get()?;
            if on {
                task.RequestEnableAsync()?.get()
            } else {
                task.Disable()?;
                task.State()
            }
        };
        let state = set().map_err(|e| e.message())?;
        let is_on = state == StartupTaskState::Enabled || state == StartupTaskState::EnabledByPolicy;
        crate::diag::log("app", &format!("start at login: asked {on}, is {is_on} (state {})", state.0));
        if on && !is_on {
            let _ = crate::files::explorer().arg("ms-settings:startupapps").spawn();
        }
        Ok(is_on)
    }
    #[cfg(not(windows))]
    {
        let _ = on;
        Err("only in a package".into())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn files_of_a_package_are_found_from_outside() {
        let (local, roaming) = (Path::new("/u/AppData/Local"), Path::new("/u/AppData/Roaming"));
        let at = |p: &str| inside(Path::new(p), local, roaming, "Name_abc").map(|p| p.to_string_lossy().replace('\\', "/"));
        assert_eq!(at("/u/AppData/Local/id.app/logs").as_deref(), Some("/u/AppData/Local/Packages/Name_abc/LocalCache/Local/id.app/logs"));
        assert_eq!(at("/u/AppData/Roaming/id.app/a.db").as_deref(), Some("/u/AppData/Local/Packages/Name_abc/LocalCache/Roaming/id.app/a.db"));
        assert_eq!(at("/u/Documents/a.pdf"), None);
        assert_eq!(at("/u/AppData/Local/Packages/Name_abc/LocalCache/Local/id.app"), None);
    }

    #[test]
    fn a_test_is_no_package() {
        assert!(!is_packaged());
        assert_eq!(seen_by_others(Path::new("/a/b")), Path::new("/a/b"));
    }
}
