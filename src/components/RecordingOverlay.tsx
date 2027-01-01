import { useEffect, useState, useRef } from 'react';
import { listen, emit, emitTo } from '@tauri-apps/api/event';
import { invoke } from '@tauri-apps/api/core';
import { Loader2, Check, X, AlertCircle } from 'lucide-react';
import { VoiceBloom } from '@/components/VoiceBloom';
import PopupLook from '@/components/PopupLook';
import PopupWeather from '@/components/PopupWeather';
import PopupScene, { night } from '@/skins/PopupScene';
import { useSkin } from '@/skins/useSkin';
import { FALLS_MS, LOOK_ENDS_MS, type Act, type Look } from '@/looks/look';
import { waveHeight } from '@/utils/micScore';
import VoiceWave, { type WaveMode } from '@/components/VoiceWave';
import { Cap, finishCaps } from '@/components/KeyCaps';
import { NotchShape, NO_NOTCH, NOTCH_FOLD_LIMIT_MS, smallNotchWidth, type NotchLayout } from '@/components/NotchShape';
import { VoiceStatus, VoiceMode } from '@/types';
import { VOICE_STATUS_MESSAGES, VOICE_BAR_COUNT, MAX_TRANSLATE_CHARS, VOICE_AUTODETECT_FALLBACK_LANG } from '@/utils/constants';
import { startRecording, stopRecording, cancelRecording, micDeliveredNoSignal, micLevelSummary, isVirtualInput, loadWebRecorder, usingNative } from '@/services/recorder';
import { onLiveTranscript } from '@/services/sttStream';
import { dropForeignGuess, latinOnlySource } from '@/utils/liveScript';
import { liveModelOf, writesCase } from '@/utils/liveModels';
import { listenAfterwards, LiveSession, restLive, TooSlow } from '@/services/liveSession';
import { LiveEditor } from '@/services/liveEditor';
import { transcribe, prewarmTranscription, QuotaExceededError } from '@/services/transcription';
import { INSTANT_ENGINE, noteRefusal, OFFLINE_ENGINES, refused, serverRests, skipServer, warmHere, writeHere } from '@/services/onThisComputer';
import type { Allowance } from '@/services/allowance';
import { useHandCursor } from '@/hooks/useHandCursor';
import { useDraggedPlace } from '@/hooks/useDraggedPlace';
import { useAppStore } from '@/stores/appStore';
import { translateText } from '@/services/openai';
import { setClipboardText } from '@/services/clipboard';
import { offerText, simulatePasteToApp, textTakenLater } from '@/services/keyboard';
import { cleanupTranscript, editText, withTimeout } from '@/services/openai';
import { blobToPcm16k, blobToPcm16kBase64, toPcm16 } from '@/utils/pcm';
import type { VoiceStartPayload } from '@/hooks/useVoiceInput';
import { noteSpoken } from '@/services/spokenLanguage';
import { foregroundContext, recordHistory, type ForegroundContext } from '@/services/history';
import { keepInHistory, waitingFor, type Waiting } from '@/services/waiting';
import { applyVoiceCorrections, fixBrandName, applyEndPeriod } from '@/utils/voiceCorrections';
import { quickTextFor } from '@/utils/quickTexts';
import { notify } from '@/services/notify';
import { engineInUse } from '@/services/engine';
import { count, countFailure } from '@/services/counts';
import { diag, errorKind, transcriptDebug, transcriptDebugAudio } from '@/services/diag';
import logoMark from '@/assets/logo-mark.png';
import { translations, useI18n } from '@/i18n';
import { noticeWords } from '@/i18n/notices';
import type { TranslationKey } from '@/i18n';
import { clockTime, isLinux, isMac } from '@/utils/helpers';
import { isTerminalApp, sanitizeForTerminal, withoutActingChars } from '@/utils/targetApp';
import { step, type Doer, type Step } from '@/utils/made';

// The pill's text is set in English by the session logic (and goes to diagnostics as-is);
// it is translated only for display, by exact string.
const KEY_REFUSED = 'API key refused', KEY_LIMIT = 'API key limit reached', OFFLINE_FAILED = 'Offline model failed, nothing sent';
const VOICE_MSG_KEYS: Record<string, TranslationKey> = {
  [KEY_REFUSED]: 'veBadKey',
  [KEY_LIMIT]: 'veKeyLimit',
  'Getting ready…': 'vsStarting',
  'Listening': 'vsListening',
  'Transcribing…': 'vsTranscribing',
  'Translating…': 'vsTranslating',
  'Tidying…': 'vsCleaning',
  'Pasting…': 'vsPasting',
  'Done': 'vsDone',
  'Sent to the terminal you started in': 'vsSentTerminal',
  'Pasted, unless this is no text field': 'vsUnsure',
  'Error': 'vsError',
  'No speech detected': 'veNoSpeech',
  'No audio captured': 'veNoAudio',
  'Recording too long': 'veTooLong',
  'Server busy — try again': 'veBusy',
  'Daily limit reached': 'veQuota',
  'Server unreachable': 'veUnreachable',
  'Mic permission needed': 'vePermission',
  'No microphone found': 'veNoMic',
  'Mic blocked — allow it again': 'veMicBlockedAgain',
  'Mic hears nothing — check input': 'veMicSilent',
  'Mic blocked — allow in Settings': 'veMicBlockedSettings',
  'Mic blocked by device policy': 'veMicPolicy',
  'Allow the mic, then retry': 'veMicAllow',
  'Offline model failed — sending online': 'veOfflineFallback',
  [OFFLINE_FAILED]: 'veOfflineFailed',
  'Copied — press ⌘V to paste': 'veCopiedPaste',
  'Not translated — text copied': 'veNotTranslated',
  'Say what to change': 'vsSayChange',
  'Editing…': 'vsEditing',
  'Select some text first': 'veNoSelection',
  'Too much text selected': 'veSelectionLong',
  'Not available in a terminal': 'veTerminalEdit',
  'Nothing to change': 'veNoChange',
};

/** The notch shows its words and buttons this long, then makes itself small. */
const NOTCH_WHOLE_MS = 2200;
const EMPTY_BARS = new Array(VOICE_BAR_COUNT).fill(0);

function sleep(ms: number) { return new Promise((r) => setTimeout(r, ms)); }

// Mute/unmute system audio so background sound doesn't bleed into the mic + VAD.
// Returns the invoke promise so the caller can AWAIT the mute landing before it
// starts capturing — otherwise the recorder's first chunk catches speaker audio
// that was still playing while the (async) osascript mute hadn't applied yet.
function setSystemMute(mute: boolean): Promise<void> {
  return invoke('set_audio_muted', { mute }).then(() => {}).catch(() => {});
}

// The overlay is a small one-line box: long error sentences use a short glanceable label.
// Map every failure to a SHORT, glanceable label; the full actionable detail goes out as a
// system notification instead (see reportVoiceError).
function shortVoiceError(msg: string): string {
  if (/no speech/i.test(msg)) return 'No speech detected';
  if (/no audio/i.test(msg)) return 'No audio captured';
  if (/^text too long/i.test(msg)) return 'Too much text selected'; // voice edit
  if (/too large|too long/i.test(msg)) return 'Recording too long';
  if (/daily free quota|used up for today/i.test(msg)) return 'Daily limit reached';
  if (/invalid api key/i.test(msg)) return KEY_REFUSED;
  if (/offline model failed/i.test(msg)) return OFFLINE_FAILED;
  if (/own key limit/i.test(msg)) return KEY_LIMIT;
  if (/busy|too many|429|rate/i.test(msg)) return 'Server busy — try again';
  if (/unreachable|fetch|network|load failed/i.test(msg)) return 'Server unreachable';
  if (/accessibility/i.test(msg)) return 'Copied — press ⌘V to paste';
  if (/permission|denied/i.test(msg)) return 'Mic permission needed';
  if (/no microphone|not found/i.test(msg)) return 'No microphone found';
  // Fallback: first clause only, hard-capped.
  const first = msg.split(/[—.:]/)[0].trim();
  return first.length > 32 ? `${first.slice(0, 31)}…` : first || 'Error';
}

// Short label in the box; full guidance (when the message actually carries more) as a
// best-effort system notification so nothing readable is lost.
function reportVoiceError(msg: string): string {
  const short = shortVoiceError(msg);
  if (short === KEY_REFUSED || short === KEY_LIMIT) {
    const words = translations[useAppStore.getState().uiLanguage];
    void notify(words[short === KEY_REFUSED ? 'leBadKey' : 'leKeyLimit'], words.keyWhatNow);
    return short;
  }
  if (short === OFFLINE_FAILED) {
    const words = translations[useAppStore.getState().uiLanguage];
    void notify(words.veOfflineFailed, words.offlineFailedWhatNow);
    return short;
  }
  if (msg.length > short.length + 4) {
    void notify(...noticeWords(useAppStore.getState().uiLanguage, 'voiceFailed', { why: msg }));
  }
  return short;
}

// "You were quiet" vs "macOS is not letting us hear you". Without an Apple certificate every
// update silently revokes the microphone grant while System Settings still shows it ON; the
// mic then delivers silence, so blaming the user's voice would be wrong far more often than
// it is right. Used by EVERY no-speech exit: the silent-mic case lands on the VAD and server
// no-speech paths far more often than on the empty-text one.
// The input heard almost nothing for several seconds (wrong input device, or input volume at
// the bottom). Diagnostics AEUG7PST: 5-14 s dictations each held ~1 s of sound, the start
// chime, and Whisper returned a few garbage characters.
function micHearsNothing(): boolean {
  const m = micLevelSummary();
  // Soft, but well over the room: those words are understood (measured down to 45 dB softer).
  return m.heardMs >= 3000 && m.loudMs < 250 && !(m.overDb !== undefined && m.overDb >= 5);
}

/**
 * The free server's daily allowance ran out and nothing on this computer could write the words down either.
 * Said once a day. Where a model here did it, nothing is said: the user has their text.
 */
function warnQuota(quota: Allowance): void {
  const KEY = 'quotaNoticeFor';
  if (localStorage.getItem(KEY) === String(quota.resetAt)) return;
  localStorage.setItem(KEY, String(quota.resetAt));
  const { uiLanguage } = useAppStore.getState();
  const t = translations[uiLanguage] ?? translations.en;
  const time = clockTime(quota.resetAt, uiLanguage);
  void notify(
    t.quotaNoticeTitle,
    t.quotaNoticeStop.replace('{limit}', String(quota.limit)).replace('{time}', time),
  );
}

let quietMicWarnedAt = 0;
function warnQuietMic(): void {
  if (Date.now() - quietMicWarnedAt < 10 * 60_000) return; // at most once per 10 minutes
  quietMicWarnedAt = Date.now();
  void notify(...noticeWords(useAppStore.getState().uiLanguage, isMac() ? 'quietMac' : 'quietPc'));
}

async function noSpeechReason(): Promise<string> {
  // Exact digital silence: macOS reports the grant as fine but hands us a dead microphone.
  // Seen right after an update changed the app's signature; only re-granting fixes it.
  if (micDeliveredNoSignal()) {
    diag('voice', 'mic delivered exact silence (permission tied to an old signature?)');
    void notify(...noticeWords(useAppStore.getState().uiLanguage, isMac() ? 'silentMac' : 'silentPc'));
    void invoke('open_microphone_settings').catch(() => {});
    return 'Mic blocked — allow it again';
  }
  if (micHearsNothing()) {
    diag('voice', 'microphone heard almost nothing (wrong input device or input volume?)');
    warnQuietMic();
    return 'Mic hears nothing — check input';
  }
  try {
    const p = await invoke<{ microphone: string }>('permission_status');
    if (p.microphone === 'denied') return 'Mic blocked — allow in Settings';
    if (p.microphone === 'restricted') return 'Mic blocked by device policy';
    if (p.microphone === 'undetermined') return 'Allow the mic, then retry';
  } catch { /* status is a nicety; never let it swallow the real outcome */ }
  return 'No speech detected';
}

// Edit by voice without a usable selection: said before the microphone opens.
const EDIT_PROBLEMS = { none: 'Select some text first', long: 'Too much text selected', terminal: 'Not available in a terminal' } as const;

