import { PDFArray, PDFDict, PDFNumber, StandardFontEmbedder } from '@cantoo/pdf-lib';
import { latin1 } from '../bytes.ts';
import { encoding, letterOf, type EncodingName } from './encodings.ts';
import { arrayOf, dictOf, nameOf, num, numbers, streamOf, unpack } from './objects.ts';
import { TrueType } from './trueType.ts';

/** One letter as it is written in the file. The same object is used for every place it stands in. */
export interface Letter {
  code: number;
  /** Bytes of the code. */
  size: number;
  /** '' when the font does not say what it is. */
  text: string;
  /** 1 is the size of the font. */
  width: number;
  /** The one-byte code 32, which the word space of a PDF makes wider. */
  blank: boolean;
}

const MATH = /^(CM(MI|SY|EX|BSY|MIB|BX?TI?MI)|MS[AB]M|EU[FSRE][MB]|RSFS|LASY|WASY|STMARY|ESINT|MT(MI|SY|EX)|(TX|PX|RTX|NTX|NEWTX|ZTM|RPX)(MI|SY|EX|BMI|BSY)|LM(MATH|MI|SY|EX))|MATH|^SYMBOL/i;
const SIGNS = /^(SYMBOL|ZAPFDINGBATS|WINGDINGS|WEBDINGS|MARLETT|.*DINGBATS|.*(ICON|AWESOME|PICTO))/i;
const SERIF = /TIMES|NIMBUSROM|SERIF|ROMAN|GEORGIA|GARAMOND|MINION|PALAT|CENTURY|SCHOOLBOOK|BOOKMAN|CAMBRIA|^CMR|^CMB|^CMTI|^CMSL|^CMCSC|^SFR|^SFB|^SFTI|^LMR|UTOPIA|CHARTER|CASLON|BASKERV|LIBERTIN|TINOS|DIDOT|BODONI|ANTIQUA|URWPALLA|STIX|WARNOCK|^TE?X?GYRE(TERMES|PAGELLA|BONUM|SCHOLA)|CONSTANTIA|SOURCESERIF|MERRIWEATHER|LORA|PTSERIF|SABON|JANSON|MING|SONG|SIMSUN|MINCHO|BATANG|NASKH/i;
const SANS = /SANS|ARIAL|HELVETICA|UNIVERS|FRUTIGER|CALIBRI|VERDANA|TAHOMA|GOTHIC|MYRIAD|FUTURA|AVENIR|^CMSS|^SFSS|^LMSS|ROBOTO|LATO|SEGOE|INTER/i;
const MONO = /COURIER|MONO(?!TYPE)|CONSOL|TYPEWRITER|^CMTT|^SFTT|^LMTT|MENLO|INCONSOLATA|FIXED|LETTERGOTHIC|CODE|NIMBUSMON|^TXTT|COUSINE/i;

/** Encodings of older Asian PDFs; the browser can read all of them. */
const LEGACY: [RegExp, string][] = [
  [/^Uni.*(UCS2|UTF16)/, 'utf-16be'], [/^(GB|GBK|GBKp|GBK2K|GBpc)-?/, 'gb18030'], [/B5|HKscs|ETen/, 'big5'],
  [/RKSJ/, 'shift_jis'], [/^(EUC-|Ext|Add)/, 'euc-jp'], [/^KSC/, 'euc-kr'],
];

const hexText = (hex: string): string => {
  let out = '';
  for (let i = 0; i + 3 < hex.length; i += 4) out += String.fromCharCode(parseInt(hex.slice(i, i + 4), 16));
  return hex.length === 2 ? String.fromCharCode(parseInt(hex, 16)) : out;
};

interface CodeMap {
  /** Codes of two bytes start in these ranges; everything else is one byte. */
  lengths: { size: number; from: number; to: number }[];
  text: Map<number, string>;
  cid: Map<number, number>;
}

