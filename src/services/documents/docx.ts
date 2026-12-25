import { Inline } from './inline.ts';
import { attribute, child, isElement, make, parseXml, writeXml, type Element, type Node } from './markup.ts';
import { Translations, escape, unescape, type Piece, type Segment } from './segments.ts';
import { DocumentError, SAMPLE_CHARS, WARNINGS, breathe, checkCancelled, isRtl, worthTranslating, type DocumentInfo, type TranslateOptions } from './types.ts';
import { Zip } from './zip.ts';

/**
 * A DOCX is a zip of XML files. Only the words inside the paragraphs change: styles, numbering,
 * tables, pictures and page settings are never touched, so the new file looks like the old one
 * and Word itself makes the new line breaks.
 */
const PARTS = /^word\/(document\d*|header\d*|footer\d*|footnotes|endnotes)\.xml$/;
/** The language as Word writes it, for its spelling check. */
const REGION: Record<string, string> = { id: 'id-ID', en: 'en-US', zh: 'zh-CN', ja: 'ja-JP', ko: 'ko-KR', es: 'es-ES', fr: 'fr-FR', de: 'de-DE', ru: 'ru-RU', ar: 'ar-SA', pt: 'pt-BR' };

interface Look {
  /** The properties of the run (bold, size, colour …). */
  run: Element | null;
  /** What the run stands in: a link, a tracked insertion. */
  around: Element[];
}
interface Thing {
  node: Node;
  around: Element[];
}

/** A stretch of a paragraph between two tabs or line breaks. */
interface Stretch {
  inline: Inline<Look, Thing>;
  segment: Segment | null;
  /** The original, for when there is nothing to translate. */
  original: Thing[];
  starts: Thing[];
  ends: Thing[];
  /** The tab or the break behind it. */
  after: Thing | null;
}
interface Paragraph {
  element: Element;
  head: Node[];
  stretches: Stretch[];
}

const QUIET = new Set(['w:lang', 'w:noProof', 'w:kern', 'w:spacing', 'w:w']);
/** Two runs look the same when only things nobody sees are different. */
const keyOf = (run: Element | null, around: Element[], ids: Map<Element, number>): string => {
  const own = run ? writeXml(run.children.filter((c) => isElement(c) && !QUIET.has(c.name))).replace(/ w:(hint|rsid\w*)="[^"]*"/g, '') : '';
  return `${own}|${around.map((e) => {
    let id = ids.get(e);
    if (id === undefined) ids.set(e, (id = ids.size));
    return id;
  }).join()}`;
};
const without = (run: Element | null, names: string[]): string => (run ? writeXml(run.children.filter((c) => isElement(c) && !QUIET.has(c.name) && !names.includes(c.name))) : '');
const markOf = (look: Look, base: Look): 'b' | 'i' | null => {
  if (look.around.length !== base.around.length || look.around.some((e, i) => e !== base.around[i])) return null;
  for (const [mark, names] of [['b', ['w:b', 'w:bCs']], ['i', ['w:i', 'w:iCs']]] as const) {
    if (without(look.run, [...names]) === without(base.run, [...names])) return mark;
  }
  return null;
};

const textIn = (nodes: Node[]): string => nodes.map((n) => (typeof n === 'string' ? '' : n.name === 'w:t' ? unescape(n.children.join('')) : /^(w:instrText|w:delText|w:txbxContent)$/.test(n.name) ? '' : textIn(n.children))).join('');

/** All paragraphs, also those in tables and in text boxes, the inner ones first. */
function collect(nodes: Node[], out: Paragraph[]): void {
  for (const n of nodes) {
    if (typeof n === 'string') continue;
    collect(n.children, out);
    if (n.name === 'w:p') out.push(readParagraph(n));
  }
}

const isMono = (run: Element | null): boolean => /^(Courier|Consolas|Menlo|Monaco|Lucida Console|DejaVu Sans Mono|Source Code)/i.test(attribute(child(run, 'w:rFonts') ?? make(''), 'w:ascii'));

