// The speech library (sherpa-onnx) is linked into the app as it comes from its makers' release page, and its own build
// script takes whatever lies there. So it is fetched here first and compared with the hash we know: another file under
// the same name ends the build. A copy the build cache kept is thrown away, so that every build unpacks the checked one.
//
//   node scripts/fetch-speech-library.mjs [linux-x64 | mac-arm64 | mac-x64 | win-x64]
//
// A new version of sherpa-onnx (src-tauri/Cargo.lock) needs its four hashes here: `gh api
// repos/k2-fsa/sherpa-onnx/releases/tags/v<version>` gives them as `digest`; compare one with a file you have used.
import { createHash } from 'node:crypto';
import { appendFileSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

const VERSION = '1.13.8';
const FILES = {
  'linux-x64': ['linux-x64-static-lib', 'e1fdc5b67530e15741ef897fa5ffff297056f3bf0c6d829a27af9225a4c4b5a6'],
  'mac-arm64': ['osx-arm64-static-lib', '9091bf160dc7fdacedbc906b212badf53c2993f4e5277a0e03998e96c31d60da'],
  'mac-x64': ['osx-x64-static-lib', 'a3f88da3e54c850a12d61431e73f8affcd1f13738b75b768847dd79541835b4b'],
  'win-x64': ['win-x64-static-MT-Release-lib', '56ffcf3c454c1f14f7bc9887286cc8143e7e542dc632804e1c447d5f8d534eaf'],
};

const root = resolve(import.meta.dirname, '..');
const locked = /name = "sherpa-onnx-sys"\nversion = "([^"]+)"/.exec(readFileSync(join(root, 'src-tauri/Cargo.lock'), 'utf8').replaceAll('\r\n', '\n'))?.[1];
if (locked !== VERSION) throw new Error(`Cargo.lock has sherpa-onnx ${locked}, the hashes here are those of ${VERSION}`);

const here = { linux: 'linux', darwin: 'mac', win32: 'win' }[process.platform] + '-' + process.arch;
const [part, sha256] = FILES[process.argv[2] ?? here] ?? [];
if (!part) throw new Error(`no speech library for ${process.argv[2] ?? here}`);

const name = `sherpa-onnx-v${VERSION}-${part}.tar.bz2`;
const folder = join(process.env.RUNNER_TEMP ?? tmpdir(), 'speech-library');
const file = join(folder, name);
const hashOf = (bytes) => createHash('sha256').update(bytes).digest('hex');

mkdirSync(folder, { recursive: true });
if (!existsSync(file) || hashOf(readFileSync(file)) !== sha256) {
  for (let again = 0; ; again++) {
    try {
      const answer = await fetch(`https://github.com/k2-fsa/sherpa-onnx/releases/download/v${VERSION}/${name}`, { signal: AbortSignal.timeout(300_000) });
      if (!answer.ok) throw new Error(`HTTP ${answer.status}`);
      const bytes = Buffer.from(await answer.arrayBuffer());
      const got = hashOf(bytes);
      if (got !== sha256) {
        console.error(`${name} is not the file we know: sha256 ${got}, expected ${sha256}`);
        process.exit(1); // no other try: this is no trouble of the network
      }
      writeFileSync(file, bytes);
      break;
    } catch (e) {
      if (again >= 4) throw e;
      console.log(`again, after: ${e}`);
      await new Promise((r) => setTimeout(r, 4000 * (again + 1)));
    }
  }
}

// What an earlier build unpacked, and its note that this was done. (On one's own computer: `cargo clean -p sherpa-onnx-sys`.)
const target = join(root, 'src-tauri/target');
const forget = (dir, deep) => {
  if (!existsSync(dir)) return;
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    if (!e.isDirectory()) continue;
    if (e.name.startsWith('sherpa-onnx')) rmSync(join(dir, e.name), { recursive: true, force: true });
    else if (deep > 0) forget(join(dir, e.name), deep - 1);
  }
};
if (process.env.GITHUB_ENV) {
  rmSync(join(target, 'sherpa-onnx-prebuilt'), { recursive: true, force: true });
  forget(target, 4);
  appendFileSync(process.env.GITHUB_ENV, `SHERPA_ONNX_ARCHIVE_DIR=${folder}\n`);
}
console.log(`${name}: checked${process.env.GITHUB_ENV ? '' : `\nexport SHERPA_ONNX_ARCHIVE_DIR=${folder}`}`);
