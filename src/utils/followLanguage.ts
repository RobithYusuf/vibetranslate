// "Automatic" live text: its model follows the language that is dictated. The two small models know one language
// each, so it is one of these two. The windows share this storage: the popup hears, Settings and the shortcut read.
import { inIndonesia } from './inIndonesia.ts';

export type Followed = 'id' | 'en';
/** `other`: so many dictations in a row were in the other language. */
export interface Following { now: Followed; other: number }

/** One sentence in English is a quotation; three dictations are another language. */
export const TURNS = 3;
export const FOLLOWING_KEY = 'vt-live-follows';

/** What one more dictation says. Nothing, when it was not clear (null). */
export function follow(was: Following, heard: Followed | null): Following {
  if (!heard) return was;
  return { now: was.now, other: heard === was.now ? 0 : was.other + 1 };
}
export const theOther = (lang: Followed): Followed => (lang === 'id' ? 'en' : 'id');

export function readFollowing(): Following {
  try {
    const v = JSON.parse(localStorage.getItem(FOLLOWING_KEY) ?? 'null') as Partial<Following> | null;
    if (v?.now === 'id' || v?.now === 'en') return { now: v.now, other: Number(v.other) || 0 };
  } catch { /* as at the beginning */ }
  return { now: inIndonesia() ? 'id' : 'en', other: 0 };
}

export function saveFollowing(f: Following): void {
  try { localStorage.setItem(FOLLOWING_KEY, JSON.stringify(f)); } catch { /* it is heard again */ }
}
