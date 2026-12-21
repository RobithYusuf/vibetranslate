// In-app changelog shown by the "What's New" panel (click the version in the status bar).
// Keep newest first. Each release: a version + short, user-facing bullet points.
// Update this on every release alongside package.json / tauri.conf.json version bumps.

export interface ChangelogEntry {
  version: string;
  date?: string; // ISO yyyy-mm-dd (optional)
  changes: string[];
}

export const CHANGELOG: ChangelogEntry[] = [
  {
    version: '1.0.93',
    date: '2026-12-22',
    changes: [
      'You are told once when the free dictations of the day are used up. Until now the less accurate live text was pasted without a word',
      'Settings › Voice shows how many free dictations you have used today, and when the count starts again',
      'A recording that is sent twice because of a slow connection counts as one dictation',
      'On a Mac, copying and pasting no longer start a helper program, so text lands a little sooner',
      '“Server busy” is now shown in your language',
    ],
  },
  {
    version: '1.0.92',
    date: '2026-12-22',
    changes: [
      'On a Mac, shortcuts respond sooner: the app in front is now read directly from macOS instead of through a helper program that took about a quarter of a second. The microphone opens that much earlier too',
      'That helper no longer runs every few seconds in the background, which saves battery',
      'Voice recordings are compressed without any loss before they are sent, about a third smaller, so long dictations come back a little faster',
      'Every window loads half as much code',
      'The old vibetranslate.id address is no longer used for updates',
    ],
  },
  {
    version: '1.0.91',
    date: '2026-12-22',
    changes: [
      'Fixes shortcuts doing nothing in 1.0.89 and 1.0.90: asking macOS for the window in front never returned, so translate and voice stopped before they started, and the app used several CPU cores while idle',
    ],
  },
  {
    version: '1.0.90',
    date: '2026-12-21',
    changes: [
      'Settings has a fresh look: the sidebar floats inside the window with the window buttons in it, as in macOS 26, and cards and controls are a little rounder',
      'The ⋯ menu was redesigned: an icon for every item, a check mark when Console is on, ⌘ shortcuts, and it can be used with the arrow keys and Esc',
    ],
  },
  {
    version: '1.0.89',
    date: '2026-12-21',
    changes: [
      'Shortcuts pressed quickly in a row no longer make the voice overlay show seconds late, freeze or blink away. Asking the app in front for its window title could hold up every window of ours for up to 6 seconds when that app was busy; it now runs aside and gives up after half a second',
      'A second voice press right after the microphone opens is taken as a repeat, not a stop, so the recording no longer ends at once with "No speech detected"',
      'A shortcut key that bounces or repeats counts as one press',
    ],
  },
  {
    version: '1.0.88',
    date: '2026-12-20',
    changes: [
      'Live dictation no longer shows a short Indonesian phrase as Vietnamese-looking text while you speak. The pasted text was always right; now the live preview leaves such a wrong-language guess out',
    ],
  },
  {
    version: '1.0.87',
    date: '2026-12-20',
    changes: [
      'Lighter when idle: closing Settings now frees its memory a minute later, and the part that runs your shortcuts starts on the first press and stops after a few unused minutes. With nothing in use the app keeps no page open',
      'Shortcuts are registered by the app itself, so they work from launch even with Settings never opened',
      'The menu-bar menu shows a shortcut set to one modifier press (such as the right Option) correctly',
    ],
  },
  {
    version: '1.0.86',
    date: '2026-12-20',
    changes: [
      'A shortcut can be one modifier pressed once, e.g. the right Option: record it by pressing it once. It runs as you let go, so Option+E still types é. Pressing it twice quickly still records the double press',
    ],
  },
  {
    version: '1.0.85',
    date: '2026-12-20',
    changes: [
      'Screenshot translation can work in one press (Settings › Shortcuts, off unless you turn it on): the shortcut takes the window under the pointer at once, and Shift + the shortcut still lets you drag a region',
    ],
  },
  {
    version: '1.0.84',
    date: '2026-12-19',
    changes: [
      'Tables in a screenshot stay tables: each row is translated together and shown as a table in the popup, instead of one cell per line',
      'The screenshot preview in the popup is wider and shows the whole picture; hover it to enlarge',
    ],
  },
  {
    version: '1.0.83',
    date: '2026-12-19',
    changes: [
      'Screenshot translation reads only what you meant: scraps of the window behind, cut off at the edge of the region, are left out, and words at the start of lines are no longer dropped',
      'Paragraphs, titles and buttons from a screenshot keep their layout in the translation',
      'The language of a screenshot is detected on your Mac, and text already in your target language is translated into your other language',
      'The popup shows the screenshot beside its translation: click it to see it full size. The text read is folded away until you want it',
      'Long translations in the popup use a calmer text size',
    ],
  },
  {
    version: '1.0.82',
    date: '2026-12-19',
    changes: [
      'The translation popup and the "Translating" indicator are also closed after a few minutes out of sight, so one translation no longer keeps them in memory for the rest of the day',
    ],
  },
  {
    version: '1.0.81',
    date: '2026-12-19',
    changes: [
      'Uses less memory between dictations: the voice popup is now opened when you start dictating and closed again after a few minutes without use, instead of staying in memory all day. It looks and works the same',
    ],
  },
  {
    version: '1.0.80',
    date: '2026-12-19',
    changes: [
      'Live dictation text keeps closer to your voice: each word now appears about 0.1 seconds sooner',
    ],
  },
  {
    version: '1.0.79',
    date: '2026-12-19',
    changes: [
      'The lightweight audio engine is now always on: dictation records with VibeTranslate\'s own engine, with the same speech detection and silence trimming, using much less memory. If it ever cannot open your microphone, the previous engine takes over by itself',
      'The microphone picker lists every connected microphone by its real name, marks the built-in one, and shows which one "System default" currently means. Plug in a USB microphone and it appears within a few seconds',
    ],
  },
  {
    version: '1.0.78',
    date: '2026-12-19',
    changes: [
      'New, in beta: a lightweight audio engine (Settings › Voice › Microphone). It records with VibeTranslate\'s own engine instead of the web view\'s, with the same speech detection and silence trimming, and uses a fraction of the memory while you dictate. Off by default: turn it on to try it',
    ],
  },
  {
    version: '1.0.77',
    date: '2026-12-19',
    changes: [
      'Uses much less memory. The speech models (live dictation and offline engines) now run in a helper process that closes after a few minutes without dictation, which gives all of their memory back to your Mac. Before, the app kept most of it even after unloading a model',
      'The live model itself takes about 180MB instead of up to 600MB while loaded',
      'A speech engine that stops responding is restarted automatically instead of freezing dictation',
      'With no mouse button or double-tap shortcut set, VibeTranslate no longer watches the mouse and keyboard at all',
    ],
  },
  {
    version: '1.0.76',
    date: '2026-12-18',
    changes: [
      'Voice: music and other sound now stop about half a second after the shortcut. They used to keep playing for one to two seconds, a different amount each time, because the app waited for the start sound to finish in a separate program before muting',
      'Sounds play from inside the app, so every cue (start, done, error) is heard sooner',
    ],
  },
  {
    version: '1.0.75',
    date: '2026-12-18',
    changes: [
      'Fixed a Mac that froze (no clicks, no typing) while VibeTranslate was running, most often on a busy Mac or after Accessibility was switched off and on. VibeTranslate now only listens to the keyboard and mouse, so it can never hold them up; it takes the stronger hook only while a mouse button is set as a shortcut, and that hook runs at top priority',
      'Voice on a MacBook\'s built-in microphone works again: macOS voice processing was turning the room noise into a constant roar, so the level bars stayed full and nothing was heard. The built-in mic is now recorded clean; USB and headset mics are unchanged',
      'The level bars follow the mic boost, so a loud microphone no longer keeps them full',
      'A cleaner start screen: a sharp logo, and a small progress bar that only shows up if starting takes a moment',
    ],
  },
  {
    version: '1.0.74',
    date: '2026-12-18',
    changes: [
      'Voice: "Boost quiet mic" now follows your microphone. A quiet mic is still turned up, a loud one is left alone, and one that was already too loud is turned down. A loud built-in mic was being pushed into distortion, and dictation kept ending in "No speech detected"',
      'New setting: Full stop at the end (Voice). Keep it as heard, always add one, or remove it, which suits chats and search boxes',
      'Offline speech engines stay loaded between dictations and start loading as soon as you press the shortcut, so the text comes back sooner',
    ],
  },
  {
    version: '1.0.73',
    date: '2026-12-18',
    changes: [
      'Voice: recording starts as soon as the microphone is open again, about a second sooner. Since 1.0.72 it waited for the start sound to finish, so "Getting ready" stayed up while you were already talking and your first words were lost. The start sound now plays as you can speak',
      'The transcription engine menu is easier to read: grouped into Online and Offline, short names with a tag (Recommended, Experimental, English only), the size or "Downloaded" on the right, and descriptions that are no longer cut off',
      'Dropdowns: the chosen item is a soft highlight with a check, and the item under the pointer is grey, so two green rows no longer look selected',
    ],
  },
  {
    version: '1.0.72',
    date: '2026-12-18',
    changes: [
      'Fixed: turning Accessibility off, or removing VibeTranslate from the list, while it was running could freeze the mouse and keyboard of the whole Mac until a restart',
      'Permissions that stopped working even though their switch looks on are fixed from the app: "Allow Accessibility" and "Allow microphone" clear the old entry and ask again, so you no longer remove and re-add VibeTranslate by hand',
      'New History tab: every translation is kept on this Mac with the app and window it came from. Switch between cards and a list, open any entry to read both texts in full, copy, pin or delete it. It never leaves your device, and you can turn it off or clear it',
      'Translate a screenshot (⌘⌥O): drag over any part of the screen, the text is read on your Mac and the translation opens in the popup. History keeps the screenshot, and macOS asks for Screen Recording as soon as you switch the feature on',
      'A shortcut can now be a single key, with a warning that it fires on every press',
      'The voice start sound is now heard: it used to be cut off by the mute. You can also pick the start and finish sounds',
      'The "Translating" indicator can appear where the voice popup does, in the notch too (Appearance). Center stays the default',
      'A cleaner notch while you speak: a recording dot instead of the logo, round buttons, and a timer while your words are processed',
      'Dropdowns in Settings close as soon as you pick, and are no longer covered by the next section',
    ],
  },
  {
    version: '1.0.71',
    date: '2026-12-18',
    changes: [
      '"Check for Updates…" is now in the menu-bar menu and in the "…" menu next to the version. When a new version is out, the menu-bar menu offers it as "Update to …"',
      'VibeTranslate now checks for updates every few hours while it runs, not only when it starts',
    ],
  },
  {
    version: '1.0.70',
    date: '2026-12-18',
    changes: [
      'The "Translating" indicator is now a small rounded capsule showing the target language and time, with the same animated mark as the voice popup',
      'The voice popup and the live dictation window have properly rounded corners again',
      'The translation popup drops its separate grey title bar: the language bar is the title bar and you can drag the window by it',
      'Voice auto-detect no longer turns other languages into Indonesian: Spanish, Japanese, German, French and others are kept as spoken',
    ],
  },
  {
    version: '1.0.69',
    date: '2026-12-17',
    changes: [
      'A fresh new look: redesigned Settings with a calmer sidebar grouped into Settings and Help, a new voice popup, translation popup and loading screen, in light and dark',
      'Smooth, quiet motion throughout. In the notch, the voice popup slides out of the camera and folds back into it, without stutter',
      'While your voice is being processed, a small blooming mark shows the work, and it turns into a check when done',
      'Live text appears word by word, and starts right away instead of seconds after you begin speaking',
      'More accurate voice: silence is trimmed before transcription, a wrong language detection is caught and retried, and phantom words such as "hai" or "thanks for watching" at the very start or end are removed',
      'Shortcuts can be a double tap of one modifier, with left and right told apart (for example, Right Option twice)',
      'Pressing the voice shortcut goes straight to Listening, without Settings flashing up first, and answers at once even when the app is in the background',
      'A missing Accessibility or Microphone permission is shown in the sidebar and with a "!" next to the menu-bar icon',
      '"Notch" position works on external monitors too',
      'Text size no longer cuts off the bottom of the window. New fonts: Geist (now the default) and Onest',
      'macOS: the Dock icon shows only while Settings is open. When Settings is closed, VibeTranslate stays in the menu bar, and you can reopen it from the menu-bar icon',
      'Start at login now stays quietly in the menu bar instead of opening Settings',
      'Cmd/Ctrl+1 to 6 switches Settings tabs; a narrow window folds the sidebar into icons',
      'New address: VibeTranslate now lives at vibetranslate.web.id (the old vibetranslate.id address is retiring). Updates and the free translation service move with it; nothing to change on your side',
    ],
  },
  {
    version: '1.0.68',
    date: '2026-10-06',
    changes: [
      'New on MacBooks with a notch: the recording popup can grow out of the notch, like a built-in part of macOS (Settings › Appearance › Recording popup position › Notch)',
      'On a screen without a notch, such as an external monitor, it shows at the top as usual',
    ],
  },
  {
    version: '1.0.67',
    date: '2026-10-03',
    changes: [
      'macOS: text now goes into the exact window you were typing in, even with two copies of the same browser open (for example a second Chrome profile)',
      'Reading the target app at the start of a shortcut is faster',
    ],
  },
  {
    version: '1.0.66',
    date: '2026-10-01',
    changes: [
      'macOS: clicking the Dock icon or the menu-bar icon now always brings Settings back after you close it',
      'Voice: the popup disappears as soon as your text is pasted, so nothing covers what you just wrote',
    ],
  },
  {
    version: '1.0.65',
    date: '2026-10-01',
    changes: [
      'Every Settings tab now uses the same card layout: same icons, titles, spacing and buttons',
      'Updates download through our own server, so they no longer stall at "Starting…"',
      'If an update download is slow, the app says so and offers the manual download',
    ],
  },
  {
    version: '1.0.64',
    date: '2026-10-01',
    changes: [
      'Clearer, shorter wording throughout Settings and the voice popup, in English and Indonesian',
      'Each feature now has one name everywhere, such as "Voice → translation" and "Voice → text"',
      'Feedback tab: Diagnostics moved to the bottom, and the redundant recommendation box was removed',
    ],
  },
  {
    version: '1.0.63',
    date: '2026-10-01',
    changes: [
      'New Tutorial: a short checklist to get started, all your current shortcuts (including both voice shortcuts), the keys that work while recording, and where to get help',
      'Tidier tab bar with clearer icons; the General tab shows a dot when a permission is missing',
      'Mouse shortcuts now read as "Back button" instead of "Mouse3"',
    ],
  },
  {
    version: '1.0.62',
    date: '2026-10-01',
    changes: [
      'A missing permission now shows as "Permission needed" in the status bar at the bottom of Settings, visible on every tab; one click jumps to it',
      'When the microphone hears almost nothing, the hint now suggests restarting the Mac, which clears a stuck macOS audio system',
    ],
  },
  {
    version: '1.0.61',
    date: '2026-10-01',
    changes: [
      'Settings: the permissions card is more compact, one line per permission with the button next to its status',
    ],
  },
  {
    version: '1.0.60',
    date: '2026-10-01',
    changes: [
      'Voice: if your Mac\'s input is set to a virtual audio device (BlackHole, Loopback, Zoom...) that records the computer\'s sound instead of your voice, VibeTranslate now uses your real microphone and tells you',
      'Voice: when the microphone barely hears you, you now get a clear hint to check the input device and volume, instead of odd text or "No speech detected"',
    ],
  },
  {
    version: '1.0.59',
    date: '2026-10-01',
    changes: [
      'API keys are now kept in a single Keychain item: at most one password prompt if macOS ever asks again, and faster startup',
      'If the Keychain cannot be read, your saved keys are never overwritten, and your other settings still save',
    ],
  },
  {
    version: '1.0.58',
    date: '2026-10-01',
    changes: [
      'Live dictation: when the on-device model hears nothing, the recording is now transcribed online instead of ending in "No speech detected"',
      'More detail in the diagnostics log for live dictation',
    ],
  },
  {
    version: '1.0.57',
    date: '2026-10-01',
    changes: [
      'Settings: an allowed microphone now shows as Granted. It wrongly showed "Not asked yet" with an Allow button that did nothing',
      'The Allow microphone button now reliably shows the macOS permission prompt',
    ],
  },
  {
    version: '1.0.56',
    date: '2026-10-01',
    changes: [
      'New Diagnostics section (Settings › Feedback): send a short log to the developer with one click and get a reference number, or copy it. It never contains what you say or translate, your clipboard, or API keys',
    ],
  },
  {
    version: '1.0.55',
    date: '2026-10-01',
    changes: [
      'Voice: on speakers that macOS cannot mute (monitor/HDMI, many USB and AirPlay outputs), background music is now silenced by turning the volume down, and restored afterwards. Music no longer drowns out your voice or turns up as "♪" in the text',
      'Settings: Accessibility and Microphone are in one card that moves to the top while a permission is missing, with an "Allow microphone" button',
      'Fewer Keychain password prompts: API keys are only written when they change',
    ],
  },
  {
    version: '1.0.54',
    date: '2026-09-30',
    changes: [
      'Live dictation: the text panel fits your screen and always shows what you just said; scrolling up to read back pauses that for a moment',
      'Live dictation: when another app is in front, the panel tells you which shortcut finishes the dictation',
    ],
  },
  {
    version: '1.0.53',
    date: '2026-09-30',
    changes: [
      'Live dictation: fix mistakes while you speak. Backspace deletes the last word, Cmd/Ctrl+Backspace clears everything, Cmd/Ctrl+Z undoes. Nothing is deleted in the app you are dictating into',
      'Live dictation: the text panel grows with what you say, and words that may still change are shown dimmed',
      'Live dictation: with an online voice engine, the final text is re-checked against the whole recording for punctuation and accuracy. If that is slow or fails, your live text is used',
      'Missing permissions now show as a banner at the top of Settings, with a button that opens the right System Settings page',
      'If macOS blocks the microphone, voice now says so ("Mic permission blocked — re-allow") instead of "No speech detected", and opens the Microphone settings',
    ],
  },
  {
    version: '1.0.52',
    date: '2026-09-27',
    changes: [
      'macOS: Accessibility and Microphone permissions now stay granted after updates. After THIS update, turn them on one last time in System Settings; future updates keep them',
      'Settings shows permission changes the moment you flip them in System Settings, without closing the window',
      'Voice transcription stays fast on unstable networks: the connection opens while you speak, and a stalled request is retried on a fresh connection automatically',
      'Built on Tauri 2.12 with updated plugins',
    ],
  },
  {
    version: '1.0.51',
    date: '2026-09-27',
    changes: [
      'Voice: cancelling and starting again quickly no longer leaves the microphone on or pastes the old dictation into the new one, and a quick second press now stops the recording',
      'Voice: unplugging the microphone mid-recording finishes with what was captured instead of hanging on "Transcribing…"',
      'Voice: hold-to-talk with a mouse button always stops, whichever button or key you let go of first',
      'Offline Whisper engine now transcribes dictations longer than 30 seconds in full',
      'The translation popup follows you to the current desktop and shows over fullscreen apps on macOS',
      'Mouse shortcuts are kept after a restart instead of resetting to the default',
      'A custom provider without a base URL is now refused instead of sending its key to OpenAI',
      'Reaching the free daily limit now says so, instead of reporting the server as unreachable. Slow providers time out after 30 seconds',
      'Windows: copy and paste work with Russian, Arabic, Greek and other non-Latin keyboard layouts, terminals are detected by their program instead of the window title, and long dictations paste into the window you started in',
      'Linux: CLI Translate uses Ctrl+Shift+C/V, so it no longer interrupts the running program',
    ],
  },
  {
    version: '1.0.50',
    date: '2026-09-27',
    changes: [
      'Fixes voice input on macOS with multiple desktops (Spaces): the listening overlay now appears on the desktop you are working on, instead of jumping to the desktop where the Settings window is open',
    ],
  },
  {
    version: '1.0.49',
    date: '2026-09-05',
    changes: [
      'Linux desktop support with AppImage and Debian/Ubuntu packages',
      'Global keyboard shortcuts and Ctrl+C/Ctrl+V workflows now work on Linux desktops',
      'Landing page and download instructions now cover macOS, Windows, and Linux',
    ],
  },
  {
    version: '1.0.48',
    date: '2026-09-05',
    changes: [
      'Voice shortcuts now support an optional Hold to talk mode; the default press-to-toggle behavior stays unchanged',
      'The listening overlay is more compact, stays above other apps, and keeps its countdown, engine label, and Done/Cancel controls aligned',
      'Voice settings now explain the shortcut mode and microphone controls more clearly',
    ],
  },
  {
    version: '1.0.47',
    date: '2026-08-11',
    changes: [
      'Fixes translation failing with "server unreachable". Groq removed the Llama models VibeTranslate used, so every free translation was failing — the built-in service now runs on GPT-OSS 120B and was fixed for everyone the moment it was found, with no update needed',
      'If you use your own Groq or OpenRouter key and had one of the removed models selected, this update switches you to a working one automatically',
    ],
  },
  {
    version: '1.0.46',
    date: '2026-08-11',
    changes: [
      'Uses much less memory. The speech model is now released after a few minutes idle instead of being held for the rest of the session, and the live transcript window is only created if you actually use live dictation',
      'Starting a dictation right after that release still catches your first words — the audio waits while the model reloads',
    ],
  },
  {
    version: '1.0.45',
    date: '2026-08-10',
    changes: [
      'macOS: Settings now shows whether VibeTranslate actually has Accessibility and Microphone permission, instead of a warning that appeared whether or not anything was wrong',
      'When a dictation comes back empty, the app checks the permission first and says so — "Microphone blocked" instead of blaming your voice with "No speech detected"',
      'Why this matters on macOS: VibeTranslate is not signed with a paid Apple certificate, so every update looks like a new app to the permission system and quietly drops your grants — while System Settings keeps showing the switch as on. The app can now tell you that; System Settings cannot',
    ],
  },
  {
    version: '1.0.44',
    date: '2026-08-10',
    changes: [
      'Fixes live dictation, which was completely deaf in 1.0.43 — it recorded, showed the listening indicator, then returned nothing every time. If you turned Live dictation on, please update',
      'A regression test now runs on every change and before every release, so this exact failure cannot ship again',
    ],
  },
  {
    version: '1.0.43',
    date: '2026-08-10',
    changes: [
      'Windows: File → Hide Window in the settings menu actually hides now — it was wired to Quit, which is what #14 reported. The tray icon is also visible on the dark taskbar at last, no longer lingers as a ghost after quitting, and shows a tooltip',
      'Live dictation: a dictation stopped while the model was still loading no longer replays itself minutes later; a silent dictation reports "No speech detected" instead of erasing your clipboard; and live text now works with Mic boost turned off',
      'Long dictations on Windows paste into the app you started them in, even if you switched windows while speaking',
      'Mixed-language dictation keeps its Japanese/Chinese/Thai parts; stray foreign characters glued to a word ("ter好ima") are healed instead of split; "pasal 5 huruf i" keeps its lowercase i',
      'Settings: downloading one voice model no longer shows its progress on the other model\'s card, download failures show an error instead of silently vanishing, and switching the app off now dims everything it controls',
    ],
  },
  {
    version: '1.0.42',
    date: '2026-08-10',
    changes: [
      'Windows: picking File → Close/Quit from the settings window\'s menu bar quit the whole app instead of hiding it. That menu bar is gone — it was never ours, and a tray app has no use for it (thanks to @ardi-work for the report, #14)',
      'macOS: quitting with Cmd+Q in the middle of a voice recording could leave your system muted. Every exit path now restores the sound',
    ],
  },
  {
    version: '1.0.41',
    date: '2026-08-09',
    changes: [
      'Settings: the on/off switch now sits at the top of the General tab instead of a card at the bottom, and it says what it really does — it turns off every shortcut, voice included. Everything it controls dims when you switch it off',
      'Windows can no longer be dragged narrower than they can render — Settings used to collapse into overlapping columns if you pulled an edge too far',
      'The macOS Accessibility card now uses the accessibility symbol instead of a shield, which read like a security warning',
    ],
  },
  {
    version: '1.0.40',
    date: '2026-08-08',
    changes: [
      'New: Live dictation (Beta) — your words appear on screen while you speak, fully on-device, covering Indonesian and English in one model. The text is still pasted once, at the end, so nothing ever types into your documents mid-sentence',
      'Enable it in Settings → Voice. It needs a one-time 340 MB model download, shown with progress before anything is fetched',
      'The listening popup shows which engine is hearing you (e.g. "live · zipformer"), and your correction dictionary applies to live results too',
    ],
  },
  {
    version: '1.0.39',
    date: '2026-08-08',
    changes: [
      'Fixed background audio not being muted at all while recording — a mistake introduced in 1.0.37 meant the mute command silently failed and music or video kept playing straight through',
    ],
  },
  {
    version: '1.0.38',
    date: '2026-08-08',
    changes: [
      'Your API keys now live in the system Keychain (macOS) or Credential Manager (Windows) instead of a settings file any program on your computer could read — existing keys are moved across automatically on first launch',
      'Windows: CLI Translate no longer interrupts whatever is running in your terminal. It used to send Ctrl+C to clear the line, which kills a running command or AI agent task; it now erases the line character by character, the same way macOS does',
      'Windows: CLI Translate in VS Code and Windows Terminal now replaces your text instead of pasting the translation after it',
      'Fixed background audio being turned back on if you had muted your machine yourself before recording',
      'Settings no longer claims system sound is muted while recording on Windows — that has only ever worked on macOS',
      'The free daily allowance now counts per install rather than per network address, so an office or campus sharing one connection no longer shares one allowance',
      'macOS install instructions corrected: Apple removed the right-click-to-open shortcut, so the app now tells you the path that actually works',
    ],
  },
  {
    version: '1.0.37',
    date: '2026-08-08',
    changes: [
      'Voice: fixed background audio coming back on partway through a recording, or never being silenced at all — starting a new recording soon after the previous one could let the old session turn the sound back on',
      'Voice: quitting while recording no longer leaves your Mac silent with nothing to explain why',
      'Much lighter on battery: the app was starting a background process about twice a second, all day, just to notice which window you were in. It now asks the system directly — roughly two thousand times cheaper per check',
      'Offline speech models are now pinned to an exact published version and verified before use, so a changed or tampered download is rejected instead of loaded',
    ],
  },
  {
    version: '1.0.36',
    date: '2026-08-07',
    changes: [
      'Voice: triggering the shortcut no longer drags the settings window to the front — on a multi-monitor setup it used to jump onto whichever screen it was left on, so you got a window you did not ask for alongside the listening popup',
      'Voice: the listening popup now carries a faint tilted logo watermark',
      'The raw-transcription shortcut is called "Voice → Dictation" everywhere — the app used to call it "Voice → Original" while every mention in the docs said Dictation, so people looked for a setting that did not exist under that name',
    ],
  },
  {
    version: '1.0.35',
    date: '2026-08-07',
    changes: [
      'Voice: the overlay now says "Getting ready…" until the microphone is genuinely recording, and only then says "Listening…" — it used to invite you to speak about half a second before anything was being captured, so the first words went missing',
      'Voice starts faster: silencing system audio now happens while the microphone opens instead of before it, and reads the previous volume state in one step',
      'Voice: if an offline speech model fails and the audio has to go online instead, the app now tells you rather than only writing it to a log',
      'Settings: Quit actually quits — it used to just close the window and leave the app running in the tray',
      'Settings: the "Get API key" link works for Gemini and no longer does nothing on a custom endpoint',
      'The licence and third-party notices now ship inside the app, as AGPL-3.0 requires',
      'Building from source works for contributors again: use pnpm build:local, which does not need the maintainer signing key',
    ],
  },
  {
    version: '1.0.34',
    date: '2026-08-07',
    changes: [
      'Fresh installs now work out of the box: the app starts on the free built-in server instead of asking for an API key you have not set yet',
      'Pressing a shortcut with no engine configured now says so, with a notification and an on-screen message — before, nothing happened at all',
      'Fixed a slow leak of leftover system processes: every sound the app played left one behind, and after weeks of uptime that could keep other apps from launching',
      'Windows: the MSI installer and portable .exe are published again alongside the regular installer',
      'The README now describes exactly what leaves your machine in offline mode, and warns that installers are not yet code-signed',
    ],
  },
  {
    version: '1.0.33',
    date: '2026-08-07',
    changes: [
      'VibeTranslate is now open source — the desktop app\'s code is public under AGPL-3.0, so anyone can read, audit, build and contribute to it',
      'Privacy: the app no longer writes diagnostic details — including window titles and a preview of your selected text — to the system log in release builds',
      'Settings now shows exactly which transcription engine will be used, and the offline translation option only appears when its model is actually installed',
      'Voice: new optional AI cleanup for plain dictation — fixes mishearings and punctuation without changing your wording or language',
      'Fixed: the licence screen\'s purchase button did nothing when clicked',
      'The free built-in server moved to a global edge network — faster from Indonesia, and reachable on networks that previously could not connect',
    ],
  },
  {
    version: '1.0.32',
    date: '2026-08-04',
    changes: [
      'Multi-monitor: loading, popup and the voice overlay now appear on the display of the window you triggered from - a cursor parked on another screen, or switching window/monitor right before the shortcut, no longer sends anything to the wrong place',
      'The result popup no longer takes focus (buttons respond to the first click) - fixes the "jumps to the main monitor and nothing translates" bug',
      'Copy is window-precise and race-free: the exact window you triggered from is re-raised if something stole focus mid-operation, and slow copies are waited for instead of failing as "no text selected" under heavy load',
      'CLI Translate (Replace) - the clearer new name for Terminal Mode: clearing the prompt uses Ctrl+U plus character-exact backspaces, never Ctrl+C, so a task running in Claude Code / Droid / any CLI agent is never interrupted',
      'Voice: the paste target is locked the moment you press the shortcut - translating mid-recording or switching windows cannot redirect the transcript; a stuck "recording" state now heals itself; starting voice closes an open popup first',
      'The loading indicator appears the instant the shortcut fires (it could lag 1-2s behind on long selections), and copy-stage errors are now shown on it',
      'Recording overlay: compact one-click checkmark/x buttons; finishing from another app = just press the voice shortcut again',
      'PDFs previewed with Quick Look (spacebar in Finder) can now be translated',
    ],
  },
  {
    version: '1.0.31',
    date: '2026-08-03',
    changes: [
      'Voice: recording length is now yours to set (1–15 min, default 10) with an elapsed timer on the overlay — long dictation no longer gets cut at 60 seconds',
      'Voice: auto-stop pause is adjustable (1–5s), and a hard-to-misread Manual/Auto explanation in Settings',
      'Voice: pick which microphone to record from (built-in, USB, headset) — with a live indicator of the mic actually used; an unplugged mic falls back to the system default automatically',
      'Voice: correction dictionary — words the speech-to-text keeps mishearing get replaced automatically in the transcript (e.g. "kuotman" → "podman")',
      'Voice reliability: recordings that hit the max length are transcribed instead of discarded; very long transcripts paste as-is instead of failing; audio is encoded lean so long clips always fit the upload limit',
      'Settings: the Voice section is redesigned into a compact grid with short hints',
      'Translate: the target-app lock now holds up to 60s, so even slow translations paste back into the right app after you switch windows',
    ],
  },
  {
    version: '1.0.30',
    date: '2026-08-03',
    changes: [
      'Terminals: translating a selection now works reliably (Terminal, iTerm2, Warp, Orca, and more) — the selection is picked up even in copy-on-select terminals, and replace mode automatically clears the input line first so the text is replaced instead of duplicated',
      'Multi-monitor: the recording overlay, loading indicator and popup now appear on the monitor you are working on, not always the main display',
      'Errors are actionable: failures show the reason on the loading indicator plus a notification with concrete guidance; a missing Accessibility permission opens the right System Settings pane for you',
      'Voice: Enter (finish) and Esc (cancel) now work reliably during a recording',
    ],
  },
  {
    version: '1.0.29',
    date: '2026-07-15',
    changes: [
      'Mouse shortcuts: bind an extra mouse button (Back/Forward/Middle/side) — on its own, with a keyboard modifier (⌘/⌥/Ctrl/Shift), or as a "hold a button + click" combo — and it triggers in any app (macOS & Windows)',
      'Voice: faster start; cancel/error now returns you to your app instead of bringing VibeTranslate to the front',
      'Voice: fixed a rare case where cancelling could leave the mic open or the system muted; a manual "Done" no longer discards real speech',
      'Translate: the target app is locked in for the whole operation, so switching apps (Cmd-Tab) while it works no longer pastes into the wrong place',
      'Translate (macOS): a failed copy no longer silently pastes your old clipboard over the selection',
      'Tray menu lists each feature with its shortcut; added an update button and shortcut-conflict warnings',
    ],
  },
  {
    version: '1.0.28',
    date: '2026-06-25',
    changes: [
      'Updates: "Skip this version", an auto-check on/off toggle, and a manual "Check for updates" button in Feedback',
      'Shortcuts: the Enhance hotkey now actually works (was a dead control)',
      'Shortcuts: you get a warning when a shortcut clashes with another one, is OS-reserved, or is AltGr-risky on Windows',
      'Shortcut recorder now maps the Windows/Super key correctly',
      'Tip added: bind a mouse button by mapping it to a keyboard combo in your mouse software',
    ],
  },
  {
    version: '1.0.27',
    date: '2026-06-25',
    changes: [
      'Security hardening: safer handling of your saved API keys, stricter network rules, and command-injection fixes',
      'Fixed: your selected AI model is no longer reset to default on every launch',
      'Fixed: voice recording could get stuck / leave audio muted after a cancel — now robust',
      'Privacy: the in-app log no longer prints your text or keys',
      'Custom endpoints must be HTTPS (localhost/internal addresses blocked)',
    ],
  },
  {
    version: '1.0.26',
    date: '2026-06-25',
    changes: [
      'In-app auto-update: the app now checks for new versions and offers to update itself — no more manual re-download (Windows & macOS)',
      'When an update is available you get a confirm dialog showing the version and what changed',
    ],
  },
  {
    version: '1.0.25',
    date: '2026-06-24',
    changes: [
      'Voice: "Boost quiet mic" now actually amplifies soft mics (real audio gain + limiter) — fixes "No speech detected"',
      'Voice: laptop audio no longer bleeds into recordings (system mute applied before capture starts)',
      'Voice: clearer, to-the-point transcription error messages',
      'Removed Voice vocabulary — speech-to-text biasing was unreliable; accepted as an STT limitation',
      'Updated AI model list: dropped deprecated Mixtral, added GPT-OSS',
    ],
  },
  {
    version: '1.0.24',
    date: '2026-06-24',
    changes: [
      'Voice input: speak to transcribe (Original) or translate, then paste at the cursor',
      'Neural voice auto-stop (Silero VAD) — beta, off by default',
      'Voice language follows your translation "From" setting; auto-detect guarded against wrong-script (e.g. Japanese/Chinese) output',
      'Bahasa Indonesia interface',
      'Settings cleaned up: voice enable + stop-mode in General, shortcuts in Shortcuts, languages reorganized, simpler Tutorial',
      'Whisper hallucination filter + Telegram paste fix',
    ],
  },
  {
    version: '1.0.22',
    changes: [
      'Landing page refresh with video showcase',
    ],
  },
];
