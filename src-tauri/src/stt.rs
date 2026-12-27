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
    SmallLive { langs: &'static [&'static str] },
    /// Tells which language is spoken (which_language.rs), gzipped.
    WhichLanguage,
    /// Mozilla's translation models (MPL-2.0), those of Firefox, for the subtitles: the model, its
    /// word list and its vocabulary, in this order. They run in the subtitle window.
    Translation,
    /// Noto Sans of one language (OFL-1.1), for translated PDFs: too large to come with the app.
    Letters,
    /// Reads aloud, in 31 languages with ten voices (Supertonic 3, OpenRAIL-M): the first five are
    /// women, the others men.
    Voice,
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
        kind: ModelKind::SmallLive { langs: &["id"] },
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
        kind: ModelKind::SmallLive { langs: &["en", "ru"] },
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
    ModelSpec {
        id: "live-ja",
        kind: ModelKind::SmallLive { langs: &["ja"] },
        files: &[
            ModelFile {
                name: "ja.tzf.gz",
                url: "https://huggingface.co/TelegramMessenger/TinyASR/resolve/7a22af6ecb5b28aab96afb92be6b528b079a4d7d/models/ja.tzf.gz?download=true",
                sha256: "a45ae9ceefd835f445129186d305162ee40a2c7603b2c8bd762e4a51cbb303d7",
                size_hint: 38_764_152,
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
        id: "live-ko",
        kind: ModelKind::SmallLive { langs: &["ko"] },
        files: &[
            ModelFile {
                name: "ko.tzf.gz",
                url: "https://huggingface.co/TelegramMessenger/TinyASR/resolve/7a22af6ecb5b28aab96afb92be6b528b079a4d7d/models/ko.tzf.gz?download=true",
                sha256: "90628502ceb88b0d06f7d47a0d01f2a2c5be7ff5df940050c8a58837396a24f0",
                size_hint: 37_771_646,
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
        id: "live-zh",
        kind: ModelKind::SmallLive { langs: &["zh"] },
        files: &[
            ModelFile {
                name: "zh.tzf.gz",
                url: "https://huggingface.co/TelegramMessenger/TinyASR/resolve/7a22af6ecb5b28aab96afb92be6b528b079a4d7d/models/zh.tzf.gz?download=true",
                sha256: "533cd1ccf30fc6f4e0308dfa81f80f0323bacc51a927c1850a24e7a8e176bb59",
                size_hint: 37_248_428,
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
        id: "live-es",
        kind: ModelKind::SmallLive { langs: &["es", "pt"] },
        files: &[
            ModelFile {
                name: "en-es-it-pt.tzf.gz",
                url: "https://huggingface.co/TelegramMessenger/TinyASR/resolve/7a22af6ecb5b28aab96afb92be6b528b079a4d7d/models/en-es-it-pt.tzf.gz?download=true",
                sha256: "7f2dcfcf16abd076769291aff538afa48ae08697c1ec69b90c7b9896f28b2e20",
                size_hint: 32_201_841,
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
        id: "live-fr",
        kind: ModelKind::SmallLive { langs: &["fr", "de"] },
        files: &[
            ModelFile {
                name: "fr-de.tzf.gz",
                url: "https://huggingface.co/TelegramMessenger/TinyASR/resolve/7a22af6ecb5b28aab96afb92be6b528b079a4d7d/models/fr-de.tzf.gz?download=true",
                sha256: "bad824503ae2250abab9004e36e863746e540209e01200a2294314e185a6b226",
                size_hint: 32_274_593,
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
        id: "live-ar",
        kind: ModelKind::SmallLive { langs: &["ar"] },
        files: &[
            ModelFile {
                name: "ar.tzf.gz",
                url: "https://huggingface.co/TelegramMessenger/TinyASR/resolve/7a22af6ecb5b28aab96afb92be6b528b079a4d7d/models/ar.tzf.gz?download=true",
                sha256: "ab77dcb6a17fd2b4b0d0ecf1534f6b1147ab28dbabcd6e5a4c4340bdd5eeb4e3",
                size_hint: 31_288_180,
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
        id: "which-language",
        kind: ModelKind::WhichLanguage,
        files: &[ModelFile {
            name: "tinylid.bin.gz",
            url: "https://huggingface.co/TelegramMessenger/TinyASR/resolve/7a22af6ecb5b28aab96afb92be6b528b079a4d7d/models/tinylid.bin.gz?download=true",
            sha256: "40237963d6012b31ac8a62a3efe887f0a1a1a07ed6dd99bf0b3e48b739029876",
            size_hint: 3_877_996,
        }],
    },
    ModelSpec {
        id: "mt-en-id",
        kind: ModelKind::Translation,
        files: &[
            ModelFile {
                name: "model.enid.intgemm.alphas.bin.gz",
                url: "https://storage.googleapis.com/moz-fx-translations-data--303e-prod-translations-data/models/en-id/spring-2024_bbjDBFoDTNGSUo2if3ET_A/exported/model.enid.intgemm.alphas.bin.gz",
                sha256: "08bf854041ee20e955c013f17d86ae562b29388304151071e176b579e78fb0be",
                size_hint: 12_503_257,
            },
            ModelFile {
                name: "lex.50.50.enid.s2t.bin.gz",
                url: "https://storage.googleapis.com/moz-fx-translations-data--303e-prod-translations-data/models/en-id/spring-2024_bbjDBFoDTNGSUo2if3ET_A/exported/lex.50.50.enid.s2t.bin.gz",
                sha256: "41853979c81022487542eceed4994078bd144c63fff84a421616f3cc8f3162c1",
                size_hint: 1_734_565,
            },
            ModelFile {
                name: "vocab.enid.spm.gz",
                url: "https://storage.googleapis.com/moz-fx-translations-data--303e-prod-translations-data/models/en-id/spring-2024_bbjDBFoDTNGSUo2if3ET_A/exported/vocab.enid.spm.gz",
                sha256: "49af04de6f0e3c21afcb274e7a6931c8f9efae38932e2671b692bf1b6f6d279b",
                size_hint: 379_806,
            },
        ],
    },
    ModelSpec {
        id: "mt-id-en",
        kind: ModelKind::Translation,
        files: &[
            ModelFile {
                name: "model.iden.intgemm.alphas.bin.gz",
                url: "https://storage.googleapis.com/moz-fx-translations-data--303e-prod-translations-data/models/id-en/spring-2024_Yl0wXq-iQE6G9PpA3AQfcg/exported/model.iden.intgemm.alphas.bin.gz",
                sha256: "625c237e7d1cdc12b0d9e2e666c0d3b674e13d50461268467aaa0b78c2cc5d93",
                size_hint: 13_010_657,
            },
            ModelFile {
                name: "lex.50.50.iden.s2t.bin.gz",
                url: "https://storage.googleapis.com/moz-fx-translations-data--303e-prod-translations-data/models/id-en/spring-2024_Yl0wXq-iQE6G9PpA3AQfcg/exported/lex.50.50.iden.s2t.bin.gz",
                sha256: "029091e65df311e17c7e5a199505372dc3892937046b918ac18695aede08e344",
                size_hint: 1_818_222,
            },
            ModelFile {
                name: "vocab.iden.spm.gz",
                url: "https://storage.googleapis.com/moz-fx-translations-data--303e-prod-translations-data/models/id-en/spring-2024_Yl0wXq-iQE6G9PpA3AQfcg/exported/vocab.iden.spm.gz",
                sha256: "74daf618f0c78d508fda867f30983e9e5679a4e21c4cd42f5dcd5e501448f48e",
                size_hint: 379_859,
            },
        ],
    },
    // The other languages of the app, for whole documents (services/localTranslator.ts): from and into
    // English, and through it into each other. Those with a script of their own have two vocabularies.
    ModelSpec {
        id: "mt-en-zh",
        kind: ModelKind::Translation,
        files: &[
            ModelFile {
                name: "model.enzh.intgemm.alphas.bin.gz",
                url: "https://storage.googleapis.com/moz-fx-translations-data--303e-prod-translations-data/models/en-zh/llmaat_finetune10M_qe8_f2_ByQcSxGXQRqGi-UTxYE43g/exported/model.enzh.intgemm.alphas.bin.gz",
                sha256: "7f255403b3bb2502f08ac4d5ca397a8a5a13f899d2f2e987a4934e089d241d16",
                size_hint: 33_375_922,
            },
            ModelFile {
                name: "lex.50.50.enzh.s2t.bin.gz",
                url: "https://storage.googleapis.com/moz-fx-translations-data--303e-prod-translations-data/models/en-zh/llmaat_finetune10M_qe8_f2_ByQcSxGXQRqGi-UTxYE43g/exported/lex.50.50.enzh.s2t.bin.gz",
                sha256: "806f75821c0b838f4a8f4afe5bab3db8289cb7e5187753ba04c3bceadd75687a",
                size_hint: 2_536_039,
            },
            ModelFile {
                name: "srcvocab.enzh.spm.gz",
                url: "https://storage.googleapis.com/moz-fx-translations-data--303e-prod-translations-data/models/en-zh/llmaat_finetune10M_qe8_f2_ByQcSxGXQRqGi-UTxYE43g/exported/srcvocab.enzh.spm.gz",
                sha256: "7846e3c236388390f4e5d321f8413d67f34c1bab5f066165eeb673bfd07607cc",
                size_hint: 407_784,
            },
            ModelFile {
                name: "trgvocab.enzh.spm.gz",
                url: "https://storage.googleapis.com/moz-fx-translations-data--303e-prod-translations-data/models/en-zh/llmaat_finetune10M_qe8_f2_ByQcSxGXQRqGi-UTxYE43g/exported/trgvocab.enzh.spm.gz",
                sha256: "4d641ce165b1f8478ee2ffb5149d2d46fab3779dc8fa1e9b97f9af1d2206c091",
                size_hint: 425_748,
            },
        ],
    },
    ModelSpec {
        id: "mt-zh-en",
        kind: ModelKind::Translation,
        files: &[
            ModelFile {
                name: "model.zhen.intgemm.alphas.bin.gz",
                url: "https://storage.googleapis.com/moz-fx-translations-data--303e-prod-translations-data/models/zh-en/cjk_icu_base_LQeOIbF7Sbq3XA8lsRPotw/exported/model.zhen.intgemm.alphas.bin.gz",
                sha256: "820f50dc36b1e25c97208fff0470bae7fda62bd6f371c4c4bf94947a9de58497",
                size_hint: 44_369_188,
            },
            ModelFile {
                name: "lex.50.50.zhen.s2t.bin.gz",
                url: "https://storage.googleapis.com/moz-fx-translations-data--303e-prod-translations-data/models/zh-en/cjk_icu_base_LQeOIbF7Sbq3XA8lsRPotw/exported/lex.50.50.zhen.s2t.bin.gz",
                sha256: "b1bef5f75f5068877afdb2db0eeb670129165976bfa2af4889928f59c264b7b9",
                size_hint: 4_824_122,
            },
            ModelFile {
                name: "vocab.zhen.spm.gz",
                url: "https://storage.googleapis.com/moz-fx-translations-data--303e-prod-translations-data/models/zh-en/cjk_icu_base_LQeOIbF7Sbq3XA8lsRPotw/exported/vocab.zhen.spm.gz",
                sha256: "fd0cc08ddcbe480e3be06e6a86cb8aaf75f946263a5d9fc7d2773a197990cfb2",
                size_hint: 738_862,
            },
        ],
    },
    ModelSpec {
        id: "mt-en-ja",
        kind: ModelKind::Translation,
        files: &[
            ModelFile {
                name: "model.enja.intgemm.alphas.bin.gz",
                url: "https://storage.googleapis.com/moz-fx-translations-data--303e-prod-translations-data/models/en-ja/llmaat_finetune10M_qe8_f2_ApiGGQIwTKuF9i_k3n9Q2Q/exported/model.enja.intgemm.alphas.bin.gz",
                sha256: "99fc8fc120189930beadacb2eef4b049d0794ac6132d1266340e457c95730368",
                size_hint: 33_052_218,
            },
            ModelFile {
                name: "lex.50.50.enja.s2t.bin.gz",
                url: "https://storage.googleapis.com/moz-fx-translations-data--303e-prod-translations-data/models/en-ja/llmaat_finetune10M_qe8_f2_ApiGGQIwTKuF9i_k3n9Q2Q/exported/lex.50.50.enja.s2t.bin.gz",
                sha256: "7966382f7a9ba15993c67721526921d8901caa0f8add56eff04e4bb327d57c11",
                size_hint: 2_341_409,
            },
            ModelFile {
                name: "srcvocab.enja.spm.gz",
                url: "https://storage.googleapis.com/moz-fx-translations-data--303e-prod-translations-data/models/en-ja/llmaat_finetune10M_qe8_f2_ApiGGQIwTKuF9i_k3n9Q2Q/exported/srcvocab.enja.spm.gz",
                sha256: "12d8ffc83fc0bb61494d95701f6a298bbad5c999a043d4a48a1c1bd61e092167",
                size_hint: 404_352,
            },
            ModelFile {
                name: "trgvocab.enja.spm.gz",
                url: "https://storage.googleapis.com/moz-fx-translations-data--303e-prod-translations-data/models/en-ja/llmaat_finetune10M_qe8_f2_ApiGGQIwTKuF9i_k3n9Q2Q/exported/trgvocab.enja.spm.gz",
                sha256: "be7fec234b5fc94616276ee6cca69f3a8cbfa6762fdf278dfc6b11eaf669cc48",
                size_hint: 431_278,
            },
        ],
    },
    ModelSpec {
        id: "mt-ja-en",
        kind: ModelKind::Translation,
        files: &[
            ModelFile {
                name: "model.jaen.intgemm.alphas.bin.gz",
                url: "https://storage.googleapis.com/moz-fx-translations-data--303e-prod-translations-data/models/ja-en/cjk_icu_base_U4VUAW3STh-bF0Sr-dX69g/exported/model.jaen.intgemm.alphas.bin.gz",
                sha256: "483c9ad18e85fd0a8ccb15b305daf7929ee939abd606fdb55a4cacfa89a5be1f",
                size_hint: 43_084_737,
            },
            ModelFile {
                name: "lex.50.50.jaen.s2t.bin.gz",
                url: "https://storage.googleapis.com/moz-fx-translations-data--303e-prod-translations-data/models/ja-en/cjk_icu_base_U4VUAW3STh-bF0Sr-dX69g/exported/lex.50.50.jaen.s2t.bin.gz",
                sha256: "266617374a94add490a115f0594c0df18bbb696c94a056b396ddc53e5393dc7b",
                size_hint: 4_819_431,
            },
            ModelFile {
                name: "vocab.jaen.spm.gz",
                url: "https://storage.googleapis.com/moz-fx-translations-data--303e-prod-translations-data/models/ja-en/cjk_icu_base_U4VUAW3STh-bF0Sr-dX69g/exported/vocab.jaen.spm.gz",
                sha256: "339c8df4205f81e6a192ef2f7d1bbea928c183a2b07878723df895cf23daedac",
                size_hint: 746_616,
            },
        ],
    },
    ModelSpec {
        id: "mt-en-ko",
        kind: ModelKind::Translation,
        files: &[
            ModelFile {
                name: "model.enko.intgemm.alphas.bin.gz",
                url: "https://storage.googleapis.com/moz-fx-translations-data--303e-prod-translations-data/models/en-ko/cjk_hplt2_Fzrv_XPwTs6KVNkktUeuOA/exported/model.enko.intgemm.alphas.bin.gz",
                sha256: "582f6dfeb263b3131f59e76155ce625d7147ae7961c271e2df7512a205268318",
                size_hint: 45_488_445,
            },
            ModelFile {
                name: "lex.50.50.enko.s2t.bin.gz",
                url: "https://storage.googleapis.com/moz-fx-translations-data--303e-prod-translations-data/models/en-ko/cjk_hplt2_Fzrv_XPwTs6KVNkktUeuOA/exported/lex.50.50.enko.s2t.bin.gz",
                sha256: "edba23122463a94c4c6038ac6ac78ec3ae3655d73c717bc14a92b7a3a285cbe6",
                size_hint: 3_697_379,
            },
            ModelFile {
                name: "vocab.enko.spm.gz",
                url: "https://storage.googleapis.com/moz-fx-translations-data--303e-prod-translations-data/models/en-ko/cjk_hplt2_Fzrv_XPwTs6KVNkktUeuOA/exported/vocab.enko.spm.gz",
                sha256: "898aaf7e3cb7a2c93f8cb7905f878b87624b1a00ab183f4338e5aa2ff793f203",
                size_hint: 706_904,
            },
        ],
    },
    ModelSpec {
        id: "mt-ko-en",
        kind: ModelKind::Translation,
        files: &[
            ModelFile {
                name: "model.koen.intgemm.alphas.bin.gz",
                url: "https://storage.googleapis.com/moz-fx-translations-data--303e-prod-translations-data/models/ko-en/cjk_icu_base_BnKgBdd0Rzq87oUYN3L9-A/exported/model.koen.intgemm.alphas.bin.gz",
                sha256: "ef93436a9acfcb21945379a08ca876b1a3bfa90d03d1040c28b3b03bf701a5bd",
                size_hint: 43_140_465,
            },
            ModelFile {
                name: "lex.50.50.koen.s2t.bin.gz",
                url: "https://storage.googleapis.com/moz-fx-translations-data--303e-prod-translations-data/models/ko-en/cjk_icu_base_BnKgBdd0Rzq87oUYN3L9-A/exported/lex.50.50.koen.s2t.bin.gz",
                sha256: "18b4ecaf51d3aaaf96468d3132f27b4fd93e14b61ea2dc1450142533855ae0e8",
                size_hint: 4_380_580,
            },
            ModelFile {
                name: "vocab.koen.spm.gz",
                url: "https://storage.googleapis.com/moz-fx-translations-data--303e-prod-translations-data/models/ko-en/cjk_icu_base_BnKgBdd0Rzq87oUYN3L9-A/exported/vocab.koen.spm.gz",
                sha256: "8b2222617bf1dff2f129dbd5f609e8576c3a57f6ea952111dfb2a6f2da848dd6",
                size_hint: 706_864,
            },
        ],
    },
    ModelSpec {
        id: "mt-en-es",
        kind: ModelKind::Translation,
        files: &[
            ModelFile {
                name: "model.enes.intgemm.alphas.bin.gz",
                url: "https://storage.googleapis.com/moz-fx-translations-data--303e-prod-translations-data/models/en-es/retrain_hr_fix_names_CUAEXUHoQum_cFqh-ZAryw/exported/model.enes.intgemm.alphas.bin.gz",
                sha256: "fe4025fde24a4d5f80533cfb7acd53d0eb7f194dfc2d8f427f0d4563cfb6ac06",
                size_hint: 22_698_792,
            },
            ModelFile {
                name: "lex.50.50.enes.s2t.bin.gz",
                url: "https://storage.googleapis.com/moz-fx-translations-data--303e-prod-translations-data/models/en-es/retrain_hr_fix_names_CUAEXUHoQum_cFqh-ZAryw/exported/lex.50.50.enes.s2t.bin.gz",
                sha256: "37a067966f28ff0ba430fddb7412bc5b07afa2cd2fd5a46d9ad74045a1a06380",
                size_hint: 2_265_250,
            },
            ModelFile {
                name: "vocab.enes.spm.gz",
                url: "https://storage.googleapis.com/moz-fx-translations-data--303e-prod-translations-data/models/en-es/retrain_hr_fix_names_CUAEXUHoQum_cFqh-ZAryw/exported/vocab.enes.spm.gz",
                sha256: "ae2760c04bc6eb5362b16e5c2f145c376bb04bac421c33ba3c0766805e6f03b3",
                size_hint: 409_312,
            },
        ],
    },
    ModelSpec {
        id: "mt-es-en",
        kind: ModelKind::Translation,
        files: &[
            ModelFile {
                name: "model.esen.intgemm.alphas.bin.gz",
                url: "https://storage.googleapis.com/moz-fx-translations-data--303e-prod-translations-data/models/es-en/retrain_hr_HbNjJ60BTwmVTbhfFxuduA/exported/model.esen.intgemm.alphas.bin.gz",
                sha256: "54247f1e057180bca1d404dfd5c12836f65bc96cef7af98e59e55acb8bd093b1",
                size_hint: 23_288_494,
            },
            ModelFile {
                name: "lex.50.50.esen.s2t.bin.gz",
                url: "https://storage.googleapis.com/moz-fx-translations-data--303e-prod-translations-data/models/es-en/retrain_hr_HbNjJ60BTwmVTbhfFxuduA/exported/lex.50.50.esen.s2t.bin.gz",
                sha256: "3d7856bfa3b12804bdc80f12fd828fd9062c462113ab73fbf87c5c3b68420813",
                size_hint: 2_543_246,
            },
            ModelFile {
                name: "vocab.esen.spm.gz",
                url: "https://storage.googleapis.com/moz-fx-translations-data--303e-prod-translations-data/models/es-en/retrain_hr_HbNjJ60BTwmVTbhfFxuduA/exported/vocab.esen.spm.gz",
                sha256: "1658b529b8858cf2e1e8cef2c4e2d69654d77b5f714ac52205864b336dfeb3ee",
                size_hint: 409_312,
            },
        ],
    },
    ModelSpec {
        id: "mt-en-fr",
        kind: ModelKind::Translation,
        files: &[
            ModelFile {
                name: "model.enfr.intgemm.alphas.bin.gz",
                url: "https://storage.googleapis.com/moz-fx-translations-data--303e-prod-translations-data/models/en-fr/retrain_hr_NLIxDbE1TBGyOTI-zwZagw/exported/model.enfr.intgemm.alphas.bin.gz",
                sha256: "22cdaf3dc9a1da6e5818b5576737182467f3cd97e6fd6f94e4273eb7b56d1e3f",
                size_hint: 23_045_432,
            },
            ModelFile {
                name: "lex.50.50.enfr.s2t.bin.gz",
                url: "https://storage.googleapis.com/moz-fx-translations-data--303e-prod-translations-data/models/en-fr/retrain_hr_NLIxDbE1TBGyOTI-zwZagw/exported/lex.50.50.enfr.s2t.bin.gz",
                sha256: "055987f0b585b61c4914fb4469e2392fda0b25d3f7784275974f920e7b631997",
                size_hint: 2_297_334,
            },
            ModelFile {
                name: "vocab.enfr.spm.gz",
                url: "https://storage.googleapis.com/moz-fx-translations-data--303e-prod-translations-data/models/en-fr/retrain_hr_NLIxDbE1TBGyOTI-zwZagw/exported/vocab.enfr.spm.gz",
                sha256: "5dcadaad8191fb4eb7677bce07098a20221dec95976a4db796f3a17cc82b4541",
                size_hint: 409_706,
            },
        ],
    },
    ModelSpec {
        id: "mt-fr-en",
        kind: ModelKind::Translation,
        files: &[
            ModelFile {
                name: "model.fren.intgemm.alphas.bin.gz",
                url: "https://storage.googleapis.com/moz-fx-translations-data--303e-prod-translations-data/models/fr-en/retrain_hr_EFgIftH_RrCyzl5gjemVNg/exported/model.fren.intgemm.alphas.bin.gz",
                sha256: "06b1eeedd3944260d00a393d12ec7192490c5b7c930b97212faf4d5f5c90a2ee",
                size_hint: 23_175_075,
            },
            ModelFile {
                name: "lex.50.50.fren.s2t.bin.gz",
                url: "https://storage.googleapis.com/moz-fx-translations-data--303e-prod-translations-data/models/fr-en/retrain_hr_EFgIftH_RrCyzl5gjemVNg/exported/lex.50.50.fren.s2t.bin.gz",
                sha256: "395aa7767220e1bcfc085f2b2787ff98005d0075e55451f1e0832885e3d9642a",
                size_hint: 2_649_934,
            },
            ModelFile {
                name: "vocab.fren.spm.gz",
                url: "https://storage.googleapis.com/moz-fx-translations-data--303e-prod-translations-data/models/fr-en/retrain_hr_EFgIftH_RrCyzl5gjemVNg/exported/vocab.fren.spm.gz",
                sha256: "8d15b219ffd32327b4cabf0d94a05a4fecb8923a4f386badbcbe5e86ede453a7",
                size_hint: 409_706,
            },
        ],
    },
    ModelSpec {
        id: "mt-en-de",
        kind: ModelKind::Translation,
        files: &[
            ModelFile {
                name: "model.ende.intgemm.alphas.bin.gz",
                url: "https://storage.googleapis.com/moz-fx-translations-data--303e-prod-translations-data/models/en-de/retrain_hr_fix_names_SCgGhxUPQ2WAECHLRtzrMg/exported/model.ende.intgemm.alphas.bin.gz",
                sha256: "e3a74458faba3ab2752ed8355c5e3979f13395279c8fc1bd3f54a3c2316e4975",
                size_hint: 22_992_073,
            },
            ModelFile {
                name: "lex.50.50.ende.s2t.bin.gz",
                url: "https://storage.googleapis.com/moz-fx-translations-data--303e-prod-translations-data/models/en-de/retrain_hr_fix_names_SCgGhxUPQ2WAECHLRtzrMg/exported/lex.50.50.ende.s2t.bin.gz",
                sha256: "0370d79cda6fed5dfa8f9b2a0009459bd2766893825bb5b8b5114169d18da6c4",
                size_hint: 2_314_750,
            },
            ModelFile {
                name: "vocab.ende.spm.gz",
                url: "https://storage.googleapis.com/moz-fx-translations-data--303e-prod-translations-data/models/en-de/retrain_hr_fix_names_SCgGhxUPQ2WAECHLRtzrMg/exported/vocab.ende.spm.gz",
                sha256: "3b2ddbfac73f994f151a8994447d6b3d41ab0d3435da56f79c233f34d03e45c2",
                size_hint: 413_879,
            },
        ],
    },
    ModelSpec {
        id: "mt-de-en",
        kind: ModelKind::Translation,
        files: &[
            ModelFile {
                name: "model.deen.intgemm.alphas.bin.gz",
                url: "https://storage.googleapis.com/moz-fx-translations-data--303e-prod-translations-data/models/de-en/retrain_hr2_WZOW24i4QJmIib61LeHfwg/exported/model.deen.intgemm.alphas.bin.gz",
                sha256: "38b245bcfc23f6d61fd98a187436ea1320a38f41896df411b103df3e83f51681",
                size_hint: 22_403_755,
            },
            ModelFile {
                name: "lex.50.50.deen.s2t.bin.gz",
                url: "https://storage.googleapis.com/moz-fx-translations-data--303e-prod-translations-data/models/de-en/retrain_hr2_WZOW24i4QJmIib61LeHfwg/exported/lex.50.50.deen.s2t.bin.gz",
                sha256: "231e9caf62e0e867775d5f4c1f4cfae21e37c70d9bf2bd628fa468aeeb2ba869",
                size_hint: 2_626_658,
            },
            ModelFile {
                name: "vocab.deen.spm.gz",
                url: "https://storage.googleapis.com/moz-fx-translations-data--303e-prod-translations-data/models/de-en/retrain_hr2_WZOW24i4QJmIib61LeHfwg/exported/vocab.deen.spm.gz",
                sha256: "88dcd7fdbf20dc60837ce837244d0d55b20f7079f2cbd2ba8e63530632028310",
                size_hint: 413_879,
            },
        ],
    },
    ModelSpec {
        id: "mt-en-ru",
        kind: ModelKind::Translation,
        files: &[
            ModelFile {
                name: "model.enru.intgemm.alphas.bin.gz",
                url: "https://storage.googleapis.com/moz-fx-translations-data--303e-prod-translations-data/models/en-ru/student_base_AYqN3ysXRp2EGkEqeaA5Rg/exported/model.enru.intgemm.alphas.bin.gz",
                sha256: "3c6e3ffd275c96a220ae28ddb55b8c2b86b44ffecc1eeb6c8195c1536de4ac74",
                size_hint: 30_698_731,
            },
            ModelFile {
                name: "lex.50.50.enru.s2t.bin.gz",
                url: "https://storage.googleapis.com/moz-fx-translations-data--303e-prod-translations-data/models/en-ru/student_base_AYqN3ysXRp2EGkEqeaA5Rg/exported/lex.50.50.enru.s2t.bin.gz",
                sha256: "6f00f5d955b8b259cb4a78e5badf0958e5fef3ce153fd77a6dea0324518bb1b8",
                size_hint: 1_348_215,
            },
            ModelFile {
                name: "vocab.enru.spm.gz",
                url: "https://storage.googleapis.com/moz-fx-translations-data--303e-prod-translations-data/models/en-ru/student_base_AYqN3ysXRp2EGkEqeaA5Rg/exported/vocab.enru.spm.gz",
                sha256: "07ed9055319f2adc50a16bc7e636fe1547ab745eb986e40b6384956dc1fc6cfd",
                size_hint: 419_005,
            },
        ],
    },
    ModelSpec {
        id: "mt-ru-en",
        kind: ModelKind::Translation,
        files: &[
            ModelFile {
                name: "model.ruen.intgemm.alphas.bin.gz",
                url: "https://storage.googleapis.com/moz-fx-translations-data--303e-prod-translations-data/models/ru-en/next26_RSpwfHrcSUC_rKTnhOEXzw/exported/model.ruen.intgemm.alphas.bin.gz",
                sha256: "1dc70ffc7dce84d46ad13b8c1908c46f0dfbf4e2ed1daaffb8b8b04315e00aa3",
                size_hint: 22_805_722,
            },
            ModelFile {
                name: "lex.50.50.ruen.s2t.bin.gz",
                url: "https://storage.googleapis.com/moz-fx-translations-data--303e-prod-translations-data/models/ru-en/next26_RSpwfHrcSUC_rKTnhOEXzw/exported/lex.50.50.ruen.s2t.bin.gz",
                sha256: "012674431e3a248e5f647e88e254331eca37f661960ea82ceb93dab78850ccd8",
                size_hint: 2_139_703,
            },
            ModelFile {
                name: "vocab.ruen.spm.gz",
                url: "https://storage.googleapis.com/moz-fx-translations-data--303e-prod-translations-data/models/ru-en/next26_RSpwfHrcSUC_rKTnhOEXzw/exported/vocab.ruen.spm.gz",
                sha256: "20f7d8032b12a7c1bba99784fca60ccf1d49e782f3cad8791e8cf0c2063b334c",
                size_hint: 441_622,
            },
        ],
    },
    ModelSpec {
        id: "mt-en-ar",
        kind: ModelKind::Translation,
        files: &[
            ModelFile {
                name: "model.enar.intgemm.alphas.bin.gz",
                url: "https://storage.googleapis.com/moz-fx-translations-data--303e-prod-translations-data/models/en-ar/retrain_base-memory_G3CmhwG_TZext3cys-udHg/exported/model.enar.intgemm.alphas.bin.gz",
                sha256: "88e85e33403cda6b1a529f32dc30c0977a4234285d6f8340e0d630da21b176e5",
                size_hint: 22_857_819,
            },
            ModelFile {
                name: "lex.50.50.enar.s2t.bin.gz",
                url: "https://storage.googleapis.com/moz-fx-translations-data--303e-prod-translations-data/models/en-ar/retrain_base-memory_G3CmhwG_TZext3cys-udHg/exported/lex.50.50.enar.s2t.bin.gz",
                sha256: "b7466406d7f5e0c493bc65dc7de221aa3e6cd7f95c6fc7dd1e73759520c937ac",
                size_hint: 1_639_219,
            },
            ModelFile {
                name: "vocab.enar.spm.gz",
                url: "https://storage.googleapis.com/moz-fx-translations-data--303e-prod-translations-data/models/en-ar/retrain_base-memory_G3CmhwG_TZext3cys-udHg/exported/vocab.enar.spm.gz",
                sha256: "3a4b9e81c0f73ef8ed02c254b3ae99d64f8265afa54a6b838a0870bb4f9d0369",
                size_hint: 418_930,
            },
        ],
    },
    ModelSpec {
        id: "mt-ar-en",
        kind: ModelKind::Translation,
        files: &[
            ModelFile {
                name: "model.aren.intgemm.alphas.bin.gz",
                url: "https://storage.googleapis.com/moz-fx-translations-data--303e-prod-translations-data/models/ar-en/retrain_base-memory_X9fDxFreTOCslPKzb1CXTg/exported/model.aren.intgemm.alphas.bin.gz",
                sha256: "31e032a402a8463a1e19c8e355529f73c0732926b22b1eadc8bade39ecc23a80",
                size_hint: 23_224_456,
            },
            ModelFile {
                name: "lex.50.50.aren.s2t.bin.gz",
                url: "https://storage.googleapis.com/moz-fx-translations-data--303e-prod-translations-data/models/ar-en/retrain_base-memory_X9fDxFreTOCslPKzb1CXTg/exported/lex.50.50.aren.s2t.bin.gz",
                sha256: "59335a02934f19f5e9bf171de9db8b73b5e95a69dce03a7d2fe6e9e43e3f849e",
                size_hint: 2_259_861,
            },
            ModelFile {
                name: "vocab.aren.spm.gz",
                url: "https://storage.googleapis.com/moz-fx-translations-data--303e-prod-translations-data/models/ar-en/retrain_base-memory_X9fDxFreTOCslPKzb1CXTg/exported/vocab.aren.spm.gz",
                sha256: "c379c52857c2f0886ae52a255ac770e5992524782ee20bb0966deca079e9595f",
                size_hint: 416_700,
            },
        ],
    },
    ModelSpec {
        id: "mt-en-pt",
        kind: ModelKind::Translation,
        files: &[
            ModelFile {
                name: "model.enpt.intgemm.alphas.bin.gz",
                url: "https://storage.googleapis.com/moz-fx-translations-data--303e-prod-translations-data/models/en-pt/retrain_hr_fix_names_Vnb0RUXTTd67hR-oLHM3eg/exported/model.enpt.intgemm.alphas.bin.gz",
                sha256: "afb5ae08a2e40b622cd191584cca1df00721fea43de85cec74191fc180370f08",
                size_hint: 23_340_019,
            },
            ModelFile {
                name: "lex.50.50.enpt.s2t.bin.gz",
                url: "https://storage.googleapis.com/moz-fx-translations-data--303e-prod-translations-data/models/en-pt/retrain_hr_fix_names_Vnb0RUXTTd67hR-oLHM3eg/exported/lex.50.50.enpt.s2t.bin.gz",
                sha256: "265cff4ca31d3fc95628181de98cf668868b44903d69680284dc456aa4191545",
                size_hint: 2_117_608,
            },
            ModelFile {
                name: "vocab.enpt.spm.gz",
                url: "https://storage.googleapis.com/moz-fx-translations-data--303e-prod-translations-data/models/en-pt/retrain_hr_fix_names_Vnb0RUXTTd67hR-oLHM3eg/exported/vocab.enpt.spm.gz",
                sha256: "c2fbaf26f10563c77fa95cca465ad3666f61dd08bfaef5bb170abd582901f389",
                size_hint: 408_686,
            },
        ],
    },
    ModelSpec {
        id: "mt-pt-en",
        kind: ModelKind::Translation,
        files: &[
            ModelFile {
                name: "model.pten.intgemm.alphas.bin.gz",
                url: "https://storage.googleapis.com/moz-fx-translations-data--303e-prod-translations-data/models/pt-en/retrain_hr_drxrs5bGSsOWvfK9lyZISw/exported/model.pten.intgemm.alphas.bin.gz",
                sha256: "f2d2bb46d452cef561d35504bd198fa6c6ffc47187ee987406a2ac05d9c3935f",
                size_hint: 22_700_409,
            },
            ModelFile {
                name: "lex.50.50.pten.s2t.bin.gz",
                url: "https://storage.googleapis.com/moz-fx-translations-data--303e-prod-translations-data/models/pt-en/retrain_hr_drxrs5bGSsOWvfK9lyZISw/exported/lex.50.50.pten.s2t.bin.gz",
                sha256: "b31185389533a97177cbf68ea756b78bfbaa24d31a865d72c6ed203fa414b2f6",
                size_hint: 2_487_847,
            },
            ModelFile {
                name: "vocab.pten.spm.gz",
                url: "https://storage.googleapis.com/moz-fx-translations-data--303e-prod-translations-data/models/pt-en/retrain_hr_drxrs5bGSsOWvfK9lyZISw/exported/vocab.pten.spm.gz",
                sha256: "28c9eb4fb13f8eb661f6bb098560a1bf368d25ff890275028ea9d4f3f97b0416",
                size_hint: 408_686,
            },
        ],
    },
    ModelSpec {
        id: "letters-zh",
        kind: ModelKind::Letters,
        files: &[ModelFile {
            name: "noto-sans-sc-regular.ttf",
            url: "https://fonts.gstatic.com/s/notosanssc/v41/k3kCo84MPvpLmixcA63oeAL7Iqp5IZJF9bmaG9_FnYw.ttf",
            sha256: "450625c8d46ab3df97b7904ded955ec2746d17ec76740cb1e91d1ba63a0f89af",
            size_hint: 10_540_644,
        }],
    },
    ModelSpec {
        id: "letters-ja",
        kind: ModelKind::Letters,
        files: &[ModelFile {
            name: "noto-sans-jp-regular.ttf",
            url: "https://fonts.gstatic.com/s/notosansjp/v57/-F6jfjtqLzI2JPCgQBnw7HFyzSD-AsregP8VFBEj75s.ttf",
            sha256: "f037d714109f22d57ce75fd9a6b9d23439c903061fb11106c070b2dcc03f2021",
            size_hint: 5_703_608,
        }],
    },
    ModelSpec {
        id: "letters-ko",
        kind: ModelKind::Letters,
        files: &[ModelFile {
            name: "noto-sans-kr-regular.ttf",
            url: "https://fonts.gstatic.com/s/notosanskr/v40/PbyxFmXiEBPT4ITbgNA5Cgms3VYcOA-vvnIzzuoyeLQ.ttf",
            sha256: "84e2b8acadd0a01af9f0de6b0a2d29117fb5b0eabd7c2f8353d9d2da0461d5fa",
            size_hint: 6_170_740,
        }],
    },
    ModelSpec {
        id: "voice",
        kind: ModelKind::Voice,
        files: &[
            ModelFile {
                name: "duration_predictor.int8.onnx",
                url: "https://huggingface.co/csukuangfj2/sherpa-onnx-supertonic-3-tts-int8-2026-05-11/resolve/cca5a0e6c96e1d2c720986bf7e75fcc81dee3ae4/duration_predictor.int8.onnx",
                sha256: "c3eb91414d5ff8a7a239b7fe9e34e7e2bf8a8140d8375ffb14718b1c639325db",
                size_hint: 3_700_147,
            },
            ModelFile {
                name: "text_encoder.int8.onnx",
                url: "https://huggingface.co/csukuangfj2/sherpa-onnx-supertonic-3-tts-int8-2026-05-11/resolve/cca5a0e6c96e1d2c720986bf7e75fcc81dee3ae4/text_encoder.int8.onnx",
                sha256: "c7befd5ea8c3119769e8a6c1486c4edc6a3bc8365c67621c881bbb774b9902ff",
                size_hint: 36_416_150,
            },
            ModelFile {
                name: "vector_estimator.int8.onnx",
                url: "https://huggingface.co/csukuangfj2/sherpa-onnx-supertonic-3-tts-int8-2026-05-11/resolve/cca5a0e6c96e1d2c720986bf7e75fcc81dee3ae4/vector_estimator.int8.onnx",
                sha256: "20cd86fa5c6effedfda0e7cffe5b0569ca401c440a0c3a1d72bf39286c0db3fd",
                size_hint: 78_400_833,
            },
            ModelFile {
                name: "vocoder.int8.onnx",
                url: "https://huggingface.co/csukuangfj2/sherpa-onnx-supertonic-3-tts-int8-2026-05-11/resolve/cca5a0e6c96e1d2c720986bf7e75fcc81dee3ae4/vocoder.int8.onnx",
                sha256: "e923d60f53f95eb1ce235f1dc33ec56d9c057823c96fa6f8acf98f32b0da6152",
                size_hint: 25_991_073,
            },
            ModelFile {
                name: "tts.json",
                url: "https://huggingface.co/csukuangfj2/sherpa-onnx-supertonic-3-tts-int8-2026-05-11/resolve/cca5a0e6c96e1d2c720986bf7e75fcc81dee3ae4/tts.json",
                sha256: "42078d3aef1cd43ab43021f3c54f47d2d75ceb4e75f627f118890128b06a0d09",
                size_hint: 8_253,
            },
            ModelFile {
                name: "unicode_indexer.bin",
                url: "https://huggingface.co/csukuangfj2/sherpa-onnx-supertonic-3-tts-int8-2026-05-11/resolve/cca5a0e6c96e1d2c720986bf7e75fcc81dee3ae4/unicode_indexer.bin",
                sha256: "8402ca48e5189a8950138580b0fff64db6f072f24ac07cd54ba8b2fbb9883b30",
                size_hint: 262_144,
            },
            ModelFile {
                name: "voice.bin",
                url: "https://huggingface.co/csukuangfj2/sherpa-onnx-supertonic-3-tts-int8-2026-05-11/resolve/cca5a0e6c96e1d2c720986bf7e75fcc81dee3ae4/voice.bin",
                sha256: "67d5209b0ee8ce6c74105ffbe12fe6a7628aea3b4ba2fcb308a4a67938a93ce8",
                size_hint: 517_168,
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

/// The recogniser file of a small live model, and what the library calls `lang`, which is one of
/// its languages (None: its first one). None for the other models.
pub(crate) fn small_live(model_id: &str, lang: Option<&str>) -> Option<(&'static str, &'static str)> {
    let ModelSpec { kind: ModelKind::SmallLive { langs }, files, .. } = spec_for(model_id).ok()? else { return None };
    let lang = match lang {
        Some(wanted) => langs.iter().find(|l| **l == wanted)?,
        None => langs.first()?,
    };
    Some((files[0].name, if *lang == "zh" { "zh-Hans" } else { lang }))
}

/// The folder of a small live model, if all of it is there and it knows this language.
pub(crate) fn installed_small_live(app: &tauri::AppHandle, model_id: &str, lang: Option<&str>) -> Result<std::path::PathBuf, String> {
    let spec = spec_for(model_id)?;
    small_live(model_id, lang).ok_or_else(|| format!("{model_id} does not know this language"))?;
    let dir = model_dir(app, spec.id)?;
    match spec.kind {
        ModelKind::SmallLive { .. } if spec.files.iter().all(|f| dir.join(f.name).exists()) => Ok(dir),
        _ => Err(format!("model belum terpasang: {model_id}")),
    }
}

/// The model that tells which language is spoken, if it is there.
pub(crate) fn installed_which_language(app: &tauri::AppHandle) -> Option<std::path::PathBuf> {
    let spec = spec_for("which-language").ok()?;
    let file = model_dir(app, spec.id).ok()?.join(spec.files[0].name);
    file.exists().then_some(file)
}

/// The voice detector that comes with every small live model.
pub(crate) fn installed_voice_detector(app: &tauri::AppHandle) -> Option<std::path::PathBuf> {
    ["live-id", "live-en"].iter().filter_map(|id| Some(model_dir(app, id).ok()?.join(crate::live_small::VAD_FILE))).find(|f| f.exists())
}

/// The languages the small live models know: those the subtitles can listen for.
pub(crate) fn live_languages() -> Vec<&'static str> {
    MODELS.iter().filter_map(|m| if let ModelKind::SmallLive { langs } = m.kind { Some(langs) } else { None }).flatten().copied().collect()
}

/// The folder of the voice, if all of it is there.
pub(crate) fn installed_voice(app: &tauri::AppHandle) -> Result<std::path::PathBuf, String> {
    let spec = spec_for("voice")?;
    let dir = model_dir(app, spec.id)?;
    if spec.files.iter().all(|f| dir.join(f.name).exists()) { Ok(dir) } else { Err("model belum terpasang: voice".into()) }
}

pub(crate) fn voice_config(dir: &std::path::Path) -> sherpa_onnx::OfflineTtsConfig {
    let f = |n: &str| Some(dir.join(n).to_string_lossy().into_owned());
    sherpa_onnx::OfflineTtsConfig {
        model: sherpa_onnx::OfflineTtsModelConfig {
            supertonic: sherpa_onnx::OfflineTtsSupertonicModelConfig {
                duration_predictor: f("duration_predictor.int8.onnx"),
                text_encoder: f("text_encoder.int8.onnx"),
                vector_estimator: f("vector_estimator.int8.onnx"),
                vocoder: f("vocoder.int8.onnx"),
                tts_json: f("tts.json"),
                unicode_indexer: f("unicode_indexer.bin"),
                voice_style: f("voice.bin"),
            },
            num_threads: 2,
            ..Default::default()
        },
        max_num_sentences: 1,
        silence_scale: 0.2,
        ..Default::default()
    }
}

/// File number `index` of an installed translation model or font.
pub(crate) fn translation_file_path(app: &tauri::AppHandle, model_id: &str, index: usize) -> Result<std::path::PathBuf, String> {
    let spec = spec_for(model_id)?;
    match (&spec.kind, spec.files.get(index)) {
        (ModelKind::Translation | ModelKind::Letters, Some(f)) => Ok(model_dir(app, spec.id)?.join(f.name)),
        _ => Err(format!("no such file: {model_id} {index}")),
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

/// One download at a time; the next one waits. When it wanted the same model, it finds it there.
static DOWNLOADS: tauri::async_runtime::Mutex<()> = tauri::async_runtime::Mutex::const_new(());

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
    // The hint is about right. A source that goes on and on would fill the disk before the check below.
    let most = spec_file.size_hint * 2 + 5_000_000;
    while let Some(chunk) = stream.next().await {
        let chunk = chunk.map_err(FetchError::passing)?;
        if received + chunk.len() as u64 > most {
            drop(file);
            let _ = std::fs::remove_file(&part);
            return Err(FetchError::refused(format!("{name}: larger than it should be")));
        }
        if let Err(e) = std::io::Write::write_all(&mut file, &chunk) {
            drop(file);
            let _ = std::fs::remove_file(&part); // the disk is full: give the space back
            return Err(FetchError::here(e));
        }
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
    let _turn = DOWNLOADS.lock().await;
    async {
        let dir = model_dir(&app, spec.id)?;
        std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
        // Timeouts per connect and per read (not total: a 675MB file on a slow line legitimately
        // takes a long time). With none, a connection that stalled mid-file (sleep/wake, Wi-Fi
        // change) waited forever, and so did every retry until the app was restarted.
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
    .await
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
        ModelKind::StreamingTransducer | ModelKind::SmallLive { .. } | ModelKind::WhichLanguage | ModelKind::Translation | ModelKind::Letters | ModelKind::Voice => {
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
    if matches!(spec.kind, ModelKind::StreamingTransducer | ModelKind::SmallLive { .. } | ModelKind::WhichLanguage | ModelKind::Translation | ModelKind::Letters | ModelKind::Voice) {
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
}
