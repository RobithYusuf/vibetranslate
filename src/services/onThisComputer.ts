import { invoke } from '@tauri-apps/api/core';
import { errorKind } from '@/services/diag';
import { stripHallucinatedTail } from '@/services/transcription';
import { blobToPcm16kBase64 } from '@/utils/pcm';

/** The models that write a whole recording on this computer. */
export const OFFLINE_ENGINES = ['omnilingual-300m', 'whisper-turbo', 'parakeet-v3'];
/** Not a model that listens again: the live text is the result, there the moment one stops. Nothing is sent. */
export const INSTANT_ENGINE = 'live';
/** The one that writes as well as the online engine. The others know no Indonesian, or are a trial. */
const AS_GOOD = 'whisper-turbo';

/** Why the online engine did not answer, where another try in a moment would end the same. */
const REFUSED = /^(server-used-up|daily-quota|rate-limit|network|http-5\d\d)$/;
export const refused = (e: unknown): boolean => REFUSED.test(errorKind(String(e)));

/** The day's allowance comes back bit by bit, so it is asked again after a while. */
const REST_MS = 5 * 60_000;
let restUntil = 0;
export function noteRefusal(e: unknown): void {
  if (/^(server-used-up|daily-quota)$/.test(errorKind(String(e)))) restUntil = Date.now() + REST_MS;
}

const installed = (model: string) => invoke<boolean>('stt_model_status', { modelId: model }).catch(() => false);

/** The free server said no a moment ago: no use asking it when there is another way. */
export const serverRests = (ownKey: boolean): boolean => !ownKey && Date.now() < restUntil;
export const skipServer = async (ownKey: boolean): Promise<boolean> => serverRests(ownKey) && (await installed(AS_GOOD));

/** Gets it ready while somebody speaks, when it will be the one that writes. */
export async function warmHere(ownKey: boolean, language?: string): Promise<void> {
  if (await skipServer(ownKey)) await invoke('prewarm_stt', { modelId: AS_GOOD, language: language || '' }).catch(() => { /* it loads when it is needed */ });
}

/**
 * Writes the recording down on this computer. Empty when there is no such model here or it heard nothing.
 * `witness` is what the live model heard of the same recording; `seconds` how long the recording is.
 */
export async function writeHere(blob: Blob, { model = AS_GOOD, language, witness, seconds }: { model?: string; language?: string; witness?: string; seconds: number }): Promise<string> {
  if (!(await installed(model))) return '';
  const samplesB64 = await blobToPcm16kBase64(blob);
  let timer = 0;
  try {
    const text = await Promise.race([
      invoke<string>('transcribe_local', { modelId: model, samplesB64, sampleRate: 16000, language: language || '' }),
      // A busy computer must not keep anybody waiting: there is the live text.
      new Promise<never>((_, no) => { timer = window.setTimeout(() => no(new Error('offline: timed out')), Math.max(8000, seconds * 500)); }),
    ]);
    return stripHallucinatedTail(text.trim(), witness);
  } finally {
    clearTimeout(timer);
  }
}
