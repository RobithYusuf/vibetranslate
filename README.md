<p align="center">
  <img src="src-tauri/icons/icon.png" width="96" height="96" alt="VibeTranslate">
</p>

<h1 align="center">VibeTranslate</h1>

<p align="center"><strong>AI translation + voice dictation for macOS, Windows &amp; Linux — free, and fully offline-capable.</strong></p>

<p align="center">
  Select text → shortcut → replaced instantly. &nbsp;Or 🎙️ speak → transcribe/translate → pasted at your cursor.
</p>

<p align="center">
  <a href="https://vibetranslate.web.id">Website</a> •
  <a href="https://vibetranslate.web.id/download">Download</a> •
  <a href="CONTRIBUTING.md">Contributing</a>
</p>

<p align="center">
  <img alt="License" src="https://img.shields.io/badge/license-AGPL--3.0-blue">
  <img alt="Platform" src="https://img.shields.io/badge/platform-macOS%20%7C%20Windows%20%7C%20Linux-lightgrey">
  <img alt="Built with" src="https://img.shields.io/badge/built%20with-Tauri%202%20%C2%B7%20React%2019%20%C2%B7%20Rust-orange">
  <img alt="Offline" src="https://img.shields.io/badge/offline-speech%20%2B%20translation-success">
</p>

<p align="center"><sub>🇮🇩 Dibuat di Indonesia — untuk yang berpikir dalam Bahasa Indonesia tapi menulis dalam bahasa Inggris.</sub></p>

---

This public repository contains the **desktop application and release tooling only**.
The website, backend services, and internal deployment sources are maintained separately
in a private repository. The live website is public; its source is not part of this repository.

<p align="center">
  <img src="screenshots/settings-general.png" width="760" alt="VibeTranslate settings: the free built-in engine selected, the languages, and every active shortcut in one place">
</p>

<p align="center"><sub>The free built-in engine is selected out of the box, so the first translation needs no setup.</sub></p>

---

## ✨ Features

| | |
|---|---|
| 🔁 **Translate & Replace** | Select text → shortcut → the translation takes its place |
| 🪟 **Popup Translate** | Same, but the result opens in a small draggable window |
| 💻 **CLI Translate (Replace)** | For terminals & AI CLI agents (Claude Code, Droid, Codex) — the prompt line is replaced without ever interrupting a running task |
| 🎙️ **Voice → Translate** | Speak Indonesian, get English pasted at your cursor |
| 📝 **Voice → Dictation** | Speak, get your words as-is (optional AI cleanup for mishearings) |
| ✍️ **Enhance** | Fix grammar and clarity without translating |
| 🖼️ **Screenshot Translate** *(macOS, Windows)* | Drag over any part of the screen — an image, a video, a PDF, an app that won't let you select — and its text is read on your computer and translated in the popup |
| 💬 **Live Subtitles** *(macOS 14.2+, Windows)* | What your computer plays, a video or a call, written and translated on your computer while it plays; on a Mac from one app or all of them, and the translation can also be spoken |
| 📄 **Files** | PDF and Word files translated with their layout, recordings turned into text or subtitles |
| 🕘 **History** | Every translation, kept on this device with the app and window it came from; search it, pin it, reopen a screenshot's crop, and see which model made each result. Subtitles of films and meetings too, if you switch that on |

Also: 11 languages with auto-detect, a recording indicator that can sit in the MacBook notch,
start and finish sounds you pick, multi-monitor aware overlays, mouse-button and single-key
shortcuts, system tray, correction dictionary, microphone picker, Bahasa Indonesia + English UI.

<table>
  <tr>
    <td width="50%" valign="top"><img src="screenshots/popup.png" alt="The translation popup: the English translation on top, the Indonesian original below, and a Copy translation button"></td>
    <td width="50%" valign="top"><img src="screenshots/history.png" alt="The History tab in card view: translations, a voice entry and a screenshot entry with its crop, each with the app and window it came from"></td>
  </tr>
  <tr>
    <td align="center"><sub><b>Popup Translate</b> — the result next to its original, ready to copy.</sub></td>
    <td align="center"><sub><b>History</b> — cards or a dense list; a screenshot keeps its crop.</sub></td>
  </tr>
</table>

## 🧠 How it works

```mermaid
flowchart LR
    U([You]) -->|shortcut| APP[VibeTranslate]
    APP --> ENG{Engine you picked}
    ENG -->|Built-in server| CF[Free API<br/>fair-use quota]
    ENG -->|Your own key| BYOK[Groq · OpenAI<br/>Gemini · OpenRouter]
    ENG -->|Offline| LOCAL[On-device models<br/>no internet]
    CF --> OUT[/Result pasted back<br/>into your app/]
    BYOK --> OUT
    LOCAL --> OUT
```

