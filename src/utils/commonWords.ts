import { bare, pieces, writtenIn } from './script.ts';

/** Hardly two sentences are spoken without one of these. */
const MOST: Record<string, string> = {
  en: "the you i to a an it is that what not no of in and we me my your he she this don't i'm it's are was do have for be on with can will get go know",
  id: 'yang di ke ini itu tidak tak kau kamu aku saya dia kita kami mereka apa siapa ada akan sudah bukan jangan dan dari untuk dengan bisa mau pergi harus ayo kenapa bagaimana anda semua tahu',
  es: 'el la los las de que y a en un una no es lo me te se mi tu yo por con para qué está pero sí del al le nos',
  pt: 'o a os as de que e em um uma não é eu você me te se meu para por com está mas isso do da no na foi vai',
  fr: "le la les de des que et à un une ne pas est je tu il elle nous vous c'est ce ça mon pour dans qui on du j'ai avec",
  de: 'der die das ich du er sie es wir ihr ist nicht ein eine und zu in mich dir mein was wie den mit auf ja nein hier',
};
const SETS = new Map(Object.entries(MOST).map(([lang, words]) => [lang, new Set(words.split(' ').map(bare))]));

/** How many different words of these texts say that they are in this language. Other letters say it at once. */
export function speaksOf(texts: string[], lang: string): number {
  const own = SETS.get(lang);
  if (!own) return texts.filter((t) => writtenIn(t, lang)).length;
  return new Set(texts.flatMap((t) => pieces(t.toLowerCase()).map(bare)).filter((w) => own.has(w))).size;
}
