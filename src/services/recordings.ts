import { invoke } from '@tauri-apps/api/core';
import { isOgg, opusPackets } from '@/utils/oggOpus';
import { pcm16Base64, wavOf } from '@/utils/pcm';
import { together } from '@/utils/script';
import { HEARD, type Spoken } from '@/utils/spokenLanguages';
import { withoutActingChars } from '@/utils/targetApp';
import { useAppStore } from '@/stores/appStore';
import { transcribe } from './transcription';

const RATE = 16_000;
export const MOST_MINUTES = 60;
/** At once in memory while it is taken apart. */
const MOST_BYTES = 300 * 1024 * 1024;

export type RecordingError = 'rec-too-big' | 'rec-too-long' | 'rec-unreadable' | 'rec-silent';

/** 16 kHz, one channel, 16 bits: what the speech model takes. */
export async function readRecording(file: File): Promise<Int16Array> {
  if (file.size > MOST_BYTES) throw new Error('rec-too-big' satisfies RecordingError);
  const long = await lengthOf(file);
  if (long !== null && long > MOST_MINUTES * 60) throw new Error('rec-too-long' satisfies RecordingError);
  const bytes = new Uint8Array(await file.arrayBuffer());
  const opus = isOgg(bytes) ? opusPackets(bytes) : null;
  const pcm = opus?.packets.length ? await fromOpus(opus) : await fromAnything(bytes);
  if (pcm.length > MOST_MINUTES * 60 * RATE) throw new Error('rec-too-long' satisfies RecordingError);
  if (!pcm.length) throw new Error('rec-unreadable' satisfies RecordingError);
  return pcm;
}

/** Seconds, as far as the system can tell without reading all of it. */
function lengthOf(file: File): Promise<number | null> {
  return new Promise((done) => {
    const url = URL.createObjectURL(file);
    const audio = document.createElement('audio');
    const end = (long: number | null) => {
      clearTimeout(timer);
      audio.removeAttribute('src');
      URL.revokeObjectURL(url);
      done(long);
    };
    const timer = setTimeout(() => end(null), 4000);
    audio.preload = 'metadata';
    audio.onloadedmetadata = () => end(Number.isFinite(audio.duration) ? audio.duration : null);
    audio.onerror = () => end(null);
    audio.src = url;
  });
}

const breathe = () => new Promise<void>((r) => setTimeout(r, 0));

/** Channels put together and made whole numbers. */
function mixed(channels: Float32Array[], into: Int16Array, at: number): void {
  const n = channels[0]?.length ?? 0;
  for (let i = 0; i < n; i++) {
    let x = 0;
    for (const c of channels) x += c[i];
    into[at + i] = Math.max(-1, Math.min(1, x / channels.length)) * 32767;
  }
}

async function fromOpus(sound: NonNullable<ReturnType<typeof opusPackets>>): Promise<Int16Array> {
  const { OpusDecoder } = await import('opus-decoder');
  const decoder = new OpusDecoder({
    sampleRate: RATE, channels: sound.channels, streamCount: sound.streams, coupledStreamCount: sound.coupled,
    channelMappingTable: sound.mapping, preSkip: sound.preSkip,
  });
  await decoder.ready;
  const parts: Int16Array[] = [];
  let all = 0;
  try {
    for (let i = 0; i < sound.packets.length; i += 500) {
      const { channelData, samplesDecoded } = decoder.decodeFrames(sound.packets.slice(i, i + 500));
      const part = new Int16Array(samplesDecoded);
      mixed(channelData.map((c) => c.subarray(0, samplesDecoded)), part, 0);
      parts.push(part);
      all += part.length;
      if (all > MOST_MINUTES * 60 * RATE) break;
      await breathe();
    }
  } finally {
    decoder.free();
  }
  const pcm = new Int16Array(all);
  let at = 0;
  for (const p of parts) {
    pcm.set(p, at);
    at += p.length;
  }
  return pcm;
}

async function fromAnything(bytes: Uint8Array): Promise<Int16Array> {
  let sound: AudioBuffer;
  try {
    // A context with this rate gives everything back in this rate.
    sound = await new OfflineAudioContext(1, 1, RATE).decodeAudioData(bytes.buffer as ArrayBuffer);
  } catch {
    throw new Error('rec-unreadable' satisfies RecordingError);
  }
  const pcm = new Int16Array(sound.length);
  mixed(Array.from({ length: sound.numberOfChannels }, (_, c) => sound.getChannelData(c)), pcm, 0);
  return pcm;
}

/**
 * Where to divide the sound: pieces of at most a minute, cut at the quietest fifth of a second of
 * their last fifteen seconds, so that no word is cut in two.
 */
