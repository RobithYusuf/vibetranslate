//! Screenshot → text: the user drags a region, the text in it is read on this device.
//!
//! macOS: the region is picked with the system's own `screencapture -i` (the same crosshair as
//! ⌘⇧4, every display, Esc cancels), and read with Apple's Vision text recognizer: offline,
//! free, Latin scripts plus Chinese, Japanese and Korean on macOS 13+. Windows: ocr/win.rs.
//! Nothing leaves the machine until the text is translated like any other selection.
//!
//! On the Mac it needs the Screen Recording permission. Without it macOS hands screencapture only the
//! wallpaper, so the grant is checked first and requested (once) instead of reading nothing.

/// What a capture gave: the text read, and the image kept for the history entry (a bare
/// file name in the history images folder; empty when history is off).
#[derive(serde::Serialize)]
pub struct Shot {
    pub text: String,
    pub image: String,
    /// The language of the text, as the app's codes ('en', 'zh'...); empty when unsure.
    pub lang: String,
    /// Whether the capture was kept for the popup (`screenshot_preview`).
    pub preview: bool,
    /// How it was taken: "window" (one press, the window under the pointer) or "region".
    pub mode: String,
}

/// One piece of text Vision read: a line, or part of one. Box normalised to the image, origin
/// top-left.
#[derive(Debug, Clone)]
pub struct Line {
    pub text: String,
    pub conf: f32,
    pub x: f64,
    pub y: f64,
    pub w: f64,
    pub h: f64,
}

