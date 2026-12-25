import type { Box, Content, Glyph, Shape } from './content.ts';

/**
 * From letters to paragraphs. No model that looks at the page: only distances, sizes and lines.
 * Everything here is in a frame where the text runs from left to right (u) and up is v, so text
 * that is turned needs no second thought.
 */
export interface Mark {
  g: Glyph;
  u: number;
  v: number;
  /** Right edge of the letter. */
  end: number;
  size: number;
  /** A space, or nothing to see. */
  blank: boolean;
  underlined: boolean;
  link: number;
}

/** A piece of a line without a big gap in it. */
export interface Line {
  marks: Mark[];
  u0: number;
  u1: number;
  v: number;
  size: number;
  /** Starts with a bullet or a number, which stays where it is. */
  item: boolean;
  /** Must not be touched: a bullet, a row of dots, something that is not text. */
  fixed: boolean;
  bold: boolean;
  fill: string;
  text: string;
  words: number;
  /** A row of dots; a longer text in front of it may cover its beginning. */
  leader: boolean;
}

export type Align = 'left' | 'right' | 'center' | 'justify';

export interface Block {
  lines: Line[];
  u0: number;
  u1: number;
  top: number;
  bottom: number;
  size: number;
  leading: number;
  align: Align;
  /** How far the first line stands in from the others. */
  indent: number;
  /** As wide and as low as a translation may get. */
  limit: { left: number; right: number; bottom: number };
  frame: Frame;
  underlines: Shape[];
}

export interface Frame {
  angle: number;
  cos: number;
  sin: number;
  /** Lines, boxes and pictures, when the frame is not at a slant. */
  shapes: (Box & { shape: Shape })[];
  lines: Line[];
  blocks: Block[];
}

const BULLET = /^[•●▪◦○■□◆◇►▶‣⁃∙·✓✔➢➤❖*–—-]$/;
const NUMBER = /^(\(?\d{1,3}[.)]|\(?[a-zA-Z][.)]|\(?[ivxIVX]{1,5}[.)]|\d{1,2}(\.\d{1,2}){1,3}\.?)$/;
const median = (values: number[]): number => {
  if (!values.length) return 0;
  const s = [...values].sort((a, b) => a - b);
  return s[s.length >> 1];
};

export interface Link extends Box {
  no: number;
}

export function layOut(content: Content, page: Box, links: Link[] = []): Frame[] {
  const groups = new Map<number, Glyph[]>();
  for (const op of content.ops) {
    // Mode 3 is invisible: the text layer under a scan.
    if (op.mode === 3 || op.mode === 7 || op.font.vertical || !(op.size > 0.5)) continue;
    const [a, b, c, d] = op.shape;
    if (a * d - b * c <= 0) continue;
    const key = Math.round((op.angle * 180) / Math.PI + 360) % 360;
    let list = groups.get(key);
    if (!list) groups.set(key, (list = []));
    for (const item of op.items) if (typeof item !== 'number') list.push(item);
  }
  const frames: Frame[] = [];
  for (const [degrees, glyphs] of groups) {
    const angle = degrees % 90 === 0 ? (degrees * Math.PI) / 180 : glyphs[0].op.angle;
    const frame: Frame = { angle, cos: Math.cos(angle), sin: Math.sin(angle), shapes: [], lines: [], blocks: [] };
    const turn = (x: number, y: number): [number, number] => [x * frame.cos + y * frame.sin, y * frame.cos - x * frame.sin];
    const turnBox = (b: Box): Box => {
      const [p, q] = [turn(b.x0, b.y0), turn(b.x1, b.y1)];
      return { x0: Math.min(p[0], q[0]), y0: Math.min(p[1], q[1]), x1: Math.max(p[0], q[0]), y1: Math.max(p[1], q[1]) };
    };
    const straight = degrees % 90 === 0;
    if (straight) frame.shapes = content.shapes.map((shape) => ({ ...turnBox(shape), shape }));
    const area = straight ? turnBox(page) : { x0: -1e6, y0: -1e6, x1: 1e6, y1: 1e6 };
    const marks: Mark[] = [];
    for (const g of glyphs) {
      const [u, v] = turn(g.x, g.y);
      const { size } = g.op;
      if (u < area.x0 - size || u > area.x1 || v < area.y0 - size || v > area.y1 + size) continue;
      const middle = g.x + (g.advance / 2) * frame.cos;
      const height = g.y + size * 0.3 * frame.cos;
      const link = links.find((l) => middle >= l.x0 && middle <= l.x1 && height >= l.y0 && height <= l.y1);
      marks.push({
        g, u, v, end: u + Math.max(0, g.advance - (g.op.space / 1000) * g.op.fontSize * (Math.hypot(g.op.shape[0], g.op.shape[1]) / g.op.fontSize)),
        size, blank: g.letter.blank || /^\s+$/.test(g.letter.text), underlined: false, link: link ? link.no : -1,
      });
    }
    frame.lines = toLines(marks, frame);
    frame.blocks = toBlocks(frame);
    setLimits(frame, area);
    frames.push(frame);
  }
  return frames;
}