function readParagraph(element: Element): Paragraph {
  const head: Node[] = [];
  const stretches: Stretch[] = [];
  const ids = new Map<Element, number>();
  const textRun = (text: string, look: Look): Thing => ({ node: runOf(look.run, [textOf(text)]), around: look.around });
  const open = (): Stretch => ({ inline: new Inline<Look, Thing>(textRun), segment: null, original: [], starts: [], ends: [], after: null });
  let now = open();
  let letters = 0;
  let mono = 0;
  let lastWasAtom = false;
  // A field: "begin", the instruction, "separate", what is shown, "end", each in runs of its own.
  let field: { things: Thing[]; depth: number; says: string } | null = null;

  const thing = (t: Thing, says = '', inOrder = false) => {
    now.original.push(t);
    now.inline.atom(t, says, inOrder);
    lastWasAtom = true;
  };
  const closeField = (inOrder: boolean) => {
    if (!field) return;
    const { things, says } = field;
    field = null;
    // One thing for the translator, although it is several runs.
    thing({ node: make('', things.map((t) => t.node)), around: things[0].around }, says, inOrder);
  };

  const readRun = (r: Element, around: Element[]) => {
    const run = child(r, 'w:rPr') ?? null;
    const hidden = child(run, 'w:vanish') !== undefined;
    const one = (n: Node): Thing => ({ node: runOf(run, [n]), around });
    for (const c of r.children) {
      if (typeof c === 'string' || c === run || c.name === 'w:lastRenderedPageBreak' || c.name === 'w:softHyphen') continue;
      if (c.name === 'w:fldChar') {
        const type = attribute(c, 'w:fldCharType');
        if (type === 'begin') {
          if (field) field.depth++;
          else field = { things: [], depth: 1, says: '' };
          field.things.push(one(c));
        } else if (!field) thing(one(c), '', true);
        else {
          field.things.push(one(c));
          if (type === 'end' && --field.depth === 0) closeField(false);
          else if (type === 'separate' && field.depth === 1 && /^\s*(HYPERLINK|TOC|INDEX|INCLUDETEXT|QUOTE)?(\s|$)/.test(field.says)) {
            // The words of a link are text; only its two ends have to stay.
            field.says = '';
            closeField(true);
          } else if (type === 'separate' && field.depth === 1) field.says = '';
        }
      } else if (field) {
        field.things.push(one(c));
        if (c.name === 'w:instrText' || c.name === 'w:t') field.says += unescape(c.children.join(''));
      } else if (c.name === 'w:tab' || c.name === 'w:br' || c.name === 'w:cr' || c.name === 'w:ptab') {
        now.after = one(c);
        stretches.push(now);
        now = open();
        lastWasAtom = false;
      } else if ((c.name === 'w:t' || c.name === 'w:noBreakHyphen') && !hidden) {
        const text = c.name === 'w:t' ? unescape(c.children.join('')) : '\u2011';
        now.original.push(one(c));
        now.inline.text(text, keyOf(run, around, ids), { run, around });
        letters += text.length;
        if (isMono(run)) mono += text.length;
        lastWasAtom = false;
      } else thing({ ...one(c) }, '');
    }
  };

  const walk = (nodes: Node[], around: Element[]) => {
    for (const n of nodes) {
      if (typeof n === 'string') continue;
      if (n.name === 'w:pPr') head.push(n);
      else if (n.name === 'w:proofErr') continue;
      else if (field && n.name !== 'w:r') field.things.push({ node: n, around });
      else if (n.name === 'w:r') readRun(n, around);
      else if (n.name === 'w:hyperlink' || n.name === 'w:ins' || n.name === 'w:moveTo') walk(n.children, [...around, n]);
      else if (n.name === 'w:smartTag' || n.name === 'w:customXml') walk(n.children.filter((c) => !isElement(c) || !/Pr$/.test(c.name)), around);
      else if (/Start$/.test(n.name)) now.starts.push({ node: n, around });
      // A bookmark that ends right behind a number ("Table 3") must not grow over the whole caption.
      else if (/End$/.test(n.name)) lastWasAtom ? attach(now, { node: n, around }) : now.ends.push({ node: n, around });
      else thing({ node: n, around }, textIn([n]));
    }
  };
  walk(element.children, []);
  closeField(true);
  stretches.push(now);
  if (mono < letters * 0.8 || !letters) for (const s of stretches) s.segment = s.inline.finish(markOf);
  return { element, head, stretches };
}

function attach(stretch: Stretch, end: Thing): void {
  const { atoms } = stretch.inline;
  const last = atoms[atoms.length - 1];
  const joined = { node: make('', [last.node, end.node]), around: last.around };
  atoms[atoms.length - 1] = joined;
  stretch.original[stretch.original.length - 1] = joined;
}

