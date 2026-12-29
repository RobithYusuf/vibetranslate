#!/usr/bin/env node
/**
 * macOS: a film that shows a subtitle itself, read from its window. These Macs may read windows but not
 * listen, so what is said is made up (VT_FAKE_SUBTITLES, debug builds); the film is an app of its own
 * that really plays, and is found the way every other player is. Once in Indonesian, where our own text
 * has to go, and once in English, where it has to be translated. subtitles.mjs does the same on Windows.
 * node scripts/smoke/shown.mjs <the built app> <out folder>
 */
import { spawn, spawnSync } from 'node:child_process';
import { appendFileSync, copyFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { FILM, READ, UNSAID } from './shown-lines.mjs';

const [app, out] = process.argv.slice(2).map((p) => path.resolve(p));
const here = import.meta.dirname, program = path.basename(app);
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
const say = (line) => { console.log(line); appendFileSync(path.join(out, 'shown.txt'), `${line}\n`); };
let failed = 0;
const check = (what, ok, more = '') => { if (!ok) failed++; say(`${ok ? 'ok  ' : 'FAIL'}  ${what}${more ? `  (${more})` : ''}`); };
const run = (...a) => spawnSync(tool, a.map(String), { encoding: 'utf8', timeout: 20_000 }).stdout.trim();
const shot = (name) => spawnSync('screencapture', ['-x', '-C', path.join(out, `${name}.png`)]);

const data = path.join(os.homedir(), 'Library/Application Support/id.vibetranslate.desktop');
const settings = path.join(data, 'settings.json');
const log = path.join(os.homedir(), 'Library/Logs/id.vibetranslate.desktop/diagnostics.log');
const before = read(log).length;
const noted = () => read(log).slice(before);
mkdirSync(data, { recursive: true });
const s = JSON.parse(read(settings) || '{}');
s.settings = { ...s.settings, uiLanguage: 'en', prefs: { ...s.settings?.prefs, welcomeDone: true } };
writeFileSync(settings, JSON.stringify(s));

// The player: an app of its own, for only those are known as players.
const film = path.join(out, 'Smoke film.app/Contents');
mkdirSync(path.join(film, 'MacOS'), { recursive: true });
copyFileSync(tool, path.join(film, 'MacOS/player'));
writeFileSync(path.join(film, 'Info.plist'), `<?xml version="1.0" encoding="UTF-8"?><plist version="1.0"><dict>${Object.entries({ CFBundleIdentifier: 'id.vibetranslate.smoke-film', CFBundleName: 'Smoke film', CFBundleExecutable: 'player', CFBundlePackageType: 'APPL' }).map(([k, v]) => `<key>${k}</key><string>${v}</string>`).join('')}</dict></plist>`);

/** Seconds for each sentence, and for the line that nobody says. */
const EACH = 3.4, LAST = 6, ROUND = (FILM.length * EACH + LAST) * 1000;
const inTurn = (lines, last) => [...lines.map((l) => `${EACH} ${l}`), `${LAST} ${last}`].join('|');
const SUBTITLES = 'cmd+alt+shift+u';
const child = spawn(app, [], { stdio: 'inherit', env: { ...process.env, VT_FAKE_SUBTITLES: inTurn(FILM.map((l) => l[0]), '') } });
let player;
try {
  await sleep(9000);
  for (const [name, k] of [['Indonesian', 1], ['English', 0]]) {
    const was = noted().length, news = () => noted().slice(was);
    let told = '';
    player = spawn(path.join(film, 'MacOS/player'), ['player', inTurn(FILM.map((l) => l[k]), UNSAID[k])]);
    player.stdout.on('data', (d) => { told += d; });
    await sleep(1500);
    run('keys', SUBTITLES);
    // What they need is downloaded first, when drag.mjs did not do that.
    check('the subtitles are there', await until(240_000, () => news().includes('translator ready')), news().split('\n').filter((l) => / subtitle /.test(l)).slice(-3).join(' / '));
    if (k) {
      await sleep(1500);
      shot('15-film-ask');
      // They ask, but no more than three times; then it is among the options.
      let follow = run('press', 'Follow it', program);
      if (follow !== 'pressed') { run('press', 'Subtitle options', program); await sleep(700); run('press', 'More', program); await sleep(500); follow = run('press', 'Follow it', program); run('press', 'Subtitle options', program); }
      check('the subtitle of the film may be followed', follow === 'pressed', follow);
    }
    const found = await until(90_000, () => /the film shows a subtitle, found after \d+s/.exec(news())?.[0]);
    check(`the ${name} subtitle of a film is found`, found, found || `${told.split('\n')[0]} / ${run('texts', program).slice(0, 200)}`);
    if (found) {
      await sleep(2500);
      shot(`15-film-${name}`);
      const ours = []; // [when, what stands in our window]
      for (const end = Date.now() + ROUND + 1000; Date.now() < end;) { ours.push([Date.now(), run('texts', program)]); await sleep(60); }
      // It says once that the film shows the words itself: that is a message, not a subtitle.
      const seen = [...new Set(ours.map((o) => o[1]).filter((x) => x && !x.includes('Following the film')))];
      say(`     our text meanwhile: ${seen.join(' ').slice(0, 900) || 'none'}`);
      if (k) check('it is Indonesian already: ours is gone', ours.length > 20 && !seen.length, `${ours.length} looks`);
      else {
        const ups = told.split('\n').filter((l) => l.includes(UNSAID[0])).map((l) => Number(l.split(' ')[0]));
        const took = ups.map((up) => ours.find(([at, text]) => at > up && at < up + LAST * 1000 && READ.test(text))?.[0] - up).filter((ms) => ms > 0);
        check('it is translated, also a line that nobody says', took.length, took.length ? `${Math.min(...took)} ms after it came up` : `it came up ${ups.length} times`);
      }
      check('and it is not lost while the window stays', !news().includes('the film shows no subtitle any more'));
    }
    const then = noted().length;
    run('keys', SUBTITLES);
    check('closed', await until(8000, () => noted().slice(then).includes('closed')), noted().slice(then).match(/the film's own subtitle: .*/)?.[0]);
    player.kill();
    await sleep(1500);
  }
} catch (e) {
  check('the test itself', false, e.stack);
  shot('15-error');
} finally {
  child.kill();
  player?.kill();
  writeFileSync(path.join(out, 'shown.log'), noted());
}
say(failed ? `${failed} of these failed` : 'the subtitle of a film is read here');
process.exit(failed ? 1 : 0);
