// Local (offline) speech-to-text via sherpa-onnx — the "Offline" engines in
// Settings > Voice. Curated registry: every model has a clear role, and each was
// benchmarked for Indonesian accuracy before being offered. Downloads stream from the
// models' public HuggingFace repos into
// <app-data>/speech-models/<id>/ with .part-then-rename so a killed download never
// half-installs.
use sherpa_onnx::{
    OfflineModelConfig, OfflineOmnilingualAsrCtcModelConfig, OfflineRecognizer,
    OfflineTransducerModelConfig, OfflineWhisperModelConfig,
};
use tauri::Manager;

enum ModelKind {
    /// Meta Omnilingual ASR (CTC): model.int8.onnx + tokens.txt
    OmnilingualCtc,
    /// NVIDIA NeMo transducer (Parakeet): encoder/decoder/joiner + tokens.txt
    NemoTransducer,
    /// OpenAI Whisper (turbo): encoder/decoder + tokens.txt; honors a language hint
    Whisper,
    /// Streaming Zipformer transducer, for LIVE dictation rather than one-shot transcription.
    /// Listed here so it reuses the download, progress, status and SHA-256 verification the
    /// other models already get; it is driven by stt_stream.rs, not by transcribe_local.
    StreamingTransducer,
    /// A small live model for one language (live_small.rs): the recogniser and a voice detector,
    /// both gzipped. Its first file is the recogniser.
    SmallLive { lang: &'static str },
}

/// One downloadable file of a model.
///
/// The URL is pinned to an immutable commit revision, not to `resolve/main`. `main` is a
/// moving reference on a THIRD PARTY's repository: whatever sat at that path the moment a
/// user pressed Download became whatever got loaded into the ONNX runtime. `sha256` is the
/// second half of that fix — a pinned revision cannot change, but a compromised CDN or a
/// tampered response still can, and this is checked before the file is put into place.
struct ModelFile {
    name: &'static str,
    url: &'static str,
    sha256: &'static str,
    /// Size estimate so the progress bar means something before Content-Length arrives.
    size_hint: u64,
}

/// Our own copy of every file below, for when the first source is down. It is made by the public
/// workflow models.yml, which looks inside each file first (scripts/check-models.py). The same
/// sha256 holds for both, so it does not matter to the app which of them answered.
const BACKUP: &str = "https://github.com/RobithYusuf/vibetranslate/releases/download/models-1";

impl ModelFile {
    /// Several models have a "tokens.txt"; the first half of the name tells them apart.
    fn backup_url(&self) -> String {
        format!("{BACKUP}/{}-{}", &self.sha256[..12], self.name)
    }
}

struct ModelSpec {
    id: &'static str,
    kind: ModelKind,
    files: &'static [ModelFile],
}

const MODELS: &[ModelSpec] = &[
    ModelSpec {
        id: "omnilingual-300m",
        kind: ModelKind::OmnilingualCtc,
        files: &[
            ModelFile {
                name: "model.int8.onnx",
                url: "https://huggingface.co/csukuangfj/sherpa-onnx-omnilingual-asr-1600-languages-300M-ctc-int8-2025-11-12/resolve/6abf1ece20cd2308bdb7d13cd78ec1c44fa4c094/model.int8.onnx?download=true",
                sha256: "e7c4e54ee4c4c47829cc6667d5d00ed8ea7bef1dcfeef0fce766f77752a2726c",
                size_hint: 365_000_000,
            },
            ModelFile {
                name: "tokens.txt",
                url: "https://huggingface.co/csukuangfj/sherpa-onnx-omnilingual-asr-1600-languages-300M-ctc-int8-2025-11-12/resolve/6abf1ece20cd2308bdb7d13cd78ec1c44fa4c094/tokens.txt?download=true",
                sha256: "a7a044c52cb29cbe8b0dc1953e92cefd4ca16b0ed968177b6beab21f9a7d0b31",
                size_hint: 90_000,
            },
        ],
    },
    ModelSpec {
        id: "whisper-turbo",
        kind: ModelKind::Whisper,
        files: &[
            ModelFile {
                name: "turbo-encoder.int8.onnx",
                url: "https://huggingface.co/csukuangfj/sherpa-onnx-whisper-turbo/resolve/2ca6ff69fc878651b770880507669577ac41c2ff/turbo-encoder.int8.onnx?download=true",
                sha256: "b02dcdf54f348741e93fe732b67d933c8dcb6735655f710640143081db38878b",
                size_hint: 675_000_000,
            },
            ModelFile {
                name: "turbo-decoder.int8.onnx",
                url: "https://huggingface.co/csukuangfj/sherpa-onnx-whisper-turbo/resolve/2ca6ff69fc878651b770880507669577ac41c2ff/turbo-decoder.int8.onnx?download=true",
                sha256: "20accd02388482eb3a46bd615631adfdc85e1eb2c7db9ea3f02a40ffe6b81547",
                size_hint: 361_000_000,
            },
            ModelFile {
                name: "turbo-tokens.txt",
                url: "https://huggingface.co/csukuangfj/sherpa-onnx-whisper-turbo/resolve/2ca6ff69fc878651b770880507669577ac41c2ff/turbo-tokens.txt?download=true",
                sha256: "b34b360dbb493e781e479794586d661700670d65564001f23024971d1f2fa126",
                size_hint: 800_000,
            },
        ],
    },
    ModelSpec {
        id: "parakeet-v3",
        kind: ModelKind::NemoTransducer,
        files: &[
            ModelFile {
                name: "encoder.int8.onnx",
                url: "https://huggingface.co/csukuangfj/sherpa-onnx-nemo-parakeet-tdt-0.6b-v3-int8/resolve/2bda32ec70b097a55adaa07d9a7173915b43cc78/encoder.int8.onnx?download=true",
                sha256: "acfc2b4456377e15d04f0243af540b7fe7c992f8d898d751cf134c3a55fd2247",
                size_hint: 652_000_000,
            },
            ModelFile {
                name: "decoder.int8.onnx",
                url: "https://huggingface.co/csukuangfj/sherpa-onnx-nemo-parakeet-tdt-0.6b-v3-int8/resolve/2bda32ec70b097a55adaa07d9a7173915b43cc78/decoder.int8.onnx?download=true",
                sha256: "179e50c43d1a9de79c8a24149a2f9bac6eb5981823f2a2ed88d655b24248db4e",
                size_hint: 12_000_000,
            },
            ModelFile {
                name: "joiner.int8.onnx",
                url: "https://huggingface.co/csukuangfj/sherpa-onnx-nemo-parakeet-tdt-0.6b-v3-int8/resolve/2bda32ec70b097a55adaa07d9a7173915b43cc78/joiner.int8.onnx?download=true",
                sha256: "3164c13fc2821009440d20fcb5fdc78bff28b4db2f8d0f0b329101719c0948b3",
                size_hint: 7_000_000,
            },
            ModelFile {
                name: "tokens.txt",
                url: "https://huggingface.co/csukuangfj/sherpa-onnx-nemo-parakeet-tdt-0.6b-v3-int8/resolve/2bda32ec70b097a55adaa07d9a7173915b43cc78/tokens.txt?download=true",
                sha256: "d58544679ea4bc6ac563d1f545eb7d474bd6cfa467f0a6e2c1dc1c7d37e3c35d",
                size_hint: 200_000,
            },
        ],
    },
    ModelSpec {
        id: "streaming-multi",
        kind: ModelKind::StreamingTransducer,
        files: &[
            ModelFile {
                name: "encoder-epoch-75-avg-11-chunk-16-left-128.int8.onnx",
                url: "https://huggingface.co/csukuangfj/sherpa-onnx-streaming-zipformer-ar_en_id_ja_ru_th_vi_zh-2025-02-10/resolve/c6726c1147387ad2a11148b33973135d92a55e6c/encoder-epoch-75-avg-11-chunk-16-left-128.int8.onnx?download=true",
                sha256: "f9001ed7a9e46d0294438c1a30cd7c72d1cc4bdd4e7880edbcda36f67081e32e",
                size_hint: 296_583_597,
            },
            ModelFile {
                name: "decoder-epoch-75-avg-11-chunk-16-left-128.onnx",
                url: "https://huggingface.co/csukuangfj/sherpa-onnx-streaming-zipformer-ar_en_id_ja_ru_th_vi_zh-2025-02-10/resolve/c6726c1147387ad2a11148b33973135d92a55e6c/decoder-epoch-75-avg-11-chunk-16-left-128.onnx?download=true",
                sha256: "7ebc63f34b21c8efb4a41a5a2eee7fe1448829ce0230ecc5369e67fc14d90d48",
                size_hint: 33_837_085,
            },
            ModelFile {
                name: "joiner-epoch-75-avg-11-chunk-16-left-128.int8.onnx",
                url: "https://huggingface.co/csukuangfj/sherpa-onnx-streaming-zipformer-ar_en_id_ja_ru_th_vi_zh-2025-02-10/resolve/c6726c1147387ad2a11148b33973135d92a55e6c/joiner-epoch-75-avg-11-chunk-16-left-128.int8.onnx?download=true",
                sha256: "db88e3172323551abaa99b91b18fb422a27ea4a834fd0db10389f9478816f917",
                size_hint: 8_257_421,
            },
            ModelFile {
                name: "tokens.txt",
                url: "https://huggingface.co/csukuangfj/sherpa-onnx-streaming-zipformer-ar_en_id_ja_ru_th_vi_zh-2025-02-10/resolve/c6726c1147387ad2a11148b33973135d92a55e6c/tokens.txt?download=true",
                sha256: "784f24950f6bcce1b0021035632dd60fd4617ecd8ca0581ab57d7b39d77ba5ab",
                size_hint: 195_244,
            },
        ],
    },
    ModelSpec {
        id: "live-id",
        kind: ModelKind::SmallLive { lang: "id" },
        files: &[
            ModelFile {
                name: "id-ms.tzf.gz",
                url: "https://huggingface.co/TelegramMessenger/TinyASR/resolve/66eb28e9aa05ea81270ea0d4d65a4e1676df85b7/models/id-ms.tzf.gz?download=true",
                sha256: "5f4dc3a9a59b4ffbac3dfcef3cbd487c1859cb3967f38c1400e7a85230ae7eac",
                size_hint: 31_307_736,
            },
            ModelFile {
                name: crate::live_small::VAD_FILE,
                url: "https://huggingface.co/TelegramMessenger/TinyASR/resolve/66eb28e9aa05ea81270ea0d4d65a4e1676df85b7/models/silero_vad.onnx.gz?download=true",
                sha256: "4f4fd094f7d05a852d037c5c190c91fd2c0b87047f4f788da63ad7322e7fbc13",
                size_hint: 1_936_861,
            },
        ],
    },
    ModelSpec {
        id: "live-en",
        kind: ModelKind::SmallLive { lang: "en" },
        files: &[
            ModelFile {
                name: "en-ru-uk.tzf.gz",
                url: "https://huggingface.co/TelegramMessenger/TinyASR/resolve/66eb28e9aa05ea81270ea0d4d65a4e1676df85b7/models/en-ru-uk.tzf.gz?download=true",
                sha256: "5215d4e6c90b9c119f1267862d83833ba5b6ea9c28c5df4ebefe4265e26f2f53",
                size_hint: 33_400_935,
            },
            ModelFile {
                name: crate::live_small::VAD_FILE,
                url: "https://huggingface.co/TelegramMessenger/TinyASR/resolve/66eb28e9aa05ea81270ea0d4d65a4e1676df85b7/models/silero_vad.onnx.gz?download=true",
                sha256: "4f4fd094f7d05a852d037c5c190c91fd2c0b87047f4f788da63ad7322e7fbc13",
                size_hint: 1_936_861,
            },
        ],
    },
];

fn spec_for(id: &str) -> Result<&'static ModelSpec, String> {
    MODELS
        .iter()
        .find(|m| m.id == id)
        .ok_or_else(|| format!("model tidak dikenal: {id}"))
}