/// The text to translate, from what Vision read in an image `w`×`h` pixels.
///
/// A region drag catches more than the text meant: the edge of whatever sits behind (a word
/// cut in half, the tail of a code line). Those pieces are dropped: unsure ones touching the
/// border, and short scraps outside the block the rest of the text forms. Lines are then put
/// back into reading order and into paragraphs, so the translation keeps the layout
/// (a dialog's title, its paragraphs and its buttons) instead of one run-on block.
pub fn assemble(lines: Vec<Line>, w: f64, h: f64) -> String {
    let (w, h) = (w.max(1.0), h.max(1.0));
    // In pixels from here on: x and y are scaled differently in Vision's unit box.
    let mut px: Vec<Line> = lines
        .into_iter()
        .filter(|l| !l.text.trim().is_empty())
        .map(|l| Line { text: l.text.trim().to_string(), x: l.x * w, y: l.y * h, w: l.w * w, h: l.h * h, conf: l.conf })
        .collect();
    let edge = |l: &Line| {
        let m = 0.012 * w.min(h).max(40.0);
        l.x <= m || l.y <= m || l.x + l.w >= w - m || l.y + l.h >= h - m
    };
    let short = |l: &Line| l.text.split_whitespace().count() <= 2 && l.text.chars().count() <= 12;
    // The block the confident text forms (without the border, when anything is left then).
    let solid = |l: &Line| l.conf >= 0.9 && l.text.chars().count() >= 4;
    let inner: Vec<&Line> = px.iter().filter(|l| solid(l) && !edge(l)).collect();
    let core: Vec<&Line> = if inner.is_empty() { px.iter().filter(|l| solid(l)).collect() } else { inner };
    if !core.is_empty() {
        let (x0, x1) = core.iter().fold((f64::MAX, f64::MIN), |(a, b), l| (a.min(l.x), b.max(l.x + l.w)));
        let (y0, y1) = core.iter().fold((f64::MAX, f64::MIN), |(a, b), l| (a.min(l.y), b.max(l.y + l.h)));
        let outside = |l: &Line| l.x >= x1 || l.x + l.w <= x0 || l.y >= y1 || l.y + l.h <= y0;
        let kept: Vec<Line> = px
            .iter()
            .filter(|l| {
                let unsure = l.conf <= 0.5;
                !((unsure && (edge(l) || outside(l))) || (short(l) && (edge(l) || outside(l))))
            })
            .cloned()
            .collect();
        if !kept.is_empty() {
            px = kept;
        }
    }

    // Rows: pieces whose vertical middles are within half a line of each other.
    px.sort_by(|a, b| (a.y + a.h / 2.0).partial_cmp(&(b.y + b.h / 2.0)).unwrap_or(std::cmp::Ordering::Equal));
    let mut rows: Vec<Vec<Line>> = Vec::new();
    for l in px {
        let mid = l.y + l.h / 2.0;
        match rows.last_mut() {
            Some(r) if (r[0].y + r[0].h / 2.0 - mid).abs() < r[0].h.min(l.h) * 0.5 => r.push(l),
            _ => rows.push(vec![l]),
        }
    }
    // Within a row, pieces close together are one line; far apart (two buttons, two
    // columns) they stay separate lines.
    struct Seg { text: String, x: f64, y: f64, h: f64, bottom: f64, mid: f64, right: f64 }
    let mut segs: Vec<(usize, Seg)> = Vec::new();
    for (ri, mut r) in rows.into_iter().enumerate() {
        r.sort_by(|a, b| a.x.partial_cmp(&b.x).unwrap_or(std::cmp::Ordering::Equal));
        let mut cur: Option<(Seg, f64)> = None; // segment + its right edge
        for l in r {
            if let Some((seg, right)) = cur.as_mut() {
                if l.x - *right < 0.8 * l.h.min(seg.h) {
                    seg.text.push(' ');
                    seg.text.push_str(&l.text);
                    *right = l.x + l.w;
                    seg.bottom = seg.bottom.max(l.y + l.h);
                    seg.mid = (seg.x + *right) / 2.0;
                    seg.right = *right;
                    continue;
                }
                segs.push((ri, cur.take().unwrap().0));
            }
            cur = Some((Seg { text: l.text.clone(), x: l.x, y: l.y, h: l.h, bottom: l.y + l.h, mid: l.x + l.w / 2.0, right: l.x + l.w }, l.x + l.w));
        }
        if let Some((seg, _)) = cur {
            segs.push((ri, seg));
        }
    }
    // Paragraphs: a line continues a block when it sits close under the block's last line,
    // lined up with it (left edges or centres) and the same size. Blocks then read top to
    // bottom, left to right, so two columns or two cards side by side stay whole.
    //
    // A table first: two or more rows in a row with the same number of pieces, each piece
    // under the one above (their spans overlap). Each row becomes one line, cells split by
    // " | ", so "Model live | 179 MB" stays together instead of one cell per line. One row
    // alone (two buttons) is not a table.
    struct Block { lines: Vec<Seg>, table: Option<String> }
    let mut by_row: Vec<Vec<Seg>> = Vec::new();
    let mut last_ri = usize::MAX;
    for (ri, seg) in segs {
        if ri != last_ri {
            by_row.push(Vec::new());
            last_ri = ri;
        }
        by_row.last_mut().unwrap().push(seg);
    }
    let aligned = |a: &Vec<Seg>, b: &Vec<Seg>| {
        a.len() >= 2
            && a.len() == b.len()
            && a.iter().zip(b.iter()).all(|(p, q)| p.x < q.right && q.x < p.right)
            && b[0].y - a[0].bottom < 2.5 * a[0].h.max(b[0].h)
    };
    let mut in_table = vec![false; by_row.len()];
    for i in 1..by_row.len() {
        if aligned(&by_row[i - 1], &by_row[i]) {
            in_table[i - 1] = true;
            in_table[i] = true;
        }
    }
    let mut blocks: Vec<Block> = Vec::new();
    let mut loose: Vec<Seg> = Vec::new();
    let mut table: Option<(Seg, String)> = None; // first cell (for placement), rows so far
    let mut prev_row: Option<Vec<Seg>> = None;
    for (i, row) in by_row.into_iter().enumerate() {
        // A table row that does not line up with the row before starts a new table.
        let continues = in_table[i] && prev_row.as_ref().is_some_and(|p| aligned(p, &row));
        if !continues {
            if let Some((first, text)) = table.take() {
                blocks.push(Block { lines: vec![first], table: Some(text) });
            }
        }
        if in_table[i] {
            let line = row.iter().map(|c| c.text.as_str()).collect::<Vec<_>>().join(" | ");
            match table.as_mut() {
                Some((_, text)) => {
                    text.push('\n');
                    text.push_str(&line);
                }
                None => {
                    let first = &row[0];
                    let anchor = Seg { text: String::new(), x: first.x, y: first.y, h: first.h, bottom: first.bottom, mid: first.mid, right: first.right };
                    table = Some((anchor, line));
                }
            }
            prev_row = Some(row);
        } else {
            prev_row = None;
            loose.extend(row);
        }
    }
    if let Some((first, text)) = table.take() {
        blocks.push(Block { lines: vec![first], table: Some(text) });
    }
    for seg in loose {
        let fits = |b: &Block| {
            let p = b.lines.last().unwrap();
            let gap = seg.y - p.bottom;
            let lh = p.h.min(seg.h);
            gap > -0.6 * lh
                && gap < 0.5 * lh
                && ((seg.x - p.x).abs() < 1.5 * p.h.max(seg.h) || (seg.mid - p.mid).abs() < 1.5 * p.h.max(seg.h))
                && (seg.h / p.h - 1.0).abs() < 0.35
        };
        match blocks.iter_mut().rev().find(|b| b.table.is_none() && fits(b)) {
            Some(b) => b.lines.push(seg),
            None => blocks.push(Block { lines: vec![seg], table: None }),
        }
    }
    blocks.sort_by(|a, b| {
        let (ta, tb) = (&a.lines[0], &b.lines[0]);
        if (ta.y - tb.y).abs() < 0.5 * ta.h.min(tb.h) {
            ta.x.partial_cmp(&tb.x).unwrap_or(std::cmp::Ordering::Equal)
        } else {
            ta.y.partial_cmp(&tb.y).unwrap_or(std::cmp::Ordering::Equal)
        }
    });
    let mut out = String::new();
    let mut prev_short = false;
    for b in blocks {
        if let Some(t) = b.table {
            if !out.is_empty() {
                out.push_str("\n\n");
            }
            out.push_str(&t);
            prev_short = false;
            continue;
        }
        let mut text = String::new();
        for l in &b.lines {
            if text.ends_with('-') && !text.ends_with(" -") {
                text.pop();
            } else if !text.is_empty() {
                text.push(' ');
            }
            text.push_str(&l.text);
        }
        // A run of one-line labels (buttons, a list) stays one line apart, not a paragraph.
        let is_short = b.lines.len() == 1 && text.split_whitespace().count() <= 5;
        if !out.is_empty() {
            out.push_str(if is_short && prev_short { "\n" } else { "\n\n" });
        }
        out.push_str(&text);
        prev_short = is_short;
    }
    out
}

/// One word as the reader of Windows returns it: its box is drawn tight around the ink, in pixels.
#[cfg(any(target_os = "windows", test))]
pub struct Word {
    pub text: String,
    pub x: f64,
    pub y: f64,
    pub w: f64,
    pub h: f64,
}

