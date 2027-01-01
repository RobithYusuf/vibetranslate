import { LANGUAGE_MAP } from '@/utils/constants';
import { isValidShortcut } from '@/utils/validShortcut';

/** The settings as a file, for another computer or after a fresh install. */

/** Sent to the window once settings from a file are saved: they are to be read again. */
export const SETTINGS_REPLACED = 'vt-settings-replaced';

const language = (v: unknown) => v === 'auto' || (typeof v === 'string' && Object.keys(LANGUAGE_MAP).includes(v));
const shortcut = (v: unknown) => typeof v === 'string' && isValidShortcut(v);
const yesNo = (v: unknown) => typeof v === 'boolean';
const number = (v: unknown) => typeof v === 'number' && Number.isFinite(v);
const word = (v: unknown) => typeof v === 'string' && /^[\w-]{1,40}$/.test(v);

/**
 * What goes into the file, and what is taken out of one. Never a key, or where texts are
 * sent (the engine and its address): a file from somebody else could send them to a stranger. What
 * belongs to one computer stays there too: its microphone, its downloaded models, start at login.
 */
const PARTS: Record<string, (v: unknown) => boolean> = {
  uiLanguage: (v) => v === 'id' || v === 'en',
  shortcut, popupShortcut: shortcut, enhanceShortcut: shortcut, voiceShortcut: shortcut, voiceOriginalShortcut: shortcut,
  sourceLang: language, targetLang: language,
  voiceEnabled: yesNo, voiceAutoStop: yesNo, voiceHoldToTalk: yesNo, voiceSoundEnabled: yesNo, voiceCleanup: yesNo,
  voicePopupPosition: word, voiceMaxMinutes: number, voiceSilenceSec: number, voiceCorrections: Array.isArray,
  uiFont: word, uiScale: word, soundEnabled: yesNo, loadingEnabled: yesNo, autoUpdateCheck: yesNo,
};
// How long the history is kept is not taken either: a shorter time deletes what is older at once.
const NOT_THESE = ['welcomeDone', 'counts', 'countsNotice', 'micDeviceName', 'micBoostDb', 'voiceLiveModel', 'historyEnabled', 'historyDays', 'historySubtitles'];
const fitsPref = ([name, v]: [string, unknown]) => !NOT_THESE.includes(name) && (!name.endsWith('Shortcut') || v === '' || shortcut(v));

type Saved = Record<string, unknown>;
const isObject = (v: unknown): v is Saved => !!v && typeof v === 'object' && !Array.isArray(v);

function carried(settings: Saved): Saved {
  const out: Saved = {};
  for (const [name, fits] of Object.entries(PARTS)) if (fits(settings[name])) out[name] = settings[name];
  if (isObject(settings.prefs)) out.prefs = Object.fromEntries(Object.entries(settings.prefs).filter(fitsPref));
  return out;
}

export const settingsToFile = (settings: Saved, version: string): string =>
  `${JSON.stringify({ app: 'VibeTranslate', version, settings: carried(settings) }, null, 2)}\n`;

/** The settings in a file, or null when it is another kind of file. */
export function settingsFromFile(text: string): Saved | null {
  try {
    const file: unknown = JSON.parse(text);
    if (!isObject(file) || file.app !== 'VibeTranslate' || !isObject(file.settings)) return null;
    const found = carried(file.settings);
    return Object.keys(found).length ? found : null;
  } catch {
    return null;
  }
}

/** The settings now, with those of the file over them. The values of `prefs` are checked when they are read (sanitizePrefs). */
export const withSettings = (now: Saved, file: Saved): Saved => ({
  ...now, ...file,
  prefs: { ...(isObject(now.prefs) ? now.prefs : {}), ...(isObject(file.prefs) ? file.prefs : {}) },
});

/** Never written into the settings: they live in the password store of the system. An old file may still have them. */
const SECRET = ['apiKey', 'apiKeys'];

/**
 * What this app knows, over what the file has besides. A setting of a newer version stays there: somebody who goes back
 * a version, or has the app from the website and from the Store, finds it again.
 */
export function keepingOthers(saved: unknown, now: Saved): Saved {
  const had = isObject(saved) ? Object.fromEntries(Object.entries(saved).filter(([name]) => !SECRET.includes(name))) : {};
  return { ...had, ...now, prefs: { ...(isObject(had.prefs) ? had.prefs : {}), ...(isObject(now.prefs) ? now.prefs : {}) } };
}
