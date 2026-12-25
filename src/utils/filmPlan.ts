import type { TimedWord } from './filmClock';
import { PARTS_END, SAID, joins } from './joins.ts';
import { COMMA, STOP, bare, pieces, together, width, wordCount } from './script.ts';

/** A line of captions: its begin and length in milliseconds, and the text (src-tauri/src/film_text.js). */
export type Cue = [t: number, d: number, text: string];

/** Something that is said in one go: when, and in which words. Times in seconds. */
export interface FilmLine {
  t: number;
  end: number;
  said: string;
}

const SHORT = /^(mr|mrs|ms|dr|prof|st|vs|etc|e\.g|i\.e|no|jr|sr|dll|dsb|tn|ny|bpk)\.$/i;

/** So many words are said in one go at most, and a part of a longer sentence has at least so many. */
const MOST = 20;
const LEAST = 6;
/** Silence this long ends a line without a full stop. */
const GAP = 1.0;
/** In a script without spaces, whose captions seldom have a full stop: this long, and only a moment
 *  after a word that ends sentences. */
const GAP_DENSE = 0.6;
const MOMENT = 0.18;

/** The words of written captions, spread evenly over their lines. Sounds ("[music]") are not said. */
export function spread(cues: Cue[]): TimedWord[] {
  const out: TimedWord[] = [];
  cues.forEach(([t, d, text], i) => {
    const clean = text.replace(/\[[^\]]*\]|\([^)]*\)|♪|^\s*(>>|-)\s*/g, ' ').replace(/\s+/g, ' ').trim();
    if (!clean) return;
    const next = cues[i + 1]?.[0] ?? Infinity;
    const long = Math.max(300, Math.min(d || 4000, next > t ? next - t : d));
    const whole = width(clean);
    let at = 0;
    for (const word of clean.split(' ')) {
      const all = pieces(word);
      for (const w of all) {
        if (!bare(w) && out.length) out[out.length - 1].w += w; // a mark that slipped into the next line
        else out.push({ t: (t + (long * at) / whole) / 1000, w });
        at += width(w);
      }
      at++;
      if (all.length > 1 && out.length) out[out.length - 1].part = true;
    }
  });
  return out;
}

/** Captions of a language without spaces bring several letters at once: each at its own time. */
export function fine(words: TimedWord[]): TimedWord[] {
  return words.flatMap((x, i) => {
    const all = pieces(x.w);
    if (all.length < 2) return [x];
    const each = Math.min(0.2, Math.max(0.02, ((words[i + 1]?.t ?? Infinity) - x.t) / all.length));
    return all.map((w, k) => ({ t: x.t + k * each, w }));
  });
}

/** What is said, sentence by sentence; long ones in parts that can stand by themselves. */
export function filmLines(words: TimedWord[]): FilmLine[] {
  const said = words.map((x) => ({ ...x, w: x.w.replace(/^(>>|»)\s*/, '') })).filter((x) => bare(x.w) && !/^\[.*\]$/.test(x.w));
  const lines: FilmLine[] = [];
  /** How long a word takes: until the next one, but not through a silence. */
  const over = (i: number) => {
    const long = 0.12 + width(said[i].w) * 0.055;
    return Math.min(said[i + 1]?.t ?? Infinity, said[i].t + long);
  };
  const put = (a: number, b: number) => {
    if (b > a) lines.push({ t: said[a].t, end: over(b - 1), said: together(said.slice(a, b).map((x) => x.w)) });
  };
  /** The last letters before this place: there a language without spaces says that a part ends. */
  const tail = (from: number, i: number) => said.slice(Math.max(from, i - 6), i).map((x) => bare(x.w)).join('');
  const worth = said.map((x) => wordCount([x.w]));
  let count = 0; // so many words since `from`
  let from = 0;
  for (let i = 0; i < said.length; i++) {
    const { w } = said[i];
    const stop = STOP.test(w) && !SHORT.test(w) && !/^\p{Lu}\.$/u.test(w);
    const quiet = i + 1 < said.length ? said[i + 1].t - over(i) : 0;
    const gap = quiet > (worth[i] < 1 ? GAP_DENSE : GAP) || ((quiet > MOMENT || said[i].part) && SAID.test(tail(from, i + 1)));
    count += worth[i];
    if (stop || gap || i === said.length - 1) {
      put(from, i + 1);
      from = i + 1;
      count = 0;
      continue;
    }
    if (count < MOST - 1e-6) continue;
    let first = from; // the earliest place to cut
    for (let n = 0; first < i && n < LEAST - 1e-6; first++) n += worth[first];
    // Too long: at the last comma, else before a joining word, else where the speaker took a breath.
    let cut = 0;
    for (let k = i; k >= first - 1 && !cut; k--) if (COMMA.test(said[k].w) || said[k].part) cut = k + 1;
    for (let k = i; k >= first && !cut; k--) if (joins(bare(said[k].w)) || (worth[k] < 1 && PARTS_END.test(tail(from, k)))) cut = k;
    if (!cut) {
      let widest = 0;
      for (let k = first; k <= i; k++) {
        const pause = said[k].t - over(k - 1);
        if (pause >= widest) { widest = pause; cut = k; }
      }
    }
    put(from, cut);
    from = cut;
    count = worth.slice(from, i + 1).reduce((n, x) => n + x, 0);
  }
  // "Yes." alone is not worth a breath of its own when more follows at once.
  const joined: FilmLine[] = [];
  for (const l of lines) {
    const before = joined[joined.length - 1];
    const long = (s: string) => wordCount(pieces(s));
    if (before && long(before.said) <= 2 && l.t - before.end < 0.5 && long(l.said) <= 12) {
      before.said = together([before.said, l.said]);
      before.end = l.end;
    } else joined.push({ ...l });
  }
  return joined;
}

