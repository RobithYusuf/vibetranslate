import { invoke } from '@tauri-apps/api/core';
import APP_CONFIG from '@/config';
import type { TranslationKey } from '@/i18n';
import { failureNote } from '@/utils/failure';
import { appHeader } from './appTag';

/**
 * How often each feature is used, and where people get stuck: only a number for each, and only after a yes
 * (prefs.counts). No text, no name, no device. Rust adds them up (src-tauri/src/counts.rs, which knows the choice and
 * drops everything without it), and a day that is over is sent once. The names are those of worker/src/routes/counts.ts.
 */
export function count(name: string): void {
  void invoke('count', { name }).catch(() => { /* a browser preview */ });
}

const STUCK: Partial<Record<TranslationKey, string>> = {
  leAccess: 'access', leQuota: 'quota', leKeyLimit: 'keyLimit', leNoEngine: 'noEngine', leBusy: 'busy', leUnreachable: 'unreachable', leBadKey: 'badKey',
  leTooLong: 'tooLong', leNoSelection: 'noSelection', lePaste: 'paste', leCopy: 'copy', leNoReader: 'noReader',
};
/** Something did not work: of which kind, never the message itself. */
export const countFailure = (message: string): void => count(STUCK[failureNote(message)] ?? 'other');

let busy = false;
/** Sends the days that are over. A failure is no matter: they are still there the next time. */
export async function sendCounts(): Promise<void> {
  if (busy) return;
  busy = true;
  try {
    for (const { day, counts } of await invoke<{ day: string; counts: Record<string, number> }[]>('counts_due')) {
      const r = await fetch(`${APP_CONFIG.API_URL}/api/counts`, { method: 'POST', headers: { 'Content-Type': 'application/json', ...appHeader() }, body: JSON.stringify({ day, counts }) });
      // Refused for good is done as well: it would be refused again.
      if (r.ok || r.status === 400) await invoke('counts_sent', { day });
      else break;
    }
  } catch { /* offline, or an older shell */ } finally {
    busy = false;
  }
}
