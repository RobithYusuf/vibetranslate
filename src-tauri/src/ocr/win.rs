//! Screenshot → text on Windows. The screen is frozen and darkened, the user drags over the part to
//! read (or, with one press, the window under the pointer is taken), and the text reader that comes
//! with Windows reads it on this device.
//!
//! The window to choose in never becomes the active one: a menu in the app underneath stays open,
//! and afterwards the user is still where they were.

use super::{from_words, Line, Shot, Word};
use std::cell::{Cell, RefCell};
use std::path::PathBuf;
use std::rc::Rc;
use std::sync::atomic::{AtomicIsize, AtomicU64, Ordering::SeqCst};
use std::sync::{Mutex, Once};
use windows::core::{w, PCWSTR};
use windows::Graphics::Imaging::{
    BitmapAlphaMode, BitmapDecoder, BitmapEncoder, BitmapInterpolationMode, BitmapPixelFormat, BitmapTransform,
    ColorManagementMode, ExifOrientationMode, SoftwareBitmap,
};
use windows::Media::Ocr::OcrEngine;
use windows::Storage::Streams::{DataReader, DataWriter, InMemoryRandomAccessStream};
use windows::Win32::Foundation::{BOOL, COLORREF, HANDLE, HINSTANCE, HWND, LPARAM, LRESULT, POINT, RECT, WPARAM};
use windows::Win32::Globalization::{
    MappingFreePropertyBag, MappingFreeServices, MappingGetServices, MappingRecognizeText, ELS_GUID_LANGUAGE_DETECTION,
    MAPPING_ENUM_OPTIONS, MAPPING_PROPERTY_BAG,
};
use windows::Win32::Graphics::Dwm::{DwmFlush, DwmGetWindowAttribute, DWMWA_CLOAKED, DWMWA_EXTENDED_FRAME_BOUNDS};
use windows::Win32::Graphics::Gdi::*;
use windows::Win32::Storage::Xps::{PrintWindow, PRINT_WINDOW_FLAGS};
use windows::Win32::System::LibraryLoader::GetModuleHandleW;
use windows::Win32::UI::HiDpi::{GetDpiForMonitor, MDT_EFFECTIVE_DPI};
use windows::Win32::UI::Input::KeyboardAndMouse::{
    RegisterHotKey, ReleaseCapture, SetCapture, UnregisterHotKey, MOD_NOREPEAT, VK_ESCAPE,
};
use windows::Win32::UI::WindowsAndMessaging::*;

/// The part of the screen that was chosen: blue, green, red, 255 for every pixel, top row first.
struct Picture {
    w: i32,
    h: i32,
    px: Vec<u8>,
}

/// A picture that Windows can draw into and whose pixels can be reached.
struct Canvas {
    dc: HDC,
    bmp: HBITMAP,
    was: HGDIOBJ,
    px: *mut u32,
    w: i32,
    h: i32,
}

impl Canvas {
    fn new(w: i32, h: i32) -> Result<Self, String> {
        let info = BITMAPINFO {
            bmiHeader: BITMAPINFOHEADER {
                biSize: std::mem::size_of::<BITMAPINFOHEADER>() as u32,
                biWidth: w,
                biHeight: -h, // the top row first
                biPlanes: 1,
                biBitCount: 32,
                biCompression: BI_RGB.0,
                ..Default::default()
            },
            ..Default::default()
        };
        let mut px = std::ptr::null_mut();
        unsafe {
            let bmp = CreateDIBSection(HDC::default(), &info, DIB_RGB_COLORS, &mut px, HANDLE::default(), 0).map_err(|e| format!("no room for the picture: {e}"))?;
            let dc = CreateCompatibleDC(HDC::default());
            let was = SelectObject(dc, bmp);
            Ok(Self { dc, bmp, was, px: px as *mut u32, w, h })
        }
    }

    /// The screen as it is now, from (x, y) on.
    fn of_screen(x: i32, y: i32, w: i32, h: i32) -> Result<Self, String> {
        let c = Self::new(w, h)?;
        unsafe {
            let screen = GetDC(HWND::default());
            let done = BitBlt(c.dc, 0, 0, w, h, screen, x, y, SRCCOPY);
            ReleaseDC(HWND::default(), screen);
            done.map_err(|e| format!("the screen could not be read: {e}"))?;
        }
        Ok(c)
    }

    #[allow(clippy::mut_from_ref)] // one thread, and never two of them at once
    fn pixels(&self) -> &mut [u32] {
        unsafe {
            let _ = GdiFlush(); // what was drawn just now is in there
            std::slice::from_raw_parts_mut(self.px, (self.w * self.h) as usize)
        }
    }