/** Written captions begin a little before or after the voice. Where the recogniser heard the same
 *  words, its times are taken. */
export function exactly(lines: FilmLine[], words: TimedWord[]): FilmLine[] {
  const all = words.filter((x) => bare(x.w)).map((x) => ({ t: x.t, w: bare(x.w) }));
  let from = 0;
  return lines.map((l) => {
    const each = pieces(l.said).map(bare).filter(Boolean);
    const first = each.slice(0, wordCount(each.slice(0, 4)) < 4 ? 8 : 4);
    while (from < all.length && all[from].t < l.t - 3) from++;
    let best = l.t, score = 1;
    for (let i = from; i < all.length && all[i].t < l.t + 3; i++) {
      if (all[i].w !== first[0]) continue;
      let same = 1;
      for (let k = 1; k < first.length; k++) if (all[i + k]?.w === first[k]) same++;
      const now = same - Math.abs(all[i].t - l.t) * 0.15;
      if (now > score || (first.length === 1 && score === 1)) { score = now; best = all[i].t; }
    }
    return { ...l, t: best, end: Math.max(l.end, best + 0.3) };
  });
}

/** Shorter than this is not worth a moment of its own on the screen. */
const SCRAP = 14;

/** Kanji belong together, and so do the letters of a foreign word: no line ends inside them. */
const KIND = [/[\u3400-\u9fff]$/, /[\u30a0-\u30ff]$/, /[\u3040-\u309f]$/];
const kind = (w: string) => KIND.findIndex((k) => k.test(w));

/** A text in pieces of at most `room` letters, one line each, cut where one would take a breath. */
export function phrases(text: string, room: number): string[] {
  const out: string[] = [];
  let rest = pieces(text);
  while (rest.length) {
    const clean = together(rest), whole = width(clean);
    if (whole <= room) { out.push(clean); break; }
    const each = whole / Math.ceil(whole / room);
    let cut = 1, least = Infinity, head = '';
    for (let i = 1; i < rest.length; i++) {
      head = i === 1 ? rest[0] : together([head, rest[i - 1]]);
      const at = width(head);
      if (at > room) break;
      const before = kind(rest[i - 1]), after = kind(rest[i][0]);
      const wide = after < 0 ? 1.3 : before === 2 && after !== 2 ? 0.8 : before === after && after !== 2 ? 2.4 : 1.6;
      const breath = STOP.test(rest[i - 1]) || /[;:；：]["”’)\]]*$/.test(rest[i - 1]) ? 0 : COMMA.test(rest[i - 1]) ? 0.3 : joins(bare(rest[i])) ? 0.6 : wide;
      const scrap = at < SCRAP || whole - at - 1 < SCRAP ? 2 : 0;
      const cost = breath + scrap + (Math.abs(at - each) / each) * 1.5;
      if (cost < least) { least = cost; cut = i; }
    }
    out.push(together(rest.slice(0, cut)));
    rest = rest.slice(cut);
  }
  return out;
}

/** What stands on the screen when this part (0 to 1) of the text has been said. */
export function pageOf(text: string, part: number, room: number): string {
  const pages = phrases(text, room);
  if (pages.length < 2) return pages[0] ?? '';
  let at = Math.max(0, Math.min(0.9999, part)) * (pages.reduce((n, p) => n + width(p) + 1, 0) - 1);
  for (const p of pages) {
    if (at < width(p) + 1) return p;
    at -= width(p) + 1;
  }
  return pages[pages.length - 1];
}
