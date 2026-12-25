/** A word of the captions and when it is said, in seconds of the film. */
export interface TimedWord {
  t: number;
  w: string;
  /** Whoever wrote it began a new line or left a space after it, in a script that has none. */
  part?: true;
}

import { bare } from './script.ts';

const words = (s: string) => s.split(/\s+/).map(bare).filter(Boolean);
/** Letter by letter: Chinese and Japanese have no spaces, and Korean is spaced by everybody as they like. */
const letters = (s: string) => [...s.normalize('NFKC')].map(bare).filter(Boolean);
const BY_LETTER = new Set(['ja', 'zh', 'ko']);
/** So many letters count as one word, … */
const PER_WORD = 3;
/** … so many in a row are looked up, and what is said everywhere tells nothing. */
const ROW = 4;
const EVERYWHERE = 60;

/** A word is on our screen this long after it was said (measured: 0.7 to 1.1). */
const LAG = 0.9;
/** Japanese is read from breath to breath, and that takes longer (measured with a real film). */
const LAG_OF: Record<string, number> = { ja: 1.3 };
/** What players offer. */
const RATES = [1, 1.25, 1.5, 1.75, 2, 0.75, 0.5];
/** Words that agree on one place count as this one place within so many seconds. */
const NEAR = 1.2;
/** The place is taken from the last words, … */
const RECENT = 16;
/** … when this many of them agree on it. */
const ENOUGH = 5;
/** So many words in a row that are not in the captions there: it is something else, an advertisement perhaps. */
const LOST = 12;
/** Another speed is only believed when it explains this many words, so much better. Captions are
 *  often a second beside the voice, and that alone looks like a film that hurries or dawdles. */
const MANY = 14;
const SURER = 1.35;
/** … and when it was watched long enough for the two to be so many seconds apart. */
const APART = 2.5;
const APART_ROUGH = 5;
/** So many words should have been heard by now, and for so many seconds there was none: the film is
 *  not where we think, or it was paused while something else plays on. */
const DEAF_WORDS = 14;
const DEAF = 6;
/** Silence in the middle of this much talk is a film that was paused. */
const PAUSE_LOOK = 0.7;

interface Heard { w: string; p: number; hits: number[] | null }
interface Vote { n: number; p: number; t: number }
interface Place { p: number; t: number; rate: number }

/**
 * Where a film is that plays in another program, only from listening to it: the words that are heard
 * are looked up in its captions, and many of them together give the place to about a tenth of a second.
 * All times in seconds; `now` is any clock that runs evenly.
 */
export class FilmClock {
  private times: number[];
  /** Three words in a row → where in the film they end. */
  private places = new Map<string, number[]>();
  private heard: Heard[] = [];
  /** Words of finished sentences, all of them, and how many of the first ones were let go of. */
  private done = 0;
  private gone = 0;
  private votes: Vote[] = [];
  /** At the play time `p` the film was at `t`, and goes on at `rate`. */
  private fit: Place | null = null;
  /** Kept when the place is lost: whoever watches fast, goes on so. */
  private speed = 1;
  /** The first vote that counts for the fit. */
  private since = 0;
  private lastHit = 0;
  /** Seconds the film stood still, and since when it does. */
  private still = 0;
  private stopped: number | null = null;
  private held = false;
  /** The play time at which a word came last. */
  private lastHeard = 0;

  private apart: number;
  private split: (s: string) => string[];
  /** Words in a row that are looked up, and how much more of everything there is letter by letter. */
  private row: number;
  private per: number;
  private lag: number;

