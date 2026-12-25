import { bare, pieces as words, together, wordCount } from './script.ts';

/** A sentence that is final: what was said, and its translation as far as it is there. */
export interface Block {
  id: number;
  said: string;
  out: string;
  /** Its first words stand at the end of the sentence before: it goes on in the same line. */
  joins: boolean;
  /** The translation of the whole sentence, once it is there; `out` is what stood on the screen before it. */
  final?: string;
}

export interface SubtitleView {
  blocks: Block[];
  /** The sentence still being spoken. */
  open: { said: string; out: string; joins: boolean };
  /** It comes whole, from the captions of the film: no word is added to it while it is read. */
  whole?: boolean;
}

/** More than are ever on screen. */
const KEEP = 6;
/** A sentence that is still growing is translated again at most this often. */
const DRAFT_EVERY_MS = 250;
/** Heard as a whole sentence, with its question mark, and nothing was added for this long: shown up to
 *  its last word. That it is over is only certain a second or more later. Not after any other pause:
 *  measured, that is hardly sooner, and one sentence in ten comes out worse. */
const ENDED_MS = 300;

/**
 * Words on the screen stay as they are: whoever reads them must not have to start again. A draft
 * (the translation of a sentence that is still being spoken) turns around with every word heard, so
 * only what two drafts in a row agree on is shown, and from then on words are only added.
 */
export class SteadyText {
  /** Of the sentence that is being translated, in the order they came. */
  private shown: string[] = [];
  /** This many of them stand in the sentence before, which ended earlier than it seemed. */
  private before = 0;
  private last: string[] = [];

  /** The open sentence as it can be shown now. */
  draft(text: string): string {
    // The last word is a guess.
    const next = words(text.replace(/[.…。]+$/, '')).slice(0, -1);
    const sure = alike(this.last, next);
    this.last = next;
    if (sure > this.shown.length && alike(this.shown, next) === this.shown.length) this.shown.push(...next.slice(this.shown.length, sure));
    return this.text();
  }

  /** It sounds as if the sentence was over: up to its last word. */
  ended(text: string): string {
    const next = words(text.replace(/[.…。]+$/, ''));
    if (alike(this.shown, next) === this.shown.length) this.shown.push(...next.slice(this.shown.length));
    return this.text();
  }

  /** The sentence is over, and this is the whole of it. Returns what stands on the screen for it. */
  final(text: string): string {
    const whole = words(text);
    const { shown } = this;
    const same = alike(shown, whole);
    if (whole.length && same === whole.length && shown.length > whole.length) {
      // What was shown goes on into the next sentence.
      const out = this.text();
      this.start(shown.slice(same));
      return out;
    }
    const from = same === shown.length ? same : follows(shown, whole);
    let out: string[];
    if (from === null) out = whole.slice(Math.min(this.before, whole.length)); // corrected beyond recognition
    else {
      if (from && from === whole.length) shown[shown.length - 1] = withEnd(shown[shown.length - 1], whole[from - 1]);
      out = [...shown.slice(this.before), ...whole.slice(from)];
    }
    this.start([]);
    return together(out);
  }

  /** It could not be translated: what stands there stays, and the next one begins. */
  skip(): void {
    this.start([]);
  }

  /** What comes next goes on from words that are on the screen already. */
  get joins(): boolean {
    return this.before > 0;
  }

  private text(): string {
    return together(this.shown.slice(this.before));
  }

  private start(shown: string[]): void {
    this.shown = shown;
    this.before = shown.length;
    this.last = [];
  }
}

/** How many words at the beginning are the same. */
function alike(a: string[], b: string[]): number {
  let n = 0;
  while (n < a.length && n < b.length && bare(a[n]) === bare(b[n])) n++;
  return n;
}

/** The whole sentence came out differently from what is shown of it: where in it to go on. */
function follows(shown: string[], whole: string[]): number | null {
  let best: number | null = null, score = 0.9;
  for (let at = Math.max(1, shown.length - 5); at <= Math.min(whole.length, shown.length + 5); at++) {
    let same = 0;
    for (let k = 1; k <= 4 && k <= at && k <= shown.length; k++) if (bare(whole[at - k]) === bare(shown[shown.length - k])) same += k === 1 ? 1.5 : 1;
    const now = same - Math.abs(at - shown.length) * 0.1;
    if (now > score) { score = now; best = at; }
  }
  // Nothing in common, but as good as finished: the other half of it would only confuse.
  return best ?? (shown.length >= 4 ? Math.min(shown.length, whole.length) : null);
}