Nothing is stored on our side: text goes to the engine you chose and comes straight back to your
cursor. The only copy is the History on your own device, which you can switch off or clear.

## 🔌 Engines

**Online** — zero setup with the built-in free server (fair-use daily quota), or bring your
own key for unlimited use (**Groq is free**), OpenAI, Gemini, OpenRouter, or any
OpenAI-compatible endpoint.

**Offline** — runs on your machine, no internet at all:

| Model | Size | Role |
|---|---|---|
| Omnilingual ASR 300M | 348 MB | Speech → text · 1,600+ languages incl. Indonesian |
| Whisper large-v3-turbo | 987 MB | Speech → text · highest accuracy, with punctuation |
| Parakeet TDT v3 | 640 MB | Speech → text · English/European specialist |
| TinyASR Indonesian / English | 33 / 35 MB | Live dictation in one language — the words appear while you speak, and never turn into another language |
| Streaming Zipformer | 340 MB | Live dictation that guesses among 8 languages incl. Indonesian |

Live dictation is a preview: with an online engine, the finished recording is transcribed once
more on the server for accuracy. With the engine **Instant** the live text itself is the result:
nothing is sent. When the free server is full, dictation goes on with what is on your computer.

Speech-to-text therefore works with no internet at all. (Offline *text* translation via
NLLB-200 exists in the code but has no installer yet — the option only appears once the
model is present, so you will not see it in a normal install.)

## 💚 What it costs

Nothing. There is no account, no trial period, no licence key and no feature that is locked.

| | Price | Limit |
|---|---|---|
| The app with every feature, the offline models | free | none |
| Your own API key | free on our side — you pay your provider, if it charges at all | your provider's |
| The built-in server | free | an allowance for each day (the app shows what is left), because each use costs us money |

Should there ever be a paid plan, it will be for more of that server, never for opening the app.

## ⌨️ Shortcuts

Defaults (all customizable in **Settings → Shortcuts**):

| Action | macOS | Windows / Linux |
|--------|-------|-----------------|
| Translate & Replace | `Cmd+Alt+T` | `Ctrl+Alt+T` (Linux: `Ctrl+Alt+R`) |
| Translate & Popup | `Cmd+Alt+P` | `Ctrl+Alt+P` |
| CLI Translate (Replace) | `Cmd+Alt+Shift+T` | `Ctrl+Alt+Shift+T` |
| Enhance & Replace | `Cmd+Alt+E` | `Ctrl+Alt+E` |
| Voice → Translate | `Cmd+Alt+V` | `Ctrl+Alt+V` |
| Voice → Dictation | `Cmd+Alt+Shift+V` | `Ctrl+Alt+Shift+V` |
| Screenshot Translate | `Cmd+Alt+O` | `Ctrl+Alt+O` (not on Linux) |
| Paste the Last Result Again | `Cmd+Alt+Shift+L` | `Ctrl+Alt+Shift+L` |

A shortcut can also be a mouse button, a double-tap of one modifier, or a single key. A single
key fires every time it is pressed, in any app, so pick one you never type with (F13–F24).

## 📦 Install

**With an AI agent** (Claude Code, Codex, Cursor …): send it this.

> Install VibeTranslate on this computer. Follow https://vibetranslate.web.id/install.md, tell me what you are going to run first, and at the end tell me what I still have to allow myself.

