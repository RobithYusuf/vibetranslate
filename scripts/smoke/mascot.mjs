#!/usr/bin/env node
/**
 * Windows and macOS: the bird on the screen, with a real mouse. Is it there, does a click beside it reach what lies
 * under its window, does it come out of the edge, go with the mouse and stay where it was left, open the app and
 * close it again, and be back at that place the next time? Does it come when it is called, and stay at its edge in every
 * size? And what does it cost while nobody touches it?
 * node scripts/smoke/mascot.mjs <the built app> <out folder>
 */
import { spawn, spawnSync } from 'node:child_process';
import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync, statSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const [app, out] = process.argv.slice(2).map((p) => path.resolve(p));
const win = process.platform === 'win32';
mkdirSync(out, { recursive: true });
const tool = path.join(out, 'tool.exe'); // built by smoke.mjs
if (!existsSync(tool)) { console.error('smoke.mjs has to run first'); process.exit(1); }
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
const say = (line) => { console.log(line); appendFileSync(path.join(out, 'mascot.txt'), `${line}\n`); };
let failed = 0;
const check = (what, ok, more = '') => { if (!ok) failed++; say(`${ok ? 'ok  ' : 'FAIL'}  ${what}${more ? `  (${more})` : ''}`); };
const run = (...a) => spawnSync(tool, a.map((v) => String(typeof v === 'number' ? Math.round(v) : v)), { encoding: 'utf8', timeout: 20_000 }).stdout.trim();
const shot = (name) => (win ? run('shot', path.join(out, `${name}.png`)) : spawnSync('screencapture', ['-x', '-C', path.join(out, `${name}.png`)]));
const box = (text) => { const n = text.split(' ').map(Number); return n.length === 4 && n.every(Number.isFinite) ? n : null; };
/** Its window: [x, y, width, height]. How wide it is says its size (src/mascot/Mascot.tsx). */
const WIDE = { Small: 360, Medium: 377, Large: 445 };
const bird = (size = 'Medium') => box(win ? run('wide', WIDE[size]) : run('window', WIDE[size]));
const press = (name, nth = 1) => (win ? run('press', `^${name}$`, nth) : run('press', name, path.basename(app), nth));
const settings = () => box(win ? run('window', 'VibeTranslate') : run('window', 1040)) ?? (win ? null : box(run('window', 1000)));
const pull = (x, y, tx, ty) => (win ? run('drag', x, y, tx, ty) : run('pull', x, y, tx, ty, 300));

const home = os.homedir();
const data = win ? path.join(process.env.APPDATA, 'id.vibetranslate.desktop') : path.join(home, 'Library/Application Support/id.vibetranslate.desktop');
const log = win ? path.join(process.env.LOCALAPPDATA, 'id.vibetranslate.desktop/logs/diagnostics.log') : path.join(home, 'Library/Logs/id.vibetranslate.desktop/diagnostics.log');
const before = read(log).length;
const noted = () => read(log).slice(before);
mkdirSync(data, { recursive: true });
const s = JSON.parse(read(path.join(data, 'settings.json')) || '{}');
s.settings = { ...s.settings, uiLanguage: 'en', prefs: { ...s.settings?.prefs, welcomeDone: true } };
writeFileSync(path.join(data, 'settings.json'), JSON.stringify(s));
writeFileSync(path.join(data, 'mascot.json'), JSON.stringify({ on: true }));

const middle = Number(run('size'));
let child;
const start = () => { child = spawn(app, ['--minimized'], { stdio: 'inherit' }); };
const stop = async () => { child.kill(); await sleep(2500); };
/** Processor time and memory of the app and the pages it has open, over ten seconds. */
const cost = async () => {
  if (win) return '';
  const all = () => spawnSync('ps', ['-axo', 'pid=,ppid=,time=,rss=,command='], { encoding: 'utf8' }).stdout.split('\n')
    .filter((l) => /vibetranslate|com\.apple\.WebKit/i.test(l) && !/smoke/.test(l)).map((l) => l.trim().split(/\s+/));
  const seconds = (t) => t.split(':').reduce((a, v) => a * 60 + Number(v), 0);
  const sum = (rows) => rows.reduce((a, r) => a + seconds(r[2]), 0);
  const a = sum(all());
  await sleep(10_000);
  const rows = all();
  return `${((sum(rows) - a) * 10).toFixed(1)} % of a processor, ${Math.round(rows.reduce((m, r) => m + Number(r[3]), 0) / 1024)} MB in ${rows.length} processes`;
};

