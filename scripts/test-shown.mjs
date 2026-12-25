#!/usr/bin/env node
/** Which text in the window of a film is its subtitle (src/utils/shownSubtitle.ts). Run: node scripts/test-shown.mjs */
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { writtenIn } from '../src/utils/script.ts';
import { ShownSubtitle, same } from '../src/utils/shownSubtitle.ts';
import { FILM, UNSAID } from './smoke/shown-lines.mjs';

// Every four seconds: what is said, how we translate it, and what somebody else wrote under the film.
const TALK = [
  ['We have to leave before the sun comes up.', 'Kita harus pergi sebelum matahari terbit.', 'Kita harus berangkat sebelum fajar.'],
  ['Who put this umbrella in front of the door?', 'Siapa yang menaruh payung ini di depan pintu?', 'Siapa menaruh payung di depan pintu?'],
  ['The key is under the flower pot.', 'Kuncinya ada di bawah pot bunga.', 'Kuncinya di bawah pot bunga.'],
  ['Wait a moment.', 'Tunggu sebentar.', 'Tunggu.'],
  ['The train is two hours late because of the rain.', 'Keretanya terlambat dua jam karena hujan.', 'Kereta terlambat dua jam karena hujan.'],
  ['Do not forget to bring bread and milk.', 'Jangan lupa membawa roti dan susu.', 'Jangan lupa bawa roti dan susu.'],
  ['My sister lives in a house by the sea.', 'Kakakku tinggal di rumah tepi laut.', 'Kakakku tinggal di rumah tepi laut.'],
  ['I have never seen a place like this.', 'Aku belum pernah melihat tempat seperti ini.', 'Aku tak pernah melihat tempat seperti ini.'],
];
const line = (text, y, x = 0.5, h = 0.03) => ({ text, x: x - 0.2, y, w: 0.4, h });
const MENU = [line('Beranda', 0.02, 0.3), line('Film dan serial yang harus kamu tonton', 0.02, 0.7), line('Komentar: siapa yang di depan pintu', 0.95, 0.3)];
/** `under` gives the lines under the film for sentence i, or none. What was heard comes when it was said. */
function play(under, { from = 0, to = 24, s = new ShownSubtitle(['id', 'en']), also = () => [], hears = TALK } = {}) {
  const seen = [];
  for (let i = from; i < to; i++) {
    const [said, ours] = hears[i % hears.length];
    for (let k = 0; k < 16; k++) {
      const now = i * 4 + k / 4;
      if (k === 13) s.heard(now, said, ours);
      const r = s.read(now, [...MENU, ...also(i, k), ...(k < 12 ? under(i, k) : [])]);
      if (r && seen.at(-1)?.text !== r.text) seen.push({ ...r, i, late: k / 4 });
    }
  }
  return { s, seen };
}