function toLines(marks: Mark[], frame: Frame): Line[] {
  // Letters that stand twice on the same place make bold text in some programs.
  const seen = new Map<string, Mark[]>();
  let single: Mark[] = [];
  for (const m of marks) {
    if (!m.blank) {
      const key = `${m.g.letter.text}${Math.round(m.v / 4)}`;
      const near = seen.get(key) ?? [];
      const twin = near.find((o) => Math.abs(o.u - m.u) < m.size * 0.08 && Math.abs(o.v - m.v) < m.size * 0.08 && Math.abs(o.size - m.size) < 0.1);
      if (twin) {
        twins(twin).push(m.g);
        continue;
      }
      near.push(m);
      seen.set(key, near);
    }
    single.push(m);
  }

  composeAccents(single);
  const { rest, formulas } = findFormulas(single, frame);
  single = rest;

  // Everything on one base line.
  single.sort((a, b) => b.v - a.v || a.u - b.u);
  const rows: Mark[][] = [];
  let row: Mark[] = [];
  for (const m of single) {
    const last = row[row.length - 1];
    if (last && Math.abs(last.v - m.v) > Math.min(last.size, m.size) * 0.08) {
      rows.push(row);
      row = [];
    }
    row.push(m);
  }
  if (row.length) rows.push(row);

  // Where text starts behind a gap. The same place in several rows is the edge of a column, even
  // when the gap is no wider than one in a stretched line.
  const isNumber = (m: Mark): boolean => /^[\d$€£+−–-]$/.test(m.g.letter.text);
  const starts: { u: number; v: number; number: boolean }[] = [];
  const holes: { from: number; to: number; v: number; size: number }[] = [];
  for (const r of rows) {
    r.sort((a, b) => a.u - b.u);
    let last: Mark | null = null;
    // A stretched line has wide gaps too, but they are all alike.
    const spaces = r.filter((m) => !m.blank).map((m, i, all) => (i ? (m.u - all[i - 1].end) / m.size : 0)).filter((gap) => gap > 0.14).sort((a, b) => a - b);
    const wide = spaces.length > 2 ? Math.min(1.6, Math.max(0.9, spaces[Math.floor(spaces.length * 0.3)] * 1.8)) : 1.6;
    for (const m of r) {
      if (m.blank) continue;
      if (!last || m.u - last.end > m.size * 0.9) starts.push({ u: m.u, v: m.v, number: isNumber(m) });
      if (last && m.u - last.end > m.size * wide) holes.push({ from: last.end, to: m.u, v: m.v, size: m.size });
      last = m;
    }
  }
  const columnAt = (m: Mark): boolean => {
    let others = 0;
    let numbers = 0;
    for (const s of starts) {
      if (Math.abs(s.u - m.u) > m.size * 0.1 || Math.abs(s.v - m.v) > m.size * 10 || Math.abs(s.v - m.v) < m.size * 0.5) continue;
      others++;
      if (s.number) numbers++;
    }
    return others >= 3 || (numbers >= 2 && isNumber(m));
  };
  // Cells in the middle of their columns start at different places, but the hole between the
  // columns goes on from row to row.
  const holeAt = (from: number, to: number, m: Mark): boolean => {
    const rowsWithHole = new Set<number>();
    for (const h of holes) if (Math.abs(h.v - m.v) > m.size * 0.5 && Math.abs(h.v - m.v) < m.size * 5 && Math.abs(h.size - m.size) < m.size * 0.2 && Math.min(h.to, to) - Math.max(h.from, from) > m.size * 0.6) rowsWithHole.add(Math.round(h.v));
    return rowsWithHole.size >= 2;
  };

  const walls = frame.shapes.filter((s) => s.y1 - s.y0 > 3 && (s.x1 - s.x0 < 2.5 || s.shape.kind !== 'image'));
  const pieces: Mark[][] = [];
  for (const r of rows) {
    const visible = r.filter((m) => !m.blank);
    const gaps: number[] = [];
    for (let i = 1; i < visible.length; i++) {
      const gap = visible[i].u - visible[i - 1].end;
      if (gap > visible[i].size * 0.14) gaps.push(gap / visible[i].size);
    }
    // The narrower gaps are the spaces between words; the wider ones may be between columns.
    gaps.sort((a, b) => a - b);
    const usual = Math.min(0.8, gaps[Math.floor(gaps.length * 0.3)] ?? 0.3);
    let piece: Mark[] = [];
    let last: Mark | null = null;
    for (const m of r) {
      if (m.blank) {
        if (piece.length) piece.push(m);
        continue;
      }
      if (last) {
        const size = Math.max(last.size, m.size);
        const gap = m.u - last.end;
        const [from, to] = [last.end, m.u];
        const most = size * (last.g.op === m.g.op ? Math.max(1.6, usual * 3) : Math.max(1, Math.min(1.5, usual * 2.6)));
        const wall = gap > size * 0.2 && walls.some((w) => w.y0 < m.v + size * 0.3 && w.y1 > m.v + size * 0.3 && ((w.x0 >= from - 0.5 && w.x0 <= to + 0.5) || (w.x1 >= from - 0.5 && w.x1 <= to + 0.5)));
        if (gap > most || wall || gap < -size * 3 || (gap > size * 0.9 && (columnAt(m) || ((usual >= 0.8 || gap > size * usual * 2.2) && holeAt(from, to, m))))) {
          pieces.push(piece);
          piece = [];
        }
      }
      piece.push(m);
      last = m;
    }
    if (piece.some((m) => !m.blank)) pieces.push(piece);
  }

  const lines = pieces.map(toLine).filter((l): l is Line => l !== null);
  joinSmall(lines);
  const torn = new Set<Line>();
  for (const f of formulas) {
    const l = toLine(f.marks.slice().sort((a, b) => a.u - b.u));
    if (!l) continue;
    // It stands on the base line of the text beside it, whatever its own letters do.
    const beside = lines.filter((h) => Math.abs(h.v - f.v) < h.size * 0.3 && Math.max(h.u0 - l.u1, l.u0 - h.u1) < h.size * 0.9 && Math.max(h.u0 - l.u1, l.u0 - h.u1) > -h.size * 0.3);
    beside.sort((a, b) => Math.abs(a.v - f.v) - Math.abs(b.v - f.v));
    lines.push(Object.assign(l, { v: beside[0]?.v ?? f.v, size: beside[0]?.size ?? l.size }));
    torn.add(l);
  }
  joinMath(lines, torn);
  const letters = lettered(lines);
  const cut = ([] as Line[]).concat(...lines.map(splitLeaders)).flatMap((l) => splitMarker(l, letters.has(l), lines));
  underline(cut, frame);
  return cut.sort((a, b) => b.v - a.v || a.u0 - b.u0);
}

