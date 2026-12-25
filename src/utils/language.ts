/**
 * Which of the app's languages a longer text is in, told by its letters and its commonest small
 * words. On this computer, at once, and only for text of some length (a document, a recording).
 */
const WORDS: Record<string, string> = {
  id: 'yang dan di ke dari untuk dengan ini itu adalah tidak pada dalam akan atau juga oleh sebagai bisa karena ada kami anda saya kita telah sudah lebih dapat tersebut',
  en: 'the and of to in is that for it with as are was on be by this from at or have not which you an we has can will',
  es: 'de la que el en y los se del las por un para con una su al lo como más pero sus le ya o este sí porque esta entre cuando muy sin sobre también',
  fr: 'de la le et les des en un du une que est pour qui dans a par plus pas au sur ne se ce il sont avec ou cette son mais nous vous aux être',
  de: 'der die und in den von zu das mit sich des auf für ist im dem nicht ein eine als auch es an werden aus er hat dass sie nach wird bei einer um',
  pt: 'de a o que e do da em um para é com não uma os no se na por mais as dos como mas foi ao ele das tem à seu sua ou ser quando muito há nos já está eu também só pelo pela até isso',
};
const SETS = Object.entries(WORDS).map(([code, words]) => [code, new Set(words.split(' '))] as const);

const share = (text: string, letters: RegExp, all: number) => (text.match(letters)?.length ?? 0) / all;

/** Null when there is too little to go by, or it is none of the app's languages. */
export function guessLanguage(text: string): string | null {
  const some = text.slice(0, 6000);
  const all = some.match(/\p{L}/gu)?.length ?? 0;
  if (all < 12) return null;
  if (share(some, /[\u3040-\u30ff]/g, all) > 0.05) return 'ja';
  if (share(some, /[\uac00-\ud7af]/g, all) > 0.2) return 'ko';
  if (share(some, /[\u3400-\u9fff]/g, all) > 0.2) return 'zh';
  if (share(some, /[\u0600-\u06ff]/g, all) > 0.3) return 'ar';
  if (share(some, /[\u0400-\u04ff]/g, all) > 0.3) return 'ru';
  const words = some.toLowerCase().match(/\p{L}+/gu) ?? [];
  const counted = SETS.map(([code, set]) => [code, words.filter((w) => set.has(w)).length] as const).sort((a, b) => b[1] - a[1]);
  const [best, next] = counted;
  // Ordinary text is about a third small words; names and lists have few.
  return best[1] >= Math.max(2, words.length * 0.08) && best[1] > next[1] ? best[0] : null;
}
