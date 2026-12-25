import type { DocumentInfo, TranslatedDocument } from './documents/types';
import { currentEngine } from './currentEngine';
import { modelFile, startTranslator, translationModels } from './localTranslator';
import type { ModelNeed } from './models';
import { translateParts } from './openai';

/** Loaded only when a file is opened: it is the largest part of the app's page. */
const engine = () => import('./documents');

export interface OpenDocument { name: string; bytes: Uint8Array }

export async function lookInto(file: File): Promise<{ doc: OpenDocument; info: DocumentInfo }> {
  const doc = { name: file.name, bytes: new Uint8Array(await file.arrayBuffer()) };
  return { doc, info: await (await engine()).inspectDocument(doc) };
}

/** Letters for PDFs in these languages, too large to come with the app (src-tauri/src/stt.rs, "letters-…"). */
const LETTERS: Record<string, number> = { zh: 11, ja: 6, ko: 6 };

/** What has to be on this computer first: the translator, and the letters of the new language. */
export const documentNeeds = (kind: DocumentInfo['kind'], from: string, to: string, own: boolean): ModelNeed[] => [
  ...(own ? [] : translationModels(from, to)),
  ...(kind === 'pdf' && to in LETTERS ? [{ id: `letters-${to}`, mb: LETTERS[to] }] : []),
];

export interface HowToTranslate {
  from: string;
  to: string;
  /** With the AI of the user's own key instead of the models on this computer. */
  own: boolean;
  onPart: (part: number) => void;
  signal: AbortSignal;
}

export async function translateFile(doc: OpenDocument, { from, to, own, onPart, signal }: HowToTranslate): Promise<TranslatedDocument> {
  const { translateDocument, bundledFont, EAST_FILES } = await engine();
  const fonts = async (file: string) => {
    const lang = Object.keys(EAST_FILES).find((l) => EAST_FILES[l] === file);
    return lang ? new Uint8Array(await modelFile(`letters-${lang}`, 0)) : bundledFont(file);
  };
  const onProgress = (done: number, total: number) => onPart(total ? done / total : 0);
  if (own) {
    const using = await currentEngine();
    let useful = false;
    const translate = async (texts: string[]) => {
      const parts = await translateParts(texts, { ...using, sourceLang: from, targetLang: to, signal });
      useful ||= parts.some(Boolean);
      // Not one piece of the first portion: this model cannot do it, and every request costs.
      if (!useful) throw new Error('no usable answer');
      return parts;
    };
    return translateDocument(doc, { from, to, onProgress, signal, fonts, translate });
  }
  const translator = await startTranslator(from, to);
  try {
    return await translateDocument(doc, { from, to, onProgress, signal, fonts, translate: (texts) => translator.translateAll(texts, true) });
  } finally {
    translator.end();
  }
}
