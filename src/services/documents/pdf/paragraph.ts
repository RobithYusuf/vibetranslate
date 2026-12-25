import { CJK_CHAR, worthTranslating } from '../types.ts';
import type { Piece, Segment } from '../segments.ts';
import type { Shape } from './content.ts';
import { formulaAt, inReadingOrder, spaced, type Block, type Line, type Mark } from './layout.ts';

/** How some words of a paragraph look. Number 0 is the look of most of it. */
export interface Look {
  bold: boolean;
  italic: boolean;
  family: 'sans' | 'serif' | 'mono';
  /** The colour command as it was in the file. */
  fill: string;
  /** Against the size of the paragraph. */
  ratio: number;
  underlined: boolean;
  link: number;
}

/** Letters that move as they are: a formula, an address, a word of code, a footnote mark. */
export interface Atom {
  /** Parts between which a line may end, and the base line each was on. */
  groups: { marks: Mark[]; v: number }[];
  /** Lines that belong to it: the bar of a fraction. */
  bars: Shape[];
  link: number;
}

export interface Paragraph {
  block: Block;
  segment: Segment;
  looks: Look[];
  atoms: Atom[];
}

const MATH_SIGN = /[\u2190-\u22ff\u2308-\u230b\u25a0-\u27bf\u27c0-\u2bff\u{1d400}-\u{1d7ff}\u{1f000}-\u{1faff}\ufe0f]/u;
const NEUTRAL = /^[\d+\-−=<>≤≥±×·*/|(){}[\],.:;%'′]+$/;
const ADDRESS = /^[(<]?(https?:\/\/|www\.|doi:|mailto:)\S+$|^\S+@[\w-]+\.[\w.]+[,;.)]*$|^(\w[\w-]*\.)+(com|org|net|gov|edu|io|id|int|mil|eu|uk|de)(\/\S*)?[,;.)]*$/i;

interface Word {
  marks: Mark[];
  text: string;
  spaceBefore: boolean;
  formula?: boolean;
}
interface Part {
  kind: 'text' | 'atom';
  marks: Mark[];
  spaceBefore: boolean;
  line: Line;
  glued: boolean;
  math: boolean;
}

function wordsOf(line: Line): Word[] {
  const words: Word[] = [];
  let space = false;
  let last: Mark | null = null;
  for (const m of inReadingOrder(line.marks)) {
    if (m.blank) {
      space = true;
      continue;
    }
    const formula = formulaAt(m);
    if (formula) {
      const w = words[words.length - 1];
      if (last && w?.formula && formulaAt(w.marks[0]) === formula) w.marks.push(m);
      else words.push({ marks: [m], text: '\ufffc', spaceBefore: last !== null && (space || spaced(last, m)), formula: true });
      if (!last || m.end > last.end) last = m;
      space = false;
      continue;
    }
    if (last && !space && !spaced(last, m) && words[words.length - 1].formula) words.push({ marks: [m], text: m.g.letter.text || '\ufffc', spaceBefore: false });
    else if (!last || space || spaced(last, m)) words.push({ marks: [m], text: m.g.letter.text || '\ufffc', spaceBefore: last !== null });
    else {
      const w = words[words.length - 1];
      w.marks.push(m);
      w.text += m.g.letter.text || '\ufffc';
    }
    last = m;
    space = false;
  }
  return words;
}

/** Every word of the document so far, to see whether "trans-" + "lation" is one word or two. */
export class Vocabulary {
  private readonly words = new Set<string>();
  add(text: string): void {
    for (const [w] of text.matchAll(/[\p{L}][\p{L}-]*\p{L}/gu)) this.words.add(w.toLowerCase());
  }
  /** Does the hyphen at the end of a line belong to the word? */
  keepsHyphen(before: string, after: string): boolean {
    const a = /[\p{L}\p{N}-]*$/u.exec(before.slice(0, -1))?.[0].toLowerCase() ?? '';
    const b = /^[\p{L}-]*/u.exec(after)?.[0].toLowerCase() ?? '';
    if (this.words.has(a + b)) return false;
    if (this.words.has(`${a}-${b}`)) return true;
    return a.includes('-') || /^(self|non|well|semi|multi|cross|high|low|long|short|end|state|real|open|all|ex|co)$/.test(a);
  }
}

