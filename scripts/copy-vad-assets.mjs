// Copies Silero VAD + onnxruntime-web WASM assets into public/ so they are
// served from the app origin ('self') inside the Tauri webview — no CDN, fully
// offline, and CSP-safe. Run via predev/prebuild hooks. Idempotent.
import { copyFileSync, mkdirSync, existsSync, statSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const pub = join(root, 'public');
mkdirSync(pub, { recursive: true });

const vad = join(root, 'node_modules', '@ricky0123', 'vad-web', 'dist');
const ort = join(root, 'node_modules', 'onnxruntime-web', 'dist');

const assets = [
  // Silero VAD worklet + model (v5 = current Silero)
  [join(vad, 'vad.worklet.bundle.min.js'), 'vad.worklet.bundle.min.js'],
  [join(vad, 'silero_vad_v5.onnx'), 'silero_vad_v5.onnx'],
  // onnxruntime-web WASM runtime (CPU loader + binary only — no WebGPU/jsep,
  // which would add ~26MB we never use for Silero inference).
  [join(ort, 'ort-wasm-simd-threaded.mjs'), 'ort-wasm-simd-threaded.mjs'],
  [join(ort, 'ort-wasm-simd-threaded.wasm'), 'ort-wasm-simd-threaded.wasm'],
  // The translation engine of the subtitles and of whole files (src/services/localTranslator.ts), as published.
  ...['translator-worker.js', 'bergamot-translator-worker.js', 'bergamot-translator-worker.wasm']
    .map((f) => [join(root, 'node_modules', '@browsermt', 'bergamot-translator', 'worker', f), `bergamot/${f}`]),
  [join(root, 'scripts', 'translator-start.js'), 'bergamot/translator-start.js'],
  // Letters for translated PDFs: the list of src/services/documents/pdf/fontFiles.ts, which reads them.
  ...Object.entries({
    'arimo-latin': 4, 'tinos-latin': 4, 'cousine-latin': 4, 'arimo-latin-ext': 2, 'tinos-latin-ext': 2,
    'arimo-cyrillic': 4, 'tinos-cyrillic': 4, 'cousine-cyrillic': 2, 'arimo-greek': 2, 'tinos-greek': 2, 'noto-naskh-arabic-arabic': 2,
  }).flatMap(([name, styles]) => ['400-normal', '700-normal', '400-italic', '700-italic'].slice(0, styles).map((s) => {
    const family = /^(arimo|tinos|cousine|noto-naskh-arabic)/.exec(name)[0];
    return [join(root, 'node_modules', '@fontsource', family, 'files', `${name}-${s}.woff`), `document-fonts/${name}-${s}.woff`];
  })),
];

let copied = 0;
for (const [src, name] of assets) {
  if (!existsSync(src)) {
    // Without it the app is built all the same, and only fails on somebody's computer.
    console.error(`[copy-vad-assets] missing: ${src}`);
    process.exit(1);
  }
  const dst = join(pub, name);
  mkdirSync(dirname(dst), { recursive: true });
  // Skip if up-to-date to keep the hook fast.
  if (existsSync(dst) && statSync(dst).size === statSync(src).size && statSync(dst).mtimeMs >= statSync(src).mtimeMs) continue;
  copyFileSync(src, dst);
  copied++;
}
console.log(`[copy-vad-assets] ready (${copied} file(s) updated) in ${pub}`);