/// A line of words as `assemble` knows lines from Vision: one box as tall as the type, whichever
/// letters are in it ("sama" is half as tall as "Gajah", and neither would continue the other), and
/// split where a wide gap says that these are two buttons or two columns.
#[cfg(any(target_os = "windows", test))]
fn from_words(words: &[Word], width: f64, height: f64) -> Vec<Line> {
    let cjk = |c: char| matches!(c as u32, 0x3040..=0x30ff | 0x3400..=0x9fff | 0xf900..=0xfaff);
    // How far the letters reach above and below the line they stand on, in parts of the type size.
    let reach = |text: &str| {
        let (mut up, mut down) = (0.0f64, 0.0f64);
        for c in text.chars() {
            up = up.max(if cjk(c) {
                0.84
            } else if c.is_uppercase() || c.is_ascii_digit() || "bdfhklijt!?()[]{}/\\|@#$%&\"'".contains(c) {
                0.72
            } else if c.is_alphanumeric() {
                0.52
            } else {
                0.0
            });
            down = down.max(if "gjpqy()[]{}|@Q".contains(c) { 0.2 } else if ",;".contains(c) || cjk(c) { 0.1 } else { 0.0 });
        }
        (up, down)
    };
    let middle = |mut v: Vec<f64>| {
        v.sort_by(|a, b| a.partial_cmp(b).unwrap_or(std::cmp::Ordering::Equal));
        v.get(v.len() / 2).copied()
    };
    let known: Vec<(&Word, f64, f64)> = words.iter().map(|w| (w, reach(&w.text))).filter(|(_, r)| r.0 > 0.0).map(|(w, (up, down))| (w, up, down)).collect();
    let tallest = words.iter().map(|w| w.h).fold(1.0, f64::max);
    let size = middle(known.iter().map(|(w, up, down)| w.h / (up + down)).collect()).unwrap_or(tallest);
    let stands = middle(known.iter().map(|(w, _, down)| w.y + w.h - down * size).collect());
    let mut lines: Vec<Line> = Vec::new();
    let mut right = f64::MIN;
    for w in words.iter().filter(|w| !w.text.trim().is_empty()) {
        let near = lines.last().is_some() && w.x - right < 1.5 * size;
        right = w.x + w.w;
        match lines.last_mut().filter(|_| near) {
            Some(l) => {
                let joined = (l.text.chars().last().is_some_and(cjk) && w.text.chars().next().is_some_and(cjk))
                    || w.text.chars().all(|c| ".,)".contains(c)); // in type of one width it stands alone
                if !joined {
                    l.text.push(' ');
                }
                l.text.push_str(&w.text);
                l.w = right / width - l.x;
            }
            None => {
                let base = stands.unwrap_or(w.y + w.h);
                lines.push(Line { text: w.text.clone(), conf: 1.0, x: w.x / width, y: (base - 0.9 * size) / height, w: w.w / width, h: 1.15 * size / height });
            }
        }
    }
    lines
}

/// The language of `text` in the app's codes, when the system is fairly sure.
pub fn detect_language(text: &str) -> String {
    #[cfg(target_os = "macos")]
    {
        mac::dominant_language(text, &[])
    }
    #[cfg(target_os = "windows")]
    {
        win::language(text)
    }
    #[cfg(not(any(target_os = "macos", target_os = "windows")))]
    {
        let _ = text;
        String::new()
    }
}

/// The same, for the page: which way to translate a text that is only read (the popup).
#[tauri::command]
pub async fn text_language(text: String, among: Option<Vec<String>>) -> String {
    let among = among.unwrap_or_default();
    // One word alone is a guess among all languages ("schedule" is Norwegian then), but not among two.
    #[cfg(target_os = "macos")]
    let found = mac::dominant_language(&text, &among);
    #[cfg(not(target_os = "macos"))]
    let found = detect_language(&text);
    if among.is_empty() || among.contains(&found) { found } else { String::new() }
}

/// The capture kept for the translation popup: one file, the latest only, removed when the
/// popup closes, so it never outlives what it is shown for.
pub fn preview_path(app: &tauri::AppHandle) -> Option<std::path::PathBuf> {
    use tauri::Manager;
    app.path().app_cache_dir().ok().map(|d| d.join(crate::commands::SCREENSHOT_PREVIEW_FILE))
}

pub fn clear_preview(app: &tauri::AppHandle) {
    if let Some(p) = preview_path(app) {
        let _ = std::fs::remove_file(p);
    }
}

/// The latest capture's bytes (PNG), for the popup's thumbnail.
#[tauri::command]
pub fn screenshot_preview(app: tauri::AppHandle) -> Result<tauri::ipc::Response, String> {
    let p = preview_path(&app).ok_or("no cache dir")?;
    std::fs::read(p).map(tauri::ipc::Response::new).map_err(|e| e.to_string())
}

#[cfg(test)]
mod assemble_tests {
    use super::{assemble, from_words, Line, Word};

    /// Words of 20 px type, set `pitch` px apart, with their boxes tight around the letters.
    fn typed(lines: &[&str], pitch: f64) -> Vec<Vec<Word>> {
        let mut out = Vec::new();
        for (i, line) in lines.iter().enumerate() {
            let (mut x, base) = (30.0, 50.0 + i as f64 * pitch);
            out.push(line.split(' ').map(|t| {
                let up = if t.chars().any(|c| c.is_uppercase() || "bdfhklijt".contains(c)) { 14.4 } else { 10.4 };
                let down = if t.chars().any(|c| "gjpqy".contains(c)) { 4.0 } else { 0.0 };
                let w = Word { text: t.into(), x, y: base - up, w: t.chars().count() as f64 * 10.0, h: up + down };
                x += w.w + 6.0;
                w
            }).collect());
        }
        out
    }

    /// Tight boxes of different heights are still lines of one paragraph.
    #[test]
    fn windows_words_become_paragraphs() {
        let mut lines = typed(&["Rapat besok pagi", "sama semua orang", "di ruang yang biasa."], 30.0);
        lines.extend(typed(&["", "", "", "", "Bawa laptop sendiri ya."], 30.0).pop());
        let lines = lines.iter().flat_map(|l| from_words(l, 700.0, 400.0)).collect();
        assert_eq!(assemble(lines, 700.0, 400.0), "Rapat besok pagi sama semua orang di ruang yang biasa.\n\nBawa laptop sendiri ya.");
    }

    #[test]
    fn a_wide_gap_is_two_buttons() {
        let mut line = typed(&["Batal Simpan perubahan"], 30.0).remove(0);
        for w in &mut line[1..] {
            w.x += 60.0;
        }
        let texts: Vec<String> = from_words(&line, 700.0, 400.0).into_iter().map(|l| l.text).collect();
        assert_eq!(texts, ["Batal", "Simpan perubahan"]);
    }

