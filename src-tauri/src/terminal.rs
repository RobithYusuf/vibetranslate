//! What a terminal shows, and whether a text was copied in one.
//!
//! In a terminal a selection is only a mark on the screen: the program behind it does not know
//! about it, and the text has to be taken back with Backspace. Whether that is safe depends on
//! where the selected text stands, in the prompt or in an answer further up, and only the screen
//! tells (src/utils/terminalPrompt.ts decides). Nothing read here is kept, logged or sent.

use serde::Serialize;

#[derive(Serialize, Default)]
pub struct Seen {
    /// The rows on the screen, the last ones when there are many. None when this terminal does not say.
    screen: Option<String>,
    /// The text selected in it, where it can be asked for without pressing a key.
    selected: Option<String>,
}

/// Code editors with a terminal inside. The window alone does not say which of the two is used.
const EDITORS: [&str; 13] = [
    "code", "code - insiders", "visual studio code", "vscodium", "codium", "cursor", "windsurf",
    "antigravity", "trae", "kiro", "positron", "void", "zed",
];

/// The terminal in front, as it is now.
#[tauri::command]
pub async fn terminal_seen() -> Seen {
    // Asking another program can block for as long as it is busy.
    tauri::async_runtime::spawn_blocking(seen).await.unwrap_or_default()
}

/// Whether the text just copied comes from the terminal of a code editor. An editor, a text box
/// and a web page leave their own marks beside the text (checked with VS Code on Windows, macOS and
/// Linux, 2026-12-25); its terminal leaves the bare text.
#[tauri::command]
pub async fn copied_in_editor_terminal(app: String) -> bool {
    let name = target_program(app).to_lowercase();
    EDITORS.contains(&name.trim_end_matches(".exe")) && clipboard_formats().is_some_and(|f| bare_text(&f))
}

/// Whether the text just copied comes from a text box or a page of a program made with web
/// technology. Orca has those beside its terminals, whose text is copied bare.
#[tauri::command]
pub async fn copied_from_page() -> bool {
    clipboard_formats().is_some_and(|f| f.iter().any(|f| f.to_lowercase().contains("chromium")))
}

fn bare_text(formats: &[String]) -> bool {
    !formats.is_empty()
        && !formats.iter().any(|f| {
            let f = f.to_lowercase();
            ["chromium", "html", "rtf", "rich text", "zed", "gpui"].iter().any(|mark| f.contains(mark))
        })
}

/// The last rows of a long text: some terminals hand over everything they still remember.
fn last_rows(text: &str) -> String {
    const ROWS: usize = 300;
    let from = text.trim_end().rmatch_indices('\n').nth(ROWS).map_or(0, |(i, _)| i + 1);
    text[from..].to_string()
}

#[cfg(target_os = "macos")]
fn seen() -> Seen {
    let Some(pid) = crate::keyboard::last_target_pid() else { return Seen::default() };
    if crate::origin::is_orca(pid) {
        return Seen { screen: crate::origin::screen(pid), selected: None };
    }
    let (screen, selected) = crate::keyboard::pid_focus::terminal_text(pid);
    Seen { screen: screen.map(|s| last_rows(&s)), selected }
}

#[cfg(target_os = "macos")]
fn target_program(app: String) -> String {
    app
}

#[cfg(target_os = "macos")]
fn clipboard_formats() -> Option<Vec<String>> {
    use cocoa::base::{id, nil};
    use objc::{class, msg_send, sel, sel_impl};
    objc::rc::autoreleasepool(|| unsafe {
        let board: id = msg_send![class!(NSPasteboard), generalPasteboard];
        let types: id = if board == nil { nil } else { msg_send![board, types] };
        if types == nil {
            return None;
        }
        let n: usize = msg_send![types, count];
        Some((0..n).filter_map(|i| {
            let name: id = msg_send![types, objectAtIndex: i];
            let c: *const std::os::raw::c_char = msg_send![name, UTF8String];
            (!c.is_null()).then(|| std::ffi::CStr::from_ptr(c).to_string_lossy().into_owned())
        }).collect())
    })
}

