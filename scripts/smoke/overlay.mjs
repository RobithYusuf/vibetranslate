#!/usr/bin/env node
/**
 * The overlay for streaming programs, whole: the app is started with it on, hears a recording in place of a
 * microphone (debug builds only), and a real browser opens its address as OBS does. Do the words arrive there,
 * and does nobody get them who does not know the key?
 * Run after live.mjs, whose model it uses: node scripts/smoke/overlay.mjs <the built app> <out folder>
 */
import { spawn, spawnSync } from 'node:child_process';
import { appendFileSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const [app, out] = process.argv.slice(2).map((p) => path.resolve(p));
const win = process.platform === 'win32', mac = process.platform === 'darwin', home = os.homedir();
const SAID = 'segera setelah permusuhan pecah britania memulai blokade laut jerman'.split(' ');
const KEY = 'smoke-test-0123456789', PAGE = `http://127.0.0.1:7790/?k=${KEY}`;
mkdirSync(out, { recursive: true });
const say = (line) => { console.log(line); appendFileSync(path.join(out, 'overlay.txt'), `${line}\n`); };
let failed = 0;
const check = (what, ok, more = '') => { if (!ok) failed++; say(`${ok ? 'ok  ' : 'FAIL'}  ${what}${more ? `  (${more})` : ''}`); };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const until = async (ms, test) => { const end = Date.now() + ms; for (;;) { const v = await test(); if (v || Date.now() > end) return v; await sleep(300); } };
const tool = path.join(out, 'tool.exe'); // built by smoke.mjs
const run = (...a) => spawnSync(tool, a.map(String), { encoding: 'utf8', timeout: 20_000 }).stdout.trim();
/** The status, with a host name of our choice (fetch does not allow that). */
const status = (where, host = '127.0.0.1:7790') => new Promise((done) => {
  const r = http.get({ host: '127.0.0.1', port: 7790, path: where, headers: { host } }, (a) => { done(a.statusCode); a.destroy(); });
  r.on('error', () => done(0));
  r.setTimeout(4000, () => { done(0); r.destroy(); });
});

const data = win ? path.join(process.env.APPDATA, 'id.vibetranslate.desktop') : mac ? path.join(home, 'Library/Application Support/id.vibetranslate.desktop') : path.join(home, '.local/share/id.vibetranslate.desktop');
const models = path.resolve(process.env.SMOKE_MODELS ?? 'smoke-models'), to = path.join(data, 'speech-models/live-id');
mkdirSync(to, { recursive: true });
for (const f of readdirSync(models)) copyFileSync(path.join(models, f), path.join(to, f));

// The sentence, three times, with quiet before it: the browser has to be there first.
const wav = readFileSync(path.join(here, 'live-id.wav')).subarray(44), n = wav.length / 2 | 0;
const loud = Buffer.alloc(n * 6);
for (let i = 0; i < n * 3; i++) { const a = wav.readInt16LE((i / 3 | 0) * 2), b = wav.readInt16LE(Math.min(n - 1, (i / 3 | 0) + 1) * 2); loud.writeInt16LE(Math.round(a + ((b - a) * (i % 3)) / 3), i * 2); }
const quiet = (s) => Buffer.alloc(s * 96_000);
const clip = path.join(out, 'overlay.pcm');
writeFileSync(clip, Buffer.concat([quiet(15), loud, quiet(4), loud, quiet(4), loud, quiet(8)]));

const log = win ? path.join(process.env.LOCALAPPDATA, 'id.vibetranslate.desktop/logs/diagnostics.log') : mac ? path.join(home, 'Library/Logs/id.vibetranslate.desktop/diagnostics.log') : path.join(home, '.local/share/id.vibetranslate.desktop/logs/diagnostics.log');
const read = () => { try { return readFileSync(log, 'utf8'); } catch { return ''; } };
const before = read().length, noted = () => read().slice(before).split('\n').filter((l) => / overlay /.test(l)).join('\n');
const child = spawn(app, ['--minimized'], { env: { ...process.env, VT_OVERLAY: KEY, VT_FAKE_MICROPHONE: clip }, stdio: ['ignore', 'inherit', 'inherit'] });
const browser = [
  'C:/Program Files/Google/Chrome/Application/chrome.exe', 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', '/usr/bin/google-chrome', '/usr/bin/chromium',
].find(existsSync);
const profile = mkdtempSync(path.join(os.tmpdir(), 'vt-overlay-'));
let chrome;
try {
  // The app switches it on, off and on again by itself (overlay.rs, for_a_test).
  const three = await until(90_000, () => noted().includes('switched on three times'));
  check('switched off and on again at once, it stands', three && !/not started|not over the screen|does not close/.test(noted()), noted().split('\n').map((l) => l.slice(20)).join(' / ').slice(0, 400));
  check('the page is there once the overlay is on', await until(60_000, async () => (await status(`/?k=${KEY}`)) === 200));
  check('without the key nobody hears anything', (await status('/words?k=wrong')) === 403 && (await status('/words')) === 403);
  check('nor under another name', (await status(`/words?k=${KEY}`, 'evil.example')) === 403);

  if (!browser) throw new Error('no browser on this machine');
  chrome = spawn(browser, ['--headless=new', '--remote-debugging-port=9333', `--user-data-dir=${profile}`, '--no-first-run', '--no-sandbox', '--window-size=1280,720', PAGE], { stdio: 'ignore' });
  const tab = await until(30_000, async () => (await fetch('http://127.0.0.1:9333/json').then((r) => r.json()).catch(() => [])).find((t) => t.type === 'page'));
  if (!tab) throw new Error('the browser did not open');
  const ws = new WebSocket(tab.webSocketDebuggerUrl);
  await new Promise((ok, no) => { ws.onopen = ok; ws.onerror = () => no(new Error('no way into the browser')); });
  const waiting = new Map(); let id = 0;
  ws.onmessage = ({ data }) => { const m = JSON.parse(data); waiting.get(m.id)?.(m.result); waiting.delete(m.id); };
  const ask = (method, params = {}) => new Promise((ok) => { waiting.set(++id, ok); ws.send(JSON.stringify({ id, method, params })); });
  // Every word that was ever there, noted by the page itself: looked at now and then, a quick one was missed on a slow machine.
  const watch = 'window.__all ??= (() => { const all = []; new MutationObserver(() => { const t = document.body.innerText.trim(); if (t && all.at(-1) !== t) all.push(t); }).observe(document.body, { subtree: true, childList: true, characterData: true }); return all; })(), window.__all.join(" ")';
  const ever = async () => String((await ask('Runtime.evaluate', { expression: watch }))?.result?.value ?? '').toLowerCase();
  const shown = async () => String((await ask('Runtime.evaluate', { expression: 'document.body.innerText' }))?.result?.value ?? '').toLowerCase();
  const seen = new Set();
  let most = 0, over = false;
  await until(90_000, async () => {
    const now = `${await shown()} ${await ever()}`;
    for (const w of SAID) if (now.includes(w)) seen.add(w);
    if (seen.size > most && seen.size >= 5 && most < 5) { await sleep(400); const s = await ask('Page.captureScreenshot', { format: 'png' }); if (s?.data) writeFileSync(path.join(out, 'overlay.png'), Buffer.from(s.data, 'base64')); }
    // The same words over the screen itself.
    if (seen.size >= 5 && !over && (win || mac)) {
      over = true;
      if (win) run('shot', path.join(out, 'overlay-screen.png')); else spawnSync('screencapture', ['-x', path.join(out, 'overlay-screen.png')]);
      if (existsSync(tool)) check('a click goes through them', run('probe', 300, 300) === 'yes');
    }
    most = seen.size;
    return seen.size >= SAID.length - 1;
  });
  check('what is said stands in the page', seen.size >= SAID.length - 1, `${seen.size} of ${SAID.length} words: ${[...seen].join(' ')}`);
  // Our own sentence, so it may be told what came of it.
  if (seen.size < SAID.length) say(`     ever shown: ${(await ever()).replace(/\s+/g, ' ').slice(0, 1500)}\n     ${noted().split('\n').map((l) => l.slice(11)).slice(-70).join('\n     ')}`);
  check('and goes away when nothing more is said', await until(40_000, async () => (await shown()).trim() === ''));
  // As TikTok LIVE Studio and others need it: our page on the web shows the one from this computer.
  await ask('Page.navigate', { url: `https://vibetranslate.web.id/live?k=${KEY}` });
  const inside = await until(20_000, async () => (await fetch('http://127.0.0.1:9333/json').then((x) => x.json()).catch(() => [])).find((t) => t.url.startsWith('http://127.0.0.1:7790/')) || (await ask('Runtime.evaluate', { expression: "document.querySelector('iframe') !== null" }))?.result?.value);
  check('the address with https shows it as well', Boolean(inside));
  ws.close();
} catch (e) {
  check('the overlay could be looked at', false, e.message);
} finally {
  chrome?.kill();
  child.kill();
}
await sleep(2500);
check('with the app gone the address is gone', (await status('/')) === 0);
// Once more, and this time the browser listens (src/hear): we are that browser.
{
  const app2 = spawn(app, ['--minimized'], { env: { ...process.env, VT_OVERLAY: KEY, VT_OVERLAY_BROWSER: '1' }, stdio: ['ignore', 'inherit', 'inherit'] });
  try {
    const was = noted().length;
    await until(90_000, () => noted().slice(was).includes('switched on three times'));
    check('the page that listens is there', (await status(`/hear?k=${KEY}`)) === 200);
    const give = (body, headers = { origin: 'http://127.0.0.1:7790' }) => new Promise((done) => {
      const r = http.request({ host: '127.0.0.1', port: 7790, path: `/heard?k=${KEY}`, method: 'POST', headers: { host: '127.0.0.1:7790', ...headers } }, (a) => { let s = ''; a.on('data', (d) => { s += d; }); a.on('end', () => done([a.statusCode, s])); });
      r.on('error', () => done([0, '']));
      r.end(JSON.stringify(body));
    });
    check('another page may not say what was heard', (await give({ open: 'x', works: true }, { origin: 'https://evil.example' }))[0] === 403);
    let got = '';
    const words = http.get({ host: '127.0.0.1', port: 7790, path: `/words?k=${KEY}`, headers: { host: '127.0.0.1:7790' } }, (a) => a.on('data', (d) => { got += d; }));
    words.on('error', () => {});
    await sleep(1500);
    const first = await give({ open: 'halo', works: true });
    for (const open of ['halo selamat', 'halo selamat siang']) { await sleep(300); await give({ open, works: true }); }
    await sleep(300);
    await give({ said: ['halo selamat siang semuanya'], open: '', works: true });
    check('it is told the language', first[0] === 200 && JSON.parse(first[1]).lang === 'id', first.join(' '));
    check('and its words stand in the overlay', await until(15_000, () => got.includes('"semuanya"')), got.slice(-300));
    words.destroy();
  } catch (e) {
    check('the browser could listen', false, e.message);
  } finally {
    app2.kill();
    await sleep(1500);
  }
}
rmSync(clip, { force: true });
try { rmSync(profile, { recursive: true, force: true }); } catch { /* still held by the browser */ }
say(failed ? `${failed} failed` : 'the overlay works here');
process.exit(failed ? 1 : 0);
