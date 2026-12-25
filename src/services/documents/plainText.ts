import type { Segment } from './segments.ts';
import type { TextPart } from './markdown.ts';
import { joinsWithoutSpace, worthTranslating } from './types.ts';

const lengthOf = (text: string): number => [...text].length;

/** New line breaks at a width, between words, or anywhere in Chinese and Japanese. */
export function wrap(text: string, width: number, to: string): string[] {
  const words = joinsWithoutSpace(to) ? text.match(/[\x21-\x7e]+|\s+|[^\x21-\x7e\s][、。，．！？：；」』）]*/g) ?? [] : text.split(/(\s+)/);
  const lines: string[] = [];
  let line = '';
  for (const w of words) {
    if (line.trim() && lengthOf(line + w) > width && w.trim()) {
      lines.push(line.trimEnd());
      line = '';
    }
    if (line || w.trim()) line += w;
  }
  if (line.trim()) lines.push(line.trimEnd());
  return lines;
}

const whole = (text: string): Segment => ({ pieces: [{ text, style: 0 }] });
const textOf = (pieces: Segment['pieces']): string => pieces.map((p) => p.text).join('');

/**
 * Plain text. When its lines are cut at a fixed width, as in old text files, the sentences are put
 * together first and cut at the same width again; otherwise every line is a paragraph.
 */
export function readText(source: string, to: string): TextPart[] {
  const parts: TextPart[] = [];
  const lineEnd = source.includes('\r\n') ? '\r\n' : '\n';
  const lines = source.split(/\r\n|\n|\r/);
  const long = lines.filter((l) => l.trim().length > 20).map((l) => l.length).sort((a, b) => a - b);
  const width = long.length ? long[Math.floor(long.length * 0.95)] : 0;
  // Cut at a width: many lines, none much longer than the others, most of them nearly full.
  const cut = long.length > 3 && width < 100 && long[long.length - 1] < 110 && long.filter((l) => l > width * 0.75).length > long.length * 0.5;
  for (let i = 0; i < lines.length; i++) {
    const front = /^\s*(?:(?:[-*•·–]|\(?\d{1,3}[.)]|\(?[a-z][.)])\s+)?/.exec(lines[i])?.[0] ?? '';
    let text = lines[i].slice(front.length);
    if (!worthTranslating(text)) {
      parts.push(lines[i] + (i < lines.length - 1 ? lineEnd : ''));
      continue;
    }
    let count = 1;
    if (cut) {
      while (i + 1 < lines.length && lines[i + 1].trim() && lines[i].length > width * 0.6 && !/^\s*(?:[-*•·–]|\(?\d{1,3}[.)])\s/.test(lines[i + 1])
        && (count > 1 || /^\s*/.exec(lines[i + 1])?.[0].length === front.length || front.trim() || /^\s*/.exec(lines[i + 1])?.[0] === '')) {
        i++;
        count++;
        text = text.endsWith('-') && /^\s*\p{Ll}/u.test(lines[i]) ? text.slice(0, -1) + lines[i].trim() : `${text.trimEnd()} ${lines[i].trim()}`;
      }
    }
    const hang = count > 1 ? (/^\s*/.exec(lines[i])?.[0] ?? '') : ' '.repeat(front.length);
    const end = i < lines.length - 1 ? lineEnd : '';
    parts.push(front, { segment: whole(text), write: (pieces) => (cut ? wrap(textOf(pieces), Math.max(20, width - front.length), to).join(lineEnd + hang) : textOf(pieces)) }, end);
  }
  return parts;
}
