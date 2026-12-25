import type { Spoken } from './spokenLanguages';

/** So long the question stands above the words, … */
export const ASK_MS = 20_000;
/** … and so long that language has to go on before it comes again: a song, or one scene, is no reason. */
export const AGAIN_MS = 180_000;
/** More often than this nobody is asked: whoever does not answer has seen it. */
const TIMES = 3;

/**
 * Another language is spoken than the one that is listened to: YouTube says so of the video in front, or
 * it was heard (src-tauri/src/which_language.rs). When to ask about it, and for how long.
 */
export class OtherLanguage {
  private named: Spoken | null = null;
  private heard: Spoken | null = null;
  /** "Not now": what is heard does not bring that one up again. */
  private refused: Spoken | null = null;
  /** The one that is spoken now, asked about or not. */
  private about: Spoken | null = null;
  /** How often each was asked about. */
  private asked = new Map<Spoken, number>();
  private timer: ReturnType<typeof setTimeout> | undefined;
  private show: (language: Spoken | null) => void;

  constructor(show: (language: Spoken | null) => void) {
    this.show = show;
  }

  /** What YouTube says of the video in front now. */
  names(language: Spoken | null): void {
    // Another video: it may be asked anew.
    if (language && language !== this.named) this.asked.delete(language);
    this.named = language;
    this.tell();
  }

  hears(language: Spoken | null): void {
    this.heard = language !== this.refused ? language : null;
    this.tell();
  }

  /** The captions fit what is heard: it is the right language, whoever said otherwise. */
  fits(): void {
    this.named = this.heard = null;
    this.tell();
  }

  refuse(): void {
    this.refused = this.about;
    this.fits();
  }

  end(): void {
    clearTimeout(this.timer);
  }

  private tell(): void {
    const now = this.named ?? this.heard;
    if (now === this.about) return;
    this.about = now;
    clearTimeout(this.timer);
    this.show(null);
    if (now) this.wait(now);
  }

  /** The first time at once; later only when it goes on. */
  private wait(language: Spoken): void {
    const times = this.asked.get(language) ?? 0;
    if (times === 0) this.ask(language, 1);
    else if (times < TIMES) this.timer = setTimeout(() => this.ask(language, times + 1), AGAIN_MS);
  }

  private ask(language: Spoken, times: number): void {
    this.asked.set(language, times);
    this.show(language);
    this.timer = setTimeout(() => {
      this.show(null);
      this.wait(language);
    }, ASK_MS);
  }
}
