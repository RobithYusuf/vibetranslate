/** Letters, digits and marks of a word, nothing else. */
export const bare = (w: string) => w.toLowerCase().replace(/[^\p{L}\p{N}\p{M}]/gu, '');

const WIDE = /[\u3005-\u3007\u3040-\u30ff\u3400-\u9fff\uf900-\ufaff\uff66-\uff9f]/;
const OPENS = /[「『（《〈【“(]/;
const PLAIN = /[\p{L}\p{N}]/u;

/** Chinese and Japanese are written without spaces between the words. */
export const dense = (lang: string) => lang === 'ja' || lang === 'zh';

/**
 * The smallest pieces a text may be cut into: words, and of a text without spaces its letters, each
 * with the marks that belong to it (live_small.rs does the same).
 */
export function pieces(text: string): string[] {
  const out: string[] = [];
  for (const word of text.split(/\s+/)) {
    if (!word) continue;
    if (!WIDE.test(word)) { out.push(word); continue; }
    let opened = false, before = '';
    for (const c of word) {
      const wide = WIDE.test(c), opens = OPENS.test(c);
      const sticks = before !== '' && !opens && (opened || (!wide && (!PLAIN.test(c) || (PLAIN.test(before) && !WIDE.test(before)))));
      if (sticks) out[out.length - 1] += c;
      else out.push(c);
      opened = opens;
      before = c;
    }
  }
  return out;
}

/** The text again: a space only where one belongs. */
export function together(parts: string[]): string {
  let out = '';
  for (const p of parts) out += out && !(WIDE.test(out[out.length - 1]) || WIDE.test(p[0]) || /[、。，！？：；」』）》〉】]$/.test(out) || (OPENS.test(p[0]) && WIDE.test(p))) ? ` ${p}` : p;
  return out;
}

/** How much room it takes in a line, in Latin letters: the wide ones take two. */
export function width(text: string): number {
  let n = 0;
  for (const c of text) n += /[\u1100-\u11ff\u3000-\u9fff\uac00-\ud7af\uf900-\ufaff\uff00-\uff60]/.test(c) ? 1.9 : 1;
  return n;
}

/** Letters say as much as a word does in about this many of them. */
export const PER_WORD = 2.5;
/** How many words a text is worth. */
export const wordCount = (parts: string[]) => parts.reduce((n, p) => n + (WIDE.test(p) ? 1 / PER_WORD : 1), 0);

/** The end of a sentence, and of a part of one. */
export const STOP = /[.?!…。？！؟۔][\]"”’)」』）]*$/;
export const COMMA = /[,;:–—、，；：،؛][\]"”’)」』）]*$/;

/** What is written with other letters than a to z, or with more than those. */
const LETTERS: Record<string, RegExp> = {
  es: /[a-záéíóúüñ]/, pt: /[a-záâãàçéêíóôõúü]/, fr: /[a-zàâæçéèêëîïôœùûüÿ]/, de: /[a-zäöüß]/,
  ru: /[а-яё]/, ar: /\p{Script=Arabic}/u, ko: /\p{Script=Hangul}/u, ja: WIDE, zh: WIDE,
};
const MARK = /[\p{N}\p{M}]/u;

/** Can this be a text in that language? Judged by its letters alone: a word or two may be foreign, or read
 *  wrongly in a picture. */
export function writtenIn(text: string, lang: string): boolean {
  const own = LETTERS[lang] ?? /[a-z]/;
  const all = text.normalize('NFC').split(/\s+/).map(bare).filter(Boolean);
  const foreign = all.filter((w) => ![...w].every((c) => own.test(c) || MARK.test(c)));
  // A text without spaces, or beside names in Latin letters: enough that there is something of its own.
  if (LETTERS[lang] && !own.test('a')) return foreign.length < all.length || all.some((w) => own.test(w));
  return foreign.length * 5 < all.length || !foreign.length;
}
