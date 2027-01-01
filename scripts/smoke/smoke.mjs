// Starts the built app on a real desktop and uses it like a person: select text, press the
// shortcut, look at what the text became. Windows and Linux had no such check, and dictation was
// broken on Windows for eighteen releases without anybody knowing.
//
//   node scripts/smoke/smoke.mjs <path to the app> <output folder>
//
// The app has to be built with VITE_API_URL=http://localhost:3000: this script answers there, so
// no text or sound leaves the machine.
import { spawn, spawnSync } from 'node:child_process';
import { appendFileSync, copyFileSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { asBefore, movedIn } from './history.mjs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';

const [app, out] = process.argv.slice(2).map((p) => path.resolve(p));
const win = process.platform === 'win32';
const mac = process.platform === 'darwin';
const here = path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Z]:)/, '$1'));
mkdirSync(out, { recursive: true });
const text = path.join(out, 'editor.txt');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const until = async (ms, test) => {
  const end = Date.now() + ms;
  for (;;) {
    const v = await test();
    if (v || Date.now() > end) return v;
    await sleep(100);
  }
};
const read = (f) => { try { return readFileSync(f, 'utf8'); } catch { return ''; } };

let failed = 0;
const check = (name, ok, more = '') => {
  if (!ok) failed++;
  const line = `${ok ? 'ok  ' : 'FAIL'}  ${name}${more ? `  (${more})` : ''}`;
  console.log(line);
  appendFileSync(path.join(out, 'result.txt'), line + '\n');
};

