/** How a result came about: one step after the other, each with who did it, where, and how long that took. */
export interface Step {
  did: 'heard' | 'read' | 'translated' | 'improved' | 'tidied' | 'edited';
  /** The model, by its own id. Empty when it is not known (an older server does not say). */
  by: string;
  /** On this computer, on the free server, or with the user's own key. */
  at: 'here' | 'free' | 'own';
  ms: number;
}
export type Doer = Pick<Step, 'by' | 'at'>;

export const step = (did: Step['did'], who: Doer | undefined, since: number): Step => ({ did, by: who?.by ?? '', at: who?.at ?? 'free', ms: Math.round(performance.now() - since) });

const KNOWN: Record<string, string> = {
  'live-id': 'TinyASR Indonesia', 'live-en': 'TinyASR English', 'streaming-multi': 'Zipformer', 'whisper-turbo': 'Whisper Turbo', 'parakeet-v3': 'Parakeet v3',
  'omnilingual-300m': 'Omnilingual 300M', 'offline-nllb': 'NLLB-200', vision: 'Apple Vision', 'windows-ocr': 'Windows OCR',
};
/** An id as people write the name: "openai/gpt-oss-120b" is GPT-OSS 120B. */
export function modelName(id: string): string {
  if (KNOWN[id]) return KNOWN[id];
  if (id.startsWith('mt-')) return 'Firefox Translations';
  const bare = (id.split('/').pop() ?? '').replace(/^gpt-oss-/i, 'GPT-OSS ').replace(/^gpt-/i, 'GPT-');
  // A family we know: its parts are words. Any other name stays as somebody wrote it.
  if (!/^(whisper|gemini|claude|llama|qwen|GPT)/i.test(bare)) return bare;
  const [first, ...rest] = bare.replace(/^GPT-(?!OSS)/, 'GPT~').split('-').join(' ').replace('GPT OSS', 'GPT-OSS').replace('~', '-').split(' ');
  return [first[0].toUpperCase() + first.slice(1), ...rest].join(' ').replace(/\b(\d+)b\b/gi, '$1B');
}

/** Whole minutes, for a film. */
export const minutes = (ms: number): number => (ms >= 60_000 ? Math.round(ms / 60_000) : 0);

/** "0,2" or "1.4": in seconds, as the language writes it. Nothing for a step nobody waited for. */
export const seconds = (ms: number, lang: string): string => (ms < 50 ? '' : ms >= 60_000 ? '' : (ms / 1000).toLocaleString(lang, { minimumFractionDigits: 1, maximumFractionDigits: 1 }));