/// The recogniser file and language of a small live model; None for the other models.
pub(crate) fn small_live(model_id: &str) -> Option<(&'static str, &'static str)> {
    match spec_for(model_id).ok()? {
        ModelSpec { kind: ModelKind::SmallLive { lang }, files, .. } => Some((files[0].name, lang)),
        _ => None,
    }
}

fn model_dir(app: &tauri::AppHandle, id: &str) -> Result<std::path::PathBuf, String> {
    Ok(app
        .path()
        .app_data_dir()
        .map_err(|e| e.to_string())?
        .join("speech-models")
        .join(id))
}

static DOWNLOADING: std::sync::atomic::AtomicBool = std::sync::atomic::AtomicBool::new(false);

#[derive(serde::Serialize, Clone)]
pub struct SttDownloadProgress {
    pub model: String,
    pub file: String,
    pub received: u64,
    pub total: u64,
    pub done: bool,
}

/// Is a local model fully installed?
#[tauri::command]
pub async fn stt_model_status(app: tauri::AppHandle, model_id: String) -> Result<bool, String> {
    let spec = spec_for(&model_id)?;
    let dir = model_dir(&app, spec.id)?;
    Ok(spec.files.iter().all(|f| dir.join(f.name).exists()))
}

/// Why a file did not arrive.
struct FetchError {
    kind: FetchErrorKind,
    message: String,
}

