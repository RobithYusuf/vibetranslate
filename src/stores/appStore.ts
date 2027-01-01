import { isLook, type Look } from '@/looks/look';
import { create } from 'zustand';
import { Translation, TranslationMode, TranslationStatus, VoiceStatus, AIProvider } from '@/types';
import { VoiceCorrection } from '@/utils/voiceCorrections';
import { LANGUAGE_MAP } from '@/utils/constants';
import { sanitizeQuickTexts, type QuickText } from '@/utils/quickTexts';
import { sanitizeQuietApps, type QuietApp } from '@/utils/quietApps';
import { Language } from '@/i18n';
import {
  DEFAULT_SHORTCUT,
  DEFAULT_POPUP_SHORTCUT,
  DEFAULT_SOURCE_LANG,
  DEFAULT_TARGET_LANG,
  DEFAULT_MODE,
  DEFAULT_ENHANCE_SHORTCUT,
  DEFAULT_VOICE_SHORTCUT,
  DEFAULT_VOICE_ORIGINAL_SHORTCUT,
  DEFAULT_VOICE_HOLD_TO_TALK,
  DEFAULT_VOICE_AUTO_STOP,
  DEFAULT_VOICE_ENABLED,
  DEFAULT_VOICE_POPUP_POSITION,
  DEFAULT_VOICE_SOUND_ENABLED,
  DEFAULT_MIC_AUTO_GAIN,
  DEFAULT_VOICE_MAX_MINUTES,
  DEFAULT_VOICE_SILENCE_SEC,
  DEFAULT_UI_FONT,
  DEFAULT_UI_SCALE,
  DEFAULT_PROVIDER,
  AI_PROVIDERS,
} from '@/utils/constants';

/** Preferences saved with the settings, under their own names. */
export interface Prefs {
  /** System sound when voice starts listening, and when it finishes (macOS names). */
  voiceStartSound: string;
  voiceDoneSound: string;
  /** How loud the app's own sounds are, in percent; 100 = the system sound as it is. */
  soundVolume: number;
  /** Where the "Translating" indicator shows: 'center', or 'voice' = where the voice popup does. */
  loadingPosition: 'center' | 'voice';
  /** Keep a local history of translations, and for how many days. */
  historyEnabled: boolean;
  historyDays: number;
  /** What the subtitles of films and meetings said, too. Off until somebody asks for it: it can be other people's words. */
  historySubtitles: boolean;
  /** Called historyView while cards were the default. */
  historyLook: 'cards' | 'list';
  /** Translate the text in a screenshot region (macOS and Windows). */
  screenshotEnabled: boolean;
  screenshotShortcut: string;
  /** One press: the shortcut takes the window under the pointer at once (no region to drag);
   *  Shift + the shortcut still drags a region. Off unless chosen: the whole window is read. */
  screenshotOnePress: boolean;
  /** Edit by voice: change the selected text the way the user says. */
  voiceEditShortcut: string;
  /** The page of a companion program: its key, and whether it is switched on there. */
  companionShortcut: string;
  companionOn: boolean;
  /** Paste the last result once more, where the user is now. */
  pasteLastShortcut: string;
  /** Live subtitles on and off. */
  subtitlesShortcut: string;
  /** The selected text read aloud; once more: stop. */
  readAloudShortcut: string;
  /** The text in a region of the screen, copied as it is. */
  screenTextShortcut: string;
  /** The final full stop of a dictation: 'asis' as heard, 'add' always, 'remove' never. */
  voiceEndPeriod: 'asis' | 'add' | 'remove';
  /** Somebody went elsewhere while dictating (a Mac): once the words are in, to the app they went into, or stay. */
  voiceReturn: 'there' | 'stay';
  /** The first-run welcome was finished or skipped. */
  welcomeDone: boolean;
  /** Name of the microphone chosen in Settings (the native audio engine selects by name). */
  micDeviceName: string;
  /** The language spoken to the voice features and the one 'Voice to text (translated)' writes;
   *  '' = the same as for text (sourceLang, targetLang). */
  voiceFrom: string;
  voiceTo: string;
  /** The recording popup: 'big' and 'medium' with the sound of the voice across it, or 'compact'. (It was
   *  called voicePopupSize while 'compact' was the default: what that says was hardly ever chosen.) */
  popupSize: PopupSize;
  /** What moves in that popup: 'wave' as it always was, or with something added to it (looks/look.ts). */
  popupLook: Look;
  /** The popup of a text that is translated moves like the one of the voice (`popupLook`), not as it always did. */
  loadingRides: boolean;
  /** The big one can be dragged, and comes back where it was left. */
  voicePopupMovable: boolean;
  /** How much louder the microphone is made, in dB; -1 = as much as it needs (services/micMemory.ts). */
  micBoostDb: number;
  /** Whether it may be told how often each feature is used, as numbers only: '' = never told about it, so no (services/counts.ts). */
  counts: '' | 'yes' | 'no';
  /** Who used the app before it counted is told once (settings/CountsNotice.tsx): 'shown' until one of its buttons is pressed. */
  countsNotice: '' | 'shown' | 'done';
  /** The model that writes live text (utils/liveModels.ts); '' = never chosen. */
  voiceLiveModel: string;
  /** The engine was chosen by hand while live text was on (see utils/engineMeant.ts). */
  voiceEngineMeant: boolean;
  /** A model on this computer that was chosen has failed: the online one may do it. Off: nothing is ever sent then. */
  offlineMaySend: boolean;
  /** Phrases that are written as something longer when they are said on their own. */
  quickTexts: QuickText[];
  /** Apps in which the shortcuts stand aside (src-tauri/src/quiet_apps.rs). */
  quietApps: QuietApp[];
}

