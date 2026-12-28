#!/usr/bin/env node
/**
 * Windows: the subtitles as somebody uses them for the first time. Open them by their shortcut,
 * press Download, let the computer say something, and read what the window makes of it. Then a film that
 * shows a subtitle itself, once in Indonesian and once in English, and an app in which the shortcuts
 * must stand aside. Needs a sound card (smoke.yml puts a made-up one there).
 * Run after smoke.mjs: node scripts/smoke/subtitles.mjs <the built app> <out folder>
 */
import { spawn, spawnSync } from 'node:child_process';
import { appendFileSync, existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { look } from './history.mjs';
import path from 'node:path';
import { FILM, READ, UNSAID } from './shown-lines.mjs';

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
const lost = 'the film shows no subtitle any more';

/** A film with a subtitle of its own (tool.cs, "player"): 1 in Indonesian, 0 in English. */
const film = async (name, k) => {
  const file = path.join(out, `film-${name}.txt`), was = noted().length;
  const news = () => noted().slice(was);
  writeFileSync(file, [...FILM.map((l) => [l[0], l[k]]), ['', UNSAID[k]]].map((l) => l.join('\t')).join('\n'));
  const player = spawn(tool, ['player', file]);
  let told = '';
  player.stdout.on('data', (d) => { told += d; });
  await sleep(700);
  say(`     in front: ${run('bring', 'Smoke film')}`);
  const found = await until(90_000, () => /the film shows a subtitle, found after \d+s/.exec(news())?.[0]);
  check(`the ${name} subtitle of a film is found`, found, found || news().split('\n').filter((l) => / subtitle /.test(l)).slice(-4).join(' / '));
  if (found) {
    await sleep(2500);
    shot(`13-film-${name}`);
    const ours = []; // [when, what stands in our window]
    for (const end = Date.now() + 90_000; Date.now() < end && !/ end/.test(told);) { ours.push([Date.now(), run('texts', program)]); await sleep(100); }
    // It says once that the film shows the words itself: that is a message, not a subtitle.
    const seen = [...new Set(ours.map((o) => o[1]).filter((x) => x && !x.includes('Following the film')))];
    say(`     our text meanwhile: ${seen.join(' ').slice(0, 900) || 'none'}`);
    if (k) check('it is Indonesian already: ours is gone', ours.length > 3 && !seen.length, `${ours.length} looks`);
    else {
      const up = Number(told.split('\n').find((l) => l.includes(UNSAID[0]))?.split(' ')[0]), there = ours.find(([at, text]) => at > up && READ.test(text))?.[0];
      check('it is translated, also a line that nobody says', there, there ? `${there - up} ms after it came up` : `it came up: ${up > 0}`);
    }
    await sleep(6000);
    check('and it is not lost while the window stays', !news().includes(lost));
  }
  player.kill();
  await sleep(1000);
};
/** Closed and opened again: it knows nothing of the film before. */
const anew = async () => {
  const was = noted().length;
  run('keys', SUBTITLES);
  await until(10_000, () => noted().slice(was).includes('ended after'));
  await sleep(1500);
  run('keys', SUBTITLES);
  check('opened again, they listen', await until(60_000, () => noted().slice(was).includes('listening with')));
};

try {
  change({ historySubtitles: true });
  await start();
  run('keys', SUBTITLES);
  // What they need comes without a button, and here within a few seconds.
  let first = '';
  const says = await until(8000, () => /One-time download, \d+ MB/.test(first = run('texts', program)));
  shot('13-subtitles-first');
  check('the subtitles open and say what they download', says, first.slice(0, 300));
  shot('13-subtitles-downloading');
  const listening = await until(240_000, () => noted().includes('listening with'));
  check('what they need is downloaded, and they listen', listening, noted().split('\n').filter((l) => / subtitle /.test(l)).join(' / '));
  if (listening) {
    await sleep(1500);
    shot('13-subtitles-ask');
    const follow = run('press', '^Follow it$', '1', program);
    check('they ask whether to follow the subtitle of the film', follow === 'pressed', follow);
    await sleep(3500);
    // Something else is in front while the first words are heard; the film is opened later.
    const other = spawn(tool, ['edit', path.join(out, 'other.txt'), 'halo dunia']);
    await until(15_000, () => existsSync(path.join(out, 'other.txt')));
    const voice = speak('Good morning everyone. Today we are going to talk about the weather in the city. The water in the river is very high this year.');
    let shown = '';
    const said = /pagi|cuaca|kota|sungai|tahun/i;
    for (let i = 0; voice.exitCode === null && i < 60; i++) { shown += `${run('texts', program)}\n`; if (i === 3) shot('13-subtitles-speaking'); await sleep(700); }
    await sleep(2500);
    shown += run('texts', program);
    shot('13-subtitles-said');
    say(`     shown: ${[...new Set(shown.split(/[|\n]/).map((x) => x.trim()).filter(Boolean))].join(' | ').slice(0, 1500)}`);
    check('the computer’s own sound is heard and shown in Indonesian', said.test(shown));
    await film('Indonesian', 1);
    other.kill();
    await anew();
    await film('English', 0);
  }
  const place = () => run('wide', '620');
  const left = await until(15_000, place), then = noted().length;
  run('keys', SUBTITLES);
  const ended = await until(10_000, () => noted().slice(then).match(/ended after.*/)?.[0]);
  check('the same shortcut ends them', /sound=true/.test(ended), ended ?? 'not ended');
  if (listening) {
    // What was said is one entry of the history, with its words.
    const films = () => look(data, "SELECT id, made, (SELECT group_concat(said, ' ') FROM lines WHERE entry = id) AS words, (SELECT count(*) FROM lines WHERE entry = id) AS lines FROM entries WHERE kind = 'subtitle' AND deleted = 0");
    const kept = await until(8000, () => films().find((e) => /weather|river|city/i.test(e.words ?? '')));
    check('what was said is in the history, one entry with its words', kept, kept ? `${kept.lines} lines, by ${JSON.parse(kept.made).map((m) => m.by).join(', ')}` : `${films().length} entries`);
  }
  // It opens with the wider box of its messages, and then has to stand where it stood.
  await sleep(1500);
  run('keys', SUBTITLES);
  await sleep(3000);
  const again = await until(40_000, place);
  check('opened again, they are at the same place', left && again === left, `${left || 'not found'} -> ${again || 'not found'}`);
  run('keys', SUBTITLES);
  await sleep(3000);

  // From their page in Settings, as somebody does who does not know the shortcut.
  if (listening) {
    const press = (name) => run('press', name, '1', program);
    const was = noted().length, page = press('^Subtitles$');
    await sleep(1500);
    const on = press('^Switch on$');
    check('Settings has a page that switches them on', on === 'pressed' && await until(60_000, () => noted().slice(was).includes('listening with')), `${page} ${on}`);
    await sleep(1500);
    shot('13-subtitles-page');
    const large = press('^Large$');
    check('and what is chosen there is seen at once', large === 'pressed' && await until(40_000, () => run('wide', '800')), large);
    shot('13-subtitles-large');
    press('^Medium$'); await sleep(1000);
    const off = press('^Finish$');
    check('and it switches them off', await until(10_000, () => / ended after/.test(noted().slice(was))), off);
    await sleep(1500);
  }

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
