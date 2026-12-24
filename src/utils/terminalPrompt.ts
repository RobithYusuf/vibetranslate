// Text selected in a terminal is a picture of what was typed: rows of the screen, with the mark
// of the prompt, its frame and its indent. The program behind it does not know that something is
// selected; it only takes keys at the place of its cursor, which is the end of what was typed.
// So a selection can be replaced when it is the end of the prompt, and not when it is an answer
// further up: deleting would then eat the message the user is writing.

/** What starts the place to type: Claude Code and Starship, Codex, omp, and a prompt in a frame (Gemini). */
const MARK = /^\s*(?:[❯›](?=\s|$)|╰─(?=\s|$)|│\s*>(?=\s|$))/;
/** OpenCode has no mark but a bar beside every row. */
const BAR = /^\s*┃/;
/** The prompt of a shell: "you@mac ~ % ", "$ ", "PS C:\> ", "C:\Users\you>". */
const SHELL = /^(?:.{0,80}?[$%#>➜»λ](?=\s|$)|[A-Z]:\\[^>]*>)/;
/** The line under a prompt, or the foot of its frame. */
const EDGE = /^\s*[╰└╹]?[─━▀]{3,}/;

// macOS 10.15 can have a WebKit without it: there an emoji may count for more than one key.
const letters = 'Segmenter' in Intl ? new Intl.Segmenter(undefined, { granularity: 'grapheme' }) : null;
const countKeys = (s: string) => (letters ? [...letters.segment(s)] : [...s]).length;
const last = (rows: string[], is: (row: string, i: number) => boolean) => {
  let i = rows.length - 1;
  while (i >= 0 && !is(rows[i], i)) i--;
  return i;
};
const squeeze = (s: string) => s.replace(/[\s│┃]+/g, '');

/** The text as it was typed, and how many times Backspace takes it away again. */
export function typedText(copied: string): { text: string; keys: number } {
  let rows = copied.split(/\r?\n/).map((r) => r.replace(/[\s│┃]+$/, ''));
  const first = rows.findIndex(Boolean);
  if (first < 0) return { text: '', keys: 0 };
  rows = rows.slice(first);
  while (!rows[rows.length - 1]) rows.pop();
  rows[0] = rows[0].replace(/^\s*(?:(?:[❯›]|╰─|│\s*>|[│┃])\s+)?/, '');
  const rest = rows.slice(1).map((r) => r.replace(/^\s*[│┃]/, ''));
  // The rows below the first stand under it. What is indented further was typed that way.
  const indent = Math.min(...rest.filter(Boolean).map((r) => r.search(/\S/)));
  const text = [rows[0], ...rest.map((r) => r.slice(indent))].join('\n');
  // A row that was only broken to fit ends in a space, so it counts the same as a new line.
  return { text, keys: countKeys(text) };
}

/**
 * Whether the selected text can be taken back from the prompt with Backspace: it is in the prompt
 * and, where the end of the prompt can be told, it is its end. `screen` is null when the terminal
 * cannot be read; then there is nothing to go by but the user, who asked for it.
 */
export function endsPrompt(screen: string | null, selected: string): boolean {
  const wanted = squeeze(selected);
  if (!screen?.trim() || !wanted) return true;
  const rows = screen.split(/\r?\n/).map((r) => r.trimEnd());
  const starts = (r: string, i: number) => MARK.test(r) || (BAR.test(r) && !BAR.test(rows[i - 1] ?? ''));
  const at = last(rows, starts);
  if (at < 0) {
    const shell = last(rows, (r) => SHELL.test(r));
    return shell < 0 || squeeze(rows.slice(shell).join('')).includes(wanted);
  }

  const prompt = [rows[at].replace(MARK, '')];
  const bar = BAR.test(rows[at]);
  // Under the text and an empty row, Codex and OpenCode name the model.
  const named = bar || /^\s*›/.test(rows[at]);
  let closed = named;
  for (const row of rows.slice(at + 1)) {
    if (EDGE.test(row)) { closed = true; break; }
    if (bar && !BAR.test(row)) break;
    prompt.push(row);
  }
  const typed = squeeze(prompt.join(''));
  // Without an end, what follows may be a suggestion that the program shows in grey.
  if (!closed) return typed.includes(wanted);
  if (typed.endsWith(wanted)) return true;
  if (!named) return false;
  while (prompt.length && !squeeze(prompt[prompt.length - 1])) prompt.pop();
  const gap = last(prompt, (r) => !squeeze(r));
  return gap >= 0 && squeeze(prompt.slice(0, gap).join('')).endsWith(wanted);
}

/** Whether the text can be seen in the terminal at all. Old clipboard text usually cannot. */
export function onScreen(screen: string | null, text: string): boolean {
  return !screen?.trim() || squeeze(screen).includes(squeeze(text));
}