  /** `exact`: the captions say when each word is said, not only each line. */
  constructor(captions: TimedWord[], exact = true, lang = '') {
    this.apart = exact ? APART : APART_ROUGH;
    const single = BY_LETTER.has(lang);
    this.split = single ? letters : words;
    this.row = single ? ROW : 3;
    this.per = single ? PER_WORD : 1;
    this.lag = LAG_OF[lang] ?? LAG;
    const some = captions.filter((c) => !/^[[(♪]/.test(c.w));
    const all = some.flatMap((c, i) => {
      const each = this.split(c.w);
      const long = Math.min(0.2, Math.max(0, (some[i + 1]?.t ?? c.t) - c.t) / Math.max(1, each.length));
      return each.map((w, k) => ({ w, t: c.t + (single ? k * long : 0) }));
    });
    this.times = all.map((x) => x.t);
    for (let i = this.row - 1; i < all.length; i++) {
      const key = all.slice(i - this.row + 1, i + 1).map((x) => x.w).join(' ');
      const at = this.places.get(key);
      if (at) at.push(i);
      else this.places.set(key, [i]);
    }
    if (single) for (const [key, at] of this.places) if (at.length > EVERYWHERE) this.places.delete(key);
  }

  /** The film's own time now; null while it is not known. */
  at(now: number): number | null {
    return this.fit && film(this.fit, this.play(now));
  }

  get rate(): number {
    return this.speed;
  }

  /** The film was paused. */
  get paused(): boolean {
    return this.held;
  }

  /** Now and then: is it still so? */
  check(now: number): void {
    if (!this.fit || this.held || this.play(now) - this.lastHeard < DEAF) return;
    const from = this.after(film(this.fit, this.lastHeard));
    const to = this.after(film(this.fit, this.play(now) - this.lag - 1));
    if (to - from >= DEAF_WORDS * this.per) this.fit = null;
  }

  /** What the listener heard: finished sentences, and the one that is still open. */
  hear(now: number, said: string[], open: string): void {
    const { row, per } = this;
    const finished = said.flatMap(this.split);
    const all = [...finished, ...this.split(open)];
    // The last words before a pause are only heard when it has begun: by the clock that went on.
    const p = now - this.still;
    if (all.length) this.lastHeard = p;
    const from = this.done - this.gone;
    this.heard.length = Math.min(this.heard.length, from + all.length);
    all.forEach((w, i) => {
      const k = from + i;
      const was = this.heard[k];
      if (!was) this.heard[k] = { w, p, hits: null };
      else if (was.w !== w) {
        // Corrected: it was said when it was first heard, but it is another word.
        this.heard[k] = { w, p: was.p, hits: null };
        for (let j = k + 1; j < k + row && this.heard[j]; j++) this.heard[j].hits = null;
      }
    });
    for (let k = Math.max(row - 1, from - row + 1); k < this.heard.length; k++) {
      const h = this.heard[k];
      if (h.hits) continue;
      h.hits = this.places.get(this.heard.slice(k - row + 1, k + 1).map((x) => x.w).join(' ')) ?? [];
      const n = this.gone + k;
      this.votes = this.votes.filter((v) => v.n !== n);
      for (const i of h.hits) this.votes.push({ n, p: h.p, t: this.times[i] });
    }
    this.done += finished.length;
    const extra = this.heard.length - 80 * per;
    if (extra > 0) {
      const cut = Math.min(extra, this.done - this.gone);
      this.heard.splice(0, cut);
      this.gone += cut;
    }
    this.votes = this.votes.filter((v) => v.n > this.gone + this.heard.length - 60 * per);
    this.place(p);
  }

  /** Is there any sound at all? A player that is paused sends pure silence. `for`: since how long. */
  sound(now: number, on: boolean, since = 0): void {
    if (on) {
      if (this.stopped !== null && this.held) this.still += now - this.stopped;
      this.stopped = null;
      this.held = false;
      return;
    }
    if (this.stopped === null) this.stopped = now - since;
    if (this.held || !this.fit) return;
    // A film can be silent, too: then nobody was going to say anything now.
    const from = film(this.fit, this.stopped - this.still);
    const to = film(this.fit, now - this.still);
    if (to - from < 0.2) return;
    let talk = 0;
    for (let i = this.after(from + 0.1); i < this.times.length && this.times[i] < Math.min(to, from + 30); i++) talk++;
    if (talk >= 2 || (talk === 1 && to - from > PAUSE_LOOK)) this.held = true;
  }

  /** The first word at or after this time of the film. */
  private after(t: number): number {
    let a = 0, b = this.times.length;
    while (a < b) {
      const m = (a + b) >> 1;
      if (this.times[m] < t) a = m + 1;
      else b = m;
    }
    return a;
  }

  /** The clock without the time the film stood still. */
  private play(now: number): number {
    return (this.held && this.stopped !== null ? this.stopped : now) - this.still;
  }

  private place(p: number): void {
    const last = this.gone + this.heard.length;
    const { fit, per } = this;
    const recent = this.votes.filter((v) => v.n >= last - RECENT * per);
    if (!fit) {
      const found = this.best(recent, p, [this.speed]);
      if (!found || found.count < ENOUGH * per) return;
      // The same words are said somewhere else, too: a few more will tell.
      const second = this.best(recent, p, [found.rate], (t) => Math.abs(t - found.t) > 4);
      if (!second || second.score * 1.5 < found.score) this.take(found, last);
      return;
    }
    const here = film(fit, p);
    const mine = this.votes.filter((v) => v.n >= this.since && Math.abs(then(v, p, fit.rate, this.lag) - here) < NEAR);
    if (mine.length) this.lastHit = Math.max(this.lastHit, mine[mine.length - 1].n);
    if (this.lastHit < last - 3 * per) {
      const other = this.best(recent, p, [fit.rate], (t) => Math.abs(t - here) > NEAR * 1.5);
      const now = mine.filter((v) => v.n >= last - RECENT * per).length;
      if (other && other.newest >= last - 3 * per && other.count >= ENOUGH * per && other.count >= now + 3 * per) return this.take(other, last);
      if (last - this.lastHit > LOST * per) {
        this.fit = null;
        return;
      }
    }
    // Slower or faster than thought? The longer it is watched, the clearer.
    // The last words alone, too: the speed may have been changed just now.
    const near = (t: number) => Math.abs(t - here) < 5;
    for (const back of [24 * per, 60 * per]) {
      const all = this.votes.filter((v) => v.n >= Math.max(this.since, last - back));
      const same = this.best(all, p, [fit.rate], near);
      const long = all.length ? p - all[0].p : 0;
      const faster = this.best(all, p, RATES.filter((r) => Math.abs(r - fit.rate) * long > this.apart), near);
      if (faster && faster.count >= MANY * per && faster.score > (same?.score ?? 0) * SURER + per) {
        this.fit = { p, t: faster.t, rate: faster.rate };
        this.speed = faster.rate;
        this.since = last - back;
        return;
      }
    }
    const off = mine.slice(-40 * per).map((v) => then(v, p, fit.rate, this.lag) - here).sort((a, b) => a - b);
    // Slowly, so that nothing on the screen or in the voice jumps for a tenth of a second.
    if (off.length >= 3) this.fit = { p, t: here + off[off.length >> 1] * 0.4, rate: fit.rate };
  }

  private take(f: Place, last: number): void {
    this.fit = { p: f.p, t: f.t, rate: f.rate };
    this.since = last - RECENT * this.per;
    this.lastHit = last;
  }

  /** Where the film is at the play time `p`, by most of these words. */
  private best(votes: Vote[], p: number, rates: number[], ok: (t: number) => boolean = () => true): (Place & { score: number; count: number; newest: number }) | null {
    let best: (Place & { score: number; count: number; newest: number }) | null = null;
    for (const rate of rates) {
      const all = votes.map((v) => ({ n: v.n, t: then(v, p, rate, this.lag) })).sort((a, b) => a.t - b.t);
      let a = 0;
      for (let k = 0; k < all.length; k++) {
        const middle = all[k].t;
        while (middle - all[a].t > NEAR) a++;
        if (!ok(middle)) continue;
        // Every word counts once, and more the better it fits.
        const each = new Map<number, number>();
        const near: number[] = [];
        for (let b = a; b < all.length && all[b].t - middle <= NEAR; b++) {
          const x = (all[b].t - middle) / NEAR;
          each.set(all[b].n, Math.max(each.get(all[b].n) ?? 0, 1 - x * x));
          near.push(all[b].t);
        }
        let score = 0, newest = 0;
        for (const [n, x] of each) { score += x; newest = Math.max(newest, n); }
        // The usual speed, unless another one is clearly better.
        if (!best || score > (rate === best.rate ? best.score : best.score * SURER + 0.5 * this.per)) best = { p, t: near[near.length >> 1], rate, score, count: each.size, newest };
      }
    }
    return best;
  }
}

const film = (f: Place, p: number) => f.t + f.rate * (p - f.p);
/** Where the film is at `p` when this word was heard rightly. */
const then = (v: Vote, p: number, rate: number, lag: number) => v.t + rate * (p - v.p + lag);