    #[test]
    fn a_full_stop_belongs_to_its_word() {
        let line = typed(&["another process . Close it (code 5) ."], 30.0).remove(0);
        assert_eq!(from_words(&line, 700.0, 400.0)[0].text, "another process. Close it (code 5).");
    }

    #[test]
    fn no_spaces_between_japanese_characters() {
        let line = typed(&["設 定 を 開 く Wi-Fi"], 30.0).remove(0);
        assert_eq!(from_words(&line, 700.0, 400.0)[0].text, "設定を開く Wi-Fi");
    }

    fn l(text: &str, conf: f32, x: f64, y: f64, w: f64, h: f64) -> Line {
        Line { text: text.into(), conf, x, y, w, h }
    }

    /// What Vision read in a real 1234×632 capture of a dialog over a code editor: the
    /// dialog, plus scraps of the editor around it.
    #[test]
    fn dialog_over_code_keeps_the_dialog_only() {
        let lines = vec![
            l("base_ur lenapoint lure dallual.", 0.5, 0.180, 0.0, 0.446, 0.0380),
            l("Do you trust the author of this vault?", 1.0, 0.071, 0.130, 0.421, 0.0443),
            l("5.", 1.0, 0.947, 0.133, 0.015, 0.0475),
            l("You're opening this vault for the first time, and it comes with some plugins.", 1.0, 0.070, 0.275, 0.828, 0.0506),
            l("If you obtained this vault from someone else, please note that plugins of", 1.0, 0.070, 0.373, 0.805, 0.0656),
            l("unknown origin might pose security risks.", 1.0, 0.070, 0.430, 0.460, 0.0744),
            l("If you do not fully trust the author of this vault, we recommend staying in", 1.0, 0.068, 0.551, 0.806, 0.0570),
            l("Restricted Mode, so the plugins in this vault do not run.", 1.0, 0.071, 0.601, 0.613, 0.0665),
            l("Browse vault in Restricted Mode", 1.0, 0.221, 0.805, 0.325, 0.0496),
            l("/v1", 0.5, 0.948, 0.813, 0.045, 0.0380),
            l("Trust author and enable plugins", 1.0, 0.592, 0.816, 0.311, 0.0411),
            l("er sh", 1.0, 0.930, 0.896, 0.068, 0.0380),
        ];
        assert_eq!(
            assemble(lines, 1234.0, 632.0),
            "Do you trust the author of this vault?\n\n\
             You're opening this vault for the first time, and it comes with some plugins.\n\n\
             If you obtained this vault from someone else, please note that plugins of unknown origin might pose security risks.\n\n\
             If you do not fully trust the author of this vault, we recommend staying in Restricted Mode, so the plugins in this vault do not run.\n\n\
             Browse vault in Restricted Mode\n\
             Trust author and enable plugins"
        );
    }

    /// A tight drag around one line touches every edge: it is the text, not a scrap.
    #[test]
    fn tight_selection_is_kept() {
        let lines = vec![l("Hello", 1.0, 0.0, 0.05, 0.4, 0.9), l("world", 0.5, 0.45, 0.05, 0.5, 0.9)];
        assert_eq!(assemble(lines, 300.0, 40.0), "Hello world");
    }

    /// A two-column table (from a terminal): rows stay rows.
    #[test]
    fn table_rows_stay_together() {
        let lines = vec![
            l("Bagian", 1.0, 0.255, 0.101, 0.183, 0.0621),
            l("RAM", 1.0, 0.699, 0.105, 0.103, 0.0507),
            l("179 MB", 1.0, 0.669, 0.229, 0.189, 0.0563),
            l("Model live", 1.0, 0.099, 0.230, 0.311, 0.0507),
            l("Aplikasi utama", 1.0, 0.103, 0.358, 0.424, 0.0574),
            l("68 MB", 1.0, 0.672, 0.360, 0.153, 0.0497),
        ];
        assert_eq!(assemble(lines, 302.0, 296.0), "Bagian | RAM\nModel live | 179 MB\nAplikasi utama | 68 MB");
    }

    #[test]
    fn hyphenated_line_break_is_joined() {
        let lines = vec![
            l("This is a long sen-", 1.0, 0.1, 0.30, 0.6, 0.10),
            l("tence that wraps.", 1.0, 0.1, 0.41, 0.5, 0.10),
        ];
        assert_eq!(assemble(lines, 800.0, 400.0), "This is a long sentence that wraps.");
    }
}

#[cfg(all(test, target_os = "macos"))]
mod tests {
    /// OCR_IMAGE=<png> cargo test ocr_dump -- --ignored --nocapture
    #[test]
    #[ignore]
    fn ocr_dump() {
        let Ok(p) = std::env::var("OCR_IMAGE") else { return };
        let t0 = std::time::Instant::now();
        let (mut lines, w, h) = super::mac::recognize(&p).unwrap();
        println!("read in {:?} ({w}x{h})", t0.elapsed());
        lines.sort_by(|a, b| a.y.partial_cmp(&b.y).unwrap());
        for l in &lines {
            println!("conf={:.2} x={:.3} y={:.3} w={:.3} h={:.4} r={:.3} b={:.3} {:?}", l.conf, l.x, l.y, l.w, l.h, l.x + l.w, l.y + l.h, l.text);
        }
        let text = super::assemble(lines, w, h);
        println!("---\n{text}\n--- lang={}", super::detect_language(&text));
    }

    /// The shortcut pressed again while a selection is open ends that one and starts anew.
    #[test]
    fn a_second_screenshot_replaces_an_open_one() {
        let wait = |secs: &str| super::mac::run_alone(std::process::Command::new("/bin/sleep").arg(secs)).unwrap();
        let first = std::thread::spawn(move || wait("20"));
        while !super::choosing() {
            std::thread::sleep(std::time::Duration::from_millis(5));
        }
        let t0 = std::time::Instant::now();
        let second = wait("0.2");
        assert!(second.success());
        assert!(!first.join().unwrap().success(), "the first one was ended");
        assert!(t0.elapsed().as_secs() < 5);
        assert!(!super::choosing());
    }

