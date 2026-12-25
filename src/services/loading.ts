import { invoke } from '@tauri-apps/api/core';
import type { TranslationKey } from '@/i18n';
import { loadingPosition } from '@/services/history';

/** What the "translating" indicator says (LoadingOverlay). */
export interface LoadingState {
  status: 'loading' | 'done' | 'error';
  /** What it is busy with, or what is done. */
  what?: 'translate' | 'enhance' | 'read' | 'copy' | 'paste' | 'speak';
  /** The second line: what went wrong, or what to do. */
  note?: TranslationKey;
  /** The text it is about, or what came of it: the second line when there is no note. */
  text?: string;
}

/** The beginning of a text, for that one line. */
export const beginning = (text: string) => text.slice(0, 160).replace(/\s+/g, ' ').trim();

/** Long enough to read "Translated", a hint under it, or what went wrong. */
const DONE_MS = 900;
const DONE_NOTE_MS = 1900;
const ERROR_MS = 2600;

// Something new may begin while a message is being read. Then the message ends at once, and the one
// who put it up does not take the new indicator away.
let replaced: (() => void) | null = null;
let notMine = false;

// The indicator is optional: when it fails, the work it shows goes on.
export async function showLoading(state: LoadingState): Promise<void> {
  replaced?.();
  await invoke('show_loading', { x: null, y: null, position: loadingPosition(), state }).catch((e) => console.warn('[Loading] not shown:', e));
}

export async function setLoading(state: LoadingState): Promise<void> {
  await invoke('set_loading_state', { state }).catch(() => {});
}

/** For work that soon shows itself elsewhere (the result window): the indicator only comes when
 *  that takes longer than usual. Call what it returns as soon as there is something to see. */
export function showLoadingIfSlow(state: LoadingState, afterMs = 350): () => Promise<void> {
  let shown: Promise<void> | null = null;
  const timer = setTimeout(() => { shown = showLoading(state); }, afterMs);
  return async () => {
    clearTimeout(timer);
    const was = shown;
    shown = null; // the second time it may be somebody else's
    if (!was) return;
    await was;
    await hideLoading();
  };
}

export async function hideLoading(): Promise<void> {
  if (notMine) {
    notMine = false;
    return;
  }
  await invoke('hide_loading').catch(() => {});
}

/** Say how it ended, in the indicator that is on screen, for as long as it takes to read.
 *  hideLoading() has to follow. */
export async function endLoading(state: LoadingState): Promise<void> {
  await setLoading(state);
  await new Promise<void>((read) => {
    const timer = setTimeout(read, state.status === 'error' ? ERROR_MS : state.note ? DONE_NOTE_MS : DONE_MS);
    replaced = () => {
      clearTimeout(timer);
      notMine = true;
      read();
    };
  });
  replaced = null;
}