    fn cut(&self, r: RECT) -> Picture {
        let (x0, y0) = (r.left.clamp(0, self.w), r.top.clamp(0, self.h));
        let (w, h) = (r.right.clamp(x0, self.w) - x0, r.bottom.clamp(y0, self.h) - y0);
        let all = self.pixels();
        let mut px = Vec::with_capacity((w * h * 4) as usize);
        for y in y0..y0 + h {
            let row = (y * self.w + x0) as usize;
            for p in &all[row..row + w as usize] {
                px.extend_from_slice(&(p | 0xff00_0000).to_le_bytes());
            }
        }
        Picture { w, h, px }
    }
}

impl Drop for Canvas {
    fn drop(&mut self) {
        unsafe {
            SelectObject(self.dc, self.was);
            let _ = DeleteObject(self.bmp);
            let _ = DeleteDC(self.dc);
        }
    }
}

/* ------------------------------------------------------------------ choosing a region */

/// A selection smaller than this was a click.
const CLICK: i32 = 6;
/// Forgotten on the screen, the still picture would look like a computer that hangs.
const FORGOTTEN_MS: u32 = 60_000;
const ESC: i32 = 1;

struct Choice {
    clear: Canvas,
    dim: Canvas,
    /// Where the line that says what to do stands, until the dragging starts.
    hint: Cell<Option<RECT>>,
    from: Cell<Option<POINT>>,
    to: Cell<POINT>,
    edge: i32,
    line: HBRUSH,
    /// How it ended: Some(None) = nothing chosen.
    end: Cell<Option<Option<RECT>>>,
}

thread_local! {
    static CHOICE: RefCell<Option<Rc<Choice>>> = const { RefCell::new(None) };
}

/// The window in which a region is being chosen, and the number of the latest request.
static OPEN: AtomicIsize = AtomicIsize::new(0);
static LATEST: AtomicU64 = AtomicU64::new(0);
static ONE_AT_A_TIME: Mutex<()> = Mutex::new(());

pub fn choosing() -> bool {
    OPEN.load(SeqCst) != 0
}

fn dimmed(p: u32) -> u32 {
    (p >> 1) & 0x007f_7f7f
}

fn span(a: POINT, b: POINT) -> RECT {
    RECT { left: a.x.min(b.x), top: a.y.min(b.y), right: a.x.max(b.x) + 1, bottom: a.y.max(b.y) + 1 }
}

fn grown(r: RECT, by: i32) -> RECT {
    RECT { left: r.left - by, top: r.top - by, right: r.right + by, bottom: r.bottom + by }
}

impl Choice {
    fn selection(&self) -> Option<RECT> {
        self.from.get().map(|from| span(from, self.to.get()))
    }

    fn repaint(&self, hwnd: HWND, r: RECT) {
        unsafe {
            let _ = InvalidateRect(hwnd, Some(&grown(r, self.edge)), false);
        }
    }

    fn drop_hint(&self, hwnd: HWND) {
        let Some(r) = self.hint.take() else { return };
        let (clear, dim) = (self.clear.pixels(), self.dim.pixels());
        for y in r.top..r.bottom {
            for i in (y * self.dim.w + r.left) as usize..(y * self.dim.w + r.right) as usize {
                dim[i] = dimmed(clear[i]);
            }
        }
        self.repaint(hwnd, r);
    }

    /// Every pixel once, so nothing flickers: the selection, the line around it, then the rest.
    unsafe fn paint(&self, hwnd: HWND) {
        let mut ps = PAINTSTRUCT::default();
        let dc = BeginPaint(hwnd, &mut ps);
        if let Some(r) = self.selection() {
            let o = grown(r, self.edge);
            let _ = BitBlt(dc, r.left, r.top, r.right - r.left, r.bottom - r.top, self.clear.dc, r.left, r.top, SRCCOPY);
            for side in [
                RECT { bottom: r.top, ..o },
                RECT { top: r.bottom, ..o },
                RECT { left: o.left, top: r.top, right: r.left, bottom: r.bottom },
                RECT { left: r.right, top: r.top, right: o.right, bottom: r.bottom },
            ] {
                FillRect(dc, &side, self.line);
            }
            ExcludeClipRect(dc, o.left, o.top, o.right, o.bottom);
        }
        let p = ps.rcPaint;
        let _ = BitBlt(dc, p.left, p.top, p.right - p.left, p.bottom - p.top, self.dim.dc, p.left, p.top, SRCCOPY);
        let _ = EndPaint(hwnd, &ps);
    }
}

