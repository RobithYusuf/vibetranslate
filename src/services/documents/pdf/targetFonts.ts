import { PDFRawStream, PDFString, type PDFContext, type PDFRef } from '@cantoo/pdf-lib';
import { zlibSync } from 'fflate';
import { fromLatin1 } from '../bytes.ts';
import { DocumentError, isCjk, isRtl, type FontLoader } from '../types.ts';
import { EAST_FILES } from './fontFiles.ts';
import { TrueType } from './trueType.ts';
import type { Look } from './paragraph.ts';

/** A font file as it is used in this document. */
export interface Face {
  /** Its name in the resources of the pages. */
  key: string;
  ref: PDFRef;
  font: TrueType;
  /** There is no bold or slanted file for these letters: made from the plain one. */
  fakeBold: boolean;
  fakeItalic: boolean;
}

/** Which file has which letters; the first that fits is taken. The names are those of @fontsource. */
const PARTS: [name: string, has: RegExp][] = [
  ['latin', /[\u0000-\u00ff\u0131\u0152\u0153\u02bb\u02bc\u02c6\u02da\u02dc\u2000-\u206f\u20ac\u2122\u2191\u2193\u2212\u2215]/],
  ['latin-ext', /[\u0100-\u02ff\u0300-\u036f\u1d00-\u1dbf\u1e00-\u1e9f\u1ef2-\u1eff\u2020\u20a0-\u20c0\u2113\u2c60-\u2c7f\ua720-\ua7ff]/],
  ['vietnamese', /[\u0102\u0103\u0110\u0111\u0128\u0129\u0168\u0169\u01a0\u01a1\u01af\u01b0\u0300-\u0329\u1ea0-\u1ef9\u20ab]/],
  ['cyrillic', /[\u0301\u0400-\u045f\u0490\u0491\u04b0\u04b1\u2116]/],
  ['cyrillic-ext', /[\u0460-\u052f\u1c80-\u1c8a\u20b4\u2de0-\u2dff\ua640-\ua69f]/],
  ['greek', /[\u0370-\u03ff]/],
  ['hebrew', /[\u0590-\u05ff\u20aa\ufb1d-\ufb4f]/],
];
const ARABIC = /[\u0600-\u06ff\u0750-\u077f\ufb50-\ufdff\ufe70-\ufefc]/;
const EAST = /[\u1100-\u11ff\u2e80-\u9fff\ua960-\ua97f\uac00-\ud7ff\uf900-\ufaff\ufe30-\ufe4f\uff00-\uffef\u{20000}-\u{3ffff}]/u;

export class TargetFonts {
  /** Letters that no file has. */
  missing = 0;
  private readonly files = new Map<string, TrueType | null>();
  private readonly faces = new Map<string, Face>();
  private readonly picked = new Map<string, Face | null>();
  private readonly context: PDFContext;
  private readonly load: FontLoader;
  private readonly to: string;

  constructor(context: PDFContext, load: FontLoader, to: string) {
    this.context = context;
    this.load = load;
    this.to = to;
  }

  private candidates(letter: string, look: Look): { file: string; bold: boolean; italic: boolean }[] {
    const family = look.family === 'mono' ? 'cousine' : look.family === 'serif' ? 'tinos' : 'arimo';
    if (ARABIC.test(letter)) {
      const file = (w: number) => ({ file: `noto-naskh-arabic-arabic-${w}-normal.woff`, bold: w === 700, italic: false });
      return look.bold ? [file(700), file(400)] : [file(400)];
    }
    if (EAST.test(letter)) {
      const own = EAST_FILES[this.to.slice(0, 2)];
      return [own, ...Object.values(EAST_FILES).filter((f) => f !== own)].filter(Boolean).slice(0, 1).map((file) => ({ file, bold: false, italic: false }));
    }
    const out: { file: string; bold: boolean; italic: boolean }[] = [];
    for (const [part, has] of PARTS) {
      if (!has.test(letter)) continue;
      for (const f of family === 'arimo' ? ['arimo'] : [family, 'arimo']) {
        const file = (bold: boolean, italic: boolean) => ({ file: `${f}-${part}-${bold ? 700 : 400}-${italic ? 'italic' : 'normal'}.woff`, bold, italic });
        out.push(file(look.bold, look.italic));
        if (look.italic) out.push(file(look.bold, false));
        if (look.bold) out.push(file(false, false));
      }
    }
    return out;
  }

