import { wordsOf, type Told } from '../overlay/lines.ts';
import type { SubtitleView } from '../utils/subtitleFlow.ts';

/**
 * What the overlay is told of what was heard: always one sentence, the one being said, or the last one until
 * the next begins. `both`: the words themselves stand small under the translation.
 */
export class OverlayWords {
  private tell: (what: Told) => void;
  private both: boolean;
  private told: string[] = [];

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
    const told: Told = { type: 'words', sentence: String(now.id), words: wordsOf(now.out), under: this.both ? tail(now.said) : '' };
    const text = JSON.stringify(told);
    if (this.told.includes(text)) return;
    this.told = [...this.told, text].slice(-2);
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