unsafe extern "system" fn on_message(hwnd: HWND, msg: u32, wp: WPARAM, lp: LPARAM) -> LRESULT {
    let Some(c) = CHOICE.with(|c| c.borrow().clone()) else { return DefWindowProcW(hwnd, msg, wp, lp) };
    let at = POINT { x: (lp.0 & 0xffff) as i16 as i32, y: ((lp.0 >> 16) & 0xffff) as i16 as i32 };
    match msg {
        WM_MOUSEACTIVATE => return LRESULT(MA_NOACTIVATE as isize),
        WM_ERASEBKGND => return LRESULT(1),
        WM_PAINT => c.paint(hwnd),
        WM_LBUTTONDOWN => {
            SetCapture(hwnd);
            let _ = KillTimer(hwnd, 1);
            c.drop_hint(hwnd);
            c.from.set(Some(at));
            c.to.set(at);
        }
        WM_MOUSEMOVE => {
            if let Some(was) = c.selection() {
                c.to.set(at);
                c.repaint(hwnd, was);
                c.repaint(hwnd, c.selection().unwrap_or(was));
            }
        }
        WM_LBUTTONUP => {
            if let Some(r) = c.selection() {
                let _ = ReleaseCapture();
                if r.right - r.left < CLICK || r.bottom - r.top < CLICK {
                    c.from.set(None);
                    c.repaint(hwnd, r);
                    SetTimer(hwnd, 1, FORGOTTEN_MS, None);
                } else {
                    c.end.set(Some(Some(r)));
                }
            }
        }
        // On the way up: with the window gone already, the app underneath would open its menu.
        WM_RBUTTONUP | WM_HOTKEY | WM_CLOSE | WM_TIMER | WM_DISPLAYCHANGE => c.end.set(Some(None)),
        WM_RBUTTONDOWN | WM_DPICHANGED => {}
        _ => return DefWindowProcW(hwnd, msg, wp, lp),
    }
    LRESULT(0)
}

/// What to do, in a dark pill near the top of the display the pointer is on.
fn draw_hint(dim: &Canvas, text: &str, display: RECT, scale: f64) -> Option<RECT> {
    let px = |v: f64| (v * scale).round() as i32;
    let mut words: Vec<u16> = text.encode_utf16().collect();
    if words.is_empty() {
        return None;
    }
    unsafe {
        let font = CreateFontW(
            -px(15.0), 0, 0, 0, FW_SEMIBOLD.0 as i32, 0, 0, 0,
            DEFAULT_CHARSET.0 as u32, OUT_DEFAULT_PRECIS.0 as u32, CLIP_DEFAULT_PRECIS.0 as u32, ANTIALIASED_QUALITY.0 as u32,
            DEFAULT_PITCH.0 as u32, w!("Segoe UI"),
        );
        let was = SelectObject(dim.dc, font);
        let mut size = RECT::default();
        DrawTextW(dim.dc, &mut words, &mut size, DT_CALCRECT | DT_SINGLELINE | DT_NOPREFIX);
        let (w, h) = (size.right + 2 * px(18.0), size.bottom + 2 * px(9.0));
        let left = (display.left + display.right - w) / 2;
        let top = display.top + px(56.0);
        let r = RECT { left, top, right: left + w, bottom: top + h };
        let fits = r.left >= 0 && r.top >= 0 && r.right <= dim.w && r.bottom <= dim.h;
        if fits {
            let round = h as f64 / 2.0;
            let all = dim.pixels();
            for y in 0..h {
                for x in 0..w {
                    // How far this pixel is outside the shape, for a smooth edge.
                    let across = (round - (x as f64 + 0.5)).max(x as f64 + 0.5 - (w as f64 - round)).max(0.0);
                    let down = y as f64 + 0.5 - round;
                    let cover = (round + 0.5 - across.hypot(down)).clamp(0.0, 1.0);
                    let p = &mut all[((top + y) * dim.w + left + x) as usize];
                    let mix = |shift: u32, to: f64| ((((*p >> shift) & 0xff) as f64 * (1.0 - cover) + to * cover) as u32) << shift;
                    *p = mix(16, 24.0) | mix(8, 27.0) | mix(0, 26.0);
                }
            }
            SetBkMode(dim.dc, TRANSPARENT);
            SetTextColor(dim.dc, COLORREF(0x00f6_f8f5));
            let mut place = r;
            DrawTextW(dim.dc, &mut words, &mut place, DT_CENTER | DT_VCENTER | DT_SINGLELINE | DT_NOPREFIX);
        }
        SelectObject(dim.dc, was);
        let _ = DeleteObject(font);
        fits.then_some(r)
    }
}

/// The scale of the display the pointer is on (1.5 = 150 %), and its place among all displays.
fn display_under_pointer() -> (f64, RECT) {
    unsafe {
        let mut at = POINT::default();
        let _ = GetCursorPos(&mut at);
        let m = MonitorFromPoint(at, MONITOR_DEFAULTTONEAREST);
        let (mut x, mut y) = (96u32, 96u32);
        let _ = GetDpiForMonitor(m, MDT_EFFECTIVE_DPI, &mut x, &mut y);
        let mut info = MONITORINFO { cbSize: std::mem::size_of::<MONITORINFO>() as u32, ..Default::default() };
        let _ = GetMonitorInfoW(m, &mut info);
        (x.max(48) as f64 / 96.0, info.rcMonitor)
    }
}