const textOf = (text: string): Element => make('w:t', [escape(text)], ' xml:space="preserve"');
const runOf = (run: Element | null, children: Node[]): Element => make('w:r', [...(run ? [run] : []), ...children]);

/** Puts things one after the other, those of one link inside one link. */
function write(things: Thing[]): Node[] {
  const out: Node[] = [];
  let open: { from: Element; to: Element }[] = [];
  for (const { node, around } of things) {
    let same = 0;
    while (same < open.length && same < around.length && open[same].from === around[same]) same++;
    open = open.slice(0, same);
    for (const e of around.slice(same)) {
      const to = make(e.name, [], e.head);
      (open.length ? open[open.length - 1].to.children : out).push(to);
      open.push({ from: e, to });
    }
    const place = open.length ? open[open.length - 1].to.children : out;
    // Nodes without a name only hold others together.
    const add = (n: Node): void => {
      if (isElement(n, '')) n.children.forEach(add);
      else place.push(n);
    };
    add(node);
  }
  return out;
}

/** The order of these is part of the format; Word refuses a file that has them elsewhere. */
const AFTER_BIDI = /^w:(adjustRightInd|snapToGrid|spacing|ind|contextualSpacing|mirrorIndents|suppressOverlap|jc|textDirection|textAlignment|textboxTightWrap|outlineLvl|divId|cnfStyle|rPr|sectPr|pPrChange)$/;
const AFTER_RTL = /^w:(cs|em|lang|eastAsianLayout|specVanish|oMath|rPrChange)$/;
function insertBefore(list: Node[], what: Element, later: RegExp): Node[] {
  const rest = list.filter((c) => !isElement(c, what.name));
  const at = rest.findIndex((c) => isElement(c) && later.test(c.name));
  return at < 0 ? [...rest, what] : [...rest.slice(0, at), what, ...rest.slice(at)];
}

function dressRun(run: Element | null, rtl: boolean): Element | null {
  let children = (run?.children ?? []).filter((c) => !isElement(c) || !/^w:(lang|rtl|noProof)$/.test(c.name));
  if (rtl) {
    // Arabic letters have a second set of properties; without them they lose bold, slant and size.
    for (const [name, twin] of [['w:b', 'w:bCs'], ['w:i', 'w:iCs'], ['w:sz', 'w:szCs']]) {
      const at = children.findIndex((c) => isElement(c, name));
      if (at < 0) continue;
      const own = children[at] as Element;
      children = children.filter((c) => !isElement(c, twin));
      children.splice(children.indexOf(own) + 1, 0, make(twin, [], own.head));
    }
    children = insertBefore(children, make('w:rtl'), AFTER_RTL);
  }
  return children.length ? make('w:rPr', children, run?.head ?? '') : null;
}

function rebuild(p: Paragraph, answers: (Piece[] | null)[], rtl: boolean, wasRtl: boolean): void {
  const things: Thing[] = [];
  p.stretches.forEach((s, i) => {
    const pieces = answers[i];
    things.push(...s.starts);
    if (!pieces) things.push(...s.original);
    else {
      for (const piece of pieces) {
        if (piece.atom !== undefined) things.push(s.inline.atoms[piece.atom]);
        else if (piece.text) {
          const look = s.inline.looks[piece.style] ?? s.inline.looks[0];
          things.push({ node: runOf(dressRun(look.run, rtl), [textOf(piece.text)]), around: look.around });
        }
      }
    }
    things.push(...s.ends);
    if (s.after) things.push(s.after);
  });
  let { head } = p;
  if (rtl !== wasRtl) {
    const own = (head[0] as Element | undefined) ?? make('w:pPr');
    const children = rtl ? insertBefore(own.children, make('w:bidi'), AFTER_BIDI) : own.children.filter((c) => !isElement(c, 'w:bidi'));
    head = children.length ? [make('w:pPr', children, own.head)] : [];
  }
  p.element.children = [...head, ...write(things)];
}

/** Tables start at the other side too. */
function turnTables(nodes: Node[], rtl: boolean): void {
  for (const n of nodes) {
    if (typeof n === 'string') continue;
    if (n.name === 'w:tblPr') {
      n.children = n.children.filter((c) => !isElement(c, 'w:bidiVisual'));
      if (rtl) {
        const at = n.children.findIndex((c) => isElement(c) && !/^w:(tblStyle|tblpPr|tblOverlap)$/.test(c.name));
        n.children.splice(at < 0 ? n.children.length : at, 0, make('w:bidiVisual'));
      }
    } else turnTables(n.children, rtl);
  }
}

