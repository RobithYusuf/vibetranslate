import { fromLatin1, join } from '../bytes.ts';
import type { Letter, SourceFont } from './sourceFont.ts';

/** a b c d e f, as in a PDF: x' = a·x + c·y + e, y' = b·x + d·y + f. */
export type Matrix = [number, number, number, number, number, number];
export const IDENTITY: Matrix = [1, 0, 0, 1, 0, 0];
/** First m, then n. */
export const times = (m: Matrix, n: Matrix): Matrix => [
  m[0] * n[0] + m[1] * n[2], m[0] * n[1] + m[1] * n[3],
  m[2] * n[0] + m[3] * n[2], m[2] * n[1] + m[3] * n[3],
  m[4] * n[0] + m[5] * n[2] + n[4], m[4] * n[1] + m[5] * n[3] + n[5],
];

export interface Glyph {
  letter: Letter;
  op: ShowOp;
  x: number;
  y: number;
  /** How far the pen moves, in the units of the page. */
  advance: number;
  /** Taken out: a translation stands there now, or it moved. */
  gone: boolean;
}

/** One command that draws text, with everything needed to draw parts of it again. */
export interface ShowOp {
  start: number;
  end: number;
  /** What the command does besides drawing: `'` and `"` start a new line. */
  before: string;
  items: (Glyph | number)[];
  font: SourceFont;
  /** Its name in the resources. */
  fontKey: string;
  fontSize: number;
  /** Letter and word space, in units of 1/1000 of the font size as TJ wants them. */
  space: number;
  wordSpace: number;
  /** The shape of a letter on the page: size, stretch and turn. */
  shape: [number, number, number, number];
  size: number;
  angle: number;
  fill: string;
  /** The colour in one way of writing, to compare: black is black in every colour space. */
  tint: string;
  mode: number;
  /** Commands that have to be around the text: transparency and layers. */
  around: string[];
  /** Something after it depends on where the pen is. */
  penMatters: boolean;
}

export interface Box {
  x0: number;
  y0: number;
  x1: number;
  y1: number;
}
/** A line or a rectangle that was drawn. */
export interface Shape extends Box {
  kind: 'line' | 'filled' | 'frame' | 'image';
  color: string;
  /** Where it is in the commands, when it is the only thing its command draws. */
  start: number;
  end: number;
  gone: boolean;
}

export interface Content {
  bytes: Uint8Array;
  ops: ShowOp[];
  shapes: Shape[];
  /** The forms that are drawn, and where. */
  forms: { key: string; at: Matrix }[];
  /** `q` without `Q` at the end. */
  open: number;
}

export interface Resources {
  font: (key: string) => SourceFont | null;
  /** 'Image', 'Form' or ''. */
  object: (key: string) => string;
  /** Transparency, which has to be set again for text that moved. */
  transparent: (key: string) => boolean;
}

const tints = new Map<string, string>();
export function tintOf(fill: string): string {
  let t = tints.get(fill);
  if (t === undefined) {
    const m = /^([\d.\s-]+?)\s*(g|rg|k)$/.exec(fill);
    const v = m ? m[1].trim().split(/\s+/).map(Number) : [];
    const rgb = !m ? null : m[2] === 'g' ? [v[0], v[0], v[0]] : m[2] === 'rg' ? v : [0, 1, 2].map((i) => (1 - (v[i] ?? 0)) * (1 - (v[3] ?? 0)));
    t = rgb ? rgb.map((c) => Math.round(c * 12)).join(' ') : fill;
    if (tints.size > 500) tints.clear();
    tints.set(fill, t);
  }
  return t;
}

type Operand = number | string | Uint8Array | Operand[] | null;

interface State {
  ctm: Matrix;
  fill: string;
  stroke: string;
  font: SourceFont | null;
  fontKey: string;
  size: number;
  charSpace: number;
  wordSpace: number;
  stretch: number;
  leading: number;
  rise: number;
  mode: number;
  lineWidth: number;
  gs: string;
}

const SPACE = new Uint8Array(256);
for (const c of [0, 9, 10, 12, 13, 32]) SPACE[c] = 1;
const DELIMITER = new Uint8Array(256);
for (const c of '()<>[]{}/%') DELIMITER[c.charCodeAt(0)] = 1;
const MAX_SHAPES = 6000;