type RunConfig = VoiceStartPayload['config'];

/**
 * Recording overlay (route #/recording) — now the FULL voice capturer.
 *
 * This window stays VISIBLE during a recording, so macOS never suspends its
 * WKWebView. That is why the entire voice lifecycle lives here (capture + VAD +
 * transcription + translation + paste + mute + Done/Cancel/Esc) instead of in the
 * main window, which gets suspended when hidden in the tray.
 *
 * Cross-window protocol (see useVoiceInput.ts for the main side):
 *   MAIN  -> 'voice-start'  { mode, targetApp, config }  -> begin a run
 *   MAIN  -> 'voice-stop'                                 -> manual finish (process)
 *   MAIN  -> 'voice-cancel'                               -> abort + hide
 *   OVERLAY -> 'voice-finished'                           -> main clears isRecording
 *
 * getUserMedia runs in THIS window. The mic permission is granted process-wide on
 * macOS (TCC is per-app, not per-WKWebView), so capturing here works the same as
 * it did in the main window — and crucially keeps working while the main window is
 * hidden, because this window is always on-screen during a recording.
 */
/** A toggle press this soon after the microphone opened is a repeat of the start, not a stop. */
const TOO_SOON_TO_STOP_MS = 800;
/** The text found no field. Shown until it is pasted by hand, at most this long. */
const COPIED = 'Copied — press ⌘V to paste';
const COPIED_LINGER_MS = 8000;
/** Pasted into a browser, which takes it whether there is a text field or not. */
const UNSURE = 'Pasted, unless this is no text field';