/** Reads a CMap: which code stands for which letter (ToUnicode) or glyph (Encoding). */
function readCodeMap(source: string): CodeMap {
  const map: CodeMap = { lengths: [], text: new Map(), cid: new Map() };
  const clean = (s: string) => s.replace(/\s+/g, '');
  for (const [, kind, body] of source.matchAll(/begin(codespacerange|bfchar|bfrange|cidchar|cidrange)([\s\S]*?)end\1/g)) {
    if (kind === 'codespacerange') {
      for (const [, a, b] of body.matchAll(/<([^>]*)>\s*<([^>]*)>/g)) map.lengths.push({ size: clean(a).length / 2, from: parseInt(clean(a), 16), to: parseInt(clean(b), 16) });
    } else if (kind === 'bfchar') {
      for (const [, a, b] of body.matchAll(/<([^>]*)>\s*<([^>]*)>/g)) map.text.set(parseInt(clean(a), 16), hexText(clean(b)));
    } else if (kind === 'bfrange') {
      for (const [, a, b, one, many] of body.matchAll(/<([^>]*)>\s*<([^>]*)>\s*(?:<([^>]*)>|\[([^\]]*)\])/g)) {
        const [from, to] = [parseInt(clean(a), 16), Math.min(parseInt(clean(b), 16), parseInt(clean(a), 16) + 65535)];
        if (one !== undefined) {
          const first = hexText(clean(one));
          const last = first.charCodeAt(first.length - 1);
          for (let c = from; c <= to; c++) map.text.set(c, first.slice(0, -1) + String.fromCharCode(last + c - from));
        } else {
          [...many.matchAll(/<([^>]*)>/g)].forEach(([, t], i) => from + i <= to && map.text.set(from + i, hexText(clean(t))));
        }
      }
    } else if (kind === 'cidchar') {
      for (const [, a, n] of body.matchAll(/<([^>]*)>\s*(\d+)/g)) map.cid.set(parseInt(clean(a), 16), Number(n));
    } else {
      for (const [, a, b, n] of body.matchAll(/<([^>]*)>\s*<([^>]*)>\s*(\d+)/g)) {
        const from = parseInt(clean(a), 16);
        const to = Math.min(parseInt(clean(b), 16), from + 65535);
        for (let c = from; c <= to; c++) map.cid.set(c, Number(n) + c - from);
      }
    }
  }
  return map;
}

/** Letters a font file may name that nobody can read: private areas and control codes. */
const readable = (text: string): string => {
  const t = text.replace(/[\u0000-\u0008\u000b-\u001f\ufffd\ufffe\uffff\ue000-\uf8ff]/g, '');
  return t.normalize('NFKC') === t ? t : t.replace(/[\ufb00-\ufdff\ufe70-\ufeff]/g, (c) => c.normalize('NFKC'));
};

/** Why a font could not be read is not told: its letters are then '' and the text stays as it is. */
export class SourceFont {
  readonly name: string;
  readonly bold: boolean;
  readonly italic: boolean;
  readonly family: 'sans' | 'serif' | 'mono';
  readonly math: boolean;
  /** Check marks, arrows and little pictures instead of letters. */
  readonly signs: boolean;
  /** Written from top to bottom. */
  readonly vertical: boolean = false;
  private readonly letters = new Map<number, Letter>();
  private readonly width: (code: number, text: string) => number;
  private readonly text: (code: number, size: number) => string;
  private readonly length: (first: number) => number;

