import { worthTranslating } from './types.ts';
import type { Piece, Segment } from './segments.ts';

const ADDRESS = /(?:https?:\/\/|www\.|mailto:|doi:)[^\s<>"'“”]*[^\s<>"'“”.,;:!?)\]}]|\b[\w.+-]{1,64}@[\w-]{1,63}(?:\.[\w-]{1,63})+/gi;
const WORD = /[\p{L}\p{N}]/u;

/**
 * Collects the text of one paragraph with its looks and the things in it that must not change.
 * `L` is what a format knows about a look (tags, run properties), `A` what it needs to write a
 * thing back.
 */
export class Inline<L, A> {
  looks: L[] = [];
  readonly atoms: A[] = [];
  private pieces: Piece[] = [];
  private readonly numbers = new Map<string, number>();
  private readonly plain: (text: string, look: L) => A;

  /** `plain` makes an unchangeable thing of a piece of text (an address). */
  constructor(plain: (text: string, look: L) => A) {
    this.plain = plain;
  }

  text(text: string, key: string, look: L): void {
    if (!text) return;
    let style = this.numbers.get(key);
    if (style === undefined) {
      style = this.looks.length;
      this.numbers.set(key, style);
      this.looks.push(look);
    }
    let at = 0;
    for (const m of text.matchAll(ADDRESS)) {
      this.add(text.slice(at, m.index), style);
      this.atom(this.plain(m[0], look), 'URL');
      at = m.index + m[0].length;
    }
    this.add(text.slice(at), style);
  }

  private add(text: string, style: number): void {
    if (!text) return;
    const last = this.pieces[this.pieces.length - 1];
    if (last && last.atom === undefined && last.style === style) last.text += text;
    else this.pieces.push({ text, style });
  }

  /** `says` stands for it in the sentence; '' for something without a meaning of its own. */
  atom(atom: A, says = '', inOrder = false): void {
    const clean = says.trim();
    this.pieces.push({ text: /^[\w.,()-]{1,20}$/.test(clean) ? clean : clean ? 'X' : '', style: 0, atom: this.atoms.length, inOrder });
    this.atoms.push(atom);
  }

  get empty(): boolean {
    return this.pieces.length === 0;
  }

  /** Null when there is nothing to translate. */
  finish(markOf?: (look: L, base: L) => 'b' | 'i' | null): Segment | null {
    const { pieces } = this;
    if (!worthTranslating(pieces.map((p) => (p.atom === undefined ? p.text : ' ')).join(''))) return null;
    // Number 0 is the look of most of the text.
    const counts = new Map<number, number>();
    for (const p of pieces) if (p.atom === undefined) counts.set(p.style, (counts.get(p.style) ?? 0) + p.text.length);
    const base = [...counts].sort((a, b) => b[1] - a[1])[0][0];
    if (base) {
      [this.looks[0], this.looks[base]] = [this.looks[base], this.looks[0]];
      for (const p of pieces) if (p.atom === undefined) p.style = p.style === base ? 0 : p.style === 0 ? base : p.style;
    }
    pieces.forEach((p, i) => {
      if (p.atom === undefined) return;
      const [before, after] = [pieces[i - 1], pieces[i + 1]];
      p.glued = before !== undefined && before.atom === undefined && WORD.test(before.text.slice(-1));
      p.open = after !== undefined && after.atom === undefined && WORD.test(after.text[0]);
    });
    const marks: Segment['marks'] = {};
    this.looks.forEach((l, i) => {
      const mark = i && markOf ? markOf(l, this.looks[0]) : null;
      if (mark) marks[i] = mark;
    });
    return { pieces, marks };
  }
}
