import { invoke } from '@tauri-apps/api/core';
import { APP_CONFIG } from '@/config';
import { getDeviceId } from '@/utils/deviceId';
import { appHeader } from './appTag';
import { sentencesOf, type Spoken } from '@/utils/wordMap';
import { withTimeout } from './openai';

/** The newest dictations, from the history on this computer. */
export const dictations = () => invoke<Spoken[]>('history_dictations');

export interface Wrong { heard: string; right: string }
export interface Looked {
  topics: { name: string; words: string[] }[];
  /** Probably misheard, and not answered yet. */
  wrong: Wrong[];
  /** The user said no to these: never asked about again. */
  fine: string[];
}

const KEY = 'vt-word-map';
export const NOT_LOOKED: Looked = { topics: [], wrong: [], fine: [] };

export function readLooked(): Looked {
  try {
    const raw = JSON.parse(localStorage.getItem(KEY) ?? '{}') as Partial<Looked>;
    const list = <T,>(v: T[] | undefined) => (Array.isArray(v) ? v : []);
    return {
      topics: list(raw.topics).filter((t) => typeof t?.name === 'string' && Array.isArray(t.words)),
      wrong: list(raw.wrong).filter((w) => typeof w?.heard === 'string' && typeof w.right === 'string'),
      fine: list(raw.fine).filter((w) => typeof w === 'string'),
    };
  } catch {
    return NOT_LOOKED;
  }
}
export function saveLooked(l: Looked): void {
  try { localStorage.setItem(KEY, JSON.stringify(l)); } catch { /* asked again */ }
}
/** With the history its words go, too. */
export const forgetLooked = () => { try { localStorage.removeItem(KEY); } catch { /* nothing there */ } };

export class NoMoreToday extends Error {}

const MOST_SENTENCES = 200;
const MOST_LETTERS = 13_000;

/** So much of what was said lately as the server takes: each sentence once, none that says nothing. */
export function lately(all: Spoken[]): string[] {
  const out: string[] = [], had = new Set<string>();
  let letters = 0;
  for (const s of all) for (const one of sentencesOf(s.text)) {
    const text = one.slice(0, 600), key = text.toLowerCase();
    if (text.length < 12 || had.has(key)) continue;
    if (out.length === MOST_SENTENCES || letters + text.length > MOST_LETTERS) return out;
    had.add(key);
    out.push(text);
    letters += text.length;
  }
  return out;
}

/** An AI on our server looks through them. Only when the user asked for it. */
export async function lookThrough(sentences: string[], words: string[], lang: string): Promise<Pick<Looked, 'topics' | 'wrong'>> {
  const res = await fetch(`${APP_CONFIG.API_URL}/api/words`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-Device-Id': getDeviceId(), ...appHeader() },
    body: JSON.stringify({ lang, sentences, words: words.map((w) => w.slice(0, 60)) }),
    signal: withTimeout(undefined, 55_000),
  });
  if (res.status === 429) throw new NoMoreToday();
  if (!res.ok) throw new Error(`server ${res.status}`);
  return (await res.json()) as Pick<Looked, 'topics' | 'wrong'>;
}
