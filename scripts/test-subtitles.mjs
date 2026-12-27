#!/usr/bin/env node
/**
 * The live subtitles (src/utils/subtitleFlow.ts) and the parts they are spoken in
 * (src/utils/speechCutter.ts), with a translator that only marks its text. Nothing said may be lost,
 * said twice or come in another order. Node strips the types itself. Run: node scripts/test-subtitles.mjs
 */
import assert from 'node:assert/strict';
import { RestingTranslator } from '../src/services/restingTranslator.ts';
import { AGAIN_MS, ASK_MS, OtherLanguage } from '../src/utils/otherLanguage.ts';
import { SpeechCutter } from '../src/utils/speechCutter.ts';
import { SteadyText, SubtitleFlow } from '../src/utils/subtitleFlow.ts';
import { OneYou } from '../src/utils/oneYou.ts';
import { plainSpeech } from '../src/utils/plainSpeech.ts';
import { GLANCE, PacedRows, Rows } from '../src/utils/rows.ts';
import { width } from '../src/utils/script.ts';

const wait = (ms) => new Promise((r) => setTimeout(r, ms));
/** One sentence, heard word by word. */
const grow = (s) => s.split(' ').map((_, i, all) => all.slice(0, i + 1).join(' '));
const plain = (s) => s.toLowerCase().replace(/[^a-z0-9 ]/g, '').replace(/\s+/g, ' ').trim();

// ---- parts of a language without spaces
{
  const talk = ['今日は新しい機能について説明しますが、最初に設定を開いてください。', 'この部分はとても長いので途中で区切らないと聞いている人が最初に何を言っていたのか忘れてしまうかもしれませんから短い部分に分けて話します。', 'はい。'];
  const c = new SpeechCutter('ja');
  const parts = [];
  for (const s of talk) {
    for (let i = 1; i <= s.length; i++) parts.push(...c.hear([], s.slice(0, i)));
    parts.push(...c.hear([s], ''));
  }
  assert.equal(parts.join(''), talk.join(''), 'every letter once, in order');
  assert.ok(parts.length > 4 && parts.every((p) => p.length <= 52), parts.join(' | '));
}
// ---- parts
{
  const talk = [
    'With a private blockchain, only authorized users can write to the chain.',
    "They're primarily used in enterprise use cases, and that is not what I'm going to be talking about today because with Web3 what you are almost always talking about is a public blockchain.",
    'Yes.',
    'So this is a sentence without any comma that goes on and on until nobody knows any more what the beginning of it was about at all really.',
  ];
  const c = new SpeechCutter('en');
  const parts = [];
  for (const s of talk) {
    for (const open of grow(s)) parts.push(...c.hear([], open));
    parts.push(...c.hear([s], ''));
  }
  assert.equal(plain(parts.join(' ')), plain(talk.join(' ')), 'every word once, in order');
  assert.ok(parts.every((p) => p.split(' ').length <= 20), 'no part is too long');
  assert.ok(parts.length >= 6, `cut into parts: ${parts.length}`);
}
{
  // The full stop turns out to be earlier than the part that was already given out.
  const c = new SpeechCutter('en');
  const a = c.hear([], 'Come to the lobby at eleven, and I thought, great, this is just the job for me, but then I');
  const b = c.hear(['Come to the lobby at eleven.'], 'And I thought, great, this is just the job for me, but then I saw it');
  const d = c.hear(['And I thought, great, this is just the job for me, but then I saw it was hard.'], '');
  assert.equal(plain([...a, ...b, ...d].join(' ')), 'come to the lobby at eleven and i thought great this is just the job for me but then i saw it was hard');
}
{
  // Heard like this: one long sentence that is taken apart afterwards, down to a single word.
  const c = new SpeechCutter('en');
  const rest = "we're not going to have death by PowerPoint this morning, and something else that I like to do, even though you may feel that your blood sugar levels are high, is I quite like prowling around";
  const parts = [];
  for (const o of grow(`That sort is always welcome something that I should say is that ${rest}`)) parts.push(...c.hear([], o));
  parts.push(...c.hear(['That sort is always welcome'], `something that I should say is that ${rest}`));
  parts.push(...c.hear(['something'], `that I should say is that ${rest} because`));
  parts.push(...c.hear(['that I should say is that'], `${rest} because I think`));
  parts.push(...c.hear([`${rest} because I think.`], ''));
  assert.equal(plain(parts.join(' ')), plain(`That sort is always welcome something that I should say is that ${rest} because I think`));
}
{
  // A word that was corrected after it was given out is not said again.
  const c = new SpeechCutter('en');
  const a = c.hear([], 'The first clerk was another rabbit, he came from the north');
  const b = c.hear(['The first clerk was another Robert, he came from the north.'], '');
  assert.equal(plain([...a, ...b].join(' ')), 'the first clerk was another rabbit he came from the north');
}

