import {
  ParseSpeeds, PDFArray, PDFDict, PDFDocument, PDFHexString, PDFName, PDFNumber, PDFRawStream, PDFRef, PDFStream,
  type PDFObject, type PDFPage,
} from '@cantoo/pdf-lib';
import { zlibSync } from 'fflate';
import { inflate, join } from '../bytes.ts';
import { Translations, type Segment } from '../segments.ts';
import {
  DocumentError, LIMITS, SAMPLE_CHARS, WARNINGS, breathe, checkCancelled, isRtl, worthTranslating,
  type DocumentFile, type DocumentInfo, type TranslateOptions, type TranslatedDocument,
} from '../types.ts';
import { joinLetters } from './arabic.ts';
import { IDENTITY, readContent, times, writeContent, type Box, type Content, type Matrix } from './content.ts';
import { bundledFont } from './fontFiles.ts';
import { layOut, twins, type Frame, type Link } from './layout.ts';
import { arrayOf, dictOf, nameOf, numbers, streamOf, textOf, unpack } from './objects.ts';
import { Vocabulary, toParagraph, type Look, type Paragraph } from './paragraph.ts';
import { SourceFont } from './sourceFont.ts';
import { TargetFonts } from './targetFonts.ts';
import { Composition, SMALL, type Fit } from './typeset.ts';

/**
 * Translates a PDF by changing its drawing commands: the text commands of a paragraph go, the
 * translation is written in the same place, and everything else (pictures, lines, colours,
 * formulas, form fields) stays byte for byte. No page is drawn, and nothing in the file is run.
 */

/** A page, or a form that is drawn on pages: something with drawing commands of its own. */
interface Sheet {
  content: Content;
  resources: PDFDict | undefined;
  /** Writes the changed commands back. */
  store: (bytes: Uint8Array) => void;
  frames: Frame[];
  paragraphs: Paragraph[];
  links: { box: Link; annotation: PDFDict }[];
  toPage: Matrix;
}

const PAGES_AT_ONCE = 6;

/**
 * pdf-lib unpacks the packed parts of the file while it opens it, without a limit. They are
 * unpacked here first, with one.
 */
function refuseBombs(bytes: Uint8Array): void {
  const is = (at: number, word: string) => {
    for (let i = 0; i < word.length; i++) if (bytes[at + i] !== word.charCodeAt(i)) return false;
    return true;
  };
  let total = 0;
  for (let at = bytes.indexOf(47); at >= 0; at = bytes.indexOf(47, at + 1)) {
    if (!is(at, '/ObjStm') && !is(at, '/XRef')) continue;
    let from = at;
    while (from < at + 2000 && !is(from, 'stream')) from++;
    if (from >= at + 2000) continue;
    from += 6;
    while (bytes[from] === 13 || bytes[from] === 10) from++;
    if ((bytes[from] & 15) !== 8) continue; // not packed, or encrypted
    try {
      // Whatever follows the stream does not matter to the unpacker.
      total += inflate(bytes.subarray(from), LIMITS.partBytes).length;
    } catch (e) {
      if (e instanceof DocumentError && e.code === 'doc-too-big') throw e;
    }
    if (total > LIMITS.zipBytes) throw new DocumentError('doc-too-big', 'unpacked');
  }
}

async function open(file: DocumentFile, password = ''): Promise<PDFDocument> {
  if (file.bytes.length > LIMITS.fileBytes) throw new DocumentError('doc-too-big');
  refuseBombs(file.bytes);
  let doc: PDFDocument;
  try {
    doc = await PDFDocument.load(file.bytes, { updateMetadata: false, password, parseSpeed: ParseSpeeds.Fast });
  } catch (e) {
    const why = e instanceof Error ? e.message : String(e);
    throw new DocumentError(/password|encrypt/i.test(why) ? 'doc-password' : 'doc-damaged', why);
  }
  let pages = 0;
  try {
    pages = doc.getPageCount();
  } catch (e) {
    throw new DocumentError('doc-damaged', e instanceof Error ? e.message : 'pages');
  }
  if (!pages) throw new DocumentError('doc-damaged', 'no pages');
  if (pages > LIMITS.pages) throw new DocumentError('doc-too-big', 'pages');
  return doc;
}

