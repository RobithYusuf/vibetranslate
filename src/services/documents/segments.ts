import {
  MAX_BATCH_CHARS, MAX_BATCH_TEXTS, MAX_TEXT_CHARS, DocumentError, checkCancelled, worthTranslating,
  type TranslateOptions,
} from './types.ts';

/**
 * One paragraph on its way to the translator and back. Every format makes these, so batching,
 * tags and repairs are written once.
 */
export interface Piece {
  text: string;
  /** 0 is the look of most of the paragraph; other numbers are looks the caller knows. */
  style: number;
  /** Something that must come back unchanged and exactly once (a formula, a picture, a footnote
   *  mark). `text` is then only what the translator sees in its place. */
  atom?: number;
  /** The atom touches the word before it (a footnote mark), so no space is put there. */
  glued?: boolean;
  /** The same for the word behind it. */
  open?: boolean;
  /** These may not change places with each other (the beginning and the end of a field). */
  inOrder?: boolean;
}

export interface Segment {
  pieces: Piece[];
  /** How a look is told to the translator; anything not named here becomes a `<span>`. */
  marks?: Record<number, 'b' | 'i'>;
}

interface Job {
  source: Piece[];
  text: string;
  /** Number in the tag → what it stands for. */
  spans: Map<number, { style: number; atom?: number }>;
  bold: number;
  italic: number;
  result: Piece[] | null;
  /** Came back without damage. */
  sound: boolean;
}

export const escape = (s: string): string => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const NAMED: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: '\u00a0' };
export const unescape = (s: string): string =>
  s.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (all, name: string) => {
    if (name[0] !== '#') return NAMED[name.toLowerCase()] ?? all;
    const code = /^#x/i.test(name) ? parseInt(name.slice(2), 16) : Number(name.slice(1));
    return code > 0 && code < 0x110000 ? String.fromCodePoint(code) : '';
  });

function encode(pieces: Piece[], marks: Record<number, 'b' | 'i'>, html: boolean): Job {
  const job: Job = { source: pieces, text: '', spans: new Map(), bold: -1, italic: -1, result: null, sound: false };
  const numbers = new Map<string, number>();
  let text = '';
  for (const p of pieces) {
    if (!html || (p.style === 0 && p.atom === undefined)) {
      text += html ? escape(p.text) : p.text;
      continue;
    }
    if (p.atom === undefined && marks[p.style] === 'b' && (job.bold < 0 || job.bold === p.style)) {
      job.bold = p.style;
      text += `<b>${escape(p.text)}</b>`;
    } else if (p.atom === undefined && marks[p.style] === 'i' && (job.italic < 0 || job.italic === p.style)) {
      job.italic = p.style;
      text += `<i>${escape(p.text)}</i>`;
    } else {
      const key = p.atom === undefined ? `s${p.style}` : `a${p.atom}`;
      const no = numbers.get(key) ?? numbers.size + 1;
      numbers.set(key, no);
      job.spans.set(no, { style: p.style, atom: p.atom });
      text += `<span id="${no}">${escape(p.text)}</span>`;
    }
  }
  job.text = text;
  return job;
}

const WORD = /[\p{L}\p{N}]/u;

/**
 * A look for two words that came back around half the sentence (small models do that, most of all
 * in Chinese and Japanese) would paint all of it blue or bold: that text gets the usual look.
 */
function withoutWideLooks(source: Piece[], pieces: Piece[], grown: number): Piece[] {
  const sizes = (list: Piece[]) => {
    const n = new Map<number, number>();
    for (const p of list) if (p.atom === undefined) n.set(p.style, (n.get(p.style) ?? 0) + p.text.trim().length);
    return n;
  };
  const was = sizes(source);
  const wide = new Set([...sizes(pieces)].filter(([style, n]) => style && n > 12 && n > (was.get(style) ?? 0) * Math.max(0.4, grown) * 2.5).map(([style]) => style));
  if (!wide.size) return pieces;
  const out: Piece[] = [];
  for (const p of pieces) {
    const piece = p.atom === undefined && wide.has(p.style) ? { ...p, style: 0 } : p;
    const last = out[out.length - 1];
    if (last && last.atom === undefined && piece.atom === undefined && last.style === piece.style) out[out.length - 1] = { ...last, text: last.text + piece.text };
    else out.push(piece);
  }
  return out;
}