  /** Loads what these letters need; afterwards `face` answers without waiting. */
  async prepare(letters: Iterable<string>, look: Look): Promise<void> {
    for (const letter of letters) {
      const key = `${look.bold}${look.italic}${look.family}${letter}`;
      if (this.picked.has(key)) continue;
      let face: Face | null = null;
      for (const c of this.candidates(letter, look)) {
        let font = this.files.get(c.file);
        if (font === undefined) {
          const bytes = await this.load(c.file);
          if (!bytes && EAST.test(letter) && isCjk(this.to)) throw new DocumentError('doc-font', c.file);
          if (!bytes && ARABIC.test(letter) && isRtl(this.to)) throw new DocumentError('doc-font', c.file);
          try {
            font = bytes ? new TrueType(bytes) : null;
          } catch {
            throw new DocumentError('doc-font', c.file);
          }
          this.files.set(c.file, font);
        }
        if (!font?.has(letter.codePointAt(0) as number)) continue;
        const fakeBold = look.bold && !c.bold;
        const fakeItalic = look.italic && !c.italic && !EAST.test(letter) && !ARABIC.test(letter);
        const id = `${c.file}${fakeBold}${fakeItalic}`;
        face = this.faces.get(id) ?? null;
        if (!face) {
          const twin = [...this.faces.values()].find((f) => f.font === font);
          face = { key: twin?.key ?? `VtF${this.faces.size + 1}`, ref: twin?.ref ?? this.context.nextRef(), font, fakeBold, fakeItalic };
          this.faces.set(id, face);
        }
        break;
      }
      if (!face && !/\s/.test(letter)) this.missing++;
      this.picked.set(key, face);
    }
  }

  face(letter: string, look: Look): Face | null {
    return this.picked.get(`${look.bold}${look.italic}${look.family}${letter}`) ?? null;
  }

  /** The names and places of all fonts so far, for the resources of a page. */
  references(): [string, PDFRef][] {
    return [...new Map([...this.faces.values()].map((f) => [f.key, f.ref]))];
  }

  /** Writes the fonts, each with only the letters that were used. */
  embed(): void {
    const done = new Set<PDFRef>();
    for (const { ref, font } of this.faces.values()) {
      if (done.has(ref)) continue;
      done.add(ref);
      const { context } = this;
      const { file, widths } = font.subset();
      const em = (v: number) => Math.round((v * 1000) / font.unitsPerEm);
      const name = `VTAAAA+Vt${done.size}`;
      const stream = (data: Uint8Array, extra: Record<string, number> = {}) =>
        context.register(PDFRawStream.of(context.obj({ Filter: 'FlateDecode', ...extra }), zlibSync(data)));
      const descriptor = context.register(context.obj({
        Type: 'FontDescriptor', FontName: name, Flags: 4, FontBBox: font.box.map(em), ItalicAngle: 0,
        Ascent: em(font.ascent), Descent: em(font.descent), CapHeight: 700, StemV: 80, FontFile2: stream(file, { Length1: file.length }),
      }));
      const child = context.register(context.obj({
        Type: 'Font', Subtype: 'CIDFontType2', BaseFont: name, FontDescriptor: descriptor, DW: 0, W: [0, widths], CIDToGIDMap: 'Identity',
        CIDSystemInfo: { Registry: PDFString.of('Adobe'), Ordering: PDFString.of('Identity'), Supplement: 0 },
      }));
      context.assign(ref, context.obj({
        Type: 'Font', Subtype: 'Type0', BaseFont: name, Encoding: 'Identity-H', DescendantFonts: [child], ToUnicode: stream(fromLatin1(toUnicode(font.letters))),
      }));
    }
  }
}

/** So that the new text can be searched and copied: which letters each glyph stands for. */
function toUnicode(letters: Map<number, string>): string {
  const hex = (n: number) => n.toString(16).padStart(4, '0');
  const entries = [...letters].map(([glyph, says]) => `<${hex(glyph)}> <${Array.from({ length: says.length }, (_, i) => hex(says.charCodeAt(i))).join('')}>`);
  let body = '';
  for (let i = 0; i < entries.length; i += 100) {
    const part = entries.slice(i, i + 100);
    body += `${part.length} beginbfchar\n${part.join('\n')}\nendbfchar\n`;
  }
  return `/CIDInit /ProcSet findresource begin\n12 dict begin\nbegincmap\n/CMapName /VT def\n/CMapType 2 def\n1 begincodespacerange\n<0000> <ffff>\nendcodespacerange\n${body}endcmap\nend\nend\n`;
}
