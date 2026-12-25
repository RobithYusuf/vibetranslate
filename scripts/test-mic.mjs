#!/usr/bin/env node
/**
 * The microphone check: the marks (src/utils/micScore.ts), the boost it leads to, and what is learned
 * from one dictation to the next. And who is greeted in Indonesian. Run: node scripts/test-mic.mjs
 */
import assert from 'node:assert/strict';
import { MOST_BOOST, boostFor, learned, micScore } from '../src/utils/micScore.ts';
import { inIndonesia } from '../src/utils/inIndonesia.ts';

const mic = (voiceDb, noiseDb, clipped = 0, spokenMs = 4000) => ({ voiceDb, noiseDb, clipped, spokenMs });

// A laptop on a desk, a headset, a quiet but clean microphone: all fine as they are.
for (const h of [mic(-32, -64), mic(-18, -60), mic(-48, -80)]) {
  assert.equal(micScore(h).verdict, 'good');
  assert.equal(micScore(h).grade, 'great');
}
// A fan or people near: the closer to the voice, the worse. At 5 dB the recognisers began to miss words.
const noisy = [25, 15, 10, 5, 0].map((over) => micScore(mic(-30, -30 - over)));
noisy.slice(1).forEach((s, i) => assert.ok(s.score < noisy[i].score));
assert.equal(noisy[0].verdict, 'good');
assert.ok(noisy.slice(1).every((s) => s.verdict === 'noisy'));
assert.equal(noisy[3].grade, 'poor');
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
assert.equal(learned(undefined, first), first);
assert.equal(learned(first, mic(-20, -70, 0, 600)), first);
assert.equal(learned(first, mic(null, -70)), first);
assert.equal(learned(first, mic(-30, -60)).voiceDb, -37);
let h = first;
for (let i = 0; i < 12; i++) h = learned(h, mic(-25, -60));
assert.ok(Math.abs(h.voiceDb + 25) < 1 && boostFor(h) <= 6);

assert.ok(inIndonesia('Asia/Jakarta', ['en-US']));
assert.ok(inIndonesia('Asia/Bangkok', ['en-US', 'id-ID']));
assert.ok(inIndonesia('Europe/Amsterdam', ['id']));
assert.ok(!inIndonesia('Asia/Bangkok', ['th-TH', 'en-US']));
assert.ok(!inIndonesia('America/New_York', ['en-US', 'it']));
console.log('microphone check: ok');