/// None: cancelled, or asked for again, which starts anew.
fn choose(hint: &str) -> Result<Option<Picture>, String> {
    static CLASS: Once = Once::new();
    let me = LATEST.fetch_add(1, SeqCst) + 1;
    let newest = || LATEST.load(SeqCst) == me;
    unsafe {
        let open = OPEN.load(SeqCst);
        if open != 0 {
            let _ = PostMessageW(HWND(open as *mut _), WM_CLOSE, WPARAM(0), LPARAM(0));
        }
        let _alone = ONE_AT_A_TIME.lock().unwrap_or_else(|e| e.into_inner());
        if !newest() {
            return Ok(None);
        }
        if open != 0 {
            let _ = DwmFlush(); // the darkened picture of the last one is off the screen
        }
        let (x, y) = (GetSystemMetrics(SM_XVIRTUALSCREEN), GetSystemMetrics(SM_YVIRTUALSCREEN));
        let (w, h) = (GetSystemMetrics(SM_CXVIRTUALSCREEN), GetSystemMetrics(SM_CYVIRTUALSCREEN));
        let clear = Canvas::of_screen(x, y, w, h)?;
        let dim = Canvas::new(w, h)?;
        for (to, from) in dim.pixels().iter_mut().zip(clear.pixels().iter()) {
            *to = dimmed(*from);
        }
        let (scale, d) = display_under_pointer();
        let hint = draw_hint(&dim, hint, RECT { left: d.left - x, top: d.top - y, right: d.right - x, bottom: d.bottom - y }, scale);

        let app: HINSTANCE = GetModuleHandleW(PCWSTR::null()).map_err(|e| e.to_string())?.into();
        let class = w!("VibeTranslateChoose");
        CLASS.call_once(|| {
            RegisterClassW(&WNDCLASSW {
                lpfnWndProc: Some(on_message),
                hInstance: app,
                hCursor: LoadCursorW(HINSTANCE::default(), IDC_CROSS).unwrap_or_default(),
                lpszClassName: class,
                ..Default::default()
            });
        });
        let c = Rc::new(Choice {
            clear,
            dim,
            hint: Cell::new(hint),
            from: Cell::new(None),
            to: Cell::new(POINT::default()),
            edge: (2.0 * scale).round() as i32,
            line: CreateSolidBrush(COLORREF(0x0099_d334)), // the app's light green
            end: Cell::new(None),
        });
        CHOICE.with(|s| *s.borrow_mut() = Some(c.clone()));
        let made = CreateWindowExW(
            WS_EX_TOPMOST | WS_EX_TOOLWINDOW | WS_EX_NOACTIVATE,
            class, w!("VibeTranslate screenshot"), WS_POPUP, x, y, w, h,
            HWND::default(), HMENU::default(), app, None,
        );
        let chosen = match made {
            Err(e) => Err(format!("the screenshot window could not be opened: {e}")),
            Ok(hwnd) => {
                OPEN.store(hwnd.0 as isize, SeqCst);
                if !newest() {
                    c.end.set(Some(None)); // asked for again before this one could be told
                }
                // The window never has the keyboard, so Esc is asked for by itself.
                let esc = RegisterHotKey(hwnd, ESC, MOD_NOREPEAT, VK_ESCAPE.0 as u32).is_ok();
                let _ = SetWindowPos(hwnd, HWND_TOPMOST, x, y, w, h, SWP_NOACTIVATE | SWP_SHOWWINDOW);
                let _ = UpdateWindow(hwnd);
                SetTimer(hwnd, 1, FORGOTTEN_MS, None);
                let mut msg = MSG::default();
                while c.end.get().is_none() {
                    if GetMessageW(&mut msg, HWND::default(), 0, 0).0 <= 0 {
                        break;
                    }
                    let _ = TranslateMessage(&msg);
                    DispatchMessageW(&msg);
                }
                OPEN.store(0, SeqCst);
                if esc {
                    let _ = UnregisterHotKey(hwnd, ESC);
                }
                let _ = DestroyWindow(hwnd);
                Ok(c.end.get().flatten())
            }
        };
        CHOICE.with(|s| *s.borrow_mut() = None);
        let _ = DeleteObject(c.line);
        Ok(chosen?.map(|r| c.clear.cut(r)))
    }
}

/* ------------------------------------------------------------------ one press: a whole window */

fn frame_of(hwnd: HWND) -> Option<RECT> {
    let mut r = RECT::default();
    unsafe { DwmGetWindowAttribute(hwnd, DWMWA_EXTENDED_FRAME_BOUNDS, &mut r as *mut _ as *mut _, std::mem::size_of::<RECT>() as u32) }.ok()?;
    Some(r)
}