{
  const { s, seen } = play((i) => [line(TALK[i % 8][2], 0.8)]);
  assert.equal(s.leads, true);
  assert.ok(seen[0].i <= 4, `believed after ${seen[0].i} sentences`);
  assert.ok(seen.every((x) => x.is === 'to' && x.text === TALK[x.i % 8][2]), 'the subtitle and nothing else');
  assert.ok(seen.slice(1).every((x) => x.late === 0), 'at once');
  assert.equal(seen.length, 24 - seen[0].i, 'each of them once');
}
{
  const { seen } = play((i) => { const w = TALK[i % 8][0].split(' '), n = w.length >> 1; return [line(w.slice(0, n).join(' '), 0.76), line(w.slice(n).join(' '), 0.795)]; });
  assert.ok(seen.length > 18 && seen.every((x) => x.is === 'from' && x.text === TALK[x.i % 8][0]), 'two lines are one text, in the language that is spoken');
}
{
  const { s, seen } = play(() => []);
  assert.deepEqual([s.leads, seen.length], [false, 0], 'a menu and comments are no subtitle');
}
{
  const ads = ['Beli satu gratis satu hari ini', 'Diskon besar untuk semua sepatu', 'Unduh sekarang juga di ponselmu', 'Gratis ongkir ke seluruh kota'];
  assert.equal(play((i) => [line(ads[i % 4], 0.8)]).s.leads, false, 'an advertisement that changes is none either');
  const { s } = play((i) => [line(TALK[i % 8][2], 0.8)]);
  const { seen } = play((i) => [line(ads[i % 4], 0.8)], { s, from: 24, to: 34 });
  assert.equal(s.leads, false, 'and ends the one that stood there');
  assert.ok(seen.length <= 6, `${seen.length} of it were taken for the subtitle`);
}
{
  const { s } = play((i) => [line(TALK[i % 8][2], 0.8)]);
  play(() => [], { s, from: 24, to: 30 });
  assert.equal(s.leads, false, 'switched off: back to what is heard');
  assert.ok(play((i) => [line(TALK[i % 8][2], 0.6)], { s, from: 30, to: 40 }).seen.length > 5, 'and found again, at another place');
}
{
  const { seen } = play((i) => [line(TALK[i % 8][0], 0.74), line(TALK[i % 8][2], 0.86, 0.5, 0.02)]);
  assert.ok(seen.slice(2).every((x) => x.is === 'to'), 'of two at once the one in the language wanted');
}
{
  // Read a little differently each time.
  const { seen } = play((i, k) => [line(k % 2 ? TALK[i % 8][2] : TALK[i % 8][2].replace('l', 'I').replace('.', ''), 0.8)]);
  assert.equal(seen.length, new Set(seen.map((x) => x.i)).size, 'not said twice');
}
assert.ok(same('Kuncinya ada di bawah pot bunga.', 'Kuncinya ada di bawah pot bunqa') && !same('Tunggu.', 'Tunggu sebentar.'));

