#!/usr/bin/env node
/**
 * The microphone check: the marks (src/utils/micScore.ts), the boost it leads to, and what is learned
 * from one dictation to the next. And who is greeted in Indonesian. Run: node scripts/test-mic.mjs
 */
import assert from 'node:assert/strict';
import { MOST_BOOST, boostFor, learned, loudness, micScore, shareOf, softer, waveHeight, wordsRead } from '../src/utils/micScore.ts';
import { inIndonesia } from '../src/utils/inIndonesia.ts';

const mic = (voiceDb, noiseDb, clipped = 0, spokenMs = 4000) => ({ voiceDb, noiseDb, clipped, spokenMs });

// A laptop on a desk, a headset, a quiet but clean microphone: all fine as they are.
for (const h of [mic(-32, -64), mic(-18, -60), mic(-48, -80)]) {
  assert.equal(micScore(h).verdict, 'good');
  assert.equal(micScore(h).grade, 'great');
}
// A fan or people near: the closer to the voice, the worse. From 7 dB on every word was right, at 3 dB
// half of them and fewer (measured with the small models on the sentence of the check).
const noisy = [18, 12, 7, 5, 3, 0].map((over) => micScore(mic(-30, -30 - over)));
noisy.slice(1).forEach((s, i) => assert.ok(s.score < noisy[i].score));
assert.deepEqual(noisy.map((s) => s.grade), ['great', 'great', 'good', 'fair', 'poor', 'poor']);
assert.ok(noisy.slice(2).every((s) => s.verdict === 'noisy'));

// What was understood counts most. Seen on 2026-12-26: voice -50, room -56 dB, every dictation right,
// and the check said 39 of 100.
const seen = mic(-50, -56);
assert.equal(micScore(seen, 1).grade, 'great');
assert.ok(micScore(seen, 0.9).score < micScore(seen, 1).score && micScore(seen, 0.5).grade === 'poor');
assert.notEqual(micScore(mic(-30, -70), 0.6).verdict, 'good');

// Which words those were.
const sentence = 'Halo, saya sedang mengecek mikrofon. Semoga suara saya terdengar jelas dari sini.';
const wrong = (text) => wordsRead(sentence, text)?.filter((w) => !w.ok).map((w) => w.word);
assert.deepEqual(wrong('halo saya sedang mengecek mikropon semoga suara saya terdengar jelas dari sini'), []);
assert.deepEqual(wrong('Saya sedang mengecek mikrofon. Semoga suara saya tergelar jelas dari sini.'), ['Halo,', 'terdengar']);
assert.deepEqual(wrong('eh halo saya sedang sedang mengecek mikrofon semoga suara saya terdengar dari sini ya'), ['jelas']);
assert.equal(wordsRead(sentence, 'satu dua tiga empat lima'), null);
assert.equal(wordsRead(sentence, ''), null);
assert.equal(wordsRead(sentence, sentence).length, 12);

// Not one word of it: said something else into a good microphone, or lost among people talking.
const lost = (h) => micScore(h, shareOf(h, wordsRead(sentence, 'satu dua tiga'), 'satu dua tiga'));
assert.equal(lost(mic(-28, -60)).grade, 'great');
assert.equal(lost(mic(-48, -54)).grade, 'poor');
assert.equal(shareOf(seen, null, null), null); // no model on this computer: the sound alone

// Louder is taller, step by step, all the way: a whisper low, the usual voice about half way, a shout at the top.
const tall = [-58, -50, -40, -30, -20, -14].map(waveHeight);
tall.slice(1).forEach((v, i) => assert.ok(v - tall[i] > 0.1, `${tall}`));
assert.ok(tall[0] === 0 && tall[5] === 1 && waveHeight(-28) > 0.55 && waveHeight(-28) < 0.75);
assert.ok(waveHeight(-120) === 0 && waveHeight(6) === 1);

// Between the two lines, and softer than usual.
assert.deepEqual([-50, -45, -30, -12, -8].map(loudness), ['faint', 'fits', 'fits', 'fits', 'loud']);
assert.equal(softer(seen, -28), 22);
assert.equal(softer(seen, -44), null);
assert.equal(softer(seen, undefined), null);
// Cut off: half of it still reads well, nearly all of it does not.
assert.equal(micScore(mic(-6, -50, 0.5)).verdict, 'cut');
assert.equal(micScore(mic(-6, -50, 0.5)).grade, 'good');
assert.ok(micScore(mic(-3, -50, 0.95)).score <= 50);
assert.equal(micScore(mic(-64, -98)).verdict, 'faint');
// Nobody there, or nothing at all.
assert.equal(micScore(mic(null, -60, 0, 0)).verdict, 'unheard');
assert.equal(micScore(mic(null, -100, 0, 0)).verdict, 'dead');
for (let v = -100; v <= 0; v += 5) for (let n = -100; n <= 0; n += 5) for (const c of [0, 0.3, 1]) {
  const { score } = micScore(mic(v, n, c));
  assert.ok(score >= 1 && score <= 100, `${v} ${n} ${c}: ${score}`);
}

// The boost: as much as the voice needs, never so much that the room is heard, never past the end.
assert.equal(boostFor(mic(-35, -70)), 15);
assert.equal(boostFor(mic(-35, -48)), 8);
assert.equal(boostFor(mic(-15, -70)), 0);
assert.equal(boostFor(mic(-40, -35)), 0);
assert.equal(boostFor(mic(-60, -95)), MOST_BOOST);
assert.equal(boostFor(mic(null, -60)), 0);

// Learning: slowly, and not from a word or two.
const first = mic(-40, -70);
assert.deepEqual(learned(undefined, first), { ...first, usualDb: -40 });
assert.equal(learned(first, mic(-20, -70, 0, 600)), first);
assert.equal(learned(first, mic(null, -70)), first);
assert.equal(learned(first, mic(-30, -60)).voiceDb, -37);
let h = first;
for (let i = 0; i < 12; i++) h = learned(h, mic(-25, -60));
assert.ok(Math.abs(h.voiceDb + 25) < 1 && boostFor(h) <= 6);
// The usual follows slowly: after two soft dictations it is still known that they are.
let day = learned(undefined, mic(-28, -60));
for (let i = 0; i < 2; i++) day = learned(day, mic(-50, -56));
assert.ok(softer(mic(-50, -56), day.usualDb) >= 15 && day.voiceDb < -36);

assert.ok(inIndonesia('Asia/Jakarta', ['en-US']));
assert.ok(inIndonesia('Asia/Bangkok', ['en-US', 'id-ID']));
assert.ok(inIndonesia('Europe/Amsterdam', ['id']));
assert.ok(!inIndonesia('Asia/Bangkok', ['th-TH', 'en-US']));
assert.ok(!inIndonesia('America/New_York', ['en-US', 'it']));
console.log('microphone check: ok');
