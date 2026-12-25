import { formatModifierTap } from './mouseShortcut';
import { LANGUAGE_MAP } from './constants';

// Mouse buttons by their DOM number (see utils/mouseShortcut.ts).
const MOUSE_NAMES: Record<string, string> = { '0': 'Left', '1': 'Middle', '2': 'Right', '3': 'Back', '4': 'Forward' };

export function formatShortcut(shortcut: string): string {
  const tap = formatModifierTap(shortcut, isMac());
  if (tap) return tap;
  return shortcut
    // Mouse shortcuts read as "Hold Back + Left" / "Back", not "Hold3+Mouse0" / "Mouse3".
    .replace(/Hold(\d+)/g, (_, n: string) => `Hold ${MOUSE_NAMES[n] ?? `Button ${n}`}`)
    .replace(/Mouse(\d+)/g, (_, n: string) => (MOUSE_NAMES[n] ? `${MOUSE_NAMES[n]} button` : `Mouse ${n}`))
    .replace('CommandOrControl', isMac() ? 'Cmd' : 'Ctrl')
    .replace('Command', 'Cmd')
    .replace('Control', 'Ctrl')
    .replace('Shift', 'Shift')
    .replace('Alt', isMac() ? 'Option' : 'Alt')
    .replace(/\+/g, ' + ');
}

export function isMac(): boolean {
  return navigator.platform.toUpperCase().indexOf('MAC') >= 0;
}

/** The text in a picture can be read here: macOS and Windows bring a reader of their own (ocr.rs). */
export function readsPictures(): boolean {
  return isMac() || /win/i.test(navigator.platform);
}

/** The computer has voices of its own (not every Linux has). */
export function readsAloud(): boolean {
  return typeof speechSynthesis !== 'undefined';
}

export function isLinux(): boolean {
  return /linux/i.test(navigator.platform);
}

export function truncate(text: string, maxLength: number): string {
  if (text.length <= maxLength) return text;
  return text.slice(0, maxLength - 3) + '...';
}

export function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/** A clock time in the app's language: "07.00" in Indonesian, the system's own style in English. */
/** A language's name in the interface language ("Inggris" for a person reading Indonesian). */
export function languageName(code: string, uiLanguage: string): string {
  try {
    const name = new Intl.DisplayNames([uiLanguage], { type: 'language' }).of(code);
    if (name && name !== code) return name;
  } catch { /* not supported: the English name below */ }
  return LANGUAGE_MAP[code] ?? code;
}

export function clockTime(unixSeconds: number, language: string): string {
  return new Date(unixSeconds * 1000).toLocaleTimeString(language === 'id' ? 'id-ID' : [], { hour: '2-digit', minute: '2-digit' });
}