class Reader {
  readonly doc: PDFDocument;
  private readonly fonts = new Map<PDFDict, SourceFont | null>();
  /** Forms that are read already: a letterhead that is on every page is one form. */
  private readonly forms = new Set<PDFObject>();

  constructor(doc: PDFDocument) {
    this.doc = doc;
  }

  private font(dict: PDFDict | undefined): SourceFont | null {
    if (!dict) return null;
    let font = this.fonts.get(dict);
    if (font === undefined) {
      try {
        font = new SourceFont(dict);
      } catch (e) {
        if (e instanceof DocumentError && e.code === 'doc-too-big') throw e;
        font = null;
      }
      this.fonts.set(dict, font);
    }
    return font;
  }

  private read(bytes: Uint8Array, resources: PDFDict | undefined): Content {
    const fonts = dictOf(resources, 'Font');
    const objects = dictOf(resources, 'XObject');
    const states = dictOf(resources, 'ExtGState');
    return readContent(bytes, {
      font: (key) => this.font(dictOf(fonts, key)),
      object: (key) => nameOf(streamOf(objects, key)?.dict, 'Subtype'),
      transparent: (key) => {
        const state = dictOf(states, key);
        return state !== undefined && (state.has(PDFName.of('ca')) || state.has(PDFName.of('BM')) || state.has(PDFName.of('SMask')));
      },
    });
  }

  /** The page and all forms on it that were not read yet. */
  sheets(page: PDFPage): Sheet[] {
    const { node } = page;
    const { context } = this.doc;
    const resources = node.Resources();
    const parts: Uint8Array[] = [];
    const contents = node.Contents();
    const streams = contents instanceof PDFArray ? Array.from({ length: contents.size() }, (_, i) => contents.lookup(i)) : [contents];
    let size = 0;
    for (const s of streams) {
      if (!(s instanceof PDFRawStream)) continue;
      const bytes = unpack(s);
      size += bytes.length;
      if (size > LIMITS.partBytes) throw new DocumentError('doc-too-big', 'page');
      parts.push(bytes, new Uint8Array([10]));
    }
    const crop = page.getCropBox();
    const box: Box = { x0: crop.x, y0: crop.y, x1: crop.x + crop.width, y1: crop.y + crop.height };
    const links: PDFDict[] = [];
    const notes = node.Annots();
    for (let i = 0; notes && i < Math.min(notes.size(), 5000); i++) {
      const note = dictOf(notes, i);
      if (note && nameOf(note, 'Subtype') === 'Link') links.push(note);
    }
    const out: Sheet[] = [];
    const add = (bytes: Uint8Array, own: PDFDict | undefined, area: Box, toPage: Matrix, store: Sheet['store'], depth: number) => {
      const content = this.read(bytes, own);
      const back = inverse(toPage);
      const near = links.flatMap((annotation, no) => {
        const r = numbers(arrayOf(annotation, 'Rect'));
        if (r.length < 4 || !back) return [];
        return [{ annotation, box: { no, ...moveBox({ x0: Math.min(r[0], r[2]), y0: Math.min(r[1], r[3]), x1: Math.max(r[0], r[2]), y1: Math.max(r[1], r[3]) }, back) } }];
      });
      out.push({ content, resources: own, store, links: near, toPage, paragraphs: [], frames: layOut(content, area, near.map((l) => l.box)) });
      if (depth >= LIMITS.nesting) return;
      for (const { key, at } of content.forms) {
        const objects = dictOf(own, 'XObject');
        const form = streamOf(objects, key);
        const ref = objects?.get(PDFName.of(key));
        if (!form || !(ref instanceof PDFRef) || this.forms.has(form)) continue;
        this.forms.add(form);
        const m = numbers(arrayOf(form.dict, 'Matrix'));
        const b = numbers(arrayOf(form.dict, 'BBox'));
        const inside = times((m.length === 6 ? m : IDENTITY) as Matrix, at);
        const limits = b.length === 4 ? { x0: Math.min(b[0], b[2]), y0: Math.min(b[1], b[3]), x1: Math.max(b[0], b[2]), y1: Math.max(b[1], b[3]) } : area;
        let ownResources = dictOf(form.dict, 'Resources');
        if (!ownResources && own) {
          // It borrows from its page; its new fonts need a place of their own.
          ownResources = own;
        }
        add(unpack(form), ownResources, limits, times(inside, toPage), (changed) => {
          const dict = form.dict.clone(context);
          for (const k of ['Filter', 'DecodeParms', 'DL']) dict.delete(PDFName.of(k));
          dict.set(PDFName.of('Filter'), PDFName.of('FlateDecode'));
          context.assign(ref, PDFRawStream.of(dict, zlibSync(changed)));
        }, depth + 1);
      }
    };
    add(join(parts), resources, box, IDENTITY, (changed) => {
      const stream = PDFRawStream.of(context.obj({ Filter: 'FlateDecode' }), zlibSync(changed));
      node.set(PDFName.of('Contents'), context.register(stream));
    }, 0);
    return out;
  }
}

