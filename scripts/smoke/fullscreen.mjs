#!/usr/bin/env node
/**
 * macOS: an app in full screen, and the voice popup over it. macOS keeps the ordinary windows of an app
 * with a Dock icon (ours, while Settings is open) out of it, and bringing such an app to the front takes
 * the user away to a desktop. So: is the popup there, is the other app still in full screen, and do the
 * words arrive in it? With Settings open and with it closed.
 * node scripts/smoke/fullscreen.mjs <the built app> <out folder>
 */
import { spawn, spawnSync } from 'node:child_process';
import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';

const [app, out] = process.argv.slice(2).map((p) => path.resolve(p));
mkdirSync(out, { recursive: true });
const tool = path.join(out, 'tool.exe'); // built by smoke.mjs, when that ran
if (!existsSync(tool)) {
  const r = spawnSync('swiftc', ['-O', '-o', tool, path.join(import.meta.dirname, 'tool.swift')], { encoding: 'utf8', timeout: 120_000 });
  if (r.status !== 0) { console.error(r.stderr); process.exit(1); }
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const until = async (ms, test) => {
  const end = Date.now() + ms;
  for (;;) {
    const v = await test();
    if (v || Date.now() > end) return v;
    await sleep(300);
  }
};
const read = (f) => { try { return readFileSync(f, 'utf8'); } catch { return ''; } };
const say = (line) => { console.log(line); appendFileSync(path.join(out, 'fullscreen.txt'), `${line}\n`); };
let failed = 0;
const check = (what, ok, more = '') => { if (!ok) failed++; say(`${ok ? 'ok  ' : 'FAIL'}  ${what}${more ? `  (${more})` : ''}`); };
const run = (...a) => spawnSync(tool, a.map(String), { encoding: 'utf8', timeout: 20_000 }).stdout.trim();
const shot = (name) => spawnSync('screencapture', ['-x', path.join(out, `15-full-${name}.png`)]);
/** The windows on the screen, the front first. */
const screen = () => run('screen').split('\n').filter(Boolean).map((l) => {
  const [who, level, at] = l.split('|');
  const [x, y, w, h] = at.split(' ').map(Number);
  return { who, level: Number(level), x, y, w, h };
});
const ours = (w) => w.who.toLowerCase() === 'vibetranslate';
const count = (what) => read(log).slice(before).split(what).length - 1;
const wide = Number(run('size')) * 2;

let asked = 0;
http.createServer((req, res) => {
  req.resume();
  req.on('end', async () => {
    const cors = { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*', 'access-control-allow-private-network': 'true' };
    if (req.method === 'OPTIONS') { res.writeHead(204, cors); return res.end(); }
    let reply = { success: true };
    if (req.url.includes('/status')) reply = { success: true, fallbackEnabled: true, available: true, models: [], defaultModel: 'smoke' };
    if (req.url === '/api/translate') { asked++; reply = { success: true, translatedText: 'SELAMAT', provider: 'smoke' }; }
    if (req.url === '/api/transcribe') { asked++; await sleep(500); reply = { success: true, text: 'this was spoken', language: 'en' }; }
    res.writeHead(200, { ...cors, 'content-type': 'application/json' });
    res.end(JSON.stringify(reply));
  });
}).listen(3000);

const settings = path.join(os.homedir(), 'Library/Application Support/id.vibetranslate.desktop/settings.json');
const log = path.join(os.homedir(), 'Library/Logs/id.vibetranslate.desktop/diagnostics.log');
const before = read(log).length;
mkdirSync(path.dirname(settings), { recursive: true });
const s = JSON.parse(read(settings) || '{}');
s.settings = { ...s.settings, uiLanguage: 'en', voicePopupPosition: 'notch', prefs: { ...s.settings?.prefs, popupSize: 'big', popupLook: 'wave', voicePopupMovable: false, welcomeDone: true } };
writeFileSync(settings, JSON.stringify(s));

const DICTATE = 'cmd+alt+shift+v', POPUP = 'cmd+alt+p';
const child = spawn(app, [], { stdio: 'inherit', env: { ...process.env, VT_FAKE_MICROPHONE: '1' } });
const text = path.join(out, 'full.txt');
try {
  await sleep(9000);
  for (const state of ['open', 'closed']) {
    const settings = () => screen().find((w) => ours(w) && w.level === 0 && w.w > 600);
    // Its red button: ⌘W went to whoever was in front by then.
    for (let i = 0; state === 'closed' && settings() && i < 3; i++) {
      const { x, y } = settings();
      run('click', x + 300, y + 14); await sleep(800);
      const now = settings() ?? { x, y };
      run('click', now.x + 27, now.y + 27); await sleep(1500);
    }
    const seen = Boolean(settings());
    check(`Settings is ${state}`, seen === (state === 'open'));
    const other = spawn(tool, ['edit', text, 'halo'], { env: { ...process.env, SMOKE_FULL: '1' } });
    const full = () => screen().some((w) => w.who === 'tool.exe' && w.level === 0 && w.w >= wide && w.x === 0);
    const alone = () => !screen().some((w) => w.who === 'Dock' && w.level < 0) || full();
    check('an app is in full screen', await until(12_000, full), JSON.stringify(screen().slice(0, 6)));
    await sleep(2500);
    shot(`${state}-before`);
    for (let i = 1; i <= 2; i++) {
      const n = asked, live = count('capturing after'), put = count('pasted chars');
      run('keys', DICTATE);
      const popup = await until(8000, () => screen().find((w) => ours(w) && w.level >= 25 && w.w > 300));
      // A second press before the microphone is live is ignored, and here that takes seconds.
      await until(15_000, () => count('capturing after') > live);
      await sleep(1500);
      const now = screen();
      shot(`${state}-hears-${i}`);
      check(`Settings ${state}, ${i}: the popup is over it`, popup && now.some((w) => ours(w) && w.level >= 25), JSON.stringify(now.slice(0, 5)));
      check(`Settings ${state}, ${i}: the app is still in full screen`, full() && alone());
      run('keys', DICTATE);
      await until(15_000, () => asked > n && count('pasted chars') > put);
      await sleep(2000);
      const words = read(text).toLowerCase();
      check(`Settings ${state}, ${i}: the words arrive in it`, words.split('this was spoken').length - 1 >= i, words);
      check(`Settings ${state}, ${i}: and it is in full screen afterwards, without the popup`, full() && !screen().some((w) => ours(w) && w.level >= 25));
    }
    // The translation of a selected text, over it as well.
    run('keys', 'cmd+a'); await sleep(400);
    run('keys', POPUP);
    const shown = await until(9000, () => screen().find((w) => ours(w) && w.level > 0 && w.w >= 360 && w.h > 90 && w.y > 60));
    await sleep(1500);
    shot(`${state}-translation`);
    check(`Settings ${state}: the translation is over it`, shown && full(), JSON.stringify(screen().slice(0, 5)));
    run('keys', 'esc'); await sleep(800);
    other.kill();
    await sleep(3000);
  }
} finally {
  child.kill();
  writeFileSync(path.join(out, 'fullscreen.log'), read(log).slice(before));
}
say(failed ? `${failed} of these failed` : 'the voice popup lies over an app in full screen');
process.exit(failed ? 1 : 0);
