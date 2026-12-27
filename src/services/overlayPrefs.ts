import { DEFAULT_LOOK, lookOf, type Look } from '@/overlay/look';
import { HEARD, isSpoken, type Spoken } from '@/utils/spokenLanguages';
import { translationModels } from './localTranslator';
import type { ModelNeed } from './models';

export type OverlayShows = 'said' | 'translated' | 'both';

export interface OverlayPrefs {
  /** In the address a streaming program opens: who does not know it hears nothing. */
  key: string;
  from: Spoken;
  to: Spoken;
  shows: OverlayShows;
  look: Look;
}

/** Shared by the Settings and the hidden page that works for the overlay. */
const KEY = 'vt-overlay';
/** src-tauri/src/overlay.rs, PORT. */
export const addressOf = (p: OverlayPrefs) => `http://127.0.0.1:7790/?k=${p.key}`;
/** Told to the hidden page when something was chosen. */
export const OVERLAY_CHANGED = 'overlay-changed';

export const otherLanguage = (l: Spoken): Spoken => (l === 'en' ? 'id' : 'en');

export function readOverlayPrefs(uiLanguage: string): OverlayPrefs {
  let raw: Partial<OverlayPrefs> = {};
  try { raw = JSON.parse(localStorage.getItem(KEY) ?? '{}') as Partial<OverlayPrefs>; } catch { /* as new */ }
  const from = isSpoken(raw.from) ? raw.from : uiLanguage === 'id' ? 'id' : 'en';
  const known = typeof raw.key === 'string' && /^[A-Za-z0-9-]{16,64}$/.test(raw.key);
  const p: OverlayPrefs = {
    key: known ? raw.key! : crypto.randomUUID(),
    from,
    to: isSpoken(raw.to) && raw.to !== from ? raw.to : otherLanguage(from),
    shows: raw.shows === 'translated' || raw.shows === 'both' ? raw.shows : 'said',
    look: raw.look ? lookOf(raw.look) : { ...DEFAULT_LOOK },
  };
  if (!known) saveOverlayPrefs(p);
  return p;
}

export function saveOverlayPrefs(p: OverlayPrefs): void {
  try { localStorage.setItem(KEY, JSON.stringify(p)); } catch { /* asked again next time */ }
}

export function overlayModels(p: Pick<OverlayPrefs, 'from' | 'to' | 'shows'>): ModelNeed[] {
  const [id, mb] = HEARD[p.from];
  return [{ id, mb }, ...(p.shows === 'said' ? [] : translationModels(p.from, p.to))];
}
