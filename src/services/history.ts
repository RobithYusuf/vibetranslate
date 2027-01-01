import { invoke } from '@tauri-apps/api/core';
import { useAppStore } from '@/stores/appStore';
import type { Step } from '@/utils/made';
import { countMade } from './counts';

/**
 * Translation history, stored on this device by the native side (src-tauri/src/history.rs).
 * Everything goes through here, so the History tab never knows where entries live: a later
 * cloud sync replaces nothing in the UI.
 */

export type HistoryKind = 'translate' | 'popup' | 'enhance' | 'voice' | 'voice-original' | 'voice-edit' | 'screenshot' | 'subtitle';

export interface HistoryEntry {
  id: string;
  createdAt: number;
  updatedAt: number;
  kind: HistoryKind;
  /** Of a film, how it begins; all of its words are asked for with filmLines. */
  source: string;
  result: string;
  sourceLang: string;
  targetLang: string;
  app: string;
  window: string;
  pinned: boolean;
  /** A screenshot entry's crop (see historyImage). */
  image?: string;
  /** How it was made; entries from before 1.0.128 do not have it. */
  made?: Step[];
}

/** One line of a film: when, in seconds from the beginning, its translation, and the words when they differ. */
export interface FilmLine { at: number; out: string; said: string }

export interface HistoryPage {
  items: HistoryEntry[];
  total: number;
}

export interface ForegroundContext {
  app: string;
  window: string;
}

/** The app and window (a browser's tab title) in front right now. Never throws. */
export async function foregroundContext(): Promise<ForegroundContext> {
  try {
    return await invoke<ForegroundContext>('foreground_context');
  } catch {
    return { app: '', window: '' };
  }
}

/** Save one finished translation. The native side ignores it when history is off. `anew`: what of `made` was not counted before. */
export function recordHistory(entry: {
  kind: HistoryKind;
  source: string;
  result: string;
  sourceLang?: string;
  targetLang?: string;
  app?: string;
  window?: string;
  image?: string;
  made?: Step[];
}, anew: Step[] = entry.made ?? []): void {
  countMade(entry.kind, anew);
  void invoke('history_add', {
    entry: {
      sourceLang: '',
      targetLang: '',
      app: '',
      window: '',
      image: '',
      ...entry,
    },
  }).catch(() => { /* history never breaks a translation */ });
}

export function listHistory(opts: { query?: string; kind?: string; offset?: number; limit?: number }): Promise<HistoryPage> {
  return invoke<HistoryPage>('history_list', {
    query: opts.query ?? null,
    kind: opts.kind ?? null,
    offset: opts.offset ?? 0,
    limit: opts.limit ?? 50,
  });
}

/** The same entry with its words put right (settings/FixWords.tsx). */
export const correctHistory = (id: string, source: string, result: string) => invoke('history_correct', { id, source, result });
export const deleteHistory = (id: string) => invoke('history_delete', { id });
export const setHistoryPinned = (id: string, pinned: boolean) => invoke('history_set_pinned', { id, pinned });
export const clearHistory = () => invoke('history_clear');
/** A screenshot entry's crop as a data URL (null when it has none). */
export const historyImage = (id: string) => invoke<string | null>('history_image', { id });
export const openHistoryImage = (id: string) => invoke('history_open_image', { id });
export const filmLines = (id: string) => invoke<FilmLine[]>('history_film_lines', { id });
export const configureHistory = (enabled: boolean, days: number, subtitles: boolean) => invoke('history_configure', { enabled, days, subtitles });

/** Where the "Translating" indicator goes: centred, or wherever the voice popup goes. */
export function loadingPosition(): string {
  const st = useAppStore.getState();
  return st.prefs.loadingPosition === 'voice' ? st.voicePopupPosition : 'center';
}
