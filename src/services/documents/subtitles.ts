import { Inline } from './inline.ts';
import { wrap } from './plainText.ts';
import type { TextPart } from './markdown.ts';
import { joinsWithoutSpace } from './types.ts';

const TIME = /^\s*(?:\d{1,3}:)?\d{1,2}:\d{2}[.,]\d{1,3}\s*-->\s*(?:\d{1,3}:)?\d{1,2}:\d{2}[.,]\d{1,3}/;

/** SRT and WebVTT: numbers and times stay letter for letter, only the spoken lines change. */
export function readSubtitles(source: string, to: string): TextPart[] {
  const parts: TextPart[] = [];
  const lineEnd = source.includes('\r\n') ? '\r\n' : '\n';
  const lines = source.split(/\r\n|\n|\r/);
  for (let i = 0; i < lines.length; i++) {
    parts.push(lines[i] + (i < lines.length - 1 ? lineEnd : ''));
    if (!TIME.test(lines[i])) continue;
    const from = i + 1;
    let end = from;
    while (end < lines.length && lines[end].trim() && !TIME.test(lines[end])) end++;
    if (end === from) continue;
    const spoken = lines.slice(from, end);
    // "- Yes. / - No." are two people: each line on its own.
    const talk = spoken.length > 1 && spoken.every((l) => /^\s*(?:<[^>]*>)*\s*[-–—]/.test(l));
    const groups = talk ? spoken.map((l) => [l]) : [spoken];
    groups.forEach((group, g) => {
      const last = from + (talk ? g : spoken.length - 1) >= lines.length - 1;
      cue(group, parts, lineEnd, to);
      if (!last) parts.push(lineEnd);
    });
    i = end - 1;
  }
  return parts;
}

function cue(lines: string[], parts: TextPart[], lineEnd: string, to: string): void {
  const inline = new Inline<{ tags: string[] }, string>((t) => t);
  const stack: string[] = [];
  const text = lines.join(' ');
  let at = 0;
  for (const m of text.matchAll(/<(\/?)([a-z]+)(?:[ .][^<>]*)?>|\{\\[^{}]*\}|<[\d:.]+>/gi)) {
    inline.text(text.slice(at, m.index), stack.join(''), { tags: stack.slice() });
    at = m.index + m[0].length;
    if (!m[2]) inline.atom(m[0]);
    else if (m[1]) stack.pop();
    else stack.push(m[0]);
  }
  inline.text(text.slice(at), stack.join(''), { tags: stack.slice() });
  const segment = inline.finish(({ tags }, base) => (tags.length === base.tags.length + 1 ? (/^<b\b/i.test(tags[tags.length - 1]) ? 'b' : /^<i\b/i.test(tags[tags.length - 1]) ? 'i' : null) : null));
  if (!segment) {
    parts.push(lines.join(lineEnd));
    return;
  }
  parts.push({
    segment,
    write: (pieces) => {
      const plain = pieces.map((p) => (p.atom === undefined ? p.text : '')).join('');
      const out = pieces.map((p) => {
        if (p.atom !== undefined) return inline.atoms[p.atom];
        const { tags } = inline.looks[p.style] ?? inline.looks[0];
        return tags.join('') + p.text + tags.slice().reverse().map((t) => `</${/^<([a-z]+)/i.exec(t)?.[1]}>`).join('');
      }).join('').trim();
      // Two lines of about the same length read best; one when it is short.
      const most = joinsWithoutSpace(to) ? 20 : 42;
      const length = [...plain].length;
      if (length <= most) return out;
      const width = Math.max(most, Math.ceil(length / 2) + 4);
      return (out.includes('<') ? wrapTagged(out, width) : wrap(out, width, to)).join(lineEnd);
    },
  });
}

/** Like `wrap`, but tags take no room and are never cut. */
function wrapTagged(text: string, width: number): string[] {
  const lines = [''];
  let used = 0;
  for (const word of text.match(/(?:<[^<>]*>|\{[^{}]*\}|[^\s<{])+|\s+|[<{]/g) ?? []) {
    const seen = word.replace(/<[^<>]*>|\{[^{}]*\}/g, '').length;
    if (used && used + seen > width && word.trim()) {
      lines[lines.length - 1] = lines[lines.length - 1].trimEnd();
      lines.push('');
      used = 0;
    }
    lines[lines.length - 1] += word;
    used += seen;
  }
  return lines;
}