export const POPUP_SIZES = ['compact', 'medium', 'big'] as const;
export type PopupSize = (typeof POPUP_SIZES)[number];

export const DEFAULT_PREFS: Prefs = {
  voiceStartSound: 'Tink',
  voiceDoneSound: 'Glass',
  soundVolume: 100,
  loadingPosition: 'center',
  historyEnabled: true,
  historyDays: 90,
  historySubtitles: false,
  historyLook: 'list',
  screenshotEnabled: true,
  screenshotShortcut: 'CommandOrControl+Alt+O',
  screenshotOnePress: false,
  voiceEditShortcut: 'CommandOrControl+Alt+Shift+E',
  companionShortcut: '',
  companionOn: false,
  pasteLastShortcut: 'CommandOrControl+Alt+Shift+L',
  subtitlesShortcut: 'CommandOrControl+Alt+Shift+U',
  readAloudShortcut: 'CommandOrControl+Alt+Shift+R',
  screenTextShortcut: 'CommandOrControl+Alt+Shift+C',
  voiceEndPeriod: 'asis',
  voiceReturn: 'there',
  welcomeDone: false,
  micDeviceName: '',
  voiceFrom: '',
  voiceTo: '',
  popupSize: 'medium',
  popupLook: 'wave',
  loadingRides: false,
  voicePopupMovable: false,
  micBoostDb: -1,
  counts: '',
  countsNotice: '',
  voiceLiveModel: '',
  voiceEngineMeant: false,
  offlineMaySend: false,
  quickTexts: [],
  quietApps: [],
};

