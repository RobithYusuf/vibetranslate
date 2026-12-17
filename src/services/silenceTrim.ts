// Remove silence from a finished recording before it goes to Whisper.
//
// Whisper's decoder is a language model: given a window of silence or room noise it writes the
// most likely text it learned from YouTube subtitles ("Terima kasih telah menonton", "thanks for
// watching") or gibberish in a guessed language. Every widely used Whisper app cuts silence out
// first (Handy, Echo, faster-whisper's vad_filter, whisper.cpp --vad, WhisperX); measured on
// silent clips it is the single biggest cut in invented text (112 -> 9 of 400 in one test).
//
// Same recipe as faster-whisper's get_speech_timestamps, with Silero v5 (the model already
// bundled for endpointing): find speech, pad it, keep it ALL, and shorten only the gaps.
//
// The rule that matters most is the one VoiceInk broke (issue #853: a 168s dictation came back
// as 103 characters because its VAD dropped speech): this can only remove SILENCE. Speech is
// never discarded, and on any doubt (no speech found, little to gain, slow, error) the original
// recording is sent unchanged.
import * as ort from 'onnxruntime-web/wasm';
import { diag } from '@/services/diag';
import { blobToPcm16k, encodeWav16 } from '@/utils/pcm';

const SR = 16000;
const FRAME = 512; // Silero v5 window at 16 kHz = 32 ms
// Inclusive thresholds (the same ones the live endpointer uses): a quiet word counts as speech.
const POS = 0.35;
const NEG = 0.25;
const MIN_SILENCE_MS = 700; // a pause shorter than this stays exactly as spoken
const PAD_MS = 250;         // kept before and after every speech region (word onsets/tails)
const GAP_MS = 250;         // what a longer pause is shortened to, so words do not run together
const MIN_GAIN_MS = 1000;   // less than this to remove: not worth sending a bigger WAV
const MAX_KEEP_S = 300;     // WAV is ~32 KB/s; past ~5 min the Opus original stays smaller
const BUDGET_MS = 1500;     // never let this delay a dictation noticeably
// Energy veto. Silero misses whispers: a sentence spoken at -22 dB was half cut away in testing,
// though Whisper transcribed it fine from the untouched recording. So a frame only counts as
// silence when Silero says "no speech" AND it is about as quiet as the room. The room level is
// the quietest tenth of the recording; anything this many times louder is kept as if speech.
const ENERGY_OVER_FLOOR = 2.5;
const ENERGY_MIN = 0.0015;  // RMS; below this a frame is silence on any microphone

let sessionP: Promise<ort.InferenceSession> | null = null;
function session(): Promise<ort.InferenceSession> {
  if (!sessionP) {
    // Same assets and settings as the live endpointer (public/, single thread: no
    // SharedArrayBuffer in the webview).
    ort.env.wasm.wasmPaths = '/';
    ort.env.wasm.numThreads = 1;
    ort.env.logLevel = 'error';
    sessionP = fetch('/silero_vad_v5.onnx')
      .then((r) => r.arrayBuffer())
      .then((b) => ort.InferenceSession.create(b))
      .catch((e) => { sessionP = null; throw e; });
  }
  return sessionP;
}

/** Load the model ahead of the first dictation so trimming never pays the load. */
export function warmSilenceTrim(): void {
  void session().catch(() => {});
}

type Range = [number, number]; // sample indices, end exclusive

