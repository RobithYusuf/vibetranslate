import { lazy, Suspense, useEffect, useRef, useState } from 'react';
import { emit, emitTo, listen } from '@tauri-apps/api/event';
import { invoke } from '@tauri-apps/api/core';
import { useAppStore } from './stores/appStore';
import { restWhenLeft } from '@/utils/clock';
import { useSettings } from './hooks/useSettings';
import { useScreenshotTranslate } from './hooks/useScreenshotTranslate';
import { ACCOUNT } from '@/services/account';
import { onTicketWanted, renewCompanion } from '@/services/companion';
import { sendCounts } from '@/services/counts';
import { copyHistory } from '@/services/historyCopy';
import { configureHistory } from './services/history';
import { pasteLast } from './services/pasteLast';
import { readSelected, stopReading } from './services/readAloud';
import { copyScreenText } from './services/screenText';
import { diag } from './services/diag';
import { useSubtitlesWork } from './services/subtitleSupport';
import { isMac, readsAloud, readsPictures } from './utils/helpers';
import { pressCompanion } from './services/companionPress';
import { useTranslation } from './hooks/useTranslation';
import { useVoiceInput } from './hooks/useVoiceInput';
import { useUpdater } from './hooks/useUpdater';
import { fontStackFor, scaleValueFor } from './utils/constants';
import { tellRoom } from './utils/room';
import { isSingleModifierTap } from './utils/mouseShortcut';
import { buildBindings, type BrainAction } from './utils/bindings';
import TranslationPopup from './components/TranslationPopup';
import LoadingOverlay from './components/LoadingOverlay';
import RecordingWindow from './components/RecordingWindow';
import { TranscriptOverlay } from '@/components/TranscriptOverlay';
const settingsCode = () => import('./components/Settings');
// Settings is loaded only by its own window: the brain and the overlays never parse it. (The
// overlays stay in the main bundle: they are sent their first event on a fixed delay.)
const Settings = lazy(() => settingsCode());
const UpdateModal = lazy(() => import('./components/UpdateModal'));
const SubtitleOverlay = lazy(() => import('./components/SubtitleOverlay'));
const OverlayEngine = lazy(() => import('./components/OverlayEngine'));
import { useApplyTheme } from './components/settings/theme';
import BootScreen, { firstOpen } from './components/BootScreen';

