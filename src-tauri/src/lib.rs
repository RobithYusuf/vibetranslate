#[macro_use]
pub mod dlog;
pub mod secrets;
pub mod diag;
pub mod commands;
pub mod keyboard;
pub mod terminal;
#[cfg(target_os = "windows")]
pub mod own_windows;
#[cfg(target_os = "macos")]
pub mod mac_keys;
#[cfg(target_os = "macos")]
pub mod mac_panel;
#[cfg(target_os = "macos")]
pub mod mac_pointer;
#[cfg(target_os = "macos")]
pub mod popup_keys;
#[cfg(target_os = "macos")]
pub mod origin;
#[cfg(any(target_os = "macos", target_os = "windows"))]
pub mod handover;
pub mod sound;
pub mod sound_off;
pub mod tray;
pub mod mouse_hook;