function inverse(m: Matrix): Matrix | null {
  const d = m[0] * m[3] - m[1] * m[2];
  if (Math.abs(d) < 1e-9) return null;
  return [m[3] / d, -m[1] / d, -m[2] / d, m[0] / d, (m[2] * m[5] - m[3] * m[4]) / d, (m[1] * m[4] - m[0] * m[5]) / d];
}
function moveBox(b: Box, m: Matrix): Box {
  const xs = [b.x0, b.x1].flatMap((x) => [b.y0, b.y1].map((y) => m[0] * x + m[2] * y + m[4]));
  const ys = [b.x0, b.x1].flatMap((x) => [b.y0, b.y1].map((y) => m[1] * x + m[3] * y + m[5]));
  return { x0: Math.min(...xs), y0: Math.min(...ys), x1: Math.max(...xs), y1: Math.max(...ys) };
}

/** How much of the text is written like on a typewriter: then that is the text, not code. */
function typewritten(sheets: Sheet[]): boolean {
  let mono = 0;
  let all = 0;
  for (const s of sheets) for (const op of s.content.ops) {
    all += op.items.length;
    if (op.font.family === 'mono') mono += op.items.length;
  }
  return mono > all * 0.6;
}

const lettersOf = (sheets: Sheet[]): number => sheets.reduce((n, s) => n + s.frames.reduce((k, f) => k + f.lines.reduce((c, l) => c + l.marks.length, 0), 0), 0);
const isScan = (sheets: Sheet[], page: PDFPage): boolean => {
  const { width, height } = page.getSize();
  return lettersOf(sheets) < 20 && sheets.some((s) => s.content.shapes.some((p) => {
    const b = moveBox(p, s.toPage);
    return p.kind === 'image' && (b.x1 - b.x0) * (b.y1 - b.y0) > width * height * 0.5;
  }));
};

export async function inspectPdf(file: DocumentFile, password?: string): Promise<DocumentInfo> {
  const doc = await open(file, password);
  const pages = doc.getPages();
  const reader = new Reader(doc);
  // Enough pages to know, spread over the whole document.
  const step = Math.max(1, Math.floor(pages.length / 40));
  let characters = 0;
  let looked = 0;
  // Real paragraphs tell the language better than headers, tables and page numbers.
  let body = '';
  let rest = '';
  const vocabulary = new Vocabulary();
  for (let i = 0; i < pages.length; i += step) {
    if (looked % 5 === 4) await breathe();
    looked++;
    try {
      for (const s of reader.sheets(pages[i])) {
        for (const f of s.frames) for (const b of f.blocks) {
          const p = toParagraph(b, vocabulary, true);
          if (!p) continue;
          const text = p.segment.pieces.map((x) => (x.atom === undefined ? x.text : ' ')).join('').replace(/\s+/g, ' ').trim();
          characters += text.length;
          if (b.lines.length > 2 && text.length > 80) {
            if (body.length < SAMPLE_CHARS) body += `${text}\n`;
          } else if (rest.length < SAMPLE_CHARS) rest += `${text}\n`;
        }
      }
    } catch (e) {
      if (e instanceof DocumentError && e.code === 'doc-too-big') throw e;
    }
  }
  characters = Math.round((characters / looked) * pages.length);
  return { kind: 'pdf', pages: pages.length, characters, textFound: characters > 0, sample: (body.length > 200 ? body : body + rest).slice(0, SAMPLE_CHARS).trim() };
}

