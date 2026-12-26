/** What the app measured of a microphone (src-tauri/src/mic_level.rs), in dB below the loudest there is. */
export interface Heard {
  /** The voice; null when nobody spoke for long enough. */
  voiceDb: number | null;
  /** The room between the words; null when it was never quiet. */
  noiseDb: number | null;
  /** How much of the voice was too loud for the microphone, 0 to 1. */
  clipped: number;
  spokenMs: number;
}

/** What stands in the way most, or 'good'. */
export type MicVerdict = 'dead' | 'unheard' | 'cut' | 'noisy' | 'faint' | 'good';
export type MicGrade = 'great' | 'good' | 'fair' | 'poor';

export interface MicScore { score: number; grade: MicGrade; verdict: MicVerdict }

const between = (x: number, points: [number, number][]): number => {
  if (x <= points[0][0]) return points[0][1];
  for (let i = 1; i < points.length; i++) {
    const [x0, y0] = points[i - 1];
    const [x1, y1] = points[i];
    if (x <= x1) return y0 + ((x - x0) / (x1 - x0)) * (y1 - y0);
  }
  return points[points.length - 1][1];
};

/**
 * 0 to 100: how surely the words arrive. The best judge is the recogniser itself: `share` is how much
 * of the sentence it wrote down right. The sound alone counts when that is not known.
 *
 * Measured with the small models on the sentence of the check, in Indonesian and English, near and with
 * the echo of a room: every word was right down to 7 dB over a fan or hiss and nearly all at 5; with
 * people talking, from 8 dB on. Being quiet changed no word (down to 45 dB quieter), nor did half of it
 * cut off. The marks used to go down from 20 dB on, and said "words may come out wrong" where none did.
 */
export function micScore(h: Heard, share: number | null = null): MicScore {
  if (h.voiceDb === null) {
    return { score: 0, grade: 'poor', verdict: h.noiseDb !== null && h.noiseDb <= -99 ? 'dead' : 'unheard' };
  }
  const over = h.voiceDb - (h.noiseDb ?? h.voiceDb - 10);
  const clear = between(over, [[0, 5], [3, 30], [5, 58], [7, 78], [10, 90], [15, 97], [20, 100]]);
  const cut = between(h.clipped, [[0.05, 0], [0.5, 20], [0.9, 50]]);
  const faint = between(-h.voiceDb, [[55, 0], [65, 25]]);
  const sound = clear - cut - faint;
  const score = Math.max(1, Math.round(share === null ? sound : 0.75 * between(share, [[0, 0], [0.5, 35], [0.75, 65], [0.9, 88], [1, 100]]) + 0.25 * sound));
  const worst = Math.max(100 - clear, cut, faint);
  const verdict: MicVerdict = score >= 85 ? 'good' : worst === cut ? 'cut' : worst === faint ? 'faint' : 'noisy';
  return { score, grade: score >= 85 ? 'great' : score >= 65 ? 'good' : score >= 45 ? 'fair' : 'poor', verdict };
}

/** Between these a voice is just right, in dB as it is recorded, boost included. */
export const FITS: [from: number, to: number] = [-45, -12];
export const loudness = (db: number): 'faint' | 'fits' | 'loud' => (db < FITS[0] ? 'faint' : db > FITS[1] ? 'loud' : 'fits');

/** How tall the wave stands for a sound of so many dB, boost included: 0 to 1, even steps for even steps of
 *  loudness. Spoken as usual it reaches about half way up, and a loud voice the top. */
export const waveHeight = (db: number): number => Math.min(1, Math.max(0, (db + 58) / 44));

/** This much softer than usual and something has changed: the distance, a knob, the side one speaks to. */
export const softer = (h: Heard, usualDb: number | undefined): number | null =>
  h.voiceDb !== null && usualDb !== undefined && usualDb - h.voiceDb >= 10 ? Math.round(usualDb - h.voiceDb) : null;

