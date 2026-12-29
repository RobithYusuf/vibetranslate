/**
 * What somebody talks about, from what they dictated: which words come again and again, which of them belong
 * together, and which sentences are said over and over. Counted on this computer.
 */
export interface Spoken { at: number; app: string; text: string }

export interface MapWord {
  key: string;
  /** As it is written most often. */
  text: string;
  count: number;
  topic: number;
  /** Other words of the map in the same sentences, and how often. */
  with: Map<string, number>;
}
export interface MapTopic { name: string; words: MapWord[] }
export interface WordMap { topics: MapTopic[]; words: Map<string, MapWord>; sentences: number }

/** Words that say nothing about the subject. Short ones and numbers are left out anyway. */
const EMPTY = new Set((
  // Indonesian, as it is spoken
  'yang dan atau dari untuk dengan pada dalam oleh karena jadi juga saja aja lagi sudah udah belum akan bisa boleh harus mau ingin pengen ada adalah ialah itu ini situ sini sana tersebut begitu begini gitu gini gitulah kayak kaya seperti misal misalnya misalkan kalau kalo bila jika maka terus lalu kemudian tapi tetapi namun sedangkan sambil sebelum sesudah setelah sampai hingga sejak supaya agar biar malah justru memang emang sih dong deh kok nih tuh loh lho yah nah oke okay oh eh ah hmm iya ya tidak nggak enggak gak ngga tak bukan jangan apa siapa kapan mana dimana kemana bagaimana gimana kenapa mengapa berapa apakah saya aku kamu anda kita kami dia mereka gue gua lu elo nya para sang si satu dua tiga beberapa semua semuanya setiap tiap banyak sedikit lebih kurang paling sangat banget sekali cukup terlalu hanya cuma cuman masih tetap selalu kadang sering pernah baru lama nanti tadi sekarang besok kemarin hari ini dulu langsung coba tolong mohon silakan terima kasih sama bareng antara terhadap tentang secara serta maupun bahkan bahwa yaitu yakni sebuah suatu seorang orang hal cara bagian buat bikin dibuat membuat pakai pake dipakai memakai lihat liat dilihat melihat kasih dikasih memberi ambil taruh masuk keluar datang pergi balik kembali mulai selesai jalan bilang ngomong bicara kata tanya jawab tahu tau rasa kira pikir mikir maksud maksudnya intinya kayaknya sebenarnya sebenernya mungkin barangkali pasti tentu benar bener betul salah bagus baik buruk besar kecil cepat lambat oke lain lainnya berarti berupa menjadi dijadikan punya dapat dapet bisa sebagai sebagainya kan pun lah ke di se per '
  + 'perlu inti intinya dikit guys gais sekalian kepikiran sendiri menurut menurutmu menurutku usah agak termasuk lanjut lanjutkan tinggal pastikan sesuatu kayaknya kayanya sepertinya soalnya makanya padahal ternyata sebenarnya sebenernya kebetulan barangkali mungkin coba cobain tolong biasa biasanya sejenisnya sebagainya seterusnya terakhir terbaru langsung bagus oke mantap gas bener benar beneran salah kira kira-kira kasih bikin dibikin dibuat buat gimana gmn udh blm jgn yg utk dgn tdk gk ga klo klu krn sm jg aj trus trs habis abis '
  // English
  + 'the and for are but not you your yours our ours their his her its this that these those with from into onto over under about after before then than there here where when what which who whom why how all any some many much more most less least few very too also just only even still already yet again ever never always often sometimes now today tomorrow yesterday have has had having was were been being will would shall should can could may might must did does doing done get gets got getting make makes made making take takes took want wants need needs like likes know knows think thinks say says said tell let lets see look use uses used using way thing things something anything nothing everything one two three new good well yes yeah okay right really maybe actually basically mean means kind sort because while until such other another each every both either neither own same out off down back they them she him him\'s don\'t doesn\'t didn\'t can\'t won\'t isn\'t aren\'t it\'s that\'s i\'m i\'ll i\'ve you\'re we\'re they\'re let\'s please thanks thank'
).split(' '));

const MOST_WORDS = 64;
const MOST_TOPICS = 6;
/** Said fewer times than this it is no habit. */
const LEAST = 3;
/** A topic of fewer words goes to the rest. */
const SMALL = 3;