function App() {
  const { shortcut, popupShortcut, enhanceShortcut, appEnabled,
    voiceEnabled, voiceShortcut, voiceOriginalShortcut, uiFont, uiScale, recordingShortcut,
    voiceLiveMode, prefs, settingsLoaded, autoUpdateCheck, skippedUpdateVersion, uiLanguage } = useAppStore();
  const translateScreenshot = useScreenshotTranslate();
  const screenshotOn = readsPictures() && prefs.screenshotEnabled;
  const { translate, translatePopup, enhance } = useTranslation();
  const subtitles = useSubtitlesWork();
  const { voiceTranslate, voiceOriginal, voiceEdit, startVoice, stopVoice } = useVoiceInput();
  // The start screen lies over the page until that is drawn. The page is built while the logo
  // stands still, so that the work never shows as a stutter.
  const [intro] = useState(firstOpen);
  const [boot, setBoot] = useState<'on' | 'leaving' | 'gone'>('on');
  const [mayBuild, setMayBuild] = useState(!intro);
  const [drawn, setDrawn] = useState(false);
  const [slow, setSlow] = useState(false);

  // With live mode ON, the transcript window is built together with the voice overlay, when a
  // dictation starts (and closed with it after a few idle minutes): ahead of its first text,
  // which is what kept it from appearing as a blank white rectangle. Users who never enable
  // live dictation never pay for the window.
  useEffect(() => {
    if (!voiceLiveMode) return;
    void invoke('prepare_transcript_window').catch(() => {});
  }, [voiceLiveMode]);

  // Which page this is. The settings window has no hash. The brain (#/brain) is a hidden page
  // that runs what the shortcuts do; Rust registers the shortcuts, builds the brain on the first
  // press and closes it after a few idle minutes (brain.rs), so Settings is only a window.
  const hash = window.location.hash;
  const isBrain = hash === '#/brain';
  const isMainWindow = hash !== '#/popup' && hash !== '#/loading' && hash !== '#/recording' && hash !== '#/transcript' && hash !== '#/subtitles' && hash !== '#/overlay' && !isBrain;

  // In-app auto-update (main window only): auto-checks then shows a confirm modal.
  const updater = useUpdater(isMainWindow);

  useEffect(() => {
    if (!isMainWindow) return;
    void settingsCode(); // fetch it now, it is needed in a second
    const timer = setTimeout(() => setSlow(true), 350);
    return () => clearTimeout(timer);
  }, [isMainWindow]);
  useEffect(() => { if (drawn && !intro && !slow) setBoot('gone'); }, [drawn, intro, slow]);

  useSettings();
  // Nothing moves in the settings while nobody touches them: it used a third of a processor for nobody.
  useEffect(() => {
    const isPopup = hash === '#/popup';
    if (!isMainWindow && !isPopup) return;
    return restWhenLeft((rests) => { document.documentElement.classList.toggle(isPopup ? 'vt-read' : 'vt-away', rests); }, isPopup);
  }, [isMainWindow, hash]);
  // Light/dark tokens for every window (settings, popup, overlays) from one stored choice.
  useApplyTheme();

  // The brain runs each press Rust reports. A ref keeps the handler on the latest settings
  // without re-subscribing.
  const actionRef = useRef<(a: BrainAction) => void>(() => {});
  actionRef.current = ({ action, pressed, practice }: BrainAction) => {
    const s = useAppStore.getState();
    // Somebody tries it in Settings: that works too while the shortcuts are switched off.
    const tried = practice !== undefined;
    if (!s.appEnabled && !tried) return;
    const voiceKey = action === 'voice' ? s.voiceShortcut : s.voiceOriginalShortcut;
    // Hold-to-talk records while the shortcut is held. A modifier pressed once fires as it is
    // let go: nothing to hold, so it toggles even with hold-to-talk on.
    const hold = s.voiceHoldToTalk && !isSingleModifierTap(voiceKey);
    if (!pressed) {
      if (action === 'companion') void emitTo('recording', 'companion-press', { down: false }).catch(() => {});
      if ((action === 'voice' || action === 'voiceOriginal') && s.voiceEnabled && hold) stopVoice();
      return;
    }
    if (action.startsWith('voice')) void stopReading(); // it would be heard as what is said
    switch (action) {
      case 'translate': void translate(); break;
      case 'popup': void translatePopup(); break;
      case 'enhance': void enhance(); break;
      case 'voice':
        if (s.voiceEnabled) { if (hold && !tried) void startVoice('translate'); else void voiceTranslate(practice); }
        break;
      case 'voiceOriginal':
        if (s.voiceEnabled) { if (hold && !tried) void startVoice('original'); else void voiceOriginal(practice); }
        break;
      // Always press to start, press to finish: the text is copied first, so there is no moment
      // at which holding the key could mean "I am speaking".
      case 'companion': void pressCompanion(practice); break;
      case 'pasteLast': void pasteLast(); break;
      case 'readAloud': void readSelected(); break;
      case 'screenText': if (readsPictures()) void copyScreenText(); break;
      case 'voiceEdit':
        if (s.voiceEnabled) void voiceEdit(practice);
        break;
      case 'screenshot':
        if (readsPictures() && s.prefs.screenshotEnabled) void translateScreenshot(s.prefs.screenshotOnePress ? 'window' : 'region');
        break;
      case 'screenshotRegion':
        if (readsPictures() && s.prefs.screenshotEnabled) void translateScreenshot('region');
        break;
    }
  };
  useEffect(() => {
    if (!isBrain || !settingsLoaded) return;
    let gone = false;
    const un = listen<BrainAction>('brain-action', (e) => actionRef.current(e.payload));
    // Rust holds the presses made while this page was loading until it hears this.
    void un.then(() => { if (!gone) void emit('brain-ready'); });
    return () => { gone = true; un.then((f) => f()); };
  }, [isBrain, settingsLoaded]);

  // A brain page too busy to run a press logs it (with Rust's "main thread busy", this tells
  // which side holds a slow overlay up). A hidden page's timers run about once a second, so
  // ~750 ms of lag is normal here: only a stall past 2 s is logged.
  useEffect(() => {
    if (!isBrain) return;
    let last = performance.now();
    let lastLog = 0;
    const id = setInterval(() => {
      const now = performance.now();
      const lag = now - last - 250;
      last = now;
      if (lag >= 2000 && now - lastLog > 5000) { lastLog = now; diag('app', `brain page busy ${Math.round(lag)}ms`); }
    }, 250);
    return () => clearInterval(id);
  }, [isBrain]);

  // Tell Rust which shortcuts to register (and which mouse buttons the native hook swallows),
  // plus the tray menu's labels. Rust keeps them for the next launch. Never before the saved
  // settings are in: the defaults would replace the user's shortcuts.
  useEffect(() => {
    if (!(isMainWindow || isBrain) || !settingsLoaded) return;
    const bindings = buildBindings({
      appEnabled, shortcut, popupShortcut, enhanceShortcut,
      voiceEnabled, voiceShortcut, voiceOriginalShortcut, voiceEditShortcut: prefs.voiceEditShortcut, companionShortcut: isMac() && prefs.companionOn ? prefs.companionShortcut : '', pasteLastShortcut: prefs.pasteLastShortcut, screenshotOn,
      subtitlesShortcut: subtitles ? prefs.subtitlesShortcut : '', readAloudShortcut: readsAloud() ? prefs.readAloudShortcut : '', screenTextShortcut: readsPictures() ? prefs.screenTextShortcut : '',
      screenshotShortcut: prefs.screenshotShortcut, screenshotOnePress: prefs.screenshotOnePress,
      uiLanguage, autoUpdateCheck, skippedUpdateVersion, quietApps: prefs.quietApps.map((a) => a.id), counts: prefs.counts === 'yes',
    });
    void invoke('set_bindings', { bindings }).catch(() => {});
  }, [isMainWindow, isBrain, settingsLoaded, prefs.counts, appEnabled, shortcut, popupShortcut, enhanceShortcut, voiceEnabled, voiceShortcut, voiceOriginalShortcut, screenshotOn, prefs.screenshotShortcut, prefs.screenshotOnePress, prefs.voiceEditShortcut, prefs.companionOn, prefs.companionShortcut, prefs.pasteLastShortcut, prefs.subtitlesShortcut, subtitles, prefs.readAloudShortcut, prefs.screenTextShortcut, prefs.quietApps, autoUpdateCheck, skippedUpdateVersion, uiLanguage]);

  // How often each feature was used, once a day is over (only after a yes).
  useEffect(() => {
    if (!(isMainWindow || isBrain) || prefs.counts !== 'yes') return;
    const first = setTimeout(() => void sendCounts(), 20_000), again = setInterval(() => void sendCounts(), 3_600_000);
    return () => { clearTimeout(first); clearInterval(again); };
  }, [isMainWindow, isBrain, prefs.counts]);

  // The copy of the history on the website, for who switched it on: a moment after something changed, and once an hour what was missed.
  useEffect(() => {
    if (!(isMainWindow || isBrain)) return;
    let soon = 0;
    const later = (ms: number) => { clearTimeout(soon); soon = window.setTimeout(() => void copyHistory(), ms); };
    const heard = listen('history-changed', () => later(15_000)), timer = setInterval(() => void copyHistory(), 3_600_000);
    later(40_000);
    return () => { clearTimeout(soon); clearInterval(timer); void heard.then((stop) => stop()); };
  }, [isMainWindow, isBrain]);

  // The companion program belongs to the app and is never asked about: what an update left open is made up for here, and once an hour it is
  // asked whether it may still be used. In the hidden page too: whoever only presses its key never opens the settings.
  useEffect(() => {
    if (!(isMainWindow || isBrain) || !settingsLoaded || !isMac()) return;
    const ask = () => { void renewCompanion(); };
    const first = setTimeout(ask, 20_000), timer = setInterval(ask, 3_600_000);
    // Bought or signed in just now.
    window.addEventListener(ACCOUNT, ask);
    // The settings listen for it themselves.
    const deaf = isBrain && prefs.companionOn ? onTicketWanted() : () => {};
    return () => { clearTimeout(first); clearInterval(timer); window.removeEventListener(ACCOUNT, ask); deaf(); };
  }, [isMainWindow, isBrain, settingsLoaded, prefs.companionOn]);

  // How loud the app's sounds are. Rust plays them for every window, so it keeps the number.
  useEffect(() => {
    if (!(isMainWindow || isBrain) || !settingsLoaded) return;
    void invoke('set_sound_volume', { percent: prefs.soundVolume }).catch(() => {});
  }, [isMainWindow, isBrain, settingsLoaded, prefs.soundVolume]);

  // While Settings records a shortcut, no mouse button is swallowed, so the press reaches the
  // recorder instead of firing its action.
  useEffect(() => {
    if (!isMainWindow) return;
    void invoke('suspend_mouse_bindings', { suspended: recordingShortcut }).catch(() => {});
  }, [isMainWindow, recordingShortcut]);

  // The recording flag lives in the brain; Settings mirrors it for its status bar and for the
  // Enter/Esc forwarding below.
  const isRecordingVoice = useAppStore((s) => s.isRecording);
  const setIsRecording = useAppStore((s) => s.setIsRecording);
  useEffect(() => {
    if (!isBrain) return;
    void emit('voice-recording-state', isRecordingVoice);
  }, [isBrain, isRecordingVoice]);
  useEffect(() => {
    if (!isMainWindow) return;
    const un = listen<boolean>('voice-recording-state', (e) => setIsRecording(e.payload));
    return () => { un.then((f) => f()); };
  }, [isMainWindow, setIsRecording]);

  // While a voice recording is active, forward Enter/Esc to the overlay from THIS window too.
  // The overlay is focused on show, but activation can race and land key status on the settings
  // window instead — without this, Enter (finish) / Esc (cancel) would silently do nothing.
  useEffect(() => {
    if (!isMainWindow || !isRecordingVoice) return;
    const onKey = (e: KeyboardEvent) => {
      // Don't hijack Enter while the user is typing in a field (Esc is fine to forward).
      const el = e.target as HTMLElement | null;
      const typing = !!el && (el.tagName === 'INPUT' || el.tagName === 'TEXTAREA' || el.isContentEditable);
      if (e.key === 'Enter' && !typing) { e.preventDefault(); void emitTo('recording', 'voice-stop'); }
      else if (e.key === 'Escape') { e.preventDefault(); void emitTo('recording', 'voice-cancel'); }
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [isMainWindow, isRecordingVoice]);

  // Record which microphone the overlay ACTUALLY captured from (shown under the mic picker
  // in Settings, so "System default" is never a mystery). Rust remembers the last one for a
  // Settings window opened after the dictation.
  const setLastMicUsed = useAppStore((s) => s.setLastMicUsed);
  useEffect(() => {
    if (!isMainWindow) return;
    void invoke<string>('last_mic_used').then((m) => { if (m) setLastMicUsed(m); }).catch(() => {});
    const un = listen<string>('voice-mic-used', (e) => setLastMicUsed(e.payload || ''));
    return () => { un.then((f) => f()); };
  }, [isMainWindow, setLastMicUsed]);

  // The native mouse hook fails to start until Accessibility is granted. restart_mouse_hook is a
  // no-op once it's running, so calling it on mount + whenever the window regains focus lets the
  // hook come alive right after the user grants permission — without needing to relaunch the app.
  useEffect(() => {
    if (!isMainWindow) return;
    const retry = () => { void invoke('restart_mouse_hook').catch(() => {}); };
    retry();
    window.addEventListener('focus', retry);
    return () => window.removeEventListener('focus', retry);
  }, [isMainWindow]);

  // History is recorded natively (any window can add to it): tell it the switch and retention.
  useEffect(() => {
    if (!(isMainWindow || isBrain)) return;
    void configureHistory(prefs.historyEnabled, prefs.historyDays, prefs.historySubtitles).catch(() => {});
  }, [isMainWindow, isBrain, prefs.historyEnabled, prefs.historyDays, prefs.historySubtitles]);

  // Appearance: apply the selected font app-wide (every window) via the --app-font
  // CSS variable, and the UI zoom only in the main settings window (so floating
  // overlays/popups keep their fixed size).
  useEffect(() => {
    document.documentElement.style.setProperty('--app-font', fontStackFor(uiFont));
  }, [uiFont]);
  useEffect(() => {
    if (!isMainWindow) return;
    (document.body.style as CSSStyleDeclaration & { zoom?: string }).zoom = String(scaleValueFor(uiScale));
    tellRoom();
    window.addEventListener('resize', tellRoom);
    return () => window.removeEventListener('resize', tellRoom);
  }, [uiScale, isMainWindow]);

  // Note: the entire voice lifecycle (capture/transcribe/translate/paste + the ✗/✓
  // buttons + Esc/Enter keys) now lives in the always-visible recording overlay
  // window (so it isn't suspended when the main window is hidden in the tray). The
  // main window only triggers it (voiceTranslate/voiceOriginal) and shows/hides the
  // overlay; see useVoiceInput.ts for the cross-window event protocol.

  // Get cancel function from store
  const cancelTranslation = useAppStore((state) => state.cancelTranslation);

  useEffect(() => {
    const unlistenSettings = listen('menu:settings', async () => {
      await invoke('show_settings_window');
    });

    const unlistenTray = listen('tray:click', async () => {
      await invoke('show_settings_window');
    });

    // Listen for cancel event from loading overlay
    const unlistenCancel = listen('translation-cancel', () => {
      console.log('[App] Cancel event received');
      cancelTranslation();
    });

    return () => {
      unlistenSettings.then((fn) => fn());
      unlistenTray.then((fn) => fn());
      unlistenCancel.then((fn) => fn());
    };
  }, [cancelTranslation]);

  // Route to different components based on window hash
  // (hash is already defined above for isMainWindow check)
  if (isBrain) {
    return null;
  }

  if (hash === '#/popup') {
    return <TranslationPopup />;
  }

  if (hash === '#/loading') {
    return <LoadingOverlay />;
  }

  if (hash === '#/transcript') {
    return <TranscriptOverlay />;
  }

  if (hash === '#/recording') {
    return <RecordingWindow />;
  }

  if (hash === '#/overlay') {
    return settingsLoaded ? <Suspense fallback={null}><OverlayEngine /></Suspense> : null;
  }

  if (hash === '#/subtitles') {
    return <Suspense fallback={null}><SubtitleOverlay /></Suspense>;
  }

  const page = !mayBuild ? null : (
    <Suspense fallback={null}>
      <Drawn onDrawn={setDrawn} />
      <Settings onCheckForUpdates={updater.checkNow} update={{ waiting: updater.waiting, checkedAt: updater.checkedAt, failed: updater.error !== null, show: updater.show }} />
      <UpdateModal
        phase={updater.phase}
        info={updater.info}
        progress={updater.progress}
        stalled={updater.stalled}
        error={updater.error}
        onInstall={updater.install}
        onDismiss={updater.dismiss}
        onRetry={updater.checkNow}
        onSkip={updater.skip}
      />
    </Suspense>
  );
  return (
    <>
      <div className={`h-full ${boot === 'leaving' ? 'vt-uncover' : ''}`}>{page}</div>
      {/* A later window opens at once; the logo only shows if that takes long enough to notice. */}
      {boot !== 'gone' && (intro || slow) && (
        <BootScreen intro={intro} ready={drawn} onStill={() => setMayBuild(true)} onLeave={() => setBoot('leaving')} onGone={() => setBoot('gone')} />
      )}
    </>
  );
}

/** Says when what it stands next to (inside the same Suspense) is on the screen. */
function Drawn({ onDrawn }: { onDrawn: (drawn: boolean) => void }) {
  useEffect(() => {
    let frame = requestAnimationFrame(() => { frame = requestAnimationFrame(() => onDrawn(true)); });
    return () => cancelAnimationFrame(frame);
  }, [onDrawn]);
  return null;
}

export default App;