export function toParagraph(block: Block, vocabulary: Vocabulary, codeIsText: boolean): Paragraph | null {
  const parts: Part[] = [];
  for (const line of block.lines) {
    const own: Part[] = [];
    for (const w of wordsOf(line)) own.push(...splitWord(w, line, codeIsText));
    parts.push(...joinFormulas(own));
  }
  const textLetters = parts.reduce((n, p) => n + (p.kind === 'text' ? p.marks.length : 0), 0);
  const text = parts.filter((p) => p.kind === 'text').map((p) => p.marks.map((m) => m.g.letter.text).join('')).join(' ');
  if (!worthTranslating(text)) return null;
  // Mostly signs: a formula on its own line, with a word like "if" in it.
  const mathLetters = parts.reduce((n, p) => n + (p.kind === 'atom' && p.math ? p.marks.length : 0), 0);
  if (mathLetters > textLetters * 1.5 && !/\p{L}{4}/u.test(text)) return null;

  if (isNames(parts, text)) return null;

  // The looks, the most frequent one first.
  const looks: Look[] = [];
  const keys = new Map<string, number>();
  const counts = new Map<number, number>();
  const lookOf = (m: Mark): number => {
    const { font, fill, tint } = m.g.op;
    let ratio = m.size / block.size;
    if (ratio > 0.68 && ratio < 1.45) ratio = 1; // small capitals and slightly different fonts
    const family = font.family === 'mono' && !codeIsText ? 'mono' : font.family;
    const key = `${font.bold}|${font.italic}|${family}|${tint}|${ratio.toFixed(1)}|${m.underlined}|${m.link}`;
    let no = keys.get(key);
    if (no === undefined) {
      no = looks.length;
      keys.set(key, no);
      looks.push({ bold: font.bold, italic: font.italic, family, fill, ratio, underlined: m.underlined, link: m.link });
    }
    return no;
  };
  for (const p of parts) if (p.kind === 'text') for (const m of p.marks) counts.set(lookOf(m), (counts.get(lookOf(m)) ?? 0) + 1);
  const base = [...counts].sort((a, b) => b[1] - a[1])[0][0];
  if (base !== 0) [looks[0], looks[base]] = [looks[base], looks[0]];
  const swap = (no: number) => (no === base ? 0 : no === 0 ? base : no);

  const atoms: Atom[] = [];
  const pieces: Piece[] = [];
  const add = (t: string, style: number) => {
    if (!t) return;
    const last = pieces[pieces.length - 1];
    if (last && last.atom === undefined && last.style === style) last.text += t;
    else pieces.push({ text: t, style });
  };
  parts.forEach((p, i) => {
    const before = parts[i - 1];
    if (before?.kind === 'atom' && before.line !== p.line && !before.math && atoms.length) {
      // An address that went on in the next line is still one address.
      const plain = before.marks.map((m) => m.g.letter.text).join('');
      const rest = p.marks.map((m) => m.g.letter.text).join('');
      if (/\/|www\./.test(plain) && /^\S*[/._=&?-]\S*$/.test(rest.replace(/[.,;)]$/, '')) && !ADDRESS.test(rest)) {
        let end = p.marks.length;
        while (end > 1 && /^[,;.)]$/.test(p.marks[end - 1].g.letter.text)) end--;
        atoms[atoms.length - 1].groups.push(...groupsOf({ ...p, marks: p.marks.slice(0, end) }));
        p.marks.slice(end).forEach((m) => add(m.g.letter.text, 0));
        return;
      }
    }
    let space = p.spaceBefore;
    if (before && before.line !== p.line) {
      const last = pieces[pieces.length - 1];
      const first = p.marks[0].g.letter.text;
      space = true;
      if (last?.atom === undefined && last && p.kind === 'text') {
        if (/\u00ad$/.test(last.text)) {
          last.text = last.text.slice(0, -1);
          space = false;
        } else if (/\p{L}[-\u2010]$/u.test(last.text) && /^\p{Ll}/u.test(first)) {
          const rest = p.marks.map((m) => m.g.letter.text).join('');
          if (!vocabulary.keepsHyphen(last.text, rest)) last.text = last.text.slice(0, -1);
          space = false;
        } else if (CJK_CHAR.test(last.text.slice(-1)) && CJK_CHAR.test(first)) space = false;
      }
    }
    if (space && pieces.length) {
      const last = pieces[pieces.length - 1];
      const next = p.kind === 'text' ? swap(lookOf(p.marks[0])) : -1;
      add(' ', last.atom === undefined && last.style === next ? next : 0);
    }
    if (p.kind === 'text') for (const m of p.marks) add(m.g.letter.text, swap(lookOf(m)));
    else {
      const plain = p.marks.map((m) => m.g.letter.text).join('');
      const small = Math.max(...p.marks.map((m) => m.size));
      const [u0, u1] = [Math.min(...p.marks.map((m) => m.u)), Math.max(...p.marks.map((m) => m.end))];
      const known = new Set(p.marks.flatMap((m) => formulaAt(m)?.bars ?? []));
      const bars = known.size ? [...known] : p.math ? block.frame.shapes.filter((s) => s.shape.kind === 'line' && s.shape.start >= 0 && s.y1 - s.y0 < 1.5
        && s.x0 > u0 - small * 0.5 && s.x1 < u1 + small * 0.5 && s.y0 > p.line.v - block.size * 0.4 && s.y1 < p.line.v + block.size * 1.3 && !block.underlines.includes(s.shape)).map((s) => s.shape) : [];
      pieces.push({ text: standIn(p, plain), style: 0, atom: atoms.length, glued: p.glued, open: parts[i + 1]?.line === p.line && !parts[i + 1].spaceBefore && parts[i + 1].kind === 'text' && /^\p{L}/u.test(parts[i + 1].marks[0].g.letter.text) });
      atoms.push({ groups: groupsOf(p), bars, link: p.marks[0].link });
    }
  });
  const marks: Record<number, 'b' | 'i'> = {};
  looks.forEach((l, i) => {
    if (i && l.bold !== looks[0].bold && l.italic === looks[0].italic) marks[i] = 'b';
    else if (i && l.italic !== looks[0].italic && l.bold === looks[0].bold) marks[i] = 'i';
  });
  return { block, segment: { pieces, marks }, looks, atoms };
}