/// The topmost ordinary window under the pointer, not ours, and not the desktop or the taskbar.
fn window_under_pointer() -> Option<HWND> {
    struct Look {
        at: POINT,
        found: Option<HWND>,
    }
    unsafe extern "system" fn each(h: HWND, l: LPARAM) -> BOOL {
        let look = &mut *(l.0 as *mut Look);
        if !IsWindowVisible(h).as_bool() || IsIconic(h).as_bool() || GetWindowLongPtrW(h, GWL_EXSTYLE) as u32 & WS_EX_TRANSPARENT.0 != 0 {
            return true.into();
        }
        let mut hidden = 0u32; // on another desktop, or an app that sleeps
        let _ = DwmGetWindowAttribute(h, DWMWA_CLOAKED, &mut hidden as *mut _ as *mut _, 4);
        let Some(r) = frame_of(h) else { return true.into() };
        let inside = look.at.x >= r.left && look.at.x < r.right && look.at.y >= r.top && look.at.y < r.bottom;
        if hidden != 0 || !inside || r.right - r.left < 60 || r.bottom - r.top < 30 {
            return true.into();
        }
        let mut pid = 0u32;
        GetWindowThreadProcessId(h, Some(&mut pid));
        if pid == std::process::id() {
            return true.into();
        }
        let mut name = [0u16; 64];
        let n = GetClassNameW(h, &mut name).max(0) as usize;
        if !matches!(String::from_utf16_lossy(&name[..n]).as_str(), "Progman" | "WorkerW" | "Shell_TrayWnd" | "Shell_SecondaryTrayWnd") {
            look.found = Some(h);
        }
        false.into() // the first one the pointer is on settles it
    }
    let mut look = Look { at: POINT::default(), found: None };
    unsafe {
        GetCursorPos(&mut look.at).ok()?;
        let _ = EnumWindows(Some(each), LPARAM(&mut look as *mut _ as isize));
    }
    look.found
}

/// What the window draws when it is asked to.
fn asked(hwnd: HWND, r: RECT) -> Option<Picture> {
    unsafe {
        let mut o = RECT::default();
        if GetWindowRect(hwnd, &mut o).is_ok() && !IsHungAppWindow(hwnd).as_bool() {
            let c = Canvas::new((o.right - o.left).max(1), (o.bottom - o.top).max(1)).ok()?;
            if PrintWindow(hwnd, c.dc, PRINT_WINDOW_FLAGS(PW_RENDERFULLCONTENT)).as_bool() {
                // Windows draws an invisible border around it.
                return Some(c.cut(RECT { left: r.left - o.left, top: r.top - o.top, right: r.right - o.left, bottom: r.bottom - o.top }));
            }
        }
    }
    None
}

/// One colour everywhere: the window draws only on the screen, or nothing stands there.
fn plain(p: &Picture) -> bool {
    let first = p.px.get(..4).map(<[u8]>::to_vec).unwrap_or_default();
    p.px.chunks_exact(4).all(|q| q == first)
}

/// The same, or nothing when it draws only on the screen.
fn drawn(hwnd: HWND, r: RECT) -> Option<Picture> {
    asked(hwnd, r).filter(|p| !plain(p))
}

/// The window as it is, also where something else covers it.
fn take_window(hwnd: HWND) -> Result<Picture, String> {
    let r = frame_of(hwnd).ok_or("the window could not be found")?;
    let all = |w: i32, h: i32| RECT { left: 0, top: 0, right: w, bottom: h };
    if let Some(p) = drawn(hwnd, r) {
        return Ok(p);
    }
    // Some apps draw nothing for others: then what the screen shows there.
    let (w, h) = (r.right - r.left, r.bottom - r.top);
    Ok(Canvas::of_screen(r.left, r.top, w, h)?.cut(all(w, h)))
}

/* ------------------------------------------------------------------ reading */

type Win<T> = windows::core::Result<T>;

/// The picture as a PNG: for the reader, which enlarges it, and as bytes to keep.
fn png(p: &Picture) -> Win<(InMemoryRandomAccessStream, Vec<u8>)> {
    let writer = DataWriter::new()?;
    writer.WriteBytes(&p.px)?;
    let bmp = SoftwareBitmap::CreateCopyWithAlphaFromBuffer(&writer.DetachBuffer()?, BitmapPixelFormat::Bgra8, p.w, p.h, BitmapAlphaMode::Premultiplied)?;
    let stream = InMemoryRandomAccessStream::new()?;
    let encoder = BitmapEncoder::CreateAsync(BitmapEncoder::PngEncoderId()?, &stream)?.get()?;
    encoder.SetSoftwareBitmap(&bmp)?;
    encoder.FlushAsync()?.get()?;
    let size = stream.Size()? as u32;
    let reader = DataReader::CreateDataReader(&stream.GetInputStreamAt(0)?)?;
    reader.LoadAsync(size)?.get()?;
    let mut bytes = vec![0u8; size as usize];
    reader.ReadBytes(&mut bytes)?;
    Ok((stream, bytes))
}

/// How much a picture is enlarged before it is read. Measured on Windows 2022 and 2025: ordinary
/// text at 100 % was read without a mistake at ×3, at 150 % at ×2; as it is, small text lost words.
fn enlarged(long_side: i32, scale: f64, most: i32) -> i32 {
    let mut k = if scale >= 1.4 { 2 } else { 3 };
    while k > 1 && long_side * k > 4200.min(most) {
        k -= 1;
    }
    k
}