/** Speech regions in 16 kHz samples, or null when the time budget ran out. */
async function speechRanges(pcm: Float32Array, deadline: number): Promise<Range[] | null> {
  const s = await session();
  const sr = new ort.Tensor('int64', [BigInt(SR)]);
  let state: ort.Tensor = new ort.Tensor('float32', new Float32Array(2 * 128), [2, 1, 128]);
  const minSilence = (MIN_SILENCE_MS * SR) / 1000;
  const ranges: Range[] = [];
  let triggered = false;
  let start = 0;
  let tempEnd = 0;
  // Per-frame loudness, and the room's own level (quietest tenth of the frames).
  const frames = Math.ceil(pcm.length / FRAME);
  const rms = new Float32Array(frames);
  for (let f = 0; f < frames; f++) {
    let sum = 0;
    const a = f * FRAME;
    const b = Math.min(a + FRAME, pcm.length);
    for (let i = a; i < b; i++) sum += pcm[i] * pcm[i];
    rms[f] = Math.sqrt(sum / Math.max(1, b - a));
  }
  const sorted = Float32Array.from(rms).sort();
  const floor = sorted[Math.floor(sorted.length * 0.1)] || 0;
  const loud = Math.max(ENERGY_MIN, floor * ENERGY_OVER_FLOOR);
  const frame = new Float32Array(FRAME);
  for (let off = 0; off < pcm.length; off += FRAME) {
    if ((off / FRAME) % 64 === 0 && performance.now() > deadline) return null;
    frame.fill(0);
    frame.set(pcm.subarray(off, Math.min(off + FRAME, pcm.length)));
    const out = await s.run({ input: new ort.Tensor('float32', frame, [1, FRAME]), state, sr });
    state = out.stateN;
    const p = (out.output.data as Float32Array)[0];
    const audible = rms[off / FRAME] >= loud;
    if (p >= POS || (audible && triggered)) {
      tempEnd = 0;
      if (!triggered) { triggered = true; start = off; }
    } else if (p < NEG && !audible && triggered) {
      if (!tempEnd) tempEnd = off;
      if (off - tempEnd >= minSilence) {
        ranges.push([start, tempEnd]);
        triggered = false;
        tempEnd = 0;
      }
    }
  }
  if (triggered) ranges.push([start, pcm.length]);
  // Audible stretches Silero never started on (a whisper from the first word) are kept too:
  // any run of loud frames longer than a short click becomes its own region.
  const minRun = Math.ceil((150 * SR) / 1000 / FRAME);
  let runStart = -1;
  for (let f = 0; f <= frames; f++) {
    const isLoud = f < frames && rms[f] >= loud;
    if (isLoud && runStart < 0) runStart = f;
    if (!isLoud && runStart >= 0) {
      if (f - runStart >= minRun) ranges.push([runStart * FRAME, Math.min(pcm.length, f * FRAME)]);
      runStart = -1;
    }
  }
  ranges.sort((x, y) => x[0] - y[0]);
  return ranges;
}

/**
 * The recording with its silence shortened, as 16 kHz WAV; or the original blob unchanged
 * whenever trimming would not clearly help. Never throws.
 */
export async function trimSilence(blob: Blob): Promise<Blob> {
  const t0 = performance.now();
  try {
    const pcm = await blobToPcm16k(blob);
    const ranges = await speechRanges(pcm, t0 + BUDGET_MS);
    const ms = (n: number) => Math.round((n * 1000) / SR);
    if (!ranges) { diag('trim', `skipped: over ${BUDGET_MS}ms budget`); return blob; }
    if (!ranges.length) {
      // Possibly a whisper the model missed. Losing a dictation is worse than a wasted call,
      // and the transcript filters still catch an empty or invented result.
      diag('trim', `no speech found in ${ms(pcm.length)}ms, sending the original`);
      return blob;
    }
    // Pad and merge.
    const pad = (PAD_MS * SR) / 1000;
    const merged: Range[] = [];
    for (const [a, b] of ranges) {
      const s = Math.max(0, a - pad);
      const e = Math.min(pcm.length, b + pad);
      const last = merged[merged.length - 1];
      if (last && s <= last[1]) last[1] = Math.max(last[1], e);
      else merged.push([s, e]);
    }
    const gap = (GAP_MS * SR) / 1000;
    let kept = 0;
    for (const [a, b] of merged) kept += b - a;
    const total = kept + gap * (merged.length - 1);
    const removed = pcm.length - total;
    if (removed < (MIN_GAIN_MS * SR) / 1000) {
      diag('trim', `little silence (${ms(removed)}ms), sending the original`);
      return blob;
    }
    if (total > MAX_KEEP_S * SR) {
      diag('trim', `long recording (${ms(total)}ms of speech), sending the original`);
      return blob;
    }
    const outPcm = new Float32Array(total);
    let w = 0;
    merged.forEach(([a, b], i) => {
      if (i > 0) w += gap; // zeros: a short, clean pause between kept regions
      outPcm.set(pcm.subarray(a, b), w);
      w += b - a;
    });
    diag('trim', `${ms(pcm.length)}ms -> ${ms(total)}ms (${merged.length} speech parts) in ${Math.round(performance.now() - t0)}ms`);
    return encodeWav16(outPcm, SR);
  } catch (e) {
    diag('trim', `failed (${e instanceof Error ? e.message : String(e)}), sending the original`);
    return blob;
  }
}
