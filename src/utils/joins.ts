/** A new part of a long sentence often begins with one of these, by language. */
const BY: Record<string, string> = {
  en: 'and but because so which when while where if then although though since until or who that',
  id: 'dan tapi tetapi karena jadi yang ketika saat kalau jika lalu kemudian sehingga supaya atau sedangkan',
  es: 'y pero porque que cuando donde si entonces aunque mientras o como quien pues',
  pt: 'e mas porque que quando onde se então embora enquanto ou como quem pois',
  fr: 'et mais parce que qui quand où si alors donc car ou comme lorsque puisque',
  de: 'und aber weil dass wenn wo während obwohl denn oder als damit sondern',
  ru: 'и но потому что который которая которые когда где если то хотя пока или чтобы а',
  ar: 'و لكن لأن الذي التي عندما حيث إذا ثم أو حتى بينما',
  ko: '그리고 하지만 그래서 그런데 또는 왜냐하면 그러나',
};
const SETS = new Map(Object.entries(BY).map(([lang, words]) => [lang, new Set(words.split(' '))]));
const ALL = new Set(Object.values(BY).join(' ').split(' '));

/** Does this word (bare, script.ts) begin a new part? Without a language: in any of them. */
export const joins = (word: string, lang?: string): boolean => (lang ? SETS.get(lang)?.has(word) ?? false : ALL.has(word));

/** Japanese and Chinese say it at the end of the part instead: after these one may cut. */
export const PARTS_END = /(です|ます|した|ました|ません|ですが|ますが|けど|けれど|から|ので|のに|ながら|たら|れば|って|んで|的时候|的話|的话|所以|但是|因为|然后)$/;
/** How a sentence ends there, and in Korean, whose captions often have no full stop either. */
export const SAID = /(です|ます|でした|ました|ません|ですね|ますね|ですよ|ますよ|でしょう|ましょう|ください|ですか|ますか|んです|니다|니까|어요|아요|여요|에요|예요|네요|세요|나요|까요|지요|죠)$/;