/** Reads the drawing commands of a page and notes the text and the shapes. Nothing is drawn or run. */
export function readContent(bytes: Uint8Array, resources: Resources): Content {
  const out: Content = { bytes, ops: [], shapes: [], forms: [], open: 0 };
  const n = bytes.length;
  let at = 0;
  let state: State = {
    ctm: IDENTITY, fill: '0 g', stroke: '0 G', font: null, fontKey: '', size: 0, charSpace: 0, wordSpace: 0,
    stretch: 1, leading: 0, rise: 0, mode: 0, lineWidth: 1, gs: '',
  };
  const saved: State[] = [];
  let text: Matrix = IDENTITY;
  let line: Matrix = IDENTITY;
  let lastShow: ShowOp | null = null;
  const marked: string[] = [];
  // The path that is being built
  let rects: Omit<Shape, 'color' | 'kind' | 'gone'>[] = [];
  let lines: { x0: number; y0: number; x1: number; y1: number }[] = [];
  let odd = false;
  let pathStart = -1;
  let penX = 0;
  let penY = 0;
  let fillSpace = '';
  let strokeSpace = '';

  const skipSpace = () => {
    for (; at < n; at++) {
      const c = bytes[at];
      if (c === 37) while (at < n && bytes[at] !== 10 && bytes[at] !== 13) at++;
      else if (!SPACE[c]) return;
    }
  };
  const word = (): string => {
    const from = at;
    while (at < n && !SPACE[bytes[at]] && !DELIMITER[bytes[at]]) at++;
    if (at === from) at++;
    let s = '';
    for (let i = from; i < at; i++) s += String.fromCharCode(bytes[i]);
    return s;
  };
  const string = (): Uint8Array => {
    const parts: number[] = [];
    let depth = 1;
    at++;
    while (at < n) {
      let c = bytes[at++];
      if (c === 40) depth++;
      else if (c === 41 && --depth === 0) break;
      else if (c === 92) {
        c = bytes[at++];
        if (c >= 48 && c <= 55) {
          let v = c - 48;
          for (let i = 0; i < 2 && bytes[at] >= 48 && bytes[at] <= 55; i++) v = v * 8 + bytes[at++] - 48;
          c = v & 255;
        } else if (c === 13) {
          if (bytes[at] === 10) at++;
          continue;
        } else if (c === 10) continue;
        else c = c === 110 ? 10 : c === 114 ? 13 : c === 116 ? 9 : c === 98 ? 8 : c === 102 ? 12 : c;
      }
      parts.push(c);
    }
    return new Uint8Array(parts);
  };
  const hex = (): Uint8Array => {
    const digits: number[] = [];
    for (at++; at < n && bytes[at] !== 62; at++) {
      const v = parseInt(String.fromCharCode(bytes[at]), 16);
      if (v >= 0) digits.push(v);
    }
    at++;
    if (digits.length % 2) digits.push(0);
    const b = new Uint8Array(digits.length / 2);
    for (let i = 0; i < b.length; i++) b[i] = digits[i * 2] * 16 + digits[i * 2 + 1];
    return b;
  };
  /** An operand, or the name of a command as { op }. */
  const read = (depth = 0): Operand | { op: string } | undefined => {
    skipSpace();
    if (at >= n) return undefined;
    const c = bytes[at];
    if ((c >= 48 && c <= 57) || c === 45 || c === 46 || c === 43) {
      const from = at;
      let v = 0;
      let scale = 0;
      let sign = 1;
      for (; at < n; at++) {
        const d = bytes[at];
        if (d >= 48 && d <= 57) {
          v = v * 10 + d - 48;
          if (scale) scale *= 10;
        } else if (d === 46 && !scale) scale = 1;
        else if (d === 45) sign = at === from || v === 0 ? -1 : sign;
        else if (d !== 43) break;
      }
      return (sign * v) / (scale || 1);
    }
    if (c === 47) {
      at++;
      return SPACE[bytes[at]] || DELIMITER[bytes[at]] ? '/' : `/${word()}`;
    }
    if (c === 40) return string();
    if (c === 60 && bytes[at + 1] !== 60) return hex();
    if (c === 91 || c === 60) {
      const dict = c === 60;
      at += dict ? 2 : 1;
      const list: Operand[] = [];
      while (at < n) {
        skipSpace();
        if (dict ? bytes[at] === 62 : bytes[at] === 93) {
          at += dict ? 2 : 1;
          break;
        }
        const v = depth < 20 ? read(depth + 1) : (at++, null);
        if (v === undefined) break;
        if (v === null || typeof v !== 'object' || v instanceof Uint8Array || Array.isArray(v)) list.push(v);
      }
      return list;
    }
    const w = word();
    return w === 'true' || w === 'false' || w === 'null' ? null : { op: w };
  };

  const box = (x: number, y: number, w: number, h: number): Box => {
    const m = state.ctm;
    const xs = [m[0] * x + m[2] * y, m[0] * (x + w) + m[2] * y, m[0] * x + m[2] * (y + h), m[0] * (x + w) + m[2] * (y + h)];
    const ys = [m[1] * x + m[3] * y, m[1] * (x + w) + m[3] * y, m[1] * x + m[3] * (y + h), m[1] * (x + w) + m[3] * (y + h)];
    return { x0: Math.min(...xs) + m[4], y0: Math.min(...ys) + m[5], x1: Math.max(...xs) + m[4], y1: Math.max(...ys) + m[5] };
  };
  const paint = (fill: boolean, stroke: boolean, end: number) => {
    const alone = !odd && rects.length + lines.length === 1;
    const scale = Math.sqrt(Math.abs(state.ctm[0] * state.ctm[3] - state.ctm[1] * state.ctm[2])) || 1;
    if (out.shapes.length < MAX_SHAPES) {
      for (const r of rects) {
        const thin = Math.min(r.x1 - r.x0, r.y1 - r.y0) < 2.5;
        if (thin && !fill && !stroke) continue;
        out.shapes.push({
          ...r, kind: thin ? 'line' : fill ? 'filled' : 'frame', color: fill ? state.fill : state.stroke,
          start: alone ? pathStart : -1, end: alone ? end : -1, gone: false,
        });
      }
      if (stroke) {
        const half = (state.lineWidth * scale) / 2;
        for (const l of lines) {
          const flat = Math.abs(l.y1 - l.y0) < 0.5;
          if (!flat && Math.abs(l.x1 - l.x0) >= 0.5) continue;
          out.shapes.push({
            x0: Math.min(l.x0, l.x1) - (flat ? 0 : half), x1: Math.max(l.x0, l.x1) + (flat ? 0 : half),
            y0: Math.min(l.y0, l.y1) - (flat ? half : 0), y1: Math.max(l.y0, l.y1) + (flat ? half : 0),
            kind: 'line', color: state.stroke, start: alone ? pathStart : -1, end: alone ? end : -1, gone: false,
          });
        }
      }
    }
    endPath();
  };
  const endPath = () => {
    if (rects.length) rects = [];
    if (lines.length) lines = [];
    odd = false;
    pathStart = -1;
  };
  const moved = () => {
    if (lastShow) lastShow.penMatters = false;
    lastShow = null;
  };
  const nextLine = (x: number, y: number) => {
    line = times([1, 0, 0, 1, x, y], line);
    text = line;
  };
  const show = (items: Operand[], start: number, before: string) => {
    const { font, size, stretch } = state;
    if (!font || !size || !Number.isFinite(size)) return;
    const shape = times([size * stretch, 0, 0, size, 0, state.rise], times(text, state.ctm));
    const op: ShowOp = {
      start, end: at, before, items: [], font, fontKey: state.fontKey, fontSize: size,
      space: (state.charSpace / size) * 1000, wordSpace: (state.wordSpace / size) * 1000,
      shape: [shape[0], shape[1], shape[2], shape[3]], size: Math.hypot(shape[2], shape[3]),
      angle: Math.atan2(shape[1], shape[0]), fill: state.fill, tint: tintOf(state.fill), mode: state.mode,
      around: [...marked.filter(Boolean), ...(state.gs ? [state.gs] : [])], penMatters: true,
    };
    // Along the line everything is linear, so the pen is one number.
    const along = Math.hypot(shape[0], shape[1]) / (size * stretch || 1);
    const [ux, uy] = [Math.cos(op.angle), Math.sin(op.angle)];
    let pen = 0;
    for (const item of items) {
      if (typeof item === 'number') {
        pen -= (item / 1000) * size * stretch;
        op.items.push(item);
      } else if (item instanceof Uint8Array) {
        for (const letter of font.read(item)) {
          const step = (letter.width * size + state.charSpace + (letter.blank ? state.wordSpace : 0)) * stretch;
          op.items.push({ letter, op, x: shape[4] + ux * pen * along, y: shape[5] + uy * pen * along, advance: step * along, gone: false });
          pen += step;
        }
      }
    }
    text = times([1, 0, 0, 1, pen, 0], text);
    out.ops.push(op);
    lastShow = op;
  };

  let operands: Operand[] = [];
  let start = -1;
  const f = (i: number): number => (typeof operands[i] === 'number' ? (operands[i] as number) : 0);
  const written = () => {
    let s = '';
    for (let i = start; i < at; i++) s += String.fromCharCode(bytes[i]);
    return s.replace(/\s+/g, ' ');
  };

  while (at < n) {
    skipSpace();
    if (at >= n) break;
    const from = at;
    const token = read();
    if (token === undefined) break;
    if (start < 0) start = from;
    if (token === null || typeof token !== 'object' || token instanceof Uint8Array || Array.isArray(token)) {
      if (operands.length < 64) operands.push(token);
      continue;
    }
    switch (token.op) {
      case 'q':
        if (saved.length < 2000) saved.push({ ...state });
        out.open++;
        break;
      case 'Q': {
        const s = saved.pop();
        if (s) {
          state = s;
          out.open--;
        }
        break;
      }
      case 'cm':
        state.ctm = times([f(0), f(1), f(2), f(3), f(4), f(5)], state.ctm);
        break;
      case 'w': state.lineWidth = f(0); break;
      case 'gs': {
        const key = String(operands[0] ?? '');
        if (resources.transparent(key.slice(1))) state.gs = `${key} gs`;
        break;
      }
      // Colours are kept as they are written, so every colour space stays right.
      case 'g': case 'rg': case 'k': state.fill = written(); fillSpace = ''; break;
      case 'G': case 'RG': case 'K': state.stroke = written(); strokeSpace = ''; break;
      case 'cs': fillSpace = written(); state.fill = fillSpace; break;
      case 'CS': strokeSpace = written(); state.stroke = strokeSpace; break;
      case 'sc': case 'scn': state.fill = `${fillSpace || (/^\/\S+ cs/.exec(state.fill)?.[0] ?? '')} ${written()}`.trim(); break;
      case 'SC': case 'SCN': state.stroke = `${strokeSpace || (/^\/\S+ CS/.exec(state.stroke)?.[0] ?? '')} ${written()}`.trim(); break;

      case 'm': {
        if (pathStart < 0) pathStart = start;
        const m = state.ctm;
        penX = m[0] * f(0) + m[2] * f(1) + m[4];
        penY = m[1] * f(0) + m[3] * f(1) + m[5];
        break;
      }
      case 'l': {
        if (pathStart < 0) pathStart = start;
        const m = state.ctm;
        const x = m[0] * f(0) + m[2] * f(1) + m[4];
        const y = m[1] * f(0) + m[3] * f(1) + m[5];
        if (lines.length < 500) lines.push({ x0: penX, y0: penY, x1: x, y1: y });
        penX = x;
        penY = y;
        break;
      }
      case 'c': case 'v': case 'y': odd = true; if (pathStart < 0) pathStart = start; break;
      case 're':
        if (pathStart < 0) pathStart = start;
        if (rects.length < 2000) rects.push({ ...box(f(0), f(1), f(2), f(3)), start: -1, end: -1 });
        break;
      case 'f': case 'F': case 'f*':
        // Four lines that make a rectangle, filled: programs draw table lines like this too.
        if (!rects.length && !odd && lines.length >= 3 && lines.length <= 5 && lines.every((l) => Math.abs(l.x0 - l.x1) < 0.1 || Math.abs(l.y0 - l.y1) < 0.1)) {
          const xs = lines.map((l) => l.x1).concat(lines[0].x0);
          const ys = lines.map((l) => l.y1).concat(lines[0].y0);
          rects.push({ x0: Math.min(...xs), y0: Math.min(...ys), x1: Math.max(...xs), y1: Math.max(...ys), start: -1, end: -1 });
          lines = [];
        }
        paint(true, false, at);
        break;
      case 'S': case 's': paint(false, true, at); break;
      case 'B': case 'B*': case 'b': case 'b*': paint(true, true, at); break;
      case 'n': endPath(); break;

      case 'BT': text = line = IDENTITY; moved(); break;
      case 'ET': moved(); break;
      case 'Tf':
        state.fontKey = String(operands[0] ?? '').slice(1);
        state.font = resources.font(state.fontKey);
        state.size = f(1);
        break;
      case 'Tc': state.charSpace = f(0); break;
      case 'Tw': state.wordSpace = f(0); break;
      case 'Tz': state.stretch = f(0) / 100 || 1; break;
      case 'TL': state.leading = f(0); break;
      case 'Ts': state.rise = f(0); break;
      case 'Tr': state.mode = f(0); break;
      case 'Td': moved(); nextLine(f(0), f(1)); break;
      case 'TD': moved(); state.leading = -f(1); nextLine(f(0), f(1)); break;
      case 'Tm': moved(); text = line = [f(0), f(1), f(2), f(3), f(4), f(5)]; break;
      case 'T*': moved(); nextLine(0, -state.leading); break;
      case 'Tj': show(operands, start, ''); break;
      case 'TJ': show(Array.isArray(operands[0]) ? operands[0] : [], start, ''); break;
      case "'": moved(); nextLine(0, -state.leading); show(operands, start, 'T* '); break;
      case '"':
        moved();
        state.wordSpace = f(0);
        state.charSpace = f(1);
        nextLine(0, -state.leading);
        show(operands.slice(2), start, `${f(0)} Tw ${f(1)} Tc T* `);
        break;

      case 'Do': {
        const key = String(operands[0] ?? '').slice(1);
        const kind = resources.object(key);
        if (kind === 'Form') out.forms.push({ key, at: state.ctm });
        else if (kind === 'Image') out.shapes.push({ ...box(0, 0, 1, 1), kind: 'image', color: '', start: -1, end: -1, gone: false });
        break;
      }
      case 'BDC': marked.push(operands[0] === '/OC' && typeof operands[1] === 'string' ? `/OC ${operands[1]} BDC` : ''); break;
      case 'BMC': marked.push(''); break;
      case 'EMC': marked.pop(); break;
      case 'BI': {
        // A picture inside the commands: its bytes can look like anything, so its end is searched.
        while (at < n && !(bytes[at] === 73 && bytes[at + 1] === 68 && SPACE[bytes[at + 2]] && SPACE[bytes[at - 1]])) at++;
        for (at += 3; at < n; at++) {
          if (bytes[at] !== 69 || bytes[at + 1] !== 73 || !(at + 2 >= n || SPACE[bytes[at + 2]])) continue;
          let clean = true;
          for (let i = at + 2; i < Math.min(n, at + 12) && clean; i++) clean = SPACE[bytes[i]] === 1 || (bytes[i] > 31 && bytes[i] < 127);
          if (clean) break;
        }
        at += 2;
        out.shapes.push({ ...box(0, 0, 1, 1), kind: 'image', color: '', start: -1, end: -1, gone: false });
        break;
      }
      default:
    }
    operands = [];
    start = -1;
  }
  return out;
}