const ACCENTS: Record<string, string> = {
  '¨': '\u0308', '´': '\u0301', '`': '\u0300', '^': '\u0302', 'ˆ': '\u0302', '˜': '\u0303', '~': '\u0303', '˚': '\u030a',
  '¸': '\u0327', 'ˇ': '\u030c', '˘': '\u0306', '¯': '\u0304', '˙': '\u0307', '˝': '\u030b', '˛': '\u0328',
};
/** Some programs draw "ü" as "u" with a "¨" over it: two letters in the same place are one. */
function composeAccents(marks: Mark[]): void {
  for (let i = marks.length - 1; i >= 0; i--) {
    const a = marks[i];
    const sign = a.g.letter.text;
    const accent = /^[\u0300-\u036f]$/.test(sign) ? sign : ACCENTS[sign];
    if (!accent) continue;
    const middle = a.end > a.u ? (a.u + a.end) / 2 : a.u;
    const base = marks.find((m) => m !== a && /^\p{L}$/u.test(m.g.letter.text) && Math.abs(m.v - a.v) < a.size * 0.4 && middle > m.u + (m.end - m.u) * 0.15 && middle < m.end - (m.end - m.u) * 0.15);
    if (!base) continue;
    const text = (base.g.letter.text.replace('ı', 'i').replace('ȷ', 'j') + accent).normalize('NFC');
    if (text.length !== 1) continue;
    base.g.letter = { ...base.g.letter, text };
    twins(base).push(a.g);
    marks.splice(i, 1);
  }
}

const twinsOf = new WeakMap<Mark, Glyph[]>();
/** Letters that lie exactly under this one and have to go with it. */
export const twins = (m: Mark): Glyph[] => {
  let list = twinsOf.get(m);
  if (!list) twinsOf.set(m, (list = []));
  return list;
};

const RTL = /[\u0590-\u08ff\ufb1d-\ufdff\ufe70-\ufefc]/;
/** In the order they are read: Arabic and Hebrew from the right, with numbers and Latin words in it from the left. */
export function inReadingOrder(marks: Mark[]): Mark[] {
  if (!marks.some((m) => RTL.test(m.g.letter.text))) return marks;
  if (marks.filter((m) => RTL.test(m.g.letter.text)).length < marks.filter((m) => /[A-Za-z]/.test(m.g.letter.text)).length) return marks;
  const out: Mark[] = [];
  let run: Mark[] = [];
  const flush = () => {
    const tail: Mark[] = [];
    while (run.length && !/[\p{L}\p{N}%]/u.test(run[run.length - 1].g.letter.text)) tail.push(run.pop() as Mark);
    out.push(...run.reverse(), ...tail);
    run = [];
  };
  for (const m of marks.slice().reverse()) {
    const t = m.g.letter.text;
    if (/[A-Za-z0-9\u0660-\u0669]/.test(t) || (run.length && !RTL.test(t))) run.push(m);
    else {
      flush();
      out.push(m);
    }
  }
  flush();
  return out;
}

/** The text of some letters, with the spaces a reader sees. */
export function read(marks: Mark[]): string {
  let out = '';
  let last: Mark | null = null;
  for (const m of inReadingOrder(marks)) {
    if (m.blank) {
      if (out && !out.endsWith(' ')) out += ' ';
      continue;
    }
    if (last && !out.endsWith(' ') && spaced(last, m)) out += ' ';
    out += m.g.letter.text || '\ufffc';
    last = m;
  }
  return out.trim();
}
export const spaced = (a: Mark, b: Mark): boolean => Math.max(b.u - a.end, a.u - b.end) > Math.min(a.size, b.size) * 0.16;

function toLine(marks: Mark[]): Line | null {
  const visible = marks.filter((m) => !m.blank);
  if (!visible.length) return null;
  const sizes = new Map<number, number>();
  const fills = new Map<string, number>();
  let bold = 0;
  for (const m of visible) {
    const s = Math.round(m.size * 10) / 10;
    sizes.set(s, (sizes.get(s) ?? 0) + 1);
    fills.set(m.g.op.tint, (fills.get(m.g.op.tint) ?? 0) + 1);
    if (m.g.op.font.bold) bold++;
  }
  const most = <T,>(map: Map<T, number>): T => [...map].sort((a, b) => b[1] - a[1])[0][0];
  const size = most(sizes);
  const text = read(marks);
  const sorted = marks.slice();
  while (sorted.length && sorted[sorted.length - 1].blank) sorted.pop();
  return {
    marks: sorted, u0: visible[0].u, u1: Math.max(...visible.map((m) => m.end)), v: (visible.find((m) => Math.abs(m.size - size) < 0.1) ?? visible[0]).v,
    size, item: false, fixed: false, bold: bold > visible.length / 2, fill: most(fills), text, words: text.split(/\s+/).length, leader: false,
  };
}

/** Whether a letter and one of the signs of a line stand in the same place from left to right. */
const over = (m: Mark, s: Line): boolean =>
  !m.blank && m.u < s.u1 && m.end > s.u0 && s.marks.some((a) => !a.blank && m.u < a.end - a.size * 0.15 && m.end > a.u + a.size * 0.15);

/** Raised and lowered letters (footnote marks, indices) go into the line they belong to. */
function joinSmall(lines: Line[]): void {
  const hosts = lines.slice().sort((a, b) => b.size - a.size);
  for (let i = lines.length - 1; i >= 0; i--) {
    const s = lines[i];
    if (s.u1 - s.u0 > s.size * 12) continue;
    let best: Line | null = null;
    let distance = Infinity;
    for (const h of hosts) {
      if (h === s || h.size < s.size * 1.12 || !lines.includes(h)) continue;
      const lift = s.v - h.v;
      if (lift > h.size * 0.75 || lift < -h.size * 0.45 || h.size > s.size * 3) continue;
      const gap = Math.max(h.u0 - s.u1, s.u0 - h.u1);
      if (gap > h.size * 0.3) continue;
      if (gap < 0) {
        // Inside the line: only where the line has a hole for it.
        if (h.marks.some((m) => over(m, s))) continue;
      }
      const d = Math.abs(lift) + Math.max(0, gap);
      if (d < distance) {
        best = h;
        distance = d;
      }
    }
    if (!best) continue;
    lines.splice(i, 1);
    const merged = toLine([...best.marks, ...s.marks].sort((a, b) => a.u - b.u));
    if (merged) Object.assign(best, merged, { size: best.size, v: best.v });
  }
}

