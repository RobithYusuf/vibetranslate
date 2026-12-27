import { useState, useEffect, useLayoutEffect, useRef, useCallback, useMemo } from 'react';
import { warmLive, releaseLive } from '@/services/sttStream';
import { INSTANT_ENGINE } from '@/services/onThisComputer';
import { currentModel } from '@/utils/currentModels';
import { modelName } from '@/utils/made';
import ShortcutStage from './ShortcutStage';
import { AUTO_LIVE, LIVE_MODELS, liveModelOf, suggestedLiveModel, type LiveModel } from '@/utils/liveModels';
import { FOLLOWING_KEY, readFollowing, saveFollowing, type Followed } from '@/utils/followLanguage';
import { fetchQuietly } from '@/services/spokenLanguage';
import {
  KeyRound, Keyboard, ScrollText, Copy, Loader2, CheckCircle2, XCircle, BookOpen, MessageSquare, AlertTriangle, Mic,
  Palette, ChevronRight, RefreshCw, X, HardDrive, Cloud, Download, SlidersHorizontal,
  Languages, Check, Circle, MoreHorizontal, Hand, Eye, EyeOff, Pencil, Pointer, Crop, AppWindow, Monitor, Sun, Moon, Mouse, Send, FolderOpen,
  History as HistoryIcon, FileText, SquareTerminal, Globe, House, Info, ExternalLink, Power, TextCursorInput, Ear,
} from 'lucide-react';
import type { LucideIcon } from 'lucide-react';
import { useAppStore } from '@/stores/appStore';
import { useSettings } from '@/hooks/useSettings';
import { useServerNotice } from '@/hooks/useServerNotice';
import { useServerModels } from '@/hooks/useServerModels';
import toast from 'react-hot-toast';
import { MAX_TRANSLATE_CHARS, AI_PROVIDERS, FONT_OPTIONS, scaleValueFor } from '@/utils/constants';
import { CHANGELOG } from '@/utils/changelog';
import { AIProvider } from '@/types';
import { invoke } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';
import { getVersion } from '@tauri-apps/api/app';
import { getCurrentWindow } from '@tauri-apps/api/window';
import { enable as enableAutostart, disable as disableAutostart, isEnabled as isAutostartEnabled } from '@tauri-apps/plugin-autostart';
import { translateText, fetchModels } from '@/services/openai';
import { engineInUse } from '@/services/engine';
import { failureNote } from '@/utils/failure';
import APP_CONFIG from '@/config';
import { knownBoost } from '@/services/micMemory';
import { readPlace, savePlace } from '@/services/popupPlace';
import { diag, diagReport, diagClear, diagOpenFolder } from '@/services/diag';
import { getDeviceId } from '@/utils/deviceId';
import Toggle from './Toggle';
import FilesTab from './settings/FilesTab';
import HomeTab from './settings/HomeTab';
import QuickTexts from './settings/QuickTexts';
import { LanguagePair } from './settings/Languages';
import PageGuard from './PageGuard';
import TutorialTab from './TutorialTab';
import Select from './Select';
import { Welcome } from './Welcome';
import LookPicker from './settings/LookPicker';
import MascotCard from './settings/MascotCard';
import Notices from './settings/Notices';
import { savedNotice, snapshot, type Snapshot } from '@/utils/savedNotice';
import TextSize from './settings/TextSize';
import SilencePause from './settings/SilencePause';
import SkinPicker, { PopupSkinRow } from '@/skins/SkinPicker';
import { SkinCorner, SkinHat } from '@/skins/SkinParts';
import MicBoost from './settings/MicBoost';
import MicCheck from './settings/MicCheck';
import SoundPicker from './settings/SoundPicker';
import SoundVolume from './settings/SoundVolume';
import HistoryTab from './settings/HistoryTab';
import FreeAllowance from './settings/FreeAllowance';
import QuietApps from './settings/QuietApps';
import SettingsFile from './settings/SettingsFile';
import {
  Section, Group, Row, PageHeader, Badge, Banner, Segmented, Keys, shortcutKeys,
  btnPrimary, btnSecondary, btnLink, btnGhost, fieldClass, type Tint, type Tone,
} from './settings/ui';
import { useThemePref, type ThemePref } from './settings/theme';
import { useI18n, UI_LANGUAGES, Language } from '@/i18n';
import type { TranslationKey } from '@/i18n';
import { useSubtitlesWork } from '@/services/subtitleSupport';
import { isLinux, languageName, readsAloud, readsPictures } from '@/utils/helpers';
import { formatModifierTap, sideModifierFromCode, withShift } from '@/utils/mouseShortcut';
import logo from '@/assets/logo.png';
import logoMark from '@/assets/logo-mark.png';


/** The shortcuts that can be recorded. The later ones live in the preferences, under `<kind>Shortcut`. */
const PREF_SHORTCUTS = ['voiceEdit', 'pasteLast', 'subtitles', 'readAloud', 'screenText', 'screenshot'] as const;
type PrefShortcut = (typeof PREF_SHORTCUTS)[number];
const isPrefShortcut = (k: string): k is PrefShortcut => (PREF_SHORTCUTS as readonly string[]).includes(k);
type RecKind = 'translate' | 'popup' | 'enhance' | 'voice' | 'voiceOriginal' | PrefShortcut;

type TabType = 'home' | 'files' | 'general' | 'translate' | 'voice' | 'shortcuts' | 'history' | 'appearance' | 'tutorial' | 'about';

// Session cache of live-fetched models, keyed by provider+baseURL+key-prefix, so
// switching providers/tabs doesn't re-hit the /models endpoint every time.
const MODEL_CACHE = new Map<string, string[]>();

interface SettingsProps {
  // Triggers the app-wide updater check (shows the update modal if one is found).
  // Returns true if an update is available. Wired from App's useUpdater.
  onCheckForUpdates?: () => Promise<boolean>;
  /** A version that was put off with "Later", when it was last looked for, and whether that worked. */
  update?: { waiting: string | null; checkedAt: number | null; failed: boolean; show: () => void };
}

/** A change this long after the last press is not the user's (saving waits half a second itself). */
const HAND_MS = 4000;

