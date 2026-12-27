# Third-party notices

VibeTranslate is licensed under the GNU Affero General Public License v3.0; the full text
ships alongside this file as `LICENSE.txt`, and the corresponding source is at
<https://github.com/RobithYusuf/vibetranslate>.

It also includes, or downloads at your request, the following third-party components. Each
remains under its own licence, and nothing below is covered by the AGPL.

## Bundled with the application

| Component | Licence | Used for |
|---|---|---|
| React, React DOM | MIT | user interface |
| Zustand | MIT | application state |
| react-hot-toast | MIT | in-app notifications |
| lucide-react | ISC | icons |
| openai (JS client) | Apache-2.0 | talking to OpenAI-compatible endpoints |
| onnxruntime-web | MIT | running the voice-activity model in the browser layer |
| @ricky0123/vad-web (Silero VAD) | ISC | detecting when you stopped speaking |
| Inter, Geist, Manrope, Plus Jakarta Sans (@fontsource-variable) | SIL Open Font License 1.1 | interface fonts |
| @cloudworxx/tauri-plugin-mac-rounded-corners | MIT | macOS window corners |
| Tauri and its official plugins | MIT / Apache-2.0 | application shell |
| sherpa-onnx | Apache-2.0 | offline speech recognition, the translated voice |
| TinyASR | GPL-3.0-or-later | live dictation, subtitles, recordings to text |
| Bergamot Translator (@browsermt/bergamot-translator) | MPL-2.0 | translating on this computer; source: <https://github.com/browsermt/bergamot-translator> |
| opus-decoder (libopus) | MIT / BSD-3-Clause | reading voice messages |
| @cantoo/pdf-lib, fflate, bidi-js, culori, node-html-better-parser, html-entities, tslib | MIT / 0BSD | translating PDF and Word files |
| Arimo, Tinos, Cousine, Noto Naskh Arabic (@fontsource) | SIL Open Font License 1.1 | letters in translated PDFs |
| Anton, Archivo Black, Baloo 2, Bangers, Bebas Neue, Lilita One, Montserrat, Playfair Display, Press Start 2P, Righteous (@fontsource) | SIL Open Font License 1.1 | letters of the overlay for streaming programs |
| Permanent Marker (@fontsource) | Apache-2.0 | letters of the overlay for streaming programs |

## Downloaded only when you use a feature that needs them

These are fetched when you turn on offline speech recognition, subtitles, the translated voice, or
translate a file on your computer. They are not distributed with the installer.

| Model | Licence |
|---|---|
| Omnilingual ASR 300M | see the model card on Hugging Face |
| Whisper large-v3-turbo | MIT |
| Parakeet TDT v3 | CC-BY-4.0 |
| TinyASR models (Indonesian, English, Russian, Japanese, Korean, Chinese, Spanish, Portuguese, French, German, Arabic; which language is spoken) | see the model card on Hugging Face |
| Translation models of Firefox (Mozilla) | MPL-2.0 |
| Supertonic 3 (the translated voice) | OpenRAIL-M |
| Noto Sans SC, JP, KR (letters in translated PDFs) | SIL Open Font License 1.1 |

Supertonic 3 comes with rules for its use, which also apply to you: among others, not to pass its
voice off as a real person or as not made by a machine, and not to deceive or harm anyone with it.
The full text is in `SUPERTONIC-LICENSE.txt`, next to this file.

If you believe something here is missing or wrong, please open an issue — attribution
mistakes are worth fixing quickly.
