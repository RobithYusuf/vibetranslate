/**
 * What a model gives back, in the shape of the text it was given. It is asked for the translation alone, and
 * still it now and then puts words in bold, an empty line between two lines, quotation marks around the
 * whole, or a hyphen that no keyboard has. In the popup that looked odd; pasted, it stood in the user's text.
 *
 * One rule for all of it: a sign that the source has nowhere was put in by the model. What the source has,
 * a text in Markdown for instance, is kept.
 */
export function asWritten(source: string, result: string, targetLang?: string): string {
  let out = typed(source, result.replace(/\r\n?/g, '\n'), targetLang);
  const has = (sign: RegExp) => sign.test(source);

  // Its thoughts, and the tags the text was wrapped in.
  if (!has(/<think/i)) out = out.replace(/^\s*<think(?:ing)?>[\s\S]*?<\/think(?:ing)?>\s*/i, '');
  if (!has(/<\/?text>/i)) out = out.replace(/^\s*<text>\s*|\s*<\/text>\s*$/gi, '');

  // Signs meant for a web page.
  if (!has(/<br\s*\/?>/i)) out = out.replace(/[ \t]*<br\s*\/?>[ \t]*\n?/gi, '\n');
  if (!has(ENTITY)) out = out.replace(/&(lt|gt|quot|apos|nbsp|#0?39);/g, (_, e: string) => ENTITIES[e] ?? "'").replace(/&amp;/g, '&');
  if (!has(/\\/)) out = out.replace(/\\([*_#`~[\]()>-])/g, '$1').replace(/\\n/g, '\n');
  if (!has(/```/)) out = out.replace(/^\s*```[\w-]*\n([\s\S]*?)\n?```\s*$/, '$1');

  for (const [there, marked, plain] of MARKS) if (!has(there)) out = out.replace(marked, plain);
  return edges(source, sameLines(source, withoutTableFrame(source, withoutQuotes(source, withoutRemarks(source, out.trim())))));
}

const ENTITY = /&(?:lt|gt|quot|apos|nbsp|amp|#0?39);/;
const ENTITIES: Record<string, string> = { lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ' };

/** Markdown: bold, struck out, italics, code, headings. */
const MARKS: [there: RegExp, marked: RegExp, plain: string][] = [
  [/\*\*/, /\*\*([^\s*](?:[^*\n]*[^\s*])?)\*\*/g, '$1'],
  [/__/, /(^|[^\w])__([^\s_](?:[^_\n]*[^\s_])?)__(?!\w)/g, '$1$2'],
  [/~~/, /~~([^~\n]+)~~/g, '$1'],
  [/\*/, /(^|[^\w*])\*([^\s*](?:[^*\n]*[^\s*])?)\*(?![\w*])/g, '$1$2'],
  [/`/, /`([^`\n]+)`/g, '$1'],
  [/^\s*#{1,6}\s/m, /^([ \t]*)#{1,6}[ \t]+(?=\S)/gm, '$1'],
];

/** German, Chinese, Japanese and Korean are written with such quotation marks also by hand. */
const CURLY = /[\u201e\u3040-\u30ff\u3400-\u9fff\uac00-\ud7af]/;
/** Characters nobody types: hyphens and spaces that do not break, curly quotation marks, spaces at the end of
 *  a line, and some that cannot be seen. In French a space that does not break is right before some signs.
 *  Those that join letters (Persian, emoji) stay. */
export function typed(source: string, result: string, targetLang?: string): string {
  let out = result;
  if (!/[\u2010\u2011]/.test(source)) out = out.replace(/[\u2010\u2011]/g, '-');
  if (targetLang !== 'fr' && !/[\u00a0\u2007\u2009\u202f]/.test(source)) out = out.replace(/[\u00a0\u2007\u2009\u202f]/g, ' ');
  if (!CURLY.test(out) && !/[\u2018\u2019\u201c-\u201e]/.test(source)) out = out.replace(/[\u2018\u2019]/g, "'").replace(/[\u201c\u201d]/g, '"');
  if (!/[ \t]\n/.test(source)) out = out.replace(/[ \t]+$/gm, '');
  if (!/[\u00ad\u200b\u2060\ufeff]/.test(source)) out = out.replace(/[\u00ad\u200b\u2060\ufeff]/g, '');
  return out;
}

const filled = (text: string) => text.split('\n').filter((l) => l.trim());
const ABOUT = /translat|terjemah/i;
/** Only a line that speaks of the translation itself: "Here's the thing: …" may be what was said. */
const INTRO = /^[^\n:]{0,80}(?:translat|terjemah)[^\n:]{0,60}:\s*/i;
const NOTE = /\n\s*[([]?(?:translator(?:'|’)?s note|note|catatan(?: penerjemah)?)\s*:[^\n]*$/i;

/** "Here is the translation:" before it, a note after it: only where there is a line too many. */
function withoutRemarks(source: string, text: string): string {
  let out = text;
  const more = () => filled(out).length > filled(source).length;
  const intro = INTRO.exec(out)?.[0];
  if (intro && !ABOUT.test(source) && (more() || !source.includes(':')) && out.length > intro.length) out = out.slice(intro.length).trimStart();
  if (more() && !/\b(?:note|catatan|nota)\b/i.test(source)) out = out.replace(NOTE, '').trimEnd();
  return out;
}

const QUOTES = [['"', '"'], ['“', '”'], ['„', '“'], ['«', '»'], ['‘', '’'], ["'", "'"], ['「', '」'], ['『', '』']];
function withoutQuotes(source: string, text: string): string {
  if (QUOTES.some(([a]) => source.trimStart().startsWith(a))) return text;
  const pair = QUOTES.find(([a, b]) => text.length > 2 && text.startsWith(a) && text.endsWith(b));
  const inner = pair && text.slice(1, -1);
  return inner && !pair.some((q) => inner.includes(q)) ? inner.trim() : text;
}

/** A table is read from a picture as "a | b". Markdown's frame around it was not there. */
function withoutTableFrame(source: string, text: string): string {
  if (!source.includes('|') || filled(source).some((l) => l.trim().startsWith('|'))) return text;
  return text.split('\n').filter((l) => !/^[\s|:-]*-{2,}[\s|:-]*$/.test(l) || !l.includes('|'))
    .map((l) => l.replace(/^\s*\|\s*(.*?)\s*\|\s*$/, '$1')).join('\n');
}

const BULLET = /^(\s*)([-*•‣◦–]|\d{1,3}[.)])(\s+)(?=\S)/;
/** As many lines as before: then they stand as before, with the same empty lines between them, the same
 *  indent and the same bullets. */
function sameLines(source: string, text: string): string {
  const before = source.trim().split('\n'), now = filled(text);
  if (now.length < 2 || filled(source).length !== now.length) return text;
  let n = 0;
  return before.map((line) => {
    if (!line.trim()) return '';
    const mine = now[n++], was = BULLET.exec(line), is = BULLET.exec(mine);
    if (was && is) return was[0] + mine.slice(is[0].length);
    return /^\s/.test(line) && !/^\s/.test(mine) ? line.match(/^\s+/)![0] + mine : mine;
  }).join('\n');
}

/** A word selected with the space behind it, or a line with its end: without that the next one sticks to it. */
const edges = (source: string, text: string) => (text ? source.match(/^\s*/)![0] + text.trim() + (source.trim() ? source.match(/\s*$/)![0] : '') : text);
