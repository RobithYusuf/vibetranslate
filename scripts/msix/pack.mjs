// The package for the Microsoft Store: the built program, its licences, the icons under the names
// Windows looks for, and the manifest. The Store signs it, so it is not signed here.
//
//   node scripts/msix/pack.mjs --exe <vibetranslate.exe> --out <folder>
//        --name <Package/Identity/Name> --publisher <Package/Identity/Publisher, "CN=…">
//        --publisher-name <Package/Properties/PublisherDisplayName> [--display-name <reserved name>] [--alias]
//
// The three come from Partner Center (Product identity). --alias lets a test start the installed
// package by a path; the package for the Store goes without. On other systems than Windows everything
// is put together and looked at, but not packed.
import { spawnSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';

const here = path.dirname(fileURLToPath(import.meta.url));
const tauri = path.join(here, '../../src-tauri');
const stop = (why) => { console.error(`pack: ${why}`); process.exit(1); };

const { values: v } = parseArgs({ options: {
  exe: { type: 'string' }, out: { type: 'string' }, name: { type: 'string' }, publisher: { type: 'string' },
  'publisher-name': { type: 'string' }, 'display-name': { type: 'string', default: 'VibeTranslate' }, alias: { type: 'boolean', default: false },
} });
for (const k of ['exe', 'out', 'name', 'publisher', 'publisher-name']) if (!v[k]?.trim()) stop(`--${k} is missing`);
if (!/^[A-Za-z0-9.-]{3,50}$/.test(v.name)) stop(`"${v.name}" cannot be the name of a package`);
if (!/^CN=/.test(v.publisher)) stop('the publisher begins with CN= (Partner Center, Product identity)');

const conf = JSON.parse(readFileSync(path.join(tauri, 'tauri.conf.json'), 'utf8'));
// Four numbers; the last one belongs to the Store and has to be 0, the first may not be.
const version = `${conf.version}.0`;
if (!/^[1-9]\d{0,4}\.\d{1,5}\.\d{1,5}\.0$/.test(version) || version.split('.').some((n) => Number(n) > 65535)) stop(`version ${version}`);

// What the program needs from outside must be part of Windows: a package cannot bring an installer
// along, and the libraries of Visual C++ are missing on a new computer.
const imports = (file) => {
  const b = readFileSync(file);
  if (b.toString('latin1', 0, 2) !== 'MZ') stop(`${file} is no Windows program`);
  const pe = b.readUInt32LE(0x3c), sections = pe + 24 + b.readUInt16LE(pe + 20);
  if (b.readUInt16LE(pe + 4) !== 0x8664) stop(`${file} is not made for x64`);
  const at = (rva) => {
    for (let i = 0; i < b.readUInt16LE(pe + 6); i++) {
      const s = sections + i * 40, from = b.readUInt32LE(s + 12);
      if (rva >= from && rva < from + b.readUInt32LE(s + 8)) return b.readUInt32LE(s + 20) + rva - from;
    }
    return stop(`${file} cannot be read`);
  };
  const names = [], table = b.readUInt32LE(pe + 24 + 112 + 8);
  for (let o = at(table); b.readUInt32LE(o + 12); o += 20) { const n = at(b.readUInt32LE(o + 12)); names.push(b.toString('latin1', n, b.indexOf(0, n)).toLowerCase()); }
  return names;
};
const foreign = imports(v.exe).filter((n) => /^(vcruntime|msvcp|vcomp|concrt|webview2loader|onnxruntime|sherpa)/.test(n));
if (foreign.length) stop(`the program needs ${foreign.join(', ')}, which is not in the package`);

const out = path.resolve(v.out), root = path.join(out, 'package'), assets = path.join(root, 'Assets');
rmSync(root, { recursive: true, force: true });
mkdirSync(assets, { recursive: true });

// The icons: each in the sizes for larger screens, and the small ones exactly as large as they are shown,
// once on a plate of the system's colour and once without one.
const icon = (from, to) => copyFileSync(path.join(tauri, 'icons', from), path.join(assets, to));
icon('Square44x44Logo.png', 'Square44x44Logo.png');
icon('msix/88.png', 'Square44x44Logo.scale-200.png');
icon('msix/176.png', 'Square44x44Logo.scale-400.png');
icon('Square150x150Logo.png', 'Square150x150Logo.png');
icon('msix/300.png', 'Square150x150Logo.scale-200.png');
icon('StoreLogo.png', 'StoreLogo.png');
icon('msix/100.png', 'StoreLogo.scale-200.png');
icon('msix/200.png', 'StoreLogo.scale-400.png');
for (const size of [16, 20, 24, 30, 32, 36, 40, 48, 60, 64, 72, 80, 96, 256])
  for (const kind of ['', '_altform-unplated', '_altform-lightunplated']) icon(`msix/${size}.png`, `Square44x44Logo.targetsize-${size}${kind}.png`);

const xml = (s) => s.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);
const alias = `        <uap5:Extension Category="windows.appExecutionAlias" Executable="vibetranslate.exe" EntryPoint="Windows.FullTrustApplication">
          <uap5:AppExecutionAlias><uap5:ExecutionAlias Alias="vibetranslate.exe" /></uap5:AppExecutionAlias>
        </uap5:Extension>\n`;