// As wide as its text and in the middle, as a subtitle is; written so freely that few lines are like ours.
const wide = (text, y) => { const w = text.length * 0.011; return { text, x: 0.5 - w / 2, y, w, h: 0.03 }; };
const FREE = ['Ayo jalan selagi masih gelap.', 'Payung orang lain menghalangi.', 'Kuncinya di bawah pot.', 'Sabar.', 'Hujan bikin jadwal kacau semua.', 'Nanti mampir beli sarapan, ya.', 'Adikku punya rumah dekat pantai.', 'Baru kali ini ke sini.'];
{
  const { s, seen } = play((i) => [wide(FREE[i % 8], 0.8)]);
  assert.ok(s.leads && seen[0].i <= 3, `one line that fits is enough, after ${seen[0]?.i} sentences`);
  assert.ok(seen.every((x) => x.text === FREE[x.i % 8]), 'the subtitle and nothing else');
}
{
  // In the middle too, each of another length, but nobody says it.
  const ads = ['Beli satu gratis satu', 'Diskon besar untuk semua sepatu di toko', 'Unduh sekarang juga', 'Gratis ongkir ke seluruh kota, hari ini saja'];
  assert.equal(play((i) => [wide(ads[i % 4], 0.8)]).seen.length, 0, 'an advertisement is not taken for it');
}
{
  // A loud scene: hardly a word is heard rightly. Its look is enough, if the language is the right one.
  const NOISE = [['What we are gonna do recipe off.', 'Apa yang akan kita lakukan resep.'], ['You come in here, are walked.', 'Kau masuk ke sini, berjalan.'], ['Tingle of the hottie.', 'Kesemutan si seksi.']];
  const { s, seen } = play((i) => [wide(FREE[i % 8], 0.8)], { hears: NOISE });
  assert.ok(s.leads && seen[0].i <= 5, `by its look alone, after ${seen[0]?.i} lines`);
  assert.equal(seen.length, 24 - seen[0].i, 'and it is not left because we hear nonsense');
  assert.ok(seen.every((x) => x.is === 'to'));
  const French = ['Il pleut encore ce soir.', 'Prends donc ton manteau.', 'La gare ferme dans une heure.', 'Non.', 'Personne ne viendra nous chercher ici.', 'Viens vite.', 'Mon frère dort toujours.'];
  assert.equal(play((i) => [wide(French[i % 7], 0.8)], { hears: NOISE }).seen.length, 0, 'not one in a language that is neither spoken nor wanted');
  // A chat: the lines begin under each other.
  const chat = (i) => { const l = wide(FREE[i % 8], 0.8); return [{ ...l, x: 0.3 }]; };
  assert.equal(play(chat, { hears: NOISE }).seen.length, 0, 'not a chat');
}
{
  // It is lifted already while it is looked for, so it was seen at two heights before it was believed, and
  // comes down again in the middle of a line.
  const { s, seen } = play((i, k) => [wide(FREE[i % 8], i < 2 || (i > 9 && i < 13) || (i === 13 && k < 6) ? 0.72 : 0.8)]);
  assert.ok(s.leads && seen[0].i <= 3, `found after ${seen[0]?.i}`);
  assert.deepEqual(seen.map((x) => x.i), Array.from({ length: 24 - seen[0].i }, (_, k) => k + seen[0].i), 'each line once, none is lost');
}
{
  // The mouse moves: the player lifts the subtitle over its buttons, and lets it down again. Meanwhile
  // something is written in the picture itself, near the middle but large, or small and beside it.
  const { s, seen } = play((i) => [wide(TALK[i % 8][2], i % 6 > 2 ? 0.72 : 0.8)], { also: (i, k) => (i > 5 && k > 12 ? [{ text: 'TOKO', x: 0.47, y: 0.7, w: 0.08, h: 0.07 }, { text: 'BUKA', x: 0.55, y: 0.78, w: 0.04, h: 0.03 }] : []) });
  assert.equal(s.leads, true);
  assert.deepEqual(seen.map((x) => x.text), seen.map((x) => TALK[x.i % 8][2]), 'followed up and down, and nothing else is read');
  assert.equal(seen.length, 24 - seen[0].i, 'each of them once');
}
// Another language is burned into the picture, above our subtitle or right behind it: it is never taken for ours.
for (const [text, lang, ok] of [
  ['Hôm nay trời đẹp quá nhỉ?', 'id', false], ['Hôm nay trời đẹp quá nhỉ?', 'en', false], ['Kuncinya ada di bawah pot bunga.', 'id', true],
  ['Kemarin René minum kopi di teras rumah.', 'id', true], ['Ключ лежит под горшком.', 'en', false], ['Ключ лежит под горшком.', 'ru', true],
  ['La clé est sous le pot, déjà cassée.', 'fr', true], ['鍵は植木鉢の下にあります。', 'ja', true], ['鍵は植木鉢の下にあります。', 'id', false],
  ['열쇠는 화분 아래에 있어요.', 'ko', true], ['المفتاح تحت الأصيص.', 'ar', true], ['The key is here.', 'ko', false],
]) assert.equal(writtenIn(text, lang), ok, `${lang}: ${text}`);
{
  const burned = ['Chúng ta phải đi trước khi mặt trời mọc.', 'Ai để cái ô này trước cửa vậy?', 'Chìa khóa ở dưới chậu hoa.', 'Đợi một chút nhé.'];
  const above = play((i) => [line(TALK[i % 8][2], 0.8)], { also: (i, k) => (k < 12 ? [line(burned[i % 4], 0.76)] : []) });
  assert.ok(above.s.leads && above.seen.length > 18 && above.seen.every((x) => x.text === TALK[x.i % 8][2]), 'only the one we can read');
  play((i) => [line(burned[i % 4], 0.8)], { s: above.s, from: 24, to: 26 });
  assert.equal(above.s.leads, false, 'nothing but the other language: back to what is heard, soon');
}

// An advertisement of 32 seconds in the middle: speech, and no subtitle. After it one line will do.
for (const [col, is] of [[2, 'to'], [0, 'from']]) {
  const s = new ShownSubtitle(['id', 'en']), film = (i) => [line(TALK[i % 8][col], 0.8)];
  play(film, { to: 10, s });
  assert.ok(s.leads);
  play(() => [], { from: 10, to: 18, s });
  assert.equal(s.leads, false, 'let go of');
  const { seen } = play(film, { from: 18, to: 26, s });
  assert.ok(seen.length >= 6 && seen[0].i <= 19 && seen.every((x) => x.is === is), `found again at ${seen[0]?.i}, ${seen.length} lines`);
}