Get it from [vibetranslate.web.id/download](https://vibetranslate.web.id/download) or [Releases](../../releases).

- **macOS** — open the DMG, drag to Applications, then grant **Accessibility** when prompted
  (needed to copy the selection and paste the result). Microphone is only requested for voice,
  and Screen Recording only when you switch Screenshot Translate on.
- **Windows** — run the installer or the portable `.exe`. Lives in the system tray.
- **Linux (x86_64)** — use the AppImage, or install the `.deb` on Debian/Ubuntu:

  ```bash
  chmod +x VibeTranslate_x86_64.AppImage
  ./VibeTranslate_x86_64.AppImage
  # Debian/Ubuntu alternative:
  sudo apt install ./VibeTranslate_amd64.deb
  ```

  Linux packages are built on Ubuntu 22.04. Other distributions need compatible system
  libraries. Global shortcuts and selection/paste automation depend on desktop permissions;
  Wayland compositors may restrict them. Use an X11 session if those operations are blocked.
  Extra mouse-button shortcuts are currently supported on macOS and Windows, not Linux.

The installers are **not notarized** (an Apple Developer account is $99/year) and the Windows
builds are not code-signed (certificates are a recurring cost). macOS builds carry a stable
self-signed signature, which is why Accessibility and Microphone permissions survive updates, but
Gatekeeper does not know that certificate. So the first launch needs one extra step:

- **macOS** — open the app once and let it be blocked, then go to **System Settings → Privacy
  & Security**, scroll to **Security**, and click **Open Anyway**. Control-clicking the app no
  longer works for this: Apple removed that override in macOS Sequoia. Do not run
  `sudo xattr -cr` — it strips every extended attribute from the whole bundle, which is a far
  bigger hammer than the situation needs.
- **Windows** — click **More info → Run anyway** on the SmartScreen prompt. On a machine with
  Smart App Control in enforcement mode there is no override, and the app cannot be installed
  until it is signed.

Being unsigned means more than a warning: there is no OS-level integrity check on the app
after install. Updates are a separate matter and are protected — every release is signed with
the project's own minisign key, and the app refuses any update it cannot verify.

## 🛠️ Development

```bash
pnpm install
pnpm tauri:dev      # run in dev
pnpm build:local    # build installers for the current platform
```

Prerequisites: Rust, Node.js 22.13+ and pnpm 11. Windows also needs Visual Studio C++ Build Tools.
A build from source is fully functional — including the built-in free server.

For Linux builds, install the native dependencies used by the Ubuntu 22.04 release job:

```bash
sudo apt-get install -y build-essential curl file libasound2-dev \
  libayatana-appindicator3-dev libclang-dev libssl-dev libwebkit2gtk-4.1-dev \
  libxdo-dev librsvg2-dev patchelf pkg-config
pnpm build:local --bundles appimage,deb
```

Two things that will otherwise waste your afternoon:

- Use `pnpm build:local`, not `pnpm tauri build`. The plain command also produces *updater*
  artifacts, which have to be signed with the maintainer's private key, so it fails for
  everyone else. `build:local` turns that off and builds the same installers.
- The dev server pins port **1420** on purpose (it is the port the free built-in engine's CORS
  allowlist knows). If something else already holds it, `pnpm tauri:dev` fails loudly rather
  than silently moving — set `VITE_DEV_PORT=1421 pnpm tauri:dev` if you need another one.

## 🌐 What the app sends, and where

An app that holds Accessibility permission owes you a straight answer:

| You use | What leaves your machine |
|---|---|
| **Built-in free engine** | that request's text or audio → our API → the AI provider → back to you |
| **Your own API key** | the same, but straight to your provider — our servers are not involved |
| **An offline speech model** | nothing — *unless* the model fails to load, in which case the audio falls back to your configured engine |
| **Screenshot Translate** | not the picture: macOS (Vision) or Windows reads the text on your computer, and only that text goes to your engine |
| **History** | nothing — it is a file on your device (`history.db`, an SQLite database built into the app; crops in `history-images/`), deleted after the period you pick. What subtitles said is kept only if you switch that on, also only there |

Plus a status check on launch and on focus (at most once per 5 minutes), and the updater's
version check. Nothing is stored on our side, the free server is rate-limited by IP which is
not retained, and your API keys never leave your machine.

Two things worth knowing. "Offline" covers speech-to-text only: **Voice → Translate** and the
optional AI cleanup still send the transcript out, so for a hard guarantee use **Voice →
Dictation** with cleanup off. And the status check only asks whether there is something to tell
everybody, such as the free server being down. It locks nothing: see
`src/hooks/useServerNotice.ts`.

## 🤝 Contributing

Issues and pull requests are welcome — start with [`good first issue`](../../issues?q=label%3A%22good+first+issue%22).
Every PR runs typecheck + macOS/Windows builds automatically and is reviewed by hand before
merging. See [CONTRIBUTING.md](CONTRIBUTING.md).

## 🧱 Stack

Tauri 2 · React 19 + TypeScript · Rust · Tailwind CSS · sherpa-onnx (offline speech) ·
[TinyASR](https://github.com/dkaraush/tinyasr) (live dictation, GPL-3.0-or-later) ·
[three.js](https://threejs.org) (the birds of the themes, MIT).

## 📄 License

[AGPL-3.0](LICENSE) — fork and modify freely, as long as your version stays open under the
same license. **The "VibeTranslate" name and logo are trademarks of the author**; forks must
use their own name and branding.

The server side (free translation/transcription API, admin panel) is a separate, closed
service and is not part of this repository. The app remains fully usable with your own API
key or the offline models.

---

© VibeTranslate — [vibetranslate.web.id](https://vibetranslate.web.id)
