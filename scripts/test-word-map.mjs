#!/usr/bin/env node
/** The map of what somebody says (src/utils/wordMap.ts), with made-up dictations. Run: node scripts/test-word-map.mjs */
import assert from 'node:assert/strict';
import { REST, repeated, saidWith, sentencesOf, wordMapOf } from '../src/utils/wordMap.ts';

const say = (text, i, app = 'Mail') => ({ at: 1_000_000 - i, app, text });
const code = ['Server baru harus di-deploy sebelum rilis.', 'Deploy ke server gagal lagi, cek database dulu.', 'Rilis versi baru setelah deploy.', 'Database di server penuh.', 'Tolong cek servernya sama database.', 'Rilis besok, deploy malam ini.'];
const meet = ['Rapat bahas harga lisensi.', 'Harga lisensi jadi berapa?', 'Catatan rapat soal lisensi dikirim ke pelanggan.', 'Pelanggan tanya harga lagi.', 'Rapat sama pelanggan hari Jumat.', 'Lisensi buat pelanggan lama.'];
const all = [...code, ...meet].map((t, i) => say(t, i));

assert.deepEqual(sentencesOf('Versi 1.0.4 keluar. Oke? Ya!\nBaris'), ['Versi 1.0.4 keluar', 'Oke', 'Ya', 'Baris']);
const m = wordMapOf(all);
assert.equal(m.words.get('server').count, 4, 'with "servernya"');
assert.deepEqual([m.words.get('deploy').count, m.words.has('di-deploy')], [4, false]);
assert.deepEqual(['rapat', 'jumat'].map((w) => wordMapOf(all, [], ['jumat']).words.get(w).text), ['rapat', 'Jumat'], 'a capital only where it belongs');
assert.ok(!m.words.has('servernya') && !m.words.has('yang') && !m.words.has('sebelum') && !m.words.has('lagi'));
assert.equal(m.words.get('server').with.get('database'), 3);
// Two subjects, each in its own topic, and every word in exactly one.
const topic = (w) => m.words.get(w).topic;
assert.equal(new Set(['server', 'deploy', 'database', 'rilis'].map(topic)).size, 1);
assert.equal(new Set(['rapat', 'harga', 'lisensi', 'pelanggan'].map(topic)).size, 1);
assert.notEqual(topic('server'), topic('rapat'));
assert.equal(m.topics.flatMap((t) => t.words).length, m.words.size);
assert.ok(m.topics.every((t) => t.name && /^[A-Z\u0000]/.test(t.name)));
assert.deepEqual(wordMapOf(all).topics.map((t) => t.name), m.topics.map((t) => t.name), 'the same every time');

// Named by the AI: its groups, the rest apart, words it made up are nowhere.
const n = wordMapOf(all, [{ name: 'Kode', words: ['Server', 'deploy', 'kubernetes'] }, { name: 'Leer', words: ['nichts'] }]);
assert.deepEqual([n.topics[0].name, n.topics[0].words.map((w) => w.key).sort()], ['Kode', ['deploy', 'server']]);
assert.deepEqual([n.topics.length, n.topics[1].name], [2, REST]);
assert.ok(wordMapOf(all, [], ['jumat']).words.has('jumat'), 'said once, but wanted');

assert.deepEqual(saidWith(all, 'server', 2).map((s) => s.text), ['Server baru harus di-deploy sebelum rilis', 'Deploy ke server gagal lagi, cek database dulu']);
assert.equal(saidWith(all, 'server').length, 4);
assert.equal(saidWith(all, 'deploy').length, 4, 'with "di-deploy"');
const often = ['Tolong rapikan kodenya lalu jalankan semua tes.', 'tolong rapikan kodenya, lalu jalankan semua tes', 'Tolong rapikan kodenya lalu jalankan semua tes!', 'Oke lanjut.', 'Oke lanjut.', 'Oke lanjut.'].map((t, i) => say(t, i));
assert.deepEqual(repeated(often).map((r) => [r.text, r.times]), [['Tolong rapikan kodenya lalu jalankan semua tes', 3]]);
assert.deepEqual(repeated(often, ['Tolong rapikan kodenya lalu jalankan semua tes.']), [], 'it is a quick text already');
for (const none of [[], [say('', 0)], [say('ya ya ya. 12 12 12', 0)]]) assert.deepEqual([wordMapOf(none).topics, repeated(none)], [[], []]);

// A year of dictations is counted at once.
const many = Array.from({ length: 3000 }, (_, i) => say(all.map((a) => a.text).slice(i % 9, (i % 9) + 3).join(' ') + ` kata${i % 400}`, i));
const t0 = performance.now();
wordMapOf(many);
assert.ok(performance.now() - t0 < 1500, `${Math.round(performance.now() - t0)} ms`);
console.log(`word map: all checks ok (${Math.round(performance.now() - t0)} ms for 3000)`);