export async function translatePdf(file: DocumentFile, options: TranslateOptions): Promise<TranslatedDocument> {
  const { to, signal, onProgress } = options;
  const doc = await open(file, options.password);
  checkCancelled(signal);
  const pages = doc.getPages();
  const reader = new Reader(doc);
  const translations = new Translations(options);
  const load = options.fonts ?? bundledFont;
  const fonts = new TargetFonts(doc.context, load, to);
  const bidi = isRtl(to) ? (await import('bidi-js')).default() : null;
  const vocabulary = new Vocabulary();
  const warnings = new Set<string>();
  const total = pages.length * 100;
  let scans = 0;
  let found = 0;
  let small = 0;
  let unreadable = 0;
  let readable = 0;

  for (let first = 0; first < pages.length; first += PAGES_AT_ONCE) {
    const some = pages.slice(first, first + PAGES_AT_ONCE);
    const sheets: Sheet[] = [];
    for (const page of some) {
      checkCancelled(signal);
      let own: Sheet[];
      try {
        own = reader.sheets(page);
      } catch (e) {
        if (e instanceof DocumentError && e.code === 'doc-too-big') throw e;
        continue; // a damaged page stays as it is
      }
      if (isScan(own, page)) scans++;
      sheets.push(...own);
      await breathe();
    }
    const typed = typewritten(sheets);
    for (const s of sheets) for (const f of s.frames) for (const l of f.lines) vocabulary.add(l.text);
    for (const s of sheets) {
      for (const op of s.content.ops) {
        if (op.font.math || op.mode === 3) continue;
        for (const i of op.items) if (typeof i !== 'number' && !i.letter.blank) i.letter.text ? readable++ : unreadable++;
      }
      for (const f of s.frames) for (const b of f.blocks) {
        const p = toParagraph(b, vocabulary, typed);
        if (p) s.paragraphs.push(p);
      }
    }
    const jobs = sheets.flatMap((sheet) => sheet.paragraphs.map((paragraph) => ({ sheet, paragraph })));
    found += jobs.length;
    const answers = await translations.run(jobs.map((j) => j.paragraph.segment), (share) => onProgress?.((first + some.length * share * 0.9) * 100, total));
    checkCancelled(signal);

    // Every letter's font has to be here before the lines can be measured.
    for (let i = 0; i < jobs.length; i++) {
      const pieces = answers[i];
      const { looks, block } = jobs[i].paragraph;
      if (!pieces) continue;
      const letters = new Map<number, Set<string>>();
      for (const p of pieces) if (p.atom === undefined) {
        const set = letters.get(p.style) ?? new Set([' ']);
        letters.set(p.style, set);
        for (const c of p.text.normalize('NFC')) set.add(c);
        if (bidi) for (const c of await drawnLetters(p.text)) set.add(c);
      }
      let absent = 0;
      let wanted = 0;
      for (const [style, set] of letters) {
        const look = looks[style] ?? looks[0];
        await fonts.prepare(set, look);
        for (const c of set) if (/\p{L}/u.test(c)) wanted++, fonts.face(c, look) || absent++;
      }
      // Better the old words than words with holes.
      if (absent > wanted * 0.2) {
        answers[i] = null;
        continue;
      }
      // Its own letters, to compare the widths of the two fonts.
      const own = new Map<string, Look>();
      for (const l of block.lines) for (const m of l.marks) {
        const { font } = m.g.op;
        if (!font.math && m.g.letter.text.length === 1) own.set(`${font.bold}${font.italic}${m.g.letter.text}`, { ...looks[0], bold: font.bold, italic: font.italic });
      }
      for (const [key, look] of own) await fonts.prepare([key.slice(-1)], look);
    }
    for (const sheet of sheets) {
      const work: { paragraph: Paragraph; composition: Composition; fit: Fit }[] = [];
      jobs.forEach((job, i) => {
        const pieces = answers[i];
        if (job.sheet !== sheet || !pieces) return;
        const composition = new Composition(job.paragraph, pieces, fonts, bidi);
        work.push({ paragraph: job.paragraph, composition, fit: composition.fit() });
      });
      if (!work.length) continue;
      evenOut(work);
      small += write(sheet, work, fonts);
    }
    onProgress?.((first + some.length) * 100, total);
    await breathe();
  }

  if (!found) throw new DocumentError('doc-no-text', scans ? 'scan' : 'empty');
  await translateOutline(doc, translations);
  finish(doc, to);
  fonts.embed();
  sweep(doc);
  if (scans) warnings.add(WARNINGS.scan);
  if (small) warnings.add(WARNINGS.small);
  if (fonts.missing) warnings.add(WARNINGS.letters);
  if (translations.kept) warnings.add(WARNINGS.kept);
  if (unreadable > 50 && unreadable > readable * 0.02) warnings.add(WARNINGS.unreadable);
  if (dictOf(doc.catalog, 'AcroForm') && (arrayOf(dictOf(doc.catalog, 'AcroForm'), 'Fields')?.size() ?? 0) > 0) warnings.add(WARNINGS.form);
  checkCancelled(signal);
  const bytes = await doc.save({ useObjectStreams: true, addDefaultPage: false, updateFieldAppearances: false, objectsPerTick: 500 });
  return { name: file.name, bytes, mime: 'application/pdf', warnings: [...warnings] };
}

