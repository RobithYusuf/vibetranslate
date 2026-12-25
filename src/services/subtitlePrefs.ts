import { HEARD, isSpoken, type Spoken } from '@/utils/spokenLanguages';
import { translationModels } from './localTranslator';
import type { ModelNeed } from './models';

export type SubtitleVoice = 'off' | 'auto' | 'high' | 'low';

/** What the user chose in the subtitle window. Kept by that window itself (every window of the app
 *  shares this storage), so that it never writes over the settings an open Settings page holds. */
export interface SubtitlePrefs {
  /** The language that is listened to. */
  from: Spoken;
  /** The language it is translated into, once somebody chose one (intoLanguage). */
  to?: Spoken;
  /** Off: the words as they are said. */
  translate: boolean;
  /** The words themselves in small under the translation. */
  original: boolean;
  /** The translation spoken over the film: like the one who speaks there, a woman or a man. */
  voice: SubtitleVoice;
  size: 's' | 'm' | 'l';
  /** Only the words over the film, without the dark box (a Mac, where the window can be see-through). */
  plain: boolean;
  /** Only what this app plays; not set: everything (a Mac). */
  app?: { id: string; name: string };
  /** Where the window was left. */
  at?: [number, number];
}

const KEY = 'vt-subtitles';
export const DEFAULTS: SubtitlePrefs = { from: 'en', translate: true, original: false, voice: 'off', size: 'm', plain: false };

export function readSubtitlePrefs(): SubtitlePrefs {
  try {
    const raw = JSON.parse(localStorage.getItem(KEY) ?? '{}') as Partial<SubtitlePrefs>;
    const { at, app } = raw;
    return {
      from: isSpoken(raw.from) ? raw.from : 'en',
      to: isSpoken(raw.to) ? raw.to : undefined,
      translate: raw.translate !== false,
      original: raw.original === true,
      voice: raw.voice === 'auto' || raw.voice === 'high' || raw.voice === 'low' ? raw.voice : 'off',
      size: raw.size === 's' || raw.size === 'l' ? raw.size : 'm',
      plain: raw.plain === true,
      app: typeof app?.id === 'string' && app.id && typeof app.name === 'string' ? { id: app.id, name: app.name } : undefined,
      at: Array.isArray(at) && at.length === 2 && at.every(Number.isFinite) ? at : undefined,
    };
  } catch {
    return { ...DEFAULTS };
  }
}

export function saveSubtitlePrefs(p: SubtitlePrefs): void {
  try {
    localStorage.setItem(KEY, JSON.stringify(p));
  } catch { /* it is asked again next time */ }
}

/** What it is translated into: the user's choice, else their own language, else the other of the two. */
export function intoLanguage(from: Spoken, to: Spoken | undefined, uiLanguage: string): Spoken {
  if (to && to !== from) return to;
  if (from === 'en' || from === 'id') return from === 'en' ? 'id' : 'en';
  return uiLanguage === 'id' ? 'id' : 'en';
}

/** Tells when another language is spoken than the one that is listened to (src-tauri/src/which_language.rs). */
const WHICH_LANGUAGE: ModelNeed = { id: 'which-language', mb: 4 };

/** The models these choices need (src-tauri/src/stt.rs), with their size in MB. `to` null: no translation. */
export function subtitleModels(p: { from: Spoken; to: Spoken | null; speak: boolean }): ModelNeed[] {
  const [id, mb] = HEARD[p.from];
  return [{ id, mb }, WHICH_LANGUAGE, ...(p.to ? translationModels(p.from, p.to) : []), ...(p.speak ? [{ id: 'voice', mb: 145 }] : [])];
}
