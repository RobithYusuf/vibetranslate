import { invoke } from '@tauri-apps/api/core';
import { diag } from '@/services/diag';
import { follow, readFollowing, saveFollowing, theOther, TURNS, type Followed } from '@/utils/followLanguage';
import { blobToPcm16k, pcm16Base64, toPcm16 } from '@/utils/pcm';

/** Five seconds of speech are enough (src-tauri/src/which_language.rs); with the pauses in it that is this much. */
const HEAR_SAMPLES = 12 * 16000;

const asked = new Set<string>();
/** A small model that is missing comes by itself, over a connection that costs nothing. Asked for once. */
export async function fetchQuietly(model: string): Promise<void> {
  if (asked.has(model)) return;
  asked.add(model);
  try {
    if (await invoke<boolean>('internet_is_free')) await invoke('download_stt_model', { modelId: model });
  } catch { asked.delete(model); }
}

/** After a dictation with "Automatic": the live text goes over to the other language once it is spoken all the time. */
export async function noteSpoken(recording: Blob): Promise<void> {
  const samples = (await blobToPcm16k(recording)).subarray(0, HEAR_SAMPLES);
  const heard = await invoke<Followed | null>('spoken_language', { samplesB64: pcm16Base64(toPcm16(samples)) }).catch((e: unknown) => {
    if (String(e).includes('no model')) void fetchQuietly('which-language');
    return null;
  });
  let now = follow(readFollowing(), heard);
  if (now.other >= TURNS) {
    const model = `live-${theOther(now.now)}`;
    if (await invoke<boolean>('stt_model_status', { modelId: model }).catch(() => false)) {
      now = { now: theOther(now.now), other: 0 };
      diag('live', `follows the language that is spoken: ${now.now}`);
    } else void fetchQuietly(model);
  }
  saveFollowing(now);
}