export default function RecordingOverlay() {
  useHandCursor();
  const [skin] = useSkin();
  const { t } = useI18n();
  const [status, setStatus] = useState<VoiceStatus>('starting');
  // In the notch the window is clear and this shape opens out of the camera housing: open
  // while a session runs, folded back into the housing before the window hides.
  const [notchOpen, setNotchOpen] = useState(false);
  const openingRef = useRef(0); // the frame request that will open it
  // The popup is on its way out: what it shows is held still (see `held` below).
  const [leaving, setLeaving] = useState(false);
  const [falling, setFalling] = useState(false); // nobody said anything: who rides falls out of the popup first
  const muteGateRef = useRef<Promise<void> | null>(null);
  // Bumped once per voice session. The mute is global system state, so an un-mute belonging to
  // a session that has already ended must never be allowed to fire during the NEXT one.
  const muteSessionRef = useRef(0);
  const [message, setMessage] = useState<string>(VOICE_STATUS_MESSAGES.starting);
  const [bars, setBars] = useState<number[]>(EMPTY_BARS);
  const idleRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const levelRef = useRef(0); // the sound as one number, for the big popup's wave
  // What moves in it. Chosen by hand it also moves where the system asks for less movement: many turn that
  // on in Windows to make it faster, and would think that the choice does not work.
  const [look, setLook] = useState<Look>('wave');
  const lookRef = useRef<Look>('wave');

  // Current run's context (set on 'voice-start'). Refs so the event listeners
  // (registered once) always see the latest values.
  const configRef = useRef<RunConfig | null>(null);
  const modeRef = useRef<VoiceMode>('translate');
  const editTextRef = useRef('');                 // mode 'edit': the text that was selected
  const practiceRef = useRef(false);             // tried in Settings: the text goes back there
  const targetAppRef = useRef<string>('');
  // The app and window it was started in, for the history entry.
  const contextRef = useRef<Promise<ForegroundContext> | null>(null);
  const targetPosRef = useRef<[number, number] | null>(null);
  const targetPidRef = useRef<number | null>(null);
  const leftRef = useRef(false);                  // the user has been in another place since the start
  const keysRef = useRef(false);                  // a Mac: Enter, Esc and Backspace come here although another app has the keyboard
  const processingRef = useRef(false);            // re-entrancy guard for process()
  const cancelledRef = useRef(false);             // set by cancel() during the pipeline
  const waitingRef = useRef<Waiting | null>(null); // what was said, while it is written down
  const abortRef = useRef<AbortController | null>(null); // aborts in-flight transcribe/translate
  const startedRef = useRef(false);               // true between begin() and a terminal state (idempotency)
  const sessionIdRef = useRef<number>(-1);         // id of the run we (last) began; blocks re-emit resurrection
  const finishedRef = useRef(false);              // true once a terminal state ran (blocks late process/double-finish)
  const hideTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null); // deferred hide_recording; cleared on next begin()
  const recStartedAtRef = useRef(0);
  const livePartialsRef = useRef(0);               // partial results received this dictation (diagnostics)              // capture start, for the diagnostics duration
  const captureLiveRef = useRef(false);           // the recorder is actually capturing (set after startRecording)
  const captureLiveAtRef = useRef(0);             // when it started capturing (performance.now)
  const pendingStopRef = useRef(false);
  const listenersReadyRef = useRef<Promise<void>>(Promise.resolve()); // the lifecycle listeners are registered           // a stop arrived during 'starting'; run it once capture is live

  // Button click handlers live inside the lifecycle effect's closure (so they share
  // the same refs/AbortController); bridge them out to the JSX buttons via these refs.
  const processHandlerRef = useRef<() => void>(() => {});
  const cancelHandlerRef = useRef<() => void>(() => {});

  // Set the local status + its localized message (reuse VOICE_STATUS_MESSAGES; no
  // new hardcoded English UI strings). `message` overrides for error detail.
  const announce = (s: VoiceStatus, msg?: string) => {
    setStatus(s);
    setMessage(msg || VOICE_STATUS_MESSAGES[s] || '');
    if (s !== 'recording') setBars(EMPTY_BARS);
    if (practiceRef.current) void emitTo('settings', 'practice-status', s).catch(() => {});
  };

  // Terminal state for the run. Idempotent (guards double-finish). Restores mute and clears
  // MAIN's recording flag IMMEDIATELY via 'voice-finished' — NOT deferred behind the hide
  // delay, because a webview about to be hidden could drop a deferred emit. Only the cosmetic
  // hide is delayed (done lingers briefly, error longer so it's readable, cancel hides at once).
  // The mute is now started concurrently with opening the microphone, so an un-mute can be
  // requested while the mute is still in flight. Landing first would leave the user's speakers
  // muted after the session ended, so every un-mute waits for the mute to settle.
  const restoreAudio = async () => {
    const mySession = muteSessionRef.current;
    try { await muteGateRef.current; } catch { /* the mute failing doesn't block restoring */ }
    // A newer session may have started while this was waiting for the mute to settle. Un-muting
    // now would turn the user's audio back on in the MIDDLE of that recording — reported as
    // "YouTube stops, then comes back on halfway through". The new session owns the mute and
    // will restore it when it ends.
    if (muteSessionRef.current !== mySession) return;
    muteGateRef.current = null;
    void setSystemMute(false);
  };

  const finishSession = (visual: 'done' | 'error' | 'cancel', lingerMs = visual === 'error' ? 2600 : 0) => {
    if (finishedRef.current) return;
    finishedRef.current = true;
    if (liveRef.current) {
      liveRef.current.cancel();
      liveRef.current = null;
    }
    editorRef.current.reset();
    setLiveText('');
    transcriptShownRef.current = false;
    closeTranscript();
    startedRef.current = false;
    setRecStartedAt(0); // stop the elapsed ticker even when status stays 'recording' (cancel path)
    void restoreAudio();
    void emit('voice-finished');
    // On cancel/error/no-speech we didn't paste, so VibeTranslate — which was brought to the
    // foreground to un-mute the mic — would stay in front ("app pops up"). Hand focus straight back
    // to the app the user was in (or hide ourselves if unknown). Success ('done') already returns
    // focus by pasting into the target, so skip it there.
    if (visual !== 'done' && !practiceRef.current) {
      void invoke('restore_focus_to_app', { app: targetAppRef.current || '', pid: targetPidRef.current }).catch(() => {});
    }
    // Track the hide timer so a fresh begin() can cancel it — otherwise a stale timer
    // from this (finishing) session can hide the NEXT session's overlay mid-recording.
    if (hideTimerRef.current) { clearTimeout(hideTimerRef.current); hideTimerRef.current = null; }
    if (lingerMs) hideTimerRef.current = setTimeout(leave, lingerMs);
    else leave();
  };

  // Nobody said anything. Who rides on the wave falls out of the popup first (looks/tumble.ts); the words come
  // once there is room for them. The sound and the app in front are given back at once all the same.
  const nobodySpoke = (reason: string) => {
    count('noSpeech');
    const calm = window.matchMedia('(prefers-reduced-motion: reduce)').matches, falls = lookRef.current !== 'wave' && !calm;
    if (calm) diag('voice', 'nobody spoke: the system asks for less movement, nobody falls');
    setFalling(falls);
    announce('error', reason);
    finishSession('error', falls ? 2600 + FALLS_MS + 400 : 2600);
  };

  // The notch folds back into the camera housing first; the window hides once it is in
  // (onFolded, or the limit if that never comes). The pill leaves natively, in hide_recording.
  const leave = () => {
    hideTimerRef.current = null;
    cancelAnimationFrame(openingRef.current); // cancelled before it even opened
    setLeaving(true);
    levelRef.current = 0;
    if (!layoutRef.current.notch) { void invoke('hide_recording').catch(() => {}); return; }
    setNotchOpen(false);
    hideTimerRef.current = setTimeout(folded, NOTCH_FOLD_LIMIT_MS);
  };
  const folded = () => {
    if (!finishedRef.current || !hideTimerRef.current) return; // not leaving: a new session took over
    clearTimeout(hideTimerRef.current);
    hideTimerRef.current = null;
    void invoke('hide_recording').catch(() => {});
  };

  // Partial transcripts from the streaming recogniser. Subscribed once for the window's life:
  // the overlay is pre-created and reused for every session, so re-subscribing per session
  // would leak listeners.
  useEffect(() => {
    let un: (() => void) | undefined;
    onLiveTranscript((p) => {
      if (!liveRef.current?.isActive || p.isFinal) return;
      livePartialsRef.current++;
      transcriptDebug(`live seg${p.seg}`, p.text);
      if (editorRef.current.onPartial(p.text, p.seg)) publishView();
    }).then((f) => { un = f; });
    return () => { un?.(); };
  }, []);

  // --- The voice lifecycle (ported from the old main-window useVoiceInput hook) ---
  useEffect(() => {
    // Live editing (Backspace / Cmd-Backspace / Cmd-Z while dictating live). Edits run one at a
    // time: each one first freezes the current segment (a round-trip to the recogniser), and a
    // second Backspace must see the text the first one left behind.
    let editChain: Promise<void> = Promise.resolve();
    const edit = (op: 'word' | 'all' | 'undo') => {
      editChain = editChain.then(async () => {
        const session = liveRef.current;
        if (!session?.isActive || processingRef.current || finishedRef.current || !captureLiveRef.current) return;
        const ed = editorRef.current;
        if (op !== 'undo') {
          const r = await session.commit();
          // The dictation ended or was cancelled while freezing; this edit is moot.
          // (process() waits for this chain before it detaches the session, so a finish
          // never loses the text frozen here.)
          if (liveRef.current !== session) return;
          ed.absorb(r.text, r.seg);
        }
        if (op === 'word') ed.deleteWord();
        else if (op === 'all') ed.clearAll();
        else ed.undo();
        diag('live', `edit ${op}`);
        publishView();
      }).catch((e) => { console.warn('[Voice] live edit failed:', e); });
      return editChain;
    };

    // Finish + paste: stop recording, transcribe, (optionally translate), paste.
    const process = async (auto = false) => {
      if (processingRef.current || finishedRef.current) return; // never run after a terminal state
      const config = configRef.current;
      if (!config) return;
      // A stop that arrives before the microphone is live (quick push-to-talk tap, Enter during
      // "Starting…") had no recorder to stop: it errored with "No active recording", or hung
      // waiting for a 'stop' event from a recorder that had not started. Run it once capture is up.
      if (!captureLiveRef.current) {
        // Toggle mode: a second press while the mic is still opening (~0.3-0.7 s, longer cold)
        // is nearly always "did it register?" — every "No speech detected" in the diagnostics
        // of 2026-12-17 was such a press, followed by a third press to start again. Running it
        // stopped a recorder that had not captured a byte. Ignore it: the recording starts as
        // asked, and the next press finishes it (Esc still cancels).
        // Hold-to-talk: the key was released already, so keep the stop for when capture is up.
        if (!config.holdToTalk && !auto && !practiceRef.current) {
          diag('voice', 'second press before the mic was live: ignored');
          return;
        }
        pendingStopRef.current = true;
        return;
      }
      // Toggle mode, the same "did it register?" press landing just after the mic opened (the
      // overlay can show late, and the second press then comes right after it): it stopped a
      // half-second recording into "No speech detected" and the overlay blinked away. Nothing
      // useful is said in that time; the next press finishes it (Esc still cancels).
      if (!config.holdToTalk && !auto && !practiceRef.current && performance.now() - captureLiveAtRef.current < TOO_SOON_TO_STOP_MS) {
        diag('voice', 'second press right after the mic opened: ignored');
        return;
      }
      // Every ref below is shared by all sessions, and begin() resets them for the next one. A
      // run that was cancelled while awaiting something that cannot be aborted (local model,
      // live finish, PCM conversion) would otherwise wake up inside the NEXT session, paste its
      // stale text there and end the new recording. Compare against the session it started in.
      const runId = sessionIdRef.current;
      const stale = () => cancelledRef.current || sessionIdRef.current !== runId;
      processingRef.current = true;
      cancelledRef.current = false;
      const controller = new AbortController();
      abortRef.current = controller;
      let waiting: Waiting | null = null;
      try {
        announce('transcribing');
        // An online engine gets the audio losslessly compressed: the same samples in about a
        // third fewer bytes. The offline ones read it on this machine, so WAV is simplest.
        const instant = config.voiceSttEngine === INSTANT_ENGINE, offline = instant || OFFLINE_ENGINES.includes(config.voiceSttEngine);
        const { blob, voicedMs, hadSpeech, trimmed, bytes } = await stopRecording(!offline);
        const audioBytes = bytes ?? blob.size;
        if (sessionIdRef.current !== runId) return;
        const tStt = performance.now();
        const lvl = micLevelSummary();
        // Stopped within a moment of the mic going live (a quick hold-to-talk tap, a double
        // press): nothing was said, and an error saying "No speech detected" only told the user
        // they did something wrong. End it quietly, like a cancel.
        const recMs = recStartedAtRef.current ? Date.now() - recStartedAtRef.current : 0;
        if (!auto && recMs < 700 && audioBytes < 8 * 1024) {
          diag('voice', `stopped ${recMs}ms after the mic went live: ended quietly`);
          void restoreAudio();
          setLiveText('');
          closeTranscript();
          if (stale()) return;
          finishSession('cancel');
          return;
        }
        diag('voice', `stop ${auto ? 'auto' : 'manual'} rec=${recStartedAtRef.current ? ((Date.now() - recStartedAtRef.current) / 1000).toFixed(1) : '?'}s audio=${Math.round(audioBytes / 1024)}KB voiced=${Math.round(voicedMs)}ms level loud=${lvl.loudMs}ms/${lvl.heardMs}ms peak=${lvl.peak} boost-min=${lvl.boostMin}`);
        // Even when something gets transcribed, a near-silent input usually means garbage text
        // from the start chime or the room: tell the user where to look.
        if (micHearsNothing()) {
          diag('voice', 'microphone heard almost nothing during this dictation');
          warnQuietMic();
        }
        void restoreAudio(); // recording done -> restore audio right away
        // The transcript window's job ended with the recording. Leaving it up while the paste
        // pipeline runs made the whole feature look like it was still listening.
        setLiveText('');
        closeTranscript();

        // Min-duration guard: only trust the VAD's "no speech" when THIS stop was the VAD's own
        // decision (auto). On a MANUAL finish (Done / Enter / re-press) the user stopped on
        // purpose — and with Silero active `voicedMs` can still be 0 because onSpeechEnd hasn't
        // fired yet — so never block; send it and let the Whisper hallucination filter handle a
        // truly silent clip. (Previously keyed off the auto-stop *config*, which wrongly discarded
        // real speech when the user hit Done before Silero closed the segment.)
        if (auto && (!hadSpeech || voicedMs < 400)) {
          const reason = await noSpeechReason();
          diag('voice', `no speech (auto): ${reason}`);
          if (stale()) return;
          nobodySpoke(reason);
          return;
        }

        // Cut the silence out before Whisper hears it: silent stretches are where it invents
        // "Terima kasih telah menonton" and wrong-language gibberish. Only ever removes silence,
        // and falls back to the untouched recording on any doubt (see silenceTrim.ts).
        // The native engine has already done it, with the same rules, while recording.
        // The web one loads its trimmer only now: it brings onnxruntime-web along.
        const sttBlob = usingNative()
          ? (trimmed ?? blob)
          : await import('@/services/silenceTrim').then((m) => m.trimSilence(blob)).catch(() => blob);
        if (stale()) return;
        // Opt-in accuracy testing only (transcripts-debug.on): keep the exact audio.
        void transcriptDebugAudio('original', blob);
        if (sttBlob !== blob) void transcriptDebugAudio('trimmed', sttBlob);
        // An instruction for a text is nothing by itself, and what is tried in Settings is nobody's.
        if (modeRef.current !== 'edit' && !practiceRef.current) {
          waiting = waitingFor({ blob: sttBlob, seconds: recMs / 1000, config, app: targetAppRef.current, context: contextRef.current });
          waitingRef.current = waiting;
        }

        // Spoken language for Whisper = the translation source ("From"). 'auto' = detect;
        // transcribe() guards a wrong (JP/CN) auto-detect by retrying with the fallback.
        // Experimental offline engine (Settings > Voice). Falls back to the online
        // path on ANY local failure — with a console warning, never silently worse
        // than before the feature existed.
        let rawTranscript: string;
        // Whisper was refused (limits) and the rough live text is all there is: see the tidy step.
        let liveOnly = false;
        // Which path produced the text, for the diagnostics log.
        let sttPath = offline ? 'offline' : 'online';
        // Who wrote it down, for the history: the last one whose text was taken.
        const live: Doer = { by: liveModelOf(config.voiceLiveModel), at: 'here' }, turbo: Doer = { by: 'whisper-turbo', at: 'here' };
        const chosenHere: Doer = OFFLINE_ENGINES.includes(config.voiceSttEngine) ? { by: config.voiceSttEngine, at: 'here' } : turbo;
        let heardBy: Doer | undefined = offline ? chosenHere : undefined;
        let online: Doer | undefined;
        const onWho = (who: Doer) => { online = who; };
        // Detach the live session on EVERY branch, not just the active one. A session whose
        // model was still loading when the user stopped used to stay referenced through the
        // whole transcribe→translate→paste pipeline; when the load finally resolved it went
        // active, drained 30s of queued audio, and popped the transcript window back open
        // mid-paste replaying the finished sentence.
        // An edit still freezing its segment must land first, or its text would be lost.
        await editChain;
        const liveSession = liveRef.current;
        liveRef.current = null;
        if (liveSession && !liveSession.isActive) {
          // Startup may still be in flight; a late resolve must find a cancelled session,
          // not one it can activate. The recording blob below still has the full audio.
          liveSession.cancel();
        }
        if (liveSession?.isActive) {
          // The text has been accumulating the whole time the user was speaking; finishing
          // flushes the recogniser's look-ahead and returns the final version. The recogniser
          // shouts (its vocabulary is upper case) — fix that before ANYTHING else touches the
          // text, because corrections, cleanup, translation and the paste are all downstream.
          const liveFinal = editorRef.current.finalText(await liveSession.finish());
          diag('live', `partials=${livePartialsRef.current} final chars=${liveFinal.length}`);
          transcriptDebug('live final', liveFinal);
          rawTranscript = liveFinal;
          sttPath = 'live';
          heardBy = live;
          waiting?.heard(liveFinal, live);
          // Hybrid: the on-device model is instant but has no punctuation and mishears more
          // than Whisper. When the user's engine is an online one anyway (so uploading the audio
          // is what they already chose) and they made no edits, re-transcribe the whole
          // recording and paste that instead. Bounded, and any failure keeps the live text:
          // this step can only improve the result, never lose it. Edited text always wins,
          // because a fresh transcript would bring the deleted words back.
          const onlineEngine = !offline;
          const ownKey = !!(config.apiKeys.groq || config.apiKeys.openai);
          let here = onlineEngine && serverRests(ownKey);
          // Also when the live text is EMPTY: that is exactly when the live model failed to hear
          // anything, and requiring live text first turned a working recording into "No speech
          // detected" (diagnostics 3TS3SKQK: every live run chars=0, every normal run fine).
          if (onlineEngine && !here && !editorRef.current.edited && blob.size > 0) {
            const hc = new AbortController();
            const onAbort = () => hc.abort();
            controller.signal.addEventListener('abort', onAbort, { once: true });
            // 8s, not 5s: a wrong auto-detect (Malay, Estonian...) now costs a second, forced-
            // language pass, and timing out there threw the corrected text away.
            const timer = setTimeout(() => hc.abort(), 8000);
            try {
              const better = await transcribe({
                blob: sttBlob,
                provider: config.provider,
                apiKeys: config.apiKeys,
                preferProvider: config.voiceSttEngine,
                language: config.sourceLang || 'auto',
                fallbackLanguage: VOICE_AUTODETECT_FALLBACK_LANG,
                signal: hc.signal,
                // The live model heard the same audio: a "terima kasih" it never heard is
                // Whisper's YouTube-outro hallucination, not the user's words.
                witness: liveFinal,
                onWho,
              });
              if (better.trim()) { rawTranscript = better; heardBy = online; sttPath = liveFinal.trim() ? 'live+whisper' : 'live-empty->whisper'; }
            } catch (e) {
              if (controller.signal.aborted) throw e; // user cancelled: not a fallback case
              console.warn('[Voice] live: whole-recording pass failed, keeping live text:', e);
              noteRefusal(e);
              here = refused(e);
              diag('stt', `live: whole-recording pass skipped (${errorKind(String(e))}), kept live text`);
              liveOnly = e instanceof QuotaExceededError || /429|busy|too many|rate limit|used up for today/i.test(String(e));
            } finally {
              clearTimeout(timer);
              controller.signal.removeEventListener('abort', onAbort);
            }
          }
          // The model on this computer that the user chose writes it. (Until 1.0.126 the live text was pasted as it
          // was, so that choosing Whisper changed nothing while live text was on.) When the server refused, or
          // the instant text was chosen, the live text stays: Whisper takes 4 to 9 seconds here on a busy Mac
          // (measured), so it only steps in where there is no live text at all.
          if ((onlineEngine || instant ? (here || instant) && !liveFinal.trim() : true) && !editorRef.current.edited && blob.size > 0) {
            const t0 = performance.now();
            const better = await writeHere(sttBlob, { model: onlineEngine || instant ? undefined : config.voiceSttEngine, language: config.sourceLang, witness: liveFinal, seconds: recMs / 1000 }).catch((e) => {
              diag('stt', `live: offline pass skipped after ${Math.round(performance.now() - t0)}ms (${errorKind(String(e))}), kept live text`);
              return '';
            });
            if (controller.signal.aborted) throw new DOMException('cancelled', 'AbortError');
            if (better) { rawTranscript = better; heardBy = chosenHere; sttPath = 'live+offline'; liveOnly = false; }
          }
        } else if (OFFLINE_ENGINES.includes(config.voiceSttEngine)) {
          try {
            const t0 = performance.now();
            const samplesB64 = await blobToPcm16kBase64(sttBlob);
            rawTranscript = await invoke<string>('transcribe_local', { modelId: config.voiceSttEngine, samplesB64, sampleRate: 16000, language: config.sourceLang || '' });
            console.log(`[Voice] local engine ok in ${Math.round(performance.now() - t0)}ms`);
          } catch (localErr) {
            console.warn('[Voice] local engine failed:', localErr);
            diag('stt', `the offline model failed: ${errorKind(String(localErr))}`);
            if (stale()) return;
            // Another one on this computer first (the same once more, if it is that one), then the model of the live text.
            const other = await writeHere(sttBlob, { language: config.sourceLang, seconds: recMs / 1000 }).catch(() => '');
            if (stale()) return;
            const late = other ? '' : await blobToPcm16k(sttBlob).then((pcm) => listenAfterwards(liveModelOf(config.voiceLiveModel), toPcm16(pcm))).catch(() => '');
            if (stale()) return;
            if (other) {
              rawTranscript = other;
              heardBy = turbo;
            } else if (late.trim()) {
              editorRef.current.reset(writesCase(config.voiceLiveModel));
              rawTranscript = editorRef.current.finalText(late);
              heardBy = live;
              liveOnly = true;
            } else if (config.offlineMaySend) {
              // Only for who switched that on: whoever chose a model on this computer did not want their voice sent.
              announce('transcribing', 'Offline model failed — sending online');
              rawTranscript = await transcribe({
                blob: sttBlob,
                provider: config.provider,
                apiKeys: config.apiKeys,
                preferProvider: config.voiceSttEngine,
                language: config.sourceLang || 'auto',
                fallbackLanguage: VOICE_AUTODETECT_FALLBACK_LANG,
                signal: controller.signal,
                onWho,
              });
              heardBy = online;
            } else {
              throw new Error(OFFLINE_FAILED);
            }
            sttPath = heardBy === online ? 'online, offline failed' : 'another offline model';
          }
        } else {
          const written = () => writeHere(sttBlob, { language: config.sourceLang, seconds: recMs / 1000 }).catch((why) => {
            diag('stt', `offline did not do it either: ${errorKind(String(why))}`);
            return '';
          });
          try {
            // The live text was the result, and it rested: the same model writes it afterwards, below.
            if (instant) throw new Error('live text was not ready');
            const early = (await skipServer(!!(config.apiKeys.groq || config.apiKeys.openai))) ? await written() : '';
            if (early) { sttPath = 'offline, server used up'; heardBy = turbo; }
            rawTranscript = early || await transcribe({
              blob: sttBlob,
              provider: config.provider,
              apiKeys: config.apiKeys,
              preferProvider: config.voiceSttEngine,
              language: config.sourceLang || 'auto',
              fallbackLanguage: VOICE_AUTODETECT_FALLBACK_LANG,
              signal: controller.signal,
              onWho,
            });
            if (!early) heardBy = online;
          } catch (e) {
            noteRefusal(e);
            // The server refused, or cannot be reached: a model on this computer does it, without a word about it.
            const own = !controller.signal.aborted && refused(e) ? await written() : '';
            if (stale()) return;
            if (own) {
              rawTranscript = own;
              sttPath = 'offline instead';
              heardBy = turbo;
            } else {
              // The live text was to be there for this. It rested, or did not get ready: its model writes
              // the recording down now, late but not lost.
              if (controller.signal.aborted || !(config.voiceLiveMode || config.liveRested)) throw e;
              const late = await blobToPcm16k(sttBlob).then((pcm) => listenAfterwards(liveModelOf(config.voiceLiveModel), toPcm16(pcm))).catch((why) => {
                diag('live', `not afterwards either: ${errorKind(String(why))}`);
                return '';
              });
              if (stale()) return;
              if (!late.trim()) {
                const last = instant ? await written() : '';
                if (stale()) return;
                if (!last) throw e;
                rawTranscript = last;
                heardBy = turbo;
              } else {
                diag('stt', `online failed (${errorKind(String(e))}): written down by the live model afterwards`);
                editorRef.current.reset(writesCase(config.voiceLiveModel));
                rawTranscript = editorRef.current.finalText(late);
                heardBy = live;
              }
              sttPath = 'live afterwards';
              liveOnly = true;
            }
          }
        }
        waiting?.heard(rawTranscript, heardBy);
        if (stale()) return;
        const made: Step[] = [step('heard', heardBy, tStt)];
        const helper: Doer = { by: '', at: engineInUse(config.provider, config.apiKeys[config.provider]) === 'server' ? 'free' : 'own' };
        // Once the words are where they belong: which language was it? Only for live text that follows it.
        if (config.voiceFollows && (config.voiceLiveMode || instant) && !practiceRef.current) window.setTimeout(() => { void noteSpoken(sttBlob).catch(() => {}); }, 3000);
        diag('stt', `${sttPath} ok ${Math.round(performance.now() - tStt)}ms chars=${rawTranscript.length} sent=${Math.round(sttBlob.size / 1024)}KB ${sttBlob.type.replace('audio/', '').split(';')[0]}`);
        transcriptDebug(`stt ${sttPath}`, rawTranscript);
        // User correction dictionary: deterministic fixes for habitual mis-hearings, applied to
        // the transcript BEFORE translation/pasting (voice only).
        const heard = withoutActingChars(rawTranscript);
        const transcript = fixBrandName(config.voiceCorrections?.length
          ? applyVoiceCorrections(heard, config.voiceCorrections)
          : heard);

        const editing = modeRef.current === 'edit';
        // A phrase of the user's own, said by itself: its text goes in as it was written.
        const quick = editing ? null : quickTextFor(transcript, config.quickTexts ?? []);
        if (quick) diag('voice', 'a quick text was said');

        let out = quick ?? transcript;
        // 'AI tidy' toggle: proofread the transcript (mishearings + punctuation only — same
        // language, same style). Failure keeps the raw transcript; this step can never make
        // voice worse than having the feature off. Before translating too: a translator handed
        // "info IC" translates "info IC", while the proofreader restores "invoice" (measured on
        // Indonesian dictation, 2026-12-17). Costs one extra AI call, only for users who opted in.
        // Off is off, also for live text that Whisper could not redo because of a limit. That was
        // tidied unasked for a while: it changed more than people wanted, with no way to stop it.
        if (!editing && !quick && config.voiceCleanup && transcript.trim()) {
          announce('cleaning');
          const tTidy = performance.now();
          try {
            out = await cleanupTranscript({
              text: transcript,
              language: config.sourceLang && config.sourceLang !== 'auto' ? config.sourceLang : VOICE_AUTODETECT_FALLBACK_LANG,
              apiKeys: config.apiKeys,
              provider: config.provider,
              model: config.provider === 'custom' ? config.customModel : config.model,
              baseURL: config.customBaseURL,
              // It usually takes about a second. Past this the text as heard is worth more.
              signal: withTimeout(controller.signal, liveOnly ? 4_000 : 10_000),
              terms: (config.voiceCorrections ?? []).map((c) => c.to),
            });
            made.push(step('tidied', helper, tTidy));
          } catch (e) {
            console.warn('[Voice] AI tidy failed, pasting raw transcript:', e);
            // A refusal says why (dropped words, ellipsis...): the reason, never the text.
            diag('voice', `AI tidy not used: ${String(e instanceof Error ? e.message : e).slice(0, 80)}`);
            out = transcript;
          }
          transcriptDebug('tidy', out);
          if (stale()) return;
        }
        // Over the translate cap (~6 min of speech): NEVER discard the user's dictation — fall
        // back to pasting the raw transcript instead of translating it.
        const canTranslate = transcript.length <= MAX_TRANSLATE_CHARS;
        if (modeRef.current === 'translate' && !quick && !canTranslate) {
          console.warn(`[Voice] Transcript ${transcript.length} chars > ${MAX_TRANSLATE_CHARS} - pasting raw transcript instead of translating`);
        }
        if (modeRef.current === 'translate' && !quick && canTranslate) {
          announce('translating');
          // Custom provider needs its own base URL + model (same as the main translate flow).
          const isCustom = config.provider === 'custom';
          const chosenModel = isCustom ? config.customModel : config.model;
          const spoken = out, tAsked = performance.now();
          const r = await translateText({
            text: out,
            sourceLang: config.sourceLang,
            targetLang: config.targetLang,
            apiKey: config.apiKeys[config.provider] || '',
            provider: config.provider,
            model: chosenModel === 'auto' ? undefined : chosenModel,
            baseURL: isCustom ? config.customBaseURL : undefined,
            signal: controller.signal,
            fromSpeech: true,
          }).catch((e: unknown) => {
            if (stale() || controller.signal.aborted) throw e; // the user cancelled
            return e instanceof Error ? e : new Error(String(e));
          });
          if (r instanceof Error) {
            // The words were heard, only their translation failed (free server busy or used up,
            // no connection). They used to be thrown away, and had to be spoken all over again.
            diag('voice', `not translated (${errorKind(r.message)}), text left on the clipboard chars=${spoken.length}`);
            await setClipboardText(spoken);
            const app = targetAppRef.current;
            void (contextRef.current ?? foregroundContext()).then((ctx) => recordHistory({
              kind: 'voice-original', source: transcript, result: spoken, sourceLang: config.sourceLang, app: app || ctx.app, window: ctx.window, made,
            }));
            void notify(...noticeWords(useAppStore.getState().uiLanguage, 'notTranslated', { why: r.message }));
            if (stale()) return;
            announce('error', 'Not translated — text copied');
            finishSession('error');
            return;
          }
          out = r.translatedText;
          made.push(step('translated', r.who, tAsked));
        }

        if (editing && transcript.trim()) {
          announce('translating', 'Editing…'); // this status has the timer and the cancel button
          const isCustom = config.provider === 'custom';
          const tEdit = performance.now();
          const timer = setTimeout(() => controller.abort(new Error('Server unreachable (edit timed out)')), 30_000);
          try {
            out = await editText({
              text: editTextRef.current,
              instruction: transcript,
              apiKeys: config.apiKeys,
              provider: config.provider,
              model: isCustom ? config.customModel : config.model,
              baseURL: isCustom ? config.customBaseURL : undefined,
              signal: controller.signal,
            });
          } catch (e) {
            // A timeout aborts too; without this it would end quietly, like a cancel.
            if (!cancelledRef.current && controller.signal.aborted) throw new Error('Server unreachable');
            throw e;
          } finally {
            clearTimeout(timer);
          }
          if (stale()) return;
          made.push(step('edited', helper, tEdit));
          diag('voice', `edit: done in ${Math.round(performance.now() - tEdit)}ms chars=${editTextRef.current.length}->${out.length}`);
          if (out.trim() === editTextRef.current.trim()) {
            announce('error', 'Nothing to change');
            finishSession('error');
            return;
          }
        }

        if (stale()) return; // cancelled during the pipeline -> paste nothing
        if (!editing && !quick) out = applyEndPeriod(out, config.voiceEndPeriod ?? 'asis');
        out = withoutActingChars(out); // again: a translation or an edit is written by a model too
        // Its line breaks as well: a shell can take each of them for Enter. Those of the user's own
        // words and quick texts stay.
        const byModel = !quick && (modeRef.current !== 'original' || config.voiceCleanup);
        if (byModel && /\n/.test(out) && (await isTerminalApp(targetAppRef.current || ''))) out = sanitizeForTerminal(out);

        // Nothing to paste is an outcome, not a success: without this, a silent dictation
        // wrote '' to the clipboard (destroying whatever the user had there), pasted
        // nothing, and played the success chime.
        if (!out.trim()) {
          const reason = await noSpeechReason();
          diag('voice', `empty result: ${reason}`);
          if (stale()) return;
          nobodySpoke(reason);
          return;
        }

        if (practiceRef.current) {
          // Shown where it was tried: no other app, the clipboard or the history gets any of it.
          diag('voice', `tried in Settings chars=${out.length} mode=${modeRef.current}`);
          await emitTo('settings', 'practice-text', out);
          announce('done');
          finishSession('done');
          if (config.voiceSoundEnabled) void invoke('play_sound', { soundType: 'success', name: config.voiceDoneSound ?? null }).catch(() => { /* */ });
          return;
        }

        waitingRef.current = null; // from here on it is in the history anyway
        announce('pasting');
        // The live transcript panel has done its job: drop it before the paste so the text
        // lands in the target with nothing of ours sitting over it.
        closeTranscript();
        await offerText(out);
        await sleep(50); // the clipboard write is synchronous; this only lets the pasteboard settle
        const landed = await simulatePasteToApp(targetAppRef.current || '', targetPosRef.current, targetPidRef.current, out, leftRef.current, config.voiceReturn === 'stay');
        const nowhere = landed === 'untaken' || landed === 'gone';

        diag('voice', `${nowhere ? `left on the clipboard (${landed})` : 'pasted'} chars=${out.length} mode=${modeRef.current}`);
        {
          const mode = modeRef.current;
          const app = targetAppRef.current;
          void (contextRef.current ?? foregroundContext()).then((ctx) => recordHistory({
            kind: mode === 'original' ? 'voice-original' : mode === 'edit' ? 'voice-edit' : 'voice',
            source: mode === 'edit' ? editTextRef.current : transcript,
            result: out,
            sourceLang: mode === 'edit' ? '' : config.sourceLang,
            targetLang: mode === 'translate' ? config.targetLang : '',
            app: app || ctx.app,
            window: ctx.window,
            made,
          }));
        }
        transcriptDebug(`pasted ${modeRef.current}`, out);
        transcriptDebug('---', '');
        // No text field in front. Not a failure: the words are safe and one ⌘V away, so say that,
        // long enough to click the right place, and go as soon as they are pasted.
        if (nowhere) {
          if (landed === 'gone') void invoke('restore_focus_to_app', { app: targetAppRef.current || '', pid: targetPidRef.current }).catch(() => {});
          announce('done', COPIED);
          finishSession('done', COPIED_LINGER_MS);
          const lingering = hideTimerRef.current;
          void textTakenLater().then((pasted) => {
            if (!pasted) return;
            diag('voice', 'pasted by hand');
            if (!lingering || hideTimerRef.current !== lingering) return;
            clearTimeout(lingering);
            leave();
          });
          return;
        }
        // The text appearing IS the confirmation: hide the pill at once (finishSession 'done'
        // has no linger) and let the chime play on its own instead of waiting for it. A terminal
        // the user is not looking at needs a word about where it went.
        // In a browser there is no telling whether the text appeared at all: say what to do if not.
        const word = landed === 'terminal' ? 'Sent to the terminal you started in'
          : landed === 'unsure' ? UNSURE : undefined;
        announce('done', word);
        // A look has an end of its own to show, where there is room for it. The text is in its field
        // already, nobody waits for it.
        finishSession('done', word ? 1900 : lookRef.current !== 'wave' && layoutRef.current.big ? LOOK_ENDS_MS : 0);
        if (config.voiceSoundEnabled) void invoke('play_sound', { soundType: 'success', name: config.voiceDoneSound ?? null }).catch(() => { /* */ });
      } catch (err) {
        // A newer session owns the recorder and the overlay now: touching either would end it.
        if (sessionIdRef.current !== runId) return;
        const msg = err instanceof Error ? err.message : String(err);
        const cancelled = cancelledRef.current
          || (err instanceof DOMException && err.name === 'AbortError')
          || /cancel|abort/i.test(msg);
        if (cancelled) {
          diag('voice', 'cancelled');
          console.log('[Voice] Cancelled');
          cancelRecording();
          finishSession('cancel');
        } else if (/no speech/i.test(msg)) {
          diag('voice', 'no speech (server)');
          // Server 422 / empty transcript: same silent-mic question as the other no-speech exits.
          cancelRecording();
          const reason = await noSpeechReason();
          if (sessionIdRef.current !== runId) return;
          nobodySpoke(reason);
        } else if (/accessibility/i.test(msg)) {
          // The text is already on the clipboard (written just before the paste). Was labelled
          // "Mic permission needed", which sent the user to the wrong setting and hid the text.
          diag('voice', 'paste blocked: accessibility missing, text left on the clipboard');
          cancelRecording();
          void notify(...noticeWords(useAppStore.getState().uiLanguage, 'copiedOnly'));
          void invoke('open_accessibility_settings').catch(() => {});
          announce('error', 'Copied — press ⌘V to paste');
          finishSession('error');
        } else {
          console.error('[Voice] Failed:', msg);
          diag('voice', `failed: ${errorKind(msg)}`);
          cancelRecording();
          if (err instanceof QuotaExceededError) {
            warnQuota(err.quota);
            countFailure(msg);
            announce('error', shortVoiceError(msg));
          } else {
            countFailure(msg);
            announce('error', reportVoiceError(msg));
          }
          finishSession('error');
        }
      } finally {
        waiting?.over();
        if (sessionIdRef.current === runId) {
          waitingRef.current = null;
          processingRef.current = false;
          abortRef.current = null;
        }
      }
    };

    // Esc / cancel: abort any in-flight transcribe/translate, paste nothing, hide at once.
    const cancel = () => {
      if (startedRef.current && !finishedRef.current) diag('voice', 'cancelled');
      cancelledRef.current = true;
      // Tired of waiting is not the same as never having said it: nothing is pasted, but the history keeps it.
      if (waitingRef.current) void keepInHistory(waitingRef.current);
      waitingRef.current = null;
      abortRef.current?.abort();
      cancelRecording();
      processingRef.current = false;
      finishSession('cancel');
    };

    // Begin a run: store the run context, start mic capture (+ VAD). Idempotent — a
    // duplicate 'voice-start' (main re-emits as cold-start insurance) is ignored while a
    // run is already active. The level meter is local; auto-stop calls process().
    const begin = async (payload: VoiceStartPayload) => {
      // Ignore a re-emit for a run we already began (the main window dupes 'voice-start' 250ms
      // later as cold-start insurance). Without this, cancelling within 250ms would let the stale
      // re-emit resurrect the run — opening the mic + muting the system in a now-hidden overlay.
      if (payload.sessionId === sessionIdRef.current) return;
      if (startedRef.current) return; // a run is already active
      sessionIdRef.current = payload.sessionId;
      count(payload.mode === 'translate' ? 'voice' : payload.mode === 'edit' ? 'voiceEdit' : 'voiceOriginal');
      // Cancel any pending hide from a just-finished session so it can't hide THIS overlay.
      if (hideTimerRef.current) { clearTimeout(hideTimerRef.current); hideTimerRef.current = null; }
      startedRef.current = true;
      // Next frame, so the folded shape the window was shown with is painted first and the
      // opening is seen from its start.
      // Two frames: the first can run before the freshly shown window has composited.
      openingRef.current = requestAnimationFrame(() => {
        openingRef.current = requestAnimationFrame(() => setNotchOpen(true));
      });
      setLeaving(false);
      setFalling(false);
      finishedRef.current = false;
      configRef.current = payload.config;
      lookRef.current = payload.config.popupLook ?? 'wave';
      setLook(lookRef.current);
      {
        const cfg = payload.config;
        const eng = cfg.voiceSttEngine;
        setEngineTag(
          cfg.voiceLiveMode ? 'live'
          : OFFLINE_ENGINES.includes(eng) ? 'offline'
          : eng === 'groq' ? ((cfg.apiKeys.groq || '').trim() ? 'Groq' : 'server')
          : eng === 'openai' ? ((cfg.apiKeys.openai || '').trim() ? 'OpenAI' : 'server')
          : (cfg.apiKeys.groq || '').trim() ? 'Groq'
          : (cfg.apiKeys.openai || '').trim() ? 'OpenAI'
          : 'server'
        );
        // Surface a FORCED listening language ("· ID") — speaking English while From=Indonesia
        // makes Whisper indonesianize the speech; seeing the tag beats debugging it after.
        if (cfg.sourceLang && cfg.sourceLang !== 'auto') {
          setEngineTag((t) => `${t} ${cfg.sourceLang.toUpperCase()}`);
        }
      }
      modeRef.current = payload.mode;
      practiceRef.current = !!payload.practice;
      targetAppRef.current = payload.targetApp || '';
      contextRef.current = foregroundContext();
      targetPosRef.current = payload.targetPos ?? null;
      targetPidRef.current = payload.targetPid ?? null;
      leftRef.current = false;
      processingRef.current = false;
      cancelledRef.current = false;
      captureLiveRef.current = false;
      pendingStopRef.current = false;
      // This run is over once cancelled OR once a newer session replaced it. The shared refs
      // alone cannot say which run they describe: cancel + an immediate re-press resets them
      // before this run's microphone request has even returned.
      const mySession = payload.sessionId;
      const gone = () => cancelledRef.current || finishedRef.current || sessionIdRef.current !== mySession;
      editTextRef.current = payload.edit?.text ?? '';
      if (payload.mode === 'edit' && !editTextRef.current) {
        announce('error', EDIT_PROBLEMS[payload.edit?.problem ?? 'none']);
        finishSession('error');
        return;
      }
      // Play the start chime BEFORE muting: it goes through the system output, so a chime
      // started after the mute was never heard. play_sound(wait) returns once the chime has
      // played for ~0.4s (NSSound, in-process), and the mute that follows is a CoreAudio call,
      // so background music stops about half a second after the shortcut. It used to wait for
      // afplay to exit and then an osascript: 1-2s of music, a different amount every time.
      // Unless a video or music plays: the microphone would hear the half second of it until the mute, and
      // those words were written down as the user's. Then it is silenced at once, and the popup is the cue.
      const sounds: Promise<boolean> = payload.config.voiceSoundEnabled
        ? Promise.race([invoke<boolean>('computer_plays').catch(() => false), sleep(120).then(() => false)])
        : Promise.resolve(true);
      const chime = sounds.then((plays) => (payload.config.voiceSoundEnabled && !plays
        ? invoke('play_sound', { soundType: 'start', name: payload.config.voiceStartSound ?? null, wait: true }).catch(() => {})
        : undefined));
      void sounds.then((plays) => { if (plays && payload.config.voiceSoundEnabled) diag('voice', 'something plays: silenced before the microphone listens'); });
      // NOT 'recording' yet. Muting the system output and opening the microphone measured
      // ~525ms cold on this machine, and announcing "Listening…" up front told the user to
      // start talking during it — which is exactly why the first words went missing.
      announce('starting');
      setBars(EMPTY_BARS);
      // Start the mute WITHOUT awaiting it and open the microphone at the same time. The mute
      // only has to be finished before the first captured chunk, not before the mic opens, so
      // serialising the two was ~233ms of pure latency. beforeStart below re-imposes the order.
      // Warm the connection to the transcription server now, while the user speaks, so the
      // request at the end skips the TLS handshake (the step measured stalling on flaky
      // networks). Offline engines never contact it.
      const engine = payload.config.voiceSttEngine;
      if (engine === INSTANT_ENGINE) {
        // The live model is all it needs.
      } else if (!OFFLINE_ENGINES.includes(engine)) {
        prewarmTranscription();
        if (!payload.config.voiceLiveMode) void warmHere(!!(payload.config.apiKeys.groq || payload.config.apiKeys.openai), payload.config.sourceLang);
      } else {
        // Offline: load the model now, while the user speaks, instead of after they stop.
        // Same language value as the transcribe call, so the loaded model is the one it uses.
        void invoke('prewarm_stt', { modelId: payload.config.voiceSttEngine, language: payload.config.sourceLang || '' }).catch(() => {});
      }
      const nativeAudio = !!payload.config.nativeAudio;
      // Load the silence-trim model while the user speaks (every engine). The native audio
      // engine trims by itself, so the web one is not loaded at all then.
      if (!nativeAudio) {
        void loadWebRecorder().catch(() => { /* startRecording reports it */ });
        void import('@/services/silenceTrim').then((m) => m.warmSilenceTrim()).catch(() => { /* sent untrimmed */ });
      }
      // Live dictation. All the startup/queueing subtleties live in LiveSession — see the
      // header comment there before changing the ordering here.
      const wantLive = !!payload.config.voiceLiveMode;
      const tBegin = Date.now();
      diag('voice', `start mode=${payload.mode} engine=${payload.config.voiceSttEngine} audio=${nativeAudio ? 'native' : 'web'} live=${wantLive} hold=${!!payload.config.holdToTalk} autostop=${payload.config.voiceAutoStop}${lookRef.current === 'wave' ? '' : ` look=${lookRef.current}`}${wantLive ? ` livemodel=${payload.config.voiceLiveModel}` : ''}`);
      // Pasting needs Accessibility. Say so NOW, not after the user has dictated for a minute:
      // the recording still works and the text ends up on the clipboard (see the paste catch).
      if (!payload.practice) void invoke<{ accessibility: boolean }>('permission_status').then((p) => {
        if (p.accessibility) return;
        diag('voice', 'accessibility missing at start: text will be copied, not pasted');
        void notify(...noticeWords(useAppStore.getState().uiLanguage, 'cannotPaste'));
      }).catch(() => { /* a status check never blocks dictation */ });
      // Dev scaffolding: Vite replaces import.meta.env.DEV with a literal, so this whole line
      // is removed from production bundles rather than firing an IPC call users never see the
      // output of.
      if (import.meta.env.DEV) {
        void invoke('dev_log', { msg: `voice-start wantLive=${wantLive} engine=${payload.config.voiceSttEngine} mic=${payload.config.micDeviceId || 'default'} boost=${payload.config.micAutoGain}` }).catch(() => {});
      }
      let beginLive = () => {};
      liveRef.current = null;
      editorRef.current.reset(writesCase(payload.config.voiceLiveModel));
      livePartialsRef.current = 0;
      setLiveText('');
      if (wantLive) {
        // Read twice where this text will be the result: chosen, or because the free server is used up.
        const { voiceSttEngine: engine, apiKeys } = payload.config;
        const session = new LiveSession(payload.config.voiceLiveModel, engine === INSTANT_ENGINE || (!OFFLINE_ENGINES.includes(engine) && serverRests(!!(apiKeys.groq || apiKeys.openai))));
        liveRef.current = session;
        beginLive = () => session.begin((e) => {
          if (import.meta.env.DEV) void invoke('dev_log', { msg: `live unavailable: ${e}` }).catch(() => {});
          console.warn('[Voice] live mode unavailable, using one-shot transcription:', e);
          diag('live', `unavailable, using one-shot: ${errorKind(String(e))}`);
          // Only detach OUR session: a stale rejection from a previous press must not
          // kill the live mode of the session that replaced it.
          if (liveRef.current === session) liveRef.current = null;
          if (e instanceof TooSlow) {
            restLive();
            setLiveText('');
            closeTranscript();
          }
        });
        if (!payload.config.liveLater) beginLive();
      }

      muteSessionRef.current += 1;
      muteGateRef.current = chime.then(() => setSystemMute(true));
      if (gone()) { void restoreAudio(); return; }
      try {
        await startRecording({
          // Re-imposes the invariant the old serial await gave us for free: the speakers are
          // silenced before the recorder captures anything. It also replaces the cancel check
          // that used to sit after the mute await — throwing here aborts before the recorder
          // starts, instead of leaving a live mic in a hidden overlay.
          // With the start sound on, capture does NOT wait for it. afplay measured 0.9-1.4s for
          // the 0.56s "Tink" (process start + audio device wake-up), and holding the recorder
          // until it finished and the mute landed made every start take ~1.6s: the overlay
          // said "Getting ready" while people were already talking, and their first words
          // were lost. The sound is now the "speak" cue, like system dictation, and the mute
          // still follows it. The sound itself is non-speech and the silence trim drops it.
          beforeStart: async () => {
            if (await sounds) await muteGateRef.current;
            if (gone()) throw new Error('cancelled during startup');
          },
          autoStop: payload.config.voiceAutoStop, // manual mode (false) -> stop only on re-press
          boostDb: payload.config.micBoostDb,
          autoGain: payload.config.micAutoGain,   // AGC boosts quiet mics (fixes "No speech detected")
          maxMs: payload.config.voiceMaxMs,       // per-user recording cap from Settings
          silenceMs: payload.config.voiceSilenceMs, // auto-stop pause length from Settings
          deviceId: payload.config.micDeviceId,    // preferred microphone from Settings
          native: nativeAudio,
          deviceName: payload.config.micDeviceName,
          onDeviceLabel: (label, voiceProcessing) => {
            void emit('voice-mic-used', label);
            // Device names only ("MacBook Air Microphone", "BlackHole 2ch"): what the recording
            // actually listened to is the first thing to know when a voice report comes in.
            diag('audio', `input: ${label}${isVirtualInput(label) ? ' (virtual/loopback device)' : ''}${payload.config.micDeviceId ? ' (chosen in Settings)' : ' (system default)'}${voiceProcessing ? '' : ', voice processing off'}`);
          },
          onDeviceFallback: (from, to) => {
            diag('audio', `system input "${from}" is a loopback device; used "${to}" instead`);
            void notify(...noticeWords(useAppStore.getState().uiLanguage, 'otherMic', { from, to }));
          },
          onAutoStop: (reason) => {
            if (reason === 'nospeech') {
              cancelRecording();
              processingRef.current = true; // block a late manual process() while the status resolves
              void noSpeechReason().then((why) => {
                if (sessionIdRef.current !== mySession || finishedRef.current) return; // cancelled meanwhile
                processingRef.current = false;
                nobodySpoke(why);
              });
            } else if (reason === 'maxed') {
              // Recording-cap hit: a TIMER verdict, not a VAD one. Process like a manual stop —
              // in auto mode the VAD summary is empty here by construction (no long pause ever
              // happened), so the no-speech guard would wrongly discard the whole dictation.
              void process(false);
            } else {
              void process(true); // VAD-decided stop -> apply the no-speech guard
            }
          },
          onLevel: (b, loudDb) => {
            if (layoutRef.current.big || lookRef.current !== 'wave') levelRef.current = loudDb === undefined ? b.reduce((sum, v) => sum + v, 0) / b.length : waveHeight(loudDb);
            else setBars(b);
          }, // local only — this window renders the bars
          onPcmChunk: wantLive ? (pcm) => liveRef.current?.feed(pcm) : undefined,
        });
        // Cancel may have landed while startRecording() was opening the mic (cancelRecording()
        // was then a no-op because the recorder didn't exist yet). Tear the now-live recorder down.
        if (gone()) {
          // Only tear down a recorder that is still ours; a newer session's must survive.
          if (sessionIdRef.current === mySession) { cancelRecording(); void restoreAudio(); }
          return;
        }
        // Capture is genuinely running now — this is the honest moment to invite speech, and
        // the elapsed timer should count from here rather than from the keypress.
        captureLiveRef.current = true;
        captureLiveAtRef.current = performance.now();
        diag('voice', `capturing after ${Date.now() - tBegin}ms`);
        if (payload.config.liveLater) beginLive();
        announce('recording', payload.mode === 'edit' ? 'Say what to change' : undefined);
        recStartedAtRef.current = Date.now();
        setRecStartedAt(recStartedAtRef.current); // fresh ticker for THIS session (see the ticker effect below)
        if (pendingStopRef.current) { pendingStopRef.current = false; void process(); }
      } catch (err) {
        if (sessionIdRef.current !== mySession || cancelledRef.current) return; // superseded or cancelled: not an error
        const msg = err instanceof Error ? err.message : String(err);
        console.error('[Voice] Could not start recording:', msg);
        diag('voice', `could not start recording: ${errorKind(msg)}`);
        cancelRecording();
        announce('error', reportVoiceError(msg));
        finishSession('error');
      }
    };

    const unStart = listen<VoiceStartPayload>('voice-start', (e) => { void begin(e.payload); });
    // Manual finish from the main window's re-pressed shortcut.
    const unStop = listen('voice-stop', () => {
      // A stop with NO active run means the main window's isRecording flag is stuck (it
      // missed a 'voice-finished') and this press was swallowed as a no-op "stop". Re-emit
      // 'voice-finished' so the flag self-heals and the NEXT press starts a fresh recording
      // — instead of voice staying dead until the multi-minute watchdog fires.
      if (finishedRef.current || !startedRef.current) { void emit('voice-finished'); return; }
      if (!processingRef.current) void process();
    });
    const unCancel = listen('voice-cancel', () => { cancel(); });

    // Done/Cancel buttons + Enter/Esc keys: call the local handlers directly now
    // (no more 'voice-action' round-trip through the main window).
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') { e.preventDefault(); cancel(); }
      else if (e.key === 'Enter') { e.preventDefault(); if (!processingRef.current) void process(); }
      // Live edits. This window holds the keyboard while recording, so these never reach the
      // app being dictated into.
      else if (e.key === 'Backspace') { e.preventDefault(); void edit(e.metaKey || e.ctrlKey ? 'all' : 'word'); }
      else if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'z') { e.preventDefault(); void edit('undo'); }
    };
    window.addEventListener('keydown', onKey);
    // On a Mac the app underneath keeps the keyboard and these keys are only borrowed (popup_keys.rs).
    const unKey = listen<'finish' | 'cancel' | 'word' | 'all' | 'undo'>('voice-key', ({ payload: key }) => {
      if (key === 'cancel') cancel();
      else if (key !== 'finish') void edit(key);
      else if (!processingRef.current) void process();
    });
    // The same keys pressed while the transcript window holds focus.
    const unEdit = listen<'word' | 'all' | 'undo'>('voice-edit', (e) => { void edit(e.payload); });

    listenersReadyRef.current = Promise.all([unStart, unStop, unCancel, unEdit, unKey]).then(() => {});

    // Expose the handlers to the buttons (rendered below) via refs.
    processHandlerRef.current = () => { if (!processingRef.current) void process(); };
    cancelHandlerRef.current = cancel;

    return () => {
      unStart.then((f) => f());
      unStop.then((f) => f());
      unCancel.then((f) => f());
      unEdit.then((f) => f());
      unKey.then((f) => f());
      window.removeEventListener('keydown', onKey);
    };
  }, []);

  // Elapsed-time ticker: long dictation needs visible feedback that the recording is still
  // live, and how long it has run. Keyed on recStartedAt — NOT just `status` — because after a
  // cancel the status can stay 'recording' (finishSession doesn't announce), so a status-only
  // effect would keep the previous session's interval + start time running into the next run.
  const [elapsed, setElapsed] = useState(0);
  const [recStartedAt, setRecStartedAt] = useState(0);
  // One-word engine tag shown next to the status ("· offline" / "· Groq" / "· server") —
  // the INTENDED engine at start; a mid-process fallback is reported via console/Settings.
  const [engineTag, setEngineTag] = useState('');
  // Pill, or grown out of the MacBook notch. Rust says which on every show; read it on mount
  // too, in case this window was created after the last announcement.
  const [layout, setLayout] = useState<NotchLayout>(NO_NOTCH);
  const layoutRef = useRef<NotchLayout>(NO_NOTCH);
  useEffect(() => { layoutRef.current = layout; }, [layout]);
  // The window is see-through where this page draws nothing (the notch opens over it).
  useEffect(() => {
    document.documentElement.style.background = 'transparent';
    document.body.style.background = 'transparent';
  }, []);
  useEffect(() => {
    let un: (() => void) | undefined;
    void invoke<NotchLayout>('recording_layout').then(setLayout).catch(() => { /* pill */ });
    const layoutListener = listen<NotchLayout>('recording-layout', (e) => setLayout(e.payload));
    void layoutListener.then((f) => { un = f; });
    // This window is built on demand: tell the main window once every listener is in place,
    // so it shows the overlay and sends 'voice-start' only to a page that can receive them.
    void Promise.all([listenersReadyRef.current, layoutListener]).then(() => emit('recording-ready')).catch(() => {});
    return () => { un?.(); };
  }, []);
  // The notch's wings hold a status word at most. An error gets a row of its own underneath,
  // and the shape shrinks back when the next session starts.
  const notchMessageRow = layout.notch && ((status === 'error' && !falling) || (status === 'done' && message !== VOICE_STATUS_MESSAGES.done));
  useEffect(() => {
    if (!layout.notch || layout.big) return; // the big one has room for it
    void invoke('set_recording_expanded', { expanded: notchMessageRow }).catch(() => { /* cosmetic */ });
  }, [layout.notch, layout.big, notchMessageRow]);
  // Provisional text while speaking. Kept separate from `message` so the status line and the
  // transcript never fight over the same slot.
  const [liveText, setLiveText] = useState('');
  const liveRef = useRef<LiveSession | null>(null);
  const editorRef = useRef(new LiveEditor());
  // One source of truth for what the transcript window shows: frozen (editable) text and the
  // part still being recognised, plus whether edit keys will actually reach us right now.
  /** Its panel folds back up into this popup, with the words it had, while the window fades. */
  const closeTranscript = () => {
    void emitTo('transcript', 'transcript-view', { committed: '', live: '', keys: false, over: true }).catch(() => {});
    void invoke('hide_transcript').catch(() => { /* cosmetic */ });
  };
  /** What the panel of the live text comes out of: as wide as this popup is now, and as black as the notch. */
  const popupNow = () => {
    const l = layoutRef.current;
    return { from: !l.notch ? window.innerWidth : smallRef.current ? smallNotchWidth(l) : l.notchWidth + 2 * l.wing, black: l.notch };
  };
  const publishView = () => {
    const v = editorRef.current.view();
    // The eight-language live model is English-leaning and spells an Indonesian "hai" as "high". Display only:
    // what is pasted comes from the whole-recording pass.
    // It is also multilingual and now and then hears Indonesian as Vietnamese: such a guess is
    // left off the screen (utils/liveScript.ts).
    const lang = configRef.current?.sourceLang;
    const shown = (t: string) => {
      if (writesCase(configRef.current?.voiceLiveModel)) return t;
      const kept = latinOnlySource(lang) ? dropForeignGuess(t) : t;
      return lang === 'id' ? kept.replace(/\bhigh\b/gi, (m) => (m === m.toUpperCase() ? 'HAI' : 'hai')) : kept;
    };
    setLiveText(shown(v.full));
    void emitTo('transcript', 'transcript-view', {
      committed: shown(v.committed),
      live: shown(v.live),
      keys: document.hasFocus() || keysRef.current,
      finishKey: configRef.current?.finishKey || '',
      holdToTalk: !!configRef.current?.holdToTalk,
      ...popupNow(),
    }).catch(() => { /* cosmetic */ });
  };
  // Focus moving to or from this window changes what the hint row should say (edit keys vs
  // "still recording, how to finish"), so republish then too, not only on new words.
  useEffect(() => {
    const refresh = () => { if (liveRef.current?.isActive) publishView(); };
    // Clicking elsewhere, for longer than the flicker of a window being shown.
    let away: ReturnType<typeof setTimeout> | undefined;
    const blurred = () => {
      refresh();
      clearTimeout(away);
      away = setTimeout(() => { if (startedRef.current && !document.hasFocus()) leftRef.current = true; }, 400);
    };
    window.addEventListener('focus', refresh);
    window.addEventListener('blur', blurred);
    const borrowed = listen<boolean>('voice-keys', (e) => { keysRef.current = e.payload; refresh(); });
    const left = listen('voice-left', () => { if (startedRef.current) leftRef.current = true; });
    return () => {
      clearTimeout(away);
      void borrowed.then((f) => f());
      void left.then((f) => f());
      window.removeEventListener('focus', refresh);
      window.removeEventListener('blur', blurred);
    };
  }, []);

  // The transcript lives in its OWN window below this one (see TranscriptOverlay). Growing
  // this pill to fit a sentence pushed the text over the level bars and the done/cancel
  // buttons — the things being watched while speaking.
  //
  // Shown ONCE per session, not on every text change. This effect used to run show_transcript
  // on each partial — five times a second — and macOS re-showing an already-visible window
  // makes it flicker. That was the "coarse, rewriting-from-scratch blink": the WINDOW was
  // blinking, not the text.
  const transcriptShownRef = useRef(false);
  useEffect(() => {
    if (liveText.trim().length > 0 && !transcriptShownRef.current) {
      transcriptShownRef.current = true;
      void invoke('show_transcript').catch(() => { /* cosmetic */ });
    }
  }, [liveText]);
  useEffect(() => {
    if (status !== 'recording' || !recStartedAt) { setElapsed(0); return; }
    setElapsed(0);
    const t = setInterval(() => setElapsed(Math.floor((Date.now() - recStartedAt) / 1000)), 1000);
    return () => clearInterval(t);
  }, [status, recStartedAt]);
  const elapsedLabel = `${Math.floor(elapsed / 60)}:${String(elapsed % 60).padStart(2, '0')}`;

  // The sound of the computer is off only as long as this page says that it records: when it hangs
  // or is gone, the sound comes back by itself (src-tauri/src/sound_off.rs).
  useEffect(() => {
    if (status !== 'recording') return;
    const t = setInterval(() => { void invoke('audio_still_muted').catch(() => {}); }, 4000);
    return () => clearInterval(t);
  }, [status]);

  // Idle shimmer so bars never look frozen before the first signal.
  useEffect(() => {
    if (status !== 'recording' || !recStartedAt || layout.big) {
      if (idleRef.current) { clearInterval(idleRef.current); idleRef.current = null; }
      return;
    }
    idleRef.current = setInterval(() => {
      setBars((prev) => prev.map((v, i) => (v < 0.06 ? 0.05 + Math.abs(Math.sin(Date.now() / 220 + i)) * 0.08 : v)));
    }, 120);
    return () => { if (idleRef.current) clearInterval(idleRef.current); idleRef.current = null; };
  }, [status, recStartedAt, layout.big]);

  // Should it never say that it has fallen: the words do not wait for ever.
  useEffect(() => {
    if (!falling) return;
    const t = setTimeout(() => setFalling(false), FALLS_MS + 1100);
    return () => clearTimeout(t);
  }, [falling]);

  const falls = falling && status === 'error';
  const recording = status === 'recording';
  const processing = status === 'transcribing' || status === 'translating' || status === 'pasting';
  // How long the work after recording has taken ("Transcribing 1.2s"), in tenths.
  const [procTenths, setProcTenths] = useState(0);
  useEffect(() => {
    if (!processing) { setProcTenths(0); return; }
    const t0 = Date.now();
    const t = setInterval(() => setProcTenths(Math.floor((Date.now() - t0) / 100)), 100);
    return () => clearInterval(t);
  }, [processing]);
  const procLabel = `${(procTenths / 10).toFixed(1)}s`;
  const busy = recording || processing; // cancel (Esc) is available the whole time
  const copied = status === 'done' && message === COPIED;
  // The notch has a row of its own for it, and the big popup has the wave's place: there is room
  // to say what to do.
  const inRow = (layout.notch || layout.big) && (copied ? 'vsNoField' : message === UNSURE ? 'lnUnsure' : null);
  const words = inRow ? t(inRow) : VOICE_MSG_KEYS[message] ? t(VOICE_MSG_KEYS[message]) : message;
  const shownMessage = falls ? '' : isMac() ? words : words.replace('⌘V', 'Ctrl+V');

  // The notch is hardware-black in both themes, so it always uses the dark palette.
  // Working and done share one mark (VoiceBloom), so finishing reads as the same thing
  // settling, not one icon swapped for another.
  const working = processing || status === 'cleaning' || status === 'done';
  const icon = (onBlack: boolean) => recording || falls ? null
    : status === 'error' ? <AlertCircle size={16} className={onBlack ? 'text-[#F0565B]' : 'text-danger'} />
    // Opening the mic: a breathing record dot says "about to listen" better than a spinner.
    : status === 'starting' ? <span className="grid h-4 w-4 place-items-center"><span className="vt-breathe h-2 w-2 rounded-full bg-rec" /></span>
    : <Loader2 size={16} className={(onBlack ? 'text-[rgb(var(--c-hot))]' : 'text-accent') + ' animate-spin'} />;

  // The words, timer and buttons, as last drawn before the popup started to leave.
  const heldRef = useRef<React.ReactNode>(null);
  const heldWordsRef = useRef<React.ReactNode>(null); // the notch has them apart, beside the mark
  const levelBars = (
    <div className="flex h-[18px] shrink-0 items-center gap-[3px]" aria-hidden="true">
      {bars.map((b, i) => (
        <span
          key={i}
          className="w-[3px] rounded-full bg-rec"
          // Centred like a waveform, eased so it moves with the voice instead of ticking.
          style={{ height: String(Math.max(18, Math.min(100, b * 100))) + '%', transition: 'height 110ms cubic-bezier(0.2, 0, 0, 1)' }}
        />
      ))}
    </div>
  );
  const logo = (
    <span className="grid h-[22px] w-[22px] shrink-0 place-items-center rounded-[6px] bg-[#E3E3E6]">
      <img src={logoMark} alt="" aria-hidden="true" draggable={false} className="h-[15px] w-[15px] select-none object-contain" />
    </span>
  );
  // ✓ = finish -> transcribe & paste (click, Enter, or re-press shortcut); ✗ = cancel (Esc).
  // Framed as a group in the pill; bare in the notch, where the black shape is the frame.
  // In the notch: round buttons, cancel then finish, the same language as the translating
  // capsule. In the pill: framed as a group of square buttons.
  // A message that stays can be in the way of the field it talks about.
  const dismiss = () => {
    if (hideTimerRef.current) clearTimeout(hideTimerRef.current);
    leave();
  };
  const notchActions = busy || copied ? (
    <div className="flex shrink-0 items-center gap-1.5">
      <button
        type="button"
        onClick={() => (copied ? dismiss() : cancelHandlerRef.current())}
        title={copied ? t('updateClose') : t('voiceCancelTitle')}
        aria-label={copied ? t('updateClose') : t('voiceCancelTitle')}
        className="grid h-6 w-6 cursor-pointer place-items-center rounded-full bg-white/[0.12] text-[#D4D4D8] transition-all duration-150 hover:bg-white/[0.2] hover:text-white active:scale-90"
      >
        <X size={13} strokeWidth={2.5} />
      </button>
      {recording && (
        <button
          type="button"
          onClick={() => processHandlerRef.current()}
          title={t('voiceDoneTitle')}
          aria-label={t('vsDone')}
          className="grid h-6 w-6 cursor-pointer place-items-center rounded-full bg-[rgb(var(--c-hot))] text-[rgb(var(--c-on-hot))] transition-all duration-150 hover:brightness-110 active:scale-90"
        >
          <Check size={13} strokeWidth={2.8} />
        </button>
      )}
    </div>
  ) : null;
  const actions = (onBlack: boolean) => busy || copied ? (
    <div className={'flex shrink-0 items-center gap-[3px] ' + (onBlack ? '' : 'rounded-[8px] border border-hud-line bg-hud-ink/[0.04] p-[2px]')}>
      {recording && (
        <button
          type="button"
          onClick={() => processHandlerRef.current()}
          title={t('voiceDoneTitle')}
          aria-label={t('vsDone')}
          className={'flex h-[24px] w-[26px] cursor-pointer items-center justify-center rounded-[6px] transition-all duration-150 active:scale-90 ' + (onBlack
            ? 'bg-[#123A2E] text-[#6EE7B7] hover:brightness-125'
            : 'bg-accent-soft text-accent-ink hover:brightness-95')}
        >
          <Check size={14} strokeWidth={2.5} />
        </button>
      )}
      <button
        type="button"
        onClick={() => (copied ? dismiss() : cancelHandlerRef.current())}
        title={copied ? t('updateClose') : t('voiceCancelTitle')}
        aria-label={copied ? t('updateClose') : t('voiceCancelTitle')}
        className={'flex h-[24px] w-[26px] cursor-pointer items-center justify-center rounded-[6px] transition-all duration-150 active:scale-90 ' + (onBlack
          ? 'bg-[#3B1D1D] text-[#F0565B] hover:brightness-125'
          : copied ? 'text-hud-2 hover:bg-hud-ink/[0.06] hover:text-hud-ink' : 'bg-danger-soft text-danger hover:brightness-95')}
      >
        <X size={14} strokeWidth={2.5} />
      </button>
    </div>
  ) : null;

  // The notch would sit over the tabs of a browser for as long as one speaks: once it has been
  // seen it makes itself small, until it is pointed at (Rust watches that, clicks go through it)
  // or has something to say. It leaves as it is.
  const [seenRun, setSeenRun] = useState(0); // the recording (by its start) that has been seen
  const [pointedAt, setPointedAt] = useState(false);
  useEffect(() => {
    if (!recStartedAt) return;
    const timer = setTimeout(() => setSeenRun(recStartedAt), NOTCH_WHOLE_MS);
    return () => clearTimeout(timer);
  }, [recStartedAt]);
  const seen = recStartedAt > 0 && seenRun === recStartedAt;
  const resting = layout.notch && !layout.big && notchOpen && seen && (recording || working) && !notchMessageRow;
  const smallRef = useRef(false);
  if (!leaving) smallRef.current = resting && !pointedAt;
  useEffect(() => {
    if (leaving || !layout.notch) return; // hide_recording ends it
    setPointedAt(false);
    void invoke('set_recording_small', { small: resting, width: smallNotchWidth(layout) }).catch(() => { /* cosmetic */ });
  }, [resting, leaving, layout]);
  useEffect(() => {
    const un = listen<boolean>('recording-pointed-at', (e) => setPointedAt(e.payload));
    return () => { void un.then((f) => f()); };
  }, []);
  const smallTimeRef = useRef('');
  if (busy) smallTimeRef.current = recording ? elapsedLabel : procLabel;

  // While the popup leaves, its words, timer and buttons stay as they last were. They used to
  // change in the very frames they were fading ("Pasting…" to "Done", the cancel button gone,
  // the timer back to 0:00), and that jump read as a stutter. Only the mark moves on, to its check.
  const mark = (size: number, check: string) => <span key="bloom" className="flex shrink-0"><VoiceBloom done={status === 'done'} size={size} checkClassName={check} /></span>;

  // Windows draws an edge around the window itself; on Linux there may be none at all.
  const frame = isMac() ? 'rounded-[14px] shadow-[inset_0_0_0_1px_var(--hud-line)]' : isLinux() ? 'shadow-[inset_0_0_0_1px_var(--hud-line)]' : '';

  // The big popup: the sound of the voice runs across all of it.
  const drag = useDraggedPlace(layout, setLayout);
  const waveMode: WaveMode = recording ? 'hears' : processing || status === 'cleaning' ? 'works' : status === 'done' ? 'done' : 'waits';
  // Set down as the text goes into its field, it goes on with what it was at.
  const turnsRef = useRef(false);
  if (status !== 'pasting') turnsRef.current = status === 'translating';
  const act: Act = falls ? 'falls' : waveMode === 'works' && turnsRef.current ? 'turns' : waveMode;
  const fallen = () => setFalling(false);
  // Somebody who rides needs a little more height than the wave: up to the edge of the popup.
  const wave = look === 'wave' ? <VoiceWave level={levelRef} mode={waveMode} className="h-full w-full" />
    : <PopupLook look={look} level={levelRef} act={act} onFallen={fallen} className={look === 'light' ? 'h-full w-full' : layout.notch ? '-mt-1.5 h-[calc(100%+6px)] w-full' : layout.medium ? '-mt-[7px] h-[calc(100%+7px)] w-full' : '-mt-[9px] h-[calc(100%+9px)] w-full'} />;
  const wordSize = !layout.big ? 'text-[11.5px]' : layout.medium ? 'text-[12px]' : 'text-[13px]';
  const smallLook = look === 'wave' || layout.big ? null : <PopupLook look={look} level={levelRef} act={act} onFallen={fallen} small className={`h-[26px] shrink-0 ${layout.notch ? 'w-[84px]' : 'w-[50px]'}`} />;

  if (layout.notch) {
    if (!leaving) {
      heldWordsRef.current = recording && !layout.big ? null : (
        <span key={`msg-${status}`} className={'vt-swap min-w-0 font-medium tracking-[-0.01em] text-[#F5F5F7] ' + wordSize} title={shownMessage}>
          <span className={'block truncate' + (processing ? ' vt-shimmer' : '')}>{falls ? '' : status === 'error' ? t('vsError') : copied ? t('vsCopied') : notchMessageRow ? t('vsDone') : shownMessage}</span>
        </span>
      );
      heldRef.current = (
        <>
          {(recording || processing) && (
            <span className={'shrink-0 tabular-nums text-[#A3A3A9] ' + wordSize}>{recording ? elapsedLabel : procLabel}</span>
          )}
          {notchActions}
        </>
      );
    }
    return (
      <NotchShape
        layout={layout}
        open={notchOpen}
        small={smallRef.current}
        smallLeft={(recording || working || falls) && smallLook ? smallLook
          : recording ? <span className="flex items-center gap-2.5"><span className="h-2 w-2 shrink-0 rounded-full bg-rec" aria-hidden="true" />{levelBars}</span> : working ? mark(18, 'text-white') : null}
        smallRight={<span className="text-[12px] tabular-nums text-[#D4D4D8]">{smallTimeRef.current}</span>}
        onFolded={folded}
        onPointerDown={layout.movable ? drag : undefined}
        title={layout.movable && recording ? t('voiceDragHint') : undefined}
        message={notchMessageRow ? shownMessage : null}
        panel={layout.big ? <><PopupScene fade="notch" className="opacity-60" /><PopupWeather level={levelRef} /><div className="relative h-full w-full">{wave}</div></> : undefined}
        failed={status === 'error' && !falls}
        // No logo tile here: on hardware black it read as a sticker. The red dot says
        // "recording", the bloom says "working".
        left={<>
          {recording ? <span className="vt-swap flex items-center gap-2.5"><span className="h-2 w-2 shrink-0 rounded-full bg-rec" aria-hidden="true" />{!layout.big && (smallLook ?? levelBars)}</span>
            : falls && smallLook ? smallLook
            : working ? mark(22, 'text-white')
            : <span key={`icon-${status}`} className="vt-pop shrink-0">{icon(true)}</span>}
          {heldWordsRef.current}
        </>}
        right={heldRef.current}
      />
    );
  }

  if (layout.big) {
    const config = configRef.current;
    // What could not be put in place, or went wrong, needs the room the wave had.
    const said = (status === 'error' && !falls) || (status === 'done' && message !== VOICE_STATUS_MESSAGES.done);
    if (!leaving) {
      const button = `flex ${layout.medium ? 'h-[25px] rounded-[7px] text-[11.5px]' : 'h-[28px] rounded-[8px] text-[12px]'} cursor-pointer items-center gap-1.5 px-2 font-medium transition-all duration-150 active:scale-[0.97] `;
      const caps = config?.holdToTalk ? [] : finishCaps(config?.finishKey ?? '');
      heldRef.current = (
        <>
          {/* On one line of writing: the time is smaller, and centred beside the word it stood higher. */}
          <span className="flex min-w-0 items-baseline gap-2">
            <span key={`msg-${status}`} className={`vt-swap min-w-0 truncate font-medium ${wordSize}` + (processing ? ' vt-shimmer' : '')}>{shownMessage}</span>
            {busy && <span className={`shrink-0 tabular-nums text-hud-2 ${layout.medium ? 'text-[11.5px]' : 'text-[12.5px]'}`}>{recording ? elapsedLabel : procLabel}</span>}
          </span>
          <span className="flex-1" />
          {busy && (
            <button type="button" onClick={() => cancelHandlerRef.current()} title={t('bigCancel') + ' (Esc)'} aria-label={t('bigCancel')} className={button + 'shrink-0 text-hud-2 hover:bg-hud-ink/[0.06] hover:text-hud-ink' + (layout.medium ? ' w-[25px] justify-center !px-0' : '')}>
              {/* The medium one has no room for the word beside a shortcut of four keys. */}
              {layout.medium ? <X size={14} strokeWidth={2.2} aria-hidden="true" /> : <>{t('bigCancel')}<Cap>esc</Cap></>}
            </button>
          )}
          {recording && (
            <button type="button" onClick={() => processHandlerRef.current()} title={t('voiceDoneTitle')} className={button + 'shrink-0 bg-accent-soft text-accent-ink hover:brightness-95' + (caps.length ? '' : ' !px-2.5')}>
              {config?.holdToTalk ? t('bigRelease') : t('bigFinish')}
              {caps.length > 0 && <span className="flex gap-0.5">{caps.map((c, i) => <Cap key={i}>{c}</Cap>)}</span>}
            </button>
          )}
        </>
      );
    }
    return (
      <div {...night(skin)} onPointerDown={drag} title={layout.movable && recording ? t('voiceDragHint') : undefined} className={`relative flex h-screen w-screen flex-col overflow-hidden bg-hud-solid text-hud-ink select-none ${layout.medium ? 'px-3.5 pb-2 pt-[7px]' : 'px-4 pb-3 pt-[9px]'} ${layout.movable ? 'cursor-grab' : ''} ${frame}`}>
        {layout.movable && <span aria-hidden="true" className="absolute left-1/2 top-[5px] h-[3px] w-8 -translate-x-1/2 rounded-full bg-hud-ink/20" />}
        {said ? (
          <div role="alert" className={`vt-swap grid h-full content-center justify-items-center px-6 text-center ${layout.medium ? 'gap-0.5' : 'gap-1.5'}`}>
            <div className={`flex items-center gap-2 font-medium ${layout.medium ? 'text-[13px]' : 'text-[14px]'}`}>
              {status === 'error' ? icon(false) : mark(20, 'text-hud-ink')}
              {status === 'error' ? t('vsError') : copied ? t('vsCopied') : t('vsDone')}
            </div>
            <div className={`text-balance text-hud-2 ${layout.medium ? 'text-[12px] leading-[1.35]' : 'text-[13px] leading-[1.4]'}`}>{shownMessage}</div>
            {copied && (
              <button type="button" onClick={dismiss} title={t('updateClose')} aria-label={t('updateClose')} className="absolute right-2.5 top-2.5 grid h-6 w-6 cursor-pointer place-items-center rounded-full text-hud-2 transition-colors hover:bg-hud-ink/[0.08] hover:text-hud-ink">
                <X size={14} strokeWidth={2.2} />
              </button>
            )}
          </div>
        ) : (
          <>
            <PopupScene fade="words" className="opacity-60" />
            <PopupWeather level={levelRef} />
            <div className="relative min-h-0 flex-1">{wave}</div>
            <div className={`relative flex shrink-0 items-center gap-2 ${layout.medium ? 'mt-[9px] h-[25px]' : 'mt-[11px] h-[28px]'}`}>
              {recording ? <span className="vt-swap mx-0.5 h-2 w-2 shrink-0 rounded-full bg-rec" aria-hidden="true" />
                : working ? mark(18, 'text-hud-ink')
                : <span key={`icon-${status}`} className="vt-pop shrink-0">{icon(false)}</span>}
              {heldRef.current}
            </div>
          </>
        )}
      </div>
    );
  }

  if (!leaving) {
    heldRef.current = (
      <>
        <span
          key={`msg-${status}`}
          className={'vt-swap min-w-[52px] flex-1 overflow-hidden text-ellipsis whitespace-nowrap py-0.5 text-[12px] font-medium leading-normal ' + (status === 'error' ? 'text-danger' : 'text-hud-ink') + (processing ? ' vt-shimmer' : '')}
          title={shownMessage}
        >
          {shownMessage}
        </span>
        {(recording || processing) && (
          <span className="flex shrink-0 items-center gap-1.5 text-[11px] text-hud-2">
            <span className="tabular-nums">{recording ? elapsedLabel : procLabel}</span>
            {engineTag && !recording && (
              <>
                <span className="h-3 w-px shrink-0 bg-hud-line" aria-hidden="true" />
                <span className="max-w-[56px] truncate text-[10px]" title="Transcription engine">{engineTag}</span>
              </>
            )}
          </span>
        )}
        {actions(false) ?? <span className="w-1 shrink-0" />}
      </>
    );
  }
  return (
    <div className={`relative flex h-screen w-screen items-center gap-2 overflow-hidden bg-hud-solid px-2.5 text-hud-ink select-none ${frame}`}>
      {logo}
      {recording || falls ? <div className="vt-swap ml-0.5">{smallLook ?? levelBars}</div>
        : working ? mark(20, 'text-hud-ink')
        : <span key={`icon-${status}`} className="vt-pop shrink-0">{icon(false)}</span>}
      {heldRef.current}
    </div>
  );
}
