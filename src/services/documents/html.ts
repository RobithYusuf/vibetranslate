import { Inline } from './inline.ts';
import { tokens, type Token } from './markup.ts';
import { Translations, escape, unescape, type Segment } from './segments.ts';
import { isRtl, type TranslateOptions } from './types.ts';

/** Tags inside a sentence. Every other tag ends it. */
const INLINE = /^(a|abbr|acronym|b|bdi|bdo|big|cite|data|del|dfn|em|font|i|ins|mark|q|ruby|s|small|span|strike|strong|sub|sup|time|tt|u)$/;
/** Moved as a whole and not translated. */
const WHOLE = /^(code|kbd|samp|var|svg|math|object|audio|video|canvas|picture|select|map)$/;
const SKIPPED = /^(pre|template|head)$/;
const LONE = /^(img|input|wbr|embed)$/;

/** Names of letters that pages still use; the others are left as they are written. */
const LETTERS = ' ¡¢£¤¥¦§¨©ª«¬­®¯°±²³´µ¶·¸¹º»¼½¾¿ÀÁÂÃÄÅÆÇÈÉÊËÌÍÎÏÐÑÒÓÔÕÖ×ØÙÚÛÜÝÞßàáâãäåæçèéêëìíîïðñòóôõö÷øùúûüýþÿ';
const NAMES = 'nbsp iexcl cent pound curren yen brvbar sect uml copy ordf laquo not shy reg macr deg plusmn sup2 sup3 acute micro para middot cedil sup1 ordm raquo frac14 frac12 frac34 iquest Agrave Aacute Acirc Atilde Auml Aring AElig Ccedil Egrave Eacute Ecirc Euml Igrave Iacute Icirc Iuml ETH Ntilde Ograve Oacute Ocirc Otilde Ouml times Oslash Ugrave Uacute Ucirc Uuml Yacute THORN szlig agrave aacute acirc atilde auml aring aelig ccedil egrave eacute ecirc euml igrave iacute icirc iuml eth ntilde ograve oacute ocirc otilde ouml divide oslash ugrave uacute ucirc uuml yacute thorn yuml'.split(' ');
const MORE: Record<string, string> = { ndash: '–', mdash: '—', lsquo: '‘', rsquo: '’', sbquo: '‚', ldquo: '“', rdquo: '”', bdquo: '„', bull: '•', hellip: '…', euro: '€', trade: '™', larr: '←', rarr: '→', uarr: '↑', darr: '↓', lsaquo: '‹', rsaquo: '›', OElig: 'Œ', oelig: 'œ', Scaron: 'Š', scaron: 'š', minus: '−', ensp: '\u2002', emsp: '\u2003', thinsp: '\u2009' };
const entities = (s: string): string => unescape(s.replace(/&([a-zA-Z]+\d*);/g, (all, name: string) => {
  const at = NAMES.indexOf(name);
  return MORE[name] ?? (at >= 0 ? (at === 0 ? '\u00a0' : LETTERS[at]) : all);
}));
/** An "&name;" that is not known stays what it was. */
const letters = (s: string): string => escape(s).replace(/&amp;(?=[a-zA-Z]{2,30};)/g, '&').replace(/\u00a0/g, '&nbsp;');

interface Look {
  tags: Token[];
}
type Part = string | { segment: Segment; inline: Inline<Look, string> };

export class Html {
  private readonly parts: Part[] = [];

  constructor(source: string) {
    this.read(tokens(source, true));
  }

  private read(list: Token[]): void {
    const { parts } = this;
    let group: Token[] = [];
    const flush = () => {
      if (group.length) this.group(group);
      group = [];
    };
    for (let i = 0; i < list.length; i++) {
      const t = list[i];
      const kept = t.kind === 'open' && (SKIPPED.test(t.name) || /\stranslate\s*=\s*["']?no\b|class\s*=\s*["'][^"']*\bnotranslate\b/i.test(t.raw));
      if (kept && t.name !== 'head') {
        const end = endOf(list, i);
        const raw = list.slice(i, end + 1);
        if (INLINE.test(t.name)) group.push({ kind: 'other', name: 'whole', raw: raw.map((x) => x.raw).join('') });
        else {
          flush();
          parts.push(...raw.map((x) => x.raw));
        }
        i = end;
      } else if (t.kind === 'open' && WHOLE.test(t.name)) {
        const end = endOf(list, i);
        group.push({ kind: 'other', name: 'whole', raw: list.slice(i, end + 1).map((x) => x.raw).join('') });
        i = end;
      } else if (t.kind === 'text' || INLINE.test(t.name) || LONE.test(t.name) || (t.kind === 'other' && group.length && t.raw.startsWith('<!--'))) group.push(t);
      else {
        flush();
        parts.push(t.raw);
      }
    }
    flush();
  }

