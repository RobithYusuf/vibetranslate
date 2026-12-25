import { PARTS_END, joins } from './joins.ts';
import { COMMA, PER_WORD, STOP, bare, dense, pieces, together } from './script.ts';

const words = (s: string) => pieces(s).filter((w) => bare(w));

/**
 * An interpreter does not wait for the full stop: what is said is taken in parts that can stand by
 * themselves, so that the spoken translation stays close behind the film.
 */
export class SpeechCutter {
  /** Words of the open sentence that were given out already. */
  private taken: string[] = [];
  private from: string;
  private dense: boolean;
  /** A part has at least this many words, … */
  private least: number;
  /** … this many have to follow it (the newest words still change), … */
  private more: number;
  /** … from here on a joining word will do for want of a comma, … */
  private long: number;
  /** … and this is as much as one can hold in one's head: it is cut wherever it is. */
  private most: number;
  /** So many words are compared to find the place again. */
  private same: number;

  constructor(from: string) {
    this.from = from;
    this.dense = dense(from);
    const [least, more, long, most, same] = [5, 3, 11, 20, 4].map((n) => (this.dense ? Math.round(n * PER_WORD) : n));
    [this.least, this.more, this.long, this.most, this.same] = [least, more, long, most, same];
  }

  /** What was heard (SubtitleFlow.hear gets the same). Returns what can be translated and said now. */
  hear(said: string[], open: string): string[] {
    const out: string[] = [];
    for (const sentence of said) {
      const all = words(sentence);
      const over = this.beyond(all);
      const rest = over ? [] : all.slice(this.after(all));
      this.taken = over ?? [];
      for (let at = 0; at < rest.length;) {
        const n = rest.length - at > this.most ? this.cut(rest.slice(at), 0) || rest.length - at : rest.length - at;
        out.push(together(rest.slice(at, at + n)));
        at += n;
      }
    }
    const all = words(open);
    const rest = all.slice(this.after(all));
    const n = this.cut(rest, this.more);
    if (n) {
      out.push(together(rest.slice(0, n)));
      this.taken = all.slice(0, all.length - rest.length + n).map(bare);
    }
    return out;
  }

  /** How many words at the beginning make a part; 0: none yet. */
  private cut(rest: string[], after: number): number {
    const { least, most, long, from } = this;
    const last = Math.min(rest.length - after, most);
    for (let i = last; i >= least; i--) if (STOP.test(rest[i - 1]) || /[;:；：][\]"”’)]*$/.test(rest[i - 1])) return i;
    for (let i = last; i >= least; i--) if (COMMA.test(rest[i - 1])) return i;
    if (rest.length - after < long) return 0;
    const ends = (i: number) => (this.dense ? PARTS_END.test(rest.slice(Math.max(0, i - 6), i).map(bare).join('')) : joins(bare(rest[i]), from));
    for (let i = last; i >= least; i--) if (ends(i)) return i;
    return rest.length - after >= most ? last : 0;
  }

  /** The sentence ended earlier than it seemed, and what was given out goes on into the next one:
   *  the words of that. Null when it does not. */
  private beyond(all: string[]): string[] | null {
    const { taken } = this;
    const more = taken.length - all.length;
    if (more <= 0 || !all.length) return null;
    const last = all.slice(this.dense ? -5 : -2).map(bare);
    for (const off of [0, 1, -1, 2, -2]) {
      const at = all.length + off;
      if (at >= last.length && at <= taken.length && last.every((w, k) => taken[at - last.length + k] === w)) return taken.slice(at);
    }
    // Corrected beyond recognition. Many words more than it has: they belong to what follows.
    return more >= this.more ? taken.slice(all.length) : null;
  }

  /** Where in this (perhaps corrected) sentence what was given out ends. */
  private after(all: string[]): number {
    const { taken, same: most } = this;
    if (!taken.length) return 0;
    let best = Math.min(taken.length, all.length), score = 0;
    for (let at = Math.max(1, taken.length - most); at <= Math.min(all.length, taken.length + most); at++) {
      let same = 0;
      for (let k = 1; k <= most && k <= at && k <= taken.length; k++) if (bare(all[at - k]) === taken[taken.length - k]) same += k === 1 ? 1.5 : 1;
      const now = same - Math.abs(at - taken.length) * 0.1;
      if (now > score) { score = now; best = at; }
    }
    return best;
  }
}
