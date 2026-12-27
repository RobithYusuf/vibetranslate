/** How the app is dressed (Settings › Appearance). 'emerald' is the one it always had. */
export const SKINS = ['emerald', 'ocean', 'sunset', 'rose', 'gold', 'christmas', 'newyear', 'ramadan'] as const;
export type Skin = (typeof SKINS)[number];
export const isSkin = (v: unknown): v is Skin => (SKINS as readonly unknown[]).includes(v);

const KEY = 'vibetranslate_skin';

/** Every window of the app shares this storage, as with light and dark (settings/theme.ts). */
export function readSkin(): Skin {
  try {
    const v = localStorage.getItem(KEY);
    return isSkin(v) ? v : 'emerald';
  } catch {
    return 'emerald';
  }
}

/** The popups come in two kinds: those of the voice, and those of a text that is translated. */
export type PopupPart = 'voice' | 'text';
const POPUP_KEYS: Record<PopupPart, string> = { voice: 'vibetranslate_popup_skin', text: 'vibetranslate_text_popup_skin' };
/** What they wear: the same as the app, or something of their own ('emerald': plain). */
export type PopupSkin = 'same' | Skin;

export function readPopupChoice(part: PopupPart = 'voice'): PopupSkin {
  try {
    // They had one choice together before.
    const v = localStorage.getItem(POPUP_KEYS[part]) ?? localStorage.getItem(POPUP_KEYS.voice);
    return isSkin(v) ? v : 'same';
  } catch {
    return 'same';
  }
}

export const readPopupSkin = (part: PopupPart = 'voice'): Skin => {
  const own = readPopupChoice(part);
  return own === 'same' ? readSkin() : own;
};

export function savePopupChoice(own: PopupSkin, part: PopupPart = 'voice'): void {
  try {
    // From now on the other one is a choice of its own.
    if (part === 'voice' && localStorage.getItem(POPUP_KEYS.text) === null) localStorage.setItem(POPUP_KEYS.text, readPopupChoice('text'));
    localStorage.setItem(POPUP_KEYS[part], own);
  } catch { /* it lasts until the window closes */ }
  window.dispatchEvent(new Event('vt-theme'));
}

const NOTICE_KEY = 'vibetranslate_notice_plain';
/** The short messages in Settings and the window of an update wear the theme too, with its bird. */
export function readNoticeDressed(): boolean {
  try { return localStorage.getItem(NOTICE_KEY) === null; } catch { return true; }
}
export function saveNoticeDressed(on: boolean): void {
  try { if (on) localStorage.removeItem(NOTICE_KEY); else localStorage.setItem(NOTICE_KEY, '1'); } catch { /* as it was the next time */ }
  window.dispatchEvent(new Event('vt-theme'));
}

/** What this window wears: the popups have pages of their own (App.tsx). */
export const windowSkin = (): Skin => {
  const page = window.location.hash;
  return /^#\/(recording|transcript)/.test(page) ? readPopupSkin('voice') : /^#\/(loading|popup)/.test(page) ? readPopupSkin('text') : readSkin();
};

export function saveSkin(skin: Skin): void {
  try { localStorage.setItem(KEY, skin); } catch { /* it lasts until the window closes */ }
  document.documentElement.dataset.skin = skin;
  window.dispatchEvent(new Event('vt-theme'));
}

/** A change of one of these in another window concerns this one. */
export const isSkinKey = (key: string | null): boolean => key === KEY || key === NOTICE_KEY || Object.values(POPUP_KEYS).includes(key ?? '');
