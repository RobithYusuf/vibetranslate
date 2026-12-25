/**
 * Joined Arabic letters without a shaping engine: Unicode has a ready-made code for each of the
 * four forms of a letter, and the font has a drawing for each of these codes.
 * One entry per letter: its code, then its lone form; the end, start and middle forms follow it.
 */
const FORMS: Record<number, [number, 1 | 2 | 4]> = {
  0x621: [0xfe80, 1], 0x622: [0xfe81, 2], 0x623: [0xfe83, 2], 0x624: [0xfe85, 2], 0x625: [0xfe87, 2], 0x626: [0xfe89, 4],
  0x627: [0xfe8d, 2], 0x628: [0xfe8f, 4], 0x629: [0xfe93, 2], 0x62a: [0xfe95, 4], 0x62b: [0xfe99, 4], 0x62c: [0xfe9d, 4],
  0x62d: [0xfea1, 4], 0x62e: [0xfea5, 4], 0x62f: [0xfea9, 2], 0x630: [0xfeab, 2], 0x631: [0xfead, 2], 0x632: [0xfeaf, 2],
  0x633: [0xfeb1, 4], 0x634: [0xfeb5, 4], 0x635: [0xfeb9, 4], 0x636: [0xfebd, 4], 0x637: [0xfec1, 4], 0x638: [0xfec5, 4],
  0x639: [0xfec9, 4], 0x63a: [0xfecd, 4], 0x641: [0xfed1, 4], 0x642: [0xfed5, 4], 0x643: [0xfed9, 4], 0x644: [0xfedd, 4],
  0x645: [0xfee1, 4], 0x646: [0xfee5, 4], 0x647: [0xfee9, 4], 0x648: [0xfeed, 2], 0x649: [0xfeef, 2], 0x64a: [0xfef1, 4],
  0x67e: [0xfb56, 4], 0x686: [0xfb7a, 4], 0x698: [0xfb8a, 2], 0x6a9: [0xfb8e, 4], 0x6af: [0xfb92, 4], 0x6cc: [0xfbfc, 4],
};
/** Lam followed by one of these is drawn as one letter. */
const LAM_ALEF: Record<number, number> = { 0x622: 0xfef5, 0x623: 0xfef7, 0x625: 0xfef9, 0x627: 0xfefb };
const isMark = (c: number): boolean => (c >= 0x64b && c <= 0x65f) || c === 0x670 || (c >= 0x6d6 && c <= 0x6ed);

export const isArabic = (text: string): boolean => /[\u0600-\u06ff]/.test(text);

/** The letters of one word in the order they are read; `says` is the text behind each drawing. */
export function joinLetters(word: string): { code: number; says: string }[] {
  const codes = [...word].map((c) => c.codePointAt(0) as number);
  const out: { code: number; says: string }[] = [];
  const next = (i: number, step: number): number => {
    let k = i + step;
    while (k >= 0 && k < codes.length && isMark(codes[k])) k += step;
    return codes[k] ?? 0;
  };
  // Does the letter reach out to the one after it, and can it be reached?
  const reaches = (c: number) => c === 0x640 || FORMS[c]?.[1] === 4;
  const joins = (c: number) => c === 0x640 || (FORMS[c]?.[1] ?? 1) > 1;
  for (let i = 0; i < codes.length; i++) {
    const c = codes[i];
    const form = FORMS[c];
    if (!form) {
      out.push({ code: c, says: String.fromCodePoint(c) });
      continue;
    }
    const before = reaches(next(i, -1)) && joins(c);
    const pair = c === 0x644 ? LAM_ALEF[codes[i + 1]] : undefined;
    if (pair) {
      out.push({ code: pair + (before ? 1 : 0), says: String.fromCodePoint(c, codes[i + 1]) });
      i++;
      continue;
    }
    const after = form[1] === 4 && joins(next(i, 1));
    out.push({ code: form[0] + (before ? (after ? 3 : 1) : after ? 2 : 0), says: String.fromCodePoint(c) });
  }
  return out;
}