interface Part {
  name: string;
  tree: Node[];
  paragraphs: Paragraph[];
}

function open(bytes: Uint8Array): { zip: Zip; parts: Part[] } {
  const zip = new Zip(bytes);
  // The text first, then the headers: the sample and the first texts are what the reader sees.
  const names = zip.names.filter((n) => PARTS.test(n)).sort((a, b) => Number(!a.includes('document')) - Number(!b.includes('document')));
  if (!names.some((n) => n.includes('document'))) throw new DocumentError('doc-type', 'no document');
  const parts = names.map((name) => {
    const tree = parseXml(zip.read(name) ?? '');
    const paragraphs: Paragraph[] = [];
    collect(tree, paragraphs);
    return { name, tree, paragraphs };
  });
  return { zip, parts };
}

const plain = (s: Stretch): string => (s.segment ? s.segment.pieces.map((p) => (p.atom === undefined ? p.text : ' ')).join('') : '');

export function inspectDocx(bytes: Uint8Array): DocumentInfo {
  const { zip, parts } = open(bytes);
  let characters = 0;
  let sample = '';
  for (const part of parts) for (const p of part.paragraphs) {
    const text = p.stretches.map(plain).join(' ').trim();
    characters += text.length;
    if (text && sample.length < SAMPLE_CHARS) sample += `${sample ? '\n' : ''}${text}`;
  }
  const told = Number(/<Pages>(\d+)<\/Pages>/.exec(zip.names.includes('docProps/app.xml') ? zip.read('docProps/app.xml') ?? '' : '')?.[1]);
  return { kind: 'docx', pages: told || Math.max(1, Math.round(characters / 2500)), characters, textFound: characters > 0, sample: sample.slice(0, SAMPLE_CHARS) };
}

export async function translateDocx(bytes: Uint8Array, options: TranslateOptions): Promise<{ bytes: Uint8Array; warnings: string[] }> {
  const { zip, parts } = open(bytes);
  const { signal, onProgress, to } = options;
  await breathe();
  checkCancelled(signal);
  const translations = new Translations(options);
  const jobs = parts.flatMap((part) => part.paragraphs.flatMap((p) => p.stretches.map((s, i) => ({ p, i, segment: s.segment })))).filter((j): j is { p: Paragraph; i: number; segment: Segment } => j.segment !== null);
  if (!jobs.length) throw new DocumentError('doc-no-text', 'empty');
  const answers = await translations.run(jobs.map((j) => j.segment), (share) => onProgress?.(share * 95, 100));
  checkCancelled(signal);
  const of = new Map<Paragraph, (Piece[] | null)[]>();
  jobs.forEach(({ p, i }, k) => {
    const list = of.get(p) ?? p.stretches.map(() => null);
    list[i] = answers[k];
    of.set(p, list);
  });
  const rtl = isRtl(to);
  for (const part of parts) {
    for (const p of part.paragraphs) {
      const wasRtl = child(p.head[0] as Element | undefined, 'w:bidi') !== undefined;
      const list = of.get(p);
      if (list || (rtl !== wasRtl && worthTranslating(p.stretches.map(plain).join(' ')))) rebuild(p, list ?? p.stretches.map(() => null), rtl, wasRtl);
    }
    turnTables(part.tree, rtl);
    zip.write(part.name, writeXml(part.tree));
    await breathe();
    checkCancelled(signal);
  }
  const styles = zip.read('word/styles.xml');
  const region = REGION[to.slice(0, 2)] ?? to;
  const attributeName = rtl ? 'w:bidi' : /^(zh|ja|ko)/.test(to) ? 'w:eastAsia' : 'w:val';
  if (styles) {
    zip.write('word/styles.xml', styles.replace(/<w:docDefaults>[\s\S]*?<\/w:docDefaults>/, (all) => all.replace(/<w:lang\b[^>]*>/, (tag) =>
      tag.includes(`${attributeName}="`) ? tag.replace(new RegExp(`${attributeName}="[^"]*"`), `${attributeName}="${region}"`) : tag.replace('<w:lang', `<w:lang ${attributeName}="${region}"`))));
  }
  onProgress?.(100, 100);
  return { bytes: zip.save(), warnings: translations.kept ? [WARNINGS.kept] : [] };
}