const WORD = /[\p{L}\p{N}]+(?:['’.\-/][\p{L}\p{N}]+)*/gu;
export const sentencesOf = (text: string): string[] => text.split(/[.](?=\s|$)|[!?\n…]+/).map((s) => s.trim()).filter(Boolean);
const keyOf = (w: string) => w.toLowerCase().replace(/’/g, "'");
/** "servernya" and "di-deploy" are the server and deploy, too. Only where the word alone was said as well. */
const alone = (k: string) => { const w = k.replace(/^(?:di|nge|me|ke)-(?=.{3})/, ''); return /^.{3,}nya$/.test(w) ? w.replace(/-?nya$/, '') : w; };

/** What the user tidied: words that are one and the same (by the one they became), and words that are not shown. */
export interface Tidy { same: Record<string, string>; hidden: string[] }

/** `names`: what an AI called the topics, by the words in them. */
export function wordMapOf(all: Spoken[], names: { name: string; words: string[] }[] = [], always: string[] = [], tidy: Tidy = { same: {}, hidden: [] }): WordMap {
  const seen = new Map<string, number>();
  const parts = all.flatMap((s) => sentencesOf(s.text)).map((s) => [...s.matchAll(WORD)].map((m) => m[0]));
  for (const p of parts) for (const w of p) seen.set(keyOf(w), (seen.get(keyOf(w)) ?? 0) + 1);
  const same = new Map(Object.entries(tidy.same)), hidden = new Set(tidy.hidden);
  const root = (w: string) => { const k = keyOf(w), e = alone(k), r = seen.has(e) ? e : k; return same.get(r) ?? r; };
  const wanted = new Set(always.map(keyOf));
  const counts = new Map<string, number>(), forms = new Map<string, Map<string, number>>();
  const kept = parts.map((p) => p.map((w) => [root(w), w] as const).filter(([k]) => !hidden.has(k) && (wanted.has(k) || (k.length > 2 && !EMPTY.has(k) && !/^[\d.,/-]+$/.test(k)))));
  for (const [i, p] of kept.entries()) for (const [k, w] of p) {
    counts.set(k, (counts.get(k) ?? 0) + 1);
    if (keyOf(w) !== k) continue;
    const f = forms.get(k) ?? new Map<string, number>();
    // The first word of a sentence has its capital from there: it counts only when there is nothing else.
    forms.set(k, f.set(w, (f.get(w) ?? 0) + (w === parts[i][0] ? 0.001 : 1)));
  }
  const top = [...counts].filter(([k, n]) => n >= LEAST || wanted.has(k)).sort((a, b) => Number(wanted.has(b[0])) - Number(wanted.has(a[0])) || b[1] - a[1] || (a[0] < b[0] ? -1 : 1)).slice(0, MOST_WORDS);
  const words = new Map<string, MapWord>(top.map(([key, count]) => [key, { key, count, topic: -1, with: new Map(), text: [...(forms.get(key) ?? [[key, 1]])].sort((a, b) => b[1] - a[1])[0][0] }]));
  for (const p of kept) {
    const here = [...new Set(p.map(([k]) => k))].filter((k) => words.has(k));
    // A dictation without a full stop is one long sentence, and there everything would go with everything.
    if (here.length > 14) continue;
    for (const a of here) for (const b of here) if (a !== b) { const w = words.get(a)!.with; w.set(b, (w.get(b) ?? 0) + 1); }
  }
  const groups = topicsOf(words, names);
  const topics = groups.map(({ name, keys }) => ({ name, words: keys.map((k) => words.get(k)!).sort((a, b) => b.count - a.count || (a.key < b.key ? -1 : 1)) }));
  topics.forEach((t, i) => t.words.forEach((w) => { w.topic = i; }));
  // The word at the end of a dictation is written with a capital only at its beginning.
  for (const t of topics) if (!t.name) t.name = capital(t.words[0].text);
  return { topics, words, sentences: parts.length };
}

const capital = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

/** Words that go together more than chance would have it. The last group may be the rest, with no name of its own yet. */
function topicsOf(words: Map<string, MapWord>, names: { name: string; words: string[] }[]): { name: string; keys: string[] }[] {
  const keys = [...words.keys()], group = new Map<string, number>();
  names.slice(0, MOST_TOPICS).forEach((n, i) => n.words.forEach((w) => { const k = keyOf(w); if (words.has(k) && !group.has(k)) group.set(k, i); }));
  const named = names.slice(0, MOST_TOPICS).map((n, i) => ({ name: n.name, keys: keys.filter((k) => group.get(k) === i) })).filter((g) => g.keys.length);
  if (named.length) {
    const rest = keys.filter((k) => !group.has(k));
    return [...named, ...(rest.length ? [{ name: REST, keys: rest }] : [])];
  }
  // Two groups are joined as long as that explains more of what is said together (modularity).
  let sets = keys.map((k) => [k]);
  const strength = new Map(keys.map((k) => [k, [...words.get(k)!.with.values()].reduce((a, b) => a + b, 0)]));
  const total = [...strength.values()].reduce((a, b) => a + b, 0) || 1;
  const gain = (a: string[], b: string[]) => {
    let between = 0;
    for (const x of a) for (const y of b) between += words.get(x)!.with.get(y) ?? 0;
    const sum = (s: string[]) => s.reduce((n, k) => n + strength.get(k)!, 0);
    return between ? 2 * (between / total - (sum(a) * sum(b)) / (total * total)) : -1;
  };
  for (;;) {
    let best = 0, pair: [number, number] | null = null;
    for (let i = 0; i < sets.length; i++) for (let j = i + 1; j < sets.length; j++) { const g = gain(sets[i], sets[j]); if (g > best + 1e-12) { best = g; pair = [i, j]; } }
    if (!pair) break;
    const [i, j] = pair;
    sets[i] = [...sets[i], ...sets[j]];
    sets = sets.filter((_, n) => n !== j);
  }
  const weight = (s: string[]) => s.reduce((n, k) => n + words.get(k)!.count, 0);
  sets.sort((a, b) => weight(b) - weight(a));
  const own = sets.filter((s) => s.length >= SMALL).slice(0, MOST_TOPICS - 1), rest = sets.filter((s) => !own.includes(s)).flat();
  return [...own.map((k) => ({ name: '', keys: k })), ...(rest.length ? [{ name: REST, keys: rest }] : [])];
}

/** The name of the group for what belongs to no other: the page has its own word for it. */
export const REST = '\u0000';

/** The sentences with this word in them, newest first, each once. `also`: other forms of it. */
export function saidWith(all: Spoken[], word: string, most = 6, also: string[] = []): { at: number; app: string; text: string }[] {
  const forms = new Set([word, ...also]);
  const out: { at: number; app: string; text: string }[] = [], had = new Set<string>();
  for (const s of all) for (const text of sentencesOf(s.text)) {
    const keys = [...text.matchAll(WORD)].map((m) => keyOf(m[0]));
    if (had.has(text.toLowerCase()) || !keys.some((k) => forms.has(k) || forms.has(alone(k)))) continue;
    had.add(text.toLowerCase());
    out.push({ at: s.at, app: s.app, text });
    if (out.length === most) return out;
  }
  return out;
}

export interface Repeated { text: string; times: number }

/** Whole sentences said at least three times: worth a quick text. Not two words that are said to everybody. */
export function repeated(all: Spoken[], known: string[] = []): Repeated[] {
  const heard = (s: string) => [...s.matchAll(WORD)].map((m) => keyOf(m[0])).join(' ');
  const had = new Set(known.map(heard)), count = new Map<string, Repeated>();
  for (const s of all) for (const text of sentencesOf(s.text)) {
    const k = heard(text);
    if (k.split(' ').length < 5 || k.length < 24 || had.has(k)) continue;
    const r = count.get(k);
    if (r) r.times++; else count.set(k, { text, times: 1 });
  }
  return [...count.values()].filter((r) => r.times >= 3).sort((a, b) => b.times - a.times || b.text.length - a.text.length).slice(0, 5);
}

/** Forms of one word that stand beside each other in the map: "perbaiki", "perbaikin", "perbaikan". Each group with the
 *  form that is said most first. Only a guess, so the user is asked. */
export function alike(map: WordMap, asked: string[] = []): string[][] {
  const known = new Set(asked), words = [...map.words.values()].filter((w) => !known.has(w.key) && !/[\s-]/.test(w.key)).sort((a, b) => b.count - a.count || a.key.length - b.key.length);
  // Never down to a stem so short that it could be anything ("desain", "desa").
  const stems = (k: string) => [k, ...['nya', 'kan', 'an', 'in', 'i'].filter((e) => k.endsWith(e) && k.length - e.length >= 5).map((e) => k.slice(0, -e.length))];
  const groups: { stems: Set<string>; keys: string[] }[] = [];
  for (const { key } of words) {
    const own = stems(key), g = groups.find((x) => own.some((s) => x.stems.has(s)));
    if (g) { g.keys.push(key); own.forEach((s) => g.stems.add(s)); } else groups.push({ stems: new Set(own), keys: [key] });
  }
  return groups.map((g) => g.keys).filter((g) => g.length > 1).slice(0, 8);
}

export interface TopicDays { topic: number; days: number[] }
export interface DaySentence { at: number; app: string; text: string; topic: number }
const startOf = (at: number) => { const d = new Date(at); return new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime(); };

/** How many sentences of each topic were said on each of the last `most` days, today last, and those sentences themselves.
 *  A sentence belongs to the topic most of its words are of. */
export function daysOf(all: Spoken[], map: WordMap, now: number, most: number, tidy: Tidy = { same: {}, hidden: [] }): { topics: TopicDays[]; said: DaySentence[][] } {
  const today = startOf(now), topics = map.topics.map((_, topic) => ({ topic, days: Array<number>(most).fill(0) })), said: DaySentence[][] = Array.from({ length: most }, () => []);
  for (const s of all) {
    // Rounded: a day may have 23 or 25 hours.
    const ago = Math.round((today - startOf(s.at)) / 86_400_000);
    if (ago < 0 || ago >= most) continue;
    for (const text of sentencesOf(s.text)) {
      const votes = new Map<number, number>();
      for (const m of text.matchAll(WORD)) {
        const k = keyOf(m[0]), w = map.words.get(tidy.same[k] ?? k) ?? map.words.get(tidy.same[alone(k)] ?? alone(k));
        if (w) votes.set(w.topic, (votes.get(w.topic) ?? 0) + 1);
      }
      const best = [...votes].sort((a, b) => b[1] - a[1] || a[0] - b[0])[0];
      if (!best) continue;
      topics[best[0]].days[most - 1 - ago]++;
      said[most - 1 - ago].push({ at: s.at, app: s.app, text, topic: best[0] });
    }
  }
  return { topics, said };
}
