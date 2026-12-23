// The models that write live text while the user speaks (src-tauri/src/stt.rs has their files).
// The small ones know one language and cannot drift into another; the older one guesses among
// eight and is there for the languages without a small one.

export type LiveModel = 'live-id' | 'live-en' | 'streaming-multi';

export const LIVE_MODELS: { id: LiveModel; size: string }[] = [
  { id: 'live-id', size: '33 MB' },
  { id: 'live-en', size: '35 MB' },
  { id: 'streaming-multi', size: '340 MB' },
];

/** The chosen model. Nothing chosen yet ('') is the one live text had before there was a choice. */
export const liveModelOf = (saved: string | undefined): LiveModel =>
  LIVE_MODELS.find((m) => m.id === saved)?.id ?? 'streaming-multi';

/** These write capitals and punctuation themselves; the older one writes ALL CAPITALS. */
export const writesCase = (model: string | undefined): boolean => liveModelOf(model) !== 'streaming-multi';

/** What to offer someone who has no live model yet, from their "From" language and their computer. */
export function suggestedLiveModel(from: string): LiveModel {
  if (from === 'id' || from === 'ms') return 'live-id';
  if (from === 'en') return 'live-en';
  if (from && from !== 'auto') return 'streaming-multi';
  const zone = Intl.DateTimeFormat().resolvedOptions().timeZone;
  if (/^Asia\/(Jakarta|Pontianak|Makassar|Jayapura)$/.test(zone) || navigator.language.startsWith('id')) return 'live-id';
  return navigator.language.startsWith('en') ? 'live-en' : 'streaming-multi';
}
