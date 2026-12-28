import { wordsOf, type Told } from '../overlay/lines.ts';
import type { SubtitleView } from '../utils/subtitleFlow.ts';

/**
 * What the overlay is told of what was heard: always one sentence, the one being said, or the last one until
 * the next begins. `both`: the words themselves stand small under the translation.
 */
export class OverlayWords {
  private tell: (what: Told) => void;
  private both: boolean;
  /** Sentences are counted from one again whenever somebody begins anew: with this in front no two have the same name. */
  private readonly run = Date.now().toString(36);
  /** The newest sentence that was told, and as what. */
  private latest = 0;
  private told = '';

  constructor(tell: (what: Told) => void, both: boolean) {
    this.tell = tell;
    this.both = both;
  }

  put(view: SubtitleView): void {
    const block = view.blocks[view.blocks.length - 1];
    // Over, and the next has begun already: its end first.
    if (block?.out.trim() && view.open.out.trim()) this.one(block);
    // The sentence that is open gets the number after the last one that is over (SubtitleFlow counts so).
    const now = view.open.out.trim() ? { id: (block?.id ?? 0) + 1, out: view.open.out, said: view.open.said } : block?.out.trim() ? { id: block.id, out: block.out, said: block.said } : null;
    if (now) this.one(now);
  }

  private one(now: { id: number; out: string; said: string }): void {
    // Never an older one again. It was told once more with every second new word, and stood there anew each time.
    if (now.id < this.latest) return;
    const told: Told = { type: 'words', sentence: `${this.run}.${now.id}`, words: wordsOf(now.out), under: this.both ? tail(now.said) : '' };
    const text = JSON.stringify(told);
    if (text === this.told) return;
    this.latest = now.id;
    this.told = text;
    this.tell(told);
  }
}

/** Under one line there is room for one line: the end of it, which is being said now. */
const ROOM = 60;
function tail(said: string): string {
  if (said.length <= ROOM) return said;
  const end = said.slice(-ROOM);
  return `… ${end.slice(end.indexOf(' ') + 1)}`;
}
