use super::*;
use std::io::{Read, Write};

/// A server on this computer that gives one answer after the other; how often it was asked.
fn server(answers: Vec<&'static str>) -> (&'static str, std::thread::JoinHandle<usize>) {
    let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
    let url = format!("http://{}/model.bin", listener.local_addr().unwrap());
    listener.set_nonblocking(true).unwrap();
    let count = std::thread::spawn(move || {
        let mut asked = 0;
        let quiet = std::time::Duration::from_millis(700);
        let mut last = std::time::Instant::now();
        while last.elapsed() < quiet {
            let Ok((mut c, _)) = listener.accept() else {
                std::thread::sleep(std::time::Duration::from_millis(5));
                continue;
            };
            c.set_nonblocking(false).unwrap();
            let _ = c.read(&mut [0u8; 2048]);
            c.write_all(answers[asked.min(answers.len() - 1)].as_bytes()).unwrap();
            asked += 1;
            last = std::time::Instant::now();
        }
        asked
    });
    (Box::leak(url.into_boxed_str()), count)
}

/// The outcome, how often the source and its backup were asked, and whether the file is there.
fn fetch(source: Vec<&'static str>, backup: Vec<&'static str>) -> (Result<(), String>, (usize, usize), bool) {
    let ((url, asked), (url2, asked2)) = (server(source), server(backup));
    let file = ModelFile { name: "model.bin", url, sha256: SUARA, size_hint: 5 };
    let dir = std::env::temp_dir().join(format!("vt-fetch-{}", url.rsplit(':').next().unwrap().replace('/', "-")));
    std::fs::create_dir_all(&dir).unwrap();
    let client = reqwest::Client::builder().no_proxy().build().unwrap();
    let pause = std::time::Duration::from_millis(10);
    let got = tauri::async_runtime::block_on(fetch_patiently(&client, &[url, url2], &file, &dir, &|_| {}, pause));
    let there = std::fs::read(dir.join("model.bin")).is_ok_and(|b| b == b"suara");
    let left = std::fs::read_dir(&dir).unwrap().count();
    assert!(there || left == 0 || got.is_err());
    let _ = std::fs::remove_dir_all(&dir);
    (got, (asked.join().unwrap(), asked2.join().unwrap()), there)
}

/// sha256 of "suara"
const SUARA: &str = "543a04a084af5d27b4991822b7f6c3a2d700f1ab86a2b656e5179d963c5b5fdd";
const GOOD: &str = "HTTP/1.1 200 OK\r\nContent-Length: 5\r\nConnection: close\r\n\r\nsuara";
const BUSY: &str = "HTTP/1.1 503 Service Unavailable\r\nContent-Length: 4\r\nConnection: close\r\n\r\nbusy";
const CUT_OFF: &str = "HTTP/1.1 200 OK\r\nContent-Length: 5\r\nConnection: close\r\n\r\nsu";
const GONE: &str = "HTTP/1.1 404 Not Found\r\nContent-Length: 4\r\nConnection: close\r\n\r\ngone";
const OTHER: &str = "HTTP/1.1 200 OK\r\nContent-Length: 5\r\nConnection: close\r\n\r\nsuarA";

#[test]
fn the_backup_is_left_alone_while_the_source_works() {
    assert_eq!(fetch(vec![GOOD], vec![GOOD]), (Ok(()), (1, 0), true));
}

#[test]
fn the_backup_steps_in_for_whatever_is_wrong_with_the_source() {
    for answer in [BUSY, CUT_OFF, GONE, OTHER] {
        assert_eq!(fetch(vec![answer], vec![GOOD]), (Ok(()), (1, 1), true));
    }
}

#[test]
fn a_stumble_is_tried_again_and_a_refusal_is_not() {
    assert_eq!(fetch(vec![BUSY, GOOD], vec![GONE]), (Ok(()), (2, 1), true));
    assert_eq!(fetch(vec![GONE], vec![CUT_OFF, GOOD]), (Ok(()), (1, 2), true));
}

#[test]
fn it_gives_up_and_tells_what_the_source_said() {
    let (got, asked, there) = fetch(vec![BUSY], vec![GONE]);
    assert!(got.unwrap_err().contains("503"));
    assert_eq!((asked, there), ((2, 1), false));
}

#[test]
fn a_file_that_is_not_the_expected_one_is_never_kept() {
    let (got, asked, there) = fetch(vec![OTHER], vec![OTHER]);
    assert!(got.unwrap_err().contains("tidak cocok"));
    assert_eq!((asked, there), ((1, 1), false));
}

/// Over the internet, so only by hand: cargo test the_real_backup -- --ignored
#[test]
#[ignore]
fn the_real_backup_delivers_when_the_source_is_dead() {
    let file = MODELS.iter().flat_map(|m| m.files).min_by_key(|f| f.size_hint).unwrap();
    let dir = std::env::temp_dir().join(format!("vt-backup-{}", std::process::id()));
    std::fs::create_dir_all(&dir).unwrap();
    let client = reqwest::Client::new();
    // Nothing listens on port 9 of this computer.
    let sources = ["http://127.0.0.1:9/model", &file.backup_url()];
    let pause = std::time::Duration::from_millis(10);
    let got = tauri::async_runtime::block_on(fetch_patiently(&client, &sources, file, &dir, &|_| {}, pause));
    let there = dir.join(file.name).exists();
    let _ = std::fs::remove_dir_all(&dir);
    assert_eq!((got, there), (Ok(()), true));
}

/// One backup name for one content, in letters a release keeps as they are.
#[test]
fn every_file_has_a_backup_name_of_its_own() {
    let mut names = std::collections::HashMap::new();
    for (kind, f) in MODELS.iter().flat_map(|m| m.files.iter().map(move |f| (&m.kind, f))) {
        let url = f.backup_url();
        let name = url.rsplit('/').next().unwrap().to_string();
        assert!(f.sha256.len() == 64 && name.chars().all(|c| c.is_ascii_alphanumeric() || "-._".contains(c)), "{name}");
        // From its makers only, and one fixed version: a commit there, one training run at
        // Mozilla, a numbered version of a font at Google.
        let from = |home: &str| f.url.strip_prefix(home).map(|rest| rest.split('/').collect::<Vec<_>>());
        let fixed = if matches!(kind, ModelKind::Translation) {
            from("https://storage.googleapis.com/moz-fx-translations-data--303e-prod-translations-data/models/")
                .is_some_and(|p| p.len() == 4 && p[1].len() > 20 && p[2] == "exported" && p[3] == f.name)
        } else if matches!(kind, ModelKind::Letters) {
            from("https://fonts.gstatic.com/s/").is_some_and(|p| p.len() == 3 && p[1].starts_with('v') && p[1][1..].parse::<u32>().is_ok())
        } else {
            from("https://huggingface.co/")
                .is_some_and(|p| p[2] == "resolve" && p[3].len() == 40 && p[3].chars().all(|c| c.is_ascii_hexdigit()))
        };
        assert!(fixed, "{}", f.url);
        assert_eq!(names.entry(name).or_insert(f.sha256), &f.sha256);
    }
}