async function drawnLetters(text: string): Promise<string[]> {
  return text.split(/\s+/).flatMap((w) => joinLetters(w).map((l) => String.fromCodePoint(l.code))).concat([...'()[]{}<>«»']);
}

/** Paragraphs that had the same size get the same size again, also when only some had to shrink. */
function evenOut(work: { paragraph: Paragraph; composition: Composition; fit: Fit }[]): void {
  const groups = new Map<string, typeof work>();
  for (const w of work) {
    const { block, looks } = w.paragraph;
    // Single lines only among those that begin at the same place: the entries of a list or a legend.
    const place = block.lines.length < 2 ? Math.round(block.u0) : '';
    const key = `${place}|${Math.round(block.size * 2)}|${looks[0].bold}|${looks[0].family}|${block.frame.angle}`;
    groups.set(key, [...(groups.get(key) ?? []), w]);
  }
  for (const group of groups.values()) {
    if (group.length < 2) continue;
    const scales = group.map((w) => w.fit.scale).sort((a, b) => a - b);
    const cap = Math.max(0.85, scales[Math.floor(scales.length / 4)]);
    for (const w of group) if (w.fit.scale > cap + 0.001) w.fit = w.composition.fit(cap);
  }
}

/** Takes the old letters out and puts the new ones in; how many paragraphs got very small. */
function write(sheet: Sheet, work: { paragraph: Paragraph; composition: Composition; fit: Fit }[], fonts: TargetFonts): number {
  let small = 0;
  let added = '';
  const moved = new Map<number, [number, number, number, number][]>();
  for (const { paragraph, composition, fit } of work) {
    const { block, atoms } = paragraph;
    if (fit.scale < SMALL || fit.forced) small++;
    for (const line of block.lines) for (const m of line.marks) {
      m.g.gone = true;
      for (const g of twins(m)) g.gone = true;
    }
    for (const s of block.underlines) s.gone = true;
    for (const a of atoms) for (const s of a.bars) s.gone = true;
    const { commands, links, lines } = composition.draw(fit);
    added += commands;
    for (const l of links) moved.set(l.no, [...(moved.get(l.no) ?? []), l.box]);
    // Longer text covers the first dots of its row, in a table of contents or a form.
    for (const row of block.frame.lines) {
      if (!row.leader) continue;
      for (const l of lines) {
        if (row.v > l.v + l.size * 0.75 || row.v < l.v - l.size * 0.35 || row.u0 > l.u1 + l.size * 0.25 || row.u1 < l.u0) continue;
        for (const m of row.marks) if (m.u < l.u1 + l.size * 0.25 && m.end > l.u0) m.g.gone = true;
      }
    }
  }
  const resources = sheet.resources as PDFDict;
  let own = dictOf(resources, 'Font');
  if (!own) {
    own = resources.context.obj({});
    resources.set(PDFName.of('Font'), own);
  }
  for (const [key, ref] of fonts.references()) own.set(PDFName.of(key), ref);
  sheet.store(writeContent(sheet.content, added));

  // The places that can be clicked go with their words.
  const { context } = resources;
  for (const { box, annotation } of sheet.links) {
    const boxes = moved.get(box.no)?.map(([x0, y0, x1, y1]) => moveBox({ x0, y0, x1, y1 }, sheet.toPage));
    if (!boxes?.length) continue;
    const all = { x0: Math.min(...boxes.map((b) => b.x0)), y0: Math.min(...boxes.map((b) => b.y0)), x1: Math.max(...boxes.map((b) => b.x1)), y1: Math.max(...boxes.map((b) => b.y1)) };
    annotation.set(PDFName.of('Rect'), context.obj([all.x0, all.y0, all.x1, all.y1]));
    if (boxes.length > 1) annotation.set(PDFName.of('QuadPoints'), context.obj(boxes.flatMap((b) => [b.x0, b.y1, b.x1, b.y1, b.x0, b.y0, b.x1, b.y0])));
    else annotation.delete(PDFName.of('QuadPoints'));
  }
  return small;
}

