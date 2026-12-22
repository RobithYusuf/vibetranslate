// Starts the built app on a real desktop and uses it like a person: select text, press the
// shortcut, look at what the text became. Windows and Linux had no such check, and dictation was
// broken on Windows for eighteen releases without anybody knowing.
//
//   node scripts/smoke/smoke.mjs <path to the app> <output folder>
//
// The app has to be built with VITE_API_URL=http://localhost:3000: this script answers there, so
// no text or sound leaves the machine.
import { spawn, spawnSync } from 'node:child_process';
import { appendFileSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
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
let refuse = false; // answer translations with "busy", as the free server does when it is full
http.createServer((req, res) => {
  const parts = [];
  req.on('data', (d) => parts.push(d));
  req.on('end', async () => {
    const body = Buffer.concat(parts);
    const cors = { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*', 'access-control-allow-private-network': 'true' };
    if (req.method === 'OPTIONS') { res.writeHead(204, cors); return res.end(); }
    let reply = { success: true };
    let code = 200;
    if (req.url.includes('/status')) {
      reply = { success: true, fallbackEnabled: true, available: true, models: [], defaultModel: 'smoke' };
    } else if (req.url === '/api/translate' && req.method === 'POST') {
      const q = JSON.parse(body.toString());
      asked.push({ kind: 'translate', text: q.text });
      await sleep(refuse ? 200 : 1500);
      if (refuse) code = 429;
      reply = refuse ? { error: 'Server busy' } : { success: true, translatedText: `[${q.text.toUpperCase()}]`, provider: 'smoke' };
    } else if (req.url === '/api/transcribe' && req.method === 'POST') {
      // The recording sits after the form's own headers.
      const at = body.indexOf('\r\n\r\n') + 4;
      asked.push({ kind: 'speech', head: body.subarray(at, at + 4).toString('latin1'), bytes: body.length });
      await sleep(600);
      reply = { success: true, text: 'this was spoken', language: 'en' };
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
  const r = run(csc, ['/nologo', `/out:${tool}`, path.join(here, 'tool.cs')]);
  if (r.status !== 0) { console.error(r.stdout, r.stderr); process.exit(1); }
}
if (mac) {
  const r = run('swiftc', ['-O', '-o', tool, path.join(here, 'tool.swift')], { timeout: 120_000 });
  if (r.status !== 0) { console.error(r.stderr); process.exit(1); }
  console.log(`may press keys: ${run(tool, ['trusted']).stdout.trim()}`);
}
const keys = (k) => (win || mac ? run(tool, ['keys', k]) : run('xdotool', ['key', '--delay', '30', k.replace('end', 'End').replace('esc', 'Escape')]));
const shot = (name) => (mac ? run('screencapture', ['-x', path.join(out, `${name}.png`)]) : win ? run(tool, ['shot', path.join(out, `${name}.png`)]) : run('import', ['-window', 'root', path.join(out, `${name}.png`)]));
const setClip = (t) => (win || mac ? run(tool, ['clip', t]) : run('sh', ['-c', 'printf %s "$1" | xclip -selection clipboard >/dev/null 2>&1', '_', t]));
const getClip = () => (win || mac ? run(tool, ['getclip']) : run('xclip', ['-selection', 'clipboard', '-o'])).stdout;
const editor = (t) => {
  rmSync(`${text}.blur`, { force: true });
  return win || mac ? spawn(tool, ['edit', text, t]) : spawn('python3', [path.join(here, 'editor.py'), text, t], { stdio: 'inherit' });
};
const copies = () => (win
  ? run('tasklist', ['/fi', `imagename eq ${path.basename(app)}`, '/fo', 'csv', '/nh']).stdout.split('\n').filter((l) => l.includes(path.basename(app))).length
  : run('pgrep', ['-xc', path.basename(app).slice(0, 15)]).stdout.trim() | 0);

// ---- the app
const env = { ...process.env, WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS: '--disable-features=LocalNetworkAccessChecks,BlockInsecurePrivateNetworkRequests' };
const child = spawn(app, [], { env, stdio: ['ignore', 'inherit', 'inherit'] });
let gone = null;
child.on('exit', (code) => { gone = code ?? 'signal'; });
const data = mac ? path.join(os.homedir(), 'Library/Application Support/id.vibetranslate.desktop') : win ? path.join(process.env.APPDATA, 'id.vibetranslate.desktop') : path.join(os.homedir(), '.local/share/id.vibetranslate.desktop');
const logs = mac ? path.join(os.homedir(), 'Library/Logs/id.vibetranslate.desktop/diagnostics.log') : win ? path.join(process.env.LOCALAPPDATA, 'id.vibetranslate.desktop/logs/diagnostics.log') : path.join(data, 'logs/diagnostics.log');
const TRANSLATE = mac ? 'cmd+alt+t' : win ? 'ctrl+alt+t' : 'ctrl+alt+r';
const ctrl = mac ? 'cmd' : 'ctrl';

try {
  const bound = await until(60_000, () => gone !== null || existsSync(path.join(data, 'bindings.json')));
  check('the app starts and registers its shortcuts', bound && gone === null, gone === null ? '' : `it ended: ${gone}`);
  await sleep(3000);
  shot('1-first-start');

  // 1. Selected text is replaced.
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
  const kept = win || mac ? !existsSync(`${text}.blur`) : [...seen].join() === 'Smoke editor';
  const replaced = await until(12_000, () => read(text) === '[HALO DUNIA]');
  check('the selected text is replaced by its translation', replaced, `asked ${JSON.stringify(asked)}, text "${read(text)}"`);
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
  keys(`${ctrl}+alt+shift+v`); await sleep(2500);
  shot('5-listening');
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
    keys(`${ctrl}+alt+v`); await sleep(2500);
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
      const n = asked.filter((a) => a.kind === 'speech').length;
      keys('cmd+alt+shift+v'); await sleep(2500);
      await meanwhile(); await sleep(1200);
      keys('cmd+alt+shift+v');
      await until(10_000, () => asked.filter((a) => a.kind === 'speech').length > n);
      await sleep(2500);
    };
    const count = () => read(text).split('this was spoken').length - 1;
    const go = (place) => run(tool, ['go', place]);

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

    await speak(async () => { go('page'); });
    shot('6-field-gone');
    check('with the field gone, the words are on the clipboard', getClip().trim().startsWith('this was spoken'), getClip().slice(0, 60));
    check('and the app says so', read(logs).includes('left on the clipboard'));
    await sleep(2500);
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

  // 5. The translation in its own window: the text stays, and so does the user's place in it.
  ed.kill(); await sleep(500);
  const ed2 = editor('selamat pagi');
  await until(10_000, () => read(text) === 'selamat pagi'); await sleep(1500);
  asked.length = 0;
  keys(`${ctrl}+alt+p`); await until(8000, () => asked.length > 0); await sleep(4000);
  shot('7-popup');
  check('the popup asks for the translation', asked[0]?.text === 'selamat pagi', JSON.stringify(asked));
  check('shows it', read(logs).includes('popup filled chars=14'));
  check('and leaves the text alone', read(text) === 'selamat pagi', read(text));
  ed2.kill();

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
console.log('\n--- diagnostics.log ---\n' + read(logs));
writeFileSync(path.join(out, 'diagnostics.log'), read(logs));
child.kill();
process.exit(failed ? 1 : 0);
