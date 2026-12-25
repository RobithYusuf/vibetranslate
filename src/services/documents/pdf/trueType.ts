import { inflate, join } from '../bytes.ts';

/**
 * Reads a TrueType font (bare, or packed as WOFF 1) and writes a new one with only the letters
 * that are used. No hinting and no layout tables: a PDF places every letter itself.
 */
export class TrueType {
  readonly unitsPerEm: number;
  readonly ascent: number;
  readonly descent: number;
  readonly box: [number, number, number, number];
  private readonly tables = new Map<string, DataView>();
  private readonly glyphs: number;
  private readonly longMetrics: number;
  private readonly longLoca: boolean;
  private cmap: Map<number, number> | null = null;
  /** Old glyph → new glyph, in the order of their first use. 0 is the empty box. */
  private readonly used = new Map<number, number>([[0, 0]]);
  /** New glyph → what it says, for searching and copying in the PDF. */
  readonly letters = new Map<number, string>();

  constructor(file: Uint8Array) {
    const view = new DataView(file.buffer, file.byteOffset, file.byteLength);
    const woff = view.getUint32(0) === 0x774f4646;
    const count = view.getUint16(woff ? 12 : 4);
    for (let i = 0; i < count; i++) {
      const at = woff ? 44 + i * 20 : 12 + i * 16;
      const tag = String.fromCharCode(...file.subarray(at, at + 4));
      const offset = view.getUint32(at + (woff ? 4 : 8));
      const size = view.getUint32(at + 12);
      const packed = woff ? view.getUint32(at + 8) : size;
      let data = file.subarray(offset, offset + packed);
      if (packed < size) data = inflate(data, size);
      this.tables.set(tag, new DataView(data.buffer, data.byteOffset, data.byteLength));
    }
    const head = this.table('head');
    const hhea = this.table('hhea');
    this.unitsPerEm = head.getUint16(18) || 1000;
    this.box = [head.getInt16(36), head.getInt16(38), head.getInt16(40), head.getInt16(42)];
    this.longLoca = head.getInt16(50) === 1;
    this.ascent = hhea.getInt16(4);
    this.descent = hhea.getInt16(6);
    this.longMetrics = hhea.getUint16(34);
    this.glyphs = this.table('maxp').getUint16(4);
  }

  private table(tag: string): DataView {
    const t = this.tables.get(tag);
    if (!t) throw new Error(`font without ${tag}`);
    return t;
  }

  /** Code point → glyph, from the best table there is. */
  codes(): Map<number, number> {
    if (this.cmap) return this.cmap;
    const map = new Map<number, number>();
    this.cmap = map;
    const t = this.tables.get('cmap');
    if (!t) return map;
    const tables = Array.from({ length: t.getUint16(2) }, (_, i) => ({ kind: `${t.getUint16(4 + i * 8)}/${t.getUint16(6 + i * 8)}`, at: t.getUint32(8 + i * 8) }));
    const best = ['3/10', '0/4', '0/6', '3/1', '0/3', '0/1', '0/0', '3/0', '1/0'].map((k) => tables.find((x) => x.kind === k)).find(Boolean);
    if (!best) return map;
    const { at } = best;
    const format = t.getUint16(at);
    if (format === 12) {
      for (let g = 0, n = t.getUint32(at + 12); g < n; g++) {
        const p = at + 16 + g * 12;
        const [from, to, glyph] = [t.getUint32(p), t.getUint32(p + 4), t.getUint32(p + 8)];
        for (let c = from; c <= to && c - from < 65536; c++) map.set(c, glyph + c - from);
      }
    } else if (format === 4) {
      const segments = t.getUint16(at + 6) / 2;
      const [ends, starts] = [at + 14, at + 16 + segments * 2];
      const [deltas, ranges] = [starts + segments * 2, starts + segments * 4];
      for (let s = 0; s < segments; s++) {
        const [from, to] = [t.getUint16(starts + s * 2), t.getUint16(ends + s * 2)];
        const delta = t.getUint16(deltas + s * 2);
        const range = t.getUint16(ranges + s * 2);
        for (let c = from; c <= to && c !== 0xffff; c++) {
          let glyph = c;
          if (range) {
            const p = ranges + s * 2 + range + (c - from) * 2;
            glyph = p + 1 < t.byteLength ? t.getUint16(p) : 0;
            if (!glyph) continue;
          }
          glyph = (glyph + delta) & 0xffff;
          if (glyph) map.set(c, glyph);
        }
      }
    } else if (format === 6) {
      const first = t.getUint16(at + 6);
      for (let i = 0, n = t.getUint16(at + 8); i < n; i++) map.set(first + i, t.getUint16(at + 10 + i * 2));
    } else if (format === 0) {
      for (let c = 0; c < 256; c++) if (t.getUint8(at + 6 + c)) map.set(c, t.getUint8(at + 6 + c));
    }
    return map;
  }

  has(code: number): boolean {
    return this.codes().has(code);
  }

  /** Width of a letter, 1 being the size of the font. */
  width(code: number): number {
    return this.advance(this.codes().get(code) ?? 0) / this.unitsPerEm;
  }

  private advance(glyph: number): number {
    return this.table('hmtx').getUint16(Math.min(glyph, this.longMetrics - 1) * 4);
  }

  /** The number a letter has in the new font. `says`: the text it stands for when it is a shape. */
  use(code: number, says = String.fromCodePoint(code)): number {
    const glyph = this.codes().get(code) ?? 0;
    const known = this.used.get(glyph);
    if (known !== undefined) return known;
    const next = this.used.size;
    this.used.set(glyph, next);
    this.letters.set(next, says);
    return next;
  }