const fill = {
  NAME: xml(v.name), PUBLISHER: xml(v.publisher), PUBLISHER_NAME: xml(v['publisher-name']), DISPLAY_NAME: xml(v['display-name']),
  VERSION: version, DESCRIPTION: xml(conf.bundle.shortDescription), ALIAS: v.alias ? alias : '',
};
const manifest = readFileSync(path.join(here, 'AppxManifest.xml'), 'utf8').replace(/\{\{(\w+)\}\}/g, (_, k) => fill[k] ?? stop(`nothing for ${k}`));
writeFileSync(path.join(root, 'AppxManifest.xml'), manifest);
for (const [, file] of manifest.matchAll(/(Assets\\[\w.]+)/g)) if (!existsSync(path.join(root, file.replace('\\', '/')))) stop(`${file} is missing`);

const windows = process.platform === 'win32';
const kit = () => {
  const bin = 'C:\\Program Files (x86)\\Windows Kits\\10\\bin';
  const found = readdirSync(bin).filter((d) => /^10\./.test(d) && existsSync(path.join(bin, d, 'x64', 'makeappx.exe')))
    .sort((a, b) => a.localeCompare(b, 'en', { numeric: true })).pop();
  return found ? path.join(bin, found, 'x64') : stop('no Windows kit with makeappx');
};
const run = (tool, args) => {
  const r = spawnSync(path.join(kit(), tool), args, { encoding: 'utf8', cwd: out });
  if (r.status !== 0) stop(`${tool} ${args[0]}: ${r.stdout}\n${r.stderr}`);
};
if (windows) {
  // The list of the icons by size. Made while nothing else lies there, or the program would be listed too.
  const config = path.join(out, 'priconfig.xml');
  run('makepri.exe', ['createconfig', '/cf', config, '/dq', 'en-US', '/o']);
  // Without this part all sizes stay in the one list; with it there is a file for each, meant for packages in parts.
  writeFileSync(config, readFileSync(config, 'utf8').replace(/<packaging>[\s\S]*?<\/packaging>/, ''));
  run('makepri.exe', ['new', '/pr', root, '/cf', config, '/mn', path.join(root, 'AppxManifest.xml'), '/of', path.join(root, 'resources.pri'), '/o']);
  const lists = readdirSync(root).filter((f) => f.endsWith('.pri'));
  if (lists.join() !== 'resources.pri') stop(`one list of resources expected, there are ${lists}`);
}

copyFileSync(v.exe, path.join(root, 'vibetranslate.exe'));
// Beside the program, where the ordinary installer puts them too.
mkdirSync(path.join(root, 'resources'));
for (const file of conf.bundle.resources) copyFileSync(path.join(tauri, file), path.join(root, file));

if (!windows) { console.log(`put together in ${root}, version ${version}; only Windows can pack it`); process.exit(0); }
const file = path.join(out, `VibeTranslate_${version}_x64.msix`);
run('makeappx.exe', ['pack', '/d', root, '/p', file, '/o']);
console.log(`${file}  ${Math.round(statSync(file).size / 1e6)} MB`);