  constructor(font: PDFDict) {
    const type = nameOf(font, 'Subtype');
    const below = type === 'Type0' ? dictOf(arrayOf(font, 'DescendantFonts'), 0) : undefined;
    const about = dictOf(below ?? font, 'FontDescriptor');
    this.name = (nameOf(font, 'BaseFont') || nameOf(about, 'FontName')).replace(/^[A-Z]{6}\+/, '');
    const plain = this.name.replace(/[\s_]/g, '');
    const flags = num(about, 'Flags');
    this.bold = /BOLD|BLACK|BLK|HEAVY|SEMIB|DEMI|^CMB|^SFB|^LMR.*BX|EXTRAB|-BD|,BD|MEDI$|-MEDIUM$/i.test(plain) || (flags & 0x40000) !== 0 || num(about, 'FontWeight') >= 600;
    this.italic = /ITAL|OBLIQ|SLANT|^CMTI|^CMSL|^SFTI|^SFSL|-IT$|(BD|BOLD|SEMI|MEDI)IT$|REGUITAL/i.test(plain) || (flags & 0x40) !== 0 || Math.abs(num(about, 'ItalicAngle')) > 4;
    this.signs = SIGNS.test(plain);
    this.math = MATH.test(plain) || this.signs;
    this.family = MONO.test(plain) || ((flags & 1) !== 0 && !SERIF.test(plain) && !SANS.test(plain)) ? 'mono'
      : SANS.test(plain) ? 'sans' : SERIF.test(plain) || (flags & 2) !== 0 ? 'serif' : 'sans';

    let toText = new Map<number, string>();
    try {
      const map = streamOf(font, 'ToUnicode');
      if (map) toText = readCodeMap(latin1(unpack(map))).text;
    } catch {
      // unreadable: as if there was none
    }

    if (type === 'Type0') {
      const named = nameOf(font, 'Encoding');
      this.vertical = /-V$/.test(named) || num(dictOf(font, 'Encoding'), 'WMode') === 1;
      const widths = new Map<number, number>();
      const list = arrayOf(below, 'W');
      for (let i = 0; list && i < list.size(); ) {
        const first = num(list, i);
        const many = arrayOf(list, i + 1);
        if (many) {
          numbers(many).forEach((w, k) => widths.set(first + k, w));
          i += 2;
        } else {
          for (let c = first, last = Math.min(num(list, i + 1), first + 65535); c <= last; c++) widths.set(c, num(list, i + 2));
          i += 3;
        }
      }
      const usual = num(below, 'DW', 1000);
      const legacy = /^Identity/.test(named) ? undefined : LEGACY.find(([test]) => test.test(named))?.[1];
      const own = streamOf(font, 'Encoding');
      const map = own ? readCodeMap(latin1(unpack(own))) : undefined;
      if (legacy) {
        const decoder = new TextDecoder(legacy);
        this.length = (first) => (legacy === 'utf-16be' || first > 0x80 ? 2 : 1);
        this.text = (code, size) => toText.get(code) ?? decoder.decode(new Uint8Array(size === 2 ? [code >> 8, code & 255] : [code]));
        // Which glyph a letter is stands in tables we do not carry; half and full width are right for nearly all.
        this.width = (_, text) => (text && text < '\u0100' ? 0.5 : usual / 1000);
      } else {
        const one = map?.lengths.filter((l) => l.size === 1) ?? [];
        this.length = (first) => (one.some((l) => first >= l.from && first <= l.to) ? 1 : 2);
        this.width = (code) => (widths.get(map?.cid.get(code) ?? code) ?? usual) / 1000;
        let inside: Map<number, string> | null = null;
        this.text = (code) => {
          const known = toText.get(code);
          if (known !== undefined) return known;
          // Without a list of letters the font file itself may still have one.
          if (!inside) inside = toText.size ? new Map() : lettersInside(about);
          return inside.get(map?.cid.get(code) ?? code) ?? '';
        };
      }
      return;
    }

    const names = dictOf(font, 'Encoding');
    const base = nameOf(names, 'BaseEncoding') || nameOf(font, 'Encoding');
    const embedded = streamOf(about, 'FontFile2');
    let table = encoding(/^(WinAnsi|MacRoman|Standard)Encoding$/.test(base) ? (base as EncodingName)
      : /^SYMBOL/i.test(plain) ? 'Symbol' : type === 'TrueType' ? 'WinAnsiEncoding' : 'StandardEncoding');
    if (!base && !names && toText.size === 0) {
      const own = embedded ? codesInside(about) : builtIn(about);
      if (own) table = own;
    }
    const letters = table.slice();
    if (/^CMEX|EX\d+$|MathsExtension/i.test(plain) && !base) {
      // The tall signs of TeX have places of their own; the letters of the usual table are wrong there.
      letters.fill('');
      for (let code = 0x70; code <= 0x74; code++) letters[code] = '√';
    } else if (/^CMSY|SY\d+$|MathsSymbols/i.test(plain) && !base) {
      letters.fill('');
      letters[0] = '−';
      letters[1] = '·';
      letters[2] = '×';
      letters[0x70] = '√';
    }
    const changes = arrayOf(names, 'Differences');
    const named = new Set<number>();
    for (let i = 0, code = 0; changes && i < changes.size(); i++) {
      const v = changes.lookup(i);
      if (v instanceof PDFNumber) code = v.asNumber();
      else letters[code] = letterOf(nameOf(changes, i)) || (this.math ? letters[code] : ''), named.add(code++);
    }
    this.length = () => 1;
    this.text = (code) => {
      const known = toText.get(code);
      // A space is believed unless the font names another letter for the same code.
      if (known && (readable(known).trim() || (/^[ \u00a0]$/.test(known) && !(named.has(code) && letters[code])))) return known;
      return this.signs && !/^SYMBOL/i.test(plain) ? known ?? '' : letters[code] || known || '';
    };
    const listed = arrayOf(font, 'Widths');
    if (listed instanceof PDFArray) {
      const first = num(font, 'FirstChar');
      const all = numbers(listed);
      const missing = num(about, 'MissingWidth');
      const unit = type === 'Type3' ? Math.abs(num(arrayOf(font, 'FontMatrix'), 0, 0.001)) : 0.001;
      this.width = (code) => (all[code - first] ?? missing) * unit;
    } else {
      const known = StandardFontEmbedder.for(
        `${this.family === 'mono' ? 'Courier' : this.family === 'serif' ? 'Times' : 'Helvetica'}${this.bold || this.italic || this.family === 'serif' ? '-' : ''}${this.bold ? 'Bold' : ''}${this.italic ? (this.family === 'serif' ? 'Italic' : 'Oblique') : !this.bold && this.family === 'serif' ? 'Roman' : ''}` as never,
      );
      this.width = (_, text) => {
        try {
          return text ? known.widthOfTextAtSize(text, 1) : 0;
        } catch {
          return 0.5;
        }
      };
    }
  }

