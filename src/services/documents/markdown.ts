import { Inline } from './inline.ts';
import type { Segment } from './segments.ts';

/** The signs around some words, and what stands behind them ("](address)"). */
interface Look {
  signs: { open: string; close: string }[];
}
export type TextPart = string | { segment: Segment; write: (pieces: Segment['pieces']) => string };

/** In front of a line: quotes, bullets, numbers, headings. The text behind it is translated. */
const FRONT = /^(?:\s{0,3}>\s?)*\s*(?:(?:[-*+]|\d{1,9}[.)])\s+(?:\[[ xX]\]\s+)?)?(?:#{1,6}\s+|\[\^[^\]\s]{1,60}\]:\s+)?/;
const RULE = /^\s{0,3}(?:(?:\*\s*){3,}|(?:-\s*){3,}|(?:_\s*){3,}|=+\s*)$/;
const WHOLE = /`+|!\[|\$\$?|\[\^[^\]\s]{1,60}\]|<[^\s<>][^<>]{0,500}>|\\./g;

/** Cuts Markdown into what stays and the sentences in it. */
export function readMarkdown(source: string): TextPart[] {
  const parts: TextPart[] = [];
  const keep = (text: string) => {
    if (typeof parts[parts.length - 1] === 'string') parts[parts.length - 1] += text;
    else parts.push(text);
  };
  const lines = source.split('\n');
  let paragraph: string[] = [];
  const flush = () => {
    if (paragraph.length) sentence(paragraph.join(' ').replace(/[ \t]+/g, ' '), parts, keep);
    if (paragraph.length) keep('\n');
    paragraph = [];
  };
  let fence = '';
  const matter = /^---\s*$/.test(lines[0] ?? '') ? lines.findIndex((l, i) => i > 0 && /^(---|\.\.\.)\s*$/.test(l)) : -1;
  lines.forEach((line, no) => {
    const end = no < lines.length - 1 ? '\n' : '';
    const mark = /^\s*(?:>\s?)*\s*(`{3,}|~{3,}|\$\$\s*$)/.exec(line)?.[1].trim();
    if (no <= matter) keep(line + end);
    else if (fence || mark) {
      flush();
      if (!fence) fence = mark as string;
      else if (mark && mark[0] === fence[0] && mark.length >= fence.length) fence = '';
      keep(line + end);
    } else if (!line.trim() || RULE.test(line) || /^(?: {4}|\t)\s*\S/.test(line) && !paragraph.length && !/^\s*(?:[-*+]|\d+[.)])\s/.test(line) || /^\s{0,3}\[[^\]^][^\]]*\]:\s*\S/.test(line) || /^\s{0,3}<\/?[a-zA-Z!][^>]*>\s*$/.test(line)) {
      flush();
      keep(line + end);
    } else if (/^\s*\|.*\|\s*$/.test(line)) {
      flush();
      if (/^[\s|:-]+$/.test(line)) keep(line + end);
      else {
        // A cell ends at "|", but not at "\|".
        for (const cell of line.split(/((?:^|[^\\])\|)/)) {
          if (/^[^\\]?\|$/.test(cell)) keep(cell);
          else sentence(cell, parts, keep);
        }
        keep(end);
      }
    } else {
      const front = FRONT.exec(line)?.[0] ?? '';
      const quoted = front.replace(/\s/g, '').replace(/^>+$/, '') === '';
      if (front.trim() && !(quoted && paragraph.length)) flush();
      if (!paragraph.length) keep(front);
      const text = line.slice(front.length).replace(/\r$/, '');
      const hard = /( {2,}|\\)$/.exec(text)?.[0] ?? '';
      paragraph.push(hard ? text.slice(0, -hard.length) : text.trim());
      if (hard || /#\s/.test(front)) {
        const joined = paragraph.join(' ');
        paragraph = [];
        sentence(joined, parts, keep);
        keep(hard + end);
      } else if (!end) {
        const joined = paragraph.join(' ');
        paragraph = [];
        sentence(joined, parts, keep);
      }
    }
  });
  flush();
  return parts;
}