#[derive(Clone, Copy, PartialEq)]
enum FetchErrorKind {
    /// The server or the line stumbled: the same source may do better in a moment.
    Passing,
    /// This source does not have the file, or gives another one: no use asking it again.
    Refused,
    /// This computer cannot keep it (disk full, no access): no source helps.
    Here,
}

impl FetchError {
    fn passing(e: impl std::fmt::Display) -> Self {
        Self { kind: FetchErrorKind::Passing, message: e.to_string() }
    }
    fn refused(e: impl std::fmt::Display) -> Self {
        Self { kind: FetchErrorKind::Refused, message: e.to_string() }
    }
    fn here(e: impl std::fmt::Display) -> Self {
        Self { kind: FetchErrorKind::Here, message: e.to_string() }
    }
}

/// Fetch one file from `url` into `dir`, checked. `progress` hears how many bytes have come.
async fn fetch_file(
    client: &reqwest::Client,
    url: &str,
    spec_file: &ModelFile,
    dir: &std::path::Path,
    progress: &(dyn Fn(u64) + Sync),
) -> Result<(), FetchError> {
    use futures_util::StreamExt;

    let name = spec_file.name;
    let resp = client.get(url).send().await.map_err(FetchError::passing)?;
    let status = resp.status();
    if !status.is_success() {
        let message = format!("unduh {name}: HTTP {status}");
        let passing = status.is_server_error() || matches!(status.as_u16(), 408 | 429);
        return Err(if passing { FetchError::passing(message) } else { FetchError::refused(message) });
    }
    let part = dir.join(format!("{name}.part"));
    let mut file = std::fs::File::create(&part).map_err(FetchError::here)?;
    // Hashed while streaming: these files reach 675MB, so reading them a second time
    // just to check them would double the wait on a slow connection.
    let mut hasher = <sha2::Sha256 as sha2::Digest>::new();
    let mut received = 0;
    let mut stream = resp.bytes_stream();
    while let Some(chunk) = stream.next().await {
        let chunk = chunk.map_err(FetchError::passing)?;
        std::io::Write::write_all(&mut file, &chunk).map_err(FetchError::here)?;
        sha2::Digest::update(&mut hasher, &chunk);
        received += chunk.len() as u64;
        progress(received);
    }
    drop(file);
    // Verify BEFORE the file is put into place. A mismatch means the bytes are not the
    // reviewed model — the .part is deleted rather than left behind, so a retry starts
    // clean instead of resuming a file that is already wrong.
    let got = format!("{:x}", sha2::Digest::finalize(hasher));
    if got != spec_file.sha256 {
        let _ = std::fs::remove_file(&part);
        return Err(FetchError::refused(format!(
            "{name}: berkas tidak cocok dengan yang seharusnya (sha256 {} != {}) - unduhan dibatalkan",
            &got[..16],
            &spec_file.sha256[..16]
        )));
    }
    std::fs::rename(&part, dir.join(name)).map_err(FetchError::here)
}

