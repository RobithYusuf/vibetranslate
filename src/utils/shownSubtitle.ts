import { bare, pieces, together } from './script.ts';

/** A line of text that was read in the picture of the film's window; the place in parts of that window. */
export interface ReadLine { text: string; x: number; y: number; w: number; h: number }
/** What the film shows now. `is`: already in the language wanted, or in the one that is spoken. */
export interface Shown { id: number; text: string; is: 'to' | 'from' }

/** `alien`: not one word of it was said, although somebody spoke. */
interface Text { at: number; text: string; words: string[]; fits: 'to' | 'from' | null; alien: boolean }
/** What was heard: its words, and those of our translation. */
interface Said { at: number; from: Set<string>; to: Set<string> }
/** A place in the window where text comes and goes. */
interface Place { x: number; y: number; h: number; texts: Text[]; is: 'to' | 'from' | null; now: string; last: number; strange: number }

/** Words that were spoken count for a text that is shown this much earlier or later. */
const BEFORE = 4, AFTER = 9;
/** So many texts at one place have to fit what is said before it is believed: a menu never does, … */
const PROOF = 2;
/** … and so many in a row without a single word that was said end it. In two pieces of a film there were
 *  never more than two such lines of its own subtitle in a row, and six or more of another film's. */
const STRANGE = 4;
/** Nothing stood there for so long while so many words were said: the subtitles were switched off. */
const GONE_S = 12, GONE_WORDS = 20;
/** What was shown longer ago than this and did not get a voice stays without. */
const LATELY = 5;
/** Nobody says a line in less time than this. */
const LEAST = 0.8;
/** Too short to prove anything. */
const SHORT = 3;

const wordsOf = (text: string) => pieces(text).map(bare).filter(Boolean);

/**
 * Many films bring subtitles of their own, and those stand there when a sentence begins, while we can
 * only translate it when it was said. Which of all the text in a window is the subtitle? That which
 * says the same as the people in the film: in the language they speak, or in our own translation.
 */
export class ShownSubtitle {
  private places: Place[] = [];
  private said: Said[] = [];
  private voiced: Said[] = [];
  private found: Place | null = null;
  /** It stood here before nothing came for a while: an advertisement, a song. One line that fits will do. */
  private was: Place | null = null;
  private id = 0;
  private shown: Shown | null = null;
  private words = 0; // heard since something stood at the place we follow

  /** We know where the subtitle stands: what is heard need not be shown. */
  get leads(): boolean { return this.found !== null; }

  /** This was given to the voice by whoever listens, before we knew of the subtitle. */
  spoken(now: number, said: string, out: string): void {
    this.voiced = [...this.voiced.filter((s) => now - s.at < BEFORE + AFTER), { at: now, from: new Set(wordsOf(said)), to: new Set(wordsOf(out)) }];
  }

  /** The lines at our place that the voice did not get, the one that stands there included: they were
   *  shown when the sentence began, and it is heard only when it has ended. */
  untold(now: number): Omit<Shown, 'id'>[] {
    const texts = this.found?.texts ?? [], is = this.found?.is ?? 'from';
    const told = this.voiced.map((s) => {
      // The one it has most in common with: neighbours share a word or two. Nobody says a line in no time.
      let best = -1, most = 0;
      texts.forEach((t, i) => {
        const n = s.at < t.at + LEAST ? 0 : Math.max(...[s.from, s.to].map((said) => t.words.filter((w) => said.has(w)).length));
        if (n > most && n >= Math.min(2, t.words.length)) [best, most] = [i, n];
      });
      return best;
    });
    return texts.slice(Math.max(-1, ...told) + 1).filter((t) => t.text === this.found?.now || now - t.at < LATELY).map((t) => ({ text: t.text, is }));
  }

  /** Where it stands, for reading only that part of the window; null: look everywhere. */
  get where(): { y: number; h: number } | null { return this.found && { y: this.found.y, h: this.found.h }; }

  /** A sentence, or a part of one, was heard, and this is our translation of it. */
  heard(now: number, said: string, out: string): void {
    const from = new Set(wordsOf(said)), to = new Set(wordsOf(out));
    this.said = [...this.said.filter((s) => now - s.at < BEFORE + AFTER), { at: now, from, to }];
    this.words += from.size;
    // What was said is known only after the text was shown.
    for (const p of this.places) for (const t of p.texts) if (!t.fits && now - t.at < BEFORE + AFTER) this.weigh(t);
    this.judge();
    if (this.found && now - this.found.last > GONE_S && this.words > GONE_WORDS) {
      const was = this.found;
      this.lose();
      this.was = was;
    }
  }

