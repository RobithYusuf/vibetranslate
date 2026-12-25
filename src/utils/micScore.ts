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
 * 0 to 100: how surely the words arrive. Measured with the recognisers of the app on spoken
 * sentences in Indonesian and English: being quiet changed no word (down to 45 dB quieter); wrong
 * words began when the voice was only 5 dB over the room, or when nearly all of it was cut off.
 * A real room echoes, so the marks go down well before that.
 */
export function micScore(h: Heard): MicScore {
  if (h.voiceDb === null) {
    return { score: 0, grade: 'poor', verdict: h.noiseDb !== null && h.noiseDb <= -99 ? 'dead' : 'unheard' };
  }
  const over = h.voiceDb - (h.noiseDb ?? h.voiceDb - 10);
  const clear = between(over, [[0, 10], [5, 40], [10, 62], [20, 90], [30, 100]]);
  const cut = between(h.clipped, [[0.05, 0], [0.5, 20], [0.9, 50]]);
  const faint = between(-h.voiceDb, [[55, 0], [65, 25]]);
  const score = Math.max(1, Math.round(clear - cut - faint));
  const worst = Math.max(100 - clear, cut, faint);
  const verdict: MicVerdict = score >= 85 ? 'good' : worst === cut ? 'cut' : worst === faint ? 'faint' : 'noisy';
  return { score, grade: score >= 85 ? 'great' : score >= 65 ? 'good' : score >= 45 ? 'fair' : 'poor', verdict };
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

/** What is known of a microphone after one more dictation: most of the old, some of the new. */
export function learned(before: Heard | undefined, now: Heard): Heard | undefined {
  // Too short to say anything, or never quiet enough to tell the room.
  if (now.voiceDb === null || now.noiseDb === null || now.spokenMs < 1500) return before;
  if (!before || before.voiceDb === null || before.noiseDb === null) return now;
  const mix = (a: number, b: number) => Math.round((a * 0.7 + b * 0.3) * 10) / 10;
  return { ...now, voiceDb: mix(before.voiceDb, now.voiceDb), noiseDb: mix(before.noiseDb, now.noiseDb) };
}
