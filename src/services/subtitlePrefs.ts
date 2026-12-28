import { HEARD, isSpoken, type Spoken } from '@/utils/spokenLanguages';
import { isMac } from '@/utils/helpers';
import { translationModels } from './localTranslator';
import type { ModelNeed } from './models';

export type SubtitleSize = 's' | 'm' | 'l';

/** Two lines of some 45 letters, like the subtitles of a film: read without moving the head. */
export const SIZES = {
  s: { px: 17, width: 480 },
  m: { px: 22, width: 620 },
  l: { px: 29, width: 800 },
} as const;
/** How far it can be dragged. */
const WIDTHS = [340, 1400] as const;
const LETTERS = [13, 48] as const;
/** Left and right of the text. */
export const BESIDE = 22;

/** How many letters surely fit in one line. */
export const lettersIn = (width: number, px: number) => Math.max(12, Math.floor((width - 2 * BESIDE) / (px * 0.565)));

/** An edge dragged by `by` makes it wider on both sides, so that it stays in the middle of the film; a
 *  corner takes the letters along. */
export function dragged(from: { width: number; px: number }, by: number, corner: boolean): { width: number; px: number } {
  const within = (n: number, [least, most]: readonly [number, number]) => Math.min(most, Math.max(least, n));
  const width = within(from.width + 2 * by, WIDTHS);
  if (!corner) return { width: Math.round(width), px: from.px };
  const px = within((from.px * width) / from.width, LETTERS);
  return { width: Math.round(within((from.width * px) / from.px, WIDTHS)), px: Math.round(px * 10) / 10 };
}

/** Behind the words: a strip per line, one box around them all, or only a shadow. */
export type SubtitleLook = 'lines' | 'box' | 'bare';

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
  /** The last one that spoke: switched on again, it is that one. */
  spoke?: Exclude<SubtitleVoice, 'off'>;
  size: SubtitleSize;
  /** The user dragged an edge or a corner: its width and its letters since. Not set: those of `size`. */
  own?: { width: number; px: number };
  /** What the words stand on (a Mac, where the window can be see-through; elsewhere it is the box). */
  look: SubtitleLook;
  /** Only what this app plays; not set: everything (a Mac). */
  app?: { id: string; name: string };
  /** Read the subtitle the film itself shows, so that ours is not later than it (services/shownFollower.ts).
   *  Not set: the user has not been asked yet, and it is not read. */
  read?: boolean;
  /** Where the window was left. */
  at?: [number, number];
}

const KEY = 'vt-subtitles';
/** Told to the other window that shows these choices. */
export const SUBTITLES_CHANGED = 'subtitles-changed';
export const DEFAULTS: SubtitlePrefs = { from: 'en', translate: true, original: false, voice: 'off', size: 'm', look: 'lines' };

/** Until 1.0.114 it was this wide, and its place is that of its left edge. */
const ONCE = { s: 670, m: 810, l: 1010 } as const;
const WRITTEN = 2;

/** A place on the screen is counted in points on a Mac and in dots elsewhere. */
export const dots = () => (isMac() ? 1 : window.devicePixelRatio);

const speaks = (v: unknown): Exclude<SubtitleVoice, 'off'> | undefined => (v === 'auto' || v === 'high' || v === 'low' ? v : undefined);

/** These choices with something changed in them. */
export function changed(p: SubtitlePrefs, next: Partial<SubtitlePrefs>): SubtitlePrefs {
  const now = { ...p, ...next };
  return { ...now, spoke: speaks(now.voice) ?? speaks(p.voice) ?? p.spoke };
}

export function readSubtitlePrefs(): SubtitlePrefs {
  try {
    const raw = JSON.parse(localStorage.getItem(KEY) ?? '{}') as Partial<SubtitlePrefs> & { v?: number };
    const { at, app, own } = raw;
    const size = raw.size === 's' || raw.size === 'l' ? raw.size : 'm';
    const known = Array.isArray(at) && at.length === 2 && at.every(Number.isFinite) ? at : undefined;
    const aside = raw.v === WRITTEN ? 0 : ((ONCE[size] - SIZES[size].width) / 2) * dots();
    return {
      from: isSpoken(raw.from) ? raw.from : 'en',
      to: isSpoken(raw.to) ? raw.to : undefined,
      translate: raw.translate !== false,
      original: raw.original === true,
      voice: speaks(raw.voice) ?? 'off',
      spoke: speaks(raw.voice) ?? speaks(raw.spoke),
      size,
      own: own && Number.isFinite(own.width) && Number.isFinite(own.px) ? dragged(own, 0, true) : undefined,
      look: raw.look === 'box' || raw.look === 'bare' ? raw.look : 'lines',
      read: typeof raw.read === 'boolean' ? raw.read : undefined,
      app: typeof app?.id === 'string' && app.id && typeof app.name === 'string' ? { id: app.id, name: app.name } : undefined,
      at: known && [known[0] + aside, known[1]],
    };
  } catch {
    return { ...DEFAULTS };
  }
}

export function saveSubtitlePrefs(p: SubtitlePrefs): void {
  try {
    localStorage.setItem(KEY, JSON.stringify({ ...p, v: WRITTEN }));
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

/** Speaks the translation. The words do not wait for it. */
export const VOICE: ModelNeed = { id: 'voice', mb: 145 };

/** The models these choices need (src-tauri/src/stt.rs), with their size in MB. `to` null: no translation. */
export function subtitleModels(p: { from: Spoken; to: Spoken | null }): ModelNeed[] {
  const [id, mb] = HEARD[p.from];
  return [{ id, mb }, WHICH_LANGUAGE, ...(p.to ? translationModels(p.from, p.to) : [])];
}

const ASKED = 'vt-subtitles-asked';
/** Whether to ask if the film's own subtitle may be read. Without an answer it is asked three times. */
export function askToRead(): boolean {
  try {
    const times = Number(localStorage.getItem(ASKED)) || 0;
    if (readSubtitlePrefs().read !== undefined || times >= 3) return false;
    localStorage.setItem(ASKED, String(times + 1));
    return true;
  } catch {
    return false;
  }
}

/** What most films speak. The others come when they are chosen. */
const POPULAR: Spoken[] = ['en', 'id', 'ja', 'ko', 'zh'];
const FETCHED = 'vt-subtitles-fetched';

const fetched = (): string[] => {
  try {
    const all: unknown = JSON.parse(localStorage.getItem(FETCHED) ?? '[]');
    return Array.isArray(all) ? all.filter((id): id is string => typeof id === 'string') : [];
  } catch {
    return [];
  }
};

/** The models with which those can be listened to and translated, each only once: what the user has
 *  deleted since does not come back by itself. */
export function popularModels(to: Spoken): ModelNeed[] {
  const had = fetched(), all = new Map<string, ModelNeed>();
  for (const from of POPULAR) for (const m of subtitleModels({ from, to: from === to ? null : to })) if (!had.includes(m.id)) all.set(m.id, m);
  return [...all.values()];
}

export function rememberFetched(id: string): void {
  try {
    localStorage.setItem(FETCHED, JSON.stringify([...new Set([...fetched(), id])]));
  } catch { /* then it is looked for again */ }
}