    /// cargo test window_under_pointer_lookup -- --ignored --nocapture (looks only; takes nothing)
    #[test]
    #[ignore]
    fn window_under_pointer_lookup() {
        let t0 = std::time::Instant::now();
        println!("window under pointer: {:?} in {:?}", super::mac::window_under_pointer(), t0.elapsed());
    }
}

/// Ok(None) = the user cancelled the selection, or pressed the shortcut again for a new one. An
/// empty text = the region held none. Err("permission") = Screen Recording is not granted yet;
/// macOS has been asked. The event `screenshot-taken` says that the choice is made and reading
/// begins: from there on the app shows that it is busy (before, that would be in the picture). Its
/// value is whether the picture can be shown already (`screenshot_preview`).
#[tauri::command]
/// `mode` "window": no crosshair, the window under the mouse pointer is taken at once (falls
/// back to the region picker when there is none). Anything else: drag a region.
///
/// `hint`: what to do, in the user's language. Windows shows it while the region is chosen.
pub async fn screenshot_text(app: tauri::AppHandle, mode: Option<String>, hint: Option<String>, keep: Option<bool>) -> Result<Option<Shot>, String> {
    #[cfg(any(target_os = "macos", target_os = "windows"))]
    {
        // `keep` false: only the text is wanted, and nobody shows or stores the picture.
        let wanted = keep.unwrap_or(true);
        let keep = crate::history::image_dir_if_enabled(&app).filter(|_| wanted);
        let preview = preview_path(&app).filter(|_| wanted);
        let one_press = mode.as_deref() == Some("window");
        let taken = move |picture: bool| {
            if wanted {
                let _ = tauri::Emitter::emit(&app, "screenshot-taken", picture);
            }
        };
        tauri::async_runtime::spawn_blocking(move || {
            #[cfg(target_os = "macos")]
            {
                let _ = hint; // the system's own crosshair
                mac::capture_and_read(keep, preview, one_press, taken)
            }
            #[cfg(target_os = "windows")]
            win::capture_and_read(keep, preview, one_press, hint.as_deref().unwrap_or(""), taken)
        })
        .await
        .map_err(|e| e.to_string())?
    }
    #[cfg(not(any(target_os = "macos", target_os = "windows")))]
    {
        let _ = (app, mode, hint, keep);
        Err("unsupported".into())
    }
}

/// The user is choosing a region now: the page that waits for it must stay.
pub fn choosing() -> bool {
    #[cfg(target_os = "macos")]
    return mac::SELECTING.lock().unwrap_or_else(|e| e.into_inner()).is_some();
    #[cfg(target_os = "windows")]
    return win::choosing();
    #[cfg(not(any(target_os = "macos", target_os = "windows")))]
    false
}

/// Whether Screen Recording is granted (always true off macOS: nothing to ask).
#[tauri::command]
pub fn screen_recording_status() -> bool {
    #[cfg(target_os = "macos")]
    unsafe {
        mac::CGPreflightScreenCaptureAccess()
    }
    #[cfg(not(target_os = "macos"))]
    true
}

/// Ask for Screen Recording now (Settings, when the feature is switched on), so the first
/// shortcut press just works. macOS shows its prompt once; later calls only report.
#[tauri::command]
pub fn request_screen_recording() -> bool {
    #[cfg(target_os = "macos")]
    unsafe {
        if mac::CGPreflightScreenCaptureAccess() {
            return true;
        }
        mac::CGRequestScreenCaptureAccess()
    }
    #[cfg(not(target_os = "macos"))]
    true
}

#[cfg(target_os = "windows")]
mod win;

// For the subtitle a film brings along (film_lines.rs).
#[cfg(target_os = "macos")]
pub use mac::{read_picture, windows_of};
#[cfg(target_os = "windows")]
pub use win::{film_windows, read_window};

#[cfg(target_os = "macos")]
mod mac {
    use cocoa::base::{id, nil, BOOL, NO, YES};
    use cocoa::foundation::{NSRect, NSString};
    use objc::rc::autoreleasepool;
    use objc::{class, msg_send, sel, sel_impl};

    #[link(name = "CoreGraphics", kind = "framework")]
    extern "C" {
        pub fn CGPreflightScreenCaptureAccess() -> bool;
        pub fn CGRequestScreenCaptureAccess() -> bool;
    }
    // Linked for their classes: VNImageRequestHandler and VNRecognizeTextRequest, CIImage,
    // NLLanguageRecognizer.
    #[link(name = "Vision", kind = "framework")]
    extern "C" {}
    #[link(name = "CoreImage", kind = "framework")]
    extern "C" {}
    #[link(name = "NaturalLanguage", kind = "framework")]
    extern "C" {}

    #[repr(C)]
    #[derive(Clone, Copy)]
    struct CGPoint {
        x: f64,
        y: f64,
    }
    extern "C" {
        fn CGEventCreate(source: *const std::ffi::c_void) -> *mut std::ffi::c_void;
        fn CGEventGetLocation(event: *mut std::ffi::c_void) -> CGPoint;
        fn CFRelease(cf: *const std::ffi::c_void);
        fn CGWindowListCopyWindowInfo(option: u32, relative_to: u32) -> id;
    }

    unsafe fn dict_f64(d: id, key: &str) -> Option<f64> {
        let k = NSString::alloc(nil).init_str(key);
        let v: id = msg_send![d, objectForKey: k];
        let _: () = msg_send![k, release];
        (v != nil).then(|| msg_send![v, doubleValue])
    }

