#!/usr/bin/env node
/**
 * The overlay for streaming programs: how a sentence becomes lines (src/overlay/lines.ts), what is told of
 * what was heard (src/services/overlayWords.ts), and what may be stored. Run: node scripts/test-overlay.mjs
 */
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
registerHooks({ resolve: (name, from, next) => next(name.startsWith('.') && !/\.\w+$/.test(name) ? `${name}.ts` : name, from) });
const { Lines, READ_MS, wordsOf } = await import('../src/overlay/lines.ts');
const { DEFAULT_LOOK, lookOf, variables } = await import('../src/overlay/look.ts');
const { ANIMATIONS, FONTS, PALETTES, STYLES } = await import('../src/overlay/design.ts');
const { OverlayWords } = await import('../src/services/overlayWords.ts');
const { SubtitleFlow } = await import('../src/utils/subtitleFlow.ts');
const fs = await import('node:fs');
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

// ---- word by word: a line fills up, then the next begins, and nothing goes back
{
  const l = new Lines(), all = wordsOf('one two three four five six seven');
  let last;
  for (let n = 1; n <= all.length; n++) last = l.put('a', all.slice(0, n), 3, n * 400);
  assert.deepEqual([last.key, last.words, last.next], ['a:6', ['seven'], null]);
  assert.deepEqual(l.put('a', ['ONE', ...all.slice(1)], 3, 3000).words, ['seven'], 'put right too late');
  assert.deepEqual(l.put('a', [...all.slice(0, 6), 'heaven'], 3, 3100).words, ['heaven'], 'put right in time');
  assert.equal(l.put('b', ['next'], 3, 3400).key, 'b:0');
  // Two at once: the end of the first is read before the second comes, and that may still grow meanwhile.
  l.put('b', ['next', 'one'], 3, 5000);
  let v = l.put('c', ['and'], 3, 5010);
  assert.deepEqual([v.key, v.words, v.next], ['b:0', ['next', 'one'], READ_MS - 10]);
  l.put('c', ['and', 'then'], 3, 5050);
  v = l.view(5000 + READ_MS);
  assert.deepEqual([v.key, v.words, v.next], ['c:0', ['and', 'then'], null]);
}
// ---- a whole sentence at once: each line stands long enough
{
  const l = new Lines(), all = wordsOf('one two three four five six seven');
  let v = l.put('a', all, 3, 1000);
  assert.deepEqual([v.words, v.next], [['one', 'two', 'three'], 3 * READ_MS]);
  v = l.view(1000 + v.next);
  assert.deepEqual(v.words, ['four', 'five', 'six']);
  v = l.view(1000 + 6 * READ_MS);
  assert.deepEqual([v.words, v.next], [['seven'], null]);
  assert.deepEqual(l.clear().words, []);
  assert.deepEqual(l.put('a', [...all, 'eight'], 3, 9000).words, ['eight'], 'after silence a new line');
}