/// Whether a reader is for Latin letters. The others know those too, but read them less well.
fn latin(tag: &str) -> bool {
    let tag = tag.to_ascii_lowercase();
    let own = ["ja", "zh", "ko", "ru", "uk", "bg", "mk", "be", "el", "ar", "fa", "he", "hi", "th", "sr-cyrl"];
    !own.iter().any(|t| tag == *t || tag.starts_with(&format!("{t}-")))
}

/// Letters of another script than Latin, and all letters.
fn foreign(lines: &[Vec<Word>]) -> (usize, usize) {
    let letters = lines.iter().flatten().flat_map(|w| w.text.chars()).filter(|c| c.is_alphabetic());
    letters.fold((0, 0), |(f, n), c| (f + usize::from(c as u32 >= 0x370), n + 1))
}

fn read_with(engine: &OcrEngine, bmp: &SoftwareBitmap) -> Win<Vec<Vec<Word>>> {
    let mut lines = Vec::new();
    for line in engine.RecognizeAsync(bmp)?.get()?.Lines()? {
        let mut words = Vec::new();
        for word in line.Words()? {
            let b = word.BoundingRect()?;
            words.push(Word { text: word.Text()?.to_string_lossy(), x: b.X as f64, y: b.Y as f64, w: b.Width as f64, h: b.Height as f64 });
        }
        lines.push(words);
    }
    Ok(lines)
}

const NO_READER: &str = "no text reader on this Windows";

/// Which scripts Windows can read depends on the languages the user has added to it. A reader for
/// another script is asked first, and believed when a good part of what it read is in that script.
fn read(bmp: &SoftwareBitmap) -> Result<Vec<Vec<Word>>, String> {
    let say = |e: windows::core::Error| format!("the text reader of Windows: {e}");
    let (mut own, mut others) = (Vec::new(), Vec::new());
    for l in OcrEngine::AvailableRecognizerLanguages().map_err(say)? {
        let tag = l.LanguageTag().map_err(say)?.to_string_lossy();
        if latin(&tag) { own.push((tag, l)) } else { others.push((tag, l)) }
    }
    let mut best: Option<(usize, Vec<Vec<Word>>)> = None;
    for (_, l) in others.iter().take(4) {
        let Ok(lines) = OcrEngine::TryCreateFromLanguage(l).and_then(|e| read_with(&e, bmp)) else { continue };
        let (f, n) = foreign(&lines);
        if (own.is_empty() || (f >= 2 && f * 10 >= n * 3)) && best.as_ref().is_none_or(|(b, _)| f > *b) {
            best = Some((f, lines));
        }
    }
    if let Some((_, lines)) = best {
        return Ok(lines);
    }
    // The user's own language, where it is one of these; otherwise English.
    let mine = OcrEngine::TryCreateFromUserProfileLanguages().ok().filter(|e| {
        e.RecognizerLanguage().and_then(|l| l.LanguageTag()).is_ok_and(|t| latin(&t.to_string_lossy()))
    });
    let engine = match mine {
        Some(e) => e,
        None => {
            let (_, l) = own.iter().find(|(t, _)| t.starts_with("en")).or(own.first()).ok_or(NO_READER)?;
            OcrEngine::TryCreateFromLanguage(l).map_err(say)?
        }
    };
    read_with(&engine, bmp).map_err(say)
}

fn recognize(p: &Picture, stream: &InMemoryRandomAccessStream, scale: f64) -> Result<Vec<Line>, String> {
    let most = OcrEngine::MaxImageDimension().unwrap_or(2600) as i32;
    let k = enlarged(p.w.max(p.h), scale, most);
    let bmp = (|| -> Win<SoftwareBitmap> {
        stream.Seek(0)?;
        let to = BitmapTransform::new()?;
        // Larger than the reader takes: the only case in which it is made smaller.
        let fit = (most as f64 / (p.w.max(p.h) * k) as f64).min(1.0);
        to.SetScaledWidth(((p.w * k) as f64 * fit) as u32)?;
        to.SetScaledHeight(((p.h * k) as f64 * fit) as u32)?;
        to.SetInterpolationMode(BitmapInterpolationMode::Cubic)?;
        BitmapDecoder::CreateAsync(stream)?.get()?
            .GetSoftwareBitmapTransformedAsync(BitmapPixelFormat::Bgra8, BitmapAlphaMode::Premultiplied, &to, ExifOrientationMode::IgnoreExifOrientation, ColorManagementMode::DoNotColorManage)?
            .get()
    })()
    .map_err(|e| format!("the picture could not be prepared: {e}"))?;
    let (w, h) = (bmp.PixelWidth().unwrap_or(p.w * k) as f64, bmp.PixelHeight().unwrap_or(p.h * k) as f64);
    Ok(read(&bmp)?.iter().flat_map(|line| from_words(line, w, h)).collect())
}