  /** What stands in the window now. Returns the subtitle; null: there is none now, or we do not know it. */
  read(now: number, lines: ReadLine[]): Shown | null {
    const all = blocks(lines);
    this.places = this.places.filter((p) => p === this.found || now - p.last < 40);
    const seen = new Set<Place>();
    for (const b of all) {
      const p = this.places.find((q) => !seen.has(q) && here(q, b)) ?? this.add(b);
      seen.add(p);
      p.last = now;
      if (same(p.now, b.text)) continue;
      p.now = b.text;
      [p.x, p.y, p.h] = [b.x, b.y, b.h];
      const t: Text = { at: now, text: b.text, words: wordsOf(b.text), fits: null, alien: false };
      p.texts = [...p.texts, t].slice(-8);
      this.weigh(t);
    }
    for (const p of this.places) if (!seen.has(p)) p.now = '';
    this.judge();
    if (this.found?.now) this.words = 0;
    return this.stands();
  }

  /** What stood there at the last look. */
  stands(): Shown | null {
    const { found } = this;
    if (!found?.is || !found.now) return (this.shown = null);
    if (!this.shown || !same(this.shown.text, found.now)) {
      // One that grows word by word stays the same one.
      const more = this.shown && found.now.startsWith(this.shown.text);
      this.shown = { id: more ? this.id : ++this.id, text: found.now, is: found.is };
    }
    return this.shown;
  }

  private add(b: ReadLine): Place {
    const p: Place = { x: b.x, y: b.y, h: b.h, texts: [], is: null, now: '', last: 0, strange: 0 };
    this.places.push(p);
    return p;
  }

  private weigh(t: Text): void {
    if (t.words.length < SHORT) return;
    const near = this.said.filter((s) => s.at > t.at - BEFORE && s.at < t.at + AFTER);
    const both = (k: 'to' | 'from') => {
      const words = new Set(near.flatMap((s) => [...s[k]]));
      return t.words.filter((w) => words.has(w));
    };
    const from = both('from'), to = both('to'), all = t.words.length;
    t.alien = near.length > 0 && !from.length && !to.length;
    if (from.length >= 2 && from.length >= all * 0.6 && from.length > to.length) t.fits = 'from';
    // Two people translate one sentence differently: a third of the words, or two long ones, are the same.
    else if (to.length >= 2 && (to.length >= all * 0.34 || to.filter((w) => w.length > 3).length >= 2)) t.fits = 'to';
  }

  private judge(): void {
    let best: Place | null = null;
    for (const p of this.places) {
      for (const is of ['to', 'from'] as const) {
        const known = this.was?.is === is && here(this.was, p);
        const fit = p.texts.filter((t) => t.fits === is).length;
        // Two at once: the one that needs no translation.
        const enough = known ? fit > 0 : fit >= PROOF && fit * 2 >= p.texts.filter((t) => t.words.length >= SHORT).length;
        if (enough && (!best || (best.is === 'from' && is === 'to'))) { p.is = is; best = p; }
      }
    }
    if (best && (!this.found || (this.found.is === 'from' && best.is === 'to'))) { this.found = best; this.was = null; this.words = 0; }
    const f = this.found;
    if (!f) return;
    const old = f.texts.filter((t) => t.alien || t.fits || t.words.length < SHORT || this.said.some((s) => s.at > t.at)).slice(-STRANGE);
    if (old.length === STRANGE && old.every((t) => t.alien)) this.lose();
  }

  private lose(): void {
    this.places = [];
    this.found = this.shown = this.was = null;
    this.words = 0;
  }
}

/** Is it the same place in the window? */
const here = (a: ReadLine | Place, b: ReadLine | Place) => Math.abs(a.x - b.x) < 0.06 && Math.abs(a.y - b.y) < Math.max(a.h, b.h) * 1.3;

/** Lines under each other, in the middle over one another and equally large, are one text. */
function blocks(lines: ReadLine[]): ReadLine[] {
  const out: (ReadLine & { low: number })[] = [];
  for (const l of [...lines].filter((x) => bare(x.text)).sort((a, b) => a.y - b.y)) {
    const mid = l.x + l.w / 2;
    const up = out.find((b) => Math.abs(b.x - mid) < 0.03 && l.y - b.low < l.h * 0.9 && l.y - b.low > -l.h * 0.5 && Math.abs(b.h - l.h) < Math.max(b.h, l.h) * 0.45);
    if (up) { up.text = together([up.text, l.text]); up.low = l.y + l.h; } else out.push({ text: l.text, x: mid, y: l.y, w: l.w, h: l.h, low: l.y + l.h });
  }
  return out.map(({ low, ...b }) => ({ ...b, y: low }));
}

/** The same picture is not read the same way every time: one letter in six may differ. */
export function same(a: string, b: string): boolean {
  if (a === b) return true;
  const x = wordsOf(a).join(' '), y = wordsOf(b).join(' ');
  if (!x || !y || Math.abs(x.length - y.length) > Math.max(x.length, y.length) / 6) return x === y;
  let d = Array.from({ length: y.length + 1 }, (_, i) => i);
  for (let i = 1; i <= x.length; i++) {
    const e = [i];
    for (let j = 1; j <= y.length; j++) e[j] = Math.min(d[j] + 1, e[j - 1] + 1, d[j - 1] + (x[i - 1] === y[j - 1] ? 0 : 1));
    d = e;
  }
  return d[y.length] <= Math.max(x.length, y.length) / 6;
}
