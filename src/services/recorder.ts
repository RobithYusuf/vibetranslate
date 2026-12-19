// One recorder for the overlay: the web view's (audioRecorder.ts) or the app's own
// (nativeRecorder.ts, Settings › Voice › Lightweight audio engine), chosen per dictation.
import * as web from '@/services/audioRecorder';
import * as native from '@/services/nativeRecorder';
import { diag } from '@/services/diag';

export type { AutoStopReason } from '@/services/audioRecorder';
export { isVirtualInput } from '@/services/audioRecorder';

export interface RecorderOptions extends web.StartOptions {
  /** Use the native engine for this recording. */
  native?: boolean;
  /** The chosen microphone's name (the native engine selects by name). */
  deviceName?: string;
}

export interface RecorderResult extends web.RecordingResult {
  /** Native engine only: the recording with its pauses already shortened (null = keep it). */
  trimmed?: Blob | null;
}

let nativeOn = false;

export function usingNative(): boolean {
  return nativeOn;
}

export async function startRecording(opts: RecorderOptions): Promise<void> {
  // Never leave the other engine holding the microphone.
  if (nativeOn !== !!opts.native) (nativeOn ? native : web).cancelRecording();
  nativeOn = !!opts.native;
  if (!nativeOn) return web.startRecording(opts);
  try {
    await native.startRecording(opts);
  } catch (err) {
    if (err instanceof Error && (err.name === 'AbortError' || /cancel/i.test(err.message))) throw err; // cancelled: not a failure
    // The native engine could not open the microphone: record this one the old way instead
    // of failing the dictation.
    diag('audio', `native capture failed (${String(err instanceof Error ? err.message : err).slice(0, 80)}), using the web recorder`);
    nativeOn = false;
    await web.startRecording(opts);
  }
}

export function stopRecording(): Promise<RecorderResult> {
  return nativeOn ? native.stopRecording() : web.stopRecording();
}

export function cancelRecording(): void {
  (nativeOn ? native : web).cancelRecording();
}

export function micLevelSummary(): { loudMs: number; heardMs: number; peak: number; boostMin: number } {
  return nativeOn ? native.micLevelSummary() : web.micLevelSummary();
}

export function micDeliveredNoSignal(): boolean {
  return nativeOn ? native.micDeliveredNoSignal() : web.micDeliveredNoSignal();
}