/** Keep only known keys whose saved value has the default's type. */
export function sanitizePrefs(raw: unknown): Prefs {
  const out: Prefs = { ...DEFAULT_PREFS };
  if (!raw || typeof raw !== 'object') return out;
  const r = raw as Record<string, unknown>;
  (Object.keys(DEFAULT_PREFS) as (keyof Prefs)[]).forEach((k) => {
    if (typeof r[k] === typeof DEFAULT_PREFS[k]) (out as unknown as Record<string, unknown>)[k] = r[k];
  });
  out.quickTexts = sanitizeQuickTexts(out.quickTexts);
  out.quietApps = sanitizeQuietApps(out.quietApps);
  if (out.loadingPosition !== 'center' && out.loadingPosition !== 'voice') out.loadingPosition = 'center';
  if (out.historyLook !== 'cards' && out.historyLook !== 'list') out.historyLook = 'list';
  if (!POPUP_SIZES.includes(out.popupSize)) out.popupSize = DEFAULT_PREFS.popupSize;
  if (!isLook(out.popupLook)) out.popupLook = 'wave';
  if (!['asis', 'add', 'remove'].includes(out.voiceEndPeriod)) out.voiceEndPeriod = 'asis';
  // They go into the prompt: a language, never a sentence.
  if (out.voiceFrom !== 'auto' && !Object.keys(LANGUAGE_MAP).includes(out.voiceFrom)) out.voiceFrom = '';
  if (!Object.keys(LANGUAGE_MAP).includes(out.voiceTo)) out.voiceTo = '';
  if (out.counts !== 'yes' && out.counts !== 'no') out.counts = '';
  if (out.countsNotice !== 'shown' && out.countsNotice !== 'done') out.countsNotice = '';
  if (out.voiceReturn !== 'stay') out.voiceReturn = 'there';
  if (!(out.micBoostDb >= 0 && out.micBoostDb <= 24)) out.micBoostDb = -1;
  if (!(out.soundVolume >= 10 && out.soundVolume <= 200)) out.soundVolume = DEFAULT_PREFS.soundVolume;
  if (!(out.historyDays >= 1 && out.historyDays <= 3650)) out.historyDays = DEFAULT_PREFS.historyDays;
  return out;
}

/** From which language to which the voice features go. */
export const voiceLanguages = (s: { sourceLang: string; targetLang: string; prefs: Prefs }) => ({
  from: s.prefs.voiceFrom || s.sourceLang,
  to: s.prefs.voiceTo || s.targetLang,
});

interface AppState {
  
  // App enabled state (global on/off)
  appEnabled: boolean;

  // True once persisted settings have been loaded from disk. Gates autosave so the
  // 500ms debounced save can't write default values before load completes.
  settingsLoaded: boolean;

  // True while the Settings shortcut recorder is active. Tells the native mouse hook to stop
  // swallowing/triggering mouse buttons so a bound button can be re-recorded (and won't fire its
  // action) while you're setting a new shortcut.
  recordingShortcut: boolean;
  
  // UI Language
  uiLanguage: Language;
  
  apiKeys: Record<AIProvider, string | null>;
  provider: AIProvider;
  model: string;
  customBaseURL: string; // for the 'custom' OpenAI-compatible provider
  customModel: string;
  shortcut: string;
  popupShortcut: string;
  sourceLang: string;
  targetLang: string;
  autoStart: boolean;
  mode: TranslationMode;
  
  // Enhance feature
  enhanceShortcut: string;

  // Voice-to-Text feature
  voiceEnabled: boolean;
  voiceShortcut: string;
  voiceOriginalShortcut: string;
  voiceAutoStop: boolean; // true = auto-stop on silence (BETA); false = manual (press shortcut again)
  voiceHoldToTalk: boolean; // true = hold shortcut while speaking, release to stop
  voiceMaxMinutes: number; // safety cap for one recording, in minutes (system audio stays muted while recording)
  voiceSilenceSec: number; // AUTO-STOP only: how long a pause ends the utterance (seconds)
  micDeviceId: string; // preferred microphone deviceId ('' = system default)
  lastMicUsed: string; // label of the mic actually used in the last recording (session-only)
  voiceCorrections: VoiceCorrection[]; // post-transcription find-and-replace dictionary
  voicePopupPosition: string; // 'top' | 'center' | 'bottom' | 'notch' (macOS, Windows)
  voiceSoundEnabled: boolean; // sound when voice recording starts/stops
  micAutoGain: boolean;       // single mic knob: boost quiet mics (AGC) so speech is heard
  voiceSttEngine: string;     // 'auto' (online: BYOK/server) | 'omnilingual-300m' (offline, experimental)
  // Live dictation: text appears while you speak, still pasted once at the end. Development
  // only for now — the toggle is hidden in production builds until it has been used in anger.
  voiceLiveMode: boolean;
  voiceCleanup: boolean;      // Original mode: AI proofreads the transcript (mishearings/punctuation only)
  isRecording: boolean;
  voiceStatus: VoiceStatus;

