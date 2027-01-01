import { invoke } from '@tauri-apps/api/core';
import APP_CONFIG from '@/config';
import type { TranslationKey } from '@/i18n';
import { failureNote } from '@/utils/failure';
import type { Step } from '@/utils/made';
import { versionHeader } from './appTag';

/**
 * How often each feature is used, how long it takes, who does the work, and where people get stuck: only a number for each, and
 * only after the welcome page or the notice in Settings, where it can be switched off (prefs.counts). No text, no name, no device, no account.
 * Rust adds them up (src-tauri/src/counts.rs, which knows the choice and drops everything without it), and a day that is
 * over is sent once. The names are those of worker/src/routes/counts.ts.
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

const HOW_LONG = (ms: number) => (ms < 1_000 ? 'Quick' : ms < 3_000 ? 'Fair' : 'Long');
const WHERE = { here: 'Here', free: 'Free', own: 'Own' } as const;
/** What to count of a result: its feature with how long one waited for it, and where it was heard and written. `voice-original` is called voiceOriginal here. */
export function namesOf(kind: string, made: Step[]): string[] {
  const feature = kind.replace(/-(\w)/g, (_, c: string) => c.toUpperCase()), ms = made.reduce((sum, s) => sum + s.ms, 0);
  return [...(ms > 0 ? [feature + HOW_LONG(ms)] : []), ...made.filter((s) => s.did !== 'read').map((s) => (s.did === 'heard' ? 'heard' : 'written') + WHERE[s.at])];
}
export const countMade = (kind: string, made: Step[]): void => namesOf(kind, made).forEach(count);

/** How the welcome page went. With the choice made on it: before that nothing is counted, and a no means that this is not, either. */
export const countWelcome = (names: string[]): void => { void invoke('count_first', { names }).catch(() => { /* a browser preview */ }); };

let busy = false;
/** Sends the days that are over. A failure is no matter: they are still there the next time. */
export async function sendCounts(): Promise<void> {
  if (busy) return;
  busy = true;
  try {
    for (const { key, day, version, counts } of await invoke<{ key: string; day: string; version: string; counts: Record<string, number> }[]>('counts_due')) {
      const r = await fetch(`${APP_CONFIG.API_URL}/api/counts`, { method: 'POST', headers: { 'Content-Type': 'application/json', ...versionHeader(version) }, body: JSON.stringify({ day, counts }) });
      // Refused for good is done as well: it would be refused again.
      if (r.ok || r.status === 400) await invoke('counts_sent', { key });
      else break;
    }
  } catch { /* offline, or an older shell */ } finally {
    busy = false;
  }
}
