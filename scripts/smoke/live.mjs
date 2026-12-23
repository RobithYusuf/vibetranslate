#!/usr/bin/env node
/**
 * Live text, with the real model in the app's own dictation process: does it write what was said,
 * on this system's processor? The model's inner loops are written per processor, so a Mac that
 * works says nothing about a PC. Run: node scripts/smoke/live.mjs <the built app> <out folder>
 *
 * live-id.wav is one sentence of the FLEURS test set (Google, CC BY 4.0,
 * https://huggingface.co/datasets/google/fleurs), as 16-bit audio.
 */
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { appendFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const [exe, out] = [resolve(process.argv[2]), resolve(process.argv[3])];
const SAID = 'segera setelah permusuhan pecah britania memulai blokade laut jerman'.split(' ');
mkdirSync(out, { recursive: true });
const say = (line) => { console.log(line); appendFileSync(join(out, 'live.txt'), `${line}\n`); };
let failed = 0;
const check = (ok, what) => { say(`${ok ? 'ok  ' : 'FAIL'} ${what}`); if (!ok) failed++; };

// The same files the app downloads, from the same list.
const list = readFileSync(join(here, '../../src-tauri/src/stt.rs'), 'utf8');
const spec = list.slice(list.indexOf('id: "live-id"')).split('ModelSpec {')[0];
const files = [...spec.matchAll(/url: "([^"]+)",\s*sha256: "([0-9a-f]{64})"/g)].map(([, url, sha]) => ({ url, sha }));
const dir = mkdtempSync(join(tmpdir(), 'vt-live-'));
for (const { url, sha } of files) {
  // As the app does: the server stumbles now and then.
  let answer;
  for (let i = 1; i <= 3; i++) {
    answer = await fetch(url);
    if (answer.ok) break;
    say(`     ${new URL(url).pathname.split('/').pop()}: HTTP ${answer.status}, time ${i}`);
    await new Promise((r) => setTimeout(r, 5000 * i));
  }
  const body = Buffer.from(await answer.arrayBuffer());
  const name = new URL(url).pathname.split('/').pop();
  check(createHash('sha256').update(body).digest('hex') === sha, `${name} is the file the app expects (${(body.length / 1e6).toFixed(1)} MB)`);
  writeFileSync(join(dir, name), body);
}

const app = spawn(exe, ['--speech-worker'], { stdio: ['pipe', 'pipe', 'ignore'] });
const waiting = [];
createInterface({ input: app.stdout }).on('line', (l) => { if (l.startsWith('@@vt ')) waiting.shift()?.(JSON.parse(l.slice(5))); });
app.on('exit', (code) => { while (waiting.length) waiting.shift()({ error: `the process ended (${code})` }); });
const call = (req) => new Promise((done) => { waiting.push(done); app.stdin.write(`${JSON.stringify(req)}\n`); });

const wav = readFileSync(join(here, 'live-id.wav')).subarray(44);
const silence = Buffer.alloc(3 * 32000);
async function dictate(pcm) {
  const shown = [];
  let slowest = 0;
  for (let i = 0; i < pcm.length; i += 3200) {
    const t = performance.now();
    const { text = '', error } = await call({ op: 'push', rate: 16000, pcm: pcm.subarray(i, i + 3200).toString('base64') });
    slowest = Math.max(slowest, performance.now() - t);
    if (error) return { shown, text: '', error, slowest };
    if (text && text !== shown.at(-1)) shown.push(text);
  }
  return { shown, slowest, ...(await call({ op: 'finish' })) };
}
const words = (s = '') => s.toLowerCase().match(/[\p{L}\d]+/gu) ?? [];
const right = (s) => SAID.filter((w) => words(s).includes(w)).length;

const t0 = performance.now();
const loaded = await call({ op: 'load', model: 'live-id', dir });
check(!loaded.error, `the model loads ${loaded.error ?? `in ${Math.round(performance.now() - t0)} ms`}`);
if (!loaded.error) {
  const start = performance.now();
  const a = await dictate(wav);
  const speed = wav.length / 32 / (performance.now() - start);
  check(right(a.text) >= SAID.length - 1, `writes what was said: ${JSON.stringify(a.text)} ${a.error ?? ''}`);
  check(right(a.shown.at(-1)) >= SAID.length / 2, `and while it is said: ${JSON.stringify(a.shown)}`);
  check(speed > 1, `keeps up: ${speed.toFixed(1)} times as fast as speech, slowest piece ${Math.round(a.slowest)} ms`);
  await call({ op: 'renew' });
  const b = await dictate(silence);
  check(!b.text && !b.shown.length, `writes nothing for silence: ${JSON.stringify([b.shown, b.text])}`);
  await call({ op: 'renew' });
  const c = await dictate(Buffer.concat([wav, silence]));
  check(c.text === a.text || (right(c.text) >= SAID.length - 1 && words(c.text).length <= SAID.length + 1), `adds nothing for the silence after it: ${JSON.stringify(c.text)}`);
}
app.stdin.end();
rmSync(dir, { recursive: true, force: true });
say(failed ? `${failed} failed` : 'live text works here');
process.exit(failed ? 1 : 0);