/// The language Windows takes the text for, as the app's codes; empty when it does not say.
///
/// It always answers, and does not say how sure it is. Of 78 short texts (Windows 2025) every seventh
/// one below five words was given another language of the app; from five words on none was. Much
/// Indonesian is Malay to it, which the app has no setting for.
pub fn language(text: &str) -> String {
    let words: Vec<u16> = text.encode_utf16().take(2000).collect();
    let other_script = text.chars().filter(|c| c.is_alphabetic() && *c as u32 >= 0x370).count();
    if text.split_whitespace().count() < 5 && other_script < 4 {
        return String::new();
    }
    unsafe {
        let mut which = ELS_GUID_LANGUAGE_DETECTION;
        let ask = MAPPING_ENUM_OPTIONS { Size: std::mem::size_of::<MAPPING_ENUM_OPTIONS>(), pGuid: &mut which, ..Default::default() };
        let (mut service, mut n) = (std::ptr::null_mut(), 0u32);
        if MappingGetServices(Some(&ask), &mut service, &mut n).is_err() || service.is_null() {
            return String::new();
        }
        let mut found = String::new();
        let mut bag = MAPPING_PROPERTY_BAG { Size: std::mem::size_of::<MAPPING_PROPERTY_BAG>(), ..Default::default() };
        if n > 0 && MappingRecognizeText(service, &words, 0, None, &mut bag).is_ok() {
            if bag.dwRangesCount > 0 && !bag.prgResultRanges.is_null() {
                // The likeliest first, each ended by a zero.
                let r = &*bag.prgResultRanges;
                if !r.pData.is_null() {
                    let tag = PCWSTR(r.pData as *const u16).to_string().unwrap_or_default();
                    found = tag.split('-').next().unwrap_or("").to_ascii_lowercase().replace("ms", "id");
                }
            }
            let _ = MappingFreePropertyBag(&bag);
        }
        let _ = MappingFreeServices(service);
        found
    }
}

/// See `screenshot_text`. `taken` is called when the choice is made, and again with `true` once the
/// picture can be shown.
pub fn capture_and_read(
    keep: Option<PathBuf>,
    preview: Option<PathBuf>,
    one_press: bool,
    hint: &str,
    taken: impl Fn(bool),
) -> Result<Option<Shot>, String> {
    let (scale, _) = display_under_pointer();
    let started = std::time::Instant::now();
    let window = if one_press { window_under_pointer() } else { None };
    let picture = match window {
        Some(h) => take_window(h)?,
        None => match choose(hint)? {
            Some(p) => p,
            None => {
                crate::diag::log("screenshot", "nothing selected (Esc, or the shortcut again)");
                return Ok(None);
            }
        },
    };
    let took = started.elapsed().as_millis();
    taken(false);
    let reading = std::time::Instant::now();
    let (stream, bytes) = png(&picture).map_err(|e| format!("the picture could not be kept: {e}"))?;
    let shown = preview.is_some_and(|p| {
        if let Some(dir) = p.parent() {
            let _ = std::fs::create_dir_all(dir);
        }
        std::fs::write(&p, &bytes).is_ok()
    });
    if shown {
        taken(true);
    }
    let lines = recognize(&picture, &stream, scale);
    let how = if window.is_some() { "window taken in" } else { "region chosen in" };
    crate::diag::log("screenshot", &format!("{how} {took}ms, read in {}ms", reading.elapsed().as_millis()));
    let text = super::assemble(lines?, picture.w as f64, picture.h as f64);
    let found = !text.trim().is_empty();
    // A copy for the history entry, when history is on.
    let mut image = String::new();
    if let (true, Some(dir)) = (found, keep) {
        let ms = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_millis()).unwrap_or(0);
        let name = format!("shot-{ms}.png");
        if std::fs::create_dir_all(&dir).is_ok() && std::fs::write(dir.join(&name), &bytes).is_ok() {
            image = name;
        }
    }
    let lang = if found { super::detect_language(&text) } else { String::new() };
    Ok(Some(Shot {
        text: if found { text } else { String::new() },
        image,
        lang,
        preview: shown,
        mode: if window.is_some() { "window" } else { "region" }.into(),
    }))
}

/* ------------------------------------------------------------------ the subtitle of a film */

/// Where the film may be: the window of the last time and the one in front, each while it can be seen.
pub fn film_windows(last: Option<i64>, least: (f64, f64)) -> (Option<i64>, Option<i64>) {
    let fits = |h: HWND| unsafe {
        let mut pid = 0u32;
        GetWindowThreadProcessId(h, Some(&mut pid));
        let r = frame_of(h).unwrap_or_default();
        pid != std::process::id() && IsWindowVisible(h).as_bool() && !IsIconic(h).as_bool() && (r.right - r.left) as f64 >= least.0 && (r.bottom - r.top) as f64 >= least.1
    };
    let last = last.map(|w| HWND(w as *mut _)).filter(|h| fits(*h));
    let front = Some(unsafe { GetForegroundWindow() }).filter(|h| fits(*h));
    (last.map(|h| h.0 as i64), front.map(|h| h.0 as i64))
}