// ---- what is on the screen
{
  const s = new SteadyText();
  assert.equal(s.draft('Saya akan pergi'), '', 'one draft alone is a guess');
  assert.equal(s.draft('Saya akan pulang ke'), 'Saya akan', 'what two agree on');
  assert.equal(s.draft('Aku mau pulang ke rumah'), 'Saya akan', 'a draft that turned around changes nothing');
  assert.equal(s.draft('Aku mau pulang ke rumah saya'), 'Saya akan', 'not even twice');
  assert.equal(s.final('Aku akan pulang ke rumah.'), 'Saya akan pulang ke rumah.', 'the whole goes on from where it stands');
  assert.equal(s.draft('Besok kita'), '', 'the next one begins empty');
  s.draft('Besok kita makan'); s.draft('Besok kita makan siang');
  assert.equal(s.final('Besok kita makan!'), 'Besok kita makan!', 'only the mark is added');
}
{
  // The sentence ended earlier than it seemed: the words that are too many stay where they are.
  const s = new SteadyText();
  s.draft('Itu bagus. Tidak ada yang');
  assert.equal(s.draft('Itu bagus. Tidak ada yang perlu'), 'Itu bagus. Tidak ada');
  assert.equal(s.final('Itu bagus.'), 'Itu bagus. Tidak ada');
  assert.equal(s.joins, true);
  s.draft('Tidak ada yang perlu kamu');
  assert.equal(s.draft('Tidak ada yang perlu kamu takuti'), 'yang perlu', 'and are not shown twice');
  assert.equal(s.final('Tidak ada yang perlu kamu takuti.'), 'yang perlu kamu takuti.');
  assert.equal(s.joins, false);
}
{
  const s = new SteadyText();
  s.draft('Jenis yang mana'); s.draft('Jenis yang mana itu');
  assert.equal(s.final('Seperti di rumah.'), 'Seperti di rumah.', 'a wrong beginning is not finished with the end of another sentence');
}
{
  const views = [];
  let running = 0;
  const flow = new SubtitleFlow(async (s) => {
    assert.equal(++running, 1, 'one translation at a time');
    await wait(5);
    running--;
    if (s.startsWith('Bad')) throw new Error('engine');
    return `<${s}>`;
  }, (v) => views.push(structuredClone(v)));
  for (const o of grow('One two three four five six seven')) { flow.hear([], o); await wait(130); }
  const early = views.at(-1).open.out;
  assert.ok(early.startsWith('<One two'), `shown before the sentence is over: ${early}`);
  flow.hear(['One two three four five six seven.'], 'Eight');
  assert.equal(views.at(-1).blocks[0].out, early, 'the draft stays until the final translation is there');
  flow.hear(['Bad eight nine.', 'Ten eleven.'], '');
  await wait(60);
  const { blocks, open } = views.at(-1);
  assert.deepEqual(blocks.map((b) => b.said), ['One two three four five six seven.', 'Bad eight nine.', 'Ten eleven.']);
  assert.equal(blocks[0].out, '<One two three four five six seven.>');
  assert.equal(blocks[2].out, '<Ten eleven.>', 'a failed one does not stop the next');
  assert.equal(open.said, '');
  flow.clear();
  assert.equal(views.at(-1).blocks.length, 0);
  const n = views.length;
  flow.end();
  flow.hear(['Twelve.'], '');
  await wait(20);
  assert.equal(views.length, n, 'nothing after the end');
}
{
  const views = [];
  const flow = new SubtitleFlow(null, (v) => views.push(v));
  flow.hear(['Satu dua.'], 'tiga');
  assert.deepEqual([views[0].blocks[0].out, views[0].open.out], ['Satu dua.', 'tiga'], 'without a translator the words themselves');
}
{
  // "… on Earth?" and then nothing: the last word is there before the sentence is certain to be over.
  const views = [];
  const flow = new SubtitleFlow(async (s) => s.toUpperCase(), (v) => views.push(structuredClone(v)));
  for (const o of ['You forgot', 'You forgot me on', 'You forgot me on Earth?']) { flow.hear([], o); await wait(280); }
  assert.equal(views.at(-1).open.out, 'YOU FORGOT ME', 'the last word is a guess for a moment');
  await wait(250);
  assert.equal(views.at(-1).open.out, 'YOU FORGOT ME ON EARTH?');
  flow.hear([], 'I should');
  await wait(700);
  flow.hear([], 'I should just');
  await wait(700);
  assert.ok(!views.at(-1).open.out.includes('JUST'), 'an ordinary pause proves nothing');
  flow.end();
}
// ---- lines that can be read at one glance
{
  const long = 'Kita harus pergi sebelum fajar, karena jalan ke pelabuhan masih jauh dan perahunya tidak akan menunggu siapa pun. Bawa payungnya! Hujan bisa turun kapan saja.';
  const words = long.split(' '), rows = new Rows(), stood = new Map();
  let all = [];
  for (let n = 1; n <= words.length; n++) {
    all = rows.put([{ id: 1, text: words.slice(0, n).join(' ') }], GLANCE);
    assert.equal(all.map((r) => r.text).join(' '), words.slice(0, n).join(' '), 'every word once, in order');
    let k = 0;
    for (const r of all) for (const w of r.text.split(' ')) { assert.equal(stood.get(k) ?? r.at, r.at, `"${w}" stays in its line`); stood.set(k++, r.at); }
  }
  assert.ok(all.every((r) => width(r.text) <= GLANCE), all.map((r) => r.text).join(' | '));
  assert.ok(all.some((r) => r.text.startsWith('Bawa payungnya')), 'a sentence begins in a line of its own');
  // The last word of a sentence stays with the others when it is only a few letters too long, …
  const ended = (text, most) => new Rows().put([{ id: 1, text }], GLANCE, most).map((r) => r.text);
  assert.deepEqual(ended('ditangani seorang wanita muda sendirian.', 46), ['ditangani seorang wanita muda sendirian.']);
  // … but never runs out of a window that is narrower.
  assert.ok(ended('ditangani seorang wanita muda sendirian.', GLANCE).every((r) => width(r) <= GLANCE));
  const once = new Rows().put([{ id: 1, text: long }, { id: 2, text: 'Ya.' }], GLANCE);
  assert.ok(once.some((r) => r.text.endsWith('fajar,')), 'known at once, it is cut where one takes a breath');
  assert.deepEqual(once.at(-1), { of: 2, at: 0, text: 'Ya.' });
  assert.equal(new Rows().put([{ id: 1, text: '今日は新しい機能について説明しますが、最初に設定を開いてください。' }], GLANCE).map((r) => r.text).join(''), '今日は新しい機能について説明しますが、最初に設定を開いてください。');

  // All of it at once: no line is gone before it could be read, and the last one does not wait long.
  const seen = new Map(), began = performance.now();
  let at = [];
  const paced = new PacedRows((r) => {
    const now = performance.now(), two = r.slice(-2).map((x) => `${x.of}.${x.at}`);
    for (const k of at) if (!two.includes(k)) seen.get(k).push(now);
    for (const k of two) if (!seen.has(k)) seen.set(k, [now]);
    at = two;
  });
  paced.put([{ id: 1, text: long }], 80);
  await wait(4500);
  const total = new Rows().put([{ id: 1, text: long }], GLANCE).length;
  assert.equal(seen.size, total, 'every line was on the screen');
  for (const [k, [from, to]] of seen) assert.ok(to === undefined || to - from > 850, `line ${k} stood for ${Math.round(to - from)}ms`);
  const last = Math.max(...[...seen.values()].map(([from]) => from)) - began;
  assert.ok(last < 4000, `the last line after ${Math.round(last)}ms`);
  paced.put([], 80);
  assert.deepEqual(at, [], 'an empty screen is empty at once');

  // The film's own subtitle stood there for a while: what was heard meanwhile is over, only its end comes.
  const back = [];
  const after = new PacedRows((r) => back.push(r.map((x) => x.text)));
  after.put([{ id: 1, text: 'Bawa payungnya!' }], 80);
  after.rest();
  back.length = 0;
  after.put([{ id: 1, text: 'Bawa payungnya!' }, { id: 2, text: 'Keretanya terlambat dua jam.' }, { id: 3, text: 'Tunggu di sini.' }], 80);
  assert.deepEqual(back.map((r) => r.at(-1)), ['Tunggu di sini.'], 'not one old line after the other');
  after.end();
  paced.end();
}
{
  assert.equal(plainSpeech('Yeah, yeah, yeah, yeah, close the door.', 'en'), 'Yeah, yeah, close the door.');
  assert.equal(plainSpeech('No no no no no.', 'en'), 'No no.');
  assert.equal(plainSpeech('It is very, very cold.', 'en'), 'It is very, very cold.', 'twice is meant');
  assert.equal(plainSpeech('Um, I uh lost the key.', 'en'), 'I lost the key.');
  assert.equal(plainSpeech('Uh.', 'en'), 'Uh.', 'something is left');
  assert.equal(plainSpeech('Um dia, um homem e um cachorro.', 'pt'), 'Um dia, um homem e um cachorro.', 'a word in another language');
  assert.equal(plainSpeech('hahaha that that that is it', 'en'), 'hahaha that that is it');
}
{
  // Who looks for the subtitle of the film compares it with the whole sentence, not with the part of it
  // that stood on the screen when it ended.
  const views = [];
  const flow = new SubtitleFlow(async (s) => { await wait(20); return s.toUpperCase(); }, (v) => views.push(structuredClone(v)));
  for (const open of ['the train is', 'the train is two hours', 'the train is two hours late because']) { flow.hear([], open); await wait(700); }
  flow.hear(['the train is two hours late because of the rain.'], '');
  await wait(60);
  const [early, late] = [views.find((v) => v.blocks.length), views.at(-1)].map((v) => v.blocks[0]);
  assert.ok(early.out && early.final === undefined, `a part of it stands there: "${early.out}"`);
  assert.equal(late.final, 'THE TRAIN IS TWO HOURS LATE BECAUSE OF THE RAIN.');
  flow.end();
}
// ---- one word for "you"
{
  const film = new OneYou();
  assert.equal(film.put('You are a jerk', 'Kau brengsek.'), 'Kamu brengsek.');
  assert.equal(film.put('Why don', 'Mengapa Anda'), 'Mengapa kamu');
  assert.equal(film.put('Why don\'t you admit that you are', 'Mengapa Anda tidak mengakui bahwa kau takut?'), 'Mengapa kamu tidak mengakui bahwa kamu takut?');
  assert.equal(film.put('You have your robotics', '“Anda memiliki robotika Anda. Andalah orangnya.”'), '“Kamu memiliki robotika kamu. Kamulah orangnya.”');
  assert.equal(film.put('A standard', 'Standar andalan, pengakuan.'), 'Standar andalan, pengakuan.', 'only the whole word');
  const lecture = new OneYou();
  for (let i = 0; i < 6; i++) assert.equal(lecture.put(`Sentence ${i} for you`, 'Untuk Anda.'), 'Untuk Anda.');
  for (const said of ['And I want you to', 'And I want you to take', 'And I want you to take a moment']) assert.equal(lecture.put(said, 'Dan aku ingin kau'), 'Dan aku ingin Anda', 'the exception, also while it grows');
}
// ---- "this video is in …"
{
  let shown = null;
  const o = new OtherLanguage((l) => { shown = l; });
  o.hears('ja');
  assert.equal(shown, 'ja');
  o.names(null);
  assert.equal(shown, 'ja', 'YouTube knows nothing of the next video: what is heard still counts');
  o.names('ko');
  assert.equal(shown, 'ko', 'what YouTube says goes first');
  o.fits();
  assert.equal(shown, null, 'the captions fit: it was the right language');
  o.hears('ja');
  o.refuse();
  assert.equal(shown, null);
  o.hears('ja');
  assert.equal(shown, null, '"not now" is not asked again');
  o.hears(null);
  o.hears('es');
  assert.equal(shown, 'es', 'another one is');
  o.end();
}
{
  // Nobody answers: the question goes away, and comes again only when it goes on for long.
  const real = [setTimeout, clearTimeout], due = new Map();
  let now = 0, n = 0, shown = null, asked = 0;
  globalThis.setTimeout = (f, ms) => { due.set(++n, { at: now + ms, f }); return n; };
  globalThis.clearTimeout = (id) => due.delete(id);
  const pass = (ms) => {
    for (const end = now + ms; ; ) {
      const [id, next] = [...due].filter(([, x]) => x.at <= end).sort((a, b) => a[1].at - b[1].at)[0] ?? [];
      if (!next) { now = end; return; }
      now = next.at;
      due.delete(id);
      next.f();
    }
  };
  const o = new OtherLanguage((l) => { if (l && !shown) asked++; shown = l; });
  o.hears('ja');
  pass(ASK_MS - 1);
  assert.equal(shown, 'ja');
  pass(1);
  assert.equal(shown, null, 'it goes away by itself');
  pass(AGAIN_MS - 1);
  assert.equal(shown, null);
  pass(1);
  assert.equal(shown, 'ja', 'still that language after minutes: it is no song');
  o.hears(null);
  assert.equal(shown, null, 'the right language again: gone at once');
  o.hears('ja');
  assert.equal(shown, null, 'a second song does not bring it back');
  pass(60_000);
  o.hears(null);
  pass(3_600_000);
  assert.equal(asked, 2);
  o.hears('ja');
  pass(3_600_000);
  assert.equal(asked, 3, 'whoever does not answer is not asked for ever');
  o.names('ko');
  assert.equal(shown, 'ko');
  o.names(null);
  o.names('ko');
  assert.equal(shown, 'ko', 'another video is another question');
  o.end();
  assert.equal(due.size, 0);
  [globalThis.setTimeout, globalThis.clearTimeout] = real;
}
{
  // The translator leaves memory when there is nothing to translate, and comes back by itself.
  let started = 0, ended = 0, fail = false;
  const t = new RestingTranslator(async () => {
    if (fail) throw new Error('no model');
    started++;
    return { translate: async (x) => { await null; return `${x}!`; }, translateAll: async (x) => x, end: () => { ended++; } };
  });
  await t.wake();
  assert.deepEqual(await Promise.all([t.translate('a'), t.translate('b')]), ['a!', 'b!']);
  assert.equal(started, 1);
  const working = t.translate('c');
  assert.equal(t.rest(), false, 'not in the middle of a sentence');
  assert.equal(await working, 'c!');
  assert.equal(t.rest(), true);
  assert.equal(t.rest(), false, 'it rests already');
  assert.equal(await t.translate('d'), 'd!');
  assert.deepEqual([started, ended], [2, 1]);
  t.rest();
  fail = true;
  await assert.rejects(t.translate('e'));
  fail = false;
  assert.equal(await t.translate('f'), 'f!', 'one failure is not for ever');
  t.end();
  await assert.rejects(t.translate('g'));
  await null;
  assert.equal(ended, started, 'none stays behind');
}
console.log('subtitles: ok');
