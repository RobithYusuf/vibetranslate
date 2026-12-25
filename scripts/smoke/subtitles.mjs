#!/usr/bin/env node
/**
 * Windows: the subtitles as somebody uses them for the first time. Open them by their shortcut,
 * press Download, let the computer say something, and read what the window makes of it. Then an app
 * in which the shortcuts must stand aside. Needs a sound card (smoke.yml puts a made-up one there).
 * Run after smoke.mjs: node scripts/smoke/subtitles.mjs <the built app> <out folder>
 */
import { spawn, spawnSync } from 'node:child_process';
import { appendFileSync, existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';

const [app, out] = process.argv.slice(2).map((p) => path.resolve(p));
const tool = path.join(out, 'tool.exe'); // built by smoke.mjs
const program = path.basename(app, '.exe');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const until = async (ms, test) => {
  const end = Date.now() + ms;
  for (;;) {
    const v = await test();
    if (v || Date.now() > end) return v;
    await sleep(500);
  }
};
const read = (f) => { try { return readFileSync(f, 'utf8'); } catch { return ''; } };
const say = (line) => { console.log(line); appendFileSync(path.join(out, 'subtitles.txt'), `${line}\n`); };
let failed = 0;
const check = (what, ok, more = '') => { if (!ok) failed++; say(`${ok ? 'ok  ' : 'FAIL'}  ${what}${more ? `  (${more})` : ''}`); };
const run = (...a) => spawnSync(tool, a, { encoding: 'utf8', timeout: 40_000 }).stdout.trim();
const shot = (name) => run('shot', path.join(out, `${name}.png`));
const speak = (text) => spawn('powershell', ['-NoProfile', '-Command', `(New-Object -ComObject SAPI.SpVoice).Speak('${text}') | Out-Null`]);

const data = path.join(process.env.APPDATA, 'id.vibetranslate.desktop');
const settings = path.join(data, 'settings.json');
const log = path.join(process.env.LOCALAPPDATA, 'id.vibetranslate.desktop/logs/diagnostics.log');
const before = read(log).length;
const noted = () => read(log).slice(before);
const change = (prefs) => {
  const s = JSON.parse(read(settings) || '{}');
  s.settings = { ...s.settings, uiLanguage: 'en', prefs: { ...s.settings?.prefs, welcomeDone: true, ...prefs } };
  writeFileSync(settings, JSON.stringify(s));
};
let child;
const start = async () => { child = spawn(app, [], { stdio: 'ignore' }); await sleep(9000); };
const SUBTITLES = 'ctrl+alt+shift+u';

try {
  change({});
  await start();
  run('keys', SUBTITLES);
  await sleep(4000);
  shot('13-subtitles-first');
  // What they need comes without a button.
  check('the subtitles open and say what they download', /One-time download, \d+ MB/.test(run('texts', program)), run('texts', program).slice(0, 300));
  shot('13-subtitles-downloading');
  const listening = await until(240_000, () => noted().includes('listening with'));
  check('what they need is downloaded, and they listen', listening, noted().split('\n').filter((l) => / subtitle /.test(l)).join(' / '));
  if (listening) {
    await sleep(1500);
    shot('13-subtitles-ask');
    const follow = run('press', '^Follow it$', '1', program);
    check('they ask whether to follow the subtitle of the film', follow === 'pressed', follow);
    await sleep(3500);
    const voice = speak('Good morning everyone. Today we are going to talk about the weather in the city. The water in the river is very high this year.');
    let shown = '';
    const said = /pagi|cuaca|kota|sungai|tahun/i;
    for (let i = 0; voice.exitCode === null && i < 60; i++) { shown += `${run('texts', program)}\n`; if (i === 3) shot('13-subtitles-speaking'); await sleep(700); }
    await sleep(2500);
    shown += run('texts', program);
    shot('13-subtitles-said');
    say(`     shown: ${[...new Set(shown.split(/[|\n]/).map((x) => x.trim()).filter(Boolean))].join(' | ').slice(0, 1500)}`);
    check('the computer’s own sound is heard and shown in Indonesian', said.test(shown));
  }
  const place = () => run('wide', '620');
  const left = await until(15_000, place);
  run('keys', SUBTITLES);
  await until(10_000, () => noted().includes('ended after'));
  check('the same shortcut ends them', /ended after \d+s sound=true/.test(noted()), noted().match(/ended after.*/)?.[0] ?? 'not ended');
  // It opens with the wider box of its messages, and then has to stand where it stood.
  await sleep(1500);
  run('keys', SUBTITLES);
  await sleep(3000);
  const again = await until(40_000, place);
  check('opened again, they are at the same place', left && again === left, `${left || 'not found'} -> ${again || 'not found'}`);
  run('keys', SUBTITLES);
  await sleep(3000);

  // An app without shortcuts: the editor here.
  child.kill(); await sleep(2000);
  change({ quietApps: [{ id: 'tool.exe', name: 'Smoke editor' }] });
  const text = path.join(out, 'quiet.txt');
  rmSync(text, { force: true });
  await start();
  const editor = spawn(tool, ['edit', text, 'halo dunia']);
  await until(15_000, () => existsSync(text));
  const off = await until(6000, () => noted().includes('off: an app without shortcuts'));
  check('in an app the user chose, the shortcuts stand aside', off, run('front'));
  const was = noted().length;
  run('keys', SUBTITLES); await sleep(3000);
  check('and pressing one does nothing', !noted().slice(was).includes(' subtitle '), noted().slice(was).slice(0, 200));
  shot('14-quiet-app');
  editor.kill();
  check('without that app they are back', await until(8000, () => noted().includes('on again')));
} catch (e) {
  check('the test itself', false, e.stack);
  shot('13-error');
}
writeFileSync(path.join(out, 'subtitles.log'), noted());
child?.kill();
say(failed ? `${failed} failed` : 'subtitles and quiet apps work here');
process.exit(failed ? 1 : 0);