  /** Tags and words between two blocks. A tag without its other half here also ends a sentence. */
  private group(list: Token[]): void {
    const alone = new Set<number>();
    // Nobody writes that much in one sentence: then every tag ends it.
    if (list.length > 4000) list.forEach((t, i) => t.kind !== 'text' && alone.add(i));
    for (let again = true; again; ) {
      again = false;
      const open: number[] = [];
      list.forEach((t, i) => {
        if (alone.has(i)) {
          // Nothing may be open around it.
          for (const o of open) if (!alone.has(o)) alone.add(o);
          if (open.length) again = true;
          open.length = 0;
        } else if (t.kind === 'open') open.push(i);
        else if (t.kind === 'close') {
          if (open.length && list[open[open.length - 1]].name === t.name) open.pop();
          else {
            alone.add(i);
            again = true;
          }
        }
      });
      for (const o of open) {
        alone.add(o);
        again = true;
      }
    }
    let from = 0;
    for (let i = 0; i <= list.length; i++) {
      if (i < list.length && !alone.has(i)) continue;
      this.sentence(list.slice(from, i));
      if (i < list.length) this.parts.push(list[i].raw);
      from = i + 1;
    }
  }

  private sentence(list: Token[]): void {
    if (!list.length) return;
    const inline = new Inline<Look, string>((text) => letters(text));
    const stack: Token[] = [];
    for (const t of list) {
      if (t.kind === 'open') stack.push(t);
      else if (t.kind === 'close') stack.pop();
      else if (t.kind === 'text') inline.text(entities(t.raw).replace(/[ \t\r\n]+/g, ' '), stack.map((x) => x.raw).join(''), { tags: stack.slice() });
      else {
        const whole = stack.map((x) => x.raw).join('') + t.raw + stack.slice().reverse().map((x) => `</${x.name}>`).join('');
        inline.atom(whole, t.name === 'whole' ? entities(t.raw.replace(/<[^<>]*>/g, '')) : '');
      }
    }
    const segment = inline.finish(({ tags }, base) => (tags.length === base.tags.length + 1 ? (/^(b|strong)$/.test(tags[tags.length - 1].name) ? 'b' : /^(i|em)$/.test(tags[tags.length - 1].name) ? 'i' : null) : null));
    this.parts.push(segment ? { segment, inline } : list.map((t) => t.raw).join(''));
  }

  get segments(): Segment[] {
    return this.parts.filter((p): p is Exclude<Part, string> => typeof p !== 'string').map((p) => p.segment);
  }

  async translate(translations: Translations, options: TranslateOptions): Promise<string> {
    const answers = await translations.run(this.segments, (share) => options.onProgress?.(share * 100, 100));
    let no = 0;
    const out = this.parts.map((p) => {
      if (typeof p === 'string') return p;
      const pieces = answers[no++] ?? p.segment.pieces;
      let open: Token[] = [];
      let text = '';
      const go = (tags: Token[]) => {
        let same = 0;
        while (same < open.length && same < tags.length && open[same] === tags[same]) same++;
        text += open.slice(same).reverse().map((t) => `</${t.name}>`).join('') + tags.slice(same).map((t) => t.raw).join('');
        open = tags;
      };
      for (const piece of pieces) {
        go(piece.atom === undefined ? (p.inline.looks[piece.style] ?? p.inline.looks[0]).tags : []);
        text += piece.atom === undefined ? letters(piece.text) : p.inline.atoms[piece.atom];
      }
      go([]);
      return text;
    }).join('');
    return language(out, options.to);
  }
}

function endOf(list: Token[], from: number): number {
  let depth = 0;
  for (let i = from; i < Math.min(list.length, from + 20_000); i++) {
    if (list[i].name !== list[from].name) continue;
    if (list[i].kind === 'open') depth++;
    else if (list[i].kind === 'close' && --depth === 0) return i;
  }
  return from;
}

/** Tells the browser the new language, the direction and that the letters are UTF-8 now. */
function language(html: string, to: string): string {
  const set = (tag: string, name: string, value: string | null) => {
    const clean = tag.replace(new RegExp(`\\s(?:xml:)?${name}\\s*=\\s*("[^"]*"|'[^']*'|[^\\s>]+)`, 'gi'), '');
    return value === null ? clean : clean.replace(/^<html/i, (t) => `${t} ${name}="${value}"`);
  };
  return html.slice(0, 8192)
    .replace(/<html\b[^>]*>/i, (tag) => set(set(tag, 'dir', isRtl(to) ? 'rtl' : null), 'lang', to))
    .replace(/<meta\b[^>]*charset[^>]*>/i, (tag) => tag.replace(/charset\s*=\s*(["']?)[\w-]+/i, 'charset=$1utf-8')) + html.slice(8192);
}

/** The letters of a page that says itself how it is written. */
export function htmlCharset(bytes: Uint8Array): string | null {
  const head = String.fromCharCode(...bytes.subarray(0, 2048));
  return /<meta\b[^>]*charset\s*=\s*["']?([\w-]+)/i.exec(head)?.[1] ?? null;
}
