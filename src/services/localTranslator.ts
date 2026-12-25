import { invoke } from '@tauri-apps/api/core';
import type { ModelNeed } from './models';

/**
 * Translates on this computer with the engine and the models of Firefox (Bergamot, MPL-2.0), in a
 * worker of the window that asked: nothing is sent, no allowance is used, and when it ends its
 * memory goes back: from the first sentence on 250 MB, and up to 700 for Japanese and Korean.
 */
export interface LocalTranslator {
  translate: (text: string) => Promise<string>;
  /** As many as were given, in the same order. With `html`, tags come back around the same words. */
  translateAll: (texts: string[], html?: boolean) => Promise<string[]>;
  end: () => void;
}

interface Reply { id: number; result?: unknown; error?: { message?: string } }

/** MB and number of files of each model (src-tauri/src/stt.rs, "mt-…"). */
const MODELS: Record<string, [mb: number, files: number]> = {
  'en-id': [15, 3], 'id-en': [15, 3], 'en-zh': [37, 4], 'zh-en': [50, 3], 'en-ja': [36, 4], 'ja-en': [49, 3],
  'en-ko': [50, 3], 'ko-en': [48, 3], 'en-es': [25, 3], 'es-en': [26, 3], 'en-fr': [26, 3], 'fr-en': [26, 3],
  'en-de': [26, 3], 'de-en': [25, 3], 'en-ru': [32, 3], 'ru-en': [25, 3], 'en-ar': [25, 3], 'ar-en': [26, 3],
  'en-pt': [26, 3], 'pt-en': [26, 3],
};

/** The way from one language to another: straight, or through English. Empty when there is none. */
function route(from: string, to: string): string[] {
  if (from === to) return [];
  const pairs = from === 'en' || to === 'en' ? [`${from}-${to}`] : [`${from}-en`, `en-${to}`];
  return pairs.every((p) => p in MODELS) ? pairs : [];
}

/** What has to be on this computer first; empty when it cannot be translated here. */
export const translationModels = (from: string, to: string): ModelNeed[] =>
  route(from, to).map((pair) => ({ id: `mt-${pair}`, mb: MODELS[pair][0] }));

/** A file of an installed model, unpacked. In pieces: one after the other they need no more memory than one. */
export async function modelFile(model: string, index: number): Promise<ArrayBuffer> {
  const pieces: ArrayBuffer[] = [];
  for (;;) {
    const piece = await invoke<ArrayBuffer>('translation_file', { model, index, piece: pieces.length });
    if (!piece.byteLength) break;
    pieces.push(piece);
  }
  const all = new Uint8Array(pieces.reduce((n, p) => n + p.byteLength, 0));
  let at = 0;
  for (const p of pieces) {
    all.set(new Uint8Array(p), at);
    at += p.byteLength;
  }
  return all.buffer;
}

/** Its models (translationModels) have to be installed. */
export async function startTranslator(from: string, to: string): Promise<LocalTranslator> {
  const way = route(from, to).map((pair) => ({ from: pair.split('-')[0], to: pair.split('-')[1], pair }));
  if (!way.length) throw new Error(`no translator: ${from} ${to}`);
  // Copied from the package as it is (scripts/copy-vad-assets.mjs): it loads its parts from beside itself.
  // What the engine takes for each model, measured: 438 MB for one of 15 MB, 853 for one of 49.
  const mb = way.reduce((all, { pair }) => all + 280 + 12 * MODELS[pair][0], 0);
  const worker = new Worker(`/bergamot/translator-start.js?mb=${mb}`);
  const waiting = new Map<number, { ok: (r: unknown) => void; no: (e: Error) => void }>();
  let last = 0;
  const failAll = (why: string) => {
    waiting.forEach((w) => w.no(new Error(why)));
    waiting.clear();
  };
  worker.onmessage = ({ data }: MessageEvent<Reply>) => {
    const w = waiting.get(data.id);
    waiting.delete(data.id);
    if (data.error) w?.no(new Error(data.error.message ?? 'translator'));
    else w?.ok(data.result);
  };
  worker.onerror = (e) => failAll(`translator: ${e.message}`);
  const send = (name: string, args: unknown[], give: Transferable[] = []) => new Promise<unknown>((ok, no) => {
    waiting.set(++last, { ok, no });
    worker.postMessage({ id: last, name, args }, give);
  });
  const call = (name: string, ...args: unknown[]) => send(name, args);
  try {
    await call('initialize', { cacheSize: 0 });
    for (const { pair, from: a, to: b } of way) {
      const files = await Promise.all(Array.from({ length: MODELS[pair][1] }, (_, index) => modelFile(`mt-${pair}`, index)));
      const [model, shortlist, ...vocabs] = files;
      await send('loadTranslationModel', [{ from: a, to: b }, { model, shortlist, vocabs }], files); // given away, not copied
    }
  } catch (e) {
    worker.terminate();
    throw e;
  }
  const models = way.map(({ from: a, to: b }) => ({ from: a, to: b }));
  const translateAll = async (texts: string[], html = false) => {
    const all = (await call('translate', { models, texts: texts.map((text) => ({ text, html, qualityScores: false })) })) as { target: { text: string } }[];
    return all.map((r) => r.target.text.trim());
  };
  return {
    translate: async (text) => (await translateAll([text]))[0],
    translateAll,
    end: () => {
      failAll('closed');
      worker.terminate();
    },
  };
}