    /// The id of the topmost ordinary window under the mouse pointer, not ours: what a one
    /// press screenshot takes. Menus, the Dock and the menu bar (window levels 20 and up),
    /// see-through and tiny windows are passed over.
    pub(super) fn window_under_pointer() -> Option<u32> {
        autoreleasepool(|| unsafe {
            let ev = CGEventCreate(std::ptr::null());
            if ev.is_null() {
                return None;
            }
            // Global display coordinates, origin at the top left of the main display: the
            // same space as the windows' bounds.
            let at = CGEventGetLocation(ev);
            CFRelease(ev as *const _);
            // On screen only (1), without the desktop's own windows (16); front to back.
            let list = CGWindowListCopyWindowInfo(1 | 16, 0);
            if list == nil {
                return None;
            }
            let me = std::process::id() as f64;
            let n: usize = msg_send![list, count];
            let mut found = None;
            for i in 0..n {
                let w: id = msg_send![list, objectAtIndex: i];
                let layer = dict_f64(w, "kCGWindowLayer").unwrap_or(99.0);
                let alpha = dict_f64(w, "kCGWindowAlpha").unwrap_or(1.0);
                if layer >= 20.0 || alpha < 0.1 || dict_f64(w, "kCGWindowOwnerPID") == Some(me) {
                    continue;
                }
                let k = NSString::alloc(nil).init_str("kCGWindowBounds");
                let b: id = msg_send![w, objectForKey: k];
                let _: () = msg_send![k, release];
                if b == nil {
                    continue;
                }
                let (x, y) = (dict_f64(b, "X").unwrap_or(0.0), dict_f64(b, "Y").unwrap_or(0.0));
                let (bw, bh) = (dict_f64(b, "Width").unwrap_or(0.0), dict_f64(b, "Height").unwrap_or(0.0));
                if bw < 60.0 || bh < 30.0 {
                    continue;
                }
                if at.x >= x && at.x < x + bw && at.y >= y && at.y < y + bh {
                    found = dict_f64(w, "kCGWindowNumber").map(|v| v as u32);
                    break;
                }
            }
            CFRelease(list as *const _);
            found
        })
    }

    #[repr(C)]
    struct CGAffineTransform {
        a: f64,
        b: f64,
        c: f64,
        d: f64,
        tx: f64,
        ty: f64,
    }

    unsafe fn ns_to_string(s: id) -> Option<String> {
        if s == nil {
            return None;
        }
        let c: *const std::os::raw::c_char = msg_send![s, UTF8String];
        (!c.is_null()).then(|| std::ffi::CStr::from_ptr(c).to_string_lossy().into_owned())
    }

    /// NLLanguageRecognizer's best guess, kept only above 80 %, mapped to the app's codes. `among`: only
    /// these are possible; then 60 % is enough.
    pub fn dominant_language(text: &str, among: &[String]) -> String {
        if text.trim().chars().count() < 3 {
            return String::new();
        }
        autoreleasepool(|| unsafe {
            let rec: id = msg_send![class!(NLLanguageRecognizer), alloc];
            let rec: id = msg_send![rec, init];
            if rec == nil {
                return String::new();
            }
            if !among.is_empty() {
                let codes: Vec<id> = among
                    .iter()
                    .map(|c| NSString::alloc(nil).init_str(if c == "zh" { "zh-Hans" } else { c.as_str() }))
                    .collect();
                let all: id = msg_send![class!(NSArray), arrayWithObjects: codes.as_ptr() count: codes.len()];
                let _: () = msg_send![rec, setLanguageConstraints: all];
                for c in codes {
                    let _: () = msg_send![c, release];
                }
            }
            let ns = NSString::alloc(nil).init_str(text);
            let _: () = msg_send![rec, processString: ns];
            let _: () = msg_send![ns, release];
            let hyp: id = msg_send![rec, languageHypothesesWithMaximum: 1usize];
            let mut out = String::new();
            if hyp != nil {
                let keys: id = msg_send![hyp, allKeys];
                let n: usize = if keys != nil { msg_send![keys, count] } else { 0 };
                if n > 0 {
                    let key: id = msg_send![keys, objectAtIndex: 0usize];
                    let p: id = msg_send![hyp, objectForKey: key];
                    let prob: f64 = if p != nil { msg_send![p, doubleValue] } else { 0.0 };
                    if prob >= if among.is_empty() { 0.8 } else { 0.6 } {
                        if let Some(code) = ns_to_string(key) {
                            // BCP-47: "zh-Hans" -> "zh", "pt-BR" -> "pt"; "und" = unknown.
                            let base = code.split('-').next().unwrap_or("").to_string();
                            if base != "und" {
                                out = base;
                            }
                        }
                    }
                }
            }
            let _: () = msg_send![rec, release];
            out
        })
    }

    #[cfg(test)]
    #[test]
    fn one_word_is_told_among_the_languages_in_use() {
        let two = ["id".to_string(), "en".to_string()];
        for (word, lang) in [("schedule", "en"), ("Stealth.", "en"), ("queue", "en"), ("besok", "id"), ("rapat", "id")] {
            assert_eq!(dominant_language(word, &two), lang, "{word}");
        }
    }

    extern "C" {
        fn kill(pid: i32, signal: i32) -> i32;
    }

    /// The selection that is open, as the process id of the system's tool.
    pub(super) static SELECTING: std::sync::Mutex<Option<u32>> = std::sync::Mutex::new(None);

    /// Run the system's screenshot tool, and end the one that is still open. A selection left
    /// open (its crosshair is easily missed on a second display) kept the shortcut from doing
    /// anything at all.
    pub(super) fn run_alone(cmd: &mut std::process::Command) -> Result<std::process::ExitStatus, String> {
        let selecting = || SELECTING.lock().unwrap_or_else(|e| e.into_inner());
        let mut child = {
            let mut open = selecting();
            if let Some(old) = open.take() {
                // Still running: it is taken out below in the same step that sees it end.
                unsafe { kill(old as i32, 15) }; // SIGTERM
            }
            let child = cmd.spawn().map_err(|e| format!("screencapture: {e}"))?;
            *open = Some(child.id());
            child
        };
        loop {
            {
                let mut open = selecting();
                // Looked at under the lock, so that no other call ends a process that is gone.
                if let Some(status) = child.try_wait().map_err(|e| format!("screencapture: {e}"))? {
                    if *open == Some(child.id()) {
                        *open = None;
                    }
                    return Ok(status);
                }
            }
            std::thread::sleep(std::time::Duration::from_millis(20));
        }
    }

