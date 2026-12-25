This is not a version of the app. To install VibeTranslate, take the [latest release](../../releases/latest).

These are unchanged copies of the speech models the app can download, used when their first source does not answer. The app accepts a file only when its sha256 is the one written in [`src-tauri/src/stt.rs`](../../blob/main/src-tauri/src/stt.rs). Before a file was put here, [`models.yml`](../../blob/main/.github/workflows/models.yml) looked inside it and scanned it for malware.

The first part of a file name is the start of its sha256.

| Model | Made by | License | Taken from |
| --- | --- | --- | --- |
| Live text, one language (`id-ms.tzf.gz`, `en-ru-uk.tzf.gz`) | Telegram Messenger, TinyASR | GPL-3.0 | [TelegramMessenger/TinyASR](https://huggingface.co/TelegramMessenger/TinyASR/tree/66eb28e9aa05ea81270ea0d4d65a4e1676df85b7), with the original checkpoints and source |
| Live text and subtitles, one language or a few (`ja`, `ko`, `zh`, `en-es-it-pt`, `fr-de`, `ar`, each `.tzf.gz`), and which language is spoken (`tinylid.bin.gz`) | Telegram Messenger, TinyASR | GPL-3.0 | [TelegramMessenger/TinyASR](https://huggingface.co/TelegramMessenger/TinyASR/tree/7a22af6ecb5b28aab96afb92be6b528b079a4d7d), with the original checkpoints and source |
| Voice detection (`silero_vad.onnx.gz`) | Copyright (c) 2020-present Silero Team | MIT | [snakers4/silero-vad](https://github.com/snakers4/silero-vad), as packed by TinyASR |
| Live text, eight languages (`encoder-epoch-75…`, `decoder-epoch-75…`, `joiner-epoch-75…`, `784f24950f6b-tokens.txt`) | PengChengStarling | Apache-2.0 | [csukuangfj/sherpa-onnx-streaming-zipformer-ar_en_id_ja_ru_th_vi_zh-2025-02-10](https://huggingface.co/csukuangfj/sherpa-onnx-streaming-zipformer-ar_en_id_ja_ru_th_vi_zh-2025-02-10) |
| Whisper large-v3-turbo (`turbo-…`) | Copyright (c) 2022 OpenAI | MIT | [csukuangfj/sherpa-onnx-whisper-turbo](https://huggingface.co/csukuangfj/sherpa-onnx-whisper-turbo), converted to int8 ONNX by sherpa-onnx |
| Parakeet TDT 0.6B v3 (`encoder.int8.onnx`, `decoder.int8.onnx`, `joiner.int8.onnx`, `d58544679ea4-tokens.txt`) | NVIDIA, [parakeet-tdt-0.6b-v3](https://huggingface.co/nvidia/parakeet-tdt-0.6b-v3) | [CC-BY-4.0](https://creativecommons.org/licenses/by/4.0/) | [csukuangfj/sherpa-onnx-nemo-parakeet-tdt-0.6b-v3-int8](https://huggingface.co/csukuangfj/sherpa-onnx-nemo-parakeet-tdt-0.6b-v3-int8), converted to int8 ONNX by sherpa-onnx |
| Omnilingual ASR 300M (`model.int8.onnx`, `a7a044c52cb2-tokens.txt`) | Copyright 2025 (c) Meta Platforms, Inc. and affiliates | Apache-2.0 | [csukuangfj/sherpa-onnx-omnilingual-asr-1600-languages-300M-ctc-int8-2025-11-12](https://huggingface.co/csukuangfj/sherpa-onnx-omnilingual-asr-1600-languages-300M-ctc-int8-2025-11-12), converted to int8 ONNX by sherpa-onnx |
| Translation on the computer (`model.….bin.gz`, `lex.….bin.gz`, `….spm.gz`) | Mozilla, the translation models of Firefox | MPL-2.0 | Mozilla’s own storage (`moz-fx-translations-data`), source: [mozilla/translations](https://github.com/mozilla/translations) |
| The translated voice (`duration_predictor`, `text_encoder`, `vector_estimator`, `vocoder`, each `.int8.onnx`, `tts.json`, `unicode_indexer.bin`, `voice.bin`) | Supertone, Supertonic 3 | OpenRAIL-M, with rules for its use | [csukuangfj2/sherpa-onnx-supertonic-3-tts-int8-2026-05-11](https://huggingface.co/csukuangfj2/sherpa-onnx-supertonic-3-tts-int8-2026-05-11), converted to int8 ONNX by sherpa-onnx |
| Letters for translated PDFs (`noto-sans-….ttf`) | The Noto Project Authors | OFL-1.1 | [Google Fonts](https://fonts.google.com/noto) |

The full license texts are in `LICENSES.txt`.
