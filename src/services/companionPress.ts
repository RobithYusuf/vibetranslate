import { invoke } from '@tauri-apps/api/core';
import { emit, emitTo, listen } from '@tauri-apps/api/event';

/** The key of the companion program: its page is in the popup's window (components/RecordingWindow.tsx), which is built when it is not there. */
export async function pressCompanion(typed?: string): Promise<void> {
  // Not there just now, because it is being exchanged: its page says how far that is. An empty popup would say nothing.
  if ((await invoke<string | null>('companion_version').catch(() => '')) === null) { askForPage(); await invoke('show_settings_window').catch(() => {}); return; }
  let ready = () => {};
  const page = new Promise<void>((r) => { ready = r; }), un = await listen('recording-ready', () => ready());
  try {
    if (await invoke<boolean>('prepare_recording_window', { position: 'top', size: 'pill' }).catch(() => false)) await Promise.race([page, new Promise((r) => setTimeout(r, 3000))]);
  } finally { un(); }
  await emitTo('recording', 'companion-press', typed ? { typed } : { down: true });
}

/** The page is asked for from the popup: the window may be there, or be made only now. */
const WAITS = 'vt-companion-page';
export function askForPage(): void { try { localStorage.setItem(WAITS, '1'); } catch { /* then only the window comes */ } void emit(WAITS).catch(() => {}); }
export function onAskedForPage(go: () => void): () => void {
  const look = () => { if (localStorage.getItem(WAITS)) { localStorage.removeItem(WAITS); go(); } };
  look();
  const un = listen(WAITS, look);
  return () => { void un.then((f) => f()); };
}

const wants = new Set<(view: string) => void>();
/** A part of its page is asked for from elsewhere. */
export const showCompanionView = (view: string): void => wants.forEach((f) => f(view));
export const onCompanionView = (f: (view: string) => void): (() => void) => { wants.add(f); return () => { wants.delete(f); }; };
