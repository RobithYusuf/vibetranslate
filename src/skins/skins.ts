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

export function saveSkin(skin: Skin): void {
  try { localStorage.setItem(KEY, skin); } catch { /* it lasts until the window closes */ }
  document.documentElement.dataset.skin = skin;
  window.dispatchEvent(new Event('vt-theme'));
}

export const SKIN_KEY = KEY;
