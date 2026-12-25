import type { FilmLine } from './filmPlan';
import { width } from './script.ts';

/** What can be asked of the voice (src-tauri/src/dub.rs). */
export interface VoiceMaker {
  /** Make this ready to be played; how many seconds it became. */
  make: (id: number, text: string, speed: number) => Promise<number>;
  /** Play what was made, so many milliseconds from now. */
  play: (id: number, inMs: number) => void;
  /** Stop, and let go of everything that was made. */
  forget: () => void;
}

/** Made this many lines and seconds ahead. */
const LINES = 4;
const SECONDS = 30;
/** It takes about this long until something new can be heard. */
const FIRST = 1.0;
/** Handed over this long before it is heard. */
const EARLY = 0.35;
const CALM = 1.05;
const FASTEST = 1.7;
/** Further behind its place than this: left out, so that the rest is in time again. */
const TOO_LATE = 2.5;
const BREATH = 0.06;
/** Not where we thought by more than this: the film was moved. */
const MOVED = 1.3;
/** The place is lost when some words in a row are misheard, and known again a little later: so long the
 *  voice goes on by the clock. (Tried with 6 s of misheard words: known again within 5 s, three times in four.) */
const GOES_ON = 5;
/** Found again, the film is where we thought to 0.2 s, or it is somewhere else. */
const BESIDE = 0.5;

interface Made { id: number; line: number; begin: number; end: number; given: boolean }

/** Has every line of a film spoken exactly when it is said there, because it was made before. */
export class FilmVoice {
  private lines: FilmLine[];
  private text: (i: number) => string | null;
  private voice: VoiceMaker;
  private next = -1;
  private made: Made[] = [];
  private freeAt = -Infinity;
  private busy = false;
  private round = 0;
  private id = 0;
  private last: { now: number; film: number } | null = null;
  /** When the place was last known, and not only counted on. */
  private knownAt = 0;
  /** Letters it says in a second at speed 1. */
  private pace = 14;
  /** What is being said, or was said last. */
  private current: Made | null = null;
  spoken = 0;
  leftOut = 0;
  /** How late each line began, in seconds of the film. */
  late: number[] = [];

  /** `text`: the translation of a line, null while it is not there. */
  constructor(lines: FilmLine[], text: (i: number) => string | null, voice: VoiceMaker) {
    this.lines = lines;
    this.text = text;
    this.voice = voice;
  }

  /** The film is somewhere else, or not known: what was made is for nothing. */
  reset(): void {
    if (this.last || this.made.length) this.voice.forget();
    this.round++;
    this.next = -1;
    this.made = [];
    this.current = null;
    this.freeAt = -Infinity;
    this.busy = false;
    this.last = null;
  }

  /** Which line can be heard at this moment of the film, and how much of it (more than 1: it is over).
   *  Null: the voice has not said anything here yet. */
  at(film: number): { line: number; part: number; over: number } | null {
    for (const m of this.made) if (m.given && m.begin <= film) this.current = m;
    const c = this.current;
    return c && { line: c.line, part: (film - c.begin) / (c.end - c.begin), over: film - c.end };
  }

  /** Several times a second: where the film is (null: unknown, and for a moment the voice goes on without). */
  tick(now: number, film: number | null, rate: number, paused: boolean): void {
    const { last } = this;
    // A pause is noticed a moment late, and the film was not quite as far as we thought.
    const thought = last && last.film + (paused ? 0 : (now - last.now) * rate);
    const near = last && last.now > this.knownAt ? BESIDE : MOVED;
    if (film !== null) this.knownAt = now;
    else if (thought !== null && now - this.knownAt < GOES_ON) film = thought;
    else {
      if (last) this.reset();
      return;
    }
    // From here on it is said on time: not what the slower voice still had to say.
    if (thought === null) this.voice.forget();
    else if (Math.abs(film - thought) > near) this.reset();
    this.last = { now, film };
    if (paused) return;
    for (const m of this.made) {
      if (m.given || m.begin - film > EARLY * rate) continue;
      m.given = true;
      this.spoken++;
      this.voice.play(m.id, Math.max(0, ((m.begin - film) / rate) * 1000));
    }
    this.at(film);
    this.made = this.made.filter((m) => !m.given || m.end > film);
    this.prepare(film, rate);
  }

  private prepare(film: number, rate: number): void {
    if (this.busy) return;
    if (this.next < 0) {
      this.next = this.lines.findIndex((l) => l.t >= film + FIRST * rate);
      if (this.next < 0) this.next = this.lines.length;
    }
    // It was not ready in time (the computer was busy, or the translation).
    while (this.next < this.lines.length && this.lines[this.next].t < film - TOO_LATE + FIRST * rate) { this.next++; this.leftOut++; }
    const line = this.lines[this.next];
    if (!line || this.made.filter((m) => !m.given).length >= LINES || line.t > film + SECONDS) return;
    if (this.freeAt - line.t > TOO_LATE) {
      this.next++;
      this.leftOut++;
      return this.prepare(film, rate);
    }
    const text = this.text(this.next);
    if (text === null) return;
    const i = this.next++;
    if (!text.trim()) return;
    const begin = Math.max(line.t, this.freeAt + BREATH * rate, film + 0.1);
    // Until the next one, and a little of its breath when there is one.
    const until = this.lines[i + 1]?.t ?? line.end + 3;
    const room = Math.max(0.5, (until - begin) / rate);
    const speed = Math.max(CALM, Math.min(FASTEST * Math.max(1, Math.min(1.15, rate)), width(text) / this.pace / room));
    const { round } = this;
    const id = ++this.id;
    this.busy = true;
    this.voice.make(id, text, speed).then((seconds) => {
      if (round !== this.round) return;
      this.busy = false;
      if (!(seconds > 0)) return;
      if (width(text) > 25) this.pace += (Math.max(8, Math.min(24, width(text) / (seconds * speed))) - this.pace) * 0.2;
      this.made.push({ id, line: i, begin, end: begin + seconds * rate, given: false });
      this.freeAt = begin + seconds * rate;
      this.late.push(begin - line.t);
    }, () => {
      // There is no voice at this moment: tried again, as long as there is time.
      if (round !== this.round) return;
      this.busy = false;
      this.next = i;
    });
  }
}