export function piecesOf(pcm: Int16Array, most = 60 * RATE, look = 15 * RATE): [number, number][] {
  const quiet = RATE / 5;
  const out: [number, number][] = [];
  let from = 0;
  while (pcm.length - from > most) {
    let best = from + most;
    let least = Infinity;
    for (let at = from + most - look; at + quiet <= from + most; at += quiet / 2) {
      let loud = 0;
      for (let i = at; i < at + quiet; i += 4) loud += Math.abs(pcm[i]);
      if (loud <= least) {
        least = loud;
        best = at + quiet / 2;
      }
    }
    out.push([from, best]);
    from = best;
  }
  if (pcm.length > from) out.push([from, pcm.length]);
  return out;
}

/** A sentence, and where it starts and ends (seconds). */
export type Said = [text: string, from: number, to: number];

/** One at a time: a second would take the model away from the first. */
let hearing = 0;
export const isHearing = () => hearing > 0;

/** With the small model on this computer (spokenLanguages.ts), which has to be installed. */
export async function hearRecording(pcm: Int16Array, lang: Spoken, onHeard: (said: Said[], part: number) => void, signal: AbortSignal): Promise<Said[]> {
  const all: Said[] = [];
  let number = 0;
  hearing++;
  try {
    number = await invoke<number>('recording_begin', { model: HEARD[lang][0], lang });
    for (const [from, to] of piecesOf(pcm)) {
      if (signal.aborted) throw new DOMException('', 'AbortError');
      const piece = pcm.slice(from, to);
      const said = await invoke<Said[]>('recording_hear', new Uint8Array(piece.buffer));
      if (signal.aborted) throw new DOMException('', 'AbortError');
      all.push(...said.map(([text, a, b]): Said => [withoutActingChars(text).trim(), a + from / RATE, b + from / RATE]));
      onHeard([...all], to / pcm.length);
    }
  } finally {
    hearing--;
    if (number) void invoke('recording_end', { number }).catch(() => {});
  }
  if (!all.length) throw new Error('rec-silent' satisfies RecordingError);
  return all;
}

/** The engine of the Voice tab, for the languages the small models do not know. */
export interface OtherEngine {
  /** It works on this computer: nothing is sent. */
  local: boolean;
  /** The longest recording it is given: on the free server a long one would use up what all share. */
  minutes: number;
}

const OFFLINE = ['omnilingual-300m', 'whisper-turbo', 'parakeet-v3'];

export function otherEngine(): OtherEngine {
  const { voiceSttEngine, apiKeys } = useAppStore.getState();
  if (OFFLINE.includes(voiceSttEngine)) return { local: true, minutes: 30 };
  return { local: false, minutes: apiKeys.groq || apiKeys.openai ? 10 : 3 };
}

const SENT_AS: Record<string, string> = { ogg: 'audio/ogg', oga: 'audio/ogg', opus: 'audio/ogg', mp3: 'audio/mpeg', m4a: 'audio/m4a', wav: 'audio/wav', webm: 'audio/webm', flac: 'audio/flac' };

export async function hearWithOther(file: File, pcm: Int16Array, onHeard: (text: string, part: number) => void, signal: AbortSignal): Promise<string> {
  const { voiceSttEngine, apiKeys, provider } = useAppStore.getState();
  if (!OFFLINE.includes(voiceSttEngine)) {
    // As it is when the service can read it: a voice message is a twentieth of the size.
    const type = SENT_AS[file.name.split('.').pop()?.toLowerCase() ?? ''];
    const blob = type && file.size < 20 * 1024 * 1024 ? new Blob([file], { type }) : wavOf(pcm);
    return withoutActingChars(await transcribe({ blob, provider, apiKeys, preferProvider: voiceSttEngine, language: 'auto', signal })).trim();
  }
  const parts: string[] = [];
  // These models take half a minute at a time.
  for (const [from, to] of piecesOf(pcm, 28 * RATE, 10 * RATE)) {
    if (signal.aborted) throw new DOMException('', 'AbortError');
    const text = await invoke<string>('transcribe_local', { modelId: voiceSttEngine, samplesB64: pcm16Base64(pcm.slice(from, to)), sampleRate: RATE, language: '' });
    if (signal.aborted) throw new DOMException('', 'AbortError');
    if (text.trim()) parts.push(withoutActingChars(text).trim());
    onHeard(parts.join(' '), to / pcm.length);
  }
  if (!parts.length) throw new Error('rec-silent' satisfies RecordingError);
  return parts.join(' ');
}

/** A longer pause after a sentence starts a new paragraph, and one that has grown long ends at the next pause. */
export function paragraphs(said: Said[]): string {
  let out = '';
  let size = 0;
  let last = 0;
  for (const [text, from, to] of said) {
    const pause = from - last;
    // Somebody who stops to think in the middle of a sentence has not finished it.
    const whole = /[.!?…。！？؟]["'”’)\]]*$/.test(out) || size > 1200;
    const fresh = size > 0 && whole && (pause > 2.5 || (size > 350 && pause > 0.8) || size > 700);
    size = fresh || !size ? text.length : size + text.length;
    out = !out ? text : fresh ? `${out}\n\n${text}` : together([out, text]);
    last = to;
  }
  return out;
}
