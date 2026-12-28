/** What the pages of the overlay are told (src-tauri/src/overlay.rs hands it on). */
export type Told =
  | { type: 'look'; look: unknown }
  /** All words of one sentence so far: those that were misheard come again, put right. `under`: the same in the other language. */
  | { type: 'words'; sentence: string; words: string[]; under: string }
  | { type: 'clear' };

export const wordsOf = (text: string): string[] => text.trim().split(/\s+/).filter(Boolean).map((w) => w.slice(0, 100));

export interface LineView {
  /** Another one: a new line. */
  key: string;
  words: string[];
  /** Another line waits: ask again after so many ms. */
  next: number | null;
}

/** A word is read in this time, before its line may go. Faster than anybody speaks. */
export const READ_MS = 180;

/**
 * Cuts a sentence into lines. Many words at once come line by line, not only the last of them. A line that is
 * over never comes back, whatever is put right in it later: the screen would flicker.
 */
export class Lines {
  private sentence: string | null = null;
  private words: readonly string[] = [];
  private from = 0;
  private size = 1;
  /** From when on everything in this line has been read, and how many of its words were shown. */
  private readAt = 0;
  private shown = 0;
  /** Sentences that are over. Whatever is still told of them, they do not come back. */
  private past: string[] = [];
  /** Sentences that came before this one was read. */
  private queue: { sentence: string; words: readonly string[] }[] = [];

  put(sentence: string, words: readonly string[], perLine: number, now: number): LineView {
    if (this.past.includes(sentence)) return this.view(now);
    this.size = Math.max(1, Math.floor(perLine));
    const waits = this.queue.find((q) => q.sentence === sentence);
    if (waits) waits.words = words;
    else if (sentence === this.sentence) this.words = words;
    else this.queue.push({ sentence, words });
    return this.view(now);
  }

  view(now: number): LineView {
    for (;;) {
      const count = Math.max(0, Math.min(this.size, this.words.length - this.from));
      if (count > this.shown) {
        this.readAt = Math.max(this.readAt, now) + (count - this.shown) * READ_MS;
        this.shown = count;
      }
      const more = this.words.length - this.from > this.size, [then] = this.queue;
      if ((!more && !then) || now < this.readAt) return { key: `${this.sentence}:${this.from}`, words: this.words.slice(this.from, this.from + this.size), next: more || then ? this.readAt - now : null };
      if (more) this.begin(this.from + this.size);
      else {
        if (this.sentence !== null) this.past = [...this.past, this.sentence].slice(-30);
        ({ sentence: this.sentence, words: this.words } = then);
        this.queue.shift();
        this.begin(0);
      }
    }
  }

  /** Nobody speaks. What is still said of this sentence begins a new line. */
  clear(): LineView {
    this.queue = [];
    this.begin(Math.max(this.from, this.words.length));
    this.readAt = 0;
    return { key: `${this.sentence}:${this.from}`, words: [], next: null };
  }

  private begin(at: number): void {
    this.from = at;
    this.shown = 0;
  }
}