export default function Settings({ onCheckForUpdates, update }: SettingsProps = {}) {
  const {
    appEnabled,
    settingsLoaded,
    uiLanguage,
    apiKeys,
    provider,
    model,
    customBaseURL,
    customModel,
    shortcut,
    sourceLang,
    targetLang,
    autoStart,
    enhanceShortcut,
    prefs,
    setPref,
    popupShortcut,
    voiceEnabled,
    voiceShortcut,
    voiceOriginalShortcut,
    voiceHoldToTalk,
    voiceAutoStop,
    voiceMaxMinutes,
    voiceSilenceSec,
    micDeviceId,
    lastMicUsed,
    voiceCorrections,
    voicePopupPosition,
    voiceSoundEnabled,
    micAutoGain,
    uiFont,
    uiScale,
    soundEnabled,
    loadingEnabled,
    autoUpdateCheck,
    setAutoUpdateCheck,
    setUiFont,
    setUiScale,
    setAppEnabled,
    setUiLanguage,
    setApiKey,
    setProvider,
    setModel,
    setCustomBaseURL,
    setCustomModel,
    setShortcut,
    setAutoStart,
    setEnhanceShortcut,
    setPopupShortcut,
    setVoiceEnabled,
    setVoiceAutoStop,
    setVoiceHoldToTalk,
    setVoicePopupPosition,
    setVoiceSoundEnabled,
    setMicAutoGain,
    voiceSttEngine,
    setVoiceSttEngine,
    setApiKeyFor,
    voiceCleanup,
    voiceLiveMode,
    setVoiceLiveMode,
    setVoiceCleanup,
    setVoiceMaxMinutes,
    setVoiceSilenceSec,
    setMicDeviceId,
    setVoiceCorrections,
    setVoiceShortcut,
    setVoiceOriginalShortcut,
    setSoundEnabled,
    setLoadingEnabled,
    setRecordingShortcut,
  } = useAppStore();
  
  const { t } = useI18n();
  const subtitles = useSubtitlesWork();
  
  const apiKey = apiKeys[provider];

  const { save } = useSettings();
  const notice = useServerNotice();
  const { serverModels, defaultModel: serverDefaultModel, serverAvailable } = useServerModels();

  // Models fetched live from the provider's /models endpoint (no hardcoding).
  const [fetchedModels, setFetchedModels] = useState<string[]>([]);
  const [modelsLoading, setModelsLoading] = useState(false);
  const modelsTimeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  // Get available models for selected provider (prefer live-fetched list)
  // Offline TEXT translation needs a helper binary + a 615MB model that the app cannot
  // install yet (no downloader is wired up). Offering the option regardless meant picking
  // it always failed — so it is only listed once mt_model_status() confirms it is usable.
  const [mtReady, setMtReady] = useState(false);
  useEffect(() => {
    void invoke<boolean>('mt_model_status').then(setMtReady).catch(() => setMtReady(false));
  }, []);

  const availableModels = useMemo(() => {
    if (provider === 'server' && serverAvailable && serverModels.length > 0) {
      return [
        ...serverModels.map(m => ({ id: m.id, name: m.name, free: true, isServer: true })),
        // Offline MT (OPUS-MT id<->en via CTranslate2) — lives in the model list so the
        // choice is one mental model: "which brain translates my text".
        ...(mtReady
          ? [{ id: 'offline-nllb', name: 'Offline — NLLB', free: true, isServer: true }]
          : []),
      ];
    }
    // "Auto" lets the app pick the provider's recommended model automatically.
    const auto = { id: 'auto', name: t('modelAuto'), free: false, isServer: false };
    if (provider !== 'server' && fetchedModels.length > 0) {
      // Without the ones that are about to go; the one that is chosen stands there whatever becomes of it.
      const ids = fetchedModels.filter((id) => currentModel(provider, id) === id);
      if (model && model !== 'auto' && model !== 'offline-nllb' && !ids.includes(model)) ids.unshift(model);
      return [auto, ...ids.map(id => ({ id, name: modelName(id), free: false, isServer: false }))];
    }
    if (provider !== 'server' && provider !== 'custom') {
      return [auto, ...AI_PROVIDERS[provider].models.map(m => ({ ...m, isServer: false }))];
    }
    return AI_PROVIDERS[provider].models.map(m => ({ ...m, isServer: false }));
  }, [provider, serverAvailable, serverModels, fetchedModels, mtReady, model, t]);
  
  // Filter providers - only show 'server' if serverAvailable
  const availableProviders = useMemo(() => {
    return (Object.keys(AI_PROVIDERS) as AIProvider[]).filter(p => {
      if (p === 'server') return serverAvailable;
      return true;
    });
  }, [serverAvailable]);

  const [typingURL, setTypingURL] = useState(false);

  // Fetch the live model list from the provider's /models endpoint (debounced).
  // Works for OpenAI/Groq/Gemini/OpenRouter and any custom base URL — no hardcoding.
  useEffect(() => {
    if (provider === 'server') { setFetchedModels([]); setModelsLoading(false); return; }
    if (provider === 'custom' && typingURL) return; // half an address can be somebody else's, and gets the key
    const baseURL = provider === 'custom' ? customBaseURL : AI_PROVIDERS[provider].baseURL;
    const key = apiKeys[provider] || '';
    if (!baseURL || (!key && provider !== 'openrouter')) { setFetchedModels([]); setModelsLoading(false); return; }

    // Cache hit -> show instantly, no network call.
    const cacheKey = `${provider}|${baseURL}|${key.slice(0, 10)}`;
    const cached = MODEL_CACHE.get(cacheKey);
    if (cached) { setFetchedModels(cached); setModelsLoading(false); return; }

    setFetchedModels([]);
    if (modelsTimeoutRef.current) clearTimeout(modelsTimeoutRef.current);
    setModelsLoading(true);
    modelsTimeoutRef.current = setTimeout(async () => {
      const ids = await fetchModels(baseURL, key);
      setModelsLoading(false);
      if (ids && ids.length) { MODEL_CACHE.set(cacheKey, ids); setFetchedModels(ids); }
    }, 600);
    return () => { if (modelsTimeoutRef.current) clearTimeout(modelsTimeoutRef.current); };
  }, [provider, customBaseURL, apiKeys, typingURL]);

  // Auto-select server default model when switching to server provider
  useEffect(() => {
    if (provider === 'server' && serverAvailable && serverDefaultModel) {
      // 'offline-nllb' is a valid client-side choice that is never in the server's list
      const modelExists = model === 'offline-nllb' || serverModels.some(m => m.id === model);
      if (!modelExists || !model) {
        console.log('[Settings] Auto-selecting server default model:', serverDefaultModel);
        setModel(serverDefaultModel);
      }
    }
  }, [provider, serverAvailable, serverDefaultModel, serverModels, model, setModel]);
  const [activeTab, setActiveTab] = useState<TabType>('home');
  const [filesOpened, setFilesOpened] = useState(false);
  useEffect(() => { if (activeTab === 'files') setFilesOpened(true); }, [activeTab]);
  const panelScrollRef = useRef<HTMLDivElement>(null);
  const [showApiKey, setShowApiKey] = useState(false);
  const [logs, setLogs] = useState<string[]>([]);
  const [isRecording, setIsRecording] = useState<RecKind | null>(null);
  const [savedShortcut, setSavedShortcut] = useState<{ which: string; shortcut: string } | null>(null);

  // Microphone list for the voice-input device picker. Labels only appear once the app has mic
  // permission (a granted recording session); before that we fall back to a generic name.
  const [micList, setMicList] = useState<{ id: string; label: string }[]>([]);
  useEffect(() => {
    let cancelled = false;
    const refresh = async () => {
      try {
        const devices = await navigator.mediaDevices.enumerateDevices();
        if (cancelled) return;
        setMicList(
          devices
            .filter((d) => d.kind === 'audioinput')
            .map((d, i) => ({ id: d.deviceId, label: d.label || `Microphone ${i + 1}` }))
            .filter((d) => d.id && d.id !== 'default')
        );
      } catch { /* enumeration unavailable */ }
    };
    void refresh();
    navigator.mediaDevices?.addEventListener?.('devicechange', refresh);
    return () => {
      cancelled = true;
      navigator.mediaDevices?.removeEventListener?.('devicechange', refresh);
    };
  }, []);

  // The same microphones as the app itself sees them (native_audio.rs): real names without any
  // permission, and which one the system records from by default. Polled while Settings is on
  // screen, because plugging a USB mic in fires no event the app can hear.
  const [nativeMics, setNativeMics] = useState<{ name: string; builtIn: boolean; isDefault: boolean; virtualInput: boolean }[]>([]);
  useEffect(() => {
    let cancelled = false;
    const refresh = () => {
      if (document.visibilityState !== 'visible') return;
      void invoke<typeof nativeMics>('native_audio_devices')
        .then((list) => {
          if (cancelled) return;
          setNativeMics((old) => (JSON.stringify(old) === JSON.stringify(list) ? old : list));
        })
        .catch(() => { /* older build or no audio host */ });
    };
    refresh();
    const timer = window.setInterval(refresh, 3000);
    document.addEventListener('visibilitychange', refresh);
    return () => {
      cancelled = true;
      window.clearInterval(timer);
      document.removeEventListener('visibilitychange', refresh);
    };
  }, []);
  const defaultMicName = nativeMics.find((m) => m.isDefault)?.name ?? '';
  // The one a dictation records from. (With a loopback device as the system's, another is taken.)
  const micInUse = prefs.micDeviceName || (nativeMics.find((m) => m.isDefault)?.virtualInput ? lastMicUsed : defaultMicName) || lastMicUsed || '';
  // The recording popup writes down what a microphone needs and where it was dragged to.
  const [, setLooks] = useState(0);
  const lookAgain = useCallback(() => setLooks((n) => n + 1), []);
  useEffect(() => {
    window.addEventListener('focus', lookAgain);
    window.addEventListener('storage', lookAgain);
    return () => {
      window.removeEventListener('focus', lookAgain);
      window.removeEventListener('storage', lookAgain);
    };
  }, [lookAgain]);

  // Choose a microphone by name (the native engine's key), keeping the web engine's id in step
  // when the web view knows that device, so switching engines keeps the same microphone.
  const chooseMicByName = useCallback((name: string) => {
    setPref('micDeviceName', name);
    setMicDeviceId(name ? micList.find((m) => m.label === name)?.id ?? '' : '');
  }, [micList, setMicDeviceId, setPref]);

  // A microphone chosen before 1.0.79 was saved by the web view's id only: carry it over to the
  // name the native engine selects by.
  useEffect(() => {
    if (!micDeviceId || prefs.micDeviceName) return;
    const label = micList.find((m) => m.id === micDeviceId)?.label;
    if (label && !/^Microphone \d+$/.test(label)) setPref('micDeviceName', label);
  }, [micDeviceId, micList, prefs.micDeviceName, setPref]);

  // Voice-correction draft row (added to the dictionary on +).
  const [corrFrom, setCorrFrom] = useState('');
  const [dictQuery, setDictQuery] = useState('');
  // Offline STT models: curated registry (id -> download size label), install status per
  // model, and live download progress (events from download_stt_model).
  const LOCAL_STT_MODELS: Record<string, { size: string }> = {
    'omnilingual-300m': { size: '348 MB' },
    'whisper-turbo': { size: '987 MB' },
    'parakeet-v3': { size: '640 MB' },
    // The live-dictation models. Listed here so they share the status check and the download
    // progress plumbing; they are not offered in the one-shot engine dropdown because they are
    // streaming models driven by the live path, not by transcribe_local.
    ...Object.fromEntries(LIVE_MODELS.map(({ id, size }) => [id, { size }])),
  };
  // Live macOS permission state. Polled rather than read once: the user grants permission in
  // System Settings — another app — so there is no event to listen for, and a card that
  // still says "not granted" after they just granted it is worse than no card.
  const [perms, setPerms] = useState<{ accessibility: boolean; microphone: string } | null>(null);
  // Shortcuts the system refused, and Wayland, where none of them reach other apps.
  const [problems, setProblems] = useState<{ taken: string[]; wayland: boolean }>({ taken: [], wayland: false });
  useEffect(() => {
    const read = () => {
      void invoke<{ taken: string[]; wayland: boolean }>('shortcut_problems').then(setProblems).catch(() => { /* a browser preview */ });
    };
    read();
    const un = listen('shortcut-problems', read);
    return () => { void un.then((f) => f()); };
  }, []);
  // The popup can be a notch here (macOS and Windows): offer that position.
  const [notchAvailable, setNotchAvailable] = useState(false);
  useEffect(() => {
    void invoke<boolean>('notch_available').then(setNotchAvailable).catch(() => { /* no notch here */ });
  }, []);
  useEffect(() => {
    if (navigator.platform.toUpperCase().indexOf('MAC') < 0) return;
    let lastAx: boolean | null = null;
    let lastMic: string | null = null;
    const read = () => {
      void invoke<{ accessibility: boolean; microphone: string }>('permission_status')
        .then((p) => {
          // Store the new object only when something changed, so an unchanged tick does not
          // re-render this whole page every 1.5s.
          setPerms((prev) => (prev && prev.accessibility === p.accessibility && prev.microphone === p.microphone ? prev : p));
          // Granted just now: bring the mouse-shortcut hook up without waiting for a relaunch.
          if (lastAx === false && p.accessibility) void invoke('restart_mouse_hook').catch(() => {});
          if (lastAx !== p.accessibility || lastMic !== p.microphone) {
            diag('perm', `accessibility=${p.accessibility ? 'granted' : 'missing'} mic=${p.microphone}`);
          }
          lastAx = p.accessibility;
          lastMic = p.microphone;
        })
        .catch(() => {});
    };
    read();
    // Polled, but only while this window is actually on screen. Focus alone was not enough:
    // with System Settings open NEXT to this window, flipping the toggle there never focuses
    // us, so the card kept saying "Not granted" until the window was closed and reopened.
    // Closing only hides the window (see the CloseRequested handler in main.rs) and the
    // component never unmounts, so each tick first asks whether the window is visible and
    // not minimised; a hidden Settings window costs one cheap IPC call per tick, not a
    // permission query.
    const win = getCurrentWindow();
    const tick = async () => {
      try {
        if (!(await win.isVisible()) || (await win.isMinimized())) return;
      } catch { /* fall through: better a read than a stale card */ }
      read();
    };
    const timer = setInterval(() => { void tick(); }, 1500);
    const onWake = () => { if (document.visibilityState === 'visible') read(); };
    window.addEventListener('focus', onWake);
    document.addEventListener('visibilitychange', onWake);
    return () => {
      clearInterval(timer);
      window.removeEventListener('focus', onWake);
      document.removeEventListener('visibilitychange', onWake);
    };
  }, []);

  const [sttReady, setSttReady] = useState<Record<string, boolean>>({});
  // Keyed by model id: two download UIs render from this (the engine card and the live
  // dictation row), and a single shared value made each show the OTHER's progress.
  const [sttDl, setSttDl] = useState<Record<string, { received: number; total: number }>>({});
  useEffect(() => {
    for (const id of Object.keys(LOCAL_STT_MODELS)) {
      void invoke<boolean>('stt_model_status', { modelId: id })
        .then((ok) => setSttReady((r) => ({ ...r, [id]: ok })))
        .catch(() => setSttReady((r) => ({ ...r, [id]: false })));
    }
    const un = listen<{ model: string; received: number; total: number; done: boolean }>('stt-download-progress', (e) => {
      if (e.payload.done) {
        setSttDl((d) => { const n = { ...d }; delete n[e.payload.model]; return n; });
        void invoke<boolean>('stt_model_status', { modelId: e.payload.model })
          .then((ok) => setSttReady((r) => ({ ...r, [e.payload.model]: ok })))
          .catch(() => {});
      } else {
        setSttDl((d) => ({ ...d, [e.payload.model]: { received: e.payload.received, total: e.payload.total } }));
      }
    });
    return () => { un.then((f) => f()); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  const [corrTo, setCorrTo] = useState('');
  const [dictOpen, setDictOpen] = useState(false);
  const [recordedKeys, setRecordedKeys] = useState<string[]>([]);
  const [saveStatus, setSaveStatus] = useState<'idle' | 'saving' | 'saved'>('idle');
  const [activeMenu, setActiveMenu] = useState<string | null>(null);
  // Console/log panel hidden by default; toggle via the View → Console menu.
  const [showConsole, setShowConsole] = useState(false);
  const [showChangelog, setShowChangelog] = useState(false);
  const [checkingUpdate, setCheckingUpdate] = useState(false);

  // Manual "Check for updates": runs the app-wide updater check. If an update is found,
  // App's UpdateModal shows it; otherwise we tell the user they're up to date.
  const updateFailedRef = useRef(false);
  updateFailedRef.current = update?.failed ?? false;
  const handleCheckForUpdates = useCallback(async () => {
    if (!onCheckForUpdates || checkingUpdate) return;
    setCheckingUpdate(true);
    try {
      const found = await onCheckForUpdates();
      // Without an answer the update window says so itself.
      if (!found && !updateFailedRef.current) toast.success(t('upToDate'));
    } catch {
      toast.error(t('updateFailed'));
    } finally {
      setCheckingUpdate(false);
    }
  }, [onCheckForUpdates, checkingUpdate, t]);

  // "Check for Updates…" in the menu-bar menu lands here (via useUpdater), so it gets the
  // same spinner and "up to date" toast as the button.
  useEffect(() => {
    const run = () => { void handleCheckForUpdates(); };
    window.addEventListener('vt-check-updates', run);
    return () => window.removeEventListener('vt-check-updates', run);
  }, [handleCheckForUpdates]);
  // The same request made while Settings was closed: this window was built to answer it.
  const pendingCheckRef = useRef(false);
  useEffect(() => {
    if (pendingCheckRef.current) return;
    pendingCheckRef.current = true;
    void invoke<boolean>('take_update_check').then((asked) => { if (asked) window.dispatchEvent(new Event('vt-check-updates')); }).catch(() => {});
  }, []);

  // Esc closes the What's New panel.
  useEffect(() => {
    if (!showChangelog) return;
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') setShowChangelog(false); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [showChangelog]);
  const [apiKeyStatus, setApiKeyStatus] = useState<'idle' | 'testing' | 'valid' | 'invalid'>('idle');
  const [keyProblem, setKeyProblem] = useState<TranslationKey>('leBadKey'); // while it is 'invalid'
  const [appVersion, setAppVersion] = useState('1.0.0');
  const logsEndRef = useRef<HTMLDivElement>(null);
  const saveTimeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const testTimeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  // Fetch app version from Tauri
  useEffect(() => {
    getVersion().then(v => setAppVersion(v)).catch(() => {});
  }, []);

  // Dictation runs on the free server: its use of today is shown at the foot of the sidebar.
  const dictatesFree = voiceEnabled && voiceSttEngine === 'auto' && !apiKeys.groq && !apiKeys.openai;

  // Sync autostart state from OS on mount (OS is source of truth)
  useEffect(() => {
    const syncAutostart = async () => {
      try {
        const osEnabled = await isAutostartEnabled();
        console.log('[Settings] OS Autostart status:', osEnabled);
        // Always sync from OS - it's the source of truth
        setAutoStart(osEnabled);
      } catch (err) {
        console.error('[Settings] Failed to check autostart status:', err);
      }
    };
    // Small delay to ensure component is fully mounted
    const timer = setTimeout(syncAutostart, 100);
    return () => clearTimeout(timer);
  }, [setAutoStart]);

  // Handler for autostart toggle - calls OS API
  const handleAutoStartChange = useCallback(async (enabled: boolean) => {
    console.log('[Settings] Auto Start:', enabled);
    try {
      if (enabled) {
        await enableAutostart();
        console.log('[Settings] Autostart enabled in OS');
      } else {
        await disableAutostart();
        console.log('[Settings] Autostart disabled in OS');
      }
      setAutoStart(enabled);
    } catch (err) {
      console.error('[Settings] Failed to change autostart:', err);
      toast.error(t('noticeFailed'));
    }
  }, [setAutoStart, t]);

  // Auto-test API key after typing stops
  useEffect(() => {
    if (!apiKey || apiKey.length < 10) {
      setApiKeyStatus('idle');
      return;
    }
    
    setApiKeyStatus('idle');
    if (testTimeoutRef.current) clearTimeout(testTimeoutRef.current);
    
    testTimeoutRef.current = setTimeout(async () => {
      setApiKeyStatus('testing');
      try {
        await translateText({
          text: 'Hi',
          sourceLang: 'en',
          targetLang: 'id',
          apiKey,
          provider,
          model: provider === 'custom' ? (customModel || undefined) : (model === 'auto' ? undefined : model),
          baseURL: provider === 'custom' ? customBaseURL : undefined,
        });
        setApiKeyStatus('valid');
        console.log('[API Test] Valid!');
      } catch (err) {
        // Without a connection a good key fails as well: say which of the two it is.
        setKeyProblem(failureNote(err instanceof Error ? err.message : String(err)));
        setApiKeyStatus('invalid');
        console.error('[API Test] Invalid:', err);
      }
    }, 1500); // Test 1.5s after last keystroke
    
    return () => {
      if (testTimeoutRef.current) clearTimeout(testTimeoutRef.current);
    };
  }, [apiKey, provider, model, customModel, customBaseURL]);

  // Auto-save with debounce
  const keptRef = useRef<Snapshot | null>(null);
  // When somebody last pressed something here: the app changes some things by itself (the model of the free server).
  const handRef = useRef(0);
  useEffect(() => {
    const hand = () => { handRef.current = Date.now(); };
    window.addEventListener('pointerdown', hand, true);
    window.addEventListener('keydown', hand, true);
    return () => { window.removeEventListener('pointerdown', hand, true); window.removeEventListener('keydown', hand, true); };
  }, []);
  const autoSave = useCallback(async () => {
    setSaveStatus('saving');
    try {
      await save();
      setSaveStatus('saved');
      // By its name, where the eyes are: the word at the bottom of the sidebar was hardly seen. Not for what another
      // window changed, and not for what was only read in.
      const now = snapshot(useAppStore.getState()), was = keptRef.current;
      keptRef.current = now;
      const said = was && Date.now() - handRef.current < HAND_MS ? savedNotice(was, now, t, useAppStore.getState().uiLanguage) : null;
      if (said) toast.success(said, { id: 'saved', duration: 1900 });
      console.log('[AutoSave] Settings saved');
      setTimeout(() => setSaveStatus('idle'), 1500);
    } catch (error) {
      console.error('[AutoSave] Failed:', error);
      setSaveStatus('idle');
    }
  }, [save, t]);

  useEffect(() => {
    // Don't autosave until persisted settings have loaded — otherwise the 500ms debounce
    // can write default values over the user's saved settings on a slow cold start.
    if (!settingsLoaded) return;
    if (saveTimeoutRef.current) clearTimeout(saveTimeoutRef.current);
    saveTimeoutRef.current = setTimeout(() => autoSave(), 500);
    return () => { if (saveTimeoutRef.current) clearTimeout(saveTimeoutRef.current); };
  }, [settingsLoaded, apiKey, provider, model, customBaseURL, customModel, shortcut, popupShortcut, sourceLang, targetLang, autoStart, enhanceShortcut, voiceEnabled, voiceShortcut, voiceOriginalShortcut, voiceAutoStop, voiceHoldToTalk, voicePopupPosition, voiceSoundEnabled, uiFont, uiScale, soundEnabled, loadingEnabled, appEnabled, uiLanguage, autoSave]);

  useEffect(() => {
    logsEndRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [logs]);

  useEffect(() => {
    const originalLog = console.log;
    const originalError = console.error;
    const originalWarn = console.warn;

    const addLog = (type: string, ...args: unknown[]) => {
      // Never throw from inside console.log: JSON.stringify throws on a circular object, which
      // turned an ordinary log call into an exception at the caller. Errors stringify to "{}",
      // so show their message instead.
      const msgContent = args.map((a) => {
        if (a instanceof Error) return `${a.name}: ${a.message}`;
        if (typeof a !== 'object' || a === null) return String(a);
        try { return JSON.stringify(a); } catch { return Object.prototype.toString.call(a); }
      }).join(' ');
      
      const time = new Date().toLocaleTimeString('en-US', { hour12: false });
      const msg = `${time} [${type}] ${msgContent}`;
      setLogs(prev => [...prev.slice(-100), msg]);
    };

    console.log = (...args) => { originalLog(...args); addLog('LOG', ...args); };
    console.error = (...args) => { originalError(...args); addLog('ERR', ...args); };
    console.warn = (...args) => { originalWarn(...args); addLog('WARN', ...args); };

    return () => {
      console.log = originalLog;
      console.error = originalError;
      console.warn = originalWarn;
    };
  }, []);

  // Close menu when clicking outside
  useEffect(() => {
    const handleClick = () => setActiveMenu(null);
    if (activeMenu) {
      document.addEventListener('click', handleClick);
      return () => document.removeEventListener('click', handleClick);
    }
  }, [activeMenu]);

  // Apply a completed shortcut. Takes the keys array DIRECTLY (not from React state) so a
  // fast/synthetic keystroke — e.g. from a mouse-macro button that fires keydown+keyup in
  // microseconds — isn't lost to the keydown→keyup state-commit race. Guarded on isRecording
  // so a fallback call after it already finalized is a harmless no-op.
  const finalizeShortcut = useCallback((keys: string[]) => {
    const which = isRecording;
    if (!which) return;
    const singleFnKey = keys.length === 1 && /^F([1-9]|1[0-9]|2[0-4])$/i.test(keys[0]);
    // A mouse shortcut is any combo ENDING in a mouse button (Mouse1/3/4/5), with or without
    // modifiers — e.g. "Mouse3", "Alt+Mouse3", "CommandOrControl+Shift+Mouse4".
    const mouseShortcut = keys.length > 0 && /^Mouse\d+$/.test(keys[keys.length - 1]);
    const modifierTap = keys.length === 2 && (keys[0] === 'DoubleTap' || keys[0] === 'Tap');
    // One key alone is allowed, with a warning below (it fires every time it is pressed).
    const singleKey = keys.length === 1 && !MODIFIER_TOKENS.includes(keys[0]) && !mouseShortcut;
    if (keys.length < 2 && !singleFnKey && !singleKey && !mouseShortcut) return;
    // ⌘⇧ let go of without a third key: no system can register that, so keep listening.
    if (keys.every((k) => MODIFIER_TOKENS.includes(k))) { setRecordedKeys([]); return; }
    const newShortcut = keys.join('+');
    if (which === 'translate') setShortcut(newShortcut);
    else if (which === 'popup') setPopupShortcut(newShortcut);
    else if (which === 'enhance') setEnhanceShortcut(newShortcut);
    else if (which === 'voice') setVoiceShortcut(newShortcut);
    else if (which === 'voiceOriginal') setVoiceOriginalShortcut(newShortcut);
    else if (isPrefShortcut(which)) setPref(`${which}Shortcut`, newShortcut);
    setSavedShortcut({ which, shortcut: newShortcut });
    setIsRecording(null);
    setRecordedKeys([]);

    // Conflict check: warn (but still apply) on a duplicate within the app, an AltGr-risky
    // Ctrl+Alt+letter on Windows, or a combo the OS usually reserves.
    const macNow = navigator.platform.toUpperCase().indexOf('MAC') >= 0;
    const others = ([
      ['translate', shortcut], ['popup', popupShortcut],
      ['enhance', enhanceShortcut], ['voice', voiceShortcut], ['voiceOriginal', voiceOriginalShortcut],
      ...PREF_SHORTCUTS.map((k) => [k, prefs[`${k}Shortcut`]] as const),
    ] as const).filter(([k]) => k !== which).map(([, v]) => v);
    const reserved = macNow
      ? ['CommandOrControl+Space', 'CommandOrControl+Tab', 'CommandOrControl+Q', 'CommandOrControl+W', 'CommandOrControl+H', 'CommandOrControl+M', 'CommandOrControl+C', 'CommandOrControl+V', 'CommandOrControl+X', 'CommandOrControl+Z', 'CommandOrControl+A']
      : ['Alt+Tab', 'Alt+F4', 'CommandOrControl+Escape', 'CommandOrControl+Alt+Delete'];
    let warnKey: 'shortcutDupWarn' | 'shortcutAltGrWarn' | 'shortcutReservedWarn' | 'singleKeyWarn' | null = null;
    if (others.includes(newShortcut)) warnKey = 'shortcutDupWarn';
    else if (singleKey && !/^F(1[3-9]|2[0-4])$/i.test(keys[0])) warnKey = 'singleKeyWarn';
    else if (!macNow && /^CommandOrControl\+Alt\+[A-Za-z0-9]$/.test(newShortcut)) warnKey = 'shortcutAltGrWarn';
    else if (reserved.includes(newShortcut)) warnKey = 'shortcutReservedWarn';

    if (warnKey) {
      toast(t(warnKey), { icon: '⚠️', duration: 6000 });
    } else if (mouseShortcut || modifierTap) {
      // Mouse shortcuts (and double-tapped modifiers) need the native global hook, which requires Accessibility permission.
      // If it isn't active, tell the user how to enable it (and retry the hook once granted).
      // The hook only exists while something needs it, so the FIRST such shortcut starts it:
      // give the bindings a moment to reach it before asking whether it is running.
      window.setTimeout(() => {
        void invoke<boolean>('mouse_hook_active').then((active) => {
          if (active) {
            toast.success(t('shortcutSaved').replace('{keys}', formatShortcut(newShortcut)));
          } else {
            void invoke('restart_mouse_hook').catch(() => {});
            toast(t('mouseHookPermission'), { icon: '🖱️', duration: 9000 });
          }
        }).catch(() => toast.success(t('shortcutSaved').replace('{keys}', formatShortcut(newShortcut))));
      }, 600);
    } else {
      toast.success(t('shortcutSaved').replace('{keys}', formatShortcut(newShortcut)));
    }
  }, [isRecording, setShortcut, setPopupShortcut, setEnhanceShortcut, setVoiceShortcut, setVoiceOriginalShortcut, shortcut, popupShortcut, enhanceShortcut, voiceShortcut, voiceOriginalShortcut, prefs, setPref, t]);

  // Modifier tokens (used to tell whether the combo already has a "real" key).
  const MODIFIER_TOKENS = ['CommandOrControl', 'Control', 'Super', 'Alt', 'Shift'];

  // Double-tapping a lone modifier records "DoubleTap+RightAlt" (left/right kept apart). Same
  // timing as the native hook: a press under 350 ms, the second press within 400 ms.
  // One tap, nothing after it for a moment: "Tap+RightAlt" (pressed once).
  const modTapRef = useRef<{ code: string; downAt: number; clean: boolean; lastUp: number; lastCode: string }>(
    { code: '', downAt: 0, clean: false, lastUp: 0, lastCode: '' },
  );
  const singleTapTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const cancelSingleTap = () => {
    if (singleTapTimer.current) clearTimeout(singleTapTimer.current);
    singleTapTimer.current = null;
  };
  useEffect(() => () => cancelSingleTap(), []);
  useEffect(() => { if (!isRecording) cancelSingleTap(); }, [isRecording]);

  const handleKeyDown = useCallback((e: KeyboardEvent) => {
    if (!isRecording) return;
    e.preventDefault();
    e.stopPropagation();
    cancelSingleTap(); // any press after a tap: not a single tap
    const side = sideModifierFromCode(e.code);
    const tap = modTapRef.current;
    if (side && !e.repeat) {
      const lone = [e.metaKey, e.ctrlKey, e.altKey, e.shiftKey].filter(Boolean).length <= 1;
      const now = performance.now();
      if (lone && tap.lastCode === e.code && now - tap.lastUp <= 400) {
        tap.lastCode = '';
        finalizeShortcut(['DoubleTap', side]);
        return;
      }
      tap.code = lone ? e.code : '';
      tap.downAt = now;
      tap.clean = lone;
      tap.lastCode = '';
    } else if (!side) {
      tap.clean = false;
      tap.lastCode = '';
    }

    const keys: string[] = [];
    // Primary modifier is platform-specific: on macOS it's Cmd (metaKey), on Windows/Linux
    // it's Ctrl (ctrlKey). Map the primary to the portable "CommandOrControl" token so the
    // recorded shortcut works on both platforms; the physical Win/Super key maps to "Super".
    const isMacKb = navigator.platform.toUpperCase().indexOf('MAC') >= 0;
    if (isMacKb) {
      if (e.metaKey) keys.push('CommandOrControl');   // Cmd
      else if (e.ctrlKey) keys.push('Control');
    } else {
      if (e.ctrlKey) keys.push('CommandOrControl');   // Ctrl (portable primary)
      else if (e.metaKey) keys.push('Super');         // Win / Super key
    }
    if (e.altKey) keys.push('Alt');
    if (e.shiftKey) keys.push('Shift');

    // Normalize the key name. e.key is unreliable for Space (' ') and for Option
    // combos (which produce special chars like '√'), so fall back to e.code.
    let key = e.key;
    if (key === ' ' || e.code === 'Space') key = 'Space';
    else if (key.length === 1) {
      if (/^Key[A-Z]$/.test(e.code)) key = e.code.slice(3);        // KeyV -> V
      else if (/^Digit[0-9]$/.test(e.code)) key = e.code.slice(5); // Digit1 -> 1
      else key = key.toUpperCase();
    }
    if (!['Meta', 'Control', 'Alt', 'Shift'].includes(key)) {
      keys.push(key);
    }
    setRecordedKeys(keys); // for the live display
    // If the combo has a real (non-modifier) key it's complete — finalize NOW, synchronously,
    // so fast/synthetic input (mouse-macro keystrokes) is captured reliably.
    const last = keys[keys.length - 1];
    if (keys.length > 0 && !MODIFIER_TOKENS.includes(last)) finalizeShortcut(keys);
  }, [isRecording, finalizeShortcut]);

  const handleKeyUp = useCallback((e: KeyboardEvent) => {
    if (!isRecording) return;
    e.preventDefault();
    const tap = modTapRef.current;
    if (sideModifierFromCode(e.code) && tap.code === e.code) {
      const now = performance.now();
      if (tap.clean && now - tap.downAt <= 350 && !isLinux()) {
        tap.lastCode = e.code;
        tap.lastUp = now;
        // No second press within the double-tap window: it was pressed once.
        const side = sideModifierFromCode(e.code);
        cancelSingleTap();
        singleTapTimer.current = setTimeout(() => {
          singleTapTimer.current = null;
          if (side && modTapRef.current.lastCode === e.code) {
            modTapRef.current.lastCode = '';
            finalizeShortcut(['Tap', side]);
          }
        }, 420);
      }
      tap.code = '';
    }
    // Fallback for slow human input where keydown didn't yet see a real key; no-op if
    // finalizeShortcut already ran (isRecording is null by then).
    finalizeShortcut(recordedKeys);
  }, [isRecording, recordedKeys, finalizeShortcut]);

  // Extract held keyboard modifiers from a mouse event, matching handleKeyDown's naming.
  const mouseMods = useCallback((e: MouseEvent) => {
    const mods: string[] = [];
    const isMacKb = navigator.platform.toUpperCase().indexOf('MAC') >= 0;
    if (isMacKb) {
      if (e.metaKey) mods.push('CommandOrControl');
      else if (e.ctrlKey) mods.push('Control');
    } else {
      if (e.ctrlKey) mods.push('CommandOrControl');
      else if (e.metaKey) mods.push('Super');
    }
    if (e.altKey) mods.push('Alt');
    if (e.shiftKey) mods.push('Shift');
    return mods;
  }, []);

  // Pressing an EXTRA button (middle=1, back=3, forward=4, side=5) starts a "pending hold": if the
  // user then clicks ANOTHER button it's a chord ("Hold3+Mouse0" = hold Back, left-click); if they
  // just release it, it's a plain single-button shortcut ("Mouse3"). Modifiers held at press time
  // are captured for combos like "⌥+Back".
  const pendingHoldRef = useRef<number | null>(null);
  const pendingHoldModsRef = useRef<string[]>([]);

  const handleMouseDown = useCallback((e: MouseEvent) => {
    if (!isRecording || isLinux()) return;
    // Second press while an extra button is held → chord (hold + this click).
    if (pendingHoldRef.current !== null && e.button !== pendingHoldRef.current) {
      e.preventDefault();
      e.stopPropagation();
      const hold = pendingHoldRef.current;
      pendingHoldRef.current = null;
      finalizeShortcut([...pendingHoldModsRef.current, `Hold${hold}`, `Mouse${e.button}`]);
      return;
    }
    // First press of an extra button → start a pending hold (wait for a second click or release).
    if (e.button === 1 || e.button >= 3) {
      e.preventDefault();
      e.stopPropagation();
      pendingHoldRef.current = e.button;
      pendingHoldModsRef.current = mouseMods(e);
    }
  }, [isRecording, finalizeShortcut, mouseMods]);

  const handleMouseUp = useCallback((e: MouseEvent) => {
    if (!isRecording) return;
    // Released the held extra button without a second click → plain single-button shortcut.
    if (pendingHoldRef.current !== null && e.button === pendingHoldRef.current) {
      e.preventDefault();
      e.stopPropagation();
      const hold = pendingHoldRef.current;
      pendingHoldRef.current = null;
      finalizeShortcut([...pendingHoldModsRef.current, `Mouse${hold}`]);
    }
  }, [isRecording, finalizeShortcut]);

  useEffect(() => {
    if (isRecording) {
      window.addEventListener('keydown', handleKeyDown, true);
      window.addEventListener('keyup', handleKeyUp, true);
      window.addEventListener('mousedown', handleMouseDown, true);
      window.addEventListener('mouseup', handleMouseUp, true);
    } else {
      pendingHoldRef.current = null; // clear any stale pending hold when recording stops
    }
    return () => {
      window.removeEventListener('keydown', handleKeyDown, true);
      window.removeEventListener('keyup', handleKeyUp, true);
      window.removeEventListener('mousedown', handleMouseDown, true);
      window.removeEventListener('mouseup', handleMouseUp, true);
    };
  }, [isRecording, handleKeyDown, handleKeyUp, handleMouseDown, handleMouseUp]);

  // While recording, tell the native mouse hook (via the shared flag) to stop swallowing/
  // triggering mouse buttons, so the button being pressed reaches this recorder and doesn't fire
  // its bound action. Covers every start/stop path since it just tracks isRecording.
  useEffect(() => {
    setRecordingShortcut(isRecording !== null);
  }, [isRecording, setRecordingShortcut]);

  const isMac = navigator.platform.toUpperCase().indexOf('MAC') >= 0;
  const formatShortcut = (s: string) => {
    const tap = formatModifierTap(s, isMac);
    if (tap) return tap;
    // Friendly labels for mouse buttons (left/right included for chord triggers).
    const btnName = (n: string) =>
      ({ '0': 'Left', '1': 'Middle', '2': 'Right', '3': 'Back', '4': 'Forward', '5': 'Side' }[n] ?? `Btn ${n}`);
    // Label each token so combos (modifier + mouse, and hold-chords like "Hold3+Mouse0") render.
    const label = (part: string) => {
      let m: RegExpExecArray | null;
      if ((m = /^Hold(\d+)$/.exec(part))) return `🖱 ${btnName(m[1])} (hold)`;
      if ((m = /^Mouse(\d+)$/.exec(part))) return `🖱 ${btnName(m[1])}`;
      return part
        .replace('CommandOrControl', isMac ? 'Cmd' : 'Ctrl')
        .replace('Command', 'Cmd')
        .replace('Control', 'Ctrl')
        .replace('Alt', isMac ? 'Option' : 'Alt')
        .replace('Super', isMac ? 'Cmd' : 'Win');
    };
    return s.split('+').map(label).join(' + ');
  };

  const handleMenuAction = async (action: string) => {
    setActiveMenu(null);
    switch (action) {
      // 'Hide Window' carried action:'quit' since the menu was written — File → Hide
      // Window exited the whole app, which is exactly what issue #14 reported. The
      // 1.0.42 remove_menu() fix chased Tauri's default menu, but this bar is OURS.
      case 'hide':
        await invoke('hide_settings_window');
        break;
      case 'quit':
        await invoke('quit_app');
        break;
      case 'toggle-console':
        setShowConsole(!showConsole);
        break;
      case 'check-updates':
        await handleCheckForUpdates();
        break;
      case 'website':
        try {
          const { open } = await import('@tauri-apps/plugin-shell');
          await open('https://vibetranslate.web.id');
        } catch (e) {
          console.warn('Could not open website:', e);
        }
        break;
      case 'whats-new':
        setShowChangelog(true);
        break;
      case 'report':
        setActiveTab('about');
        break;
    }
  };

  const menuKey = isMac ? 'Cmd' : 'Ctrl';

  // Diagnostics: copy or send the safe event log (see src-tauri/src/diag.rs).
  const [diagNote, setDiagNote] = useState('');
  const [diagState, setDiagState] = useState<'idle' | 'sending' | 'copied' | 'failed' | 'limit'>('idle');
  const [diagRefId, setDiagRefId] = useState('');
  const diagHeader = () => {
    const st = useAppStore.getState();
    return [
      `provider=${st.provider} engine=${st.voiceSttEngine} live=${st.voiceLiveMode} hold=${st.voiceHoldToTalk} autostop=${st.voiceAutoStop}`,
      `lang=${st.sourceLang}->${st.targetLang} voice=${st.prefs.voiceFrom || 'same'}->${st.prefs.voiceTo || 'same'} ui=${st.uiLanguage}`,
      perms ? `accessibility=${perms.accessibility ? 'granted' : 'missing'} mic=${perms.microphone}` : '',
    ].filter(Boolean).join('\n');
  };
  const copyDiagnostics = async () => {
    try {
      const report = await diagReport(diagHeader());
      await navigator.clipboard.writeText(diagNote.trim() ? `Note: ${diagNote.trim()}\n${report}` : report);
      setDiagState('copied');
      setTimeout(() => setDiagState('idle'), 2000);
    } catch {
      setDiagState('failed');
    }
  };
  const sendDiagnostics = async () => {
    setDiagState('sending');
    setDiagRefId('');
    // Manual timeout: AbortSignal.timeout() is missing from the WebKit on older macOS.
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 15000);
    try {
      const report = await diagReport(diagHeader());
      const res = await fetch(`${APP_CONFIG.API_URL}/api/diagnostics`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Device-Id': getDeviceId() },
        body: JSON.stringify({ report, note: diagNote.trim() }),
        signal: ctrl.signal,
      });
      if (res.status === 429) { setDiagState('limit'); return; }
      const data = await res.json().catch(() => ({})) as { id?: string };
      if (!res.ok || !data.id) throw new Error(`HTTP ${res.status}`);
      setDiagRefId(data.id);
      setDiagNote('');
      setDiagState('idle');
    } catch (err) {
      console.warn('[Diagnostics] send failed:', err);
      setDiagState('failed');
    } finally {
      clearTimeout(timer);
    }
  };

  // Accessibility + Microphone in one card. It sits at the top of General while something is
  // missing (a user who never scrolls down otherwise only found out when shortcuts silently
  // did nothing) and returns to the bottom once everything is granted. A microphone that was
  // simply never asked is not "missing": most people grant it the first time they use voice.
  const micState = perms?.microphone;
  // With voice on, a microphone that was never allowed counts too: the permission card then
  // stays at the TOP of Umum and the sidebar flags it, instead of sliding below the fold
  // where a small window never shows it.
  const micNotAsked = isMac && !!perms && voiceEnabled
    && !['granted', 'authorized', 'denied', 'restricted'].includes(String(micState));
  const permsNeedAttention = isMac && !!perms && (
    !perms.accessibility || micState === 'denied' || micState === 'restricted' || micNotAsked
  );
  // Rust reports "granted" (see permission_status); "authorized" is accepted too. Checking only
  // "authorized" showed a granted mic as "Not asked yet" with an Allow button that did nothing.
  const micOk = micState === 'granted' || micState === 'authorized';
  // Mirror it on the menu-bar icon, for when this window is closed.
  useEffect(() => {
    if (!isMac || !perms) return;
    void invoke('set_tray_attention', { on: permsNeedAttention }).catch(() => { /* no tray */ });
  }, [permsNeedAttention, perms]);
  const micBad = micState === 'denied' || micState === 'restricted';
  const requestMicrophone = async () => {
    // Asking for the mic is what makes macOS show its permission prompt (and list the app in
    // Privacy & Security). Native first; getUserMedia only as a fallback, closed at once since
    // we only wanted the prompt. The card updates by itself via the permission polling.
    try {
      await invoke('request_microphone_access');
    } catch {
      try {
        const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
        stream.getTracks().forEach((tr) => tr.stop());
      } catch (err) {
        console.warn('[Settings] microphone request failed:', err);
      }
    }
  };
  // One row per permission: name + status badge, a one-line description (or what to do when
  // it is blocked), and the action on the right.
  const permBadge = (tone: Tone, label: string) => perms ? <Badge tone={tone} dot>{label}</Badge> : null;
  const permissionsSection = isMac ? (
    <Section
      title={t('sectionPermissions')}
      footnote={perms && !perms.accessibility ? t('macAccessibilityHelp') : undefined}
    >
      {perms?.accessibility && micOk ? (
        <Group>
          <Row
            title={t('permAllGrantedTitle')}
            badge={permBadge('accent', t('permGranted'))}
            desc={t('permAllGrantedDesc')}
            aside={
              <button onClick={() => { void invoke('open_accessibility_settings').catch(() => {}); }} className={btnSecondary}>
                {t('permBannerOpen')}
              </button>
            }
          />
        </Group>
      ) : (
      <Group>
        <Row
          title={t('macAccessibility')}
          badge={permBadge(perms?.accessibility ? 'accent' : 'warn', perms?.accessibility ? t('permGranted') : t('permMissing'))}
          desc={t('macAccessibilityDesc')}
          aside={
            <button
              onClick={() => { void invoke(perms && !perms.accessibility ? 'request_accessibility' : 'open_accessibility_settings').catch(() => {}); }}
              className={perms && !perms.accessibility ? btnPrimary : btnSecondary}
            >
              {perms?.accessibility ? t('permBannerOpen') : t('allowAccessibility')}
            </button>
          }
        />
        <Row
          title={t('macMicrophone')}
          badge={permBadge(
            micOk ? 'accent' : micBad ? 'danger' : micNotAsked ? 'warn' : 'neutral',
            micOk ? t('permGranted') : micState === 'denied' ? t('permBlocked') : micState === 'restricted' ? t('permRestricted') : t('permNotAsked'),
          )}
          desc={micState === 'denied' ? t('permMicDenied') : micState === 'restricted' ? t('permMicRestricted') : t('macMicrophoneDesc')}
          aside={
            micState === 'denied' ? (
              <button onClick={() => { void invoke('fix_microphone').catch(() => {}); }} className={btnPrimary}>
                {t('allowMicrophone')}
              </button>
            ) : perms && !micOk && !micBad ? (
              <button onClick={() => { void requestMicrophone(); }} className={micNotAsked ? btnPrimary : btnSecondary}>
                {t('allowMicrophone')}
              </button>
            ) : undefined
          }
        />
      </Group>
      )}
    </Section>
  ) : null;

  // ---------------------------------------------------------------- shared bits

  const [themePref, setThemePref] = useThemePref();
 // Screen Recording, for screenshot translate: asked for when the feature is switched on (not
  // on the first shortcut press), and re-read whenever the window comes back to the front.
  const [screenOk, setScreenOk] = useState<boolean | null>(null);
  const refreshScreenOk = useCallback(() => {
    if (!isMac) return;
    void invoke<boolean>('screen_recording_status').then(setScreenOk).catch(() => setScreenOk(null));
  }, [isMac]);
  useEffect(() => {
    refreshScreenOk();
    window.addEventListener('focus', refreshScreenOk);
    return () => window.removeEventListener('focus', refreshScreenOk);
  }, [refreshScreenOk]);
  const askScreen = useCallback(async () => {
    const ok = await invoke<boolean>('request_screen_recording').catch(() => false);
    setScreenOk(ok);
    // macOS shows its own prompt only the first time; after that the switch lives in Settings.
    if (!ok) void invoke('open_screen_recording_settings').catch(() => {});
  }, []);
  const setScreenshotEnabled = (on: boolean) => {
    setPref('screenshotEnabled', on);
    if (on) void askScreen();
  };

  const stopRecordingShortcut = () => { setIsRecording(null); setRecordedKeys([]); };
  // The shortcut as key caps in a well, and Rekam; while recording, the well turns into the
  // "press keys" target and the button into Batal.
  const shortcutControl = (which: RecKind, value: string) => (
    isRecording === which ? (
      <>
        <div className="min-w-[150px] h-[30px] rounded-control border-2 border-accent bg-accent-soft flex items-center justify-center gap-1.5 px-1.5 text-[12.5px] font-medium text-accent-ink">
          {recordedKeys.length > 0
            ? <Keys keys={shortcutKeys(recordedKeys.join('+'))} />
            : <><Keyboard size={14} /> {t('pressKeys')}</>}
        </div>
        <button onClick={stopRecordingShortcut} className={btnLink}>{t('cancel')}</button>
      </>
    ) : (
      <>
        {problems.taken.includes(which) && <Badge tone="warn" dot title={t('shortcutTakenHelp')}>{t('shortcutTaken')}</Badge>}
        <button
          type="button"
          onClick={() => { setSavedShortcut(null); setIsRecording(which); setRecordedKeys([]); }}
          title={t(problems.taken.includes(which) ? 'shortcutTakenHelp' : 'shortcutChange')}
          className="vt-caps group relative z-10 flex h-[30px] items-center gap-2 rounded-control px-2 hover:bg-group-2 vt-press"
          data-caps={which}
        >
          <Pencil size={12} className="shrink-0 text-ink-3 transition-colors group-hover:text-ink" aria-hidden="true" />
          <Keys shortcut={value} />
          <span className="sr-only">{t('shortcutChange')}</span>
        </button>
      </>
    )
  );

  // The keyboard that opens under the row while its shortcut is being changed.
  const shortcutStage = (which: RecKind) => (
    <ShortcutStage open={isRecording === which} saved={savedShortcut?.which === which ? savedShortcut : null} caps={() => document.querySelector<HTMLElement>(`[data-caps="${which}"]`)} />
  );

  // What the voice engine will actually use right now (shown as the Suara tab's status pill).
  const sttStatus: { tone: Tone; text: string } = voiceSttEngine === INSTANT_ENGINE
    ? { tone: 'accent', text: t('voiceSttActiveLocal') }
    : voiceSttEngine in LOCAL_STT_MODELS
    ? (sttReady[voiceSttEngine] === false ? { tone: 'warn', text: t('sttStatusNoModel') } : { tone: 'accent', text: t('voiceSttActiveLocal') })
    : voiceSttEngine === 'groq' || voiceSttEngine === 'openai'
      ? ((apiKeys[voiceSttEngine as 'groq' | 'openai'] || '').trim()
        ? { tone: 'accent', text: t('voiceSttActiveByok').replace('{provider}', voiceSttEngine === 'groq' ? 'Groq' : 'OpenAI') }
        : { tone: 'warn', text: t('sttStatusNoKey') })
      : (apiKeys.groq || apiKeys.openai)
        ? { tone: 'accent', text: t('voiceSttActiveByok').replace('{provider}', apiKeys.groq ? 'Groq' : 'OpenAI') }
        : { tone: 'accent', text: t('voiceSttActiveServer') };

  // Grouped online / offline: the name and on the right whether it is here, a few words under it. More about the
  // chosen one stands under the title of the row.
  const localStatus = (id: string) => sttReady[id] === false
    ? LOCAL_STT_MODELS[id]?.size
    : sttReady[id] ? <span className="text-accent">{t('sttDownloaded')}</span> : undefined;
  const online = t('sttGroupOnline');
  const offline = t('sttGroupOffline');
  // "Automatic": the popup may have gone over to the other language since this was drawn.
  const chosenAuto = prefs.voiceLiveModel === AUTO_LIVE;
  const [, redraw] = useState(0);
  useEffect(() => {
    const heard = (e: StorageEvent) => { if (e.key === FOLLOWING_KEY) redraw((n) => n + 1); };
    window.addEventListener('storage', heard);
    return () => window.removeEventListener('storage', heard);
  }, []);
  const liveChosen = liveModelOf(prefs.voiceLiveModel);
  const liveUsed = !prefs.voiceLiveModel && sttReady[liveChosen] === false ? suggestedLiveModel(prefs.voiceFrom || (uiLanguage === 'id' ? 'id' : sourceLang)) : liveChosen;
  const sttOptions = [
    { value: 'auto', group: online, label: t('sttEngineAuto'), note: t('sttNoteFree'), description: t('sttEngineAutoDesc'), icon: <Cloud size={14} /> },
    { value: 'groq', group: online, label: 'Groq', note: t('sttNoteOwn'), description: t('sttEngineGroqDesc'), icon: <KeyRound size={14} /> },
    { value: 'openai', group: online, label: 'OpenAI', note: t('sttNoteOwnPaid'), description: t('sttEngineOpenaiDesc'), icon: <KeyRound size={14} /> },
    ...([
      [INSTANT_ENGINE, t('sttEngineLive').replace('{model}', modelName(liveUsed).split(' ')[0]), liveUsed === 'streaming-multi' ? 'voiceLiveMultiShort' : 'sttNoteFastest', t('sttEngineLiveDesc').replace('{model}', modelName(liveUsed)), liveUsed],
      ['whisper-turbo', 'Whisper Turbo', 'sttNoteTurbo', t('sttEngineTurboDesc'), 'whisper-turbo'],
      ['omnilingual-300m', 'Omnilingual 300M', 'sttNoteOmni', t('sttEngineOmniDesc'), 'omnilingual-300m'],
      ['parakeet-v3', 'Parakeet v3', 'sttNoteEnglish', t('sttEngineParakeetDesc'), 'parakeet-v3'],
    ] as const).map(([value, label, note, description, id]) => ({ value, group: offline, label, note: t(note), description, icon: <HardDrive size={14} />, aside: localStatus(id) })),
  ];

  const downloadStt = (m: string) => {
    setSttDl((d) => ({ ...d, [m]: { received: 0, total: 1 } }));
    void invoke('download_stt_model', { modelId: m }).catch((e) => {
      setSttDl((d) => { const n = { ...d }; delete n[m]; return n; });
      toast.error(String(e));
    });
  };

  // Live text. The model in use stays in use until another one is on disk, so choosing a language
  // never leaves the user without live text while it downloads.
  const [liveWanted, setLiveWanted] = useState<LiveModel | null>(null);
  const [followWanted, setFollowWanted] = useState(false); // "Automatic", once that one is here
  const liveShown = liveWanted ?? liveUsed;
  // Nobody has chosen yet: it follows, beginning with the likely one (in Indonesia, Indonesian).
  const follows = chosenAuto || (!prefs.voiceLiveModel && liveUsed !== 'streaming-multi');
  /** What is chosen stays so when live text is switched on or off. */
  const keepLive = () => { if (chosenAuto) return; if (follows) beginToFollow(liveUsed); else setPref('voiceLiveModel', liveUsed); };
  const beginToFollow = useCallback((model: LiveModel) => {
    saveFollowing({ now: model === 'live-en' ? 'en' : 'id', other: 0 });
    void fetchQuietly('which-language');
    setPref('voiceLiveModel', AUTO_LIVE);
  }, [setPref]);
  const switchLive = useCallback((model: LiveModel) => {
    setLiveWanted(null);
    setFollowWanted(false);
    if (followWanted) beginToFollow(model);
    else setPref('voiceLiveModel', model);
    if (voiceLiveMode) void warmLive(model).catch(() => { /* first use will load it */ });
  }, [setPref, voiceLiveMode, followWanted, beginToFollow]);
  useEffect(() => {
    if (liveWanted && sttReady[liveWanted]) switchLive(liveWanted);
  }, [liveWanted, sttReady, switchLive]);
  /** Follow the language that is spoken, beginning with the one that is here, or that is likely. */
  const followSpoken = () => {
    const first = (['id', 'en'] as Followed[]).sort((a) => (`live-${a}` === liveUsed ? -1 : 0)).find((l) => sttReady[`live-${l}`]);
    const model: LiveModel = `live-${first ?? readFollowing().now}`;
    if (!first) { setFollowWanted(true); setLiveWanted(model); return; }
    setLiveWanted(null);
    beginToFollow(model);
    if (voiceLiveMode) void warmLive(model).catch(() => { /* first use will load it */ });
  };
  /** The model that writes the result, where it is one on this computer. */
  const engineModel = voiceSttEngine === INSTANT_ENGINE ? liveUsed : voiceSttEngine;
  /** Its result is the live text: that is switched on with it, and fetched when it is not here yet. */
  const chooseEngine = (engine: string) => {
    setVoiceSttEngine(engine);
    setPref('voiceEngineMeant', true);
    if (engine !== INSTANT_ENGINE) return;
    keepLive();
    setVoiceLiveMode(true);
    if (sttReady[liveUsed]) void warmLive(liveUsed).catch(() => { /* first use will load it */ });
    else if (!sttDl[liveUsed]) { setFollowWanted(follows); setLiveWanted(liveUsed); downloadStt(liveUsed); }
  };
  const liveDownload = (
    sttDl[liveShown] ? (
      <span className="text-[12px] text-ink-2 tabular-nums">
        {t('sttDownloading')} {Math.round((sttDl[liveShown].received / Math.max(1, sttDl[liveShown].total)) * 100)}%
      </span>
    ) : (
      <button type="button" onClick={() => { if (!liveWanted) setFollowWanted(follows); setLiveWanted(liveShown); downloadStt(liveShown); }} className={btnSecondary}>
        <Download size={14} /> {t('voiceLiveDownload').replace('{size}', LOCAL_STT_MODELS[liveShown].size)}
      </button>
    )
  );
  const liveOptions = [
    { value: AUTO_LIVE, label: t('voiceLiveAuto'), description: follows ? t('voiceLiveAutoNow').replace('{lang}', languageName(liveUsed === 'live-en' ? 'en' : 'id', uiLanguage)) : t('voiceLiveAutoShort'), icon: <Ear size={14} /> },
    { value: 'live-id', label: languageName('id', uiLanguage), description: t('voiceLiveIdShort'), icon: <Languages size={14} />, aside: localStatus('live-id') },
    { value: 'live-en', label: languageName('en', uiLanguage), description: t('voiceLiveEnShort'), icon: <Languages size={14} />, aside: localStatus('live-en') },
    { value: 'streaming-multi', label: t('voiceLiveMulti'), description: t('voiceLiveMultiShort'), icon: <Languages size={14} />, aside: localStatus('streaming-multi') },
  ];

  const dimmed = appEnabled ? '' : 'opacity-45 saturate-50 pointer-events-none';
  const isServer = provider === 'server';
  // Also with "My own API key" chosen, for as long as the field is empty.
  const onFreeServer = engineInUse(provider, apiKey) === 'server';

  const NAV: { id: TabType; label: string; icon: typeof Mic; tint: Tint }[] = [
    { id: 'home', label: t('tabHome'), icon: House, tint: 'green' },
    { id: 'history', label: t('tabHistory'), icon: HistoryIcon, tint: 'purple' },
    { id: 'translate', label: t('tabTranslate'), icon: Languages, tint: 'green' },
    { id: 'voice', label: t('navVoice'), icon: Mic, tint: 'pink' },
    { id: 'general', label: t('tabGeneral'), icon: SlidersHorizontal, tint: 'gray' },
    { id: 'shortcuts', label: t('tabShortcuts'), icon: Keyboard, tint: 'orange' },
    { id: 'appearance', label: t('tabAppearance'), icon: Palette, tint: 'blue' },
    { id: 'tutorial', label: t('tabTutorial'), icon: BookOpen, tint: 'indigo' },
    { id: 'about', label: t('tabAbout'), icon: Info, tint: 'green' },
  ];
  /** Files are a part of translating: the same page, its other half. */
  const pageOf = (tab: TabType): TabType => (tab === 'files' ? 'translate' : tab);
  const activeLabel = NAV.find((n) => n.id === pageOf(activeTab))?.label ?? '';

  const headerStatus = (() => {
    if (activeTab === 'translate') {
      if (!appEnabled) return <Badge tone="neutral" dot size="md">{t('off')}</Badge>;
      return (
        <Badge tone="accent" dot size="md">
          {onFreeServer ? t('statusFreeBuiltin') : t('statusOwnKey').replace('{provider}', AI_PROVIDERS[provider].name.split(' ')[0])}
        </Badge>
      );
    }
    if (activeTab === 'home' && update?.waiting) {
      return <button type="button" onClick={update.show} className={btnPrimary}><Download size={13} />{t('updateTo').replace('{v}', update.waiting)}</button>;
    }
    if (activeTab === 'voice' && voiceEnabled) return <Badge tone={sttStatus.tone} dot size="md">{sttStatus.text}</Badge>;
    return undefined;
  })();

  const openShell = async (url: string) => {
    const { open } = await import('@tauri-apps/plugin-shell');
    await open(url);
  };

  // ---------------------------------------------------------------- tabs

  /** One key for both; the others only translate. */
  const speaksToo = provider === 'groq' || provider === 'openai';
  // How the app is allowed to use the AI: seen and changed on the first page, in one line; a key of one's own
  // is put in under General, and only there.
  const accessLine = (
    <Group className={`transition-opacity ${dimmed}`}>
      <Row
        title={t('accessTitle')}
        desc={!isServer && apiKeyStatus === 'invalid' ? <span className="font-medium text-danger">{t(keyProblem)}</span> : onFreeServer ? t(isServer ? 'accessFreeSays' : 'accessNoKey') : t('accessOwnSays').replace('{provider}', AI_PROVIDERS[provider].name.split(' ')[0])}
        aside={
          <>
            {!isServer && <button type="button" onClick={() => setActiveTab('general')} className={btnLink}>{t(onFreeServer ? 'accessPutKey' : 'accessDetails')}</button>}
            <Segmented
              className="w-[300px]"
              value={isServer ? 'server' : 'own'}
              onChange={(v) => {
                if (v === 'server') { if (serverAvailable) setProvider('server'); return; }
                if (isServer) setProvider('groq');
                // Without a key there is something to do, and it is done there.
                if (!apiKeys.groq) setActiveTab('general');
              }}
              options={[
                { value: 'server', label: t('providerFreeTitle'), icon: <Cloud size={13} /> },
                { value: 'own', label: t('providerOwnTitle'), icon: <KeyRound size={13} /> },
              ]}
            />
          </>
        }
      />
    </Group>
  );
  /** Who writes down what is said, with the engine chosen on its own page. */
  const voiceBy = voiceSttEngine === INSTANT_ENGINE || (voiceSttEngine in LOCAL_STT_MODELS && sttReady[voiceSttEngine] !== false) ? 'here'
    : (voiceSttEngine === 'openai' ? apiKeys.openai : voiceSttEngine === 'groq' ? apiKeys.groq : apiKeys.groq || apiKeys.openai)?.trim()
      ? (speaksToo && apiKeyStatus === 'invalid' ? 'broken' : 'own')
      : 'free';
  const accessSection = (
    <Section title={t('accessTitle')} footnote={isServer ? undefined : t('accessNote')} className={`transition-opacity ${dimmed}`}>
      <Group>
        <div className="p-2.5 grid grid-cols-2 gap-2">
          {([
            { id: 'server', icon: Cloud, title: t('providerFreeTitle'), desc: t('providerFreeLong'), on: isServer, disabled: !serverAvailable, pick: () => { if (serverAvailable) setProvider('server'); } },
            { id: 'own', icon: KeyRound, title: t('providerOwnTitle'), desc: t('providerOwnLong'), on: !isServer, disabled: false, pick: () => { if (isServer) setProvider('groq'); } },
          ] as const).map((c) => (
            <button
              key={c.id}
              type="button"
              role="radio"
              aria-checked={c.on}
              onClick={c.pick}
              disabled={c.disabled}
              className={`vt-press text-left rounded-[8px] border px-3 py-2 ${
                c.on
                  ? 'border-accent bg-accent-soft shadow-[inset_0_0_0_1px_rgb(var(--c-accent))]'
                  : 'border-line-strong bg-field hover:border-ink-3/60'
              } ${c.disabled ? 'opacity-40 cursor-not-allowed' : ''}`}
            >
              <div className="flex items-center gap-2">
                <c.icon size={15} className={c.on ? 'text-accent' : 'text-ink-2'} />
                <span className="flex-1 text-[13px] font-semibold text-ink">{c.title}</span>
                {c.on
                  ? <CheckCircle2 size={16} className="text-accent shrink-0" />
                  : <Circle size={16} className="text-line-strong shrink-0" />}
              </div>
              <p className="text-[11.5px] leading-[1.4] text-ink-2 mt-0.5 truncate" title={c.desc}>{c.desc}</p>
            </button>
          ))}
        </div>
        {!isServer && (
          <Row
            title={t('providerLabel')}
            desc={t('providerRowDesc')}
            aside={
              <Select
                value={provider}
                onChange={(value) => { console.log('[Settings] Provider:', value); setProvider(value as AIProvider); }}
                options={availableProviders.filter((p) => p !== 'server').map((p) => ({ value: p, label: AI_PROVIDERS[p].name }))}
                maxHeight={220}
                className="w-[240px]"
              />
            }
          />
        )}

        {!isServer && (
          <Row
            title={t('apiKeyLabel')}
            desc={
              <>
                {onFreeServer && <span className="mb-1 block font-medium text-ink">{t('apiKeyEmpty')}</span>}
                {apiKeyStatus === 'valid' && <span className="mb-1 block font-medium text-accent-ink">{t('keyWorks')}</span>}
                {apiKeyStatus === 'invalid' && <span className="mb-1 block font-medium text-danger">{t(keyProblem === 'leBadKey' ? 'keyRefused' : keyProblem)}</span>}
                {isMac ? t('apiKeyDescMac') : t('apiKeyDescOther')}
                {provider !== 'custom' && (
                  <>
                    {' '}
                    <button
                      onClick={async () => {
                        const urls: Record<string, string> = {
                          openai: 'https://platform.openai.com/api-keys',
                          openrouter: 'https://openrouter.ai/keys',
                          groq: 'https://console.groq.com/keys',
                          gemini: 'https://aistudio.google.com/apikey',
                        };
                        // A custom endpoint has no canonical key page: no link for it.
                        const url = urls[provider];
                        if (!url) return;
                        await openShell(url);
                      }}
                      className="text-accent-ink font-medium hover:underline"
                    >
                      {t('getApiKey')} →
                    </button>
                  </>
                )}
              </>
            }
            aside={
              <div className="relative w-[240px]">
                <KeyRound size={13} className="absolute left-2.5 top-1/2 -translate-y-1/2 text-ink-3 pointer-events-none" />
                <input
                  type={showApiKey ? 'text' : 'password'}
                  value={apiKey || ''}
                  onChange={(e) => setApiKey(e.target.value)}
                  placeholder={AI_PROVIDERS[provider].keyPlaceholder}
                  className={`${fieldClass} pl-7 pr-12 font-mono text-[12px] ${
                    apiKeyStatus === 'valid' ? '!border-accent' : apiKeyStatus === 'invalid' ? '!border-danger' : ''
                  }`}
                />
                <span className="absolute right-1 top-1/2 -translate-y-1/2 flex items-center gap-0.5">
                  {apiKeyStatus === 'testing' && <Loader2 size={13} className="text-ink-3 animate-spin" />}
                  {apiKeyStatus === 'valid' && <CheckCircle2 size={13} className="text-accent" />}
                  {apiKeyStatus === 'invalid' && <XCircle size={13} className="text-danger" />}
                  <button
                    type="button"
                    onClick={() => setShowApiKey(!showApiKey)}
                    title={showApiKey ? t('hide') : t('show')}
                    aria-label={showApiKey ? t('hide') : t('show')}
                    className="w-6 h-6 grid place-items-center rounded-[5px] text-ink-3 hover:text-ink"
                  >
                    {showApiKey ? <EyeOff size={13} /> : <Eye size={13} />}
                  </button>
                </span>
              </div>
            }
          />
        )}

        {provider === 'custom' && (
          <Row
            title="Base URL"
            aside={
              <input
                type="text"
                value={customBaseURL}
                onFocus={() => setTypingURL(true)}
                onBlur={() => setTypingURL(false)}
                onChange={(e) => setCustomBaseURL(e.target.value)}
                placeholder={t('baseUrlPlaceholder')}
                className={`${fieldClass} w-[240px]`}
              />
            }
          />
        )}
      </Group>
      {/* What goes on with this key, what does not, and what never needs one. */}
      {!isServer && (
        <Group className="mt-3">
          {([
            [t('doesText'), onFreeServer ? 'free' : apiKeyStatus === 'invalid' ? 'broken' : 'own'],
            ...(voiceEnabled ? [[t('doesVoice'), voiceBy]] : []),
            [t('doesLocal'), 'here'],
          ] as [string, 'free' | 'own' | 'broken' | 'here'][]).map(([what, by]) => (
            <Row
              key={what}
              title={what}
              aside={<Badge tone={by === 'broken' ? 'danger' : by === 'own' ? 'accent' : 'neutral'} size="md">
                {t(by === 'own' ? 'byOwn' : by === 'free' ? 'byFree' : by === 'here' ? 'byHere' : 'byNobody')}
              </Badge>}
            />
          ))}
        </Group>
      )}
    </Section>
  );

  const generalTab = (
    <>
      {permsNeedAttention && permissionsSection}

      {accessSection}

      <Section title={t('sectionApp')}>
        <Group>
          <Row
            title={t('language')}
            desc={t('uiLanguageDesc')}
            aside={
              <Select
                value={uiLanguage}
                onChange={(value) => setUiLanguage(value as Language)}
                options={UI_LANGUAGES.map((lang) => ({ value: lang.code, label: lang.nativeName }))}
                className="w-[220px]"
                maxHeight={150}
              />
            }
          />
          <Row
            title={t('startAtLogin')}
            desc={t('startAtLoginDesc')}
            aside={<Toggle enabled={autoStart} onChange={handleAutoStartChange} label={t('startAtLogin')} />}
          />
          {!isLinux() && <QuietApps />}
          <SettingsFile />
        </Group>
      </Section>

      {/* Permissions: at the TOP of this tab while something is missing, down here once granted. */}
      {!permsNeedAttention && permissionsSection}
    </>
  );

  // Everything about texts and screenshots, whichever shortcut they come by.
  const translateTab = (
    <>
      <Section title={t('langTitle')}>
        <Group><LanguagePair of="text" /></Group>
      </Section>
      <Section title={t('sectionTextTranslate')} footnote={t('maxCharsInfo').replace('{max}', MAX_TRANSLATE_CHARS.toLocaleString(uiLanguage))}>
        <Group>
          <Row
            title={t('doneBy')}
            desc={onFreeServer ? t('accessFree') : t('statusOwnKey').replace('{provider}', AI_PROVIDERS[provider].name.split(' ')[0])}
            aside={<button type="button" onClick={() => setActiveTab('general')} className={btnSecondary}>{t('changeIt')}</button>}
          />
            <Row
              title={t('modelTranslates')}
              desc={
                isServer ? t('modelAutoDesc')
                  : modelsLoading ? <span className="inline-flex items-center gap-1.5"><Loader2 size={12} className="animate-spin" /> {t('modelsFetching')}</span>
                  : fetchedModels.length > 0 ? <span className="inline-flex items-center gap-1.5 text-accent-ink font-medium"><CheckCircle2 size={12} /> {fetchedModels.length} {t('modelsLoadedLive')}</span>
                  : (provider === 'custom' ? t('enterKeyBaseUrlToLoadModels') : t('enterKeyToLoadModels'))
              }
              aside={
                provider === 'custom' && availableModels.length === 0 ? (
                  <input
                    type="text"
                    value={customModel}
                    onChange={(e) => setCustomModel(e.target.value)}
                    placeholder={t('modelPlaceholder')}
                    className={`${fieldClass} w-[240px]`}
                  />
                ) : (
                  <Select
                    value={provider === 'custom' ? customModel : model}
                    onChange={(value) => { console.log('[Settings] Model:', value); (provider === 'custom' ? setCustomModel : setModel)(value); }}
                    options={availableModels.map((m) => ({
                      value: m.id,
                      label: m.id === 'auto' ? t('modelAuto') : m.name,
                      description: m.id === 'offline-nllb' ? t('mtOfflineDesc') : undefined,
                      icon: m.id === 'offline-nllb' ? <HardDrive size={13} /> : undefined,
                    }))}
                    className={isServer ? 'w-[200px]' : 'w-[240px]'}
                    maxHeight={240}
                    searchable
                  />
                )
              }
            />
        </Group>
      </Section>
      {readsPictures() && prefs.screenshotEnabled && (
        <Section title={t('histKindScreenshot')}>
          <Group>
                          <Row
                title={t('screenshotTakes')}
                desc={
                  <>
                    {t(prefs.screenshotOnePress ? 'screenshotWindowDesc' : isMac ? 'screenshotAreaDescMac' : 'screenshotAreaDesc')}
                    {prefs.screenshotOnePress && (
                      <span className="mt-1.5 flex items-center gap-1.5">
                        {withShift(prefs.screenshotShortcut) ? (
                          <>
                            {t('screenshotOnePressRegion')}
                            <Keys shortcut={withShift(prefs.screenshotShortcut) ?? ''} />
                          </>
                        ) : (
                          t('screenshotOnePressNoRegion')
                        )}
                      </span>
                    )}
                  </>
                }
                aside={
                  <Segmented
                    className="w-[260px]"
                    value={prefs.screenshotOnePress ? 'window' : 'area'}
                    onChange={(v) => setPref('screenshotOnePress', v === 'window')}
                    options={[
                      { value: 'area', label: t('screenshotArea'), icon: <Crop size={13} /> },
                      { value: 'window', label: t('screenshotWindow'), icon: <AppWindow size={13} /> },
                    ]}
                  />
                }
              />
          </Group>
        </Section>
      )}
      <Section title={t('sectionWhileTranslating')} footnote={loadingEnabled ? t('loadingWarning') : undefined}>
        <Group>
          <Row title={t('loadingIndicator')} desc={t('loadingIndicatorDesc')} aside={<Toggle enabled={loadingEnabled} onChange={setLoadingEnabled} label={t('loadingIndicator')} />} />
          {loadingEnabled && (
            <Row
              title={t('loadingPositionRow')}
              aside={
                <Segmented
                  className="w-[340px]"
                  value={prefs.loadingPosition}
                  onChange={(v) => setPref('loadingPosition', v)}
                  options={[
                    { value: 'center', label: t('loadingPosCenter') },
                    { value: 'voice', label: t('loadingPosVoice') },
                  ]}
                />
              }
            />
          )}
          {!isLinux() && <Row title={t('soundFeedback')} desc={t('soundFeedbackDesc')} aside={<Toggle enabled={soundEnabled} onChange={setSoundEnabled} label={t('soundFeedback')} />} />}
          {!isLinux() && soundEnabled && (
            <Row title={t('soundVolume')} desc={t('soundVolumeDesc')} aside={<SoundVolume value={prefs.soundVolume} onChange={(v) => setPref('soundVolume', v)} sound="Glass" />} />
          )}
        </Group>
      </Section>
    </>
  );

  const voiceTab = (
    <div className={`space-y-6 transition-opacity ${dimmed}`}>
      <Section>
        <Group>
          <Row
            title={t('voiceInput')}
            desc={t('voiceInputDesc')}
            aside={<Toggle enabled={voiceEnabled} onChange={setVoiceEnabled} label={t('voiceInput')} />}
          />
        </Group>
      </Section>

      {voiceEnabled && (
        <Section title={t('langTitle')} footnote={t('langSpokenToDesc')}>
          <Group><LanguagePair of="voice" /></Group>
        </Section>
      )}

      {voiceEnabled && (
      <Section title={t('sectionSpeech')}>
        <Group>
            <Row
              title={t('sttEngine')}
              desc={sttOptions.find((o) => o.value === voiceSttEngine)?.description}
              aside={<Select value={voiceSttEngine} onChange={chooseEngine} options={sttOptions.map(({ note, description: _, ...o }) => ({ ...o, description: note }))} className="w-[220px]" maxHeight={420} menuWidth={300} />}
            >
              {/* Offline model chosen but not installed -> inline download */}
              {engineModel in LOCAL_STT_MODELS && sttReady[engineModel] === false && (
                <div className="mt-2.5">
                  {sttDl[engineModel] ? (
                    <div>
                      <div className="flex justify-between text-[11px] text-ink-2 mb-1">
                        <span>{t('sttDownloading')}</span>
                        <span className="tabular-nums">{Math.round(sttDl[engineModel].received / 1048576)} / {Math.max(1, Math.round(sttDl[engineModel].total / 1048576))} MB</span>
                      </div>
                      <div className="h-1.5 bg-group-2 rounded-full overflow-hidden">
                        <div className="h-full bg-accent rounded-full transition-all" style={{ width: `${Math.min(100, (sttDl[engineModel].received / Math.max(1, sttDl[engineModel].total)) * 100)}%` }} />
                      </div>
                    </div>
                  ) : (
                    <button type="button" onClick={() => downloadStt(engineModel)} className={btnSecondary}>
                      <Download size={14} /> {t('sttDownloadCta').replace('{size}', LOCAL_STT_MODELS[engineModel]?.size ?? '')}
                    </button>
                  )}
                </div>
              )}
              {/* Explicit BYOK engine without a key -> inline key field (same store as the
                  translation provider: one key feeds translate AND voice) */}
              {(voiceSttEngine === 'groq' || voiceSttEngine === 'openai') && !(apiKeys[voiceSttEngine as 'groq' | 'openai'] || '').trim() && (
                <input
                  type="password"
                  placeholder={t('sttKeyPlaceholder').replace('{provider}', voiceSttEngine === 'groq' ? 'Groq' : 'OpenAI')}
                  onChange={(e) => setApiKeyFor(voiceSttEngine as 'groq' | 'openai', e.target.value.trim() || null)}
                  className={`${fieldClass} mt-2.5 font-mono text-[12px]`}
                />
              )}
            </Row>
            <>
              {/* Live dictation (Beta): the language of its model and the switch are one thing. The
                  switch only arms once a model is on disk. */}
              <Row
                title={<span title={t('voiceLiveHint')}>{t('voiceLiveShort')}</span>}
                badge={<Badge>Beta</Badge>}
                desc={t('voiceLiveShortDesc')}
                aside={<>
                  <Select
                    value={followWanted || (follows && !liveWanted) ? AUTO_LIVE : liveShown}
                    ariaLabel={t('voiceLiveLang')}
                    onChange={(v) => {
                      if (v === AUTO_LIVE) { followSpoken(); return; }
                      setFollowWanted(false);
                      const model = liveModelOf(v);
                      if (sttReady[model]) switchLive(model);
                      else setLiveWanted(model === liveUsed && !follows ? null : model);
                    }}
                    options={liveOptions}
                    className="w-[165px]"
                    maxHeight={320}
                    menuWidth="fit"
                  />
                  {sttReady[liveUsed] === undefined ? (
                    // Status check still in flight: a Toggle here would arm live mode with no model.
                    <Loader2 size={14} className="text-ink-3 animate-spin" />
                  ) : sttReady[liveUsed] && (
                    <Toggle
                      enabled={voiceLiveMode}
                      label={t('voiceLiveShort')}
                      onChange={(on) => {
                        keepLive();
                        setVoiceLiveMode(on);
                        // The engine beside it is meant as it stands: it goes on writing the result.
                        if (on) setPref('voiceEngineMeant', true);
                        // Without it there would be nothing to paste.
                        if (!on && voiceSttEngine === INSTANT_ENGINE) setVoiceSttEngine('auto');
                        // Load now, while the user is still in Settings, rather than on the
                        // first shortcut press when they are already talking.
                        if (on) void warmLive(liveUsed).catch(() => { /* first use will load it */ });
                        else void releaseLive().catch(() => { /* */ });
                      }}
                    />
                  )}
                </>}
              >
                {/* The model of the chosen language is not here yet. */}
                {sttReady[liveShown] === false && engineModel !== liveShown && <div className="mt-2.5">{liveDownload}</div>}
              </Row>
            </>
        </Group>
      </Section>
      )}

      {voiceEnabled && (
        <>
          <Section title={t('sectionRecording')}>
            <Group>
              <Row
                title={t('voiceShortcutMode')}
                desc={t(voiceHoldToTalk ? 'voiceHoldHint' : 'voiceTapHint')}
                aside={
                  <Segmented
                    className="w-[300px]"
                    value={voiceHoldToTalk ? 'hold' : 'tap'}
                    onChange={(v) => setVoiceHoldToTalk(v === 'hold')}
                    options={[
                      { value: 'tap', label: t('voiceTapLabel'), icon: <Pointer size={13} /> },
                      { value: 'hold', label: t('voiceHoldLabel'), icon: <Hand size={13} /> },
                    ]}
                  />
                }
              />
              <Row
                title={t('voiceStopMode')}
                badge={voiceAutoStop ? <Badge>Beta</Badge> : undefined}
                desc={t(voiceAutoStop ? 'voiceAutoHint' : 'voiceManualHint')}
                aside={
                  <Segmented
                    className="w-[300px]"
                    value={voiceAutoStop ? 'auto' : 'manual'}
                    onChange={(v) => setVoiceAutoStop(v === 'auto')}
                    options={[
                      { value: 'manual', label: t('voiceManualLabel'), title: t('voiceManualDesc') },
                      { value: 'auto', label: t('voiceAutoStopLabel'), title: t('voiceAutoStopDesc') },
                    ]}
                  />
                }
              />
              {voiceAutoStop && (
              <SilencePause value={voiceSilenceSec} onChange={setVoiceSilenceSec} />
              )}
              <Row
                title={t('voiceMaxLabel')}
                desc={t('voiceMaxHint')}
                aside={
                  <div title={t('voiceMaxDesc')}>
                    <Select
                      value={String(voiceMaxMinutes)}
                      onChange={(v) => {
                        const n = parseInt(v, 10);
                        if (Number.isFinite(n)) setVoiceMaxMinutes(Math.min(15, Math.max(1, n)));
                      }}
                      options={[...new Set([1, 2, 3, 5, 10, 15, voiceMaxMinutes])].sort((a, b) => a - b).map((m) => ({ value: String(m), label: `${m} ${t('voiceMaxMinutes')}` }))}
                      className="w-[120px]"
                      minWidth={120}
                      maxHeight={220}
                    />
                  </div>
                }
              />
            </Group>
          </Section>

          <Section title={t('macMicrophone')}>
            <Group>
              <MicCheck
                desc={lastMicUsed ? `${t('micLastUsed')}: ${lastMicUsed}` : t('micDeviceHint')}
                picker={
                  <div title={t('micDeviceDesc')}>
                    {nativeMics.length > 0 ? (
                      <Select
                        value={prefs.micDeviceName}
                        onChange={chooseMicByName}
                        options={[
                          { value: '', label: t('micDeviceDefault'), description: defaultMicName || undefined, icon: <Mic size={14} /> },
                          ...nativeMics.map((m) => ({
                            value: m.name,
                            label: m.name,
                            description: t(m.builtIn ? 'micBuiltIn' : m.virtualInput ? 'micLoopback' : 'micOutside'),
                            icon: <Mic size={14} />,
                          })),
                          ...(prefs.micDeviceName && !nativeMics.some((m) => m.name === prefs.micDeviceName)
                            ? [{ value: prefs.micDeviceName, label: prefs.micDeviceName, description: t('micDeviceMissing'), icon: <Mic size={14} /> }]
                            : []),
                        ]}
                        className="w-[260px] max-[940px]:w-[220px]"
                        maxHeight={300}
                        menuWidth="fit"
                      />
                    ) : (
                    <Select
                      value={micDeviceId}
                      onChange={setMicDeviceId}
                      options={[
                        { value: '', label: t('micDeviceDefault'), description: defaultMicName || undefined, icon: <Mic size={14} /> },
                        ...micList.map((m) => ({ value: m.id, label: m.label, icon: <Mic size={14} /> })),
                        ...(micDeviceId && !micList.some((m) => m.id === micDeviceId)
                          ? [{ value: micDeviceId, label: t('micDeviceMissing'), icon: <Mic size={14} /> }]
                          : []),
                      ]}
                      className="w-[260px] max-[940px]:w-[220px]"
                      maxHeight={300}
                      menuWidth="fit"
                    />
                    )}
                  </div>
                }
                device={prefs.micDeviceName}
                boost={!micAutoGain ? 0 : prefs.micBoostDb < 0 ? 'auto' : prefs.micBoostDb}
                onChecked={lookAgain}
                onAuto={() => { setMicAutoGain(true); setPref('micBoostDb', -1); }}
              />
              <MicBoost
                on={micAutoGain}
                db={prefs.micBoostDb}
                mic={micInUse}
                known={micInUse ? knownBoost(micInUse) : null}
                onChange={(on, db) => { setMicAutoGain(on); setPref('micBoostDb', db); }}
              />
            </Group>
          </Section>

          <Section title={t('sectionResult')}>
            <Group>
              <Row
                title={<span title={t('voiceCleanupDesc')}>{t('voiceCleanupShort')}</span>}
                badge={<Badge>Beta</Badge>}
                desc={t('voiceCleanupShortDesc')}
                aside={<Toggle enabled={voiceCleanup} onChange={setVoiceCleanup} label={t('voiceCleanupShort')} />}
              />
              <Row
                title={t('voiceEndPeriod')}
                desc={t(prefs.voiceEndPeriod === 'add' ? 'voiceEndPeriodAddDesc' : prefs.voiceEndPeriod === 'remove' ? 'voiceEndPeriodRemoveDesc' : 'voiceEndPeriodAsisDesc')}
                aside={
                  <Segmented
                    className="w-[300px]"
                    value={prefs.voiceEndPeriod}
                    onChange={(v) => setPref('voiceEndPeriod', v as 'asis' | 'add' | 'remove')}
                    options={[
                      { value: 'asis', label: t('voiceEndPeriodAsis') },
                      { value: 'add', label: t('voiceEndPeriodAdd') },
                      { value: 'remove', label: t('voiceEndPeriodRemove') },
                    ]}
                  />
                }
              />
              {isMac && (
                <Row
                  title={t('voiceReturn')}
                  desc={t(prefs.voiceReturn === 'stay' ? 'voiceReturnStayDesc' : 'voiceReturnThereDesc')}
                  aside={
                    <Segmented
                      className="w-[300px]"
                      value={prefs.voiceReturn}
                      onChange={(v) => setPref('voiceReturn', v)}
                      options={[{ value: 'there', label: t('voiceReturnThere') }, { value: 'stay', label: t('voiceReturnStay') }]}
                    />
                  }
                />
              )}
              <QuickTexts />
              {/* Correction dictionary — collapsible so it doesn't dominate the section */}
              <div>
                <button
                  type="button"
                  onClick={() => setDictOpen((v) => !v)}
                  className="w-full flex items-center gap-3 px-3.5 py-2.5 min-h-[44px] text-left"
                  aria-expanded={dictOpen}
                >
                  <span className="flex-1 min-w-0">
                    <span className="block text-[13px] leading-[1.35] text-ink">
                      {t('voiceDictLabel')}
                      {voiceCorrections.length > 0 && <span className="text-ink-2"> ({voiceCorrections.length})</span>}
                    </span>
                    {!dictOpen && <span className="mt-0.5 block text-[11.5px] leading-[1.45] text-ink-2">{t('voiceDictShort')}</span>}
                  </span>
                  <ChevronRight size={14} className={`text-ink-3 transition-transform ${dictOpen ? 'rotate-90' : ''}`} />
                </button>
                {dictOpen && (
                  <div className="px-3.5 pb-3 space-y-2">
                    <p className="text-[11.5px] text-ink-2">{t('voiceDictDesc')}</p>
                    {/* Add-row PINNED ABOVE the list; new entries are prepended so they appear here. */}
                    <div className="flex items-center gap-2">
                      <input
                        value={corrFrom}
                        onChange={(e) => setCorrFrom(e.target.value)}
                        placeholder={t('voiceDictFrom')}
                        maxLength={60}
                        className={`${fieldClass} flex-1 min-w-0`}
                      />
                      <span className="text-ink-3">→</span>
                      <input
                        value={corrTo}
                        onChange={(e) => setCorrTo(e.target.value)}
                        placeholder={t('voiceDictTo')}
                        maxLength={60}
                        onKeyDown={(e) => {
                          if (e.key === 'Enter' && corrTo.trim()) {
                            setVoiceCorrections([{ from: corrFrom.trim(), to: corrTo.trim() }, ...voiceCorrections]);
                            setCorrFrom(''); setCorrTo('');
                          }
                        }}
                        className={`${fieldClass} flex-1 min-w-0`}
                      />
                      <button
                        type="button"
                        disabled={!corrTo.trim() || voiceCorrections.length >= 100}
                        onClick={() => {
                          setVoiceCorrections([{ from: corrFrom.trim(), to: corrTo.trim() }, ...voiceCorrections]);
                          setCorrFrom(''); setCorrTo('');
                        }}
                        className={`${btnPrimary} w-7 !px-0`}
                        aria-label="+"
                      >
                        +
                      </button>
                    </div>
                    {voiceCorrections.length > 5 && (
                      <input
                        value={dictQuery}
                        onChange={(e) => setDictQuery(e.target.value)}
                        placeholder={t('voiceDictSearch')}
                        className={fieldClass}
                      />
                    )}
                    {voiceCorrections.length > 0 && (
                      <div className="space-y-1 max-h-56 overflow-y-auto pr-1">
                        {voiceCorrections
                          .map((c, i) => ({ c, i }))
                          .filter(({ c }) => {
                            const q = dictQuery.trim().toLowerCase();
                            return !q || c.from.toLowerCase().includes(q) || c.to.toLowerCase().includes(q);
                          })
                          .map(({ c, i }) => (
                            <div key={i} className="flex items-center gap-2 text-[12px]">
                              <input
                                value={c.from}
                                maxLength={60}
                                placeholder={t('voiceDictHint')}
                                onChange={(e) => setVoiceCorrections(voiceCorrections.map((x, j) => (j === i ? { ...x, from: e.target.value } : x)))}
                                className="flex-1 min-w-0 h-6 px-2 bg-group-2 border border-transparent focus:border-accent rounded-[5px] text-ink placeholder:text-ink-3 outline-none"
                              />
                              <span className="text-ink-3">→</span>
                              <input
                                value={c.to}
                                maxLength={60}
                                onChange={(e) => setVoiceCorrections(voiceCorrections.map((x, j) => (j === i ? { ...x, to: e.target.value } : x)))}
                                className="flex-1 min-w-0 h-6 px-2 bg-group-2 border border-transparent focus:border-accent rounded-[5px] text-accent-ink outline-none"
                              />
                              <button
                                type="button"
                                onClick={() => setVoiceCorrections(voiceCorrections.filter((_, j) => j !== i))}
                                className="p-1 text-ink-3 hover:text-danger transition-colors"
                                title={t('voiceDictRemove')}
                                aria-label={t('voiceDictRemove')}
                              >
                                <X size={13} />
                              </button>
                            </div>
                          ))}
                      </div>
                    )}
                  </div>
                )}
              </div>
            </Group>
          </Section>

          {!isLinux() && <Section title={t('sectionSounds')}>
            <Group>
              <Row title={t('voiceSound')} desc={t('voiceSoundDesc')} aside={<Toggle enabled={voiceSoundEnabled} onChange={setVoiceSoundEnabled} label={t('voiceSound')} />} />
              {voiceSoundEnabled && (
                <>
                  <Row
                    title={t('voiceStartSound')}
                    desc={t('voiceStartSoundDesc')}
                    aside={<SoundPicker value={prefs.voiceStartSound} onChange={(v) => setPref('voiceStartSound', v)} type="start" />}
                  />
                  <Row
                    title={t('voiceDoneSound')}
                    desc={t('voiceDoneSoundDesc')}
                    aside={<SoundPicker value={prefs.voiceDoneSound} onChange={(v) => setPref('voiceDoneSound', v)} type="success" />}
                  />
                  <Row
                    title={t('soundVolume')}
                    desc={t('soundVolumeDesc')}
                    aside={<SoundVolume value={prefs.soundVolume} onChange={(v) => setPref('soundVolume', v)} sound={prefs.voiceStartSound} />}
                  />
                </>
              )}
            </Group>
          </Section>}
        </>
      )}
    </div>
  );

  const shortcutsTab = (
    <div className="space-y-6">
      <Section title={t('sectionTextTranslate')} footnote={t('shortcutsTextNote')}>
        <Group>
          <Row title={t('translateReplace')} desc={t('translateReplaceDesc')} aside={shortcutControl('translate', shortcut)}>{shortcutStage('translate')}</Row>
          <Row title={t('translatePopup')} desc={t('translatePopupDesc')} aside={shortcutControl('popup', popupShortcut)}>{shortcutStage('popup')}</Row>
          <Row title={t('enhanceMode')} desc={t('enhanceModeOff')} aside={shortcutControl('enhance', enhanceShortcut)}>{shortcutStage('enhance')}</Row>
          <Row title={t('pasteLastLabel')} badge={<Badge>{t('badgeNew')}</Badge>} desc={t('pasteLastDesc')} aside={shortcutControl('pasteLast', prefs.pasteLastShortcut)}>{shortcutStage('pasteLast')}</Row>
          {readsAloud() && <Row title={t('readAloudLabel')} badge={<Badge>{t('badgeNew')}</Badge>} desc={t('readAloudDesc')} aside={shortcutControl('readAloud', prefs.readAloudShortcut)}>{shortcutStage('readAloud')}</Row>}
        </Group>
      </Section>

      <Section title={t('tabVoice')} footnote={voiceEnabled ? t('voiceShortcutsNote') : undefined}>
        {voiceEnabled ? (
          <Group>
            <Row title={t('voiceTranslateLabel')} desc={t('voiceTranslateRowDesc')} aside={shortcutControl('voice', voiceShortcut)}>{shortcutStage('voice')}</Row>
            <Row title={t('voiceOriginalLabel')} desc={t('voiceOriginalRowDesc')} aside={shortcutControl('voiceOriginal', voiceOriginalShortcut)}>{shortcutStage('voiceOriginal')}</Row>
            <Row title={t('voiceEditLabel')} badge={<Badge>{t('badgeNew')}</Badge>} desc={t('voiceEditRowDesc')} aside={shortcutControl('voiceEdit', prefs.voiceEditShortcut)}>{shortcutStage('voiceEdit')}</Row>
          </Group>
        ) : (
          <Group>
            <Row
              title={t('voiceEnableInGeneral')}
              aside={<button onClick={() => setActiveTab('voice')} className={btnLink}>{t('tabVoice')} →</button>}
            />
          </Group>
        )}
      </Section>

      {!isLinux() && (
        <Section title={t('homeScreen')} footnote={readsPictures() ? t('screenshotNote') : undefined}>
          <Group>
            {subtitles && <Row title={t('subtitlesLabel')} badge={<Badge>{t('badgeNew')}</Badge>} desc={t('subtitlesDesc')} aside={shortcutControl('subtitles', prefs.subtitlesShortcut)}>{shortcutStage('subtitles')}</Row>}
            {readsPictures() && <Row title={t('screenTextLabel')} badge={<Badge>{t('badgeNew')}</Badge>} desc={t('screenTextDesc')} aside={shortcutControl('screenText', prefs.screenTextShortcut)}>{shortcutStage('screenText')}</Row>}
            {readsPictures() && <>
            <Row
              title={t('screenshotTranslate')}
              desc={t('screenshotTranslateDesc')}
              aside={
                <>
                  {prefs.screenshotEnabled && shortcutControl('screenshot', prefs.screenshotShortcut)}
                  <Toggle enabled={prefs.screenshotEnabled} onChange={setScreenshotEnabled} label={t('screenshotTranslate')} />
                </>
              }
            >
              {shortcutStage('screenshot')}
            </Row>
            {prefs.screenshotEnabled && screenOk === false && (
              <Row
                title={t('screenshotPermission')}
                desc={t('screenshotPermissionNeeded')}
                badge={<Badge tone="warn" dot>{t('permMissing')}</Badge>}
                aside={<button type="button" className={btnPrimary} onClick={() => void askScreen()}>{t('screenshotAllow')}</button>}
              />
            )}
            </>}
          </Group>
        </Section>
      )}

      {/* Mouse buttons and single keys need a system-wide hook, which Linux has none of here. */}
      {!isLinux() && <Section title={t('shortcutTipTitle')}>
        <ul className="space-y-1.5 px-px text-[12px] leading-[1.5] text-ink-2">
          <li className="flex gap-2"><Mouse size={13} className="mt-[2.5px] shrink-0" />{t('mouseTipDesc')}</li>
          <li className="flex gap-2"><Keyboard size={13} className="mt-[2.5px] shrink-0" />{t('modTapTipDesc')}</li>
        </ul>
      </Section>}
    </div>
  );

  const positions = [
    { value: 'top', label: t('positionTop') },
    { value: 'center', label: t('positionCenter') },
    { value: 'bottom', label: t('positionBottom') },
    // Kept visible while selected even with no notch connected (lid closed): a saved choice
    // must not vanish from the control that shows it.
    ...(notchAvailable || voicePopupPosition === 'notch' ? [{ value: 'notch', label: t('positionNotch') }] : []),
  ];

  const big = prefs.popupSize !== 'compact';
  // How much of the tiny screens below it covers.
  const [notchPart, popupPart] = prefs.popupSize === 'big' ? ['w-[62%] h-[30%]', 'w-[62%] h-[28%]'] : prefs.popupSize === 'medium' ? ['w-[55%] h-[21%]', 'w-[52%] h-[20%]'] : ['w-[48%] h-[11%]', 'w-[42%] h-[12%]'];
  const tinyWave = (place: string) => (
    <span className={`absolute flex items-center justify-between ${place}`}>
      {[30, 55, 90, 60, 35, 70, 100, 65, 40, 80, 50, 25, 60, 85, 45, 30].map((tall, i) => (
        <i key={i} className="w-px rounded-full bg-white" style={{ height: `${tall}%` }} />
      ))}
    </span>
  );

  const appearanceTab = (
    <div className="space-y-6">
      <Group>
        <Row
          title={t('theme')}
          desc={t('themeDesc')}
          aside={
            <Segmented<ThemePref>
              className="w-[300px]"
              value={themePref}
              onChange={setThemePref}
              options={[
                { value: 'system', label: t('themeSystem'), icon: <Monitor size={13} /> },
                { value: 'light', label: t('themeLight'), icon: <Sun size={13} /> },
                { value: 'dark', label: t('themeDark'), icon: <Moon size={13} /> },
              ]}
            />
          }
        />
        <SkinPicker />
        <Row
          title={t('font')}
          aside={
            <Select
              value={uiFont}
              onChange={setUiFont}
              options={FONT_OPTIONS.map((f) => ({ value: f.id, label: f.id === 'system' ? t('fontSystem') : f.name }))}
              className="w-[220px]"
            />
          }
        />
        <TextSize value={uiScale} onChange={setUiScale} />
      </Group>

      <MascotCard />

      <Section
        title={t('sectionVoicePopup')}
        footnote={voicePopupPosition !== 'notch' ? undefined
          : big ? t(isMac ? 'positionNotchHintBig' : 'positionNotchHintBigWin')
          : t(isMac ? 'positionNotchHint' : 'positionNotchHintWin')}
      >
        <Group>
          <Row
            title={t('voicePopupSize')}
            desc={t('voicePopupSizeDesc')}
            aside={
              <Segmented
                className="w-[270px]"
                value={prefs.popupSize}
                onChange={(v) => setPref('popupSize', v)}
                options={[{ value: 'compact', label: t('sizeCompact') }, { value: 'medium', label: t('sizeMedium') }, { value: 'big', label: t('sizeBig') }]}
              />
            }
          />
          {big && (
            <Row
              title={t('voicePopupMovable')}
              desc={t(!prefs.voicePopupMovable ? 'voicePopupMovableDesc' : voicePopupPosition === 'notch' ? 'voicePopupMovableNotch' : 'voicePopupMovableOn')}
              aside={<>
                {prefs.voicePopupMovable && readPlace() && (
                  <button type="button" onClick={() => { savePlace(null); lookAgain(); }} className={btnGhost}>{t('voicePopupPutBack')}</button>
                )}
                <Toggle enabled={prefs.voicePopupMovable} onChange={(v) => setPref('voicePopupMovable', v)} label={t('voicePopupMovable')} />
              </>}
            />
          )}
          <PopupSkinRow part="voice" />
          <LookPicker value={prefs.popupLook} onChange={(v) => setPref('popupLook', v)} />
          <PopupSkinRow part="text" />
          {prefs.popupLook !== 'wave' && (
            <Row
              title={t('loadingLook')}
              desc={t('loadingLookDesc')}
              aside={
                <Segmented
                  className="w-[270px]"
                  value={prefs.loadingRides ? 'same' : 'plain'}
                  onChange={(v) => setPref('loadingRides', v === 'same')}
                  options={[{ value: 'plain', label: t('lookWave') }, { value: 'same', label: t('loadingLookSame') }]}
                />
              }
            />
          )}
          <div className="p-2.5 grid gap-2" role="radiogroup" aria-label={t('voicePopupPosition')} style={{ gridTemplateColumns: `repeat(${positions.length}, minmax(0, 1fr))` }}>
            {positions.map((p) => {
              const on = voicePopupPosition === p.value;
              const notch = p.value === 'notch';
              return (
                <button
                  key={p.value}
                  type="button"
                  role="radio"
                  aria-checked={on}
                  onClick={() => { setVoicePopupPosition(p.value); savePlace(null); lookAgain(); }}
                  className={`vt-press rounded-[9px] border p-1.5 text-left ${
                    on ? 'border-accent bg-accent-soft shadow-[inset_0_0_0_1px_rgb(var(--c-accent))]' : 'border-line-strong bg-field hover:border-ink-3/60'
                  }`}
                >
                  {/* A tiny screen showing where the pill appears. */}
                  <div className="relative aspect-[2] rounded-[5px] overflow-hidden bg-gradient-to-b from-[rgb(var(--c-desk-a))] to-[rgb(var(--c-desk-b))]">
                    {(notch || isMac) && (
                      <div className={`absolute left-1/2 top-0 -translate-x-1/2 bg-black rounded-b-[4px] ${notch ? notchPart : 'w-[25%] h-[6%]'}`}>
                        {notch && (big ? tinyWave('inset-x-[8%] bottom-[14%] h-[50%]') : <span className="absolute left-[12%] top-1/2 -translate-y-1/2 w-1 h-1 rounded-full bg-rec" />)}
                      </div>
                    )}
                    {!notch && (
                      <div
                        className={`absolute left-1/2 -translate-x-1/2 bg-[#1c1c1e]/90 ${popupPart} ${big ? 'rounded-[4px]' : 'rounded-full flex items-center pl-[6%]'} ${
                          p.value === 'top' ? 'top-[11%]' : p.value === 'center' ? 'top-1/2 -translate-y-1/2' : 'bottom-[9%]'
                        }`}
                      >
                        {big ? tinyWave('inset-x-[8%] inset-y-[18%]') : <span className="w-1 h-1 rounded-full bg-rec" />}
                      </div>
                    )}
                  </div>
                  <div className="flex items-center justify-center gap-1.5 pt-1.5 text-[12.5px] text-ink">
                    {on ? <CheckCircle2 size={14} className="text-accent" /> : <Circle size={14} className="text-line-strong" />}
                    <span className={on ? 'font-medium' : ''}>{p.label}</span>
                  </div>
                </button>
              );
            })}
          </div>
        </Group>
      </Section>

    </div>
  );

  // All of it fits the window as it opens: 820 px high, a warning on top included.
  const aboutTab = (
    <div className="space-y-6">
      <Section>
        <Group>
          <div className="flex flex-wrap items-center gap-x-3.5 gap-y-2.5 px-3.5 py-3.5">
            <img src={logo} alt="" className="h-11 w-11 shrink-0 rounded-[11px]" draggable={false} />
            <div className="min-w-[180px] flex-1">
              <div className="font-brand text-[15px] font-bold leading-tight text-ink">VibeTranslate</div>
              <div className="mt-0.5 text-[12px] text-ink-2">
                {t('versionLabel').replace('{v}', appVersion)}
                {(update?.waiting || update?.checkedAt) && ` · ${update.waiting ? t('aboutWaiting').replace('{v}', update.waiting) : t('aboutLatest')}`}
              </div>
            </div>
            <div className="flex shrink-0 gap-2">
              <button onClick={() => setShowChangelog(true)} className={btnSecondary}>{t('whatsNew')}</button>
              {update?.waiting ? (
                <button onClick={update.show} className={btnPrimary}><Download size={13} />{t('updateNow')}</button>
              ) : (
                <button onClick={() => { void handleCheckForUpdates(); }} disabled={checkingUpdate || !onCheckForUpdates} className={btnSecondary}>
                  <RefreshCw size={13} className={checkingUpdate ? 'animate-spin' : ''} />
                  {checkingUpdate ? t('checkingUpdate') : t('checkForUpdates')}
                </button>
              )}
            </div>
          </div>
          <p className="px-3.5 py-3 text-[13px] leading-[1.55] text-ink-2 text-pretty">{t('aboutApp')}</p>
          <Row
            title={t('autoUpdateLabel')}
            desc={update?.checkedAt ? t('aboutChecked').replace('{when}', new Date(update.checkedAt).toLocaleString(uiLanguage, { day: 'numeric', month: 'long', hour: '2-digit', minute: '2-digit' })) : t('autoUpdateDesc')}
            aside={<Toggle enabled={autoUpdateCheck} onChange={setAutoUpdateCheck} label={t('autoUpdateLabel')} />}
          />
          <div className="flex flex-wrap gap-2 px-3.5 py-2.5">
            {([
              ['aboutSite', 'aboutSiteDesc', 'https://vibetranslate.web.id'],
              ['aboutCode', 'aboutCodeDesc', 'https://github.com/RobithYusuf/vibetranslate'],
              ['aboutParts', 'aboutPartsDesc', 'https://github.com/RobithYusuf/vibetranslate/blob/main/src-tauri/resources/THIRD-PARTY-NOTICES.md'],
            ] as const).map(([title, desc, url]) => (
              <button key={title} onClick={() => { void openShell(url); }} title={t(desc)} className={btnSecondary}>{t(title)}<ExternalLink size={13} /></button>
            ))}
          </div>
        </Group>
      </Section>

      <Section title={t('aboutData')}>
        <Group>
          <Row title={t('aboutSent')} desc={t('aboutSentDesc')} />
          <Row title={t('tabHistory')} desc={t('aboutHistoryDesc')} aside={<button onClick={() => setActiveTab('history')} className={btnSecondary}>{t('aboutOpenHistory')}</button>} />
        </Group>
      </Section>

      {/* Diagnostics: report a problem with the safe event log. */}
      <Section title={t('reportProblem')} footnote={t('diagDesc')}>
        <Group>
          <div className="p-3.5 space-y-3">
            <textarea
              value={diagNote}
              onChange={(e) => setDiagNote(e.target.value.slice(0, 2000))}
              placeholder={t('diagNotePlaceholder')}
              rows={2}
              className={`${fieldClass} h-auto py-2 resize-none leading-[1.45]`}
            />
            <div className="flex flex-wrap items-center gap-2">
              <button onClick={() => { void sendDiagnostics(); }} disabled={diagState === 'sending'} className={btnPrimary}>
                {diagState === 'sending' ? <Loader2 size={13} className="animate-spin" /> : <Send size={13} />}
                {diagState === 'sending' ? t('diagSending') : t('diagSend')}
              </button>
              <button onClick={() => { void copyDiagnostics(); }} className={btnSecondary}>
                {diagState === 'copied' ? <Check size={13} /> : <Copy size={13} />}
                {diagState === 'copied' ? t('diagCopied') : t('diagCopy')}
              </button>
              <button onClick={() => { void diagOpenFolder().catch(() => {}); }} className={btnSecondary}>
                <FolderOpen size={13} /> {t('diagOpenFolder')}
              </button>
              <button onClick={() => { void diagClear().catch(() => {}); setDiagRefId(''); }} className={btnGhost}>
                {t('diagClear')}
              </button>
            </div>
            {diagRefId && (
              <div className="flex items-center gap-2 rounded-[8px] bg-accent-soft px-3 py-2 text-[12.5px] text-accent-ink">
                <CheckCircle2 size={14} className="shrink-0" />
                <span>{t('diagSent')}</span>
                <span className="font-mono font-semibold select-all">{diagRefId}</span>
              </div>
            )}
            {(diagState === 'failed' || diagState === 'limit') && (
              <div className="flex items-center gap-2 rounded-[8px] bg-warn-soft px-3 py-2 text-[12.5px] text-warn">
                <AlertTriangle size={14} className="shrink-0" /> {t(diagState === 'limit' ? 'diagSendLimit' : 'diagSendFailed')}
              </div>
            )}
          </div>
        </Group>
      </Section>
    </div>
  );

  // ---------------------------------------------------------------- overflow menu (was the File/Edit/View/Help bar)

  const [moreOpen, setMoreOpen] = useState(false);
  const moreButtonRef = useRef<HTMLButtonElement | null>(null);
  const moreMenuRef = useRef<HTMLDivElement | null>(null);
  useEffect(() => {
    if (!moreOpen) return;
    const close = () => setMoreOpen(false);
    document.addEventListener('click', close);
    window.addEventListener('blur', close);
    // Keyboard users land on the first item, as in a native menu.
    moreMenuRef.current?.querySelector<HTMLElement>('[role^="menuitem"]')?.focus();
    return () => {
      document.removeEventListener('click', close);
      window.removeEventListener('blur', close);
    };
  }, [moreOpen]);
  type MoreItem =
    | { type: 'separator' }
    | { type?: 'item'; label: string; action: string; icon: LucideIcon; keys?: string; checked?: boolean; external?: boolean; busy?: boolean; danger?: boolean };
  const keyGlyph = (k: string) => (menuKey === 'Cmd' ? `⌘${k}` : `Ctrl+${k}`);
  const moreItems: MoreItem[] = [
    { label: t('checkForUpdates'), action: 'check-updates', icon: RefreshCw, busy: checkingUpdate },
    { label: t('whatsNew'), action: 'whats-new', icon: ScrollText },
    { type: 'separator' },
    { label: t('reportProblem'), action: 'report', icon: MessageSquare },
    { label: t('visitWebsite'), action: 'website', icon: Globe, external: true },
    // The raw console is a developer's tool: people report a problem from About instead.
    ...(import.meta.env.DEV ? [{ label: t('console'), action: 'toggle-console', icon: SquareTerminal, checked: showConsole }] : []),
    { type: 'separator' },
    { label: t('hideWindow'), action: 'hide', icon: EyeOff, keys: keyGlyph('H') },
    { label: t('quit'), action: 'quit', icon: Power, keys: keyGlyph('Q'), danger: true },
  ];
  // Arrows move between items, Home/End jump, Esc closes and gives focus back to the button.
  const onMoreKey = (e: React.KeyboardEvent<HTMLDivElement>) => {
    const items = Array.from(moreMenuRef.current?.querySelectorAll<HTMLElement>('[role^="menuitem"]') ?? []);
    const at = items.indexOf(document.activeElement as HTMLElement);
    const go = (i: number) => { e.preventDefault(); items[(i + items.length) % items.length]?.focus(); };
    if (e.key === 'ArrowDown') go(at + 1);
    else if (e.key === 'ArrowUp') go(at < 0 ? items.length - 1 : at - 1);
    else if (e.key === 'Home') go(0);
    else if (e.key === 'End') go(items.length - 1);
    else if (e.key === 'Escape' || e.key === 'Tab') {
      e.preventDefault();
      setMoreOpen(false);
      moreButtonRef.current?.focus();
    }
  };

  // ---------------------------------------------------------------- sidebar

  // The picked tab's icon takes its section colour (the same hues as the old tiles).
  const NAV_TINT: Record<Tint, string> = {
    green: 'text-tile-green', indigo: 'text-tile-indigo', orange: 'text-tile-orange', red: 'text-tile-red',
    gray: 'text-ink', purple: 'text-tile-purple', blue: 'text-tile-blue', pink: 'text-tile-pink',
  };
  // What is used, how it is set, and help.
  const NAV_GROUPS = ([
    ['main', t('navGroupMain'), ['home', 'history']],
    ['features', t('navGroupFeatures'), ['translate', 'voice']],
    ['settings', t('navGroupSettings'), ['general', 'shortcuts', 'appearance']],
    ['help', t('navGroupHelp'), ['tutorial', 'about']],
  ] as [string, string, TabType[]][]).map(([id, label, tabs]) => ({ id, label, items: NAV.filter((n) => tabs.includes(n.id)) }));
  // A narrow window keeps the content readable: the sidebar folds to an icon rail.
  const [railMode, setRailMode] = useState(() => typeof window !== 'undefined' && window.innerWidth < 760);
  useEffect(() => {
    const mq = window.matchMedia('(max-width: 759px)');
    const on = () => setRailMode(mq.matches);
    mq.addEventListener('change', on);
    return () => mq.removeEventListener('change', on);
  }, []);
  // The window buttons of macOS end 82 px from the edge whatever the text size; the rail holds them
  // with the same margin on both sides.
  const zoom = scaleValueFor(uiScale);
  const railWidth = isMac ? Math.max(72, Math.round(94 / zoom) - 8) : 60;
  // The picture of a theme needs a corner that is empty: large text fills the sidebar earlier.
  const [roomy, setRoomy] = useState(false);
  useEffect(() => {
    const look = () => setRoomy(window.innerHeight / zoom >= 740);
    look();
    window.addEventListener('resize', look);
    return () => window.removeEventListener('resize', look);
  }, [zoom]);
  // Where the sliding selection sits: measured, since group labels and dividers move rows.
  const navRef = useRef<HTMLElement | null>(null);
  const [navTop, setNavTop] = useState(0);
  useLayoutEffect(() => {
    // offsetTop, not getBoundingClientRect: under the Text size zoom the rect is in zoomed
    // pixels while the transform below is not, which left the selection rows away.
    const el = navRef.current?.querySelector<HTMLElement>('[aria-current="page"]');
    if (!el) return;
    setNavTop(el.offsetTop);
    el.scrollIntoView({ block: 'nearest' });
  }, [activeTab, railMode, uiScale]);
  // Cmd/Ctrl+1..6 jumps to a tab, in sidebar order.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (!(e.metaKey || e.ctrlKey) || e.altKey || e.shiftKey) return;
      const n = Number(e.key);
      if (n >= 1 && n <= NAV.length) { e.preventDefault(); setActiveTab(NAV[n - 1].id); }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  });
  // First run: one sentence translated with the real shortcut says more than a page of settings.
  // "Try it here" in the guide brings it back.
  const [practising, setPractising] = useState(false);

  // ---------------------------------------------------------------- window

  if (settingsLoaded && (practising || !prefs.welcomeDone)) {
    return (
      <Welcome
        permissions={permissionsSection}
        accessibility={isMac && perms ? perms.accessibility : null}
        permsOk={!permsNeedAttention}
        onAllow={() => { void invoke('request_accessibility').catch(() => {}); }}
        onDone={(tab) => {
          setPractising(false);
          setPref('welcomeDone', true);
          if (tab) setActiveTab(tab);
        }}
      />
    );
  }

  return (
    <div className="h-full flex bg-canvas text-ink overflow-hidden">
      <Notices />

      {/* Sidebar: brand, sections, and the master switch for every shortcut. A panel floating
          inside the window, as in macOS 26; on macOS the window buttons sit in its top row
          (the window has no title bar of its own). */}
      <aside style={{ width: railMode ? railWidth : 220 }} className={`shrink-0 flex flex-col my-2 ml-2 rounded-[14px] bg-sidebar border border-line shadow-[0_1px_3px_rgba(0,0,0,0.06)] select-none transition-[width] duration-200 ease-[cubic-bezier(0.2,0,0,1)]`}>
        {isMac && <div data-tauri-drag-region className="h-[34px] shrink-0" />}
        <div data-tauri-drag-region className={`flex shrink-0 items-center gap-2.5 ${isMac ? 'pt-1' : 'pt-4'} pb-4 ${railMode ? 'px-0 justify-center' : 'px-4'}`}>
          <span className="relative w-[30px] h-[30px] rounded-[7px] bg-group-2 border border-line grid place-items-center shrink-0">
            <SkinHat />
            <img src={logoMark} alt="" data-vt-home className="w-[20px] h-[20px] object-contain" draggable={false} />
          </span>
          {!railMode && <div className="min-w-0 flex-1">
            <div className="flex items-center gap-1.5">
              <span className="font-brand text-[15px] font-bold tracking-[-0.01em] text-ink leading-tight">VibeTranslate</span>
              {import.meta.env.DEV && (
                <span title="Running the local dev build (not production)" className="px-1 py-px rounded bg-warn-soft text-warn text-[8.5px] font-bold tracking-wider leading-none">DEV</span>
              )}
            </div>
            <button onClick={() => setShowChangelog(true)} title={t('whatsNew')} className="text-[11.5px] text-ink-2 hover:text-ink leading-tight">
              v{appVersion}
            </button>
          </div>}
          {!railMode && <div className="relative">
            <button
              ref={moreButtonRef}
              onClick={(e) => { e.stopPropagation(); setMoreOpen((v) => !v); }}
              title={t('moreMenu')}
              aria-label={t('moreMenu')}
              aria-haspopup="menu"
              aria-expanded={moreOpen}
              className={`w-6 h-6 grid place-items-center rounded-[5px] transition-colors ${moreOpen ? 'text-ink bg-selected' : 'text-ink-2 hover:text-ink hover:bg-selected/70'}`}
            >
              <MoreHorizontal size={15} />
            </button>
            {moreOpen && (
              <div
                ref={moreMenuRef}
                role="menu"
                aria-label={t('moreMenu')}
                onKeyDown={onMoreKey}
                onClick={(e) => e.stopPropagation()}
                className="vt-pop-corner absolute left-0 top-full mt-1.5 w-[232px] p-1 z-50 rounded-[12px] bg-field/85 backdrop-blur-xl backdrop-saturate-150 border border-line shadow-pop"
              >
                {moreItems.map((item, idx) => item.type === 'separator' ? (
                  <div key={idx} role="separator" className="h-px bg-line my-1 mx-2" />
                ) : (
                  <button
                    key={idx}
                    role={item.checked === undefined ? 'menuitem' : 'menuitemcheckbox'}
                    aria-checked={item.checked}
                    tabIndex={-1}
                    onClick={() => { setMoreOpen(false); void handleMenuAction(item.action); }}
                    className={`group w-full h-[30px] flex items-center gap-2.5 px-2 rounded-[8px] text-[13px] text-ink text-left outline-none transition-colors duration-100 ${
                      item.danger ? 'hover:bg-danger-soft hover:text-danger focus-visible:bg-danger-soft focus-visible:text-danger' : 'hover:bg-selected focus-visible:bg-selected'
                    }`}
                  >
                    <item.icon
                      size={15}
                      strokeWidth={1.8}
                      className={`shrink-0 transition-colors duration-100 ${item.busy ? 'animate-spin' : ''} ${
                        item.danger ? 'text-ink-2 group-hover:text-danger group-focus-visible:text-danger' : 'text-ink-2 group-hover:text-ink group-focus-visible:text-ink'
                      }`}
                    />
                    <span className="flex-1 truncate">{item.label}</span>
                    {item.checked && <Check size={14} strokeWidth={2.4} className="shrink-0 text-accent" />}
                    {item.external && <ExternalLink size={12} strokeWidth={1.9} className="shrink-0 text-ink-3" />}
                    {item.keys && <kbd className="shrink-0 font-sans text-[11.5px] tracking-[0.06em] text-ink-3">{item.keys}</kbd>}
                  </button>
                ))}
              </div>
            )}
          </div>}
        </div>

        {/* Too low for all of them: the list moves, and what is above and below it stays. */}
        <nav ref={navRef} className={`vt-bare relative min-h-0 overflow-y-auto ${railMode ? 'px-2' : 'px-3'}`} aria-label="Settings">
          {NAV_GROUPS.map((g, gi) => (
            <div key={g.id} className={gi ? 'mt-4' : ''}>
              {railMode
                ? (gi > 0 && <div className="mx-2 mb-3 h-px bg-line-strong" aria-hidden="true" />)
                : <div className="px-2 pb-1 text-[10.5px] font-semibold uppercase tracking-[0.06em] text-ink-3">{g.label}</div>}
              <div className="space-y-0.5">
                {g.items.map((n) => {
                  const on = pageOf(activeTab) === n.id;
                  const num = NAV.findIndex((x) => x.id === n.id) + 1;
                  const flagged = (n.id === 'home' && permsNeedAttention) || (n.id === 'voice' && voiceEnabled && isMac && !!perms && !micOk);
                  const Icon = n.icon;
                  return (
                    <button
                      key={n.id}
                      onClick={() => setActiveTab(n.id)}
                      aria-current={on ? 'page' : undefined}
                      aria-label={railMode ? n.label : undefined}
                      title={railMode ? `${n.label}${num < 10 ? `  ${menuKey === 'Cmd' ? '⌘' : 'Ctrl+'}${num}` : ''}` : undefined}
                      className={`group relative z-[1] w-full h-8 flex items-center rounded-[7px] text-[13px] text-left transition-colors duration-150 ${
                        railMode ? 'justify-center' : 'gap-2.5 px-2'
                      } ${on ? 'text-ink font-medium' : 'text-ink-2 hover:text-ink hover:bg-selected/50'}`}
                    >
                      {/* Line icons, quiet until picked: the selected tab is the one in colour. */}
                      <Icon
                        size={16}
                        strokeWidth={on ? 2.1 : 1.8}
                        className={`shrink-0 transition-colors duration-150 ${on ? NAV_TINT[n.tint] : ''}`}
                      />
                      {!railMode && <span className="flex-1 truncate">{n.label}</span>}
                      {flagged ? (
                        <span
                          className={`vt-badge grid place-items-center rounded-full bg-warn text-white font-bold leading-none ${
                            railMode ? 'absolute top-0.5 right-1.5 w-3.5 h-3.5 text-[9px] ring-2 ring-sidebar' : 'w-4 h-4 text-[10px]'
                          }`}
                          aria-label={t('permBadge')}
                          title={t('permBadge')}
                        >!</span>
                      ) : !railMode && num < 10 && ( // there are nine keys
                        <span className="text-[10.5px] text-ink-3 opacity-0 group-hover:opacity-100 transition-opacity duration-150" aria-hidden="true">
                          {menuKey === 'Cmd' ? '⌘' : 'Ctrl+'}{num}
                        </span>
                      )}
                    </button>
                  );
                })}
              </div>
            </div>
          ))}
          {/* The selection slides to the picked tab, wherever its group puts it. */}
          <span
            aria-hidden="true"
            className={`absolute ${railMode ? 'left-2 right-2' : 'left-3 right-3'} top-0 h-8 rounded-[7px] bg-selected transition-transform duration-200 ease-[cubic-bezier(0.2,0,0,1)] motion-reduce:transition-none`}
            style={{ transform: `translateY(${navTop}px)` }}
          />
        </nav>

        {/* What is left of the free use stands at the foot of the open space. In a window too low
            for it, it wraps into a second column, which is out of sight: the list of tabs goes first. */}
        <div className="flex-1 min-h-0 flex flex-col flex-wrap content-start justify-end overflow-clip">
          <div className="w-full h-0" />
          {!railMode && roomy && <SkinCorner />}
          <FreeAllowance translate={onFreeServer} dictate={dictatesFree} rail={railMode} onOpen={setActiveTab} />
        </div>

        {/* The master switch is the last row of the sidebar, on the same lines as the tabs. It speaks
            up only when there is something to say; the words change in place, so nothing moves. */}
        {railMode ? (
          <div className="mx-2 flex shrink-0 justify-center border-t border-line-strong py-3.5" title={appEnabled ? t('masterOn') : t('masterOff')}>
            <Toggle size="sm" enabled={appEnabled} onChange={setAppEnabled} label={t('masterSwitch')} />
          </div>
        ) : (
          <div className="mx-3 shrink-0 border-t border-line-strong py-2">
            <div className="flex h-8 items-center gap-2.5 px-2 text-[13px]">
              <Power size={16} strokeWidth={1.8} className={`shrink-0 transition-colors duration-150 ${appEnabled ? 'text-ink-2' : 'text-ink-3'}`} aria-hidden="true" />
              <div className="min-w-0 flex-1" aria-live="polite">
                {saveStatus !== 'idle' ? (
                  <span key={saveStatus} className="vt-swap block truncate text-ink-2">{saveStatus === 'saving' ? t('saving') : t('saved')}</span>
                ) : appEnabled && permsNeedAttention ? (
                  <button onClick={() => setActiveTab('home')} className="block max-w-full truncate text-left font-medium text-warn hover:underline">{t('permBadge')}</button>
                ) : (
                  <span key={appEnabled ? 'on' : 'off'} className="vt-swap block truncate text-ink-2">{appEnabled ? t('masterOn') : t('masterOff')}</span>
                )}
              </div>
              <Toggle size="sm" enabled={appEnabled} onChange={setAppEnabled} label={t('masterSwitch')} />
            </div>
          </div>
        )}
      </aside>

      {/* Content */}
      <main className={`${showConsole ? 'w-[55%]' : 'flex-1'} min-w-0 flex flex-col bg-canvas`}>
        {/* A readable column: in a maximised or full-screen window the rows stopped stretching
            across the whole display, with their controls a screen away from their labels. The
            scrollbar stays at the window edge. */}
        <div className="px-7">
          <div className="mx-auto w-full max-w-[820px]">
            <PageHeader title={activeLabel} status={headerStatus} />
          </div>
        </div>
        <div ref={panelScrollRef} className="flex-1 min-h-0 overflow-y-auto px-7 pb-7 pt-1">
          <div className="mx-auto w-full max-w-[820px] space-y-6">
          {notice && <Banner tone="warn" icon={AlertTriangle}>{notice}</Banner>}

          {problems.wayland && (activeTab === 'home' || activeTab === 'general' || activeTab === 'shortcuts') && (
            <Banner tone="warn" icon={AlertTriangle}>{t('waylandNote')}</Banner>
          )}

          {/* Missing permissions, pinned above the content on every tab but Umum (which shows
              the full card at its top). One line per problem. */}
          {isMac && permsNeedAttention && activeTab !== 'general' && activeTab !== 'home' && (
            <div className="space-y-2">
              {!perms.accessibility && (
                <Banner
                  tone="warn"
                  icon={AlertTriangle}
                  action={
                    <button onClick={() => { void invoke('request_accessibility').catch(() => {}); }} className={btnSecondary}>
                      {t('allowAccessibility')}
                    </button>
                  }
                >
                  {t('permBannerAx')}
                </Banner>
              )}
              {micNotAsked && (
                <Banner
                  tone="warn"
                  icon={Mic}
                  action={
                    <button onClick={() => { void requestMicrophone(); }} className={btnSecondary}>
                      {t('allowMicrophone')}
                    </button>
                  }
                >
                  {t('permBannerMicAsk')}
                </Banner>
              )}
              {(perms.microphone === 'denied' || perms.microphone === 'restricted') && (
                <Banner
                  tone="danger"
                  icon={Mic}
                  action={perms.microphone === 'denied' ? (
                    <button onClick={() => { void invoke('fix_microphone').catch(() => {}); }} className={btnSecondary}>
                      {t('allowMicrophone')}
                    </button>
                  ) : undefined}
                >
                  {perms.microphone === 'denied' ? t('permBannerMic') : t('permBannerMicRestricted')}
                </Banner>
              )}
            </div>
          )}

          {/* Stays once it was opened: a long file goes on while another page is looked at. */}
          {pageOf(activeTab) === 'translate' && (
            <Segmented
              className="w-full max-w-[420px]"
              value={activeTab === 'files' ? 'files' : 'translate'}
              onChange={(v) => setActiveTab(v)}
              options={[
                { value: 'translate', label: t('partText'), icon: <TextCursorInput size={13} /> },
                { value: 'files', label: t('partFiles'), icon: <FileText size={13} /> },
              ]}
            />
          )}
          {(activeTab === 'files' || filesOpened) && <div className={activeTab === 'files' ? 'vt-tab' : 'hidden'}><PageGuard page="files"><FilesTab /></PageGuard></div>}
          {/* Keyed on the tab so each switch replays the entrance (see .vt-tab). */}
          <div key={activeTab} className={`vt-tab ${activeTab === 'home' ? 'space-y-4' : 'space-y-6'}`}>
          <PageGuard page={activeTab}>
          {activeTab === 'home' && (
            <>
              {permsNeedAttention && permissionsSection}
              {accessLine}
              <HomeTab
                onShortcuts={() => setActiveTab('shortcuts')}
                onScreenshots={setScreenshotEnabled}
                onFiles={() => setActiveTab('files')}
              />
            </>
          )}
          {activeTab === 'general' && generalTab}
          {activeTab === 'translate' && translateTab}
          {activeTab === 'voice' && voiceTab}
          {activeTab === 'shortcuts' && shortcutsTab}
          {activeTab === 'history' && <HistoryTab />}
          {activeTab === 'appearance' && appearanceTab}
          {activeTab === 'about' && aboutTab}
          {activeTab === 'tutorial' && (
            <TutorialTab
              permissions={[
                {
                  name: t('macAccessibility'),
                  ok: perms ? perms.accessibility : null,
                  open: () => { void invoke(perms && !perms.accessibility ? 'request_accessibility' : 'open_accessibility_settings').catch(() => {}); },
                },
                ...(voiceEnabled ? [{
                  name: t('macMicrophone'),
                  ok: perms ? micOk : null,
                  open: () => {
                    if (micState === 'denied') void invoke('fix_microphone').catch(() => {});
                    else if (micNotAsked) void requestMicrophone();
                    else void invoke('open_microphone_settings').catch(() => {});
                  },
                }] : []),
                ...(prefs.screenshotEnabled ? [{
                  name: t('permScreen'),
                  ok: screenOk,
                  open: () => { if (screenOk === false) void askScreen(); else void invoke('open_screen_recording_settings').catch(() => {}); },
                }] : []),
              ]}
              onOpenTab={(tab) => {
                setActiveTab(tab);
                requestAnimationFrame(() => panelScrollRef.current?.scrollTo({ top: 0 }));
              }}
              onPractise={() => setPractising(true)}
            />
          )}
          </PageGuard>
          </div>
          </div>
        </div>
      </main>

      {/* Console (More → Console) */}
      {showConsole && (
        <div className="flex-1 min-w-0 border-l border-line flex flex-col bg-group">
          <div className="h-[52px] shrink-0 flex items-center justify-between px-4 border-b border-line">
            <div className="flex items-center gap-2">
              <span className="text-[13px] font-semibold text-ink">{t('console')}</span>
              <Badge>{logs.length}</Badge>
            </div>
            <div className="flex gap-1">
              <button onClick={() => { navigator.clipboard.writeText(logs.join('\n')); toast.success(t('copied')); }} className={`${btnGhost} px-2`} title={t('copyLogs')} aria-label={t('copyLogs')}>
                <Copy size={13} />
              </button>
              <button onClick={() => setLogs([])} className={btnGhost}>{t('clear')}</button>
              <button onClick={() => setShowConsole(false)} className={`${btnGhost} px-2`} aria-label={t('updateClose')}><X size={14} /></button>
            </div>
          </div>
          <div className="flex-1 overflow-y-auto p-3 font-mono text-[11.5px] leading-relaxed">
            {logs.length === 0 ? (
              <div className="text-ink-3">{t('waitingForEvents')}</div>
            ) : (
              logs.map((log, i) => (
                <div key={i} className={log.includes('[ERR]') ? 'text-danger' : log.includes('[WARN]') ? 'text-warn' : 'text-ink-2'}>
                  {log}
                </div>
              ))
            )}
            <div ref={logsEndRef} />
          </div>
        </div>
      )}

      {/* What's New / Changelog (sidebar version, ⋯ menu, or About) */}
      {showChangelog && (
        <div className="vt-fade fixed inset-0 z-50 flex justify-center bg-[var(--scrim)] px-6" onClick={() => setShowChangelog(false)}>
          <div
            role="dialog"
            aria-modal="true"
            aria-label={t('whatsNew')}
            className="vt-drop mt-[52px] w-full max-w-[440px] max-h-[75%] flex flex-col bg-group rounded-b-[12px] shadow-sheet overflow-hidden self-start"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between px-5 py-3.5 border-b border-line">
              <div className="flex items-center gap-2">
                <ScrollText size={15} className="text-accent" />
                <span className="text-[14px] font-semibold text-ink">{t('whatsNew')}</span>
              </div>
              <button onClick={() => setShowChangelog(false)} className={`${btnGhost} w-7 !px-0`} aria-label={t('updateClose')}>
                <X size={15} />
              </button>
            </div>
            <div className="overflow-y-auto px-5 py-4 space-y-5">
              {CHANGELOG.map((entry, i) => (
                <div key={entry.version} className="space-y-1.5">
                  <div className="flex items-center gap-2">
                    <span className="text-[13px] font-semibold text-ink">{entry.version}</span>
                    {i === 0 && <Badge tone="accent">{t('latest')}</Badge>}
                    <span className="text-[11px] text-ink-3">
                      {new Date(`${entry.date}T00:00:00`).toLocaleDateString(uiLanguage, { day: 'numeric', month: 'long', year: 'numeric' })}
                    </span>
                  </div>
                  <ul className="space-y-1 text-[12.5px] leading-[1.5] text-ink-2">
                    {entry.changes.map((c, j) => (
                      <li key={j} className="flex gap-2">
                        <span className="text-accent mt-[7px] w-1 h-1 rounded-full bg-accent shrink-0" />
                        <span>{c[uiLanguage]}</span>
                      </li>
                    ))}
                  </ul>
                </div>
              ))}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