/** The authors under a title, with their footnote marks: names stay as they are. */
function isNames(parts: Part[], text: string): boolean {
  const raised = parts.filter((p) => p.kind === 'atom' && p.marks.every((m) => m.size < p.line.size * 0.86)).length;
  const words = text.split(/[\s,;·]+/).filter((w) => /\p{L}/u.test(w));
  if (raised < 2 || words.length > raised * 5 + 3) return false;
  const small = words.filter((w) => !/^\p{Lu}/u.test(w) && !/^(and|und|et|y|e|dan|da|de|del|den|der|di|dos|du|el|la|le|ten|ter|van|von|zu|bin|al)$/.test(w)).length;
  return small === 0;
}

/** What the translator sees instead: short, so that a small model does not start to translate it. */
function standIn(p: Part, plain: string): string {
  if (p.glued || p.marks.every((m) => m.size < p.line.size * 0.86)) return '';
  if (p.math) return /^[\x21-\x7e\u0370-\u03ff]{1,8}$/.test(plain) ? plain : 'X';
  return ADDRESS.test(plain) ? 'URL' : /^[\w.()-]{1,20}$/.test(plain) ? plain : 'X';
}

/** Formulas and code end a line only at a space, addresses also behind a sign. */
function groupsOf(p: Part): Atom['groups'] {
  const groups: Atom['groups'] = [{ marks: [], v: p.line.v }];
  p.marks.forEach((m, i) => {
    const before = p.marks[i - 1];
    if (before && !p.math && (spaced(before, m) || (p.marks.length > 25 && /[/?&=_.-]/.test(before.g.letter.text) && !/[/.]/.test(m.g.letter.text)))) groups.push({ marks: [], v: p.line.v });
    groups[groups.length - 1].marks.push(m);
  });
  return groups;
}