/** The bookmarks beside the pages. */
async function translateOutline(doc: PDFDocument, translations: Translations): Promise<void> {
  const items: PDFDict[] = [];
  const seen = new Set<PDFDict>();
  const queue = [dictOf(dictOf(doc.catalog, 'Outlines'), 'First')];
  while (queue.length && items.length < 5000) {
    const item = queue.shift();
    if (!item || seen.has(item)) continue;
    seen.add(item);
    items.push(item);
    queue.push(dictOf(item, 'First'), dictOf(item, 'Next'));
  }
  const titles = items.map((i) => textOf(i, 'Title'));
  const segments: Segment[] = [];
  const which: number[] = [];
  const heads: string[] = [];
  titles.forEach((t, i) => {
    const head = /^\s*(?:[\dA-Z]{1,3}(?:\.\d+)*[.)]?\s+)?/.exec(t)?.[0] ?? '';
    if (!worthTranslating(t.slice(head.length))) return;
    which.push(i);
    heads.push(head);
    segments.push({ pieces: [{ text: t.slice(head.length), style: 0 }] });
  });
  const answers = await translations.run(segments);
  answers.forEach((pieces, k) => {
    if (pieces) items[which[k]].set(PDFName.of('Title'), PDFHexString.fromText(heads[k] + pieces.map((p) => p.text).join('')));
  });
}

function finish(doc: PDFDocument, to: string): void {
  const { catalog, context } = doc;
  catalog.set(PDFName.of('Lang'), PDFHexString.fromText(to));
  // The tags for screen readers point to text that is gone; without them the new text is read.
  catalog.delete(PDFName.of('StructTreeRoot'));
  catalog.delete(PDFName.of('MarkInfo'));
  // Things a file may ask a reader to do by itself. The translation is a paper, not a program.
  catalog.delete(PDFName.of('OpenAction'));
  catalog.delete(PDFName.of('AA'));
  const names = dictOf(catalog, 'Names');
  names?.delete(PDFName.of('JavaScript'));
  context.trailerInfo.Encrypt = undefined;
}

/** Throws away what nothing points to any more: the old text, and leftovers of earlier versions. */
function sweep(doc: PDFDocument): void {
  const { context } = doc;
  const used = new Set<PDFRef>();
  const open: (PDFObject | undefined)[] = [context.trailerInfo.Root, context.trailerInfo.Info, context.trailerInfo.ID];
  while (open.length) {
    const o = open.pop();
    if (o instanceof PDFRef) {
      if (used.has(o)) continue;
      used.add(o);
      open.push(context.lookup(o));
    } else if (o instanceof PDFDict) open.push(...o.values());
    else if (o instanceof PDFArray) for (let i = 0; i < o.size(); i++) open.push(o.get(i));
    else if (o instanceof PDFStream) open.push(...o.dict.values());
  }
  for (const [ref, object] of context.enumerateIndirectObjects()) {
    if (!used.has(ref) && !(object instanceof PDFNumber)) context.delete(ref);
  }
}
