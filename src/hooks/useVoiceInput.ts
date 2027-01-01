import type { Look } from '@/looks/look';
import { useCallback, useEffect, useRef } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { emitTo, listen } from '@tauri-apps/api/event';
import { useAppStore, voiceLanguages } from '@/stores/appStore';
import { VoiceMode, AIProvider } from '@/types';
import { captureForegroundHwnd } from '@/services/keyboard';
import { DEFAULT_VOICE_MAX_MINUTES, DEFAULT_VOICE_SILENCE_SEC } from '@/utils/constants';
import type { VoiceCorrection } from '@/utils/voiceCorrections';
import type { QuickText } from '@/utils/quickTexts';
import { formatShortcut } from '@/utils/helpers';
import { diag } from '@/services/diag';
import { warmLiveAtPress } from '@/services/sttStream';
import { liveRests } from '@/services/liveSession';
import { AUTO_LIVE, liveModelOf, type LiveModel } from '@/utils/liveModels';
import { readSelection, type Selection } from '@/services/selection';
import { popupShape } from '@/services/popupPlace';

/** Build the overlay if it is not there; true = just built (and its page is ready, or 3s passed). */
async function prepareOverlay({ position, size }: { position: string; size: string }): Promise<boolean> {
  let ready = () => {};
  const readyP = new Promise<void>((r) => { ready = r; });
  const un = await listen('recording-ready', () => ready());
  try {
    const created = await invoke<boolean>('prepare_recording_window', { position, size });
    if (created) {
      const t0 = performance.now();
      const ok = await Promise.race([readyP.then(() => true), new Promise<boolean>((r) => setTimeout(() => r(false), 3000))]);
      diag('voice', `overlay built on demand, page ${ok ? 'ready' : 'NOT ready'} after ${Math.round(performance.now() - t0)}ms`);
    }
    return created;
  } catch {
    return false; // show_recording still builds it
  } finally {
    un();
  }
}

// If the overlay never reports back (dropped 'voice-finished' / overlay wedged), force-clear
// the recording flag after the max recording window + a generous processing budget, so the
// next shortcut press isn't misread as a "stop" (which would lock the user out of voice).
// Processing budget after the recording cap. Scales with clip length: transcribing +
// translating a 15-minute clip on the free server can take well over a fixed 30s.
const watchdogGraceMs = (voiceMaxMs: number) => 30_000 + Math.ceil(voiceMaxMs / 4);

/**
 * Voice-to-Text trigger (runs in the MAIN window).
 *
 * The MAIN window is the only place the global shortcuts are registered, but when
 * it is hidden in the tray macOS suspends its WKWebView — which would freeze any
 * mic capture / transcription / button handling that lived here. So the ENTIRE
 * voice lifecycle (capture + VAD + transcription + translation + paste + mute +
 * Done/Cancel/Esc) now lives in the always-VISIBLE recording overlay window
 * (#/recording, src/components/RecordingOverlay.tsx), which is never suspended.
 *
 * This hook is just the trigger + the show/hide of the overlay. It talks to the
 * overlay over Tauri's cross-window event bus:
 *
 *   MAIN  --emitTo('recording', 'voice-start', {...})-->  OVERLAY
 *   MAIN  --emitTo('recording', 'voice-stop')-->          OVERLAY  (manual finish)
 *   MAIN  --emitTo('recording', 'voice-cancel')-->        OVERLAY  (Esc / cancel)
 *   OVERLAY --emit('voice-finished')-->                          MAIN     (clear isRecording flag)
 *
 * The MAIN window keeps ONLY: the shortcut entry point (toggleVoice), the
 * foreground-app capture (paste target), showing/hiding the overlay, and the
 * isRecording flag (used as the status-bar recording indicator).
 */