function splitWord(w: Word, line: Line, codeIsText: boolean): Part[] {
  const part = (kind: Part['kind'], marks: Mark[], spaceBefore: boolean, math = false, glued = false): Part => ({ kind, marks, spaceBefore, line, glued, math });
  if (w.formula) return [part('atom', w.marks, w.spaceBefore, true)];
  if (ADDRESS.test(w.text)) {
    let end = w.marks.length;
    while (end > 1 && /^[,;.)]$/.test(w.marks[end - 1].g.letter.text)) end--;
    const start = /^[(<]/.test(w.text) ? 1 : 0;
    return [part('text', w.marks.slice(0, start), w.spaceBefore), part('atom', w.marks.slice(start, end), w.spaceBefore && !start), part('text', w.marks.slice(end), false)].filter((p) => p.marks.length);
  }
  if (!codeIsText && w.marks.every((m) => m.g.op.font.family === 'mono' || /^[,.;:()'"“”]$/.test(m.g.letter.text)) && w.marks.some((m) => m.g.op.font.family === 'mono')) {
    let end = w.marks.length;
    while (end > 1 && w.marks[end - 1].g.op.font.family !== 'mono') end--;
    let start = 0;
    while (start < end - 1 && w.marks[start].g.op.font.family !== 'mono') start++;
    return [part('text', w.marks.slice(0, start), w.spaceBefore), part('atom', w.marks.slice(start, end), w.spaceBefore && !start), part('text', w.marks.slice(end), false)].filter((p) => p.marks.length);
  }
  const raised = (m: Mark) => m.size < line.size * 0.86 && Math.abs(m.v - line.v) > line.size * 0.1;
  const math = (m: Mark) => m.g.op.font.math || !m.g.letter.text || MATH_SIGN.test(m.g.letter.text);
  const flags = w.marks.map((m) => (math(m) ? 2 : raised(m) ? 1 : 0));
  if (!flags.some(Boolean)) return [part('text', w.marks, w.spaceBefore)];
  const plain = w.marks.filter((_, i) => !flags[i]).map((m) => m.g.letter.text).join('');
  if (flags.includes(2) && !/\p{L}{3}/u.test(plain)) {
    let end = w.marks.length;
    while (end > 1 && !flags[end - 1] && /^[,;.:]$/.test(w.marks[end - 1].g.letter.text)) end--;
    return [part('atom', w.marks.slice(0, end), w.spaceBefore, true), part('text', w.marks.slice(end), false)].filter((p) => p.marks.length);
  }
  const out: Part[] = [];
  w.marks.forEach((m, i) => {
    const last = out[out.length - 1];
    const kind = flags[i] ? 'atom' : 'text';
    if (last && last.kind === kind) {
      last.marks.push(m);
      last.math = last.math || flags[i] === 2;
    } else out.push(part(kind, [m], out.length === 0 && w.spaceBefore, flags[i] === 2, out.length > 0));
  });
  return out;
}

/** "x", "=", "3" next to each other are one formula. */
function joinFormulas(parts: Part[]): Part[] {
  const out: Part[] = [];
  const textOf = (p: Part) => p.marks.map((m) => m.g.letter.text).join('');
  for (let i = 0; i < parts.length; i++) {
    const p = parts[i];
    const last = out[out.length - 1];
    if (last && last.kind === 'atom' && !p.glued) {
      const code = (q: Part) => !q.math && q.marks[0].g.op.font.family === 'mono';
      if (p.kind === 'atom' && ((last.math && p.math) || (code(last) && code(p)))) {
        last.marks.push(...p.marks);
        continue;
      }
      if (last.math && p.kind === 'text' && NEUTRAL.test(textOf(p))) {
        let k = i;
        while (k < parts.length && k - i < 4 && parts[k].kind === 'text' && NEUTRAL.test(textOf(parts[k]))) k++;
        if (parts[k]?.kind === 'atom' && parts[k].math) {
          for (; i <= k; i++) last.marks.push(...parts[i].marks);
          i--;
          continue;
        }
        // "x = 3": the sign says that the number belongs to it.
        if (/^[=<>≤≥+−×-]/.test(textOf(p)) && k > i) {
          for (; i < k; i++) last.marks.push(...parts[i].marks);
          i--;
          const end = last.marks[last.marks.length - 1];
          if (/^[.,;:]$/.test(end.g.letter.text)) {
            last.marks.pop();
            out.push({ ...p, marks: [end], spaceBefore: false, glued: false });
          }
          continue;
        }
      }
    }
    out.push(p);
  }
  return out;
}