/// The same from the first of `sources` that delivers, twice around. The server the models come
/// from stumbles now and then (half an hour of it on 2026-12-23), and that is no reason to send
/// somebody back to the button.
async fn fetch_patiently(
    client: &reqwest::Client,
    sources: &[&str],
    spec_file: &ModelFile,
    dir: &std::path::Path,
    progress: &(dyn Fn(u64) + Sync),
    pause: std::time::Duration,
) -> Result<(), String> {
    let mut sources = sources.to_vec();
    // What the first source said is what is told: the backup only repeats it, or is not there.
    let mut first = None;
    for round in 0..2 {
        if round > 0 && !sources.is_empty() {
            let _ = tauri::async_runtime::spawn_blocking(move || std::thread::sleep(pause)).await;
        }
        let mut i = 0;
        while i < sources.len() {
            let Err(e) = fetch_file(client, sources[i], spec_file, dir, progress).await else { return Ok(()) };
            match e.kind {
                FetchErrorKind::Here => return Err(e.message),
                FetchErrorKind::Refused => drop(sources.remove(i)),
                FetchErrorKind::Passing => i += 1,
            }
            first.get_or_insert(e.message);
        }
    }
    Err(first.unwrap_or_default())
}

/// Download a model's files (streamed; progress on `stt-download-progress`).
#[tauri::command]
pub async fn download_stt_model(app: tauri::AppHandle, model_id: String) -> Result<(), String> {
    use tauri::Emitter;

    let spec = spec_for(&model_id)?;
    if DOWNLOADING.swap(true, std::sync::atomic::Ordering::SeqCst) {
        return Err("download sudah berjalan".into());
    }
    let result: Result<(), String> = async {
        let dir = model_dir(&app, spec.id)?;
        std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
        // Timeouts per connect and per read (not total: a 675MB file on a slow line legitimately
        // takes a long time). With none, a connection that stalled mid-file (sleep/wake, Wi-Fi
        // change) waited forever, DOWNLOADING stayed set, and every retry answered "download
        // sudah berjalan" until the app was restarted.
        let client = reqwest::Client::builder()
            .connect_timeout(std::time::Duration::from_secs(20))
            .read_timeout(std::time::Duration::from_secs(45))
            .build()
            .map_err(|e| e.to_string())?;
        // grand-total progress across all files, so multi-file models (Parakeet) show ONE bar
        let grand_total: u64 = spec.files.iter().map(|f| f.size_hint).sum();
        let mut grand_received: u64 = 0;
        for spec_file in spec.files {
            let (name, est) = (spec_file.name, spec_file.size_hint);
            if dir.join(name).exists() {
                grand_received += est;
                continue;
            }
            let last_emit = std::sync::Mutex::new(std::time::Instant::now());
            let progress = |received: u64| {
                let Ok(mut last) = last_emit.lock() else { return };
                if last.elapsed().as_millis() <= 200 {
                    return;
                }
                *last = std::time::Instant::now();
                let _ = app.emit(
                    "stt-download-progress",
                    SttDownloadProgress {
                        model: spec.id.to_string(),
                        file: name.to_string(),
                        received: grand_received + received,
                        total: grand_total,
                        done: false,
                    },
                );
            };
            let backup = spec_file.backup_url();
            let pause = std::time::Duration::from_secs(3);
            fetch_patiently(&client, &[spec_file.url, &backup], spec_file, &dir, &progress, pause).await?;
            grand_received += est;
        }
        let _ = app.emit(
            "stt-download-progress",
            SttDownloadProgress {
                model: spec.id.to_string(),
                file: String::new(),
                received: grand_total,
                total: grand_total,
                done: true,
            },
        );
        Ok(())
    }
    .await;
    DOWNLOADING.store(false, std::sync::atomic::Ordering::SeqCst);
    result
}