const isRoot = (m: Mark): boolean => m.g.letter.text === '√' || (m.g.op.font.math && !m.g.letter.text);

/** Signs around the bar of a fraction or a root. They only make sense together. */
export interface Formula {
  marks: Mark[];
  bars: Shape[];
  /** The base line of the sentence it stands in. */
  v: number;
  x0: number;
  x1: number;
  top: number;
}
const formulaOf = new WeakMap<Mark, Formula>();
export const formulaAt = (m: Mark): Formula | undefined => formulaOf.get(m);

function findFormulas(marks: Mark[], frame: Frame): { rest: Mark[]; formulas: Formula[] } {
  const found = new Set<Formula>();
  if (!marks.some((m) => m.g.op.font.math)) return { rest: marks, formulas: [] };
  const largest = Math.max(...marks.map((m) => m.size));
  const bars = frame.shapes.filter((s) => s.shape.kind === 'line' && s.shape.start >= 0 && s.y1 - s.y0 < 1.5 && s.x1 - s.x0 > 2 && s.x1 - s.x0 < largest * 25);
  bars.sort((a, b) => a.x1 - a.x0 - (b.x1 - b.x0));
  const visible = marks.filter((m) => !m.blank);
  for (const bar of bars) {
    const y = (bar.y0 + bar.y1) / 2;
    const under = visible.filter((m) => (m.u + m.end) / 2 > bar.x0 && (m.u + m.end) / 2 < bar.x1 + m.size * 0.1 && Math.abs(m.v - y) < m.size * 3);
    const root = visible.find((m) => isRoot(m) && Math.abs(m.end - bar.x0) < m.size * 0.15 && y - m.v < m.size && m.v - y < m.size * 0.5);
    let own: Mark[] = [];
    let v = 0;
    if (root) {
      const first = under.filter((m) => m.v < y && m.u < bar.x0 + root.size * 0.6 && !formulaOf.has(m)).sort((a, b) => b.v - a.v)[0];
      const inner = [...found].find((f) => f.x0 >= bar.x0 - 1 && f.x1 <= bar.x1 + 1 && f.top <= y + 1 && f.top > y - root.size);
      if (!first && !inner) continue;
      v = first ? first.v : (inner as Formula).v;
      // A root is as deep under the middle of the line as it is high.
      const bottom = 2 * v + root.size * 0.5 - y - root.size * 0.08;
      own = [root, ...under.filter((m) => m.v < y && m.v >= bottom)];
    } else {
      const above = under.filter((m) => m.v - y > m.size * 0.2 && m.v - y < m.size * 0.95);
      const inner = [...found].filter((f) => f.x0 >= bar.x0 - 1 && f.x1 <= bar.x1 + 1 && f.top < y + 0.5 && f.top > y - largest);
      const below = under.filter((m) => y - m.v > m.size * 0.45 && y - m.v < m.size * 1.25);
      if (!above.length || (!below.length && !inner.length)) continue;
      own = [...above, ...below, ...inner.flatMap((f) => f.marks)];
      if (!own.some((m) => m.g.op.font.math)) continue;
      // A wide hole on one side: cells of a table, and the rule between its rows.
      if ([above, below].some((side) => side.slice().sort((a, b) => a.u - b.u).some((m, i, all) => i > 0 && m.u - Math.max(...all.slice(0, i).map((o) => o.end)) > m.size * 1.5))) continue;
      // Words that go on beyond the bar are lines of text over and under a rule.
      if (own.some((m) => visible.some((o) => !own.includes(o) && Math.abs(o.v - m.v) < 0.5 && Math.abs(o.v - y) > m.size * 0.2 && Math.max(o.u - m.end, m.u - o.end) < m.size * 0.12 && Math.max(o.u - m.end, m.u - o.end) > -0.5 && /\p{L}/u.test(o.g.letter.text)))) continue;
      v = y - Math.max(...own.map((m) => m.size)) * 0.25;
    }
    const f: Formula = { marks: [...new Set(own)], bars: [bar.shape], v, x0: Math.min(...own.map((m) => m.u), bar.x0), x1: Math.max(...own.map((m) => m.end), bar.x1), top: y };
    for (const m of own) {
      const before = formulaOf.get(m);
      if (before && before !== f && found.has(before)) {
        found.delete(before);
        f.bars.push(...before.bars);
        for (const o of before.marks) if (!f.marks.includes(o)) f.marks.push(o);
        f.top = Math.max(f.top, before.top);
      }
    }
    for (const m of f.marks) formulaOf.set(m, f);
    found.add(f);
  }
  return { rest: marks.filter((m) => !formulaOf.has(m)), formulas: [...found] };
}

/**
 * A fraction or a tall bracket inside a sentence tears the line apart, because its signs are on
 * other base lines. They go into the line, and what they tore apart becomes one again.
 */