  // Appearance
  uiFont: string;
  uiScale: string;

  // Feedback settings
  soundEnabled: boolean;
  loadingEnabled: boolean;

  // Newer preferences, kept as one plain record (see Prefs) so a new one is a single line
  // here plus its default, instead of a field, a setter and four lists to keep in step.
  prefs: Prefs;
  setPref: <K extends keyof Prefs>(key: K, value: Prefs[K]) => void;

  // Auto-update
  autoUpdateCheck: boolean;       // check for updates automatically on startup
  skippedUpdateVersion: string;   // a version the user chose to skip (don't re-prompt for it)

  isTranslating: boolean;
  isEnhancing: boolean; // Track if current operation is enhance
  translationStatus: TranslationStatus;
  currentTranslation: Translation | null;
  error: string | null;
  
  // Abort controller for cancelling
  abortController: AbortController | null;

  
  // App enabled setter
  setAppEnabled: (enabled: boolean) => void;
  setSettingsLoaded: (loaded: boolean) => void;
  setRecordingShortcut: (recording: boolean) => void;

  // UI Language setter
  setUiLanguage: (lang: Language) => void;
  
  setApiKey: (key: string | null) => void;
  setApiKeyFor: (provider: AIProvider, key: string | null) => void;
  setProvider: (provider: AIProvider) => void;
  setModel: (model: string) => void;
  setCustomBaseURL: (url: string) => void;
  setCustomModel: (model: string) => void;
  setShortcut: (shortcut: string) => void;
  setPopupShortcut: (shortcut: string) => void;
  setSourceLang: (lang: string) => void;
  setTargetLang: (lang: string) => void;
  setAutoStart: (enabled: boolean) => void;
  setMode: (mode: TranslationMode) => void;
  swapLanguages: () => void;
  
  // Enhance setters
  setEnhanceShortcut: (shortcut: string) => void;

  // Voice setters
  setVoiceEnabled: (enabled: boolean) => void;
  setVoiceAutoStop: (enabled: boolean) => void;
  setVoiceHoldToTalk: (enabled: boolean) => void;
  setVoiceMaxMinutes: (minutes: number) => void;
  setVoiceSilenceSec: (seconds: number) => void;
  setMicDeviceId: (deviceId: string) => void;
  setLastMicUsed: (label: string) => void;
  setVoiceCorrections: (corrections: VoiceCorrection[]) => void;
  setVoicePopupPosition: (position: string) => void;
  setVoiceSoundEnabled: (enabled: boolean) => void;
  setMicAutoGain: (enabled: boolean) => void;
  setVoiceSttEngine: (engine: string) => void;
  setVoiceLiveMode: (voiceLiveMode: boolean) => void;
  setVoiceCleanup: (enabled: boolean) => void;
  setUiFont: (font: string) => void;
  setUiScale: (scale: string) => void;
  setVoiceShortcut: (shortcut: string) => void;
  setVoiceOriginalShortcut: (shortcut: string) => void;
  setIsRecording: (isRecording: boolean) => void;
  setVoiceStatus: (status: VoiceStatus) => void;

  // Feedback setters
  setSoundEnabled: (enabled: boolean) => void;
  setLoadingEnabled: (enabled: boolean) => void;

  // Auto-update setters
  setAutoUpdateCheck: (enabled: boolean) => void;
  setSkippedUpdateVersion: (version: string) => void;

  setTranslating: (isTranslating: boolean) => void;
  setEnhancing: (isEnhancing: boolean) => void;
  setTranslationStatus: (status: TranslationStatus) => void;
  setTranslation: (translation: Translation | null) => void;
  setError: (error: string | null) => void;
  clearTranslation: () => void;
  reset: () => void;
  
