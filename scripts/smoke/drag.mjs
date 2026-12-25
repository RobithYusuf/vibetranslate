#!/usr/bin/env node
/**
 * macOS: the subtitle window with a real mouse. It lies over a film without the keyboard and is clear
 * where nothing is written, so what a page does in a browser proves nothing here: it could once be
 * taken only by its words. Is it moved from every place where one takes it, made wider by its edge,
 * closed by its button, and back at the same place the next time?
 * node scripts/smoke/drag.mjs <the built app> <out folder>
 */
import { spawn, spawnSync } from 'node:child_process';
import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const [app, out] = process.argv.slice(2).map((p) => path.resolve(p));
const here = import.meta.dirname;
mkdirSync(out, { recursive: true });
const tool = path.join(out, 'tool.exe'); // built by smoke.mjs, when that ran
if (!existsSync(tool)) {
  const r = spawnSync('swiftc', ['-O', '-o', tool, path.join(here, 'tool.swift')], { encoding: 'utf8', timeout: 120_000 });
  if (r.status !== 0) { console.error(r.stderr); process.exit(1); }
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const until = async (ms, test) => {
  const end = Date.now() + ms;
  for (;;) {
    const v = await test();
    if (v || Date.now() > end) return v;
    await sleep(400);
  }
};
const read = (f) => { try { return readFileSync(f, 'utf8'); } catch { return ''; } };
const say = (line) => { console.log(line); appendFileSync(path.join(out, 'drag.txt'), `${line}\n`); };
let failed = 0;
const check = (what, ok, more = '') => { if (!ok) failed++; say(`${ok ? 'ok  ' : 'FAIL'}  ${what}${more ? `  (${more})` : ''}`); };
const run = (...a) => spawnSync(tool, a.map(String), { encoding: 'utf8', timeout: 20_000 }).stdout.trim();
const shot = (name) => spawnSync('screencapture', ['-x', '-C', path.join(out, `${name}.png`)]);
/** [x, y, width, height] of the app's window that is about this wide, or null. */
const where = (width) => { const n = run('window', width).split(' ').map(Number); return n.length === 4 ? n : null; };
const pull = (x, y, dx, dy, rest = 200) => run('pull', ...[x, y, x + dx, y + dy, rest].map(Math.round));

const data = path.join(os.homedir(), 'Library/Application Support/id.vibetranslate.desktop');
const settings = path.join(data, 'settings.json');
const log = path.join(os.homedir(), 'Library/Logs/id.vibetranslate.desktop/diagnostics.log');
const before = read(log).length;
const noted = () => read(log).slice(before);
mkdirSync(data, { recursive: true });
const s = JSON.parse(read(settings) || '{}');
s.settings = { ...s.settings, uiLanguage: 'en', prefs: { ...s.settings?.prefs, welcomeDone: true } };
writeFileSync(settings, JSON.stringify(s));

const SUBTITLES = 'cmd+alt+shift+u';
const middle = Number(run('size'));
const child = spawn(app, [], { stdio: 'inherit', env: { ...process.env, VT_FAKE_SUBTITLES: 'Hello. How are you?' } });
try {
  await sleep(9000);
  run('keys', SUBTITLES);
  // The first time it asks for what it needs, in the wide box of its messages.
  const asks = await until(20_000, () => where(800));
  await sleep(1500);
  shot('14-drag-first');
  check('the subtitles open', asks);
  if (asks) {
    // Its Download button; the box stands at the lower edge of the window.
    if (!noted().includes('translator ready')) run('click', asks[0] + 664, asks[1] + asks[3] - 42);
    const words = await until(240_000, () => where(620));
    await sleep(3000);
    check('with words in them', words, noted().split('\n').filter((l) => / subtitle /.test(l)).slice(-3).join(' / '));
    if (words) {
      const far = [90, -70];
      const places = [
        ['the words', (w, h) => [70, h - 28]],
        ['the empty part beside them', (w, h) => [w * 0.6, h - 30]],
        ['the empty part above them', (w) => [w / 2 + 60, 9]],
        ['between the words and the buttons', (w, h) => [w - 130, h - 14]],
      ];
      for (const [i, [name, at]] of places.entries()) {
        const [x, y, w, h] = where(620) ?? words;
        const [px, py] = at(w, h);
        const [dx, dy] = i % 2 ? far.map((n) => -n) : far;
        if (i === 1) {
          run('point', Math.round(x + px), Math.round(y + py));
          await sleep(900);
          shot('14-drag-pointed-at');
          const pointer = run('cursor');
          run('point', 60, 400);
          await sleep(900);
          check('there the pointer is an open hand, and outside it is not', pointer === 'open' && run('cursor') !== 'open', `${pointer}, outside ${run('cursor')}`);
        }
        pull(x + px, y + py, dx, dy);
        await sleep(900);
        const now = where(620);
        check(`taken by ${name}, it moves with the mouse`, now && Math.abs(now[0] - x - dx) < 14 && Math.abs(now[1] - y - dy) < 14, `${[x, y]} -> ${now?.slice(0, 2)}, asked ${[dx, dy]}`);
      }
      // Taken at once, as one does: the frame that shows with the mouse is not drawn yet, and the window
      // is still clear there. Then the same on a Mac that has far too much to do.
      const grab = async (name, i) => {
        run('point', 60, 400);
        await sleep(1500);
        const [x, y, w, h] = where(620) ?? words;
        const [dx, dy] = i % 2 ? far.map((n) => -n) : far;
        pull(x + w * 0.6, y + h - 30, dx, dy, 0);
        await sleep(1500);
        const now = where(620);
        check(name, now && Math.abs(now[0] - x - dx) < 14 && Math.abs(now[1] - y - dy) < 14, `${[x, y]} -> ${now?.slice(0, 2)}, asked ${[dx, dy]}`);
      };
      for (let i = 0; i < 4; i++) await grab(`taken at once where it is clear, it moves (${i + 1} of 4)`, i);
      // Once in some times is still a window that cannot be moved.
      const far2 = [];
      for (let i = 0; i < 20; i++) {
        const [x, y, w, h] = where(620) ?? words;
        const [dx, dy] = i % 2 ? far.map((n) => -n) : far;
        pull(x + w * 0.4, y + h - 30, dx, dy, 60);
        await sleep(350);
        const now = where(620);
        if (!now || Math.abs(now[0] - x - dx) > 3 || Math.abs(now[1] - y - dy) > 3) far2.push(`${i + 1}: ${[x, y]} -> ${now?.slice(0, 2)}`);
      }
      check('twenty times one after the other, always as far as the mouse', !far2.length, far2.join('; '));
      // To the edges of the screen, where macOS likes to arrange windows: there and back again.
      for (const [name, tx, ty] of [['the menu bar', middle, 8], ['the left edge', 2, 500], ['the right edge', middle * 2 - 3, 500]]) {
        const [x, y, w, h] = where(620) ?? words;
        const [fx, fy] = [x + w * 0.4, y + h - 30];
        pull(fx, fy, tx - fx, ty - fy);
        await sleep(1200);
        const now = where(620), left = tx - w * 0.4, top = Math.max(0, ty - h + 30);
        check(`the mouse at ${name}: it is there, not where macOS puts it`, now && Math.abs(now[0] - left) < 5 && Math.abs(now[1] - top) < 5, `${now?.slice(0, 2)}, expected ${[left, top].map(Math.round)}`);
        if (now) pull(Math.max(now[0] + 20, 5), now[1] + now[3] - 30, x - now[0], y - now[1]);
        await sleep(900);
      }
      const busy = Array.from({ length: os.cpus().length * 4 }, () => spawn('sh', ['-c', 'while :; do :; done']));
      await sleep(4000);
      for (let i = 0; i < 4; i++) await grab(`and on an overloaded Mac (${i + 1} of 4, load ${os.loadavg()[0].toFixed(0)})`, i);
      busy.forEach((c) => c.kill('SIGKILL'));
      await sleep(3000);
      const at = where(620);
      if (at) {
        const [x, y, w, h] = at;
        pull(x + w - 4, y + h / 2, 60, 0);
        await sleep(900);
        const wide = where(740);
        check('pulled at its edge, it gets wider on both sides', wide && Math.abs(wide[0] - (x - 60)) < 8, `${at} -> ${wide}`);
        shot('14-drag-wider');
        if (wide) {
          run('point', wide[0] + 200, wide[1] + 60); await sleep(500);
          run('click', wide[0] + wide[2] - 29, wide[1] + 17); // above the words, on the right
          check('its button closes it', await until(6000, () => !where(740) && noted().includes('closed')));
          run('keys', SUBTITLES);
          // The box of the messages first, then the words again.
          const again = await until(30_000, () => where(740));
          await sleep(1500);
          const now = where(740) ?? again;
          check('the next time it is where it was left, and as wide', now && wide.every((n, i) => Math.abs(n - now[i]) < 6), `${wide} -> ${now}`);
          shot('14-drag-again');
        }
      }
    }
  }
} finally {
  child.kill();
}

// The recording popup, pulled out of the notch: it has to hang at the pointer where it was taken.
await sleep(2000);
const s2 = JSON.parse(read(settings) || '{}');
s2.settings = { ...s2.settings, voicePopupPosition: 'notch', prefs: { ...s2.settings?.prefs, popupSize: 'big', voicePopupMovable: true } };
writeFileSync(settings, JSON.stringify(s2));
const DICTATE = 'cmd+alt+shift+v';
const second = spawn(app, [], { stdio: 'inherit', env: { ...process.env, VT_FAKE_MICROPHONE: '1' } });
try {
  await sleep(8000);
  const wrong = [];
  let tried = 0;
  // Back to the top in the middle: the next time it is the notch again.
  const back = ([x, y]) => pull(x + 60, y + 14, middle - 230 - x, 2 - y);
  // smoke.mjs left it somewhere on the screen.
  run('keys', DICTATE);
  if (await until(6000, () => where(484) ?? where(460))) {
    await sleep(900);
    const left = where(460);
    if (left) back(left);
    await sleep(700);
  }
  run('keys', 'esc');
  await sleep(1500);
  for (let i = 0; i < 12; i++) {
    run('keys', DICTATE);
    const notch = await until(6000, () => where(484));
    if (!notch) {
      wrong.push(`${i + 1}: no notch, a popup at ${where(460)}`);
      if (wrong.length < 3) shot(`14-drag-no-notch-${wrong.length}`);
      if (wrong.length > 4) break;
      run('keys', 'esc');
      await sleep(1500);
      continue;
    }
    await sleep(900);
    tried++;
    const [x, y, w, h] = notch, from = [w / 2 + 60, h - 14];
    pull(x + from[0], y + from[1], -160, 260);
    await sleep(600);
    const now = where(460);
    const left = x + from[0] - 160 - 460 * (from[0] / w), top = y + from[1] + 260 - 114 * (from[1] / h);
    if (!now || Math.abs(now[0] - left) > 4 || Math.abs(now[1] - top) > 4) wrong.push(`${i + 1}: ${now?.slice(0, 2)} instead of ${[left, top].map(Math.round)}`);
    if (i === 0) shot('14-drag-out-of-the-notch');
    if (now) back(now);
    await sleep(700);
    if (i === 0) { say(`     put back at ${where(460)}`); shot('14-drag-put-back'); }
    run('keys', 'esc');
    await sleep(1200);
  }
  check(`pulled out of the notch ${tried} times, it hangs at the pointer where it was taken`, tried > 8 && !wrong.length, wrong.join('; '));
} finally {
  second.kill();
  writeFileSync(path.join(out, 'drag.log'), noted());
}
say(failed ? `${failed} of these failed` : 'the subtitle window can be used with the mouse');
process.exit(failed ? 1 : 0);
