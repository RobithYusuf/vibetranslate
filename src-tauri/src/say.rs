//! Says a text with the voice of the app (Supertonic 3, stt.rs), the one that speaks the subtitles, for
//! the loudspeaker in the History. The page plays it. The voice has a process of its own, as in dub.rs,
//! which ends when nobody has listened for a while: it holds some 300 MB.
use std::sync::Mutex;
use std::time::{Duration, Instant};

use serde_json::json;

use crate::speech_worker::Worker;

const RESTS: Duration = Duration::from_secs(120);
/// Nobody waits for the next sentence of a film here: more rounds, a cleaner voice.
const STEPS: u32 = 8;
/// Where somebody waits for the sound: it begins a third sooner.
const QUICK_STEPS: u32 = 5;

struct Speaker {
    worker: Worker,
    used: Instant,
}
static SPEAKER: Mutex<Option<Speaker>> = Mutex::new(None);

fn speaker() -> std::sync::MutexGuard<'static, Option<Speaker>> {
    SPEAKER.lock().unwrap_or_else(|e| e.into_inner())
}

/// A WAV of `text`. `low`: the man; `speed`: 1 is a calm voice, 0.7 the slowest it can.
#[tauri::command]
pub async fn say_aloud(app: tauri::AppHandle, text: String, lang: String, low: bool, speed: f32, quick: Option<bool>) -> Result<tauri::ipc::Response, String> {
    let dir = crate::stt::installed_voice(&app)?;
    tauri::async_runtime::spawn_blocking(move || {
        let t = Instant::now();
        let mut slot = speaker();
        let mut there = match slot.take() {
            Some(s) => s,
            None => {
                let mut worker = Worker::spawn()?;
                worker.call(&json!({ "op": "voice", "dir": dir.to_string_lossy() }), Duration::from_secs(60))?;
                std::thread::spawn(rest);
                Speaker { worker, used: t }
            }
        };
        let voice = if low { crate::subtitles::MAN } else { crate::subtitles::WOMAN };
        let ask = json!({ "op": "say", "text": text, "lang": lang, "voice": voice, "speed": speed, "steps": if quick == Some(true) { QUICK_STEPS } else { STEPS } });
        // One that failed is not kept: the next time a new one starts.
        let made = there.worker.call(&ask, Duration::from_secs(60))?;
        there.used = Instant::now();
        *slot = Some(there);
        drop(slot);
        let rate = made["rate"].as_u64().ok_or("no rate")? as u32;
        let pcm = crate::speech_worker::pcm_from_b64(made["pcm"].as_str().unwrap_or(""))?;
        crate::diag::log("read", &format!("own voice {lang} chars={} made in {}ms", text.chars().count(), t.elapsed().as_millis()));
        Ok(tauri::ipc::Response::new(wav(&pcm, rate)))
    })
    .await
    .map_err(|e| e.to_string())?
}

/// Ends the process of the voice once it has been still for long enough.
fn rest() {
    loop {
        std::thread::sleep(RESTS / 4);
        let mut slot = speaker();
        if slot.as_ref().is_none_or(|s| s.used.elapsed() >= RESTS) {
            *slot = None;
            return;
        }
    }
}

fn wav(pcm: &[f32], rate: u32) -> Vec<u8> {
    let data = (pcm.len() * 2) as u32;
    let mut w = Vec::with_capacity(44 + data as usize);
    w.extend_from_slice(b"RIFF");
    w.extend_from_slice(&(36 + data).to_le_bytes());
    w.extend_from_slice(b"WAVEfmt ");
    w.extend_from_slice(&16u32.to_le_bytes());
    w.extend_from_slice(&1u16.to_le_bytes()); // PCM
    w.extend_from_slice(&1u16.to_le_bytes()); // mono
    w.extend_from_slice(&rate.to_le_bytes());
    w.extend_from_slice(&(rate * 2).to_le_bytes());
    w.extend_from_slice(&2u16.to_le_bytes());
    w.extend_from_slice(&16u16.to_le_bytes());
    w.extend_from_slice(b"data");
    w.extend_from_slice(&data.to_le_bytes());
    w.extend(pcm.iter().flat_map(|v| ((v.clamp(-1.0, 1.0) * 32767.0) as i16).to_le_bytes()));
    w
}

#[cfg(test)]
mod tests {
    #[test]
    fn a_wav_says_what_is_in_it() {
        let w = super::wav(&[0.0, 1.0, -2.0], 44100);
        assert_eq!((&w[..4], &w[8..12], w.len()), (&b"RIFF"[..], &b"WAVE"[..], 50));
        assert_eq!(u32::from_le_bytes(w[24..28].try_into().unwrap()), 44100);
        assert_eq!(u32::from_le_bytes(w[40..44].try_into().unwrap()), 6);
        assert_eq!(&w[44..], &[0, 0, 0xff, 0x7f, 0x01, 0x80]);
    }
}