run('point', 60, 400);
start();
try {
  const at = await until(30_000, bird);
  await sleep(3500);
  shot('17-mascot-edge');
  check('the bird is on the screen', at, noted().split('\n').filter((l) => /mascot/.test(l)).join(' / '));
  if (at) {
    const right = middle * 2, cy = at[1] + at[3] / 2;
    check('at the right edge, the first time, and wholly on the screen', Math.abs(at[0] + at[2] - right) < 4, `${at}, the screen ends at ${right}`);
    check('Settings is not open', !settings(), settings());
    check('a click beside it reaches what lies under its window', run('probe', at[0] + 30, at[1] + 40) === 'yes');
    // Until the app itself has started: that is not what the bird costs.
    await sleep(win ? 6000 : 20_000);
    shot('17-mascot-rests');
    say(`     left alone at the edge: ${await cost()}`);

    run('point', right - 12, cy);
    await sleep(1500);
    shot('17-mascot-buttons');

    // To the middle of the screen. The window slides until the bird is in its middle, so that is where to look for it.
    pull(right - 40, cy, middle, 330);
    await sleep(1500);
    const now = bird();
    check('it goes with the mouse', now && Math.abs(now[0] + now[2] / 2 - middle) < 45 && Math.abs(now[1] + now[3] / 2 - 330) < 45, `${at} -> ${now}, asked ${[middle, 330]}`);
    run('point', 60, 400);
    await sleep(1200);
    shot('17-mascot-flies');
    say(`     flying: ${await cost()}`);
    if (now) {
      const [x, y] = [now[0] + now[2] / 2, now[1] + now[3] / 2];
      run('point', x, y);
      await sleep(900);
      run('click', x, y);
      check('a click opens the app', await until(12_000, settings));
      await sleep(1500);
      shot('17-mascot-opened');
      // Left alone, Settings writes nothing: it once saved itself every other second, and a change came late.
      const kept = path.join(data, 'settings.json'), when = () => statSync(kept).mtimeMs;
      await sleep(4000);
      const was = when();
      await sleep(5000);
      check('left alone, nothing is saved again and again', when() === was, `${was} -> ${when()}`);
      run('click', x, y);
      check('another one puts it away', await until(8_000, () => !settings()));
      check('the bird is still there', bird());

      await stop();
      start();
      const again = await until(30_000, bird);
      await sleep(2500);
      const back = bird() ?? again;
      check('the next time it is where it was', back && Math.abs(back[0] - now[0]) < 6 && Math.abs(back[1] - now[1]) < 6, `${now} -> ${back}`);

      // Called from Settings it comes to the edge. Made smaller there its window once let go of the edge: the bird was cut
      // off, or could not be seen any more.
      run('click', x, y);
      await until(12_000, settings);
      await sleep(1500);
      const tab = press('Appearance');
      await sleep(1200);
      const asked = press('Call it here'), ends = (b) => b && Math.abs(b[0] + b[2] - right) < 4;
      await sleep(2200);
      check('it comes when it is called', asked === 'pressed' && ends(bird()), `${tab}, ${asked}: ${bird()}`);
      for (const size of ['Small', 'Large', 'Small', 'Medium']) {
        // The popups have a size too.
        let said = '';
        for (let n = 1; n <= 3; n++) { said = press(size, n); if (await until(2500, () => bird(size))) break; }
        await sleep(1500);
        check(`${size.toLowerCase()}, it is still at the edge`, ends(bird(size)), `${said}: ${bird(size)}, the screen ends at ${right}`);
        if (size !== 'Medium') shot(`17-mascot-${size.toLowerCase()}`);
      }
    }
  }
} finally {
  await stop();
  writeFileSync(path.join(data, 'mascot.json'), JSON.stringify({ on: false }));
  const more = noted().split('\n').filter((l) => /mascot|panicked|error/i.test(l)).slice(-8);
  if (more.length) say(more.join('\n'));
}
say(failed ? `${failed} failed` : 'all well');
process.exit(failed ? 1 : 0);