  read(bytes: Uint8Array): Letter[] {
    const out: Letter[] = [];
    for (let i = 0; i < bytes.length; ) {
      const size = Math.min(this.length(bytes[i]), bytes.length - i);
      const code = size === 2 ? (bytes[i] << 8) | bytes[i + 1] : bytes[i];
      const key = code + size * 0x10000;
      let letter = this.letters.get(key);
      if (!letter) {
        const text = readable(this.text(code, size));
        letter = { code, size, text, width: this.width(code, text), blank: size === 1 && code === 32 };
        this.letters.set(key, letter);
      }
      out.push(letter);
      i += size;
    }
    return out;
  }
}

function lettersInside(about: PDFDict | undefined): Map<number, string> {
  const out = new Map<number, string>();
  try {
    const file = streamOf(about, 'FontFile2');
    if (file) for (const [code, glyph] of new TrueType(unpack(file)).codes()) if (!out.has(glyph) && code < 0xe000) out.set(glyph, String.fromCodePoint(code));
  } catch {
    // no table of letters in it
  }
  return out;
}

/** A TrueType font without any encoding: its own table, where signs sit at 0xf000 + code. */
function codesInside(about: PDFDict | undefined): string[] | null {
  const letters = lettersInside(about);
  return letters.size > 0 ? null : encoding('WinAnsiEncoding');
}

/** The encoding that is written inside a Type 1 font ("dup 65 /A put"). */
function builtIn(about: PDFDict | undefined): string[] | null {
  const file = streamOf(about, 'FontFile');
  if (!file) return null;
  try {
    const head = latin1(unpack(file).subarray(0, 20000));
    const out = new Array<string>(256).fill('');
    let found = 0;
    for (const [, code, name] of head.matchAll(/dup\s+(\d+)\s*\/(\S+)\s+put/g)) {
      if (Number(code) < 256) out[Number(code)] = letterOf(name);
      found++;
    }
    return found ? out : null;
  } catch {
    return null;
  }
}
