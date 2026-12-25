import type { Spoken } from './spokenLanguages';

/**
 * Another language is spoken than the one that is listened to: YouTube says so of the video in front, or
 * it was heard (src-tauri/src/which_language.rs). What to tell of it; the message covers the subtitles.
 */
export class OtherLanguage {
  private named: Spoken | null = null;
  private heard: Spoken | null = null;
  /** "Not now": what is heard does not bring that one up again. */
  private refused: Spoken | null = null;
  private show: (language: Spoken | null) => void;

  constructor(show: (language: Spoken | null) => void) {
    this.show = show;
  }

  /** What YouTube says of the video in front now. */
  names(language: Spoken | null): void {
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
    this.refused = this.named ?? this.heard;
    this.fits();
  }

  private tell(): void {
    this.show(this.named ?? this.heard);
  }
}
