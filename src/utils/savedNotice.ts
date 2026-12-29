import type { TranslationKey } from '@/i18n';
import { modelName } from '@/utils/made';

// "Access to the AI: my own API key. Saved." What a change in Settings is called once it is kept.
type Say = (key: TranslationKey) => string;
interface Kind { label: TranslationKey; value?: (v: unknown, t: Say, lang: string) => string }

const onOff = (v: unknown, t: Say) => t(v ? 'noticeOn' : 'noticeOff');
const pick = (names: Record<string, TranslationKey>) => (v: unknown, t: Say) => (names[String(v)] ? t(names[String(v)]) : '');
const number = (unit: TranslationKey) => (v: unknown, t: Say, lang: string) => `${Number(v).toLocaleString(lang)} ${t(unit)}`;
const engine = (v: unknown, t: Say) => (v === 'auto' ? t('sttEngineAuto') : v === 'groq' ? 'Groq' : v === 'openai' ? 'OpenAI' : v === 'live' ? t('noticeInstant') : modelName(String(v)));
const size = pick({ compact: 'sizeCompact', medium: 'sizeMedium', big: 'sizeBig' });

/** By their name in the store; `prefs.` for those that are kept together there. Shortcuts say so themselves. */
const KINDS: Record<string, Kind> = {
  provider: { label: 'accessTitle', value: (v, t) => t(v === 'server' ? 'providerFreeTitle' : 'providerOwnTitle') },
  apiKey: { label: 'apiKeyLabel' },
  model: { label: 'modelTranslates' },
  customModel: { label: 'modelTranslates' },
  sourceLang: { label: 'langFrom' },
  targetLang: { label: 'langInto' },
  uiLanguage: { label: 'language' },
  uiFont: { label: 'font' },
  uiScale: { label: 'textSize' },
  autoStart: { label: 'startAtLogin', value: onOff },
  autoUpdateCheck: { label: 'autoUpdateLabel', value: onOff },
  soundEnabled: { label: 'soundFeedback', value: onOff },
  loadingEnabled: { label: 'loadingIndicator', value: onOff },
  voiceEnabled: { label: 'voiceInput', value: onOff },
  voiceAutoStop: { label: 'voiceStopMode', value: (v, t) => t(v ? 'voiceAutoStopLabel' : 'voiceManualLabel') },
  voiceHoldToTalk: { label: 'voiceShortcutMode', value: (v, t) => t(v ? 'voiceHoldLabel' : 'voiceTapLabel') },
  voiceSilenceSec: { label: 'voiceSilenceLabel', value: number('voiceSilenceSeconds') },
  voiceMaxMinutes: { label: 'voiceMaxLabel', value: number('voiceMaxMinutes') },
  voiceSttEngine: { label: 'sttEngine', value: engine },
  voiceLiveMode: { label: 'voiceLiveShort', value: onOff },
  voiceCleanup: { label: 'voiceCleanupShort', value: onOff },
  voicePopupPosition: { label: 'voicePopupPosition' },
  voiceCorrections: { label: 'voiceDictLabel' },
  'prefs.voiceLiveModel': { label: 'voiceLiveLang', value: pick({ auto: 'voiceLiveAuto', 'streaming-multi': 'voiceLiveMulti' }) },
  'prefs.voiceFrom': { label: 'langSpoken' },
  'prefs.voiceTo': { label: 'langInto' },
  'prefs.voiceEndPeriod': { label: 'voiceEndPeriod' },
  'prefs.voiceReturn': { label: 'voiceReturn' },
  'prefs.voiceStartSound': { label: 'voiceStartSound' },
  'prefs.voiceDoneSound': { label: 'voiceDoneSound' },
  'prefs.soundVolume': { label: 'soundVolume', value: (v) => `${Number(v)}%` },
  'prefs.loadingPosition': { label: 'loadingPositionRow' },
  'prefs.historyEnabled': { label: 'histKeep', value: onOff },
  'prefs.historySubtitles': { label: 'histKeep' },
  'prefs.historyDays': { label: 'histKeep' },
  'prefs.screenshotEnabled': { label: 'screenshotTranslate', value: onOff },
  'prefs.screenshotOnePress': { label: 'screenshotTakes' },
  'prefs.micDeviceName': { label: 'macMicrophone' },
  'prefs.micBoostDb': { label: 'micBoost' },
  'prefs.counts': { label: 'countsTitle', value: (v, t) => onOff(v === 'yes', t) },
  micAutoGain: { label: 'micBoost' },
  'prefs.popupSize': { label: 'sectionVoicePopup', value: size },
  'prefs.popupLook': { label: 'lookTitle' },
  'prefs.loadingRides': { label: 'loadingLook', value: (v, t) => t(v ? 'loadingLookSame' : 'lookWave') },
  'prefs.voicePopupMovable': { label: 'voicePopupMovable', value: onOff },
  'prefs.quickTexts': { label: 'quickTexts' },
  'prefs.quietApps': { label: 'quietApps' },
};

export type Snapshot = Record<string, string>;

/** The values as they are now, of everything above. */
export function snapshot(store: object): Snapshot {
  const s = store as Record<string, unknown>, prefs = (s.prefs ?? {}) as Record<string, unknown>;
  return Object.fromEntries(Object.keys(KINDS).map((k) => [k, JSON.stringify(k.startsWith('prefs.') ? prefs[k.slice(6)] : s[k]) ?? '']));
}

/** What to say about the way from one to the other: nothing changed (null), one thing by its name, or just "Saved". */
export function savedNotice(before: Snapshot, after: Snapshot, t: Say, lang: string): string | null {
  let changed = Object.keys(KINDS).filter((k) => before[k] !== after[k]);
  if (!changed.length) return null;
  // Another provider brings its own key and model along; Automatic for the microphone clears the number.
  if (changed.includes('provider')) changed = ['provider'];
  // The free server says itself which model it uses.
  if (after.provider === '"server"') changed = changed.filter((k) => k !== 'model');
  if (!changed.length) return null;
  if (changed.every((k) => KINDS[k].label === KINDS[changed[0]].label)) changed = changed.slice(0, 1);
  if (changed.length > 1) return t('noticeSeveral');
  const kind = KINDS[changed[0]], value = kind.value?.(JSON.parse(after[changed[0]] || 'null'), t, lang);
  return `${t(kind.label)}${value ? `: ${value}` : ''}\n${t('saved')}`;
}