/// Windows Terminal and the old console both answer a screen reader's questions.
#[cfg(target_os = "windows")]
fn seen() -> Seen {
    use std::time::Duration;
    use windows::Win32::System::Com::{CoCreateInstance, CoInitializeEx, CoUninitialize, CLSCTX_INPROC_SERVER, COINIT_MULTITHREADED};
    use windows::Win32::UI::Accessibility::{CUIAutomation, IUIAutomation, IUIAutomationTextPattern, IUIAutomationTextRangeArray, UIA_TextPatternId};

    unsafe fn text(ranges: IUIAutomationTextRangeArray) -> windows::core::Result<String> {
        const MOST: i32 = 60_000;
        let mut all = String::new();
        for i in 0..ranges.Length()? {
            all.push_str(&ranges.GetElement(i)?.GetText(MOST)?.to_string());
        }
        Ok(all)
    }
    unsafe fn ask() -> windows::core::Result<Seen> {
        let uia: IUIAutomation = CoCreateInstance(&CUIAutomation, None, CLSCTX_INPROC_SERVER)?;
        let field = uia.GetFocusedElement()?;
        // A window of ours would answer with its own text.
        if field.CurrentProcessId()? as u32 == std::process::id() {
            return Ok(Seen::default());
        }
        let pattern: IUIAutomationTextPattern = field.GetCurrentPatternAs(UIA_TextPatternId)?;
        Ok(Seen {
            screen: text(pattern.GetVisibleRanges()?).ok().map(|s| last_rows(&s)),
            selected: pattern.GetSelection().and_then(|r| text(r)).ok(),
        })
    }

    let (tx, rx) = std::sync::mpsc::channel();
    std::thread::spawn(move || unsafe {
        let started = CoInitializeEx(None, COINIT_MULTITHREADED).is_ok();
        let answer = ask();
        if started {
            CoUninitialize();
        }
        let _ = tx.send(answer);
    });
    match rx.recv_timeout(Duration::from_millis(1500)) {
        Ok(Ok(seen)) => seen,
        _ => {
            crate::diag::log("keys", "the terminal does not tell what it shows");
            Seen::default()
        }
    }
}

#[cfg(target_os = "windows")]
fn target_program(_app: String) -> String {
    crate::keyboard::target_process()
}

#[cfg(target_os = "windows")]
fn clipboard_formats() -> Option<Vec<String>> {
    use windows::Win32::System::DataExchange::{CloseClipboard, EnumClipboardFormats, GetClipboardFormatNameW, OpenClipboard};
    unsafe {
        // Another program may be reading it at this moment.
        if !(0..10).any(|i| {
            if i > 0 {
                std::thread::sleep(std::time::Duration::from_millis(20));
            }
            OpenClipboard(None).is_ok()
        }) {
            return None;
        }
        let mut names = Vec::new();
        let mut format = EnumClipboardFormats(0);
        while format != 0 {
            // The system's own formats have no name.
            let mut name = [0u16; 128];
            let n = GetClipboardFormatNameW(format, &mut name);
            names.push(String::from_utf16_lossy(&name[..n.max(0) as usize]));
            format = EnumClipboardFormats(format);
        }
        let _ = CloseClipboard();
        Some(names)
    }
}

#[cfg(target_os = "linux")]
fn seen() -> Seen {
    Seen::default()
}

#[cfg(target_os = "linux")]
fn target_program(app: String) -> String {
    app
}

/// ⌃C in an editor's terminal copies nothing here, so there is nothing to tell apart.
#[cfg(target_os = "linux")]
fn clipboard_formats() -> Option<Vec<String>> {
    None
}

#[cfg(test)]
mod tests {
    use super::*;

    fn bare(formats: &[&str]) -> bool {
        bare_text(&formats.iter().map(|f| f.to_string()).collect::<Vec<_>>())
    }

    #[test]
    fn the_terminal_of_an_editor_leaves_bare_text() {
        // Read from VS Code itself: its terminal, its search box, its editor.
        assert!(bare(&["public.utf8-plain-text", "NSStringPboardType"]));
        assert!(!bare(&["public.utf8-plain-text", "NSStringPboardType", "org.chromium.internal.source-rfh-token", "org.chromium.source-url"]));
        assert!(!bare(&["public.utf8-plain-text", "org.chromium.web-custom-data", "org.chromium.source-url"]));
        assert!(bare(&["", "", "", ""]), "Windows: only the system's own formats, which have no name");
        assert!(!bare(&["", "Chromium internal source URL", ""]));
        assert!(!bare(&[]), "nothing is known");
    }

    #[test]
    fn only_the_last_rows_are_read() {
        let long = (0..1000).map(|i| i.to_string()).collect::<Vec<_>>().join("\n") + "\n\n";
        let last = last_rows(&long);
        assert!(last.starts_with("699\n") && last.trim_end().ends_with("\n999"), "{}", &last[..20]);
        assert_eq!(last_rows("a\nb"), "a\nb");
    }
}