function joinMath(lines: Line[], torn: Set<Line>): void {
  const small = lines.filter((l) => !torn.has(l) && l.marks.length < 12 && !l.marks.some((m) => m.g.op.font.signs && !/^SYMBOL/i.test(m.g.op.font.name)) && l.marks.every((m) => m.blank || m.g.op.font.math || /^[\d+\-−=()[\],.]$/.test(m.g.letter.text)) && l.marks.some((m) => m.g.op.font.math));
  // The outer signs first (a root), then what is under them.
  for (let round = 0; round < 3; round++) {
    for (const s of small) {
      if (!lines.includes(s)) continue;
      const root = s.marks.every((m) => m.blank || isRoot(m));
      let best: Line | null = null;
      let distance = Infinity;
      for (const h of lines) {
        if (h === s) continue;
        const lift = s.v - h.v;
        if (lift > h.size * (root ? 2.3 : 0.95) || lift < h.size * -0.95 || Math.abs(lift) < h.size * 0.08) continue;
        const gap = Math.max(h.u0 - s.u1, s.u0 - h.u1);
        if (gap > h.size * 0.35) continue;
        // A comma may stand under a raised sign; a letter may not, that is a sign of another row.
        const hit = h.marks.some((m) => over(m, s) && !/^[.,;:]$/.test(m.g.letter.text)
          && (Math.abs(m.v - s.v) < h.size * 0.5 || (Math.abs(m.v - h.v) < h.size * 0.1 && !m.g.op.font.math)));
        if (hit) continue;
        // Text goes before another lonely sign.
        const d = Math.abs(lift) + Math.max(0, gap) + (small.includes(h) && !torn.has(h) ? h.size * 0.5 : 0);
        if (d < distance) {
          best = h;
          distance = d;
        }
      }
      if (!best) continue;
      const merged = toLine([...best.marks, ...s.marks].sort((a, b) => a.u - b.u));
      if (!merged) continue;
      lines.splice(lines.indexOf(s), 1);
      Object.assign(best, merged, { size: best.size, v: best.v });
      torn.add(best);
    }
  }
  for (const l of torn) {
    for (let again = true; again && lines.includes(l);) {
      again = false;
      for (const o of lines) {
        const gap = Math.max(o.u0 - l.u1, l.u0 - o.u1);
        if (o === l || Math.abs(o.v - l.v) > l.size * 0.08 || Math.abs(o.size - l.size) > l.size * 0.2 || gap > l.size * 0.9 || gap < -l.size * 0.3) continue;
        const merged = toLine([...l.marks, ...o.marks].sort((a, b) => a.u - b.u));
        if (!merged) continue;
        lines.splice(lines.indexOf(o), 1);
        Object.assign(l, merged, { v: l.v, size: Math.max(l.size, o.size) });
        again = true;
        break;
      }
    }
  }
}

/** "Chapter 1 . . . . . . 5": the dots and what follows stay, only the words in front move. */
function splitLeaders(line: Line): Line[] {
  if (/^[.…_\s]+$/.test(line.text)) {
    line.leader = line.fixed = true;
    return [line];
  }
  const dots = /(?:[.…_]\s?){5,}/.exec(line.text);
  if (!dots) return [line];
  const visible = line.marks.filter((m) => !m.blank);
  let run = 0;
  let from = -1;
  let to = -1;
  visible.forEach((m, i) => {
    if (/^[.…_]+$/.test(m.g.letter.text)) {
      run++;
      if (run >= 4) {
        if (from < 0) from = i - run + 1;
        to = i;
      }
    } else run = 0;
  });
  if (from < 0) return [line];
  const at = (m: Mark) => line.marks.indexOf(m);
  const parts = [line.marks.slice(0, at(visible[from])), line.marks.slice(at(visible[from]), at(visible[to]) + 1), line.marks.slice(at(visible[to]) + 1)];
  return parts.map(toLine).filter((l): l is Line => l !== null).map((l, i) => {
    l.leader = l.marks[0].g === visible[from].g;
    if (l.leader || (i > 0 && /^[\d.\s]*$/.test(l.text))) l.fixed = true;
    return l;
  });
}

/** Lines "a First", "b Second", "c Third" below each other: only the row of letters tells that it is a list. */
function lettered(lines: Line[]): Set<Line> {
  const found = new Set<Line>();
  const single = lines.filter((l) => /^[a-z] \S/.test(l.text)).sort((a, b) => b.v - a.v);
  for (const a of single) {
    const next = single.find((b) => b.v < a.v && Math.abs(b.u0 - a.u0) < a.size * 0.4 && a.v - b.v < a.size * 12 && b.text.charCodeAt(0) === a.text.charCodeAt(0) + 1);
    if (next) found.add(a).add(next);
  }
  return found;
}

/** A bullet or a number in front stays; the text behind it starts exactly where it did. */
function splitMarker(line: Line, letter: boolean, lines: Line[]): Line[] {
  if (line.fixed) return [line];
  const visible = line.marks.filter((m) => !m.blank);
  let end = 1;
  while (end < visible.length && !spaced(visible[end - 1], visible[end]) && !line.marks[line.marks.indexOf(visible[end - 1]) + 1]?.blank) end++;
  const word = visible.slice(0, end).map((m) => m.g.letter.text || '\ufffc').join('');
  // "1    Introduction": only the wide space says that this is a number of a heading.
  const wide = end < visible.length && visible[end].u - visible[end - 1].end > line.size * 0.7;
  if ((wide && /^(\d{1,2}|[A-Z])$/.test(word)) || (letter && /^[a-z]$/.test(word) && end < visible.length)) return cutAt(line, visible, end);
  const sign = BULLET.test(word) || (end === 1 && (visible[0].g.op.font.math || !visible[0].g.letter.text));
  if (!sign && !NUMBER.test(word)) return [line];
  if (end >= visible.length) {
    line.fixed = true;
    return [line];
  }
  // "less than / 0.01 grams": a sentence that goes on with a number, not the number of an item.
  const gap = visible[end].u - visible[end - 1].end;
  if (!sign && gap < line.size * 0.45) {
    if (/^0/.test(word) || (/\.\d/.test(word) && !visible[0].g.op.font.bold && /^\p{Ll}/u.test(visible[end].g.letter.text))) return [line];
    const before = lines.find((l) => l !== line && l.v - line.v > line.size * 0.7 && l.v - line.v < line.size * 1.7 && Math.abs(l.size - line.size) < 0.3 && l.u0 < line.u0 + line.size * 0.3 && l.u0 > line.u0 - line.size * 3 && l.u1 > line.u0);
    if (before && before.words > 4 && before.u1 > line.u1 - line.size * 4 && !/[.:;!?]$/.test(before.text) && !NUMBER.test(before.text.split(' ')[0])) return [line];
  }
  // "A. Smith" and "I. Introduction" look the same; a wrong guess only keeps a letter in its place.
  return cutAt(line, visible, end);
}