// ---- the server the app talks to
const asked = [];
let typed = ''; // what the page to write in holds
let focused = false; // whether the keyboard is with one of the two pages, as the page itself sees it
let thinks = 1500; // how long a translation takes
let refuse = false; // answer translations with "busy", as the free server does when it is full
let nothing = false; // nobody said anything
http.createServer((req, res) => {
  const parts = [];
  req.on('data', (d) => parts.push(d));
  req.on('end', async () => {
    const body = Buffer.concat(parts);
    const cors = { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*', 'access-control-allow-private-network': 'true' };
    if (req.method === 'OPTIONS') { res.writeHead(204, cors); return res.end(); }
    // Two pages for the browser: one to write in, one only to read.
    if (req.url === '/write' || req.url === '/read') {
      res.writeHead(200, { 'content-type': 'text/html' });
      return res.end(`<title>Smoke page to ${req.url.slice(1)}</title><body style="font:24px sans-serif"><script>let had;setInterval(()=>{const has=document.hasFocus();if(has!==had)fetch('/focus',{method:'POST',body:String(had=has)})},200)</script>${req.url === '/write'
        ? `<textarea rows="3" cols="30" autofocus oninput="fetch('/typed',{method:'POST',body:this.value})">selamat malam</textarea><script>document.querySelector('textarea').select()</script>`
        : `<p>selamat malam</p><script>getSelection().selectAllChildren(document.querySelector('p'))</script>`}`);
    }
    if (req.url === '/focus') { focused = body.toString() === 'true'; res.writeHead(204); return res.end(); }
    if (req.url === '/typed') { typed = body.toString(); res.writeHead(204); return res.end(); }
    let reply = { success: true };
    let code = 200;
    if (req.url === '/api/counts') asked.push({ kind: 'counts', body: body.toString() });
    if (req.url.includes('/status')) {
      reply = { success: true, fallbackEnabled: true, available: true, models: [], defaultModel: 'smoke' };
    } else if (req.url === '/api/translate' && req.method === 'POST') {
      const q = JSON.parse(body.toString());
      asked.push({ kind: 'translate', text: q.text });
      await sleep(refuse ? 200 : thinks);
      if (refuse) code = 429;
      reply = refuse ? { error: 'Server busy' } : { success: true, translatedText: `[${q.text.toUpperCase()}]`, provider: 'smoke' };
    } else if (req.url === '/api/transcribe' && req.method === 'POST') {
      // The recording sits after the form's own headers.
      const at = body.indexOf('\r\n\r\n') + 4;
      asked.push({ kind: 'speech', head: body.subarray(at, at + 4).toString('latin1'), bytes: body.length });
      await sleep(600);
      reply = { success: true, text: nothing ? '' : 'this was spoken', language: 'en' };
    }
    res.writeHead(code, { ...cors, 'content-type': 'application/json' });
    res.end(JSON.stringify(reply));
  });
}).listen(3000);

// ---- the person at the computer
const tool = path.join(out, 'tool.exe');
const run = (cmd, args, opt = {}) => spawnSync(cmd, args, { encoding: 'utf8', timeout: 20_000, ...opt });
if (win) {
  const csc = 'C:\\Windows\\Microsoft.NET\\Framework64\\v4.0.30319\\csc.exe';
  const r = run(csc, ['/nologo', `/lib:${path.join(path.dirname(csc), 'WPF')}`, '/r:UIAutomationClient.dll', '/r:UIAutomationTypes.dll', '/r:WindowsBase.dll', `/out:${tool}`, path.join(here, 'tool.cs')]);
  if (r.status !== 0) { console.error(r.stdout, r.stderr); process.exit(1); }
}
if (mac) {
  const r = run('swiftc', ['-O', '-o', tool, path.join(here, 'tool.swift')], { timeout: 120_000 });
  if (r.status !== 0) { console.error(r.stderr); process.exit(1); }
  console.log(`may press keys: ${run(tool, ['trusted']).stdout.trim()}`);
}
const keys = (k) => (win || mac ? run(tool, ['keys', k]) : run('xdotool', ['key', '--delay', '30', k.replace('end', 'End').replace('esc', 'Escape').replace('enter', 'Return')]));
const shot = (name) => (mac ? run('screencapture', ['-x', path.join(out, `${name}.png`)]) : win ? run(tool, ['shot', path.join(out, `${name}.png`)]) : run('import', ['-window', 'root', path.join(out, `${name}.png`)]));
const setClip = (t) => (win || mac ? run(tool, ['clip', t]) : run('sh', ['-c', 'printf %s "$1" | xclip -selection clipboard >/dev/null 2>&1', '_', t]));
const getClip = () => (win || mac ? run(tool, ['getclip']) : run('xclip', ['-selection', 'clipboard', '-o'])).stdout;
const editor = (t) => {
  rmSync(`${text}.blur`, { force: true });
  return win || mac ? spawn(tool, ['edit', text, t]) : spawn('python3', [path.join(here, 'editor.py'), text, t], { stdio: 'inherit' });
};
const click = (x, y) => (win || mac ? run(tool, ['click', String(x), String(y)]) : run('xdotool', ['mousemove', String(x), String(y), 'click', '1']));
/** macOS: the app that has the keyboard. */
const inFront = () => run('sh', ['-c', 'lsappinfo info -only name "$(lsappinfo front)"']).stdout.trim();
// The window with the translation, if it is on the screen.
const popup = () => {
  let at;
  if (win || mac) at = run(tool, ['window', win ? 'Translation' : '560']).stdout.trim();
  else {
    const id = run('xdotool', ['search', '--onlyvisible', '--name', '^Translation$']).stdout.trim().split('\n')[0];
    const g = id ? run('xdotool', ['getwindowgeometry', '--shell', id]).stdout : '';
    at = ['X', 'Y', 'WIDTH', 'HEIGHT'].map((k) => g.match(new RegExp(`^${k}=(-?\\d+)`, 'm'))?.[1]).join(' ').trim();
  }
  const [x, y, w, h] = at.split(' ').map(Number);
  return w ? { x, y, w, h } : null;
};
// One of its buttons, as far from the right as it stands. (xdotool counts the title bar twice.)
const pressIn = (at, fromRight) => click(at.x + at.w - fromRight, at.y + at.h - (win || mac ? 32 : 50));
const copies = () => (win
  ? run('tasklist', ['/fi', `imagename eq ${path.basename(app)}`, '/fo', 'csv', '/nh']).stdout.split('\n').filter((l) => l.includes(path.basename(app))).length
  : run('pgrep', ['-xc', path.basename(app).slice(0, 15)]).stdout.trim() | 0);

// ---- the app
// VT_FAKE_ORCA: the Orca further down is a pretended one, and only a debug build believes it (origin.rs).
const env = { ...process.env, VT_FAKE_ORCA: '1', VT_MOVES: '1', WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS: '--disable-features=LocalNetworkAccessChecks,BlockInsecurePrivateNetworkRequests' };
let gone = null;
let child;
const start = (more = {}, args = []) => {
  gone = null;
  const c = child = spawn(app, args, { env: { ...env, ...more }, stdio: ['ignore', 'inherit', 'inherit'] });
  c.on('exit', (code) => { if (c === child) gone = code ?? 'signal'; });
};
// Installed as a package (scripts/msix), the app keeps its files in the folder of the package.
const pkg = process.env.SMOKE_PACKAGE; // its family name
const kept = pkg && path.join(process.env.LOCALAPPDATA, 'Packages', pkg, 'LocalCache');
const data = kept ? path.join(kept, 'Roaming/id.vibetranslate.desktop') : mac ? path.join(os.homedir(), 'Library/Application Support/id.vibetranslate.desktop') : win ? path.join(process.env.APPDATA, 'id.vibetranslate.desktop') : path.join(os.homedir(), '.local/share/id.vibetranslate.desktop');
asBefore(data);
if (win) console.log(`     animations: ${run(tool, ['animations']).stdout.trim()}`);
start();
// Where Windows really puts what a package writes under AppData depends on what lies there already: look in both places.
const outside = win && path.join(process.env.LOCALAPPDATA, 'id.vibetranslate.desktop/logs/diagnostics.log');
const logs = kept ? (await until(60_000, () => [path.join(kept, 'Local/id.vibetranslate.desktop/logs/diagnostics.log'), outside].find(existsSync))) || outside : mac ? path.join(os.homedir(), 'Library/Logs/id.vibetranslate.desktop/diagnostics.log') : win ? path.join(process.env.LOCALAPPDATA, 'id.vibetranslate.desktop/logs/diagnostics.log') : path.join(data, 'logs/diagnostics.log');
if (kept) console.log(`     its log: ${logs}`);
// Starts a dictation and waits until the app says that it hears. A fixed time was not enough: the
// first popup is built on demand, and on a slow machine the microphone opened 3.5 s after the
// press, so that the second press came too soon and was, as it should be, ignored.
const listen = async (combo, meanwhile, settle = 1800) => {
  const opened = () => read(logs).split('capturing after').length;
  const n = opened();
  keys(combo); meanwhile?.();
  if (!await until(20_000, () => opened() > n)) console.log('     the app did not say that it listens');
  await sleep(settle);
};
// A stand-in for Orca: the app knows the real one by its program file and asks its command line tool.
const pretendOrca = () => {
  const dir = path.join(out, 'orca');
  const inside = path.join(dir, 'Orca.app/Contents');
  for (const d of ['MacOS', 'Resources/bin']) mkdirSync(path.join(inside, d), { recursive: true });
  copyFileSync(tool, path.join(inside, 'MacOS/Orca'));
  writeFileSync(path.join(inside, 'Info.plist'), `<?xml version="1.0" encoding="UTF-8"?><plist version="1.0"><dict><key>CFBundleExecutable</key><string>Orca</string><key>CFBundleIdentifier</key><string>id.vibetranslate.smoke.orca</string><key>CFBundlePackageType</key><string>APPL</string></dict></plist>`);
  writeFileSync(path.join(inside, 'Resources/bin/orca'), `#!/bin/sh
cd '${dir}'
case "$2" in
  send) printf '%s' "$6" >> "sent-$4"; echo '{"ok":true,"result":{"send":{"accepted":true}}}';;
  switch) '${tool}' orca-go "$4"; echo '{"ok":true,"result":{"focus":{"navigated":true}}}';;
  *) cat "$2";;
esac
`, { mode: 0o755 });
  const p = spawn(path.join(inside, 'MacOS/Orca'), ['orca', dir], { stdio: 'inherit' });
  return { on: () => read(path.join(dir, 'page')), has: (f) => read(path.join(dir, f)).split('this was spoken').length - 1, go: (page) => run(tool, ['orca-go', page]), close: () => p.kill() };
};
// The large notch may be pulled out of the edge: then it is a popup of its own, there and the next time.
const pulledNotch = async (combo) => {
  const where = (width) => run(tool, [win ? 'wide' : 'window', width]).stdout.trim().split(' ').map(Number);
  const spoken = () => read(text).toLowerCase().split('this was spoken').length;
  await listen(combo);
  shot('12-notch-movable');
  const [x, y, w, h] = where('484');
  check('a notch that may be moved is still the notch', w === 484 && y < 40 && h > 96, `${[x, y, w, h]}`);
  const from = [x + w / 2 + 60, y + h - 14];
  run(tool, [win ? 'drag' : 'pull', ...[...from, from[0] - 160, from[1] + 260].map((n) => String(Math.round(n)))]); await sleep(900);
  shot('12-notch-pulled-out');
  const out1 = where('460');
  check('pulled down, it is a popup under the pointer', out1[2] === 460 && out1[3] === 114 && Math.abs(out1[1] - y - 260) < 40, `${out1}`);
  let had = spoken(); keys(combo); await until(15_000, () => spoken() > had); await sleep(3000);
  check('and the dictation goes on in it', spoken() === had + 1);
  await listen(combo);
  shot('12-notch-again');
  const out2 = where('460');
  // (On Windows this one is another window, with a shadow, whose frame begins some pixels further out.)
  check('the next time it opens where it was left', out1.length === 4 && out2.length === 4 && out2.every((n, i) => Math.abs(n - out1[i]) < (win && i < 2 ? 10 : 4)), `${out1} -> ${out2}`);
  had = spoken(); keys(combo); await until(15_000, () => spoken() > had); await sleep(3000);
  check('dictation works there too', spoken() === had + 1);
};
// "Try it" on the first page: the real dictation, but its words stay in the settings.
const tryIt = async (press) => {
  const speech = () => asked.filter((a) => a.kind === 'speech').length;
  const opened = () => read(logs).split('capturing after').length;
  const had = read(text), n = speech(), o = opened();
  setClip('OLD CLIPBOARD'); await sleep(300);
  const began = press('Try it');
  const heard = await until(20_000, () => opened() > o); await sleep(1500);
  shot('13-try-listening');
  const ended = press('Finish');
  await until(12_000, () => speech() > n); await sleep(2500);
  shot('13-try-done');
  check('a feature can be tried on the first page', began === 'pressed' && heard && ended === 'pressed' && speech() === n + 1, `${began}, ${ended}, ${speech() - n} heard`);
  check('and its words stay there', read(text) === had && getClip().trim() === 'OLD CLIPBOARD', `"${read(text)}", clipboard "${getClip().slice(0, 40)}"`);
};
// The notch makes itself small once it has been seen: a click beside it reaches what is under it.
// Pointing at it brings the whole one back, with its buttons.
const smallNotch = async (combo) => {
  const middle = Number(run(tool, ['size']).stdout);
  const reaches = () => { const r = run(tool, ['probe', String(middle - 150), '12']), hit = r.stdout.trim(); console.log(`     ${hit}: ${r.stderr.trim()}`); return hit; };
  const point = (y) => run(tool, ['point', String(middle), String(y)]);
  const spoken = () => read(text).toLowerCase().split('this was spoken').length;
  const speech = () => asked.filter((a) => a.kind === 'speech').length;
  point(300);
  check('without the notch a click up there arrives', reaches() === 'yes');
  const n = speech(), had = spoken();
  await listen(combo, undefined, 4200);
  shot('9-notch-small');
  check('the small notch lets it through', reaches() === 'yes');
  point(12); await sleep(1500);
  shot('9-notch-pointed-at');
  check('pointed at, it is whole and takes the click', reaches() === 'no');
  point(300); await sleep(2200);
  check('left alone, it is small again', reaches() === 'yes');
  point(12); await sleep(1500);
  click(middle + 196, 16);
  await until(10_000, () => speech() > n); await sleep(3500);
  shot('9-notch-finished');
  check('its button ends the dictation, and the words arrive', spoken() === had + 1, `text "${read(text)}"`);
};
const TRANSLATE = mac ? 'cmd+alt+t' : win ? 'ctrl+alt+t' : 'ctrl+alt+r';
const ctrl = mac ? 'cmd' : 'ctrl';

try {
  const bound = await until(60_000, () => gone !== null || existsSync(path.join(data, 'bindings.json')));
  check('the app starts and registers its shortcuts', bound && gone === null, gone === null ? '' : `it ended: ${gone}`);
  await sleep(3000);
  shot('1-first-start');
  await movedIn(data, until, check);
  if (pkg) check('the app knows that it is a package', /start v[\d.]+ \(package\)/.test(read(logs)));

  // Only this: how long until the popup is there while every core is taken several times over, with
  // the app stepping in front (priority.rs) and without.
  if (win && process.env.SMOKE_BUSY) {
    os.setPriority(os.constants.priority.PRIORITY_HIGH); // the ones who measure must not wait themselves
    for (const name of ['^(Skip|Lewati)$', '^(Appearance|Tampilan)$', '^Notch$']) { run(tool, ['press', name], { timeout: 40_000 }); await sleep(1500); }
    await sleep(2500);
    editor('kata'); await sleep(2000);
    const middle = Number(run(tool, ['size']).stdout);
    const DICTATE = 'ctrl+alt+shift+v';
    const showing = () => run(tool, ['pixels', `${middle},6`]).stdout.trim() === '000000';
    const processes = () => run('powershell', ['-NoProfile', '-Command', `Get-CimInstance Win32_Process | Where-Object { $_.Name -in 'msedgewebview2.exe','tool.exe','${path.basename(app)}' } | ForEach-Object { $t = if ($_.CommandLine -match '--type=([a-z-]+)') { $Matches[1] } else { 'main' }; "$($_.Name.Substring(0,4)):$($t):$($_.Priority)" }`], { timeout: 60_000 }).stdout.trim().split(/\s+/).join(' ');
    const round = async (name, more, load, presses) => {
      run('taskkill', ['/f', '/t', '/pid', String(child.pid)]); await sleep(1500);
      // Without a window, the first press also has to build the page that does the work.
      start(more, ['--minimized']); await sleep(4000);
      const burn = load ? spawn(tool, ['burn', String(os.cpus().length * 6), '400']) : null; await sleep(load ? 2000 : 0);
      const times = [];
      let inUse = '';
      for (let i = 0; i < presses; i++) {
        const ms = run(tool, ['time', DICTATE, String(middle), '6', '15000'], { timeout: 30_000 }).stdout;
        times.push(ms === '' ? '?' : ms === '-1' ? '>15000' : ms);
        if (load && i === 1) inUse = processes();
        // Put it away again, however late it came, so that the next press starts from nothing.
        for (let k = 0; k < 5; k++) { await until(1500, showing); if (!showing()) break; keys(DICTATE); await until(6000, () => !showing()); }
        await sleep(700);
      }
      const lasted = !burn || burn.exitCode === null;
      burn?.kill();
      const line = `${name}: first press ${times[0]}, then ${times.slice(1).join(' ')} ms${lasted ? '' : ' (THE LOAD ENDED EARLY)'}${load ? `\n        ${inUse}` : ''}`;
      console.log(line); appendFileSync(path.join(out, 'result.txt'), line + '\n');
    };
    await round('calm', {}, false, 4);
    for (let i = 0; i < 2; i++) {
      await round('overloaded, as before', { VT_NO_PRIORITY: '1' }, true, 6);
      await round('overloaded, in front', {}, true, 6);
    }
    run('taskkill', ['/f', '/t', '/pid', String(child.pid)]);
    process.exit(0);
  }

  // 1. Selected text is replaced.
  // Linux: how far a small window of the app is from the middle of the screen.
  const middle = (width) => {
    const x = (...a) => run('xdotool', a).stdout;
    const all = x('search', '--onlyvisible', '--class', path.basename(app)).trim().split('\n').map((id) => x('getwindowgeometry', '--shell', id));
    const g = all.find((w) => w.includes(`WIDTH=${width}\n`)) ?? '';
    const off = Number(g.match(/X=(-?\d+)/)?.[1]) + width / 2 - parseInt(x('getdisplaygeometry')) / 2;
    return [Math.abs(off) < 3, `off by ${off} px`];
  };
  const ed = editor('halo dunia');
  await until(10_000, () => read(text) === 'halo dunia'); await sleep(1200);
  setClip('OLD CLIPBOARD'); await sleep(300);
  rmSync(`${text}.blur`, { force: true });
  // Linux: the shortcut's own key grab looks like losing the focus, so ask which window is active.
  const active = () => run('xdotool', ['getactivewindow', 'getwindowname']).stdout.trim();
  const seen = new Set();
  keys(TRANSLATE);
  await until(8000, () => { if (!win && !mac) seen.add(active()); return asked.length > 0; });
  for (let i = 0; i < 7; i++) { await sleep(100); if (!win && !mac) seen.add(active()); }
  shot('2-translating');
  const centred = win || mac ? null : middle(340);
  const kept = win || mac ? !existsSync(`${text}.blur`) : [...seen].join() === 'Smoke editor';
  const replaced = await until(12_000, () => read(text) === '[HALO DUNIA]');
  check('the selected text is replaced by its translation', replaced, `asked ${JSON.stringify(asked)}, text "${read(text)}"`);
  if (centred) check('the indicator is in the middle', ...centred);
  check('the indicator leaves the editor active', kept, [...seen].join(' | ') || read(`${text}.blur`));
  await sleep(2500);
  shot('3-translated');

  // 2. Nothing selected: nothing is sent, nothing changes, the clipboard stays.
  asked.length = 0;
  setClip('OLD CLIPBOARD'); await sleep(300);
  keys('end'); await sleep(300);
  const was = read(text);
  keys(TRANSLATE); await sleep(7000);
  shot('4-nothing-selected');
  check('with nothing selected, old clipboard text is left alone', asked.length === 0 && read(text) === was, `asked ${JSON.stringify(asked)}, text "${read(text)}"`);
  check('and it is still on the clipboard', getClip().trim() === 'OLD CLIPBOARD', getClip().slice(0, 60));

  // 3. Dictation, where the machine has a microphone.
  await sleep(1500);
  keys(`${ctrl}+a`); await sleep(200);
  await listen(`${ctrl}+alt+shift+v`);
  shot('5-listening');
  if (!win && !mac) check('the popup is in the middle, and the medium one', ...middle(376));
  if (process.env.SMOKE_MICROPHONE) {
    keys(`${ctrl}+alt+shift+v`);
    const spoken = await until(15_000, () => read(text).includes('this was spoken'));
    shot('6-dictated');
    const audio = asked.find((a) => a.kind === 'speech');
    check('the recording arrives as sound', audio && ['fLaC', 'RIFF'].includes(audio.head), JSON.stringify(audio));
    check('the spoken text lands in the editor', spoken, `text "${read(text)}"`);
    // Blocked from its own address, the page gets the sound as a list of numbers: this is what
    // broke dictation on Windows.
    check('the sound takes the direct way to the page', !read(logs).includes('slow channel'));

    // Spoken to be translated, and the server is full: the words must not be lost.
    await sleep(3000);
    const typed = read(text);
    setClip('OLD CLIPBOARD'); await sleep(300);
    refuse = true;
    await listen(`${ctrl}+alt+v`);
    keys(`${ctrl}+alt+v`);
    const kept = await until(15_000, () => getClip().trim().toLowerCase().startsWith('this was spoken'));
    shot('6-not-translated');
    refuse = false;
    check('words that could not be translated stay on the clipboard', kept, getClip().slice(0, 60));
    check('and nothing is typed', read(text) === typed, `text "${read(text)}"`);
  }
  await sleep(3500);
  keys('esc');

  // Mac: started in the text, then somewhere else in the same window, in another app, and with
  // the text off the screen. The words belong where the dictation was started.
  if (mac && process.env.SMOKE_MICROPHONE) {
    const speak = async (meanwhile) => {
      setClip('OLD CLIPBOARD'); await sleep(300);
      // Until the app says where the words went: going back to another window took it 2.5 s on a
      // slow machine, and what came next here took the clipboard away from under the paste.
      const ended = () => read(logs).split(/voice +(?:pasted chars|left on the clipboard)/).length;
      const n = ended();
      await listen('cmd+alt+shift+v');
      await meanwhile(); await sleep(1200);
      keys('cmd+alt+shift+v');
      if (!await until(30_000, () => ended() > n)) console.log('     the app did not say where the words went');
      await sleep(1200);
    };
    const count = () => read(text).split('this was spoken').length - 1;
    const go = (place) => run(tool, ['go', place]);

    // The name of a tab closes as soon as it loses the keyboard. The popup leaves it there, and Enter
    // ends the dictation without reaching the field; so does Backspace, and Esc puts everything away.
    rmSync(`${text}.name`, { force: true });
    go('name'); await sleep(800);
    const ends = () => read(logs).split(/voice +pasted chars/).length;
    let n = ends();
    await listen('cmd+alt+shift+v');
    shot('6-name-of-a-tab');
    check('the name of a tab stays open while somebody dictates', !existsSync(`${text}.name`), read(`${text}.name`));
    keys('back'); await sleep(300);
    { // Neither does a click on the popup take the keyboard: this one is on the time, which does nothing.
      const [x, y, w, h] = run(tool, ['window', '376']).stdout.trim().split(' ').map(Number);
      if (w) { click(x + 120, y + h - 18); await sleep(600); }
      check('nor does a click on the popup close it', w === 376 && !existsSync(`${text}.name`), `${[x, y, w, h]}`);
    }
    keys('enter');
    check('Enter ends the dictation', await until(30_000, () => ends() > n));
    await sleep(2500);
    go('named'); await sleep(500);
    check('the words become the name', read(`${text}.name`).trim().startsWith('this was spoken'), read(`${text}.name`));
    n = ends();
    await listen('cmd+alt+shift+v');
    keys('esc'); await sleep(3000);
    const typedNow = read(text);
    keys('back'); await sleep(700);
    check('after Esc nothing is pasted, and the keys belong to the app again', ends() === n && read(text).length === typedNow.length - 1, `${typedNow.length} -> ${read(text).length}`);
    // Another app is in front: its keys are its own, and the dictation goes on.
    await listen('cmd+alt+shift+v');
    run('open', ['-a', 'Finder']); await sleep(1500);
    n = ends();
    keys('enter'); await sleep(1500); keys('esc'); await sleep(1500);
    check('in another app Enter does not end it', ends() === n);
    go('text'); await sleep(500);
    keys('cmd+alt+shift+v');
    check('and it ends as it began', await until(30_000, () => ends() > n));
    await sleep(2500);

    let had = count();
    await speak(async () => { go('search'); });
    shot('6-back-to-the-field');
    check('words come back to the field they were started in', count() === had + 1, `text "${read(text)}"`);
    go('where'); await sleep(400);
    check('and not to the field opened meanwhile', !read(`${text}.place`).includes('spoken'), read(`${text}.place`));

    had = count();
    go('back'); await sleep(300);
    await speak(async () => { run('open', ['-a', 'Finder']); });
    shot('6-back-from-another-app');
    check('words come back from another app', count() === had + 1, `text "${read(text)}"`);
    check('and that app is in front again, ready for Enter', /tool\.exe/.test(inFront()), inFront());

    await speak(async () => { go('page'); });
    shot('6-field-gone');
    check('with the field gone, the words are on the clipboard', getClip().trim().startsWith('this was spoken'), getClip().slice(0, 60));
    check('and the app says so', /left on the clipboard \((gone|untaken)\)/.test(read(logs)));
    await sleep(9000);

    // No text field from the start: ⌘V goes nowhere, and the app has to notice and say so.
    const kinds = () => run(tool, ['kinds']).stdout;
    go('page'); await sleep(300);
    await speak(async () => {});
    shot('6-no-field');
    check('with no text field at all, the app notices', read(logs).includes('left on the clipboard (untaken)'));
    check('clipboard managers are asked to wait', kinds().includes('TransientType'), kinds());
    go('text'); await sleep(400);
    had = count();
    keys('cmd+v'); await sleep(1500);
    shot('6-pasted-by-hand');
    check('pasted by hand, the words arrive', count() === had + 1, `text "${read(text)}"`);
    check('and the message leaves', read(logs).includes('pasted by hand'));
    check('the clipboard holds an ordinary text again', !kinds().includes('TransientType') && getClip().trim().startsWith('this was spoken'), kinds());

    // Something plays: it is silenced before the microphone listens, not half a second later.
    const tune = path.join(out, 'tune.wav'), rate = 8000, long = rate * 25, wave = Buffer.alloc(44 + long * 2);
    wave.write('RIFF', 0); wave.writeUInt32LE(36 + long * 2, 4); wave.write('WAVEfmt ', 8); wave.writeUInt32LE(16, 16); wave.writeUInt16LE(1, 20); wave.writeUInt16LE(1, 22);
    wave.writeUInt32LE(rate, 24); wave.writeUInt32LE(rate * 2, 28); wave.writeUInt16LE(2, 32); wave.writeUInt16LE(16, 34); wave.write('data', 36); wave.writeUInt32LE(long * 2, 40);
    for (let i = 0; i < long; i++) wave.writeInt16LE(Math.round(3000 * Math.sin(i / 6)), 44 + i * 2);
    writeFileSync(tune, wave);
    // The app waits 0.12 s for the answer whether something plays, and goes on without it: a busy machine may need another try.
    for (let i = 0; i < 3 && !read(logs).includes('something plays: silenced'); i++) {
      const playing = spawn('afplay', [tune]);
      await sleep(1200);
      await speak(async () => {});
      playing.kill();
    }
    check('what plays on the computer is silenced before the microphone listens', read(logs).includes('something plays: silenced'));

    // Orca opens another page by itself while somebody dictates, without a click: the words belong
    // to the chat or the terminal the dictation was started in, never to the new one.
    const o = pretendOrca();
    await until(15_000, () => o.on() === 'general'); await sleep(1500);
    await speak(async () => {});
    check('Orca: words land in the chat', o.has('general.txt') === 1, o.on());
    await speak(async () => { o.go('session'); });
    shot('6-orca-chat');
    check('a session opened meanwhile: the chat comes back and gets them', o.on() === 'general' && o.has('general.txt') === 2, `on "${o.on()}", chat ${o.has('general.txt')}`);
    check('and the session does not', o.has('session.txt') === 0 && o.has('sent-session') === 0);
    o.go('session'); await sleep(500);
    await speak(async () => { o.go('other'); });
    shot('6-orca-terminal');
    check('the same between two terminals', o.on() === 'session' && o.has('sent-session') === 1 && o.has('other.txt') + o.has('sent-other') === 0, `on "${o.on()}", sent ${o.has('sent-session')}`);
    o.go('general'); await sleep(500);
    await speak(async () => { o.go('other'); await sleep(300); o.go('forget'); });
    shot('6-orca-no-way-back');
    check('no way back: nobody gets them, the clipboard does', o.has('general.txt') === 2 && o.has('other.txt') + o.has('sent-other') === 0 && getClip().trim().startsWith('this was spoken'), getClip().slice(0, 60));
    o.close(); await sleep(9000);

    // The same between two tabs of a browser.
    const chrome = (page) => spawn('/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', [`--user-data-dir=${path.join(out, 'browser-tabs')}`, '--no-first-run', '--no-default-browser-check', '--window-size=900,500', `http://localhost:3000/${page}`], { stdio: 'ignore' }).on('error', (e) => console.log(`     no browser: ${e.message}`));
    focused = false; typed = '';
    const b = chrome('write');
    // On a slow machine it starts behind the Finder.
    if (!await until(30_000, () => focused)) run('open', ['-a', 'Google Chrome']);
    if (!await until(20_000, () => focused)) console.log('     the browser did not come to the front');
    await sleep(2000);
    await speak(async () => { chrome('read'); await sleep(3000); });
    shot('6-browser-tab');
    check('browser: the tab it started in comes back and gets the words', typed.includes('this was spoken'), `typed "${typed}"`);
    b.kill(); await sleep(2500);

    // And of Safari, whose bars are built another way.
    const safari = (page) => run('open', ['-a', 'Safari', `http://localhost:3000/${page}`]);
    const backs = () => read(logs).split('back to the tab it started in').length - 1;
    focused = false; typed = '';
    safari('write');
    if (!await until(30_000, () => focused)) console.log('     Safari did not come to the front');
    await sleep(2500);
    const back = backs();
    await speak(async () => { safari('read'); await sleep(3000); });
    shot('6-safari-tab');
    check('Safari: the same', typed.includes('this was spoken') && backs() === back + 1, `typed "${typed}", brought back ${backs() - back}`);
    for (const pid of run('pgrep', ['-x', 'Safari']).stdout.split(/\s+/).filter(Boolean)) process.kill(Number(pid));
    await sleep(1500);
    go('text'); await sleep(800);
  }

  // Windows: the notch, a black shape at the top edge of the screen. Its window is see-through,
  // which it can only be from the start: switching the position builds it again.
  if (win && process.env.SMOKE_MICROPHONE) {
    const press = (name, nth = 1) => run(tool, ['press', name, String(nth)], { timeout: 40_000 }).stdout;
    // The first press by a tool that has only just found the page is sometimes lost on the way.
    for (let i = 1; i <= 3; i++) {
      const skip = press('^(Skip|Lewati)$'); await sleep(1500);
      const there = press('^(Appearance|Tampilan)$'); await sleep(1200);
      if (there === 'pressed') break;
      console.log(`     past the welcome, try ${i}: ${skip}, then ${there}`);
    }
    const middle = Number(run(tool, ['size']).stdout);
    const film = (name) => spawn(tool, ['film', path.join(out, `${name}.png`), '14', '45', String(middle - 260), '0', '520', '70']);
    // The middle of the notch, and just outside its rounded corner.
    const look = () => run(tool, ['pixels', `${middle},6`, `${middle},30`, `${middle - 217},33`, `${middle + 217},33`]).stdout.trim().split(' ');
    const speech = () => asked.filter((a) => a.kind === 'speech').length;
    const DICTATE = 'ctrl+alt+shift+v';

    // In a package Windows starts it at login by a task, not by the registry.
    if (pkg) {
      const page = press('^(General|Umum)$'); await sleep(1200);
      for (const on of [true, false]) {
        const there = press('^(Start at login|Jalankan saat login)$'); await sleep(2500);
        check(`starting at login can be switched ${on ? 'on' : 'off'}`, read(logs).includes(`start at login: asked ${on}, is ${on}`), `${page}, ${there}`);
      }
      shot('9-package-general');
      press('^(About|Tentang)$'); await sleep(1200);
      shot('9-package-about');
    }
    // The usage numbers: on since the welcome page told of them, the no forgets them all, and with the yes a day that is
    // over is sent once, also one that was counted by the version before.
    {
      const file = path.join(data, 'counts.json'), yesterday = new Date(Date.now() - 864e5).toISOString().slice(0, 10), sent = () => asked.filter((a) => a.kind === 'counts');
      const begun = await until(90_000, () => /"welcomeFirst":1/.test(read(file)) && read(file));
      check('it counts once the welcome page was left, and how', Boolean(begun) && sent().length === 0, `${read(file)} ${sent().map((a) => a.body).join(' ')}`);
      press('^(About|Tentang)$'); await sleep(1200);
      const no = press('^(Usage numbers|Hitungan pemakaian)$');
      check('switched off, it is all forgotten', await until(10_000, () => !existsSync(file)), no);
      writeFileSync(file, JSON.stringify({ [yesterday]: { popup: 3, voice: 2 } }));
      const yes = press('^(Usage numbers|Hitungan pemakaian)$');
      await until(45_000, () => sent().length > 0); await sleep(8000);
      check('switched on, a day that is over is sent, once', sent().length === 1 && sent()[0].body === JSON.stringify({ day: yesterday, counts: { popup: 3, voice: 2 } }), `${yes}: ${sent().map((a) => a.body).join(' ')}`);
      press('^(History|Riwayat)$');
      const today = await until(75_000, () => /"seeHistory":1/.test(read(file)) && read(file));
      check('and today is added up', Boolean(today) && !today.includes(yesterday), read(file));
      const map = press('^(Map|Peta)$'); await sleep(2500); shot('9-history-map');
      const time = press('^(Timeline|Garis waktu)$'); await sleep(1500); shot('9-history-time');
      const back = press('^(Canvas|Kanvas)$'); await sleep(800);
      check('history shows its map and its timeline', [map, time, back].every((x) => x === 'pressed'), [map, time, back].join(', '));
      press('^(List|Daftar)$'); await sleep(800);
      press('^(About|Tentang)$'); await sleep(1200);
      press('^(Usage numbers|Hitungan pemakaian)$');
      check('and switched off again, nothing is left', await until(10_000, () => !existsSync(file)));
    }
    press('^(Home|Beranda)$'); await sleep(1200);
    await tryIt((name) => press(`^${name}$`));
    press('^(Appearance|Tampilan)$'); await sleep(1200);

    // The small one first, then the large one; a new app starts with the one between.
    const small = press('^(Small|Kecil)$'); await sleep(1200);
    check('the popup can be made compact', small === 'pressed', small);
    const offered = press('^Notch$'); await sleep(1200);
    check('Windows offers the notch', offered === 'pressed', offered);
    shot('9-notch-in-settings');
    press('^(Translation|Terjemahan)$'); await sleep(1200);
    const beside = press('^(With the recording popup|Ikut popup rekaman)$'); await sleep(1200);
    press('^(Appearance|Tampilan)$'); await sleep(1200); // the large one is chosen there later
    console.log(`     indicator in the notch too: ${beside}`);
    // The words must go to the editor all the same (own_windows.rs).
    console.log(`     in front now: ${run(tool, ['inner'], { timeout: 20_000 }).stdout}`);
    const before = look();

    let n = speech();
    let had = read(text).split('this was spoken').length;
    await listen(DICTATE, () => film('9-notch-opens'), 700);
    const during = look();
    shot('9-notch-listening');
    check('the notch is black, at the top edge', during[0] === '000000' && during[1] === '000000', `${before} -> ${during}`);
    check('and see-through around its corners', during[2] === before[2] && during[3] === before[3], `${before} -> ${during}`);
    keys(DICTATE); await until(10_000, () => speech() > n); await sleep(500);
    film('9-notch-closes'); await sleep(3500);
    check('dictation works from the notch', read(text).split('this was spoken').length === had + 1, `text "${read(text)}"`);
    check('and the notch is gone afterwards', look()[0] === before[0], `${before} -> ${look()}`);
    await smallNotch(DICTATE);

    setClip('OLD CLIPBOARD'); await sleep(300);
    refuse = true;
    keys('ctrl+alt+v'); await sleep(2500);
    keys('ctrl+alt+v'); await until(12_000, () => getClip().trim().toLowerCase().startsWith('this was spoken')); await sleep(500);
    shot('9-notch-message');
    refuse = false;
    await sleep(6000); keys('esc'); await sleep(500);

    // A fresh editor comes with its text selected.
    ed.kill(); await sleep(500);
    const ed3 = editor('halo lagi');
    await until(10_000, () => read(text) === 'halo lagi'); await sleep(1200);
    n = asked.length;
    keys(TRANSLATE); film('9-notch-translating-opens');
    await until(8000, () => asked.length > n); await sleep(600);
    shot('9-notch-translating');
    const working = look();
    check('the translating notch is black, at the top edge', working[0] === '000000' && working[1] === '000000', `${before} -> ${working}`);
    await sleep(5000);
    check('and the text is translated', read(text) === '[HALO LAGI]', read(text));
    check('the translating notch is gone afterwards', look()[0] === before[0], `${before} -> ${look()}`);

    // Paint in front: nowhere to put a text. Ctrl+V goes nowhere, and the app has to notice and
    // say so, also with the clipboard history (Win+V) on, which reads every ordinary text.
    const kinds = () => run(tool, ['kinds']).stdout;
    const WAIT = 'ExcludeClipboardContentFromMonitorProcessing';
    run('reg', ['add', 'HKCU\\Software\\Microsoft\\Clipboard', '/v', 'EnableClipboardHistory', '/t', 'REG_DWORD', '/d', '1', '/f']);
    setClip('OLD CLIPBOARD');
    spawn('mspaint', [], { detached: true, stdio: 'ignore' }).on('error', () => {});
    // Beside a package Windows leaves a new program behind the others.
    if (win) run(tool, ['to-front', 'mspaint'], { timeout: 45_000 });
    // On a busy machine it took longer than five seconds, and the words went into the editor, as they should.
    await until(40_000, () => !/Smoke editor/i.test(run(tool, ['front']).stdout)); await sleep(3000);
    console.log(`     in front: ${run(tool, ['front']).stdout}`);
    n = speech();
    await listen(DICTATE);
    keys(DICTATE); await until(10_000, () => speech() > n); await sleep(2800);
    shot('9-no-field');
    check('with no text field in front, the app notices', read(logs).includes('left on the clipboard (untaken)'));
    check('the clipboard history is asked to wait', kinds().includes(WAIT), kinds());
    // The part of the editor that Paint leaves free.
    const byHand = () => read(logs).includes('pasted by hand');
    const looked = byHand();
    run(tool, ['click', '300', '695']); await sleep(900);
    check('the message stays until it is pasted', !byHand(), looked ? 'gone after looking at the kinds' : '');
    had = read(text).toLowerCase().split('this was spoken').length;
    console.log(`     in front: ${run(tool, ['front']).stdout}`);
    keys('ctrl+v'); await sleep(1500);
    shot('9-pasted-by-hand');
    check('pasted by hand, the words arrive', read(text).toLowerCase().split('this was spoken').length === had + 1, `text "${read(text)}"`);
    check('and the message leaves', read(logs).includes('pasted by hand'));
    check('the clipboard holds an ordinary text again', !kinds().includes(WAIT) && getClip().trim().toLowerCase().startsWith('this was spoken'), kinds());
    run('taskkill', ['/im', 'mspaint.exe', '/f']); await sleep(500);

    const back = press('^(Top|Atas)$'); await sleep(3500); // saved after a moment, then read again
    n = speech();
    had = read(text).toLowerCase().split('this was spoken').length;
    await listen(DICTATE);
    shot('9-pill-again');
    check('back to the pill', back === 'pressed' && look()[0] === before[0], `${back} ${before} -> ${look()}`);
    keys(DICTATE); await until(10_000, () => speech() > n); await sleep(3500);
    check('dictation works from the pill again', read(text).toLowerCase().split('this was spoken').length === had + 1, `text "${read(text)}"`);

    // The big popup: first the window that is there gets larger, then the notch. (The
    // sizes of the text are named "A Large" and so on, so there is one "Large".)
    for (const [name, button] of [['pill', '^(Large|Besar)$'], ['notch', '^Notch$']]) {
      const there = press(button); await sleep(3500);
      n = speech();
      had = read(text).toLowerCase().split('this was spoken').length;
      await listen(DICTATE);
      shot(`12-big-${name}`);
      const low = run(tool, ['pixels', `${middle - 200},90`]).stdout.trim();
      if (name === 'notch') check('the big notch reaches down to its wave', low === '000000', `${there}, ${low}`);
      keys(DICTATE); await until(10_000, () => speech() > n); await sleep(3500);
      check(`dictation works from the big ${name}`, there === 'pressed' && read(text).toLowerCase().split('this was spoken').length === had + 1, `${there}, text "${read(text)}"`);
    }
    // Settings saves a moment after the choice, and the page behind the shortcuts reads it again after that.
    press('^(Can be moved|Bisa dipindah)$'); await sleep(3500);
    await pulledNotch(DICTATE);
    press('^(Can be moved|Bisa dipindah)$'); press('^(Small|Kecil)$'); press('^(Top|Atas)$'); await sleep(2500);
    ed3.kill();
  }

  // 4. In a terminal: no key that could interrupt the running program, and only what is selected.
  if (!win && !mac) {
    ed.kill();
    const hit = path.join(out, 'interrupted');
    const term = spawn('xfce4-terminal', ['--disable-server', '-x', 'sh', '-c', `trap 'touch "${hit}"' INT; echo kucing; while :; do sleep 0.2; done`]);
    await sleep(4000);
    asked.length = 0;
    setClip('OLD CLIPBOARD'); await sleep(300);
    keys(TRANSLATE); await sleep(6000);
    shot('7-terminal');
    check('a terminal keeps its running program', !existsSync(hit));
    check('with nothing selected there, nothing is sent', asked.length === 0, JSON.stringify(asked));
    run('xdotool', ['mousemove', '25', '55', 'click', '--repeat', '2', '--delay', '80', '1']); await sleep(500);
    keys(TRANSLATE); await until(6000, () => asked.length > 0); await sleep(4000);
    shot('7-terminal-selected');
    check('the text selected there is translated', asked[0]?.text === 'kucing', JSON.stringify(asked));
    check('and the program still runs', !existsSync(hit));
    term.kill();
  }

  // The same in what is being typed there: the selected word is taken back and the translation
  // takes its place. An answer further up cannot be changed, so that one is shown.
  ed.kill();
  const inTerminal = async (kind, open, where) => {
    const lines = [1, 2].map((n) => path.join(out, `typed-${kind}-${n}.txt`));
    for (const f of lines) rmSync(f, { force: true });
    const write = (t) => (win || mac ? run(tool, ['type', t]) : run('xdotool', ['type', '--delay', '30', t]));
    const select = (word) => {
      const [x, y] = where(word) ?? [];
      if (!x) return console.log(`     "${word}" is not on the screen`);
      if (win || mac) run(tool, ['doubleclick', String(x), String(y)]); else run('xdotool', ['mousemove', String(x), String(y), 'click', '--repeat', '2', '--delay', '80', '1']);
    };
    // The old Windows console takes the first Enter for itself while something is marked.
    const enter = async (file) => { for (let i = 0; i < 3 && !existsSync(file); i++) { keys('enter'); await until(1500, () => existsSync(file)); } await sleep(300); return read(file).trim(); };
    open(...lines);
    // A rented Windows once never opened the old console at all: asked for a second time, it is there.
    if (!await until(25_000, () => where('anjing')) && win) { console.log(`     ${kind} did not open, once more`); open(...lines); await until(25_000, () => where('anjing')); }
    await sleep(win || mac ? 1500 : 4000);
    shot(`13-${kind}-open`);
    setClip('OLD CLIPBOARD'); await sleep(300);
    write('Keep kucing'); await sleep(700);
    asked.length = 0;
    if (win || mac) {
      keys(TRANSLATE); await sleep(5500);
      check(`${kind}: with nothing selected, nothing is sent`, asked.length === 0, JSON.stringify(asked));
    }
    select('kucing'); await sleep(500);
    keys(TRANSLATE); await until(8000, () => asked.length > 0); await sleep(4500);
    shot(`13-${kind}-replaced`);
    check(`${kind}: the word selected in the prompt is translated`, asked[0]?.text === 'kucing', JSON.stringify(asked));
    const first = await enter(lines[0]);
    check(`${kind}: and takes its place`, first === 'Keep [KUCING]', first);
    if (!win && !mac) return; // the screen of a terminal cannot be read there
    await sleep(1500);
    asked.length = 0;
    write('Draft'); await sleep(700);
    select('anjing'); await sleep(500);
    const filled = read(logs).split('popup filled').length;
    keys(TRANSLATE); await until(8000, () => asked.length > 0); await until(6000, popup); await sleep(1500);
    shot(`13-${kind}-shown`);
    check(`${kind}: a word further up is shown in its window`, asked[0]?.text === 'anjing' && !!popup(), `${JSON.stringify(asked)} ${read(logs).split('popup filled').length - filled}`);
    const second = await enter(lines[1]);
    check(`${kind}: and what was being typed stays`, second === 'Draft', second);
    keys('enter'); await sleep(1500); // the script ends, and its window closes
    // It would lie over the next terminal.
    const shown = popup();
    if (shown) pressIn(shown, 138);
    await sleep(800);
    check(`${kind}: the window can be closed`, !!shown && !popup());
  };
  const find = (word) => { const at = run(tool, ['find', word]).stdout.trim(); return at ? at.split(' ').map(Number) : null; };
  if (win) {
    const batch = (one, two) => {
      const f = path.join(out, 'typed.bat');
      writeFileSync(f, ['@echo off', 'title Smoke terminal', 'echo anjing', 'set /p "one=$ "', `>"${one}" echo %one%`, 'set /p "two=$ "', `>"${two}" echo %two%`, 'pause >nul', ''].join('\r\n'));
      return f;
    };
    // (Without quotes: the old console does not start with them. There are no spaces in the path.)
    const open = (program) => (one, two) => run('powershell', ['-NoProfile', '-Command', `Start-Process ${program} 'cmd.exe /c ${batch(one, two)}'`]);
    let up = null;
    const first = (word) => {
      if (up) return find(word);
      const front = run(tool, ['bring', 'Smoke terminal']);
      up = front.status === 0 ? find(word) : null;
      if (!up) console.log(`     no terminal yet, in front: ${front.stdout}`);
      return up;
    };
    await inTerminal('console', open('conhost.exe'), first);
    up = null;
    await inTerminal('windows-terminal', open('wt.exe'), first);
  } else {
    const script = (one, two) => {
      const f = path.join(out, 'typed.command');
      writeFileSync(f, ['#!/bin/bash', 'echo anjing', `read -e -r -p '> ' one; printf %s "$one" > "${one}"`, `read -e -r -p '> ' two; printf %s "$two" > "${two}"`, 'read -r', ''].join('\n'), { mode: 0o755 });
      return f;
    };
    if (mac) {
      await inTerminal('terminal', (one, two) => run('open', ['-a', 'Terminal', script(one, two)]), find);
      run('killall', ['Terminal']);
    } else {
      let term;
      const rows = { anjing: [25, 55], kucing: [100, 74] };
      await inTerminal('terminal', (one, two) => { term = spawn('xfce4-terminal', ['--disable-server', '-x', script(one, two)]); }, (word) => rows[word]);
      term.kill();
    }
  }

  // 5. The translation in its own window: the text stays, and so does the user's place in it.
  ed.kill(); await sleep(500);
  const ed2 = editor('selamat pagi');
  await until(10_000, () => read(text) === 'selamat pagi'); await sleep(1500);
  asked.length = 0;
  thinks = 6000; // the first one also has to build the window
  keys(`${ctrl}+alt+p`); await until(8000, () => asked.length > 0);
  check('the popup is there while it is being translated', await until(5500, () => read(logs).includes('popup translating')));
  await sleep(600);
  shot('7-popup-translating');
  await until(12_000, () => read(logs).includes('popup filled chars=14')); await sleep(1500);
  thinks = 1500;
  shot('7-popup');
  check('the popup asks for the translation', asked[0]?.text === 'selamat pagi', JSON.stringify(asked));
  check('shows it', read(logs).includes('popup filled chars=14'));
  check('and leaves the text alone', read(text) === 'selamat pagi', read(text));
  let at = popup();
  check('no taller than its text needs', at && at.h < 330, JSON.stringify(at));

  // Read, liked, and put in the place of the original after all.
  if (at) pressIn(at, 173);
  await until(8000, () => read(text) === '[SELAMAT PAGI]'); await sleep(1500);
  shot('7-popup-replaced');
  check('"Replace" puts it where the text was', read(text) === '[SELAMAT PAGI]', read(text));
  check('and the popup leaves', !popup(), JSON.stringify(popup()));

  // The last result once more, at the end of the text.
  keys('end'); await sleep(300);
  keys(`${ctrl}+alt+shift+l`);
  await until(8000, () => read(text) === '[SELAMAT PAGI][SELAMAT PAGI]'); await sleep(800);
  check('the last result is pasted again', read(text) === '[SELAMAT PAGI][SELAMAT PAGI]', read(text));

  // Cancelled in the popup: it stays away when the answer comes.
  keys(`${ctrl}+a`); await sleep(300);
  asked.length = 0;
  thinks = 6000;
  keys(`${ctrl}+alt+p`); await until(8000, () => asked.length > 0);
  await until(3000, popup); await sleep(700);
  at = popup();
  shot('7-popup-to-cancel');
  const filledBefore = read(logs).split('popup filled').length;
  if (at) pressIn(at, 45);
  await sleep(7500);
  thinks = 1500;
  check('cancelled in the popup, nothing comes any more', at && !popup() && read(logs).split('popup filled').length === filledBefore, JSON.stringify([at, popup()]));
  ed2.kill();

  // A browser takes what is pasted whether there is a text field or not, so there the app says
  // what to do if the text is not there.
  if (win || mac) {
    const program = win ? 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe' : '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
    const told = () => read(logs).split('a browser took the text').length - 1;
    for (const page of ['write', 'read']) {
      focused = false;
      const b = spawn(program, [`--user-data-dir=${path.join(out, `browser-${page}`)}`, '--no-first-run', '--no-default-browser-check', '--window-size=900,500', `--app=http://localhost:3000/${page}`], { stdio: 'ignore' });
      b.on('error', (e) => console.log(`     no browser: ${e.message}`));
      await sleep(win ? 9000 : 7000);
      if (win) console.log(`     brought to the front: ${run(tool, ['to-front', 'msedge'], { timeout: 45_000 }).stdout}`);
      // On a slow machine the window comes to the front later than that.
      if (!await until(25_000, () => focused)) console.log('     the browser did not come to the front');
      await sleep(1000);
      asked.length = 0; typed = '';
      const before = told();
      const filled = () => read(logs).split('popup filled').length;
      const shown = filled();
      keys(TRANSLATE); await until(8000, () => asked.length > 0);
      await until(8000, () => told() > before); await sleep(500);
      shot(`10-browser-${page}`);
      check(`browser, page to ${page}: the selected text is translated`, asked[0]?.text === 'selamat malam', JSON.stringify(asked));
      if (page === 'write') check('and replaced', typed === '[SELAMAT MALAM]', typed);
      else {
        await until(6000, () => filled() > shown);
        check('and shown in its own window, for lack of a text field', filled() > shown);
      }
      check('and the app knows that a browser does not tell', told() === before + 1);
      await sleep(2500);
      if (win) run('taskkill', ['/f', '/t', '/pid', String(b.pid)]); else b.kill();
      await sleep(1500);
    }
  }

  // Text in a picture. Esc, pressed twice, a region, and then the whole window at once.
  if (mac || win) {
    const SHOT = `${ctrl}+alt+o`;
    const count = (t) => read(logs).split(t).length - 1;
    at = popup();
    if (at) {
      if (mac) click(at.x + 22, at.y + 23); else click(at.x + at.w - 30, at.y + 16);
      await sleep(800);
      check('the window\'s own button closes the popup', !popup(), JSON.stringify([at, popup()]));
    }
    const ed4 = editor('selamat pagi');
    await until(10_000, () => read(text) === 'selamat pagi'); await sleep(1200);
    asked.length = 0;
    keys(SHOT); await sleep(2000);
    shot('11-choosing');
    keys('esc'); await sleep(1500);
    check('screenshot: Esc ends it', count('nothing selected') === 1 && asked.length === 0, `asked ${JSON.stringify(asked)}`);
    keys(SHOT); await sleep(2000);
    keys(SHOT); await sleep(2000);
    run(tool, ['drag', ...(mac ? ['50', '420', '690', '130'] : ['50', '410', '690', '560', path.join(out, '11-dragging.png')])]);
    // Reading a picture takes a rented Mac up to half a minute: it has no Neural Engine.
    await until(60_000, () => count('chars=') && asked.length > 0); await sleep(300);
    shot('11-translating');
    await until(20_000, () => count('translated in') === 1); await sleep(1500);
    shot('11-translated');
    check('pressed again while choosing, it starts anew', count('pressed (region)') === 3 && count('nothing selected') === 2);
    check('the text in the picture is translated', /selamat pagi/i.test(asked[0]?.text ?? ''), JSON.stringify(asked));
    check('and shown', count('translated in') === 1);
    check('with the picture', count('popup picture shown') === 1);

    child.kill(); await sleep(1500);
    const file = path.join(data, 'settings.json');
    const saved = JSON.parse(read(file) || '{}');
    saved.settings = { ...saved.settings, ...(mac ? { voicePopupPosition: 'notch' } : {}), prefs: { ...saved.settings?.prefs, popupSize: 'compact', screenshotOnePress: true } };
    writeFileSync(file, JSON.stringify(saved));
    start(); await sleep(9000);
    keys('esc');
    ed4.kill(); await sleep(500);
    const ed5 = editor('selamat malam lagi');
    await until(10_000, () => read(text) === 'selamat malam lagi'); await sleep(1200);
    asked.length = 0;
    keys(SHOT); await sleep(700);
    shot('11-window-reading');
    await until(60_000, () => count('translated in') === 2); await sleep(1500);
    shot('11-window-translated');
    check('one press takes the window', /selamat malam lagi/i.test(asked[0]?.text ?? '') && count('translated in') === 2, JSON.stringify(asked).slice(0, 300));
    // The window was too much: the popup lets one choose a part of it.
    const regions = count('pressed (region)');
    const picked = run(tool, mac ? ['press', 'Pick an area', path.basename(app)] : ['press', '^Pick an area$', '1', path.basename(app, '.exe')], { timeout: 40_000 }).stdout.trim();
    await sleep(2000);
    run(tool, ['drag', ...(mac ? ['50', '420', '690', '130'] : ['50', '410', '690', '560', path.join(out, '11-dragging-again.png')])]);
    await until(60_000, () => count('translated in') === 3); await sleep(1500);
    shot('11-area-after-window');
    check('and then only an area of it', count('pressed (region)') === regions + 1 && count('region chosen') === 2 && count('translated in') === 3, `${picked}; ${JSON.stringify(asked).slice(0, 300)}`);
    ed5.kill();

    // The small notch on a Mac, drawn here for lack of a camera (Windows had it above).
    if (mac && process.env.SMOKE_MICROPHONE) {
      await sleep(500);
      const ed6 = editor('halo');
      await until(10_000, () => read(text) === 'halo'); await sleep(1200);
      await smallNotch('cmd+alt+shift+v');
      ed6.kill();
    }
  }

  // The big popup, on a Mac also in the notch (Windows had both above).
  if (!win && process.env.SMOKE_MICROPHONE) {
    const DICTATE = `${ctrl}+alt+shift+v`;
    for (const place of mac ? ['center', 'notch'] : ['center']) {
      child.kill(); await sleep(1500);
      const file = path.join(data, 'settings.json');
      const saved = JSON.parse(read(file) || '{}');
      saved.settings = { ...saved.settings, voicePopupPosition: place, prefs: { ...saved.settings?.prefs, popupSize: 'big', voicePopupMovable: place === 'notch', welcomeDone: true } };
      writeFileSync(file, JSON.stringify(saved));
      start(); await sleep(8000);
      if (place === 'center') shot('12-settings');
      if (mac && place === 'center') await tryIt((name) => run(tool, ['press', name, path.basename(app)], { timeout: 40_000 }).stdout);
      const ed7 = editor('halo');
      await until(10_000, () => read(text) === 'halo'); await sleep(1200);
      const n = asked.length;
      await listen(DICTATE);
      shot(`12-big-${place}`);
      if (!mac) check('the big popup is in the middle', ...middle(460));
      else {
        const size = run(tool, ['window', place === 'notch' ? '484' : '460']).stdout.trim();
        const high = Number(size.split(' ')[3]);
        check(`the big popup has its size (${place})`, place === 'notch' ? high > 96 : high === 114, size);
      }
      keys(DICTATE); await until(10_000, () => asked.length > n); await sleep(3500);
      check(`dictation works from the big popup (${place})`, read(text).toLowerCase().includes('this was spoken'), `text "${read(text)}"`);
      if (place === 'notch') await pulledNotch(DICTATE);
      ed7.kill(); await sleep(500);
    }
  }

  // Somebody who rides over the wave (Settings › Appearance): the words arrive as ever, and the popup
  // shows its end and goes.
  if (process.env.SMOKE_MICROPHONE) {
    const DICTATE = `${ctrl}+alt+shift+v`;
    const stop = async () => { if (win) run('taskkill', ['/f', '/t', '/pid', String(child.pid)]); else child.kill(); await sleep(1500); };
    for (const look of mac ? ['motor', 'light', 'dragon'] : win ? ['coaster'] : ['rocket']) {
      await stop();
      const file = path.join(data, 'settings.json');
      const saved = JSON.parse(read(file) || '{}');
      saved.settings = { ...saved.settings, voicePopupPosition: 'center', prefs: { ...saved.settings?.prefs, popupSize: 'medium', popupLook: look, voicePopupMovable: false, welcomeDone: true, ...(look === 'light' ? { voiceReturn: 'stay' } : {}) } };
      writeFileSync(file, JSON.stringify(saved));
      start(); await sleep(8000);
      const ed9 = editor('halo');
      await until(10_000, () => read(text) === 'halo'); await sleep(1200);
      const n = asked.length;
      await listen(DICTATE);
      shot(`13-look-${look}-hears`);
      check(`the popup has the look that was chosen (${look})`, read(logs).includes(`look=${look}`));
      if (mac) { const size = run(tool, ['window', '376']).stdout.trim(); check('the medium popup has its size', Number(size.split(' ')[3]) === 86, size); }
      else if (!win) check('the medium popup is in the middle', ...middle(376));
      keys(DICTATE); await sleep(500);
      shot(`13-look-${look}-works`);
      await until(10_000, () => asked.length > n && read(text).toLowerCase().includes('this was spoken'));
      shot(`13-look-${look}-done`);
      await sleep(3500);
      check(`dictation works with it (${look})`, read(text).toLowerCase().includes('this was spoken'), `text "${read(text)}"`);
      if (mac) { const left = run(tool, ['window', '376']).stdout.trim(); check(`and the popup is gone again (${look})`, !/\d/.test(left), left); }
      if ((mac && look === 'motor') || (win && look === 'coaster')) {
        // Nobody said anything: who rides falls out of the popup, in a window that is there for a second.
        nothing = true;
        const words = read(text), before = read(logs).length, since = () => read(logs).slice(before);
        await listen(DICTATE); keys(DICTATE);
        const fell = await until(20_000, () => since().includes('it falls out of the popup'));
        for (const n of [1, 2, 3]) { shot(`13-fall-${n}`); await sleep(90); }
        check('nobody spoke: who rides falls out of the popup', fell, since().split('\n').filter((l) => /nobody|falls|no speech|empty/.test(l)).join(' / '));
        check('and the window it fell through is gone', await until(6000, () => since().includes('the window below the popup is gone')));
        await sleep(600);
        shot('13-fall-words');
        check('nothing is typed', read(text) === words, read(text));
        nothing = false;
        await sleep(4000);
      }
      if (mac && look === 'light') {
        // Somebody who wants to stay where they went meanwhile does.
        const was = read(text).split('this was spoken').length;
        await listen(DICTATE);
        run('open', ['-a', 'Finder']); await sleep(1500);
        keys(DICTATE);
        check('with "Stay here" the words arrive all the same', await until(20_000, () => read(text).split('this was spoken').length > was), read(text));
        check('and the Finder is in front again', await until(6000, () => /Finder/.test(inFront())), inFront());
      }
      ed9.kill(); await sleep(500);
    }
    await stop();
    const file = path.join(data, 'settings.json');
    const saved = JSON.parse(read(file) || '{}');
    writeFileSync(file, JSON.stringify({ ...saved, settings: { ...saved.settings, prefs: { ...saved.settings?.prefs, popupLook: 'wave' } } }));
    start(); await sleep(8000);
  }

  // The sound of the computer is off while it records and comes back whatever happens.
  if (mac && process.env.SMOKE_MICROPHONE) {
    const DICTATE = `${ctrl}+alt+shift+v`;
    const off = () => run('osascript', ['-e', 'output muted of (get volume settings)']).stdout.trim() === 'true';
    const pids = (of) => run('pgrep', ['-f', '--', of]).stdout.split(/\s+/).filter(Boolean).map(Number);
    const back = async (ms) => { const t = Date.now(); return (await until(ms, () => !off())) && `after ${Date.now() - t} ms`; };
    const again = async () => { await sleep(1500); start(); await sleep(8000); };
    check('the sound is on before', !off());
    await listen(DICTATE);
    const guards = pids('--sound-guard');
    check('it is off while it records, with one guard', off() && guards.length === 1, `off ${off()}, guards ${guards.length}, ${run('ps', ['-o', 'rss=', '-p', guards.join(',') || '1']).stdout.trim()} KB`);
    keys(DICTATE); await sleep(4000);
    check('and on again afterwards, the guard gone', !off() && !pids('--sound-guard').length);

    await listen(DICTATE);
    let was = off();
    child.kill('SIGKILL');
    let came = await back(5000);
    check('killed while it records: the sound comes back at once', was && !!came, came);
    await again();

    await listen(DICTATE);
    was = off();
    for (const pid of pids('--sound-guard')) process.kill(pid, 'SIGKILL');
    child.kill('SIGKILL'); await sleep(2500);
    const still = off();
    start();
    came = await back(8000);
    check('the guard killed as well: the next start gives it back', was && still && !!came, `${came}, off before ${was}, after ${still}`);
    await sleep(8000);

    // Its pages are gone, so nobody tells it to turn the sound on again.
    await listen(DICTATE);
    was = off();
    for (const pid of pids('com.apple.WebKit.WebContent')) process.kill(pid, 'SIGKILL');
    came = await back(30_000);
    check('its pages crash while it records: the sound comes back by itself', was && !!came, came);
    child.kill(); await again();
  }

  // 6. Opening it again does not start a second one.
  // (macOS does that for an app in a bundle, not for this bare program.)
  const n = copies();
  if (!mac) spawn(app, [], { env, stdio: 'ignore', detached: true }).unref();
  await sleep(mac ? 0 : 6000);
  if (!mac) check('opening the app again shows the running one', copies() === n, `${n} -> ${copies()}`);
  shot('8-opened-again');
  check('the app is still running', gone === null);
} catch (e) {
  check('the test itself', false, e.stack);
  shot('error');
}
// The Store updates a package. The app of the website asks four seconds after its start.
if (pkg) check('the package never looks for an update itself', !/ update +(up to date|available|check failed|background)/.test(read(logs)));
console.log('\n--- diagnostics.log ---\n' + read(logs));
writeFileSync(path.join(out, 'diagnostics.log'), read(logs));
child.kill();
process.exit(failed ? 1 : 0);
