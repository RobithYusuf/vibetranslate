// The native microphone engine (src-tauri/src/native_audio.rs) behind the same functions as
// audioRecorder.ts, so the overlay can use either.
//
// The web recorder needs onnxruntime-web (13.5MB of WebAssembly) for Silero, a MediaRecorder
// and three AudioContexts; together they kept the overlay's WebKit process at 150-250MB. The
// native one runs the same Silero model with the same settings in the app's own process, and
// also does the silence trim, so none of that is loaded here.
import { invoke } from '@tauri-apps/api/core';
import { listen, type UnlistenFn } from '@tauri-apps/api/event';
import { diag } from '@/services/diag';
import { knownBoosts, learnMic } from '@/services/micMemory';
import type { Heard } from '@/utils/micScore';

import type { AutoStopReason, RecordingResult, StartOptions } from '@/services/audioRecorder';

export interface NativeStartOptions extends StartOptions {
  /** Microphone NAME (the web recorder takes a WebKit deviceId instead). */
  deviceName?: string;
}

export interface NativeRecordingResult extends RecordingResult {
  /** The recording with its pauses shortened, when that removed at least a second. */
  trimmed: Blob | null;
  /** The recording's size as WAV, whatever format `blob` is in. */
  bytes: number;
}

interface StartInfo { device: string; builtIn: boolean; fallbackFrom: string | null }
interface StopInfo extends Heard {
  voicedMs: number; hadSpeech: boolean; loudMs: number; heardMs: number; peak: number;
  boostMin: number; noSignal: boolean; bytes: number; trimmed: boolean;
}

let active = false;
let device = '';
let unlisten: UnlistenFn[] = [];
let startGen = 0;
let last: StopInfo | null = null;
// Updated with every level event while recording (see micDeliveredNoSignal).
let running = { peak: 0, heardMs: 0, loudMs: 0 };

class StartCancelled extends Error {
  constructor() { super('cancelled during startup'); this.name = 'AbortError'; }
}

function dropListeners() {
  unlisten.forEach((u) => u());
  unlisten = [];
}

export function isRecording(): boolean {
  return active;
}

/** `overDb`: how far the voice stood out of the room, once the recording is over. */
export function micLevelSummary(): { loudMs: number; heardMs: number; peak: number; boostMin: number; overDb?: number } {
  return last
    ? { loudMs: last.loudMs, heardMs: last.heardMs, peak: last.peak, boostMin: last.boostMin, overDb: last.voiceDb !== null && last.noiseDb !== null ? last.voiceDb - last.noiseDb : undefined }
    : { loudMs: Math.round(running.loudMs), heardMs: Math.round(running.heardMs), peak: running.peak, boostMin: 1 };
}

/** True when the microphone produced nothing but exact zeros (also mid-recording). */
export function micDeliveredNoSignal(): boolean {
  if (last) return last.noSignal;
  return running.heardMs >= 800 && running.peak === 0;
}

function b64ToInt16(b64: string): Int16Array {
  const bin = atob(b64);
  const out = new Int16Array(bin.length >> 1);
  for (let i = 0; i < out.length; i++) {
    const lo = bin.charCodeAt(i * 2);
    const hi = bin.charCodeAt(i * 2 + 1);
    out[i] = (hi << 8) | lo; // little-endian; the shift into Int16Array sign-extends
  }
  return out;
}

export async function startRecording(opts: NativeStartOptions = {}): Promise<void> {
  if (active) {
    console.warn('[Voice] startRecording called while already recording');
    return;
  }
  const gen = startGen;
  last = null;
  running = { peak: 0, heardMs: 0, loudMs: 0 };
  // Listeners first, so not one level or chunk from the first moment is missed.
  const subs = await Promise.all([
    listen<{ bars: number[]; loud: number; peak: number; heardMs: number; loudMs: number }>('native-audio-level', (e) => {
      running = { peak: e.payload.peak, heardMs: e.payload.heardMs, loudMs: e.payload.loudMs };
      opts.onLevel?.(e.payload.bars, e.payload.loud);
    }),
    listen<string>('native-audio-pcm', (e) => { if (opts.onPcmChunk) opts.onPcmChunk(b64ToInt16(e.payload)); }),
    listen<AutoStopReason>('native-audio-stop', (e) => opts.onAutoStop?.(e.payload)),
  ]);
  unlisten = subs;
  try {
    if (opts.beforeStart) await opts.beforeStart();
    if (gen !== startGen) throw new StartCancelled();
    const info = await invoke<StartInfo>('native_audio_start', {
      opts: {
        device: opts.deviceName || null,
        autoGain: opts.autoGain !== false,
        boostDb: opts.boostDb !== undefined && opts.boostDb >= 0 ? opts.boostDb : null,
        boosts: knownBoosts(),
        autoStop: opts.autoStop !== false,
        silenceMs: opts.silenceMs ?? null,
        maxMs: opts.maxMs ?? null,
        live: !!opts.onPcmChunk,
      },
    });
    if (gen !== startGen) {
      void invoke('native_audio_cancel').catch(() => {});
      throw new StartCancelled();
    }
    active = true;
    device = info.device;
    // No voice processing on any microphone: the speakers are muted while recording, so there
    // is no echo to cancel, and on a Mac's built-in array it was what pumped room noise up.
    opts.onDeviceLabel?.(info.device, false);
    if (info.fallbackFrom) opts.onDeviceFallback?.(info.fallbackFrom, info.device);
    console.log(`[Voice] Recording started (native, mode: ${opts.autoStop === false ? 'MANUAL' : 'AUTO'})`);
  } catch (err) {
    dropListeners();
    throw err;
  }
}

async function take(which: 'full' | 'trimmed', flac: boolean): Promise<Blob> {
  // Tauri's slower message channel (used when its own address is blocked) hands bytes over as a
  // plain list of numbers. A Blob made of that is the text "82,73,70,…", not a recording: every
  // dictation on Windows failed that way from 1.0.79 to 1.0.96.
  const reply = await invoke<ArrayBuffer | number[]>('native_audio_take', { which, flac });
  if (Array.isArray(reply)) diag('ipc', 'sound came over the slow channel');
  const bytes = new Uint8Array(reply);
  // The engine falls back to WAV when it cannot compress, so go by the content ("fLaC").
  const isFlac = bytes.length > 4 && String.fromCharCode(...bytes.subarray(0, 4)) === 'fLaC';
  return new Blob([bytes], { type: isFlac ? 'audio/flac' : 'audio/wav' });
}

/** `flac`: losslessly compressed, the same samples in about a third fewer bytes. */
export async function stopRecording(flac = false): Promise<NativeRecordingResult> {
  if (!active) throw new Error('No active recording');
  active = false;
  dropListeners();
  const info = await invoke<StopInfo>('native_audio_stop');
  last = info;
  learnMic(device, info);
  const blob = await take('full', flac);
  const trimmed = info.trimmed ? await take('trimmed', flac).catch(() => null) : null;
  console.log(`[Voice] Recording stopped (native, ${blob.size} bytes, voiced ${Math.round(info.voicedMs)}ms, hadSpeech ${info.hadSpeech})`);
  return { blob, voicedMs: info.voicedMs, hadSpeech: info.hadSpeech, trimmed, bytes: info.bytes };
}

export function cancelRecording(): void {
  startGen++;
  active = false;
  dropListeners();
  void invoke('native_audio_cancel').catch(() => {});
}
