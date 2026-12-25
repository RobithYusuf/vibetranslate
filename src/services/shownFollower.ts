import { invoke } from '@tauri-apps/api/core';
import { diag, errorKind } from '@/services/diag';
import type { FilmView } from '@/services/filmFollower';
import { MOVES, ShownSubtitle, same, type ReadLine, type Shown } from '@/utils/shownSubtitle';

/** What src-tauri/src/film_lines.rs brings. */
interface Look { window: number | null; lines: ReadLine[] }

interface Wanted {
  /** The languages that are spoken and wanted, as the app's codes. */
  languages: string[];
  translate: ((text: string) => Promise<string>) | null;
  /** The one app that is listened to; null: all of them. */
  app: string | null;
  /** Somebody else knows the film better (its captions, FilmFollower): do not look. */
  rests: () => boolean;
  /** What to show; null: the film shows no subtitle, show what is heard. */
  show: (view: FilmView | null) => void;
  /** A new line, to be spoken. */
  say: (text: string) => void;
}

/** Followed, it is read this often; looked for, less often: then it is the whole window. */
const FOLLOW_MS = 220, SEARCH_MS = 500;
/** So long looked for, while people spoke, and nothing found: the film has none. It may be switched on later. */
const NONE_S = 90, SELDOM_MS = 2500;
/** Nothing to look at, or it went wrong. */
const PAUSE_MS = 3000;
/** After so many lines that were read the same the second time, the first time is enough: a quarter of a second
 *  sooner. Of 164 lines of films one was read differently. */
const STEADY = 3;
/** Above this there is hardly ever one, and much else. */
const LOW = [0.25, 0.75] as const;

const seconds = () => performance.now() / 1000;

/**
 * The subtitle the film itself shows, read from its window: it is there when a sentence begins. In the
 * language wanted it only has to be spoken; in the one that is heard it is translated at once.
 */
export class ShownFollower {
  private want: Wanted;
  private subtitle: ShownSubtitle;
  private over = false;
  private window: number | null = null;
  private timer: ReturnType<typeof setTimeout> | undefined;
  private began = seconds();
  private talked = 0;
  private talking = false;
  private shown: Shown | null = null;
  private said = -1;
  /** Just found: what stood there until now may still need a voice. */
  private fresh = false;
  private led = false;
  private steady = 0;
  private checked = -1;
  private took: number[] = [];
  private lines = 0;
  private windows = new Set<number>();
  private noted = false;

  constructor(want: Wanted) {
    this.want = want;
    this.subtitle = new ShownSubtitle(want.languages);
    this.next(SEARCH_MS);
  }

  /** The film shows a subtitle, and we follow it. */
  get leads(): boolean {
    return this.led && !this.want.rests();
  }

  /** Somebody speaks: what stands in the window now belongs to it. */
  talks(): void {
    this.talking = true;
  }

  /** A sentence was heard; `out` is our translation of it. */
  heard(said: string, out: string): void {
    this.talked++;
    this.talking = true;
    this.subtitle.heard(seconds(), said, out);
    if (this.tell() && this.led) this.put(this.subtitle.stands());
  }

  /** This was given to the voice before we took over. */
  spoken(said: string, out: string): void {
    this.subtitle.spoken(seconds(), said, out);
  }

  end(): void {
    this.over = true;
    clearTimeout(this.timer);
    if (!this.took.length) return;
    const t = this.took.sort((a, b) => a - b);
    diag('subtitles', `the film's own subtitle: ${this.lines} lines, a look takes half ${Math.round(t[t.length >> 1])}ms, nine in ten ${Math.round(t[Math.floor(t.length * 0.9)])}ms`);
  }

  private next(ms: number): void {
    if (!this.over) this.timer = setTimeout(() => void this.look(), ms);
  }