{
  // Two and a half hours: it does not lose its place, and keeps nothing of what is long gone.
  const { s, seen } = play((i) => [line(TALK[i % 8][2], 0.8)], { to: 2250 });
  assert.ok(seen.length >= 2245, `${seen.length} of 2250 lines`);
  assert.ok(s.places.length < 10 && s.places.every((p) => p.texts.length <= 8) && s.said.length < 10 && s.voiced.length < 10, 'nothing piles up');
}

// The made-up film of the smoke tests, three times over: its subtitle is found, and stays found.
for (const [is, col, menu] of [['to', 1, ['Film', 'Serial', 'Kategori']], ['from', 0, ['Films', 'Series', 'Categories']]]) {
  const s = new ShownSubtitle(['id', 'en']);
  let found = null;
  for (let i = 0; i < 30; i++) {
    const text = (FILM[i % 10] ?? UNSAID)[col], before = FILM[(i + 9) % 10];
    for (let k = 0; k < 14; k++) {
      const now = i * 3.5 + k / 4;
      if (k === 6 && i && before) s.heard(now, before[0], before[2]);
      const r = s.read(now, [...menu.map((m, j) => line(m, 0.03, 0.2 + j * 0.1)), ...(k < 12 ? [line(text, 0.8)] : [])]);
      if (s.leads) found ??= i;
      else assert.equal(found, null, `lost at ${i}`);
      if (found !== null && i > found && k === 1) assert.deepEqual([r?.text, r?.is], [text, is]);
    }
  }
  assert.ok(found !== null && found <= 5, `${is}: found at sentence ${found}`);
}