// Config snapshot sent to the overlay on each run. Plain object (must survive the
// structured-clone across the Tauri event boundary), so no functions / store refs.
export interface VoiceStartPayload {
  // Unique per run. The overlay ignores a 'voice-start' whose id it already began, so the
  // cold-start re-emit can't resurrect a run the user already cancelled/finished.
  sessionId: number;
  mode: VoiceMode;
  targetApp: string;
  targetPos: [number, number] | null; // target window pos snapshotted at capture (see paste)
  targetPid: number | null; // target process id (macOS): app names are not unique
  edit?: Selection; // mode 'edit': the selected text, or why there is none
  practice?: boolean; // tried in Settings: the text goes back there and nowhere else
  config: {
    apiKeys: Record<AIProvider, string | null>;
    provider: AIProvider;
    model: string;
    sourceLang: string;
    targetLang: string;
    voiceAutoStop: boolean;
    voiceMaxMs: number; // per-user safety cap (Settings > Voice > Max recording length)
    voiceSilenceMs: number; // AUTO-STOP: pause length that ends the utterance
    micDeviceId: string; // preferred microphone ('' = system default)
    voiceCorrections: VoiceCorrection[]; // post-transcription dictionary
    quickTexts?: QuickText[];   // phrases that stand for a text of the user's own
    soundEnabled: boolean;
    voiceSoundEnabled: boolean;
    voiceStartSound?: string;
    voiceEndPeriod?: 'asis' | 'add' | 'remove';
    voiceReturn?: 'there' | 'stay';
    nativeAudio?: boolean;   // record with the app's own audio engine (always, since 1.0.79)
    micDeviceName?: string;  // the chosen microphone's name, for that engine
    voiceDoneSound?: string;
    micAutoGain: boolean;       // boost quiet mics
    micBoostDb?: number;        // by how much; -1 = what this microphone needs
    voiceSttEngine: string;     // 'auto' | 'omnilingual-300m' (offline, experimental)
    offlineMaySend?: boolean;   // an offline engine that fails may hand over to the online one
    voiceLiveMode: boolean;     // show text while speaking
    liveLater?: boolean;        // the computer is busy: only once the microphone is open
    liveRested?: boolean;       // wanted, but not on this computer now
    voiceLiveModel: LiveModel;  // the model that writes it
    voiceFollows?: boolean;     // and that follows the language that is spoken
    voiceCleanup: boolean;      // Original mode: AI transcript proofreading
    customBaseURL: string; // for provider === 'custom' (voice→translate step)
    customModel: string;
    popupLook?: Look;           // what moves in the popup (Settings › Appearance)
    // How to finish, for the overlay's hint once it loses the keyboard (another app in front):
    // the shortcut that started this run, and whether it is hold-to-talk (finish = release).
    finishKey?: string;
    holdToTalk?: boolean;
  };
}

