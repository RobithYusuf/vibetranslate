import type { Piece } from '../segments.ts';
import { CJK_CHAR } from '../types.ts';
import { isArabic, joinLetters } from './arabic.ts';
import { decimal } from './content.ts';
import type { Mark } from './layout.ts';
import type { Atom, Look, Paragraph } from './paragraph.ts';
import type { Face, TargetFonts } from './targetFonts.ts';

/** The smallest thing that is placed: a letter, a space, or letters of the original. */
interface Unit {
  look: Look;
  /** Width for a size of 1; an atom has its real width instead. */
  width: number;
  face: Face | null;
  glyph: number;
  letter: string;
  space: boolean;
  atom: Atom | null;
  marks: Mark[];
  /** The base line the marks were on. */
  v?: number;
  /** How far a formula reaches over and under the base line, at its original size. */
  up?: number;
  down?: number;
}

interface Word {
  units: Unit[];
  /** Letters, for a size of 1. */
  text: number;
  /** Atoms, in the units of the page. */
  fixed: number;
  /** The space in front of it, for a size of 1; 0 where a line may end without one. */
  gap: number;
  gapUnit: Unit | null;
}

/** How a paragraph fits: a share of its size, of its line distance and of its letter width. */
export interface Fit {
  scale: number;
  stretch: number;
  /** How far under the first line each line stands. */
  drops: number[];
  lines: Word[][];
  /** It did not fit even as small as allowed. */
  forced: boolean;
}

export interface Drawn {
  commands: string;
  /** Where the words of a link stand now, in the units of the page: x0 y0 x1 y1. */
  links: { no: number; box: [number, number, number, number] }[];
  /** The new lines, in the frame of the text. */
  lines: { u0: number; u1: number; v: number; size: number }[];
}

type Levels = { levels: Uint8Array; paragraphs: { start: number; end: number; level: number }[] };
type Bidi = { getEmbeddingLevels: (text: string, base: 'rtl' | 'ltr') => Levels; getReorderedIndices: (text: string, levels: Levels) => number[]; getMirroredCharacter: (c: string) => string | null };

