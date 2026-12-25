#!/usr/bin/env node
/** Which text in the window of a film is its subtitle (src/utils/shownSubtitle.ts). Run: node scripts/test-shown.mjs */
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { ShownSubtitle, same } from '../src/utils/shownSubtitle.ts';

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
function play(under, { from = 0, to = 24, s = new ShownSubtitle(), also = () => [] } = {}) {
  const seen = [];
  for (let i = from; i < to; i++) {
    const [said, ours] = TALK[i % TALK.length];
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
/** One sentence every four seconds; its subtitle stands there for three of them, and it is heard as a whole after 3.3. */
async function follow(lang, { sentences = 24, until = sentences, broken = false } = {}) {
  now = 0; due.clear();
  let standing = '', looks = 0, resting = false;
  const shown = [], said = [];
  globalThis.answer = async (c, { part } = {}) => {
    if (c !== 'film_lines') return null;
    looks++;
    await new Promise((r) => setTimeout(r, 110));
    if (broken) throw new Error('not allowed');
    const here = [...MENU, ...(standing ? [line(standing, 0.8)] : [])].filter((l) => l.y >= part[0] && l.y + l.h <= part[0] + part[1]);
    return { window: 7, lines: here };
  };
  const f = new ShownFollower({
    languages: ['id', 'en'], app: null, rests: () => resting,
    translate: async (text) => TALK.find((t) => t[0] === text)?.[1] ?? '?',
    show: (v) => shown.push([now, v]), say: (text) => said.push([now, text]),
  });
  for (let i = 0; i < sentences; i++) {
    const talk = TALK[i % 8];
    standing = i < until ? talk[lang] : '';
    await to(i * 4000 + 3000);
    standing = '';
    await to(i * 4000 + 3300);
    f.heard(talk[0], talk[1]);
    await to(i * 4000 + 4000);
  }
  const { leads } = f;
  f.end();
  return { shown, said, looks, leads };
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
assert.deepEqual((await follow(2, { broken: true })).shown, [], 'not allowed to look: nothing changes');
Object.assign(globalThis, { setTimeout: real.set, clearTimeout: real.clear });
performance.now = real.now;
console.log('shown subtitle: ok');