export const decimal = (v: number): string => {
  const s = v.toFixed(3);
  return s.includes('.') ? s.replace(/\.?0+$/, '').replace(/^-0$/, '0') : s;
};

/** The commands of the page without the letters and lines that are gone; everything else byte for byte. */
export function writeContent(content: Content, added: string): Uint8Array {
  const { bytes } = content;
  const parts: Uint8Array[] = [fromLatin1('q\n')];
  const edits: { start: number; end: number; text: string }[] = [];
  for (const op of content.ops) {
    if (!op.items.some((i) => typeof i !== 'number' && i.gone)) continue;
    let list = '';
    let codes = '';
    let skip = 0;
    const flush = () => {
      if (codes) list += `<${codes}>`;
      codes = '';
    };
    const jump = () => {
      if (Math.abs(skip) > 0.0005) {
        flush();
        list += decimal(skip);
      }
      skip = 0;
    };
    for (const item of op.items) {
      if (typeof item === 'number') skip += item;
      else if (item.gone) skip -= item.letter.width * 1000 + op.space + (item.letter.blank ? op.wordSpace : 0);
      else {
        jump();
        codes += item.letter.code.toString(16).padStart(item.letter.size * 2, '0');
      }
    }
    if (op.penMatters) jump();
    flush();
    edits.push({ start: op.start, end: op.end, text: `${op.before}${list ? `[${list}] TJ` : ''}` });
  }
  for (const s of content.shapes) if (s.gone && s.start >= 0) edits.push({ start: s.start, end: s.end, text: 'n' });
  edits.sort((a, b) => a.start - b.start);
  let at = 0;
  for (const e of edits) {
    if (e.start < at) continue;
    parts.push(bytes.subarray(at, e.start), fromLatin1(` ${e.text} `));
    at = e.end;
  }
  parts.push(bytes.subarray(at), fromLatin1(`\n${'Q\n'.repeat(Math.max(0, content.open))}Q\n${added}`));
  return join(parts);
}
