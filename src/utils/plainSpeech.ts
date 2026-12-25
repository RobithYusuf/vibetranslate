/** Said while one thinks, or only to swear: translated word by word it is nonsense in the other language. */
const EMPTY: Record<string, RegExp> = { en: /(^|\s)(?:u+m+|u+h+|e+rm+|h+m+|the fuck)[,.]?(?=\s|$)/gi };
/** One word three times in a row or more. */
const AGAIN = /(^|[^\p{L}])(\p{L}+)([,.!?]?)\s+(\2)(?:[,.!?]?\s+\2(?!\p{L}))+/giu;

/**
 * People say "yeah, yeah, yeah, yeah", and think aloud. In a subtitle that takes the place of what they
 * mean, and the voice needs seconds for it: twice says as much.
 */
export function plainSpeech(text: string, lang: string): string {
  const empty = EMPTY[lang];
  const short = (empty ? text.replace(empty, '$1') : text).replace(AGAIN, '$1$2$3 $4').replace(/\s+/g, ' ').trim();
  return /\p{L}/u.test(short) ? short : text;
}
