import { joins } from './joins.ts';
import { COMMA, STOP, bare, pieces, together, width } from './script.ts';

/** One line on the screen: the sentence it belongs to, and which of its lines it is. It stays the same one
 *  while words are added to it. */
export interface Row { of: number; at: number; text: string }

/** So many letters in a line at most, however wide the window is: more is not read at one glance. */
export const GLANCE = 38;
/** … but the last word of a sentence does not go alone to the next line for a few letters more. */
const LAST_WORD = 8;

/** A line this full (parts of it) ends at a comma, … */
const AT_COMMA = 0.55;
/** … and this full before a word that begins a new part. */
const AT_JOIN = 0.7;
/** A sentence shorter than this ("Yes.") shares its line with the next one. */
const SCRAP = 12;

/**
 * What is heard has no lines of its own: a long sentence, or several at once, filled the window from
 * edge to edge and ran through it. Here every line ends where one would take a breath. A word that is
 * on the screen never moves to another line: only where the next line begins is decided, word by word.
 */
export class Rows {
  /** Of each sentence the words that were there, and after how many of them its lines end. */
  private known = new Map<number, { words: string[]; ends: number[] }>();

  put(lines: { id: number; text: string }[], room: number, most = room): Row[] {
    const now: typeof this.known = new Map();
    const rows: Row[] = [];
    for (const { id, text } of lines) {
      const words = pieces(text), before = this.known.get(id);
      let same = 0;
      while (before && same < before.words.length && same < words.length && bare(before.words[same]) === bare(words[same])) same++;
      const ends = before?.ends.filter((e) => e <= same) ?? [];
      for (let from = ends[ends.length - 1] ?? 0; ;) {
        const end = lineEnd(words, from, Math.max(same, from), room, most);
        if (end === null) break;
        ends.push(end);
        from = end;
      }
      now.set(id, { words, ends });
      [...ends, words.length].forEach((end, i, all) => {
        const from = all[i - 1] ?? 0;
        if (end > from) rows.push({ of: id, at: i, text: together(words.slice(from, end)) });
      });
    }
    this.known = now;
    return rows;
  }
}

/** After how many words the line that begins with `from` is over; null: it is not. The first `seen` words
 *  are on the screen. */
function lineEnd(words: string[], from: number, seen: number, room: number, most: number): number | null {
  const whole = from === 0 || STOP.test(words[from - 1]);
  let best: number | null = null, least = Infinity;
  for (let i = from + 1; i < words.length; i++) {
    const full = width(together(words.slice(from, i))) / room;
    const ended = STOP.test(words[i - 1]) && (!whole || full * room >= SCRAP);
    // It would not fit any more: the best place so far that moves no word, else here.
    const next = width(together(words.slice(from, i + 1)));
    if (next > room && !(next <= most && !ended && STOP.test(words[i]))) return ended ? i : best ?? i;
    if (i < seen) continue;
    if (ended) return i;
    const breath = COMMA.test(words[i - 1]) && full >= AT_COMMA ? 1 : joins(bare(words[i])) && full >= AT_JOIN ? 2 : null;
    if (breath !== null && breath <= least) { least = breath; best = i; }
  }
  return best;
}

/** A letter needs this long before the line under it may come; every line stands there for two of them. */
const LETTER_MS = 28;
/** … and never less than this. */
const LEAST_MS = 450;

/**
 * Often much is certain at once, and then four lines came in one go: two of them were gone before anybody
 * could read them. Here they come one after the other, and faster the more of them wait.
 */
export class PacedRows {
  private rows = new Rows();
  private all: Row[] = [];
  /** The lowest line on the screen, and since when. */
  private low: Row | null = null;
  private since = 0;
  /** Somebody else shows the words now. */
  private away = false;
  private timer: ReturnType<typeof setTimeout> | undefined;
  private show: (rows: Row[]) => void;

  constructor(show: (rows: Row[]) => void) {
    this.show = show;
  }

  put(lines: { id: number; text: string }[], room: number): void {
    this.all = this.rows.put(lines, Math.min(room, GLANCE), Math.min(room, GLANCE + LAST_WORD));
    // What was heard meanwhile is long over: go on at its end.
    if (this.away) [this.low, this.since] = [this.all[this.all.length - 1] ?? null, performance.now()];
    this.away = false;
    this.go();
  }

  /** The film's own words stand there instead. */
  rest(): void {
    clearTimeout(this.timer);
    this.away = true;
    this.show([]);
  }

  end(): void {
    clearTimeout(this.timer);
  }

  private go(): void {
    clearTimeout(this.timer);
    const { all } = this, now = performance.now();
    if (!all.length) this.low = null;
    for (;;) {
      const { low } = this;
      const at = low ? all.filter((r) => r.of < low.of || (r.of === low.of && r.at <= low.at)).length - 1 : -1;
      const waiting = all.length - 1 - at;
      if (low && at >= 0) {
        const wait = waiting ? this.since + Math.max(LEAST_MS, (width(all[at].text) * LETTER_MS * 2) / (1 + waiting)) - now : 0;
        if (!waiting || wait > 0) {
          if (waiting) this.timer = setTimeout(() => this.go(), wait);
          return this.show(all.slice(0, at + 1));
        }
      }
      if (!waiting) return this.show([]);
      this.low = all[at + 1];
      this.since = now;
    }
  }
}