function cutAt(line: Line, visible: Mark[], end: number): Line[] {
  const cut = line.marks.indexOf(visible[end]);
  const [marker, rest] = [toLine(line.marks.slice(0, cut)), toLine(line.marks.slice(cut))];
  if (!marker || !rest) return [line];
  marker.fixed = true;
  rest.item = true;
  return [marker, rest];
}

function underline(lines: Line[], frame: Frame): void {
  const thin = frame.shapes.filter((s) => s.shape.kind === 'line' && s.y1 - s.y0 < 2 && s.shape.start >= 0);
  // The bar of a root may lie right under the line above it.
  const roots = lines.flatMap((l) => l.marks.filter(isRoot));
  for (const s of thin) {
    if (roots.some((m) => formulaOf.get(m)?.bars.includes(s.shape) || Math.abs(m.end - s.x0) < m.size * 0.15)) continue;
    const v = (s.y0 + s.y1) / 2;
    for (const l of lines) {
      const below = l.v - v;
      if (below < -l.size * 0.02 || below > l.size * 0.28 || s.x0 < l.u0 - l.size * 0.3 || s.x1 > l.u1 + l.size * 0.3) continue;
      for (const m of l.marks) if (m.u > s.x0 - m.size * 0.2 && m.end < s.x1 + m.size * 0.2) m.underlined = true;
      underlinesOf.set(s.shape, l);
    }
  }
}
const underlinesOf = new WeakMap<Shape, Line>();

const overlap = (a0: number, a1: number, b0: number, b1: number): number => Math.min(a1, b1) - Math.max(a0, b0);