/** Reads the answer of the translator; false when an atom is missing or there twice. */
function decode(job: Job, answer: string, html: boolean): boolean {
  const pieces: Piece[] = [];
  const atoms = new Map<number, Piece>();
  for (const p of job.source) if (p.atom !== undefined) atoms.set(p.atom, p);
  const wanted = atoms.size;
  const add = (text: string, style: number) => {
    if (!text) return;
    const last = pieces[pieces.length - 1];
    if (last && last.atom === undefined && last.style === style) last.text += text;
    else pieces.push({ text, style });
  };
  const addAtom = (atom: number): boolean => {
    const p = atoms.get(atom);
    if (!p) return false;
    atoms.delete(atom);
    pieces.push({ ...p });
    return true;
  };
  if (html) {
    const tag = /<(\/?)([a-z][a-z0-9]*)\b([^<>]*)>/gi;
    let style = 0;
    let inAtom = false;
    let at = 0;
    for (let m = tag.exec(answer); ; m = tag.exec(answer)) {
      const text = unescape(answer.slice(at, m ? m.index : undefined));
      // What stands inside an atom is only its stand-in: the original goes there.
      if (!inAtom) add(text, style);
      if (!m) break;
      at = m.index + m[0].length;
      const name = m[2].toLowerCase();
      if (m[1]) {
        style = 0;
        inAtom = false;
      } else if (name === 'b' && job.bold >= 0) style = job.bold;
      else if (name === 'i' && job.italic >= 0) style = job.italic;
      else if (name === 'span') {
        const span = job.spans.get(Number(/id\s*=\s*["']?(\d+)/.exec(m[3])?.[1]));
        if (span?.atom !== undefined) {
          // Some models put the stand-in beside its tag instead of inside.
          const word = atoms.get(span.atom)?.text;
          const last = pieces[pieces.length - 1];
          const empty = answer.startsWith('</', at);
          if (word && empty && last?.atom === undefined && last?.text.trimEnd().endsWith(word)) {
            last.text = last.text.trimEnd().slice(0, -word.length);
          }
          addAtom(span.atom);
          inAtom = !/\/\s*$/.test(m[3]);
          if (word && empty) {
            const close = answer.indexOf('>', at) + 1;
            const rest = answer.slice(close);
            if (rest.trimStart().startsWith(word) && !WORD.test(rest.trimStart()[word.length] ?? '')) {
              at = close + rest.length - rest.trimStart().length + word.length;
              tag.lastIndex = at;
              inAtom = false;
            }
          }
        } else if (span) style = span.style;
      }
    }
    // A stand-in that came back a second time, somewhere in the text.
    for (const word of new Set(job.source.map((p) => (p.atom === undefined ? '' : p.text)).filter((t) => /^[A-Z]{1,4}$/.test(t)))) {
      const stray = new RegExp(`(^|[^\\p{L}\\p{N}])${word}(?![\\p{L}\\p{N}])`, 'gu');
      if (job.source.some((p) => p.atom === undefined && stray.test(p.text))) continue;
      for (const p of pieces) if (p.atom === undefined && p.text.includes(word)) p.text = p.text.replace(stray, '$1').replace(/ {2,}/g, ' ').replace(/ +([,.;:)])/g, '$1');
    }
  } else {
    let rest = answer;
    for (const p of job.source) {
      if (p.atom === undefined) continue;
      const at = p.text ? rest.indexOf(p.text) : -1;
      if (at < 0) return false;
      add(rest.slice(0, at), 0);
      addAtom(p.atom);
      rest = rest.slice(at + p.text.length);
    }
    add(rest, 0);
  }
  if (atoms.size > 0) return false;
  const order = (list: Piece[]) => list.filter((p) => p.inOrder).map((p) => p.atom).join();
  if (order(pieces) !== order(job.source)) return false;
  // Translators like to lose the space beside a tag.
  for (let i = 1; i < pieces.length; i++) {
    const a = pieces[i - 1];
    const b = pieces[i];
    const before = a.atom !== undefined ? 'x' : a.text.slice(-1);
    const after = b.atom !== undefined ? 'x' : b.text[0] ?? '';
    if (b.glued && a.atom === undefined) a.text = a.text.replace(/\s+$/, '');
    else if (a.open && b.atom === undefined) b.text = b.text.replace(/^\s+/, '');
    else if (WORD.test(before) && WORD.test(after) && !/[\u3000-\u9fff]/.test(before + after)) {
      if (b.atom === undefined) b.text = ` ${b.text}`;
      else if (a.atom === undefined) a.text += ' ';
      else pieces.splice(i, 0, { text: ' ', style: 0 });
    }
  }
  // "$ 10" may not be cut at the end of a line.
  for (const p of pieces) if (p.atom === undefined) p.text = p.text.replace(/([$€£¥₩₽])\s+(?=\d)/g, '$1\u00a0');
  const plain = (list: Piece[]) => list.reduce((s, p) => s + (p.atom === undefined ? p.text : ''), '').trim();
  const before = plain(job.source).length;
  const after = plain(pieces).length;
  // Small translation models sometimes repeat one word for ever.
  if ((after === 0 && before > 0) || after > before * 5 + 80) return false;
  job.result = withoutWideLooks(job.source, pieces, after / Math.max(1, before));
  return wanted === 0 || atoms.size === 0;
}

/** Cuts a paragraph that is too long for one call, behind a sentence when there is one. */
function split(pieces: Piece[], max: number): Piece[][] {
  const parts: Piece[][] = [];
  let part: Piece[] = [];
  let length = 0;
  for (const piece of pieces) {
    let p = piece;
    while (p.atom === undefined && length + p.text.length > max) {
      const room = Math.max(1, max - length);
      const head = p.text.slice(0, room);
      let cut = 0;
      for (const m of head.matchAll(/[.!?…]["')\]]*\s+|[。！？]/g)) cut = m.index + m[0].length;
      if (!cut && part.length === 0) cut = head.lastIndexOf(' ') + 1 || room;
      if (cut) part.push({ ...p, text: p.text.slice(0, cut) });
      if (part.length) parts.push(part);
      part = [];
      length = 0;
      p = { ...p, text: p.text.slice(cut) };
    }
    if (p.text || p.atom !== undefined) part.push(p);
    length += p.text.length;
  }
  if (part.length) parts.push(part);
  return parts;
}

/**
 * Sends paragraphs to the translator in good portions. One of these lives as long as the document:
 * a line that comes back on every page is translated once.
 */
export class Translations {
  /** Paragraphs that had to stay as they were. */
  kept = 0;
  private readonly known = new Map<string, string>();
  private readonly options: TranslateOptions;

  constructor(options: TranslateOptions) {
    this.options = options;
  }

  /** For each segment the new pieces, or null when it has to stay as it is. */
  async run(segments: Segment[], onPart?: (share: number) => void): Promise<(Piece[] | null)[]> {
    const { markup = 'html', maxTextChars = MAX_TEXT_CHARS } = this.options;
    const html = markup === 'html';
    const jobs = segments.map(({ pieces, marks = {} }) => split(pieces, maxTextChars).map((part) => encode(part, marks, html)));
    const all = ([] as Job[]).concat(...jobs);
    await this.ask(all, onPart);
    for (const job of all) job.sound = decode(job, this.known.get(job.text.trim()) ?? '', html);

    // An atom was lost: the text between the atoms goes alone, so that nothing can be lost.
    const broken = all.filter((j) => !j.sound && j.source.some((p) => p.atom !== undefined));
    const mended = broken.map((job) => {
      const runs: (Job | Piece)[] = [];
      let run: Piece[] = [];
      const flush = () => {
        if (run.length) runs.push(encode([{ text: run.map((p) => p.text).join(''), style: 0 }], {}, html));
        run = [];
      };
      for (const p of job.source) {
        if (p.atom === undefined) run.push(p);
        else {
          flush();
          runs.push(p);
        }
      }
      flush();
      return { job, runs };
    });
    const again = ([] as Job[]).concat(...mended.map((m) => m.runs.filter((r): r is Job => 'source' in r)));
    await this.ask(again);
    for (const { job, runs } of mended) {
      job.result = ([] as Piece[]).concat(...runs.map((r): Piece[] => {
        if (!('source' in r)) return [r];
        const text = r.source[0].text;
        const answer = this.known.get(r.text.trim());
        if (!answer || !worthTranslating(text)) return r.source;
        // The translator trims; the spaces to the neighbours belong to the text.
        const inner = (html ? unescape(answer.replace(/<[^<>]*>/g, '')) : answer).trim();
        return [{ text: `${/^\s*/.exec(text)?.[0] ?? ''}${inner}${/\s*$/.exec(text)?.[0] ?? ''}`, style: 0 }];
      }));
    }
    return jobs.map((parts) => {
      if (parts.some((j) => !j.result)) {
        this.kept++;
        return null;
      }
      const out: Piece[] = [];
      parts.forEach((job, i) => {
        if (i > 0 && out.length && !/[\u3000-\u9fff]$/.test(out[out.length - 1].text)) out.push({ text: ' ', style: 0 });
        out.push(...(job.result as Piece[]));
      });
      // The translator trims; the spaces at both ends belong to the document.
      const source = ([] as Piece[]).concat(...parts.map((j) => j.source));
      const [first, last] = [source[0], source[source.length - 1]];
      if (!first || !out.length) return out;
      if (first.atom === undefined && out[0]?.atom === undefined) out[0].text = (/^\s*/.exec(first.text)?.[0] ?? '') + out[0].text.trimStart();
      const end = out[out.length - 1];
      if (last.atom === undefined && end.atom === undefined) end.text = end.text.trimEnd() + (/\s*$/.exec(last.text)?.[0] ?? '');
      return out;
    });
  }

  private async ask(jobs: Job[], onPart?: (share: number) => void): Promise<void> {
    const { translate, signal, maxBatchChars = MAX_BATCH_CHARS, maxBatchTexts = MAX_BATCH_TEXTS } = this.options;
    const open = [...new Set(jobs.map((j) => j.text.trim()))].filter((t) => {
      if (this.known.has(t)) return false;
      if (worthTranslating(this.options.markup === 'none' ? t : unescape(t.replace(/<[^<>]*>/g, ' ')))) return true;
      this.known.set(t, t);
      return false;
    });
    for (let i = 0; i < open.length; ) {
      checkCancelled(signal);
      const batch: string[] = [];
      let length = 0;
      while (i < open.length && batch.length < maxBatchTexts && (batch.length === 0 || length + open[i].length <= maxBatchChars)) {
        length += open[i].length;
        batch.push(open[i++]);
      }
      let answers: string[];
      try {
        answers = await translate(batch);
      } catch (e) {
        checkCancelled(signal);
        throw e instanceof DocumentError ? e : new DocumentError('doc-translate', e instanceof Error ? e.message : String(e));
      }
      if (!Array.isArray(answers) || answers.length !== batch.length) {
        throw new DocumentError('doc-translate', `${answers?.length ?? 0} of ${batch.length} texts`);
      }
      batch.forEach((text, k) => this.known.set(text, String(answers[k] ?? '').trim()));
      onPart?.(i / open.length);
    }
  }
}