const NOT_FIRST = /^[!%),.:;?\]}¢°·’”†‡›℃∶、。〃〆〕〗〞﹚﹜！＂％＇），．：；？］｝～ーァィゥェォッャュョヮヵヶぁぃぅぇぉっゃゅょゎ々」』】》〉]$/;
const NOT_LAST = /^[$(£¥‘“〈《「『【〔〖〝﹙﹛＄（［｛￡￥]$/;
const STEPS = [1, 0.97, 0.94, 0.91, 0.88, 0.85, 0.82, 0.79, 0.76, 0.73, 0.7, 0.66, 0.62, 0.58, 0.54, 0.5];
/** Below this share of the size a page may tell that text got small. */
export const SMALL = 0.7;

export class Composition {
  readonly paragraph: Paragraph;
  private readonly words: Word[] = [];
  /** The width of the original letters against ours: narrow fonts stay narrow. */
  private readonly narrow: number;
  private readonly rtl: boolean;
  private readonly bidi: Bidi | null;
  private readonly fonts: TargetFonts;

  constructor(paragraph: Paragraph, pieces: Piece[], fonts: TargetFonts, bidi: Bidi | null) {
    this.paragraph = paragraph;
    this.fonts = fonts;
    this.bidi = bidi;
    this.rtl = bidi !== null;
    this.narrow = this.measureOriginal();
    this.build(pieces);
  }

  private measureOriginal(): number {
    let ours = 0;
    let theirs = 0;
    const { block, looks } = this.paragraph;
    for (const line of block.lines) {
      for (const m of line.marks) {
        if (m.blank || m.g.op.font.math) continue;
        const face = this.fonts.face(m.g.letter.text, { ...looks[0], bold: m.g.op.font.bold, italic: m.g.op.font.italic });
        if (!face || m.g.letter.text.length !== 1) continue;
        ours += face.font.width(m.g.letter.text.charCodeAt(0)) * m.size;
        theirs += m.end - m.u;
      }
    }
    return ours > 0 && theirs > 0 ? Math.min(1, Math.max(0.78, theirs / ours)) : 1;
  }

  private build(pieces: Piece[]): void {
    const { looks, atoms, block } = this.paragraph;
    let word: Word | null = null;
    let gap: Unit | null = null;
    let letterBefore = '';
    const start = (): Word => {
      const w: Word = { units: [], text: 0, fixed: 0, gap: gap ? gap.width : 0, gapUnit: gap };
      this.words.push(w);
      gap = null;
      return w;
    };
    for (const p of pieces) {
      if (p.atom !== undefined) {
        const atom = atoms[p.atom];
        atom.groups.forEach(({ marks: group, v }, i) => {
          const width = Math.max(...group.map((m) => m.end)) - Math.min(...group.map((m) => m.u));
          const before = atom.groups[i - 1]?.v === v ? atom.groups[i - 1].marks : null;
          if (before) {
            const space = Math.min(...group.map((m) => m.u)) - Math.max(...before.map((m) => m.end));
            if (space > block.size * 0.16) gap = { look: looks[0], width: space / block.size, face: null, glyph: 0, letter: ' ', space: true, atom: null, marks: [] };
          }
          const lines = i === atom.groups.length - 1 ? block.frame.shapes.filter((s) => atom.bars.includes(s.shape)) : [];
          const wide = Math.max(width, ...lines.map((s) => s.x1 - Math.min(...group.map((m) => m.u))));
          if (!word || gap || i) word = start();
          word.units.push({
            look: looks[0], width: wide, face: null, glyph: 0, letter: 'A', space: false, atom, marks: group, v,
            up: Math.max(...group.map((m) => m.v - v + (m.g.letter.text === '√' ? 0 : m.size * 0.7)), ...lines.map((s) => s.y1 - v)),
            down: Math.max(...group.map((m) => v - m.v + m.size * 0.22)),
          });
          word.fixed += wide;
        });
        letterBefore = 'A';
        continue;
      }
      const look = looks[p.style] ?? looks[0];
      for (const token of p.text.normalize('NFC').split(/([ \t\r\n\u2002-\u200a]+)/)) {
        if (!token) continue;
        if (/^[ \t\r\n\u2002-\u200a]+$/.test(token)) {
          const face = this.fonts.face(' ', look);
          if (this.words.length) gap = { look, width: (face ? face.font.width(32) : 0.27) * look.ratio, face, glyph: face ? face.font.use(32) : 0, letter: ' ', space: true, atom: null, marks: [] };
          word = null;
          continue;
        }
        for (const { code, says } of isArabic(token) ? joinLetters(token) : [...token].map((c) => ({ code: c.codePointAt(0) as number, says: c }))) {
          const letter = String.fromCodePoint(code);
          const wide = CJK_CHAR.test(letter);
          const breaks = wide || CJK_CHAR.test(letterBefore) || /[\u2014\u2013/]/.test(letterBefore) || (letterBefore === '-' && /\p{L}/u.test(letter));
          if (!word || (breaks && !NOT_FIRST.test(letter) && !NOT_LAST.test(letterBefore))) word = start();
          const face = this.fonts.face(letter, look);
          letterBefore = letter;
          if (!face) continue;
          const width = face.font.width(code) * look.ratio;
          word.units.push({ look, width, face, glyph: face.font.use(code, says), letter, space: false, atom: null, marks: [] });
          word.text += width;
        }
      }
    }
  }

  private width(w: Word, size: number, stretch: number, scale: number): number {
    return w.text * size * stretch + w.fixed * scale;
  }

  private breakLines(scale: number, stretch: number, room: number): { lines: Word[][]; tooWide: boolean } {
    const { block } = this.paragraph;
    const size = block.size * scale;
    const lines: Word[][] = [];
    let line: Word[] = [];
    let used = 0;
    let tooWide = false;
    let most = room - (this.rtl ? Math.max(0, block.indent) : Math.max(-room / 2, block.indent));
    for (const w of this.words) {
      const own = this.width(w, size, stretch, scale);
      const gap = line.length ? w.gap * size * stretch : 0;
      if (line.length && used + gap + own > most + 0.01) {
        lines.push(line);
        line = [];
        used = 0;
        most = room;
      }
      if (!line.length && own > most + 0.01) tooWide = true;
      used += (line.length ? gap : 0) + own;
      line.push(w);
    }
    if (line.length) lines.push(line);
    return { lines, tooWide };
  }

  /** How far under the first line each line stands. A line with a tall formula gets more room. */
  private drops(lines: Word[][], leading: number, scale: number): number[] {
    const size = this.paragraph.block.size * scale;
    const reach = (words: Word[], side: 'up' | 'down', usual: number) =>
      Math.max(usual, ...words.map((w) => Math.max(0, ...w.units.map((u) => (u[side] ?? 0) * scale))));
    const out = [0];
    for (let i = 1; i < lines.length; i++) {
      out.push(out[i - 1] + Math.max(leading, reach(lines[i - 1], 'down', size * 0.22) + reach(lines[i], 'up', size * 0.7) + size * 0.05));
    }
    return out;
  }

  private room(): number {
    const { block } = this.paragraph;
    const { left, right } = block.limit;
    if (block.align === 'center') {
      const middle = (block.u0 + block.u1) / 2;
      return Math.max(block.u1 - block.u0, 2 * Math.min(middle - left, right - middle));
    }
    // Read from the right, every line starts at the right edge, also a first one that stood out to the left.
    if (this.rtl && block.lines.length > 1 && block.align !== 'right') return block.u1 - Math.min(...block.lines.slice(1).map((l) => l.u0));
    const rightSide = block.align === 'right' || (this.rtl && block.lines.length === 1 && block.align !== 'left');
    return rightSide ? block.u1 - left : right - Math.min(...block.lines.slice(block.lines.length > 1 ? 1 : 0).map((l) => l.u0));
  }

  /** The largest size, not over `most`, at which the text stays clear of its neighbours. */
  fit(most = 1): Fit {
    const { block } = this.paragraph;
    const first = block.lines[0].v;
    const room = this.room();
    const single = block.lines.length === 1;
    const original = this.breakLines(1, 1, room);
    let last: Fit = { scale: 1, stretch: 1, drops: this.drops(original.lines, block.leading, 1), lines: original.lines, forced: true };
    for (const scale of STEPS) {
      if (scale > most + 0.001) continue;
      const size = block.size * scale;
      // The original line distance first, then a little less of it; never less than the letters need.
      const least = Math.min(block.leading, size * 1.08);
      for (const stretch of [this.narrow, this.narrow * 0.96]) {
        const { lines, tooWide } = this.breakLines(scale, stretch, room);
        const n = lines.length;
        const depth = first - size * 0.22 - block.limit.bottom;
        const kept = first - size * 0.22 - block.bottom;
        const wanted = Math.min(block.leading * (scale < 1 ? Math.max(scale, 0.93) : 1), n > 1 && kept > 0 && !single ? Math.max(least, kept / (n - 1)) : Infinity);
        let leading = n > 1 ? Math.min(wanted, depth / (n - 1)) : block.leading;
        let drops = this.drops(lines, leading, scale);
        if (drops[n - 1] > depth && n > 1) {
          leading = Math.max(least, leading - (drops[n - 1] - depth) / (n - 1));
          drops = this.drops(lines, leading, scale);
        }
        last = { scale, stretch, drops, lines, forced: tooWide || (n > 1 && (leading < least - 0.01 || drops[n - 1] > depth + size * 0.1)) };
        if (!last.forced) return last;
      }
    }
    return last;
  }

  /** The commands that draw it. */
  draw(fit: Fit): Drawn {
    const { block } = this.paragraph;
    const { frame } = block;
    const size = block.size * fit.scale;
    const out: string[] = [];
    const links: Drawn['links'] = [];
    const taken: Drawn['lines'] = [];
    const place = (u: number, v: number): [number, number] => [u * frame.cos - v * frame.sin, u * frame.sin + v * frame.cos];
    const room = this.room();
    const left = Math.min(...block.lines.slice(block.lines.length > 1 ? 1 : 0).map((l) => l.u0));
    // Text that is read from the right starts at the right, unless it stood in the middle.
    const align = this.rtl && (block.align === 'left' || block.align === 'justify') ? 'right' : block.align;
    const rightEdge = this.rtl && block.align !== 'right' && block.lines.length === 1 ? Math.max(block.u1, Math.min(block.limit.right, block.u0 + this.lineWidth(fit.lines[0] ?? [], size, fit))) : block.u1;
    let color = '';
    const bars = new Set<Atom>();
    fit.lines.forEach((words, no) => {
      const v = block.lines[0].v - fit.drops[no];
      const width = this.lineWidth(words, size, fit);
      const indent = no === 0 ? (this.rtl ? Math.max(0, block.indent) : block.indent) : 0;
      let u = align === 'center' ? (block.u0 + block.u1) / 2 - width / 2 : align === 'right' ? rightEdge - width - (block.align === 'right' ? 0 : indent) : left + indent;
      let extra = 0;
      const gaps = words.slice(1).filter((w) => w.gap).length;
      if (block.align === 'justify' && no < fit.lines.length - 1 && gaps) {
        const free = room - indent - width;
        if (free > 0 && free / gaps < size * 1.5) {
          extra = free / gaps;
          if (align === 'right') u -= free;
        }
      }
      taken.push({ u0: u, u1: u + width + extra * gaps, v, size });
      let units: Unit[] = [];
      words.forEach((w, i) => {
        if (i && w.gapUnit) units.push(w.gapUnit);
        units.push(...w.units);
      });
      if (this.bidi) units = this.reorder(units);

      let run: { face: Face; look: Look; u: number; codes: string } | null = null;
      let pen = 0; // how far the text matrix already went
      const flush = () => {
        if (run) {
          const s = size * run.look.ratio;
          const [x, y] = place(run.u, v);
          const slant = run.face.fakeItalic ? 0.21 : 0;
          const m = [frame.cos, frame.sin, frame.cos * slant - frame.sin, frame.sin * slant + frame.cos, x, y];
          const setting = `/${run.face.key} ${decimal(s)} Tf ${decimal(fit.stretch * 100)} Tz `;
          const pre = run.look.fill === color ? '' : `${run.look.fill} `;
          color = run.look.fill;
          const thick = run.face.fakeBold ? `${strokeOf(run.look.fill)} ${decimal(s * 0.03)} w 2 Tr ` : '';
          out.push(`${pre}${thick}${setting}${m.map(decimal4).join(' ')} Tm [<${run.codes}>] TJ${thick ? ' 0 Tr' : ''}`);
        }
        run = null;
      };
      let lineAt: { u: number; look: Look } | null = null;
      const endUnderline = (to: number) => {
        if (lineAt && to > lineAt.u) this.rule(out, place, lineAt.u, to, v - size * 0.12, Math.max(0.4, size * 0.05), lineAt.look.fill);
        lineAt = null;
      };
      let link = -1;
      let linkFrom = 0;
      const endLink = (to: number) => {
        if (link >= 0 && to > linkFrom) {
          const [a, b] = [place(linkFrom, v - size * 0.22), place(to, v + size * 0.78)];
          links.push({ no: link, box: [Math.min(a[0], b[0]), Math.min(a[1], b[1]), Math.max(a[0], b[0]), Math.max(a[1], b[1])] });
        }
        link = -1;
      };
      for (const unit of units) {
        const step = unit.atom ? unit.width * fit.scale : unit.width * size * fit.stretch + (unit.space ? extra : 0);
        const goesTo = unit.atom ? unit.atom.link : unit.look.link;
        if (goesTo !== link && !unit.space) {
          endLink(u);
          link = goesTo;
          linkFrom = u;
        }
        const lined: Look | null = !unit.atom && unit.look.underlined ? unit.look : unit.space && lineAt ? (lineAt as { look: Look }).look : null;
        if (!lined) endUnderline(u);
        else if (!lineAt) lineAt = { u, look: lined };
        if (unit.atom) {
          flush();
          color = '';
          this.drawAtom(out, unit, u, v, fit.scale, place);
          if (!bars.has(unit.atom)) {
            bars.add(unit.atom);
            const from = Math.min(...unit.marks.map((m) => m.u));
            for (const bar of unit.atom.bars) {
              const s = frame.shapes.find((x) => x.shape === bar);
              if (s) this.rule(out, place, u + (s.x0 - from) * fit.scale, u + (s.x1 - from) * fit.scale, v + ((s.y0 + s.y1) / 2 - (unit.v ?? 0)) * fit.scale, Math.max(0.3, s.y1 - s.y0) * fit.scale, fillOf(bar.color));
            }
          }
        } else if (unit.face) {
          const code = unit.glyph.toString(16).padStart(4, '0');
          const s = size * unit.look.ratio;
          if (run && (run.face !== unit.face || run.look !== unit.look)) flush();
          if (!run) {
            run = { face: unit.face, look: unit.look, u, codes: '' };
            pen = u;
          }
          const off = u - pen;
          if (Math.abs(off) > 0.01) run.codes += `> ${decimal((-off * 1000) / (s * fit.stretch))} <`;
          run.codes += code;
          pen = u + unit.width * size * fit.stretch;
        }
        u += step;
      }
      flush();
      endUnderline(u);
      endLink(u);
    });
    // The transparency of most of the letters; a sign in front may have a mask of its own.
    const settings = new Map<string, { around: string[]; count: number }>();
    for (const l of block.lines) for (const m of l.marks) {
      const key = m.g.op.around.join(' ');
      const known = settings.get(key);
      if (known) known.count++;
      else settings.set(key, { around: m.g.op.around, count: 1 });
    }
    const { around } = [...settings.values()].sort((a, b) => b.count - a.count)[0];
    const gs = around.filter((a) => a.endsWith(' gs')).join(' ');
    const layers = around.filter((a) => a.endsWith('BDC'));
    return { commands: `${layers.join(' ')} q ${gs} BT\n${out.join('\n')}\nET Q ${layers.map(() => 'EMC').join(' ')}\n`, links, lines: taken };
  }

  private lineWidth(words: Word[], size: number, fit: Fit): number {
    return words.reduce((n, w, i) => n + (i ? w.gap * size * fit.stretch : 0) + this.width(w, size, fit.stretch, fit.scale), 0);
  }

  private rule(out: string[], place: (u: number, v: number) => [number, number], u0: number, u1: number, v: number, thick: number, fill: string): void {
    const [a, b] = [place(u0, v - thick / 2), place(u1, v + thick / 2)];
    // Lines cannot be drawn between BT and ET.
    out.push(`ET q ${fill} ${[Math.min(a[0], b[0]), Math.min(a[1], b[1]), Math.abs(b[0] - a[0]), Math.abs(b[1] - a[1])].map(decimal).join(' ')} re f Q BT`);
  }

  private drawAtom(out: string[], unit: Unit, u: number, v: number, scale: number, place: (u: number, v: number) => [number, number]): void {
    const from = Math.min(...unit.marks.map((m) => m.u));
    let fill = '';
    let font = '';
    for (const m of unit.marks) {
      const { op, letter } = m.g;
      const [x, y] = place(u + (m.u - from) * scale, v + (m.v - (unit.v ?? 0)) * scale);
      let s = '';
      if (op.fill !== fill) s += `${(fill = op.fill)} `;
      if (op.fontKey !== font) s += `/${(font = op.fontKey)} 1 Tf 100 Tz `;
      out.push(`${s}${[...op.shape.map((c) => c * scale), x, y].map(decimal4).join(' ')} Tm <${letter.code.toString(16).padStart(letter.size * 2, '0')}> Tj`);
    }
  }

  private reorder(units: Unit[]): Unit[] {
    const bidi = this.bidi as Bidi;
    // One place in the text for each unit; joined pairs count as one Arabic letter.
    const text = units.map((x) => (x.letter.length === 1 ? x.letter : 'A')).join('');
    const levels = bidi.getEmbeddingLevels(text, 'rtl');
    return bidi.getReorderedIndices(text, levels).map((i) => {
      const unit = units[i];
      const mirrored = levels.levels[i] % 2 && !unit.atom ? bidi.getMirroredCharacter(unit.letter) : null;
      const face = mirrored ? this.fonts.face(mirrored, unit.look) : null;
      return face && mirrored ? { ...unit, face, glyph: face.font.use(mirrored.charCodeAt(0)), letter: mirrored } : unit;
    });
  }
}

const decimal4 = (v: number): string => (Math.abs(v) < 0.00005 ? '0' : String(Math.round(v * 10000) / 10000).replace(/^(-?\d*\.?\d*)e.*$/, '0'));
/** The same colour for lines instead of areas, and the other way round. */
const strokeOf = (fill: string): string => fill.replace(/\b(cs|scn|sc|rg|g|k)\b(?=\s|$)/g, (c) => c.toUpperCase());
const fillOf = (stroke: string): string => stroke.replace(/\b(CS|SCN|SC|RG|G|K)\b(?=\s|$)/g, (c) => c.toLowerCase());
