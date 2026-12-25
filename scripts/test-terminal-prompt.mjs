#!/usr/bin/env node
/**
 * What may be deleted from a terminal, checked against the real screens of the agents people use
 * (taken 2026-12-25: Claude Code 2.1.358, Codex 0.180.0, OpenCode 2.6.7, omp 19.8.14, zsh).
 *
 * The prompt of an agent holds the message the user is writing. Backspace works at its end only,
 * so a selection further up, or in the middle, must never be "replaced".
 * Run: node scripts/test-terminal-prompt.mjs
 */
import assert from 'node:assert/strict';
import { mkdtempSync, copyFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const dir = mkdtempSync(join(tmpdir(), 'terminal-'));
copyFileSync(join(root, 'src/utils/terminalPrompt.ts'), join(dir, 'terminalPrompt.ts'));
const { typedText, endsPrompt, onScreen } = await import(pathToFileURL(join(dir, 'terminalPrompt.ts')).href);
rmSync(dir, { recursive: true });

const claude = (...typed) => `
! echo The build failed because the port is already in use
  ⎿  The build failed because the port is already in use

❯ tolong jelaskan
● Port 3000 dipakai proses lain.

──────────────────────────────────────────────────────────────
❯\u00a0${typed.join('\n')}
──────────────────────────────────────────────────────────────
  ⏸ manual mode on              ctrl+y to paste deleted text`;
const codex = (...typed) => `
• Port 3000 dipakai proses lain.


› ${typed.join('\n')}

  GPT-6.3 Astra default · ~/kerja`;
const opencode = (...typed) => `
  ┃
  ┃  tolong jelaskan
  ┃

  Port 3000 dipakai proses lain.

  ┃
${typed.map((t) => `  ┃  ${t}`.trimEnd()).join('\n')}
  ┃
  ┃  Build · Big Pickle OpenCode
  ╹▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀
  ~/kerja  shift+tab agents  ctrl+p commands`;
const omp = (...typed) => `
 Port 3000 dipakai proses lain.

 π > ◒ GPT-6.1 Sol > 📁 kerja ▶────╎┃─1.1M─
╰─ ${typed.join('\n')}`;
const gemini = (...typed) => `
✦ Port 3000 dipakai proses lain.

╭────────────────────────────────────────────────────────────╮
│ > ${typed.map((t) => t.padEnd(56)).join(' │\n│ ')} │
╰────────────────────────────────────────────────────────────╯
 ~/kerja    no sandbox    gemini-3-pro`;

const long = ['Tolong perbaiki ini: saya mau tombolnya hijau lalu', '  ukurannya diperbesar sedikit supaya orang tua gampang', '  menekannya dan tidak salah pencet'];
let n = 0;
const is = (name, got, want) => { n++; assert.equal(got, want, name); };

for (const [name, screen, start] of [['Claude Code', claude, '❯\u00a0'], ['Codex', codex, '› '], ['omp', omp, '╰─ '], ['Gemini', gemini, '│ > ']]) {
  const all = typedText(start + long.join('\n'));
  is(`${name}: the mark and the indent are not text`, all.text, long.map((l) => l.trim()).join('\n'));
  is(`${name}: as many keys as letters typed`, all.keys, long.map((l) => l.trim()).join(' ').length);
  is(`${name}: all of it`, endsPrompt(screen(...long), all.text), true);
  is(`${name}: from the middle to the end`, endsPrompt(screen(...long), typedText('supaya orang tua gampang\n  menekannya dan tidak salah pencet').text), true);
  is(`${name}: three lines, one empty`, endsPrompt(screen('halo dunia', '', '  baris ketiga'), 'halo dunia\n\nbaris ketiga'), true);
  is(`${name}: an answer further up`, endsPrompt(screen('tulisan yang belum dikirim'), 'Port 3000 dipakai proses lain.'), false);
  is(`${name}: text that is not there`, endsPrompt(screen('tulisan yang belum dikirim'), 'dari clipboard lama'), false);
}
is('OpenCode: all of it', endsPrompt(opencode(...long.map((l) => l.trim())), long.map((l) => l.trim()).join('\n')), true);
is('OpenCode: copied with its bar', typedText('┃  halo dunia\n  ┃\n  ┃  baris ketiga').text, 'halo dunia\n\nbaris ketiga');
is('OpenCode: an answer further up', endsPrompt(opencode('belum dikirim'), 'Port 3000 dipakai proses lain.'), false);
is('OpenCode: a message sent before', endsPrompt(opencode('belum dikirim'), 'tolong jelaskan'), false);

// The middle: only where the end of the prompt can be told.
for (const [name, screen] of [['Claude Code', claude], ['Codex', codex], ['OpenCode', opencode], ['Gemini', gemini]]) {
  is(`${name}: the middle of a line`, endsPrompt(screen('tolong ganti warnanya, lalu tes'), 'ganti warnanya'), false);
  is(`${name}: the first of two lines`, endsPrompt(screen('halo dunia', '', '  baris ketiga'), 'halo dunia'), false);
}
is('Claude Code: a message sent before', endsPrompt(claude('belum dikirim'), 'tolong jelaskan'), false);
is('omp: a grey suggestion behind the text', endsPrompt(omp('saya mau hijack'), 'saya mau hij'), true);

// Shells.
const zsh = 'mac% echo The build failed\nThe build failed\nmac% echo saya mau tombolnya hijau; ls';
is('zsh: the command', endsPrompt(zsh, 'echo saya mau tombolnya hijau; ls'), true);
is('zsh: part of it', endsPrompt(zsh, 'saya mau tombolnya hijau'), true);
is('zsh: what a command printed', endsPrompt(zsh, 'The build failed'), false);
is('PowerShell', endsPrompt('kucing\nPS C:\\Users\\ani> git commit -m "perbaiki tombol"      \n      ', 'perbaiki tombol'), true);
is('cmd', endsPrompt('kucing\n\nC:\\Users\\ani>sepeda   \n   \n', 'sepeda'), true);
is('cmd: what was printed', endsPrompt('kucing\n\nC:\\Users\\ani>sepeda   \n   \n', 'kucing'), false);
is('fish, wrapped', endsPrompt('ani@mac ~/k> git commit -m "perbaiki tombol yang terlalu\nkecil di halaman depan"', 'perbaiki tombol yang terlalukecil di halaman depan'), true);
is('a prompt nobody knows', endsPrompt('halo\nketik di sini: kucing', 'kucing'), true);
is('a screen that cannot be read', endsPrompt(null, 'kucing'), true);

is('old clipboard text is not on the screen', onScreen(claude('halo'), 'dari clipboard lama'), false);
is('selected text is, over two rows too', onScreen(claude(...long), 'supaya orang tua gampang menekannya'), true);

// Counting.
is('an emoji is one key', typedText('hijau 🎉 ya').keys, 10);
is('so is a family', typedText('👨‍👩‍👧 ok').keys, 4);
is('empty rows around it are not typed', typedText('\n  halo  \n\n').keys, 4);
is('a deeper indent was typed', typedText('❯ if x:\n      return\n  end').text, 'if x:\n    return\nend');
is('a quote in the text stays', typedText('> halo').text, '> halo');
is('nothing', typedText(' \n ').keys, 0);
console.log(`ok: ${n} checks of what may be replaced in a terminal`);
