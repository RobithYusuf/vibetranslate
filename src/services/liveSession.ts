import { startLive, pushLive, finishLive, cancelLive, commitLive } from './sttStream';
import type { LiveModel } from '@/utils/liveModels';

/**
 * One live-dictation session: model startup, audio queueing, and teardown, in one place.
 *
 * This logic first lived inline in RecordingOverlay and grew three subtleties that were easy
 * to break by touching the component:
 *
 * 1. Recording must start IMMEDIATELY, before the model has loaded. Loading takes seconds the
 *    first time, and words spoken during a wait are words lost — so audio is queued here and
 *    handed over the moment the recogniser is up.
 * 2. Chunks must stay ordered. Everything flows through one sequential drain, even after the
 *    model is ready; pushing a fresh chunk directly would let it overtake queued audio and
 *    scramble the transcript.
 * 3. The queue must be bounded. It also absorbs the model-load window, so a failed start
 *    would otherwise grow it for the whole dictation (~12s cap, counted in samples since the
 *    chunk length depends on the recorder). So far behind, a preview is none.
 */
const LIVE_QUEUE_MAX_SAMPLES = 12 * 16000;

/** This computer could not keep up: the live text, which is only a preview, rests for a while. */
export class TooSlow extends Error {}
const RESTS_KEY = 'vt-live-rests';
const RESTS_MS = 10 * 60_000;
export function restLive(): void {
  try { localStorage.setItem(RESTS_KEY, String(Date.now() + RESTS_MS)); } catch { /* it is tried again next time */ }
}
export function liveRests(): boolean {
  try {
    const left = Number(localStorage.getItem(RESTS_KEY)) - Date.now();
    return left > 0 && left <= RESTS_MS;
  } catch { return false; }
}

/** A whole recording through the live model, when nothing else could write it down. */
export async function listenAfterwards(model: LiveModel, pcm: Int16Array): Promise<string> {
  await startLive(model, true);
  try {
    for (let i = 0; i < pcm.length; i += 16000) await pushLive(pcm.slice(i, i + 16000));
  } catch (e) {
    void cancelLive();
    throw e;
  }
  return finishLive();
}
export class LiveSession {
  private queue: Int16Array[] = [];
  private queuedSamples = 0;
  private drainPromise: Promise<void> | null = null;
  private active = false;
  private failed = false;
  private cancelled = false;
  /** Set once finish() has run: the session is over and takes no more audio. */
  private finished = false;
  private onUnavailable?: (err: unknown) => void;
  private readonly model: LiveModel;
  private readonly again: boolean;

  /** `again`: its text is the result (see startLive). */
  constructor(model: LiveModel, again = false) {
    this.model = model;
    this.again = again;
  }

  /** True once the recogniser is up and consuming audio. */
  get isActive(): boolean {
    return this.active;
  }

  /** Begin bringing the model up. Never awaited by the caller — see note 1 above. */
  begin(onUnavailable?: (err: unknown) => void): void {
    // Sound may be waiting already: on a busy computer the microphone comes first.
    this.onUnavailable = onUnavailable;
    void startLive(this.model, this.again)
      .then(() => {
        // The load can outlive the dictation: a session cancelled while its model was
        // still loading must stay dead, not wake up and start consuming.
        if (this.cancelled || this.finished || this.failed) return;
        this.active = true;
        void this.drain();
      })
      .catch((e) => {
        // Model missing or failed to load: the caller falls back to one-shot transcription
        // rather than refusing to record. The user still gets their dictation.
        this.failed = true;
        this.queue = [];
        this.queuedSamples = 0;
        onUnavailable?.(e);
      });
  }

  /** Called from the audio tap with each PCM chunk (100ms native, 200ms web recorder). */
  feed(pcm: Int16Array): void {
    if (this.failed || this.cancelled || this.finished) return;
    this.queue.push(pcm);
    this.queuedSamples += pcm.length;
    if (this.queuedSamples > LIVE_QUEUE_MAX_SAMPLES) {
      // Splicing chunks out of the middle of a stateful stream garbles it — but the one-shot
      // fallback still has the COMPLETE recording blob, so failing over loses nothing at all.
      this.failed = true;
      if (this.active) void cancelLive();
      this.active = false;
      this.queue = [];
      this.queuedSamples = 0;
      this.onUnavailable?.(new TooSlow('the live text is too far behind'));
      return;
    }
    void this.drain();
  }

  /** Flush the recogniser and return the final text. The session ends here. */
  async finish(): Promise<string> {
    // Let the queue empty first: an in-flight push racing stream_stt_finish could land its
    // 200ms of audio on the NEXT utterance's fresh stream, opening it with a stray syllable.
    await (this.drainPromise ?? Promise.resolve());
    await this.drain();
    this.active = false;
    this.finished = true;
    this.queue = [];
    this.queuedSamples = 0; // nothing queued now can reach the recogniser any more
    return finishLive();
  }

  /**
   * Freeze what has been said so far (for an edit) and keep listening. Drains first, for the
   * same reason as finish(): audio already queued belongs to the segment being frozen.
   */
  async commit(): Promise<{ text: string; seg: number }> {
    await (this.drainPromise ?? Promise.resolve());
    await this.drain();
    return commitLive();
  }

  /** Abandon without producing text. Safe to call while startup is still in flight — the
   *  recogniser side treats cancel of a not-yet-started session as a no-op. */
  cancel(): void {
    this.cancelled = true;
    this.active = false;
    this.queue = [];
    this.queuedSamples = 0;
    void cancelLive();
  }

  private drain(): Promise<void> {
    if (this.drainPromise) return this.drainPromise;
    // The reset MUST live outside the async body. An async IIFE runs synchronously until its
    // first await, so when there is nothing to drain — which is every call made while the
    // model is still loading — the body reached `drainPromise = null` BEFORE the outer
    // assignment overwrote it with the (already resolved) promise. From then on the guard
    // above returned that stale promise forever and pushLive was never called again: the
    // recogniser received zero audio and every dictation came back empty.
    const run = async () => {
      while (this.active && this.queue.length) {
        const pcm = this.queue.shift();
        if (pcm) {
          this.queuedSamples -= pcm.length;
          try {
            await pushLive(pcm);
          } catch {
            /* a dropped chunk costs a word, not the session */
          }
        }
      }
    };
    const p = run().finally(() => {
      if (this.drainPromise === p) this.drainPromise = null;
    });
    this.drainPromise = p;
    return p;
  }
}
