import { invoke } from '@tauri-apps/api/core';
import { diag, errorKind } from '@/services/diag';
import { FilmClock, type TimedWord } from '@/utils/filmClock';
import { exactly, filmLines, fine, pageOf, spread, type Cue, type FilmLine } from '@/utils/filmPlan';
import { FilmVoice } from '@/utils/filmVoice';
import type { Spoken } from '@/utils/spokenLanguages';

/** What src-tauri/src/film_text.rs brings. */
interface FilmText {
  why?: string;
  /** The languages that are spoken in it, if YouTube knows. */
  speaks?: string[];
  cues: Cue[];
  written: boolean;
  /** Captions that somebody wrote in the language wanted. */
  own: Cue[] | null;
  /** Word by word, when each is said; may be empty. */
  words: [t: number, w: string][];
  /** The same words only line by line, if that is all there is. */
  heard: Cue[] | null;
}

export interface FilmView {
  id: number;
  said: string;
  out: string;
}

interface Wanted {
  from: Spoken;
  /** The language to show and say; the same as `from`: only the words themselves. */
  to: Spoken;
  translate: ((text: string) => Promise<string>) | null;
  /** Every line is translated and the film is being followed: there is nothing to translate for now. */
  translated: () => void;
  /** The one app that is listened to; null: all of them. */
  app: string | null;
  /** Which voice; null: none. */
  voice: () => string | null;
  /** What stands on the screen now; null: the film is not known, show what is heard. */
  show: (view: FilmView | null) => void;
  /** Another language is spoken in this video than the one that is listened to; empty: not any more. */
  speaks: (languages: string[]) => void;
}

interface Film {
  clock: FilmClock;
  lines: FilmLine[];
  out: (string | null)[];
  asked: boolean[];
  voice: FilmVoice;
}

const TICK_MS = 80;
/** Which video is in front is looked up this often. */
const LOOK_MS = 2000;
/** The film has to be followed this long before the translator may rest: right after a jump the place is often lost again. */
const SETTLED = 10;
/** A line stands a moment longer than it is said. */
const STAYS = 1.2;
/** While the place is being looked for, the slower voice waits this long for the exact one. */
const PATIENCE = 9;

const seconds = () => performance.now() / 1000;

/**
 * A YouTube video exists as a whole, its captions too: with them the translation is there before a
 * sentence is said, on the screen and in the voice. This finds out which video is being watched,
 * where in it we are (FilmClock, by listening), and shows and says each line at its moment.
 */
export class FilmFollower {
  private want: Wanted;
  private film: Film | null = null;
  private video: string | null = null;
  private candidate: string | null = null;
  /** Videos without captions we could use, or that could not be read. */
  private useless = new Set<string>();
  /** Its captions did not come in time, once: now and then YouTube is slow, and seldom twice. */
  private slow = new Set<string>();
  private busyUntil = 0;
  private loading = false;
  private over = false;
  private timers: ReturnType<typeof setInterval>[] = [];
  private silentSince: number | null = null;
  private held = false;
  private shown = '';
  private lostAt = seconds();
  private translating = false;
  /** Since when the place is known without a break. */
  private foundAt: number | null = null;
  private room = 56;

  constructor(want: Wanted) {
    this.want = want;
    this.timers.push(setInterval(() => this.tick(), TICK_MS), setInterval(() => void this.look(), LOOK_MS));
    void this.look();
  }

  /** The place in the film is known: what is shown and said comes from here. */
  get leads(): boolean {
    return this.film?.clock.at(seconds()) != null;
  }

  /** The other voice, always some seconds late, is not worth beginning with now. */
  get voiceWaits(): boolean {
    return this.leads || ((this.film !== null || this.loading) && seconds() - this.lostAt < PATIENCE);
  }

  hear(said: string[], open: string): void {
    this.film?.clock.hear(seconds(), said, open);
  }

  sound(on: boolean, agoMs: number): void {
    this.silentSince = on ? null : seconds() - agoMs / 1000;
    if (on) this.film?.clock.sound(seconds(), true);
  }

  end(): void {
    this.over = true;
    this.timers.forEach(clearInterval);
    this.report();
  }

  private report(): void {
    const v = this.film?.voice;
    if (!v?.late.length) return;
    const late = [...v.late].sort((a, b) => a - b);
    diag('subtitles', `with the film: said=${v.spoken} left out=${v.leftOut} later than its moment: half ${Math.round(late[late.length >> 1] * 1000)}ms, nine in ten ${Math.round(late[Math.floor(late.length * 0.9)] * 1000)}ms`);
  }

  private async look(): Promise<void> {
    if (this.loading || this.over) return;
    const video = await invoke<string | null>('film_in_front', { only: this.want.app }).catch(() => null);
    // Another window in front changes nothing: the film goes on behind it.
    if (video === null || this.over) return;
    // Another film than the one we have, and nothing says which.
    if (!video) {
      if (this.film) this.leave();
      this.video = null;
      return;
    }
    if (video === this.video) { this.candidate = null; return; }
    if (this.video !== null && this.candidate !== video) this.want.speaks([]);
    // Somebody who looks through videos does not stay: it has to be there twice, and to be heard.
    if (this.video !== null && this.candidate !== video) { this.candidate = video; return; }
    if (this.useless.has(video) || seconds() < this.busyUntil) {
      if (this.useless.has(video) && this.film) this.leave();
      this.video = video;
      return;
    }
    this.candidate = null;
    this.video = video;
    this.leave();
    this.loading = true;
    this.lostAt = seconds();
    try {
      const text = JSON.parse(await invoke<string>('film_text', { video, from: this.want.from, to: this.want.to })) as FilmText;
      if (this.over) return;
      if (text.why === 'busy') this.busyUntil = seconds() + 900;
      // Also when somebody wrote captions in the language we listen to: it is not the one that is heard.
      if (text.speaks?.length && !text.speaks.includes(this.want.from)) this.want.speaks(text.speaks);
      if (text.why === 'slow' && !this.slow.has(video)) {
        this.slow.add(video);
        this.video = null; // the next look asks again
      } else if (text.why) this.useless.add(video);
      else this.film = this.plan(text);
    } catch (e) {
      this.useless.add(video);
      diag('subtitles', `film text: ${errorKind(String(e))}`);
    } finally {
      this.loading = false;
      this.lostAt = seconds();
    }
  }