/// Transcribe 16 kHz mono PCM16 audio (base64) with a local model.
/// Recognizer is created per call (prototype; a resident worker is the planned optimization).
#[tauri::command]
pub async fn transcribe_local(
    app: tauri::AppHandle,
    model_id: String,
    samples_b64: String,
    sample_rate: u32,
    language: Option<String>,
) -> Result<String, String> {
    let spec = spec_for(&model_id)?;
    let dir = model_dir(&app, spec.id)?;
    if !spec.files.iter().all(|f| dir.join(f.name).exists()) {
        return Err(format!("Model offline belum terpasang di {}", dir.display()));
    }

    if samples_b64.len() < 4 {
        return Err("audio kosong".into());
    }
    // The audio goes to the worker as it came, base64 PCM16: no decoded copy in this process.
    let req = serde_json::json!({
        "op": "offline",
        "model": spec.id,
        "dir": dir.to_string_lossy(),
        "language": language,
        "rate": sample_rate,
        "pcm": samples_b64,
    });
    tauri::async_runtime::spawn_blocking(move || offline_call(&req, DECODE_TIMEOUT))
        .await
        .map_err(|e| e.to_string())?
        .map(|v| v.get("text").and_then(|t| t.as_str()).unwrap_or("").to_string())
}

/// The recogniser key and config for an offline model, and whether it is Whisper. Used by
/// the worker process (speech_worker.rs), which loads and runs the model.
pub(crate) fn offline_setup(
    model_id: &str,
    dir: &std::path::Path,
    language: Option<&str>,
) -> Result<(String, OfflineModelConfig, bool), String> {
    let spec = spec_for(model_id)?;
    let config = offline_model_config(spec, dir, language)?;
    Ok((cache_key(spec, dir, language), config, matches!(spec.kind, ModelKind::Whisper)))
}

