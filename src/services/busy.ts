import { invoke } from '@tauri-apps/api/core';

const busy = new Set<string>();

/** The Settings window is closed for good a minute after it was hidden, unless something in it is still at work. */
export function setBusy(what: 'update' | 'files', on: boolean): void {
  if (on) busy.add(what);
  else busy.delete(what);
  void invoke('settings_busy', { busy: busy.size > 0 }).catch(() => {});
}