function sentence(text: string, parts: TextPart[], keep: (text: string) => void): void {
  const inline = new Inline<Look, string>((t) => t);
  const stack: Look['signs'] = [];
  const add = (t: string) => inline.text(t, stack.map((s) => s.open + s.close).join('\u0000'), { signs: stack.slice() });
  let at = 0;
  const has = (what: string, from: number) => text.indexOf(what, from);
  while (at < text.length) {
    // The next thing that is more than a letter.
    const m = /(?:https?:\/\/|www\.)[^\s<>()]+|[`!$<\\[\]*_~]/.exec(text.slice(at));
    if (!m) break;
    const i = at + m.index;
    add(text.slice(at, i));
    at = i;
    if (m[0].length > 1) {
      // An address, with signs in it that mean nothing.
      const address = m[0].replace(/[*_~`]+$/, '');
      add(address);
      at = i + address.length;
      continue;
    }
    WHOLE.lastIndex = i;
    const whole = WHOLE.exec(text);
    const sign = whole?.index === i ? whole[0] : '';
    let end = -1;
    if (sign[0] === '`' || sign[0] === '$') {
      const close = has(sign, i + sign.length);
      // "$5 and $6" is money.
      if (close > 0 && !(sign === '$' && (/\s/.test(text[i + 1]) || /[\s]/.test(text[close - 1]) || /\d/.test(text[close + 1] ?? '')))) end = close + sign.length;
    } else if (sign === '![') {
      const close = has(')', i);
      if (close > 0 && has('](', i) > 0 && has('](', i) < close) end = close + 1;
    } else if (sign) end = i + sign.length;
    if (end > 0) {
      inline.atom(text.slice(i, end), sign[0] === '`' ? text.slice(i, end).replace(/`/g, '') : sign[0] === '\\' ? '' : 'X');
      at = end;
      continue;
    }
    if (text[i] === '[') {
      const close = has('](', i);
      const stop = close > 0 ? has(')', close) : -1;
      if (stop > 0 && !text.slice(i + 1, close).includes('[')) {
        stack.push({ open: '[', close: text.slice(close, stop + 1) });
        at = i + 1;
        continue;
      }
    }
    const top = stack[stack.length - 1];
    if (text[i] === ']' && top?.open === '[' && text.startsWith(top.close, i)) {
      stack.pop();
      at = i + top.close.length;
      continue;
    }
    const run = /^(\*{1,3}|_{1,3}|~~)/.exec(text.slice(i, i + 3))?.[0];
    if (run) {
      if (top?.close === run && !/\s/.test(text[i - 1] ?? ' ')) {
        stack.pop();
        at = i + run.length;
        continue;
      }
      const close = has(run, i + run.length + 1);
      const word = run[0] === '_' && /[\p{L}\p{N}]/u.test(text[i - 1] ?? '');
      if (close > 0 && !word && !/\s/.test(text[i + run.length] ?? ' ') && !/\s/.test(text[close - 1]) && !stack.some((s) => s.open === run)) {
        stack.push({ open: run, close: run });
        at = i + run.length;
        continue;
      }
    }
    add(run ?? text[i]);
    at = i + (run ?? text[i]).length;
  }
  add(text.slice(at));
  const segment = inline.finish(({ signs }, base) => (signs.length === base.signs.length + 1 ? (/^(\*\*|__)$/.test(signs[signs.length - 1].open) ? 'b' : /^[*_]$/.test(signs[signs.length - 1].open) ? 'i' : null) : null));
  if (!segment) {
    keep(text);
    return;
  }
  parts.push({
    segment,
    write: (pieces) => pieces.map((p) => {
      if (p.atom !== undefined) return inline.atoms[p.atom];
      const { signs } = inline.looks[p.style] ?? inline.looks[0];
      if (!signs.length || !p.text.trim()) return p.text;
      // "** bold**" is not bold: the spaces go outside.
      const [, before, words, after] = /^(\s*)([\s\S]*?)(\s*)$/.exec(p.text) as RegExpExecArray;
      return before + signs.map((s) => s.open).join('') + words + signs.slice().reverse().map((s) => s.close).join('') + after;
    }).join(''),
  });
}
