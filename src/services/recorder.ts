// One recorder for the overlay: the web view's (audioRecorder.ts) or the app's own
// (nativeRecorder.ts, Settings › Voice › Lightweight audio engine), chosen per dictation.
//
// The web recorder brings onnxruntime-web with it, half of all the code a window loads, and the
// native engine never uses it. So it is only loaded when it is about to record.
import type * as Web from '@/services/audioRecorder';
import * as native from '@/services/nativeRecorder';
import { diag } from '@/services/diag';

export type { AutoStopReason } from '@/services/audioRecorder';
export { isVirtualInput } from '@/utils/micNames';

export interface RecorderOptions extends Web.StartOptions {
  /** Use the native engine for this recording. */
  native?: boolean;
  /** The chosen microphone's name (the native engine selects by name). */
  deviceName?: string;
}

export interface RecorderResult extends Web.RecordingResult {
  /** Native engine only: the recording with its pauses already shortened (null = keep it). */
  trimmed?: Blob | null;
  /** Native engine only: the recording's size as WAV, whatever format `blob` is in. */
  bytes?: number;
}

let nativeOn = false;
let web: typeof Web | null = null; // loaded on first use
let startGen = 0; // bumped by a cancel, so a recorder still loading does not start afterwards

/** Load the web recorder. Called ahead of time when the settings say it will record. */
export async function loadWebRecorder(): Promise<typeof Web> {
  return (web ??= await import('@/services/audioRecorder'));
}

async function startWeb(opts: RecorderOptions, gen: number): Promise<void> {
  const recorder = await loadWebRecorder();
  if (gen !== startGen) {
    const err = new Error('cancelled during startup');
    err.name = 'AbortError';
    throw err;
  }
  await recorder.startRecording(opts);
}

export function usingNative(): boolean {
  return nativeOn;
}

export async function startRecording(opts: RecorderOptions): Promise<void> {
  // Never leave the other engine holding the microphone.
  if (nativeOn !== !!opts.native) (nativeOn ? native : web)?.cancelRecording();
  const gen = startGen;
  nativeOn = !!opts.native;
  if (!nativeOn) return startWeb(opts, gen);
  try {
    await native.startRecording(opts);
  } catch (err) {
    if (err instanceof Error && (err.name === 'AbortError' || /cancel/i.test(err.message))) throw err; // cancelled: not a failure
    // The native engine could not open the microphone: record this one the old way instead
    // of failing the dictation.
    diag('audio', `native capture failed (${String(err instanceof Error ? err.message : err).slice(0, 80)}), using the web recorder`);
    nativeOn = false;
    await startWeb(opts, gen);
  }
}

/** `flac`: hand over the native engine's audio losslessly compressed, for uploading. */
export async function stopRecording(flac = false): Promise<RecorderResult> {
  if (nativeOn) return native.stopRecording(flac);
  if (!web) throw new Error('No active recording');
  return web.stopRecording();
}

export function cancelRecording(): void {
  startGen++;
  (nativeOn ? native : web)?.cancelRecording();
}

export function micLevelSummary(): { loudMs: number; heardMs: number; peak: number; boostMin: number; overDb?: number } {
  return (nativeOn ? native : web)?.micLevelSummary() ?? { loudMs: 0, heardMs: 0, peak: 0, boostMin: 1 };
}

export function micDeliveredNoSignal(): boolean {
  return (nativeOn ? native : web)?.micDeliveredNoSignal() ?? false;
}