/// Decode one clip with a loaded offline recogniser. Runs in the worker process.
pub(crate) fn decode_offline(rec: &OfflineRecognizer, samples: &[f32], rate: usize, whisper: bool) -> String {
    // Whisper decodes at most ~30s per call: sherpa keeps the first 30 seconds and drops the
    // rest with only a log line, so a 45s dictation silently lost its last 15s. Decode it in
    // pieces, cut at pauses. The other engines take the whole clip in one pass.
    let pieces: Vec<&[f32]> = if whisper {
        split_at_pauses(samples, rate, WHISPER_MAX_SECS)
    } else {
        vec![samples]
    };
    let mut parts: Vec<String> = Vec::with_capacity(pieces.len());
    for piece in pieces {
        let stream = rec.create_stream();
        stream.accept_waveform(rate as i32, piece);
        rec.decode(&stream);
        let text = stream.get_result().map(|r| r.text).unwrap_or_default();
        let text = text.trim();
        if !text.is_empty() {
            parts.push(text.to_string());
        }
    }
    parts.join(" ")
}

/// The sherpa model config for an offline (one-shot) engine.
fn offline_model_config(
    spec: &ModelSpec,
    dir: &std::path::Path,
    language: Option<&str>,
) -> Result<OfflineModelConfig, String> {
    let p = |name: &str| dir.join(name).to_string_lossy().into_owned();
    Ok(match spec.kind {
        ModelKind::OmnilingualCtc => OfflineModelConfig {
            omnilingual: OfflineOmnilingualAsrCtcModelConfig {
                model: Some(p("model.int8.onnx")),
            },
            tokens: Some(p("tokens.txt")),
            num_threads: 4,
            ..Default::default()
        },
        ModelKind::Whisper => OfflineModelConfig {
            whisper: OfflineWhisperModelConfig {
                encoder: Some(p("turbo-encoder.int8.onnx")),
                decoder: Some(p("turbo-decoder.int8.onnx")),
                // '' / None = let Whisper auto-detect; the app passes its "From" language
                language: language.map(str::to_string).filter(|l| !l.is_empty() && l != "auto"),
                task: Some("transcribe".into()),
                ..Default::default()
            },
            tokens: Some(p("turbo-tokens.txt")),
            num_threads: 4,
            ..Default::default()
        },
        ModelKind::StreamingTransducer | ModelKind::SmallLive { .. } => {
            // Wrong entry point: this model is decoded incrementally by stt_stream.rs. Loading
            // it as an offline recogniser would fail deep inside sherpa with an unhelpful error.
            return Err("model ini untuk mode live, bukan transkripsi sekali jalan".into());
        }
        ModelKind::NemoTransducer => OfflineModelConfig {
            transducer: OfflineTransducerModelConfig {
                encoder: Some(p("encoder.int8.onnx")),
                decoder: Some(p("decoder.int8.onnx")),
                joiner: Some(p("joiner.int8.onnx")),
            },
            tokens: Some(p("tokens.txt")),
            model_type: Some("nemo_transducer".into()),
            num_threads: 4,
            ..Default::default()
        },
    })
}