export function useVoiceInput() {
  const setIsRecording = useAppStore((s) => s.setIsRecording);
  const watchdogRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const reEmitRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const startingRef = useRef(false);
  const stopAfterStartRef = useRef(false);
  // From the clock, not from 0: this page is closed when idle and built again while the overlay may live on. Counting anew
  // gave a new run the number of an old one, and the overlay took it for a repeat: a popup that never began to listen.
  const sessionCounterRef = useRef(Date.now());

  const clearReEmit = () => {
    if (reEmitRef.current) { clearTimeout(reEmitRef.current); reEmitRef.current = null; }
  };
  const clearWatchdog = () => {
    if (watchdogRef.current) { clearTimeout(watchdogRef.current); watchdogRef.current = null; }
  };
  const endSession = useCallback(() => {
    clearWatchdog();
    clearReEmit();
    setIsRecording(false);
  }, [setIsRecording]);

  // The overlay owns the recording; when it finishes/cancels/errors it emits
  // 'voice-finished' so we clear the status-bar recording flag (+ cancel the watchdog).
  useEffect(() => {
    const un = listen('voice-finished', () => { endSession(); });
    return () => { un.then((f) => f()); clearWatchdog(); };
  }, [endSession]);

  const toggleVoice = useCallback(async (mode: VoiceMode, practice?: string) => {
    const { isRecording, apiKeys, provider, model, voiceAutoStop, soundEnabled, voiceSoundEnabled, micAutoGain, voiceSttEngine, voiceLiveMode, voiceCleanup, voiceMaxMinutes, voiceSilenceSec, micDeviceId, voiceCorrections, customBaseURL, customModel, voiceShortcut, voiceOriginalShortcut, voiceHoldToTalk } =
      useAppStore.getState();
    const { from: sourceLang, to: targetLang } = voiceLanguages(useAppStore.getState());
    const finishKey = formatShortcut(mode === 'translate' ? voiceShortcut : mode === 'edit' ? useAppStore.getState().prefs.voiceEditShortcut : voiceOriginalShortcut);
    // Per-user cap from Settings (minutes -> ms); falls back to the built-in default.
    const voiceMaxMs = (voiceMaxMinutes && voiceMaxMinutes >= 1 ? voiceMaxMinutes : DEFAULT_VOICE_MAX_MINUTES) * 60_000;
    const voiceSilenceMs = Math.round((voiceSilenceSec && voiceSilenceSec >= 0.5 ? voiceSilenceSec : DEFAULT_VOICE_SILENCE_SEC) * 1000);

    // Already recording -> this press is the manual "finish". The overlay does the
    // actual stop + transcribe + paste; we just tell it to.
    if (isRecording) { void emitTo('recording', 'voice-stop'); return; }
    const tPress = performance.now();
    // The live model takes 2-3s to load when it is not in memory; begin now, alongside the
    // popup and the microphone, so the live text is not seconds behind the voice.
    const voiceFollows = useAppStore.getState().prefs.voiceLiveModel === AUTO_LIVE;
    const voiceLiveModel = liveModelOf(useAppStore.getState().prefs.voiceLiveModel);
    // Not on a computer that is busy as it is: the popup and the microphone come first there, and with
    // hardly any memory left the preview does without its model altogether.
    const resting = voiceLiveMode && liveRests();
    const strain = voiceLiveMode && !resting
      ? invoke<'none' | 'cpu' | 'memory'>('computer_strain').catch(() => 'none' as const).then((s) => { if (s === 'none') warmLiveAtPress(voiceLiveModel); return s; })
      : Promise.resolve('none' as const);

    // NOTE: no pre-start key guard. Voice transcription ALWAYS falls back to the built-in
    // free server when there's no personal Groq/OpenAI key (see transcription.ts) — so it
    // works for ANY active provider (custom / gemini / openrouter included). The old guard
    // wrongly blocked those providers. A genuinely-unreachable backend surfaces as a clear
    // error at transcribe time instead.

    // A result popup may still be open when the user fires voice — hide it first (same
    // as the translate flow) so the recording overlay is the only thing that comes up.
    try { await invoke('hide_popup'); } catch { /* popup might not exist */ }
    const tPopup = performance.now();

    // Capture the foreground app NOW (before the overlay steals focus) so the
    // overlay can paste back into wherever the user started. Best-effort.
    let targetApp = '';
    // live=true: query the ACTUAL frontmost window at press time. The old cache read
    // (live=false, ~120ms faster) pasted into the previous window on the previous monitor
    // when the user switched and immediately fired voice — the user starts speaking only
    // after the overlay shows, so the round-trip is imperceptible.
    const tried = practice !== undefined;
    const capture = tried ? Promise.resolve('') : captureForegroundHwnd(true, true);
    // The overlay is built on demand (closed after a few idle minutes): build it now, alongside
    // the capture, and wait for its page to say its listeners are ready before showing it.
    // Built hidden and unfocused, so the capture still sees the user's own app in front.
    const shape = popupShape();
    const overlay = prepareOverlay(shape);
    try { targetApp = await capture; } catch (e) { console.warn('[Voice] capture foreground:', e); }
    const tCapture = performance.now();
    // Snapshot the captured window's position NOW: the recording can run for minutes, and a
    // translate fired meanwhile overwrites the live slot — the paste must still hit the
    // window the user STARTED in.
    // And the process id: two browsers can share one app name (a second Chrome profile).
    // Both read the slot captureForegroundHwnd just filled, so they run side by side: every
    // await here delays the overlay the user is waiting to see.
    const [posR, pidR] = await Promise.allSettled([
      tried ? null : invoke<[number, number] | null>('get_captured_target_pos'),
      tried ? null : invoke<number | null>('get_captured_target_pid'),
    ]);
    const targetPos: [number, number] | null = posR.status === 'fulfilled' ? posR.value ?? null : null;
    const targetPid: number | null = pidR.status === 'fulfilled' ? pidR.value ?? null : null;
    // Before the overlay shows: it takes the keyboard, and the copy goes to whoever has it.
    const edit = mode !== 'edit' ? undefined
      : tried ? { text: practice }
      : await readSelection(targetApp).catch((): Selection => ({ text: '', problem: 'none' }));
    if (edit) diag('voice', `edit: selection ${edit.problem ?? `chars=${edit.text.length}`}`);
    const tTarget = performance.now();

    const built = await overlay;
    const tBuilt = performance.now();
    // Show the overlay FIRST. Only mark recording + hand off if it actually showed —
    // otherwise isRecording would be stuck true and the next press would misfire as a stop.
    try {
      await invoke('show_recording', { ...shape, beside: tried });
    } catch (e) {
      console.error('[Voice] show_recording failed, aborting voice start:', e);
      return;
    }

    // Press -> overlay visible was never measured; the mic-open time after it is ("capturing").
    // Split by step: a 2-3.5 s start (2026-12-17) could be any of them.
    const tShown = performance.now();
    const ms = (a: number, b: number) => Math.round(b - a);
    diag('voice', `overlay shown ${ms(tPress, tShown)}ms after the press (popup ${ms(tPress, tPopup)} capture ${ms(tPopup, tCapture)} target ${ms(tCapture, tTarget)}${built ? ` built ${ms(tTarget, tBuilt)}` : ''} show ${ms(tBuilt, tShown)})`);
    setIsRecording(true);
    // Watchdog: force-clear the flag if the overlay never reports back.
    clearWatchdog();
    watchdogRef.current = setTimeout(() => {
      console.warn('[Voice] watchdog: no voice-finished, clearing stuck recording state');
      setIsRecording(false);
      void invoke('hide_recording').catch(() => {});
      // The overlay normally unmutes on finish; in this wedged-overlay path it never did,
      // so unmute here too — otherwise the user's system audio stays muted indefinitely.
      void invoke('set_audio_muted', { mute: false }).catch(() => {});
    }, voiceMaxMs + watchdogGraceMs(voiceMaxMs));

    const strained = await strain;
    const live = voiceLiveMode && !resting && strained !== 'memory';
    if (voiceLiveMode && (!live || strained !== 'none')) diag('live', live ? 'after the microphone: the computer is busy' : `rests: ${resting ? 'it was too slow before' : 'hardly any memory left'}`);
    // Hand the whole run off to the overlay with a plain config snapshot.
    const payload: VoiceStartPayload = {
      sessionId: ++sessionCounterRef.current,
      mode,
      targetApp,
      targetPos,
      targetPid,
      edit,
      practice: tried,
      config: { apiKeys, provider, model, sourceLang, targetLang, voiceAutoStop, soundEnabled, voiceSoundEnabled, voiceStartSound: useAppStore.getState().prefs.voiceStartSound, voiceDoneSound: useAppStore.getState().prefs.voiceDoneSound, voiceEndPeriod: useAppStore.getState().prefs.voiceEndPeriod, voiceReturn: useAppStore.getState().prefs.voiceReturn, nativeAudio: true, micBoostDb: useAppStore.getState().prefs.micBoostDb, micDeviceName: useAppStore.getState().prefs.micDeviceName, micAutoGain, voiceSttEngine, offlineMaySend: useAppStore.getState().prefs.offlineMaySend, voiceLiveMode: live, liveLater: strained === 'cpu', liveRested: voiceLiveMode && !live, voiceLiveModel, voiceFollows, voiceCleanup, voiceMaxMs, voiceSilenceMs, micDeviceId, voiceCorrections, quickTexts: useAppStore.getState().prefs.quickTexts, customBaseURL, customModel, popupLook: useAppStore.getState().prefs.popupLook, finishKey, holdToTalk: voiceHoldToTalk && mode !== 'edit' && !tried },
    };
    void emitTo('recording', 'voice-start', payload);
    // Cold-start insurance: Tauri events aren't buffered, so if the overlay's listener wasn't
    // ready for the first emit it would be lost. Re-emit once shortly after — the overlay ignores
    // it (same sessionId) if the run already began. Cancelled on finish/cancel so a stale re-emit
    // can't resurrect an aborted run.
    clearReEmit();
    reEmitRef.current = setTimeout(() => { reEmitRef.current = null; void emitTo('recording', 'voice-start', payload); }, 250);
  }, [setIsRecording]);


  // Push-to-talk uses the same start/stop events as tap mode. The small in-flight
  // guard handles a very quick press-and-release before show_recording resolves.
  const startVoice = useCallback(async (mode: VoiceMode, practice?: string) => {
    if (useAppStore.getState().isRecording || startingRef.current) return;
    startingRef.current = true;
    try {
      await toggleVoice(mode, practice);
    } finally {
      startingRef.current = false;
      if (stopAfterStartRef.current) {
        stopAfterStartRef.current = false;
        if (useAppStore.getState().isRecording) void emitTo('recording', 'voice-stop');
      }
    }
  }, [toggleVoice]);

  // Tap mode. The start sequence awaits several round-trips (capture target, show overlay)
  // before isRecording flips, often 200-400ms. A second press in that gap read isRecording as
  // false and began a second start the overlay ignored, so the user's "stop" was lost and the
  // recording kept running. A press during the start now queues the stop instead.
  const pressVoice = useCallback((mode: VoiceMode, practice?: string) => {
    // A second tap while the start is still in flight is "did it register?", not "stop": the
    // overlay ignores a stop before the mic is live anyway. Queuing it here also raced the
    // start: the overlay could get 'voice-stop' before 'voice-start', answer 'voice-finished',
    // and leave main idle while the overlay went on recording. (Hold-to-talk still queues its
    // release through stopVoice.)
    if (startingRef.current) return Promise.resolve();
    if (useAppStore.getState().isRecording) return toggleVoice(mode);
    return startVoice(mode, practice);
  }, [toggleVoice, startVoice]);
  const voiceTranslate = useCallback((practice?: string) => pressVoice('translate', practice), [pressVoice]);
  const voiceOriginal = useCallback((practice?: string) => pressVoice('original', practice), [pressVoice]);
  const voiceEdit = useCallback((practice?: string) => pressVoice('edit', practice), [pressVoice]);

  const stopVoice = useCallback(() => {
    if (startingRef.current) {
      stopAfterStartRef.current = true;
      return;
    }
    if (useAppStore.getState().isRecording) void emitTo('recording', 'voice-stop');
  }, []);

  // Esc / external cancel: tell the overlay to abort + hide. Clear the flag locally
  // too (the overlay also emits 'voice-finished', this is just immediate feedback).
  const cancelVoice = useCallback(() => {
    void emitTo('recording', 'voice-cancel');
    endSession();
  }, [endSession]);

  return { toggleVoice, voiceTranslate, voiceOriginal, voiceEdit, startVoice, stopVoice, cancelVoice };
}