export interface ReadWord { word: string; ok: boolean }

const plain = (word: string) => word.toLowerCase().replace(/[^\p{L}\p{N}]/gu, '');
/** The same word, or one letter beside it in a long one: "mikropon" is not a mishearing to tell anybody of. */
function same(a: string, b: string): boolean {
  if (a === b) return true;
  if (Math.min(a.length, b.length) < 5 || Math.abs(a.length - b.length) > 1) return false;
  let from = 0;
  while (from < a.length && a[from] === b[from]) from++;
  const [x, y] = [a.slice(from), b.slice(from)];
  return x.slice(1) === y.slice(1) || x === y.slice(1) || x.slice(1) === y;
}

/** How much of it was understood, for the marks. When the sentence is not in what was heard at all, either
 *  something else was said (a clear voice: the sound alone counts) or it was lost in the room. */
export function shareOf(h: Heard, words: ReadWord[] | null, understood: string | null): number | null {
  if (words) return words.filter((w) => w.ok).length / words.length;
  const near = h.voiceDb !== null && h.noiseDb !== null && h.voiceDb - h.noiseDb < 10;
  return understood !== null && near ? 0.3 : null;
}

/** The words of the sentence that was to be read, and which of them were understood. Null when so few
 *  were that something else was said. */
export function wordsRead(sentence: string, understood: string): ReadWord[] | null {
  const want = sentence.split(/\s+/).filter((w) => plain(w));
  const got = understood.split(/\s+/).map(plain).filter(Boolean);
  const best = Array.from({ length: want.length + 1 }, () => new Array<number>(got.length + 1).fill(0));
  for (let i = want.length - 1; i >= 0; i--) for (let j = got.length - 1; j >= 0; j--) {
    best[i][j] = same(plain(want[i]), got[j]) ? best[i + 1][j + 1] + 1 : Math.max(best[i + 1][j], best[i][j + 1]);
  }
  if (best[0][0] < want.length * 0.4) return null;
  let j = 0;
  return want.map((word, i) => {
    while (j < got.length && !same(plain(word), got[j]) && best[i][j + 1] === best[i][j]) j++;
    const ok = j < got.length && same(plain(word), got[j]) && best[i][j] === best[i + 1][j + 1] + 1;
    if (ok) j++;
    return { word, ok };
  });
}

export const MOST_BOOST = 24;
/** As loud as the boost makes a voice, and as loud as the room may get with it. */
const VOICE_AT = -20;
const ROOM_AT = -40;

/** How much louder this microphone should be made, in dB. */
export function boostFor(h: Pick<Heard, 'voiceDb' | 'noiseDb'>): number {
  if (h.voiceDb === null) return 0;
  const room = h.noiseDb === null ? MOST_BOOST : ROOM_AT - h.noiseDb;
  return Math.round(Math.min(MOST_BOOST, Math.max(0, Math.min(VOICE_AT - h.voiceDb, room))));
}

/** What is known of a microphone: how it was heard lately, and how loud the voice usually is there. */
export interface Known extends Heard { usualDb?: number }

/** What is known of a microphone after one more dictation: most of the old, some of the new. */
export function learned(before: Known | undefined, now: Heard): Known | undefined {
  // Too short to say anything, or never quiet enough to tell the room.
  if (now.voiceDb === null || now.noiseDb === null || now.spokenMs < 1500) return before;
  if (!before || before.voiceDb === null || before.noiseDb === null) return { ...now, usualDb: now.voiceDb };
  const mix = (a: number, b: number, some = 0.3) => Math.round((a * (1 - some) + b * some) * 10) / 10;
  // The usual follows slowly, so that a day on which all is softer can be told from it.
  return { ...now, voiceDb: mix(before.voiceDb, now.voiceDb), noiseDb: mix(before.noiseDb, now.noiseDb), usualDb: mix(before.usualDb ?? before.voiceDb, now.voiceDb, 0.1) };
}