// ---------------------------------------------------------------------------------------------
// The loaded recogniser is kept between dictations. Building one reads ~1 GB of Whisper weights
// (and sets up onnxruntime) from disk, and that was done on EVERY offline dictation, after the
// user had stopped talking. Now it is loaded once, ideally while they are still speaking
// (prewarm_stt), and dropped after a few idle minutes so the memory is not held all day.
//
// It lives in a worker process (speech_worker.rs), not in the app: freed inside the app, those
// pages stayed with the app (macOS's allocator keeps them), so "dropped" gave little back. The
// worker's exit gives back all of it.

struct OfflineWorker {
    worker: crate::speech_worker::Worker,
    last_used: std::time::Instant,
}

static OFFLINE: std::sync::Mutex<Option<OfflineWorker>> = std::sync::Mutex::new(None);
const RECOGNIZER_IDLE: std::time::Duration = std::time::Duration::from_secs(5 * 60);
/// Loading Whisper takes a few seconds and decoding a long clip on the CPU can take tens of
/// seconds, so these are generous. They only matter for a worker that hangs: it is then killed.
const LOAD_TIMEOUT: std::time::Duration = std::time::Duration::from_secs(120);
const DECODE_TIMEOUT: std::time::Duration = std::time::Duration::from_secs(300);

/// Only Whisper's config depends on the language, and "" and "auto" both mean auto-detect.
fn cache_key(spec: &ModelSpec, dir: &std::path::Path, language: Option<&str>) -> String {
    let lang = match spec.kind {
        ModelKind::Whisper => language.filter(|l| !l.is_empty() && *l != "auto").unwrap_or(""),
        _ => "",
    };
    format!("{}|{}|{lang}", spec.id, dir.display())
}

/// Send `req` to the offline worker, starting it first if none runs. Blocking: call from a
/// blocking thread. A failed call drops the worker, so the next one starts fresh.
fn offline_call(req: &serde_json::Value, timeout: std::time::Duration) -> Result<serde_json::Value, String> {
    let mut slot = OFFLINE.lock().unwrap_or_else(|e| e.into_inner());
    if slot.is_none() {
        let worker = crate::speech_worker::Worker::spawn()?;
        *slot = Some(OfflineWorker { worker, last_used: std::time::Instant::now() });
        start_idle_reaper();
    }
    let w = slot.as_mut().expect("started above");
    let t0 = std::time::Instant::now();
    let out = w.worker.call(req, timeout);
    w.last_used = std::time::Instant::now();
    match &out {
        Ok(_) if req.get("pcm").is_none() => crate::diag::log("stt", &format!(
            "offline model ready in {}ms ({}, own process)",
            t0.elapsed().as_millis(),
            req.get("model").and_then(|m| m.as_str()).unwrap_or("")
        )),
        Ok(_) => {}
        Err(e) => {
            crate::diag::log("stt", &format!("offline worker failed, dropped: {}", e.chars().take(80).collect::<String>()));
            *slot = None;
        }
    }
    out
}

/// One background thread for the app's lifetime: ends the offline worker once idle.
fn start_idle_reaper() {
    static STARTED: std::sync::Once = std::sync::Once::new();
    STARTED.call_once(|| {
        std::thread::spawn(|| loop {
            std::thread::sleep(std::time::Duration::from_secs(30));
            // try_lock: a decode in progress holds the lock and is, by definition, not idle.
            if let Ok(mut slot) = OFFLINE.try_lock() {
                if slot.as_ref().is_some_and(|w| w.last_used.elapsed() > RECOGNIZER_IDLE) {
                    *slot = None; // the worker exits and its memory goes back
                    crate::diag::log("stt", "offline model unloaded after idle (worker exited)");
                }
            }
        });
    });
}

