import { isSkin, readSkin, type Skin } from '@/skins/skins';

// What was chosen for the bird on the screen (Settings › Appearance). Every window of the app shares this storage.
export const SIZES = { small: 84, medium: 112, big: 146 } as const;
export type MascotSize = keyof typeof SIZES;
/** How high each of them is for its width: a hat makes it taller (scripts/test-skins.mjs compares it with the pictures). */
export const TALL: Record<Skin, number> = { emerald: 0.614, ocean: 0.75, sunset: 0.588, rose: 0.617, gold: 0.745, christmas: 0.886, newyear: 0.769, ramadan: 0.619 };
/** Seconds between two acts, about. */
export const OFTEN = { often: 6, sometimes: 28, never: Infinity } as const;
export type Often = keyof typeof OFTEN;

/** What it sits in at an edge: the black of a notch, a see-through one, or nothing at all. */
export const PANELS = ['black', 'glass', 'none'] as const;
export type Panel = (typeof PANELS)[number];

export interface MascotLook {
  size: MascotSize;
  /** 'same': dressed like the app. */
  costume: 'same' | Skin;
  often: Often;
  /** At an edge it goes back into it when nobody needs it. */
  rests: boolean;
  /** Its buttons come out when the mouse is on it. */
  quick: boolean;
  /** It looks after the mouse. Without, it looks about as it likes. */
  follows: boolean;
  panel: Panel;
}

export const LOOK_KEY = 'vt-mascot-look';
const USUAL: MascotLook = { size: 'medium', costume: 'same', often: 'often', rests: true, quick: true, follows: true, panel: 'black' };

export function sanitizeLook(raw: unknown): MascotLook {
  const v = (raw && typeof raw === 'object' ? raw : {}) as Partial<MascotLook>;
  return {
    size: v.size && v.size in SIZES ? v.size : USUAL.size,
    costume: isSkin(v.costume) ? v.costume : 'same',
    often: v.often && v.often in OFTEN ? v.often : USUAL.often,
    rests: v.rests !== false,
    quick: v.quick !== false,
    follows: v.follows !== false,
    panel: v.panel && PANELS.includes(v.panel) ? v.panel : USUAL.panel,
  };
}

export function readLook(): MascotLook {
  try { return sanitizeLook(JSON.parse(localStorage.getItem(LOOK_KEY) ?? 'null')); } catch { return USUAL; }
}
export function saveLook(look: MascotLook): void {
  try { localStorage.setItem(LOOK_KEY, JSON.stringify(look)); } catch { /* it lasts until the window closes */ }
}
export const costumeOf = (look: MascotLook): Skin => (look.costume === 'same' ? readSkin() : look.costume);
