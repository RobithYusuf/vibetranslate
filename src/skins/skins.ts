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

const POPUP_KEY = 'vibetranslate_popup_skin';
/** What the popups wear: the same as the app, or one of their own ('emerald': plain). */
export type PopupSkin = 'same' | Skin;

export function readPopupChoice(): PopupSkin {
  try {
    const v = localStorage.getItem(POPUP_KEY);
    return isSkin(v) ? v : 'same';
  } catch {
    return 'same';
  }
}

export const readPopupSkin = (): Skin => {
  const own = readPopupChoice();
  return own === 'same' ? readSkin() : own;
};

export function savePopupChoice(own: PopupSkin): void {
  try { localStorage.setItem(POPUP_KEY, own); } catch { /* it lasts until the window closes */ }
  window.dispatchEvent(new Event('vt-theme'));
}

/** What this window wears: the popups have pages of their own (App.tsx). */
export const windowSkin = (): Skin => (/^#\/(recording|loading|popup|transcript)/.test(window.location.hash) ? readPopupSkin() : readSkin());

export function saveSkin(skin: Skin): void {
  try { localStorage.setItem(KEY, skin); } catch { /* it lasts until the window closes */ }
  document.documentElement.dataset.skin = skin;
  window.dispatchEvent(new Event('vt-theme'));
}

/** A change of one of these in another window concerns this one. */
export const isSkinKey = (key: string | null): boolean => key === KEY || key === POPUP_KEY;
