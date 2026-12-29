#!/usr/bin/env node
/** The map of what somebody says (src/utils/wordMap.ts), with made-up dictations. Run: node scripts/test-word-map.mjs */
import assert from 'node:assert/strict';
import { REST, alike, daysOf, repeated, saidWith, sentencesOf, wordMapOf } from '../src/utils/wordMap.ts';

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

// What the user tidied: forms of one word become one, a hidden word is gone, the sentences are found all the same.
const forms = ['Perbaiki tombol server.', 'Perbaiki halaman.', 'Perbaiki lagi server.', 'Perbaikin tombol.', 'Perbaikin halaman server.', 'Perbaikin warna.', 'Perbaikan tombol selesai.', 'Perbaikan warna.', 'Perbaikan server.', 'Desain tombol.', 'Desain halaman.', 'Desain warna.'].map((t, i) => say(t, i));
const f = wordMapOf(forms);
assert.deepEqual(alike(f).map((g) => g.slice().sort()), [['perbaikan', 'perbaiki', 'perbaikin']]);
assert.deepEqual(alike(f, ['perbaiki', 'perbaikin', 'perbaikan']), [], 'asked once');
assert.deepEqual(alike(wordMapOf(['Desain desa.', 'Desain desa.', 'Desain desa.'].map((t, i) => say(t, i)))), [], 'a short stem says nothing');
const tidy = { same: { perbaikin: 'perbaiki', perbaikan: 'perbaiki' }, hidden: ['warna'] }, g = wordMapOf(forms, [{ name: 'Rapi', words: ['perbaiki'] }, { name: 'Tampilan', words: ['tombol', 'halaman', 'desain'] }], [], tidy);
assert.deepEqual([g.words.get('perbaiki').count, g.words.has('perbaikin'), g.words.has('warna')], [9, false, false]);
assert.equal(saidWith(forms, 'perbaiki', 20, ['perbaikin', 'perbaikan']).length, 9);
// By day: today last, one topic for each sentence, nothing older than asked for.
const now = new Date(2026, 11, 29, 9).getTime(), day = 864e5, when = [['Perbaiki server.', 0], ['Desain tombol halaman.', 0], ['Perbaikin server.', 1], ['Desain tombol.', 6], ['Perbaiki server.', 7], ['Oke.', 1]].map(([text, d]) => ({ at: now - d * day, app: 'Mail', text }));
const d7 = daysOf(when, g, now, 7, tidy), named = (n) => d7.topics[g.topics.findIndex((t) => t.name === n)].days;
assert.deepEqual([named('Tampilan'), named('Rapi')], [[1, 0, 0, 0, 0, 0, 1], [0, 0, 0, 0, 0, 1, 1]]);
assert.deepEqual(d7.said[6].map((s) => s.text), ['Perbaiki server', 'Desain tombol halaman']);
assert.equal(daysOf([{ at: new Date(2026, 11, 28, 23, 59).getTime(), app: '', text: 'Perbaiki' }], g, new Date(2026, 11, 29, 0, 1).getTime(), 2, tidy).topics.flatMap((t) => t.days).join(''), g.topics.map((t) => (t.name === 'Rapi' ? '10' : '00')).join(''), 'yesterday is yesterday two minutes later');

// A year of dictations is counted at once.
const many = Array.from({ length: 3000 }, (_, i) => say(all.map((a) => a.text).slice(i % 9, (i % 9) + 3).join(' ') + ` kata${i % 400}`, i));
const t0 = performance.now();
wordMapOf(many);
assert.ok(performance.now() - t0 < 1500, `${Math.round(performance.now() - t0)} ms`);
console.log(`word map: all checks ok (${Math.round(performance.now() - t0)} ms for 3000)`);