/// Load the offline model while the user is still speaking, so the decode at the end does not
/// start with a load. Never fails the dictation: a missing model is reported by transcribe.
#[tauri::command]
pub async fn prewarm_stt(
    app: tauri::AppHandle,
    model_id: String,
    language: Option<String>,
) -> Result<(), String> {
    let spec = spec_for(&model_id)?;
    if matches!(spec.kind, ModelKind::StreamingTransducer | ModelKind::SmallLive { .. }) {
        return Ok(());
    }
    let dir = model_dir(&app, spec.id)?;
    if !spec.files.iter().all(|f| dir.join(f.name).exists()) {
        return Ok(());
    }
    offline_model_config(spec, &dir, language.as_deref())?; // report a bad config here
    let req = serde_json::json!({
        "op": "offline",
        "model": spec.id,
        "dir": dir.to_string_lossy(),
        "language": language,
    });
    tauri::async_runtime::spawn_blocking(move || offline_call(&req, LOAD_TIMEOUT))
        .await
        .map_err(|e| e.to_string())?
        .map(|_| ())
}


/// Longest piece handed to Whisper in one decode, leaving margin under its 30s window.
const WHISPER_MAX_SECS: usize = 28;

/// Split audio into pieces of at most `max_secs`, each cut at the quietest 30ms inside the last
/// 5 seconds of its window so a cut lands in a pause rather than through a word.
fn split_at_pauses(samples: &[f32], rate: usize, max_secs: usize) -> Vec<&[f32]> {
    let rate = rate.max(1);
    let max_len = max_secs * rate;
    let search = (5 * rate).min(max_len / 2);
    let frame = (rate * 30 / 1000).max(1);
    let mut out = Vec::new();
    let mut start = 0;
    while samples.len() - start > max_len {
        let window_end = start + max_len;
        let mut best_cut = window_end;
        let mut best_energy = f32::MAX;
        let mut pos = window_end - search;
        while pos + frame <= window_end {
            let energy: f32 = samples[pos..pos + frame].iter().map(|v| v * v).sum();
            if energy < best_energy {
                best_energy = energy;
                best_cut = pos + frame / 2;
            }
            pos += frame;
        }
        out.push(&samples[start..best_cut]);
        start = best_cut;
    }
    out.push(&samples[start..]);
    out
}

#[cfg(test)]
mod split_tests {
    use super::split_at_pauses;

    #[test]
    fn short_audio_is_one_piece() {
        let a = vec![0.1f32; 16000 * 10];
        assert_eq!(split_at_pauses(&a, 16000, 28).len(), 1);
    }

    #[test]
    fn long_audio_is_cut_at_the_pause_and_nothing_is_lost() {
        // 70s of "speech" with a silent gap at 26-27s and at 52-53s.
        let rate = 16000;
        let mut a = vec![0.5f32; rate * 70];
        for v in &mut a[rate * 26..rate * 27] { *v = 0.0; }
        for v in &mut a[rate * 52..rate * 53] { *v = 0.0; }
        let pieces = split_at_pauses(&a, rate, 28);
        assert_eq!(pieces.iter().map(|p| p.len()).sum::<usize>(), a.len());
        assert!(pieces.iter().all(|p| p.len() <= rate * 28));
        let first_cut = pieces[0].len();
        assert!(first_cut >= rate * 26 && first_cut <= rate * 27, "cut at {first_cut}");
    }
}

#[cfg(test)]
mod download_tests {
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
        for f in MODELS.iter().flat_map(|m| m.files) {
            let url = f.backup_url();
            let name = url.rsplit('/').next().unwrap().to_string();
            assert!(f.sha256.len() == 64 && name.chars().all(|c| c.is_ascii_alphanumeric() || "-._".contains(c)), "{name}");
            assert!(f.url.starts_with("https://huggingface.co/") && f.url.contains("/resolve/") && !f.url.contains("/resolve/main"));
            assert_eq!(names.entry(name).or_insert(f.sha256), &f.sha256);
        }
    }
}