// ---- what is told, from words as they are heard to a sentence that is over
{
  const told = [], w = new OverlayWords((t) => told.push(t), false), f = new SubtitleFlow(null, (v) => w.put(v));
  for (const open of ['Halo', 'Halo semua', 'Halo semuanya']) f.hear([], open);
  f.hear(['Halo semuanya.'], '');
  f.hear([], 'Apa');
  f.hear(['Apa kabar?'], 'Saya');
  const id = (t) => Number(t.sentence.split('.').pop());
  assert.deepEqual(told.map((t) => `${id(t)} ${t.words.join(' ')}`), ['1 Halo', '1 Halo semua', '1 Halo semuanya', '1 Halo semuanya.', '2 Apa', '2 Apa kabar?', '3 Saya']);
  assert.ok(told.every((t) => t.type === 'words' && t.under === ''));
}
{
  // A sentence that is over never comes back, however long the next one grows. It did, with every second word, until 1.0.139.
  const lines = new Lines(), shown = []; let t = 0;
  const w = new OverlayWords((m) => { let v = lines.put(m.sentence, m.words, 4, t); while (v.next !== null) v = lines.view(t += v.next); if (v.key !== shown.at(-1)) shown.push(v.key); }, false), f = new SubtitleFlow(null, (v) => w.put(v));
  const talk = [wordsOf('halo selamat siang semuanya'), wordsOf('hari ini kita coba subtitle yang bergerak di atas layar'), wordsOf('dan ini kalimat yang ketiga dengan beberapa kata lagi')];
  let over = [];
  for (const s of talk) { for (let n = 1; n <= s.length; n++) { t += 400; f.hear(over, s.slice(0, n).join(' ')); over = []; } over = [`${s.join(' ')}.`]; }
  t += 400; f.hear(over, '');
  assert.equal(new Set(shown).size, shown.length, `no line twice: ${shown.join(' ')}`);
  assert.equal(new Set(shown.map((k) => k.split(':')[0])).size, 3);
  // Nor when somebody tells it all the same, and after a new beginning the first sentence is a new one.
  const l = new Lines(); l.put('a', ['one'], 4, 0); l.put('b', ['two'], 4, 1000);
  assert.deepEqual(l.put('a', ['one', 'more'], 4, 2000).words, ['two']);
  const names = []; for (let i = 0; i < 2; i++) { const g = new SubtitleFlow(null, (v) => o.put(v)), o = new OverlayWords((m) => names.push(m.sentence), false); g.hear([], 'Halo'); await wait(3); }
  assert.notEqual(names[0], names[1]);
}
{
  // Translated, with the words themselves under it, and never more of those than fit in a line.
  const told = [], w = new OverlayWords((t) => told.push(t), true), f = new SubtitleFlow(async (t) => t.toUpperCase(), (v) => w.put(v));
  const long = 'satu dua tiga empat lima enam tujuh delapan sembilan sepuluh sebelas dua belas tiga belas.';
  f.hear([long], '');
  await wait(20);
  assert.equal(told.at(-1).words.join(' '), long.toUpperCase());
  assert.ok(told.at(-1).under.length <= 62 && told.at(-1).under.startsWith('… ') && told.at(-1).under.endsWith('tiga belas.'));
  assert.ok(JSON.stringify(told.at(-1)).split('\n').length === 1, 'one line of the stream');
}

// ---- whatever was stored can be drawn, and every style has its file
assert.deepEqual(lookOf(null), DEFAULT_LOOK);
assert.deepEqual(lookOf({ style: 'x', fontSize: 9000, wordsPerLine: NaN, position: 7, font: {}, uppercase: 'yes' }), { ...DEFAULT_LOOK, fontSize: 160 });
assert.equal(lookOf({ style: 'neon', palette: 'laut' }).style, 'neon');
assert.ok(Object.values(variables(DEFAULT_LOOK)).every((v) => v && !/undefined|NaN/.test(v)));
const css = fs.readFileSync(new URL('../src/overlay/caption.css', import.meta.url), 'utf8'), moves = fs.readFileSync(new URL('../src/overlay/animations.css', import.meta.url), 'utf8'), letters = fs.readFileSync(new URL('../src/overlay/fonts.css', import.meta.url), 'utf8');
for (const s of STYLES) assert.ok(css.includes(`./styles/${s.id}.css`) && fs.existsSync(new URL(`../src/overlay/styles/${s.id}.css`, import.meta.url)), s.id);
for (const a of ANIMATIONS) assert.ok(a.id === 'none' || moves.includes(`.cap-anim-${a.id}`), a.id);
for (const f of FONTS) assert.ok(letters.includes(`font-family: ${f.family.split(',')[0]}`), f.id);
for (const x of [...STYLES, ...ANIMATIONS, ...PALETTES]) assert.ok(x.label.id && x.label.en, x.id);
console.log('overlay: all checks ok');