  private async look(): Promise<void> {
    // Nobody has spoken yet: nothing could be proved.
    if (this.want.rests() || !this.talking) return this.next(SEARCH_MS);
    const { where } = this.subtitle, t0 = performance.now();
    // It may take a line more or fewer than the last time, and players move it out of the way of their
    // buttons, and back.
    const top = where ? Math.max(0, where.y - (MOVES + 3) * where.h) : LOW[0];
    const part = where ? [top, Math.min(1, where.y + (MOVES + 0.5) * where.h) - top] : LOW;
    try {
      const at = seconds();
      const seen = await invoke<Look>('film_lines', { only: this.want.app, window: this.window, stay: this.led, part, languages: this.want.languages });
      if (this.over) return;
      this.window = seen.window;
      if (seen.window === null) return this.next(PAUSE_MS);
      this.windows.add(seen.window);
      const ms = performance.now() - t0;
      if (this.took.length < 5000) this.took.push(ms);
      this.catchUp();
      const now = this.subtitle.read(at, seen.lines);
      this.tell();
      this.put(now);
      const idle = !this.led && seconds() - this.began > NONE_S;
      if (idle && !this.noted) {
        this.noted = true;
        diag('subtitles', `no subtitle of the film found in ${NONE_S}s: ${this.effort()}`);
      }
      this.next(Math.max(60, (this.led ? FOLLOW_MS : idle ? SELDOM_MS : SEARCH_MS) - ms));
    } catch (e) {
      if (!this.over) diag('subtitles', `the film's window: ${errorKind(String(e))}`);
      this.next(PAUSE_MS);
    }
  }

  /** For the log, when it takes long: did it look at all, at the right window, and was anything heard? */
  private effort(): string {
    return `${this.took.length} looks, ${this.windows.size} windows, ${this.talked} sentences heard`;
  }

  /** Found, or lost: true at that moment. */
  private tell(): boolean {
    const { leads } = this.subtitle;
    if (leads === this.led) return false;
    this.led = leads;
    diag('subtitles', leads ? `the film shows a subtitle, found after ${Math.round(seconds() - this.began)}s: ${this.effort()}` : 'the film shows no subtitle any more');
    this.began = seconds();
    this.shown = null;
    this.fresh = leads;
    this.want.show(leads ? { id: 0, said: '', out: '' } : null);
    return true;
  }

  /** From now on nobody else speaks what is shown, also not what came up a moment before. */
  private catchUp(): void {
    if (!this.fresh || !this.led) return;
    this.fresh = false;
    this.subtitle.untold(seconds()).forEach((line) => this.speak(line));
    this.said = this.subtitle.stands()?.id ?? this.said;
  }

  private put(now: Shown | null): void {
    const before = this.shown;
    this.shown = now;
    // Gone before it was read a second time: looks take their time on a busy computer.
    if (before && before.id !== now?.id) this.once(before);
    if (!now) {
      if (before) this.want.show({ id: before.id, said: '', out: '' });
      return;
    }
    // Read twice the same: it does not come up letter by letter, and the voice may have it.
    const again = before?.id === now.id;
    if (again && now.id !== this.checked) {
      this.checked = now.id;
      this.steady = same(before.text, now.text) ? this.steady + 1 : 0;
    }
    if ((again && same(before.text, now.text)) || this.steady >= STEADY) this.once(now);
    if (before?.id === now.id && before.text === now.text) return;
    // In the language wanted the film shows it itself: twice the same would only be in the way.
    if (now.is === 'to') this.want.show({ id: now.id, said: now.text, out: '' });
    else void this.turned(now).then((out) => { if (this.shown === now) this.want.show({ id: now.id, said: now.text, out }); });
  }

  private once(now: Shown): void {
    if (now.id <= this.said) return;
    this.said = now.id;
    this.lines++;
    this.speak(now);
  }

  private speak(line: Omit<Shown, 'id'>): void {
    void this.turned(line).then((out) => { if (out && !this.over) this.want.say(out); });
  }

  private async turned(now: Omit<Shown, 'id'>): Promise<string> {
    if (this.over) return '';
    return now.is === 'from' && this.want.translate ? this.want.translate(now.text).catch(() => '') : now.text;
  }
}