  private leave(): void {
    this.lose('left');
    this.film?.voice.reset();
    this.report();
    this.film = null;
    this.hold(false);
    this.put(null);
  }

  private plan(text: FilmText): Film {
    const exact = text.words.length > 0;
    const words: TimedWord[] = exact ? fine(text.words.map(([t, w]) => ({ t: t / 1000, w }))) : spread(text.heard ?? text.cues);
    const said = text.written ? exactly(filmLines(spread(text.cues)), words) : filmLines(words);
    const lines = text.own && this.want.translate ? filmLines(spread(text.own)) : said;
    const ready = text.own || !this.want.translate;
    const out = lines.map((l) => (ready ? l.said : null));
    const voice = new FilmVoice(lines, (i) => out[i], {
      make: (id, line, speed) => invoke<number>('subtitles_make', { id, text: line, lang: this.want.to, voice: this.want.voice() ?? 'auto', speed }),
      play: (id, inMs) => void invoke('subtitles_play', { id, wait: Math.round(inMs) }).catch(() => {}),
      forget: () => void invoke('subtitles_forget').catch(() => {}),
      finish: () => invoke<number>('subtitles_finish'),
    });
    return { clock: new FilmClock(words, exact, this.want.from), lines, out, asked: out.map((o) => o !== null), voice };
  }

  private tick(): void {
    const { film } = this;
    if (!film) return;
    const now = seconds();
    if (this.silentSince !== null) film.clock.sound(now, false, now - this.silentSince);
    film.clock.check(now);
    const at = film.clock.at(now);
    const { paused, rate } = film.clock;
    if (at !== null) this.lostAt = now;
    if (at === null) this.lose('lost');
    else this.foundAt ??= now;
    this.hold(at !== null && paused);
    if (this.want.voice()) film.voice.tick(now, at, rate, paused);
    else film.voice.reset();
    if (at === null) {
      // While the voice goes on without knowing the place, its words stay on the screen.
      const { here } = film.voice;
      return this.put(here === null ? null : this.lineAt(film, here));
    }
    void this.translateFrom(film, at);
    this.put(this.lineAt(film, at));
  }

  /** For the log, each time: the voice may stop here. Never which film it is. */
  private lose(how: 'lost' | 'left'): void {
    if (this.foundAt !== null) diag('subtitles', `the place in the film is ${how} after ${Math.round(seconds() - this.foundAt)}s`);
    this.foundAt = null;
  }

  /** The voice stands still with the film. */
  private hold(still: boolean): void {
    if (still === this.held) return;
    this.held = still;
    void invoke('subtitles_hold', { still }).catch(() => {});
  }

  private put(view: FilmView | null): void {
    const key = view ? `${view.id} ${view.out}` : '';
    if (key === this.shown) return;
    this.shown = key;
    this.want.show(view);
  }

  private lineAt(film: Film, at: number): FilmView {
    // While it speaks, the words on the screen are the words of the voice, at the same time: two
    // different things to follow at once would be one too many.
    const now = this.want.voice() ? film.voice.at(at) : null;
    if (now) {
      const { said } = film.lines[now.line];
      return { id: now.line, said, out: now.over > STAYS ? '' : pageOf(film.out[now.line] ?? '', now.part, this.room) };
    }
    const i = lastBefore(film.lines, at + 0.12);
    const line = film.lines[i];
    if (!line || at > line.end + STAYS) return { id: i, said: '', out: '' };
    const next = film.lines[i + 1]?.t ?? Infinity;
    const until = Math.max(line.t + 0.5, Math.min(next, line.end + STAYS / 2));
    return { id: i, said: line.said, out: pageOf(film.out[i] ?? '', (at - line.t) / (until - line.t), this.room) };
  }

  /** One line at a time: from here to the end, then those before, for whoever goes back. */
  private async translateFrom(film: Film, at: number): Promise<void> {
    const { translate } = this.want;
    if (!translate || this.translating) return;
    let i = film.asked.indexOf(false, Math.max(0, lastBefore(film.lines, at)));
    if (i < 0) i = film.asked.indexOf(false);
    if (i < 0) {
      if (this.foundAt !== null && seconds() - this.foundAt > SETTLED) this.want.translated();
      return;
    }
    this.translating = true;
    film.asked[i] = true;
    film.out[i] = await translate(film.lines[i].said).catch(() => '');
    this.translating = false;
  }

  /** A line on the screen holds this many letters. */
  fits(letters: number): void {
    this.room = letters;
  }
}

function lastBefore(lines: FilmLine[], t: number): number {
  let a = 0, b = lines.length;
  while (a < b) {
    const m = (a + b) >> 1;
    if (lines[m].t <= t) a = m + 1;
    else b = m;
  }
  return a - 1;
}
