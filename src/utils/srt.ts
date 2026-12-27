import { phrases } from './filmPlan.ts';
import { width } from './script.ts';

/** Two lines of this many letters are read at a glance, as in a film. */
const ROOM = 42;
/** A short word would flash by: it stands at least so long, if nothing else is said meanwhile. */
const LEAST = 1.2;

const clock = (s: number) => {
  const ms = Math.max(0, Math.round(s * 1000));
  const two = (n: number) => String(Math.floor(n)).padStart(2, '0');
  return `${two(ms / 3_600_000)}:${two((ms / 60_000) % 60)}:${two((ms / 1000) % 60)},${String(ms % 1000).padStart(3, '0')}`;
};

/** Sentences with their times (seconds), as a subtitle file that every player opens beside the video. */
export function srtOf(said: readonly (readonly [text: string, from: number, to: number])[]): string {
  const cues = said.flatMap(([text, from, to], i) => {
    const lines = phrases(text, ROOM);
    const pages = Array.from({ length: Math.ceil(lines.length / 2) }, (_, n) => lines.slice(2 * n, 2 * n + 2));
    const next = said[i + 1]?.[1] ?? Infinity;
    const end = Math.max(to, Math.min(from + LEAST * pages.length, next));
    // A long sentence takes several, each for as long as its share of the letters.
    const whole = pages.reduce((n, p) => n + width(p.join(' ')), 0) || 1;
    let at = from;
    return pages.map((p) => {
      const begin = at;
      at += ((end - from) * width(p.join(' '))) / whole;
      return { begin, end: at, text: p.join('\n') };
    });
  });
  return cues.map((c, i) => `${i + 1}\n${clock(c.begin)} --> ${clock(c.end)}\n${c.text}\n`).join('\n');
}
