/**
 * How a translation is laid out on screen. Only for reading: what is copied or pasted is the
 * text itself, untouched.
 *
 * Text comes in many shapes: one endless line from a web page, lines cut at the page's width from
 * a PDF, lists, a table read from a screenshot. Shown as it comes, most of that is hard to read.
 */
export type Block =
  | { kind: 'text'; text: string }
  | { kind: 'heading'; text: string }
  | { kind: 'quote'; text: string }
  | { kind: 'code'; text: string }
  | { kind: 'rule' }
  | { kind: 'list'; items: { mark: string; text: string }[] }
  | { kind: 'table'; rows: string[][] };

/** Longer than this in one piece is a wall of text, and is divided after a sentence. */
const WALL = 420;
/** About what a paragraph holds then. */
const PARAGRAPH = 260;
/** Less than this is no paragraph of its own: it stays with the one before. */
const SCRAP = 90;

const ITEM = /^([-*•‣◦–]|\d{1,3}[.)])\s+(\S.*)$/;
const ENDS_SENTENCE = /[.!?:;…。！？：；]["'”’)\]]*$/;
const NO_SPACES = /[\u3040-\u30ff\u3400-\u9fff]/; // Japanese and Chinese

export function readable(text: string): Block[] {
  // Between ``` and ``` a program stands as it is, line by line.
  return text.split(/^[ \t]*```[^\n]*\n([\s\S]*?)\n?[ \t]*```[ \t]*$/m).flatMap((piece, i): Block[] => {
    if (i % 2) return [{ kind: 'code', text: piece }];
    const titled = /^\s{0,3}#{2,6}\s/m.test(piece) || /^\s*#\s+\S/.test(piece);
    return piece.split(/\n\s*\n/).flatMap((part) => {
      const lines = part.split('\n').map((l) => l.trim()).filter(Boolean);
      if (!lines.length) return [];
      const rows = asTable(lines);
      return rows ? [{ kind: 'table', rows } as Block] : withMarks(lines, titled);
    });
  });
}

/** Headings, quotes and rules of Markdown, a line each. One "#" alone is more often a remark in a program. */
function withMarks(lines: string[], titled: boolean): Block[] {
  const out: Block[] = [];
  let plain: string[] = [];
  const flush = () => { if (plain.length) out.push(...withLists(plain)); plain = []; };
  for (const line of lines) {
    const title = titled ? /^#{1,6}\s+(\S.*?)\s*#*$/.exec(line) : null;
    const quote = /^>\s?(.*)$/.exec(line);
    if (!title && !quote && !/^([-*_])(?:\s*\1){2,}$/.test(line)) { plain.push(line); continue; }
    flush();
    const last = out[out.length - 1];
    if (title) out.push({ kind: 'heading', text: title[1] });
    else if (!quote) out.push({ kind: 'rule' });
    else if (last?.kind === 'quote') last.text += `\n${quote[1]}`;
    else out.push({ kind: 'quote', text: quote[1] });
  }
  flush();
  return out;
}

/**
 * Every line has the same number of cells split by "|" (how a screenshot's table is read, see
 * ocr.rs; a translation may add Markdown's outer pipes and a ---- row, both tolerated).
 */
function asTable(lines: string[]): string[][] | null {
  const rows = lines
    .map((l) => l.replace(/^\|/, '').replace(/\|$/, ''))
    .filter((l) => l && !/^[\s|:-]+$/.test(l))
    .map((l) => l.split('|').map((c) => c.trim()));
  if (rows.length < 2 || rows[0].length < 2 || rows.some((r) => r.length !== rows[0].length)) return null;
  return rows;
}

function withLists(lines: string[]): Block[] {
  // One such line alone is a dash in front of a sentence, or a date ("24. Dezember").
  if (lines.filter((l) => ITEM.test(l)).length < 2) return prose(lines);
  const out: Block[] = [];
  let plain: string[] = [];
  const flush = () => {
    out.push(...prose(plain));
    plain = [];
  };
  for (const line of lines) {
    const m = ITEM.exec(line);
    if (!m) {
      plain.push(line);
      continue;
    }
    flush();
    const last = out[out.length - 1];
    const box = /^\[([ xX])\]\s+(\S.*)$/.exec(m[2]); // something to do, or done
    const item = { mark: box ? (box[1] === ' ' ? '☐' : '☑') : /\d/.test(m[1]) ? m[1] : '•', text: box ? box[2] : m[2] };
    if (last?.kind === 'list') last.items.push(item);
    else out.push({ kind: 'list', items: [item] });
  }
  flush();
  return out;
}

function prose(lines: string[]): Block[] {
  if (!lines.length) return [];
  const whole = cutAtTheEdge(lines) ? [lines.reduce(join)] : lines;
  // Lines this long are paragraphs with only one line break between them; short ones (an address,
  // a poem, the buttons of a dialog) belong together, each on its own line.
  const long = whole.reduce((n, l) => n + l.length, 0) / whole.length >= SCRAP;
  const parts = long ? whole : [whole.join('\n')];
  return parts.flatMap((p) => (p.includes('\n') ? [p] : divide(p))).map((t) => ({ kind: 'text', text: t }));
}

/** Lines that end where the page did, not where a thought does: from a PDF or an old e-mail. */
function cutAtTheEdge(lines: string[]): boolean {
  if (lines.length < 3) return false;
  const full = lines.slice(0, -1);
  const longest = Math.max(...full.map((l) => l.length));
  return longest >= 45 && longest <= 130
    && full.every((l) => l.length >= longest * 0.6)
    && full.filter((l) => ENDS_SENTENCE.test(l)).length <= full.length / 2;
}

function join(a: string, b: string): string {
  return a.endsWith('-') || (NO_SPACES.test(a.slice(-1)) && NO_SPACES.test(b[0])) ? a + b : `${a} ${b}`;
}

function divide(text: string): string[] {
  if (text.length <= WALL) return [text];
  const out: string[] = [];
  let now = '';
  for (const s of sentences(text)) {
    now += s;
    if (now.length >= PARAGRAPH) {
      out.push(now.trim());
      now = '';
    }
  }
  if (now.trim()) {
    if (out.length && now.length < SCRAP) out[out.length - 1] += ` ${now.trim()}`;
    else out.push(now.trim());
  }
  return out;
}

/** A stop that ends no sentence: "Dr. Sari", "No. 5", "e.g. this". */
const SHORTENED = /(^|[\s(])(\p{Lu}\p{L}{0,3}|\p{L}\.\p{L})\.\s*$/u;

/** The sentences of a text, each with the space after it. */
function sentences(text: string): string[] {
  const parts = 'Segmenter' in Intl
    ? [...new Intl.Segmenter(undefined, { granularity: 'sentence' }).segment(text)].map((s) => s.segment)
    : text.match(/[^.!?。！？]+[.!?。！？]+\s*|[^.!?。！？]+$/g) ?? [text];
  return parts.reduce<string[]>((out, s) => {
    const before = out[out.length - 1];
    if (before && (SHORTENED.test(before) || /^\p{Ll}/u.test(s))) out[out.length - 1] += s;
    else out.push(s);
    return out;
  }, []);
}