// The one that looks and speaks (src/services/shownFollower.ts), with a window made up here and a clock that is only counted.
registerHooks({
  resolve(name, context, next) {
    if (name.startsWith('@tauri-apps/')) return { url: 'data:text/javascript,export const invoke=(c,a)=>globalThis.answer(c,a);', shortCircuit: true };
    const file = name.startsWith('@/') ? fileURLToPath(new URL(`../src/${name.slice(2)}.ts`, import.meta.url)) : '';
    return existsSync(file) ? { url: pathToFileURL(file).href, shortCircuit: true } : next(name, context);
  },
});
let now = 0, n = 0;
const due = new Map(), real = { set: globalThis.setTimeout, clear: globalThis.clearTimeout, now: performance.now };
globalThis.setTimeout = (f, ms = 0) => { due.set(++n, { at: now + ms, f }); return n; };
globalThis.clearTimeout = (id) => due.delete(id);
performance.now = () => now;
const settle = () => new Promise((r) => setImmediate(r));
async function to(t) {
  for (;;) {
    await settle();
    const [id, next] = [...due].filter(([, x]) => x.at <= t).sort((a, b) => a[1].at - b[1].at)[0] ?? [];
    if (!next) break;
    now = Math.max(now, next.at);
    due.delete(id);
    next.f();
  }
  now = t;
}
const { ShownFollower } = await import('../src/services/shownFollower.ts');
/** One sentence every four seconds; its subtitle stands there for three of them, and it is heard as a whole after 3.3, or `heard`. */
async function follow(lang, { sentences = 24, until = sentences, broken = false, heard = 3300, front = () => 7 } = {}) {
  now = 0; due.clear();
  let standing = '', looks = 0, resting = false;
  const shown = [], said = [], before = []; // `before`: spoken by whoever listens
  globalThis.answer = async (c, { part, window, stay } = {}) => {
    if (c !== 'film_lines') return null;
    looks++;
    await new Promise((r) => setTimeout(r, 110));
    if (broken) throw new Error('not allowed');
    const here = [...MENU, ...(standing ? [line(standing, 0.8)] : [])].filter((l) => l.y >= part[0] && l.y + l.h <= part[0] + part[1]);
    // As src-tauri/src/film_lines.rs chooses; 7 is the film, anything else a window without one.
    const at = (stay && window) || front(Math.floor(now / 4000));
    return { window: at, lines: at === 7 ? here : [line('Rapat besok jam sembilan', 0.8)] };
  };
  const f = new ShownFollower({
    languages: ['id', 'en'], app: null, rests: () => resting,
    translate: async (text) => TALK.find((t) => t[0] === text)?.[1] ?? '?',
    show: (v) => shown.push([now, v]), say: (text) => said.push([now, text]),
  });
  const does = [];
  for (let i = 0; i < sentences; i++) {
    const talk = TALK[i % 8];
    does.push([i * 4000, () => { standing = i < until ? talk[lang] : ''; }], [i * 4000 + 3000, () => { standing = ''; }], [i * 4000 + heard, () => {
      const followed = f.leads;
      f.heard(talk[0], talk[1]);
      if (followed) return;
      f.spoken(talk[0], talk[1]);
      before.push(i);
    }]);
  }
  for (const [t, f] of does.sort((a, b) => a[0] - b[0])) { await to(t); f(); }
  await to(sentences * 4000);
  const { leads } = f;
  f.end();
  return { shown, said, before, looks, leads };
}
const lateBy = (list) => Math.max(...list.map(([t]) => t % 4000));
{
  const { shown, said, leads } = await follow(2);
  assert.ok(leads && said.length >= 18, `${said.length} spoken`);
  assert.equal(new Set(said.map(([t]) => Math.floor(t / 4000))).size, said.length, 'each once');
  assert.ok(said.every(([t, x]) => x === TALK[Math.floor(t / 4000) % 8][2]), 'the words of the film');
  assert.ok(lateBy(said) < 900, `spoken ${lateBy(said)}ms after it came up`);
  assert.ok(shown.every(([, v]) => v && v.out === ''), 'the film shows it, we do not show it again');
}
// Whoever listens speaks a sentence when it was said, this one when it is shown: where the one takes
// over from the other none is left out and none comes twice, however late it is heard.
for (const lang of [0, 2]) for (const heard of [3300, 4600, 5500, 6500]) {
  const { said, before } = await follow(lang, { heard });
  const own = said.map(([, x]) => TALK.findIndex((t) => x === t[lang ? 2 : 1]));
  assert.deepEqual([...before.map((i) => i % 8), ...own], Array.from({ length: 24 }, (_, i) => i % 8), `heard after ${heard} ms, spoken: ${before.length} and then ${own}`);
}
{
  const { shown, said } = await follow(0);
  const out = shown.filter(([, v]) => v?.out);
  assert.ok(out.length >= 18 && said.length >= 18, 'translated');
  assert.ok(out.every(([t, v]) => v.out === TALK[Math.floor(t / 4000) % 8][1]), 'each our translation');
  assert.ok(lateBy(out) < 600, `on the screen ${lateBy(out)}ms after it came up`);
}
{
  const { shown, said, leads, looks } = await follow(2, { sentences: 60, until: 0 });
  assert.deepEqual([shown, said, leads], [[], [], false], 'a film without one: nothing changes');
  assert.ok(looks < 330, `${looks} looks in four minutes`);
}
{
  const { shown, leads } = await follow(2, { sentences: 34, until: 20 });
  assert.equal(leads, false);
  assert.equal(shown.at(-1)[1], null, 'switched off in the film: back to what is heard');
}
{
  // Another window is in front when the first words are heard, the film comes later, and is covered in the end.
  const { said, leads } = await follow(2, { front: (i) => (i < 4 || i > 14 ? 3 : 7) });
  assert.ok(leads && said.length >= 13, `a film opened later: ${said.length} spoken`);
  assert.ok(said.every(([t, x]) => x === TALK[Math.floor(t / 4000) % 8][2]), 'and nothing of the other window');
}
assert.deepEqual((await follow(2, { broken: true })).shown, [], 'not allowed to look: nothing changes');
Object.assign(globalThis, { setTimeout: real.set, clearTimeout: real.clear });
performance.now = real.now;
console.log('shown subtitle: ok');