  // Abort functions
  setAbortController: (controller: AbortController | null) => void;
  cancelTranslation: () => void;
}

export const useAppStore = create<AppState>((set, get) => ({
  
  // App enabled (global on/off)
  appEnabled: true,
  settingsLoaded: false,
  recordingShortcut: false,

  // UI Language (default English)
  uiLanguage: 'en' as Language,
  
  apiKeys: {
    server: null, // Uses server endpoint
    openai: null,
    openrouter: null,
    groq: null,
    gemini: null,
    custom: null,
  },
  provider: DEFAULT_PROVIDER,
  model: AI_PROVIDERS[DEFAULT_PROVIDER].defaultModel,
  customBaseURL: '',
  customModel: '',
  shortcut: DEFAULT_SHORTCUT,
  popupShortcut: DEFAULT_POPUP_SHORTCUT,
  sourceLang: DEFAULT_SOURCE_LANG,
  targetLang: DEFAULT_TARGET_LANG,
  autoStart: false,
  mode: DEFAULT_MODE as TranslationMode,
  
  // Enhance defaults
  enhanceShortcut: DEFAULT_ENHANCE_SHORTCUT,

  // Voice defaults
  voiceEnabled: DEFAULT_VOICE_ENABLED, // Voice Input ON by default; auto-stop (below) stays OFF
  voiceShortcut: DEFAULT_VOICE_SHORTCUT,
  voiceOriginalShortcut: DEFAULT_VOICE_ORIGINAL_SHORTCUT,
  voiceAutoStop: DEFAULT_VOICE_AUTO_STOP,
  voiceHoldToTalk: DEFAULT_VOICE_HOLD_TO_TALK,
  voiceMaxMinutes: DEFAULT_VOICE_MAX_MINUTES,
  voiceSilenceSec: DEFAULT_VOICE_SILENCE_SEC,
  micDeviceId: '',
  lastMicUsed: '',
  voiceCorrections: [],
  voicePopupPosition: DEFAULT_VOICE_POPUP_POSITION,
  voiceSoundEnabled: DEFAULT_VOICE_SOUND_ENABLED,
  micAutoGain: DEFAULT_MIC_AUTO_GAIN,
  voiceSttEngine: 'auto',
  voiceLiveMode: false,
  voiceCleanup: false,
  uiFont: DEFAULT_UI_FONT,
  uiScale: DEFAULT_UI_SCALE,
  isRecording: false,
  voiceStatus: 'idle',

  // Feedback defaults
  soundEnabled: true,
  loadingEnabled: true,

  prefs: { ...DEFAULT_PREFS },
  setPref: (key, value) => set((st) => ({ prefs: { ...st.prefs, [key]: value } })),

  // Auto-update defaults
  autoUpdateCheck: true,
  skippedUpdateVersion: '',

  isTranslating: false,
  isEnhancing: false,
  translationStatus: 'idle',
  currentTranslation: null,
  error: null,
  abortController: null,

  
  // App enabled setter
  setAppEnabled: (enabled) => set({ appEnabled: enabled }),
  setSettingsLoaded: (settingsLoaded) => set({ settingsLoaded }),
  setRecordingShortcut: (recordingShortcut) => set({ recordingShortcut }),
  
  // UI Language setter
  setUiLanguage: (lang) => set({ uiLanguage: lang }),
  
  setApiKey: (key) => set((state) => ({ 
    apiKeys: { ...state.apiKeys, [state.provider]: key }
  })),
  setApiKeyFor: (provider, key) => set((state) => ({
    apiKeys: { ...state.apiKeys, [provider]: key }
  })),
  setProvider: (provider) => set({ 
    provider, 
    model: AI_PROVIDERS[provider].defaultModel,
    // API key is now per-provider, no need to reset
  }),
  setModel: (model) => set({ model }),
  setCustomBaseURL: (customBaseURL) => set({ customBaseURL }),
  setCustomModel: (customModel) => set({ customModel }),
  setShortcut: (shortcut) => set({ shortcut }),
  setPopupShortcut: (popupShortcut) => set({ popupShortcut }),
  setSourceLang: (lang) => set({ sourceLang: lang }),
  setTargetLang: (lang) => set({ targetLang: lang }),
  setAutoStart: (enabled) => set({ autoStart: enabled }),
  setMode: (mode) => set({ mode }),
  
  // Enhance setters
  setEnhanceShortcut: (shortcut) => set({ enhanceShortcut: shortcut }),

  // Voice setters
  setVoiceEnabled: (enabled) => set({ voiceEnabled: enabled }),
  setVoiceAutoStop: (enabled) => set({ voiceAutoStop: enabled }),
  setVoiceHoldToTalk: (voiceHoldToTalk) => set({ voiceHoldToTalk }),
  setVoiceMaxMinutes: (voiceMaxMinutes) => set({ voiceMaxMinutes }),
  setVoiceSilenceSec: (voiceSilenceSec) => set({ voiceSilenceSec }),
  setMicDeviceId: (micDeviceId) => set({ micDeviceId }),
  setLastMicUsed: (lastMicUsed) => set({ lastMicUsed }),
  setVoiceCorrections: (voiceCorrections) => set({ voiceCorrections }),
  setVoicePopupPosition: (voicePopupPosition) => set({ voicePopupPosition }),
  setVoiceSoundEnabled: (voiceSoundEnabled) => set({ voiceSoundEnabled }),
  setMicAutoGain: (micAutoGain) => set({ micAutoGain }),
  setVoiceSttEngine: (voiceSttEngine) => set({ voiceSttEngine }),
  setVoiceLiveMode: (voiceLiveMode) => set({ voiceLiveMode }),
  setVoiceCleanup: (voiceCleanup) => set({ voiceCleanup }),
  setUiFont: (uiFont) => set({ uiFont }),
  setUiScale: (uiScale) => set({ uiScale }),
  setVoiceShortcut: (voiceShortcut) => set({ voiceShortcut }),
  setVoiceOriginalShortcut: (voiceOriginalShortcut) => set({ voiceOriginalShortcut }),
  setIsRecording: (isRecording) => set({ isRecording }),
  setVoiceStatus: (voiceStatus) => set({ voiceStatus }),

  // Feedback setters
  setSoundEnabled: (enabled) => set({ soundEnabled: enabled }),
  setLoadingEnabled: (enabled) => set({ loadingEnabled: enabled }),

  // Auto-update setters
  setAutoUpdateCheck: (autoUpdateCheck) => set({ autoUpdateCheck }),
  setSkippedUpdateVersion: (skippedUpdateVersion) => set({ skippedUpdateVersion }),

  swapLanguages: () => {
    const { sourceLang, targetLang } = get();
    if (sourceLang !== 'auto') {
      set({ sourceLang: targetLang, targetLang: sourceLang });
    }
  },

  setTranslating: (isTranslating) => set({ isTranslating }),
  setEnhancing: (isEnhancing) => set({ isEnhancing }),
  setTranslationStatus: (status) => set({ translationStatus: status }),
  setTranslation: (translation) => set({ currentTranslation: translation }),
  setError: (error) => set({ error, translationStatus: 'error' }),
  clearTranslation: () =>
    set({
      currentTranslation: null,
      error: null,
      translationStatus: 'idle',
    }),
  reset: () =>
    set({
      isTranslating: false,
      isEnhancing: false,
      translationStatus: 'idle',
      error: null,
    }),
    
  // Abort functions
  setAbortController: (controller) => set({ abortController: controller }),
  cancelTranslation: () => {
    const { abortController } = get();
    if (abortController) {
      abortController.abort();
      set({ 
        abortController: null,
        isTranslating: false,
        isEnhancing: false,
        translationStatus: 'idle',
        error: 'Cancelled',
      });
    }
  },
}));