    pub fn capture_and_read(
        keep: Option<std::path::PathBuf>,
        preview: Option<std::path::PathBuf>,
        one_press: bool,
        taken: impl Fn(bool),
    ) -> Result<Option<super::Shot>, String> {
        unsafe {
            if !CGPreflightScreenCaptureAccess() {
                // Shows the system prompt the first time; later it only lists the app in
                // System Settings › Privacy & Security › Screen Recording.
                CGRequestScreenCaptureAccess();
                return Err("permission".into());
            }
        }
        let ms = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .map(|d| d.as_millis())
            .unwrap_or(0);
        let path = std::env::temp_dir().join(format!("vt-shot-{}-{}.png", std::process::id(), ms));
        // One press: -l <id> takes that window as it is, even partly covered. Otherwise -i,
        // the interactive region (Space toggles window mode). -x no shutter sound, -o no
        // window shadow.
        let window = if one_press { window_under_pointer() } else { None };
        let started = std::time::Instant::now();
        let mut cmd = std::process::Command::new("/usr/sbin/screencapture");
        match window {
            Some(id) => {
                taken(false); // only that window is in the picture, so nothing of ours can be
                cmd.args(["-x", "-o"]).arg(format!("-l{id}"))
            }
            None => cmd.args(["-i", "-x", "-o"]),
        };
        let status = run_alone(cmd.arg(&path))?;
        if !status.success() || !path.exists() {
            let _ = std::fs::remove_file(&path);
            if window.is_some() {
                return Err("the window could not be captured".into());
            }
            crate::diag::log("screenshot", "nothing selected (Esc, or the shortcut again)");
            return Ok(None);
        }
        let took = started.elapsed().as_millis();
        // For the popup, which shows it while it is being read (it replaces the last one).
        let shown = preview.is_some_and(|p| {
            if let Some(dir) = p.parent() {
                let _ = std::fs::create_dir_all(dir);
            }
            std::fs::copy(&path, &p).is_ok()
        });
        if shown || window.is_none() {
            taken(shown);
        }
        let reading = std::time::Instant::now();
        let text = recognize(path.to_string_lossy().as_ref()).map(|(l, w, h)| super::assemble(l, w, h));
        let how = if window.is_some() { "window taken in" } else { "region chosen in" };
        crate::diag::log("screenshot", &format!("{how} {took}ms, read in {}ms", reading.elapsed().as_millis()));
        let found = matches!(&text, Ok(t) if !t.trim().is_empty());
        // A copy for the history entry, when history is on.
        let mut image = String::new();
        if let (true, Some(dir)) = (found, keep) {
            if std::fs::create_dir_all(&dir).is_ok() {
                let name = format!("shot-{ms}.png");
                if std::fs::copy(&path, dir.join(&name)).is_ok() {
                    image = name;
                }
            }
        }
        let _ = std::fs::remove_file(&path);
        let text = text?;
        let lang = if found { super::detect_language(&text) } else { String::new() };
        Ok(Some(super::Shot {
            text: if found { text } else { String::new() },
            image,
            lang,
            preview: shown,
            mode: if window.is_some() { "window" } else { "region" }.into(),
        }))
    }

    /// Every piece of text Vision finds in the image at `path`, unordered, and the image's
    /// size in pixels.
    ///
    /// The image is read enlarged (2× up to ~2200 px, 1.5× up to ~3500 px): at screen size
    /// Vision dropped words at the start of lines ("If you obtained" read "you obtained",
    /// "unknown" read "known", flipping the meaning). Enlarged it read them, no slower.
    pub(super) fn recognize(path: &str) -> Result<(Vec<super::Line>, f64, f64), String> {
        autoreleasepool(|| unsafe {
            let ns_path = NSString::alloc(nil).init_str(path);
            let url: id = msg_send![class!(NSURL), fileURLWithPath: ns_path];
            let _: () = msg_send![ns_path, release];
            if url == nil {
                return Err("bad path".into());
            }
            let image: id = msg_send![class!(CIImage), imageWithContentsOfURL: url];
            if image == nil {
                return Err("unreadable image".into());
            }
            let extent: NSRect = msg_send![image, extent];
            let (w, h) = (extent.size.width, extent.size.height);
            let long = w.max(h);
            let k = if long <= 2200.0 { 2.0 } else if long <= 3500.0 { 1.5 } else { 1.0 };
            let image: id = if k > 1.0 {
                let t = CGAffineTransform { a: k, b: 0.0, c: 0.0, d: k, tx: 0.0, ty: 0.0 };
                msg_send![image, imageByApplyingTransform: t]
            } else {
                image
            };
            let opts: id = msg_send![class!(NSDictionary), dictionary];
            let handler: id = msg_send![class!(VNImageRequestHandler), alloc];
            let handler: id = msg_send![handler, initWithCIImage: image options: opts];
            Ok((read(handler, &[])?, w, h))
        })
    }

