import { invoke } from '@tauri-apps/api/core';
import { downloadModels, missingModels } from '@/services/models';
import { readSubtitlePrefs, VOICE } from '@/services/subtitlePrefs';
import { canSay, isSpoken } from '@/utils/spokenLanguages';
import { spokenParts } from '@/utils/speaking';

/** Whether the voice of the app, the one that speaks the subtitles, knows this language. */
export const ownVoiceSays = (lang: string): boolean => isSpoken(lang) && canSay(lang);

let fetching: Promise<void> | null = null;
const hearing = new Set<(part: number) => void>();

/** Its model, fetched once; `onPart` hears how much of it is there, from 0 to 1. */
export async function ownVoiceReady(onPart: (part: number) => void): Promise<void> {
  if (!fetching && !(await missingModels([VOICE])).length) return;
  hearing.add(onPart);
  fetching ??= downloadModels([VOICE], (part) => hearing.forEach((hear) => hear(part))).finally(() => { fetching = null; });
  try { await fetching; } finally { hearing.delete(onPart); }
}

export interface Spoken { /** True: said to the end. */ done: Promise<boolean>; stop: () => void }

/**
 * Says `text`, a few sentences at a time: the next ones are made while the ones before are heard. The
 * same one speaks as over a film, a woman unless a man was chosen there.
 */
export function sayWithOwnVoice(text: string, lang: string, slow: boolean, onStart: () => void): Spoken {
  const low = readSubtitlePrefs().spoke === 'low';
  // Short first, so that it begins soon.
  const parts = spokenParts(text, 160);
  const make = (i: number): Promise<ArrayBuffer> | null => {
    if (i >= parts.length) return null;
    const made = invoke<ArrayBuffer>('say_aloud', { text: parts[i], lang, low, speed: slow ? 0.7 : 1 });
    made.catch(() => {}); // heard of when its turn comes
    return made;
  };
  let over = false;
  let end: (() => void) | undefined;
  const play = (wav: ArrayBuffer, first: boolean) => new Promise<void>((ok, bad) => {
    const url = URL.createObjectURL(new Blob([wav], { type: 'audio/wav' }));
    const sound = new Audio(url);
    const leave = (then: () => void) => () => { end = undefined; sound.pause(); URL.revokeObjectURL(url); then(); };
    end = leave(ok);
    sound.onplaying = () => { if (first) onStart(); };
    sound.onended = leave(ok);
    sound.onerror = leave(() => bad(new Error('the sound could not be played')));
    sound.play().catch((e) => leave(() => bad(e))());
  });
  const done = (async () => {
    let next = make(0);
    for (let i = 0; next && !over; i++) {
      const wav = await next;
      if (over) break;
      next = make(i + 1);
      await play(wav, i === 0);
    }
    return !over;
  })();
  return { done, stop: () => { over = true; end?.(); } };
}