function toBlocks(frame: Frame): Block[] {
  const lines = frame.lines.filter((l) => !l.fixed);
  const rules = frame.shapes.filter((s) => s.shape.kind !== 'image' && !underlinesOf.has(s.shape));
  // The line right below each line, and how far it usually is for a size of text.
  const below = new Map<Line, Line>();
  const steps = new Map<number, number[]>();
  lines.forEach((a, i) => {
    for (let k = i + 1; k < lines.length; k++) {
      const b = lines[k];
      if (a.v - b.v > a.size * 3.2) break;
      if (a.v - b.v < Math.min(a.size, b.size) * 0.5 || overlap(a.u0, a.u1, b.u0, b.u1) < Math.min(a.size, a.u1 - a.u0, b.u1 - b.u0) * 0.5) continue;
      below.set(a, b);
      if (Math.abs(a.size - b.size) < 0.3 && a.words > 3 && b.words > 1) {
        const key = Math.round(a.size * 2);
        steps.set(key, [...(steps.get(key) ?? []), a.v - b.v]);
      }
      break;
    }
  });
  const rowMates = (l: Line): Line[] => frame.lines.filter((o) => o !== l && !(o.fixed && o.u1 <= l.u0) && Math.abs(o.v - l.v) < l.size * 0.25);
  // A small box or dot in front: a line of a legend.
  const tagged = (l: Line): boolean => frame.shapes.some((s) => s.x1 <= l.u0 && s.x1 > l.u0 - l.size * 4 && s.x1 - s.x0 < l.size * 6 && s.y1 - s.y0 < l.size * 1.6 && s.y0 < l.v + l.size * 0.6 && s.y1 > l.v);
  const inTable = (l: Line): boolean => l.words <= 6 && rowMates(l).some((o) => !/\p{L}{3}/u.test(o.text) || o.words <= 4);

  /** Beside numbers: the first cell of a row. */
  const inRow = (l: Line): boolean => rowMates(l).some((o) => /\d/.test(o.text) && /^[\d.,%$€£¥±()+−–\-*\s]+$/.test(o.text));

  const blocks: Line[][] = [];
  const of = new Map<Line, Line[]>();
  for (const line of lines) {
    let home: Line[] | null = null;
    // The nearest line above that this one may go on from.
    let above: Line | null = null;
    for (const [a, b] of below) if (b === line && (!above || a.v < above.v) && (of.get(a)?.[(of.get(a)?.length ?? 0) - 1] === a)) above = a;
    if (above && goesOn(above, line)) home = of.get(above) ?? null;
    if (home) home.push(line);
    else blocks.push((home = [line]));
    of.set(line, home);
  }

  function goesOn(a: Line, b: Line): boolean {
    const block = of.get(a) as Line[];
    const { size } = a;
    const step = a.v - b.v;
    if (Math.abs(size - b.size) > size * 0.09) return false;
    const usual = median(steps.get(Math.round(size * 2)) ?? []) || size * 1.2;
    const own = block.length > 1 ? block[block.length - 2].v - a.v : 0;
    // A tall formula pushes its line away from the others.
    const tall = (a.marks.some(formulaAt) || b.marks.some(formulaAt)) && step > usual * 0.9 && step < size * 2.8;
    if (tall) {
      // fine
    } else if (own ? Math.abs(step - own) > size * 0.16 && !block.some((l) => l.marks.some(formulaAt)) : step > Math.max(size * 1.45, Math.min(usual * 1.12, size * 2.6))) return false;
    if (b.item) return false;
    // Two entries of an index
    if (/,\s\d{1,4}$/.test(a.text) && /\p{L}.*,\s\d{1,4}$/u.test(b.text)) return false;
    // A small raised sign in front: a footnote, or the next address under a title.
    const head = edge(b, false);
    if (head.size < b.size * 0.86 && head.v > b.v + b.size * 0.1) return false;
    if (isCode(a) !== isCode(b)) return false;
    // Bold words may begin with a new line; then the line above is full and its sentence not over.
    const cutShort = a.words > 3 && !/[.:;!?\d]$/.test(a.text) && a.u1 > b.u1 - size * 0.5 && Math.abs(b.u0 - Math.min(...block.map((l) => l.u0))) < size * 0.3;
    if (a.bold !== b.bold && lastBold(a) !== firstBold(b) && !cutShort) return false;
    if (a.fill !== b.fill && lastFill(a) !== firstFill(b)) return false;
    if (rules.some((r) => {
      const mid = (r.y0 + r.y1) / 2;
      const wide = overlap(r.x0, r.x1, Math.min(a.u0, b.u0), Math.max(a.u1, b.u1)) > Math.min(a.u1 - a.u0, b.u1 - b.u0) * 0.5;
      if (!wide) return false;
      if (r.y1 - r.y0 < 2.5) return mid < a.v && mid > b.v + b.size * 0.6;
      // A box that ends between the two lines
      return (r.y0 < a.v && r.y0 > b.v + b.size * 0.5) || (r.y1 < a.v && r.y1 > b.v + b.size * 0.5);
    })) return false;
    // A sentence that is not over goes on in small letters. "loop, 12" is an entry of an index.
    const runsOn = /^[\p{Ll}(]/u.test(b.text) && !/[.:;!?]$|,\s\d{1,4}$/.test(a.text);
    // Short lines with air between them: the entries of a legend or a list.
    if (a.words <= 3 && b.words <= 3 && !runsOn && (step > size * 1.3 || (tagged(a) && tagged(b)))) return false;
    // "Report 29", and below it "February 2024"
    if (a.words <= 5 && b.words <= 5 && /\d$/.test(a.text) && /^\p{Lu}/u.test(b.text)) return false;
    const left = Math.min(...block.slice(block.length > 1 ? 1 : 0).map((l) => l.u0));
    const right = Math.max(...block.map((l) => l.u1), b.u1);
    const middle = (l: Line) => (l.u0 + l.u1) / 2;
    const centred = Math.abs(middle(a) - middle(b)) < size * 0.35 && Math.abs(a.u0 - b.u0) > size * 0.5;
    if (centred && !(block.length > 1 && Math.abs(b.u0 - left) < size * 0.3)) {
      if (/[.!?:]$/.test(a.text) && !runsOn) return false;
      return block.length === 1 || block.every((l) => Math.abs(middle(l) - middle(b)) < size * 0.5);
    }
    // Would the first word of the next line have had room? Then the line ended on purpose.
    const first = b.marks.filter((m) => !m.blank);
    let end = 1;
    while (end < first.length && !spaced(first[end - 1], first[end]) && !b.marks[b.marks.indexOf(first[end - 1]) + 1]?.blank) end++;
    const word = first[end - 1].end - first[0].u;
    const flushRight = Math.abs(a.u1 - b.u1) < size * 0.15 && Math.abs(a.u0 - b.u0) > size * 0.5;
    const next = below.get(b);
    const column = next && Math.abs(next.size - size) < 0.5 && Math.abs(next.u0 - b.u0) < size * 4 ? Math.max(right, next.u1) : right;
    if (!flushRight && !(runsOn && Math.abs(b.u0 - left) < size * 0.3) && column - a.u1 > word + size * 0.45) return false;
    if (inTable(a) && inTable(b) && (!runsOn || (inRow(a) && inRow(b))) && !/[-,–]$/.test(a.text)) return false;
    const inward = b.u0 - left;
    if (Math.abs(inward) <= size * 0.45 || flushRight) return true;
    if (inward > 0) {
      if (inward > size * 6) return false;
      // Set in: the second line of a hanging paragraph, or the first of a new one.
      if (block.length > 1) return false;
      const later = below.get(b);
      return a.item || runsOn || Boolean(later && Math.abs(later.u0 - b.u0) < size * 0.3 && !later.item);
    }
    return block.length === 1 && -inward < size * 6;
  }

  return blocks.map((ls) => toBlock(ls, frame));
}

const edge = (l: Line, last: boolean): Mark => {
  const visible = l.marks.filter((m) => !m.blank);
  return visible[last ? visible.length - 1 : 0];
};
const isCode = (l: Line): boolean => l.marks.every((m) => m.blank || m.g.op.font.family === 'mono');
const lastBold = (l: Line) => edge(l, true).g.op.font.bold;
const firstBold = (l: Line) => edge(l, false).g.op.font.bold;
const lastFill = (l: Line) => edge(l, true).g.op.tint;
const firstFill = (l: Line) => edge(l, false).g.op.tint;

function toBlock(lines: Line[], frame: Frame): Block {
  const size = median(lines.map((l) => l.size));
  const u0 = Math.min(...lines.map((l) => l.u0));
  const u1 = Math.max(...lines.map((l) => l.u1));
  const steps = lines.slice(1).map((l, i) => lines[i].v - l.v);
  const near = size * 0.25;
  const body = lines.length > 1 ? lines.slice(1) : lines;
  const left = Math.min(...body.map((l) => l.u0));
  let align: Align = 'left';
  if (lines.length > 1) {
    const full = lines.slice(0, -1);
    const lefts = body.every((l) => Math.abs(l.u0 - left) < near);
    const rights = lines.every((l) => Math.abs(l.u1 - u1) < near);
    const middle = (u0 + u1) / 2;
    if (lefts && lines.length > 2 && full.every((l) => Math.abs(l.u1 - u1) < near)) align = 'justify';
    else if (!lefts && rights) align = 'right';
    else if (!(lefts && lines.length > 2) && lines.every((l) => Math.abs((l.u0 + l.u1) / 2 - middle) < size * 0.5) && lines.some((l) => l.u0 - u0 > near)) align = 'center';
  }
  return {
    lines, u0, u1, top: lines[0].v + size * 0.8, bottom: lines[lines.length - 1].v - size * 0.22, size,
    leading: median(steps) || size * 1.2, align, indent: align === 'left' || align === 'justify' ? lines[0].u0 - left : 0,
    limit: { left: u0, right: u1, bottom: -Infinity }, frame,
    underlines: frame.shapes.filter((s) => { const l = underlinesOf.get(s.shape); return l !== undefined && lines.includes(l); }).map((s) => s.shape),
  };
}

/** How a single line stands (in the middle, at the right edge), and how far it may grow. */
function setLimits(frame: Frame, area: Box): void {
  const { blocks, lines, shapes } = frame;
  if (!lines.length) return;
  const inner = { x0: Math.min(...lines.map((l) => l.u0)), x1: Math.max(...lines.map((l) => l.u1)), y0: Math.min(...lines.map((l) => l.v - l.size * 0.25)) };
  const pageMiddle = (Math.max(area.x0, -1e5) + Math.min(area.x1, 1e5)) / 2;
  for (const b of blocks) {
    const { size } = b;
    // The boxes it stands in are walls.
    const home = shapes.filter((s) => s.shape.kind !== 'line' && s.x0 <= b.u0 + 1 && s.x1 >= b.u1 - 1 && s.y0 <= b.bottom + size * 0.3 && s.y1 >= b.top - size * 0.3);
    const smallest = home.filter((s) => s.shape.kind !== 'image').sort((p, q) => (p.x1 - p.x0) * (p.y1 - p.y0) - (q.x1 - q.x0) * (q.y1 - q.y0))[0];
    let left = Math.min(b.u0, inner.x0);
    let right = Math.max(b.u1, inner.x1);
    let bottom = Math.min(b.bottom, inner.y0);
    for (const s of home) {
      const pad = Math.min(size * 0.3, 3);
      left = Math.max(left, Math.min(b.u0, s.x0 + pad));
      right = Math.min(right, Math.max(b.u1, s.x1 - pad));
      bottom = Math.max(bottom, Math.min(b.bottom, s.y0 + pad * 0.6));
    }
    const others: (Box & { text: boolean })[] = [];
    for (const l of lines) if (!b.lines.includes(l)) others.push({ x0: l.leader ? Math.max(l.u0, l.u1 - l.size * 3) : l.u0, x1: l.u1, y0: l.v - l.size * 0.2, y1: l.v + l.size * 0.75, text: true });
    for (const s of shapes) if (!home.includes(s) && !b.underlines.includes(s.shape)) others.push({ x0: s.x0, x1: s.x1, y0: s.y0, y1: s.y1, text: false });

    // Two or three lines can look centred by chance; the paragraphs beside them know better.
    if (b.align === 'center' && b.lines.length < 4 && blocks.filter((o) => o !== b && Math.abs(o.u0 - b.lines[0].u0) < size * 0.1 && Math.abs(o.top - b.top) < size * 8).length > 1) {
      b.align = 'left';
      b.indent = b.lines[0].u0 - Math.min(...b.lines.slice(1).map((l) => l.u0));
    }
    // Alone on its line: a box, the page or the neighbours tell whether it is centred.
    if (b.lines.length === 1) {
      const middle = (b.u0 + b.u1) / 2;
      const wall = smallest ?? null;
      const between = wall ? (wall.x0 + wall.x1) / 2 : pageMiddle;
      const sameLeft = blocks.some((o) => o !== b && Math.abs(o.u0 - b.u0) < 1 && Math.abs(o.top - b.top) < size * 12)
        || shapes.some((s) => s.shape.kind === 'image' && Math.abs(s.x0 - b.u0) < 1.5 && s.x1 > b.u1 && Math.min(Math.abs(s.y1 - b.bottom), Math.abs(s.y0 - b.top)) < size);
      const centredMates = blocks.some((o) => o !== b && Math.abs((o.u0 + o.u1) / 2 - middle) < size * 0.2 && Math.abs(o.u0 - b.u0) > size * 0.5 && Math.abs(o.top - b.top) < size * 8);
      const rightMates = blocks.filter((o) => o !== b && Math.abs(o.u1 - b.u1) < 0.6 && Math.abs(o.u0 - b.u0) > size * 0.5 && Math.abs(o.top - b.top) < size * 8);
      if (Math.abs(middle - between) < size * 0.4 && !sameLeft && b.u0 - (wall ? wall.x0 : inner.x0) > size) b.align = 'center';
      else if (centredMates && !sameLeft) b.align = 'center';
      else if (!sameLeft && (rightMates.length > 1 || (Math.abs(b.u1 - inner.x1) < 0.6 && b.u0 > pageMiddle))) b.align = 'right';
    }

    for (const o of others) {
      if (o.y0 < b.top && o.y1 > b.bottom) {
        const pad = o.text ? size * 0.6 : size * 0.2;
        if (o.x0 >= b.u1 - size * 0.3) right = Math.min(right, Math.max(b.u1, o.x0 - pad));
        if (o.x1 <= b.u0 + size * 0.3) left = Math.max(left, Math.min(b.u0, o.x1 + pad));
      }
    }
    // The column it stands in, seen from the longer paragraphs near it.
    const column = blocks
      .filter((o) => o !== b && o.lines.length > 1 && o.u0 <= b.u0 + size && o.u1 >= b.u1 - size && o.frame === b.frame)
      .sort((p, q) => Math.abs(p.top - b.top) - Math.abs(q.top - b.top))[0];
    if (column) {
      // A short neighbour does not make the column narrower than the others show it to be.
      const edge = Math.max(...blocks.filter((o) => o.lines.length > 1 && Math.abs(o.u0 - column.u0) < size * 1.5 && Math.abs(o.top - b.top) < size * 40).map((o) => o.u1), column.u1);
      right = Math.min(right, Math.max(b.u1, edge));
    }
    if (b.lines.length > 1 && !column) right = Math.min(right, b.u1 + size * (b.align === 'justify' ? 0 : 1));
    if (b.align === 'justify') right = b.u1;

    for (const o of others) {
      if (o.y1 <= b.bottom + size * 0.35 && overlap(o.x0, o.x1, b.u0, b.align === 'left' ? right : b.u1) > 0) {
        bottom = Math.max(bottom, Math.min(b.bottom, o.y1 + size * (o.text ? 0.12 : 0.15)));
      }
    }
    b.limit = { left, right, bottom };
  }
}