  get isUsed(): boolean {
    return this.used.size > 1;
  }

  private outline(glyph: number): Uint8Array {
    if (glyph >= this.glyphs) return new Uint8Array(0);
    const loca = this.table('loca');
    const glyf = this.table('glyf');
    const [from, to] = this.longLoca
      ? [loca.getUint32(glyph * 4), loca.getUint32(glyph * 4 + 4)]
      : [loca.getUint16(glyph * 2) * 2, loca.getUint16(glyph * 2 + 2) * 2];
    return new Uint8Array(glyf.buffer, glyf.byteOffset + from, Math.max(0, to - from));
  }

  /** The new font, and the width of each of its glyphs (1000 = the size of the font). */
  subset(): { file: Uint8Array; widths: number[] } {
    const outlines: Uint8Array[] = [];
    // Accented letters are built from others, which join the end of the list while it is walked.
    const order = [...this.used.keys()];
    for (let i = 0; i < order.length; i++) {
      const source = this.outline(order[i]);
      const view = new DataView(source.buffer, source.byteOffset, source.byteLength);
      if (source.length < 10) {
        outlines.push(new Uint8Array(0));
      } else if (view.getInt16(0) >= 0) {
        const ends = 10 + view.getInt16(0) * 2;
        const code = view.getUint16(ends);
        const clean = join([source.subarray(0, ends), new Uint8Array(2), source.subarray(ends + 2 + code)]);
        outlines.push(clean);
      } else {
        const copy = source.slice();
        const out = new DataView(copy.buffer);
        let p = 10;
        for (let more = true; more; ) {
          const flags = out.getUint16(p);
          const part = out.getUint16(p + 2);
          if (!this.used.has(part)) {
            this.used.set(part, order.length);
            order.push(part);
          }
          out.setUint16(p, flags & ~0x100);
          out.setUint16(p + 2, this.used.get(part) as number);
          p += 4 + (flags & 1 ? 4 : 2) + (flags & 8 ? 2 : flags & 0x40 ? 4 : flags & 0x80 ? 8 : 0);
          more = (flags & 0x20) !== 0;
        }
        outlines.push(copy.subarray(0, p));
      }
    }
    const n = order.length;
    const loca = new DataView(new ArrayBuffer((n + 1) * 4));
    const hmtx = new DataView(new ArrayBuffer(n * 4));
    const padded: Uint8Array[] = [];
    let at = 0;
    const oldMetrics = this.table('hmtx');
    order.forEach((glyph, i) => {
      const data = outlines[i];
      loca.setUint32(i * 4, at);
      const size = (data.length + 3) & ~3;
      const block = new Uint8Array(size);
      block.set(data);
      padded.push(block);
      at += size;
      hmtx.setUint16(i * 4, this.advance(glyph));
      const bearing = glyph < this.longMetrics ? glyph * 4 + 2 : this.longMetrics * 4 + (glyph - this.longMetrics) * 2;
      hmtx.setInt16(i * 4 + 2, bearing + 1 < oldMetrics.byteLength ? oldMetrics.getInt16(bearing) : 0);
    });
    loca.setUint32(n * 4, at);
    const copy = (tag: string): DataView => {
      const t = this.table(tag);
      return new DataView(t.buffer.slice(t.byteOffset, t.byteOffset + t.byteLength) as ArrayBuffer);
    };
    const head = copy('head');
    head.setUint32(8, 0);
    head.setInt16(50, 1);
    const hhea = copy('hhea');
    hhea.setUint16(34, n);
    const maxp = copy('maxp');
    maxp.setUint16(4, n);
    const bytes = (v: DataView) => new Uint8Array(v.buffer, v.byteOffset, v.byteLength);
    const file = writeFont([
      ['glyf', join(padded, at)], ['head', bytes(head)], ['hhea', bytes(hhea)],
      ['hmtx', bytes(hmtx)], ['loca', bytes(loca)], ['maxp', bytes(maxp)],
    ]);
    return { file, widths: order.map((g) => Math.round((this.advance(g) * 1000) / this.unitsPerEm)) };
  }
}

function writeFont(tables: [string, Uint8Array][]): Uint8Array {
  const start = 12 + tables.length * 16;
  const size = tables.reduce((n, [, d]) => n + ((d.length + 3) & ~3), start);
  const out = new Uint8Array(size);
  const view = new DataView(out.buffer);
  const sum = (from: number, to: number) => {
    let s = 0;
    for (let i = from; i < to; i += 4) s = (s + view.getUint32(i)) >>> 0;
    return s;
  };
  const log = Math.floor(Math.log2(tables.length));
  view.setUint32(0, 0x00010000);
  view.setUint16(4, tables.length);
  view.setUint16(6, 16 << log);
  view.setUint16(8, log);
  view.setUint16(10, tables.length * 16 - (16 << log));
  let at = start;
  let headAt = 0;
  tables.forEach(([tag, data], i) => {
    const p = 12 + i * 16;
    for (let k = 0; k < 4; k++) out[p + k] = tag.charCodeAt(k);
    out.set(data, at);
    const end = at + ((data.length + 3) & ~3);
    view.setUint32(p + 4, sum(at, end));
    view.setUint32(p + 8, at);
    view.setUint32(p + 12, data.length);
    if (tag === 'head') headAt = at;
    at = end;
  });
  view.setUint32(headAt + 8, (0xb1b0afba - sum(0, size)) >>> 0);
  return out;
}
