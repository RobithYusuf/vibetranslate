/**
 * Markdown's marks for bold, italics, code and headings. The model that translates likes to add them,
 * mostly around names of buttons, to a text that has none: then the asterisks stood in the popup, and
 * were pasted into the user's own text. What stands in bold there is its guess, so it is not kept.
 */
const ADDED: [there: RegExp, marked: RegExp, plain: string][] = [
  [/\*\*/, /\*\*([^\s*](?:[^*\n]*[^\s*])?)\*\*/g, '$1'],
  [/__/, /(^|[^\w])__([^\s_](?:[^_\n]*[^\s_])?)__(?!\w)/g, '$1$2'],
  [/\*/, /(^|[^\w*])\*([^\s*](?:[^*\n]*[^\s*])?)\*(?![\w*])/g, '$1$2'],
  [/`/, /`([^`\n]+)`/g, '$1'],
  [/^\s*#{1,6}\s/m, /^([ \t]*)#{1,6}[ \t]+(?=\S)/gm, '$1'],
];

/** `result` without the marks of a kind that `source` has nowhere. A text in Markdown keeps its own. */
export function withoutAddedMarks(source: string, result: string): string {
  return ADDED.reduce((text, [there, marked, plain]) => (there.test(source) ? text : text.replace(marked, plain)), result);
}

/** For reading: the pieces of a text, those between ** and ** in bold. */
export function inBold(text: string): { text: string; bold: boolean }[] {
  return text.split(/(\*\*[^\s*](?:[^*\n]*[^\s*])?\*\*)/).filter(Boolean).map((part) =>
    /^\*\*[^*]+\*\*$/.test(part) ? { text: part.slice(2, -2), bold: true } : { text: part, bold: false });
}