/// The text in a part of the height of this window. Never from the screen: there our own subtitles
/// may stand over it, and would be taken for those of the film.
pub fn read_window(window: i64, part: (f64, f64), languages: &[String]) -> Result<Vec<Line>, String> {
    let hwnd = HWND(window as *mut _);
    let r = frame_of(hwnd).ok_or("the window could not be found")?;
    let h = (r.bottom - r.top) as f64;
    let strip = RECT { top: r.top + (h * part.0) as i32, bottom: r.top + (h * (part.0 + part.1)) as i32, ..r };
    let p = asked(hwnd, strip).ok_or("this window cannot be read")?;
    // Black between two subtitles: that is no reason to look away for a while.
    if plain(&p) {
        return Ok(vec![]);
    }
    let say = |e: windows::core::Error| format!("the text reader of Windows: {e}");
    let bmp = (|| -> Win<SoftwareBitmap> {
        let writer = DataWriter::new()?;
        writer.WriteBytes(&p.px)?;
        SoftwareBitmap::CreateCopyWithAlphaFromBuffer(&writer.DetachBuffer()?, BitmapPixelFormat::Bgra8, p.w, p.h, BitmapAlphaMode::Premultiplied)
    })()
    .map_err(say)?;
    // The reader for one of the two languages, where the user has it; any other for Latin letters does too.
    let known = OcrEngine::AvailableRecognizerLanguages().map_err(say)?.into_iter().find(|l| {
        l.LanguageTag().is_ok_and(|t| languages.iter().any(|x| t.to_string_lossy().to_ascii_lowercase().split('-').next() == Some(x.as_str())))
    });
    let words = match known.and_then(|l| OcrEngine::TryCreateFromLanguage(&l).ok()) {
        Some(e) => read_with(&e, &bmp).map_err(say)?,
        None => read(&bmp)?,
    };
    Ok(words.iter().flat_map(|line| from_words(line, p.w as f64, p.h as f64)).collect())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn enlarged_as_far_as_the_reader_takes_it() {
        assert_eq!(enlarged(700, 1.0, 10_000), 3);
        assert_eq!(enlarged(1050, 1.5, 10_000), 2);
        assert_eq!(enlarged(1920, 1.0, 10_000), 2);
        assert_eq!(enlarged(3840, 1.5, 10_000), 1);
        assert_eq!(enlarged(1200, 1.0, 2_600), 2);
    }

    #[test]
    fn readers_by_script() {
        assert!(latin("en-US") && latin("id") && latin("sr-Latn-RS"));
        assert!(!latin("ja") && !latin("zh-Hans-CN") && !latin("sr-Cyrl-RS"));
    }

    /// OCR_IMAGES=<folder of PNGs> cargo test --bin vibetranslate reads_pictures -- --ignored --nocapture
    #[test]
    #[ignore]
    fn reads_pictures() {
        let Ok(dir) = std::env::var("OCR_IMAGES") else { return };
        let mut files: Vec<_> = std::fs::read_dir(dir).unwrap().flatten().map(|e| e.path()).filter(|p| p.extension().is_some_and(|e| e == "png")).collect();
        files.sort();
        for f in files {
            let writer = DataWriter::new().unwrap();
            writer.WriteBytes(&std::fs::read(&f).unwrap()).unwrap();
            let stream = InMemoryRandomAccessStream::new().unwrap();
            stream.WriteAsync(&writer.DetachBuffer().unwrap()).unwrap().get().unwrap();
            stream.Seek(0).unwrap();
            let decoder = BitmapDecoder::CreateAsync(&stream).unwrap().get().unwrap();
            let p = Picture { w: decoder.PixelWidth().unwrap() as i32, h: decoder.PixelHeight().unwrap() as i32, px: Vec::new() };
            let scale = if f.to_string_lossy().contains("-1.5") { 1.5 } else { 1.0 };
            let t0 = std::time::Instant::now();
            let lines = recognize(&p, &stream, scale).unwrap();
            println!("\n=== {} ({}x{}) in {:?}", f.file_name().unwrap().to_string_lossy(), p.w, p.h, t0.elapsed());
            for l in &lines {
                println!("x={:.3} y={:.3} w={:.3} h={:.4} {:?}", l.x, l.y, l.w, l.h, l.text);
            }
            let text = crate::ocr::assemble(lines, p.w as f64, p.h as f64);
            println!("--- lang={}\n{text}", language(&text));
        }
        for t in ["Selamat pagi, apa kabar kamu hari ini", "Good morning, how are you today", "Barangnya dikirim besok pagi", "Der Vertrag endet am Montag", "Simpan perubahan sebelum keluar"] {
            println!("{:?} -> {:?}", t, language(t));
        }
    }
}