/** The full stop of the finished sentence belongs to a word that is there already. */
const withEnd = (word: string, final: string) => (bare(word) === bare(final) ? final : word);

/**
 * Puts together what is on the screen from what is heard: final sentences first and in order, the
 * one being spoken translated in between, so that the reader is not a whole sentence behind.
 */
export class SubtitleFlow {
  private translate: ((text: string) => Promise<string>) | null;
  private show: (view: SubtitleView) => void;
  private blocks: Block[] = [];
  private open = { said: '', out: '', joins: false };
  private todo: Block[] = [];
  private busy = false;
  private nextId = 1;
  private steady = new SteadyText();
  private drafted = '';
  private draftAt = -1e9;
  private timer: ReturnType<typeof setTimeout> | undefined;
  /** The translation of `drafted`, once it is there. */
  private draft: string | null = null;
  private pause: ReturnType<typeof setTimeout> | undefined;
  /** What is being said sounds as if it was over. */
  private ended = false;
  private over = false;

  /** `translate` null: the words themselves are the subtitle. */
  constructor(translate: ((text: string) => Promise<string>) | null, show: (view: SubtitleView) => void) {
    this.translate = translate;
    this.show = show;
  }

  hear(said: string[], open: string): void {
    said.forEach((text, i) => {
      // Until its own translation is there, the draft of it stays.
      const first = this.translate && i === 0;
      const block: Block = { id: this.nextId++, said: text, out: this.translate ? (first ? this.open.out : '') : text, joins: first ? this.open.joins : false, final: this.translate ? undefined : text };
      this.blocks.push(block);
      if (this.translate) this.todo.push(block);
    });
    if (said.length) {
      this.blocks = this.blocks.slice(-KEEP);
      this.todo = this.todo.slice(-KEEP);
      this.drafted = '';
      this.open = { said: open, out: '', joins: false };
    }
    if (said.length || open !== this.open.said) {
      clearTimeout(this.pause);
      this.ended = false;
      if (this.translate && /[.?!。？！]$/.test(open)) this.pause = setTimeout(() => { this.ended = true; this.settle(); }, ENDED_MS);
    }
    this.open = { ...this.open, said: open, out: this.translate ? (open ? this.open.out : '') : open };
    this.tell();
    this.pump();
  }

  /** Nothing has been said for a while: an empty screen. */
  clear(): void {
    if (this.todo.length || this.open.said) return;
    this.blocks = [];
    this.tell();
  }

  /** Something else shows the words now; begin with an empty screen when it stops. */
  restart(): void {
    this.blocks = [];
    this.todo = [];
    this.open = { said: '', out: '', joins: false };
    this.steady = new SteadyText();
    this.drafted = '';
    clearTimeout(this.pause);
    this.nextId++; // a draft that is on its way belongs to what was
    this.tell();
  }

  end(): void {
    this.over = true;
    clearTimeout(this.timer);
    clearTimeout(this.pause);
  }

  private tell() {
    if (!this.over) this.show({ blocks: this.blocks.map((b) => ({ ...b })), open: { ...this.open } });
  }

  /** It sounds as if it was over, and is translated: all of it can be read. */
  private settle(): void {
    if (!this.ended || this.over || this.todo.length || this.draft === null || this.drafted !== this.open.said) return;
    this.open.out = this.steady.ended(this.draft);
    this.tell();
  }

  private pump(): void {
    const { translate } = this;
    if (!translate || this.busy || this.over) return;
    const run = (text: string, then: (out: string) => void, failed?: () => void) => {
      this.busy = true;
      translate(text)
        .then(then, () => failed?.()) // what was there stays
        .finally(() => { this.busy = false; this.pump(); });
    };
    const block = this.todo.shift();
    if (block) {
      block.joins = this.steady.joins;
      run(block.said, (out) => { block.out = this.steady.final(out); block.final = out; this.open.joins = this.steady.joins; this.tell(); }, () => this.steady.skip());
      return;
    }
    const { said } = this.open;
    if (said === this.drafted || wordCount(words(said)) < 1.5) return;
    const wait = this.draftAt + DRAFT_EVERY_MS - performance.now();
    if (wait > 0) {
      clearTimeout(this.timer);
      this.timer = setTimeout(() => this.pump(), wait);
      return;
    }
    this.drafted = said;
    this.draft = null;
    this.draftAt = performance.now();
    const sentence = this.nextId;
    run(said, (out) => {
      if (this.nextId !== sentence || !this.open.said) return; // final meanwhile
      this.draft = out;
      this.open.out = this.steady.draft(out);
      this.tell();
      this.settle();
    });
  }
}