    /// The number and the size of every window of these processes that can be seen, the topmost first.
    pub fn windows_of(pids: &[i32]) -> Vec<(i64, (f64, f64))> {
        if pids.is_empty() {
            return vec![];
        }
        autoreleasepool(|| unsafe {
            let list = CGWindowListCopyWindowInfo(1 | 16, 0); // as in window_under_pointer
            if list == nil {
                return vec![];
            }
            let n: usize = msg_send![list, count];
            let mut all = vec![];
            for i in 0..n {
                let w: id = msg_send![list, objectAtIndex: i];
                let whose = dict_f64(w, "kCGWindowOwnerPID").unwrap_or(0.0) as i32;
                if !pids.contains(&whose) || dict_f64(w, "kCGWindowLayer").unwrap_or(99.0) >= 20.0 || dict_f64(w, "kCGWindowAlpha").unwrap_or(1.0) < 0.1 {
                    continue;
                }
                let k = NSString::alloc(nil).init_str("kCGWindowBounds");
                let b: id = msg_send![w, objectForKey: k];
                let _: () = msg_send![k, release];
                if b == nil {
                    continue;
                }
                if let (Some(number), Some(bw), Some(bh)) = (dict_f64(w, "kCGWindowNumber"), dict_f64(b, "Width"), dict_f64(b, "Height")) {
                    all.push((number as i64, (bw, bh)));
                }
            }
            CFRelease(list as *const _);
            all
        })
    }

    /// The text in a picture (a CGImage), read as these languages.
    pub fn read_picture(image: id, languages: &[String]) -> Result<Vec<super::Line>, String> {
        autoreleasepool(|| unsafe {
            let opts: id = msg_send![class!(NSDictionary), dictionary];
            let handler: id = msg_send![class!(VNImageRequestHandler), alloc];
            let handler: id = msg_send![handler, initWithCGImage: image options: opts];
            read(handler, languages)
        })
    }

    /// What Vision calls our languages.
    fn vision_names(code: &str) -> &'static [&'static str] {
        match code {
            "en" => &["en-US"],
            "id" => &["id-ID"],
            "ja" => &["ja-JP"],
            "ko" => &["ko-KR"],
            "zh" => &["zh-Hans", "zh-Hant"],
            "es" => &["es-ES"],
            "pt" => &["pt-BR"],
            "fr" => &["fr-FR"],
            "de" => &["de-DE"],
            "ru" => &["ru-RU"],
            "ar" => &["ar-SA"],
            _ => &[],
        }
    }

    /// Lets go of the handler. Without languages Vision finds out by itself which it is.
    unsafe fn read(handler: id, languages: &[String]) -> Result<Vec<super::Line>, String> {
        let req: id = msg_send![class!(VNRecognizeTextRequest), alloc];
        let req: id = msg_send![req, init];
        if handler == nil || req == nil {
            return Err("vision unavailable".into());
        }
        let _: () = msg_send![req, setRecognitionLevel: 0i64]; // accurate
        let _: () = msg_send![req, setUsesLanguageCorrection: YES];
        // macOS 13+: pick the script per image (Chinese, Japanese, Korean...). Earlier
        // systems read Latin scripts only.
        let can_detect: BOOL = msg_send![req, respondsToSelector: sel!(setAutomaticallyDetectsLanguage:)];
        // The other scripts first: with those Vision reads Latin letters too, and not the other way round.
        let mut names: Vec<&str> = languages.iter().flat_map(|l| vision_names(l)).copied().collect();
        names.sort_by_key(|n| !matches!(&n[..2], "ja" | "ko" | "zh" | "ru" | "ar"));
        let known: id = if names.is_empty() { nil } else { msg_send![req, supportedRecognitionLanguagesAndReturnError: std::ptr::null_mut::<id>()] };
        let wanted: id = msg_send![class!(NSMutableArray), array];
        for n in names {
            let n = NSString::alloc(nil).init_str(n);
            // One it does not know (Indonesian, before macOS 26) would end the reading.
            let knows: BOOL = if known == nil { NO } else { msg_send![known, containsObject: n] };
            if knows == YES {
                let _: () = msg_send![wanted, addObject: n];
            }
            let _: () = msg_send![n, release];
        }
        let chosen: usize = msg_send![wanted, count];
        if chosen > 0 {
            let _: () = msg_send![req, setRecognitionLanguages: wanted];
        } else if can_detect == YES {
            let _: () = msg_send![req, setAutomaticallyDetectsLanguage: YES];
        }
        let reqs: id = msg_send![class!(NSArray), arrayWithObject: req];
        let mut err: id = nil;
        let ok: BOOL = msg_send![handler, performRequests: reqs error: &mut err];
        let mut lines: Vec<super::Line> = Vec::new();
        if ok == YES {
            let results: id = msg_send![req, results];
            let n: usize = if results != nil { msg_send![results, count] } else { 0 };
            for i in 0..n {
                let obs: id = msg_send![results, objectAtIndex: i];
                let cands: id = msg_send![obs, topCandidates: 1usize];
                let best: id = if cands != nil { msg_send![cands, firstObject] } else { nil };
                if best == nil {
                    continue;
                }
                let s: id = msg_send![best, string];
                if s == nil {
                    continue;
                }
                let c: *const std::os::raw::c_char = msg_send![s, UTF8String];
                if c.is_null() {
                    continue;
                }
                let text = std::ffi::CStr::from_ptr(c).to_string_lossy().into_owned();
                let conf: f32 = msg_send![best, confidence];
                // Normalised, origin bottom-left: turned to origin top-left here.
                let bb: NSRect = msg_send![obs, boundingBox];
                lines.push(super::Line {
                    text,
                    conf,
                    x: bb.origin.x,
                    y: 1.0 - bb.origin.y - bb.size.height,
                    w: bb.size.width,
                    h: bb.size.height,
                });
            }
        }
        let _: () = msg_send![req, release];
        let _: () = msg_send![handler, release];
        if ok != YES {
            return Err("recognition failed".into());
        }
        Ok(lines)
    }
}

/// System Settings at Privacy & Security › Screen Recording.
#[tauri::command]
pub async fn open_screen_recording_settings() -> Result<(), String> {
    #[cfg(target_os = "macos")]
    {
        let mut child = std::process::Command::new("open")
            .arg("x-apple.systempreferences:com.apple.preference.security?Privacy_ScreenCapture")
            .spawn()
            .map_err(|e| e.to_string())?;
        std::thread::spawn(move || {
            let _ = child.wait();
        });
    }
    Ok(())
}
