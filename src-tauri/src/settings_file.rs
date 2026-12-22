//! settings.json, kept recoverable.
//!
//! The store plugin writes the file in place and ignores one it cannot read. A power cut or a
//! full disk during a save therefore left half a file, the next start looked like a first run,
//! and the first change in Settings wrote the defaults over what was left: every shortcut,
//! language and correction gone. So each start keeps a copy of a good file, and puts it back
//! when the file turns out to be damaged. Runs before any page opens the store.

use serde_json::Value;
use std::path::Path;

pub fn keep_safe(dir: &Path) {
    let path = dir.join("settings.json");
    let backup = dir.join("settings.json.bak");
    // Not there = first run, or removed on purpose: nothing to do.
    let Ok(bytes) = std::fs::read(&path) else { return };
    match serde_json::from_slice::<Value>(&bytes) {
        Ok(mut v) if v.is_object() => {
            let Some(settings) = v.get_mut("settings").and_then(Value::as_object_mut) else { return };
            // Very old versions kept the API keys in here; they are moved to the system's key
            // store and must not live on in a copy.
            settings.remove("apiKeys");
            settings.remove("apiKey");
            if let Ok(copy) = serde_json::to_vec(&v) {
                write_whole(&backup, &copy);
            }
        }
        _ => {
            let _ = std::fs::rename(&path, dir.join("settings.json.damaged"));
            let restored = std::fs::read(&backup).map(|b| write_whole(&path, &b)).unwrap_or(false);
            crate::diag::log("app", &format!("settings file damaged, last good copy restored={restored}"));
        }
    }
}

/// Write beside, then rename: the file is always either the old one or the new one.
fn write_whole(path: &Path, bytes: &[u8]) -> bool {
    let tmp = path.with_extension("tmp");
    std::fs::write(&tmp, bytes).and_then(|_| std::fs::rename(&tmp, path)).is_ok()
}

#[cfg(test)]
mod tests {
    use super::keep_safe;

    fn dir(name: &str) -> std::path::PathBuf {
        let d = std::env::temp_dir().join(format!("vt-settings-{name}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&d);
        std::fs::create_dir_all(&d).unwrap();
        d
    }

    #[test]
    fn a_damaged_file_comes_back_as_the_last_good_one() {
        let d = dir("damaged");
        std::fs::write(d.join("settings.json"), r#"{"settings":{"shortcut":"F9","apiKeys":{"groq":"secret"}}}"#).unwrap();
        keep_safe(&d);
        let copy = std::fs::read_to_string(d.join("settings.json.bak")).unwrap();
        assert!(copy.contains("F9") && !copy.contains("secret"), "{copy}");
        for broken in [r#"{"settings":{"shortcut":"F"#, ""] {
            std::fs::write(d.join("settings.json"), broken).unwrap();
            keep_safe(&d);
            assert!(std::fs::read_to_string(d.join("settings.json")).unwrap().contains("F9"));
        }
        let _ = std::fs::remove_dir_all(&d);
    }

    #[test]
    fn a_first_run_stays_a_first_run() {
        let d = dir("first");
        keep_safe(&d);
        assert_eq!(std::fs::read_dir(&d).unwrap().count(), 0);
        let _ = std::fs::remove_dir_all(&d);
    }
}
