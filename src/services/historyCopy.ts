import { invoke } from '@tauri-apps/api/core';
import { modelName, type Step } from '@/utils/made';
import { ask, signedIn } from './account';

/**
 * A copy of the history for one's own account page on the website, for who switched it on. New and changed entries go along, deleted
 * ones are deleted there too. Our server keeps it locked, each person with their own key, and shows it only to who is signed in
 * (worker/src/routes/history.ts). Of a film nothing is sent, and no picture and no window title of anything.
 */
/** What is kept of it in every window. Also the event's name within one. */
export const COPY = 'vt-history-copy';
const AT_ONCE = 40, LONGEST = 10_000, TOGETHER = 150_000;

/** `begun` names the copy: after off and on again it is another one. `at` and `after`: the last change that has gone. `missed`: where the first one stands that could not go, and why. */
export interface CopyState { begun: number; at: number; after: string; missed?: { at: number; after: string; why: 'plan' | 'full' }; /** When all of it was there. */ done?: number }
interface Change { id: string; createdAt: number; updatedAt: number; deleted: boolean; kind: string; source: string; result: string; sourceLang: string; targetLang: string; app: string; made?: Step[] }

export function copyState(): CopyState | null {
  try { const s = JSON.parse(localStorage.getItem(COPY) ?? 'null'); return s && Number.isFinite(s.begun) && Number.isFinite(s.at) && typeof s.after === 'string' ? s : null; } catch { return null; }
}
function keep(s: CopyState | null): void {
  if (s) localStorage.setItem(COPY, JSON.stringify(s)); else localStorage.removeItem(COPY);
  window.dispatchEvent(new Event(COPY));
}

export type Begun = 'on' | 'signedOut' | 'plan' | 'closed' | 'offline';
/** Switches it on. A second computer of the same account joins the copy that is there. */
export async function beginCopy(): Promise<Begun> {
  if (!signedIn()) return 'signedOut';
  const r = await ask('me/history/on', {}).catch(() => ({ code: 0 }) as { code: number; begun?: unknown });
  if (r.code === 200 && typeof r.begun === 'number') { keep({ begun: r.begun, at: 0, after: '' }); return 'on'; }
  return r.code === 401 ? 'signedOut' : r.code === 402 ? 'plan' : r.code === 404 ? 'closed' : 'offline';
}

export type Ended = 'gone' | 'stopped' | 'offline';
/**
 * Switches it off: the copy on the website is deleted. 'stopped': nothing more goes up, but the copy is still there, because nobody is
 * signed in, or somebody else, whose own copy is not ours to delete. 'offline': no answer, so nothing has changed.
 */
export async function endCopy(): Promise<Ended> {
  const r = await ask('me/history/off', { begun: copyState()?.begun }).catch(() => ({ code: 0 }));
  if (r.code !== 200 && r.code !== 401 && r.code !== 409) return 'offline';
  keep(null);
  return r.code === 200 ? 'gone' : 'stopped';
}

const cut = (s: string) => (s.length > LONGEST ? `${s.slice(0, LONGEST)}…` : s);
const entryOf = (c: Change) => ({ k: c.kind, s: cut(c.source), r: cut(c.result), f: c.sourceLang.slice(0, 40), t: c.targetLang.slice(0, 40), a: c.app.slice(0, 200),
  // How it was made, with the names of the models as people write them: the website knows no list of them.
  m: (c.made ?? []).slice(0, 6).map((s) => ({ d: s.did, n: modelName(s.by).slice(0, 80), p: s.at, ms: s.ms })) });
const sizeOf = (v: unknown) => new TextEncoder().encode(JSON.stringify(v)).length;

let busy = false, again = false;
/** Brings the website up to date. Safe to call at any time and from every window: what goes twice is only written twice. */
export async function copyHistory(): Promise<void> {
  if (busy) { again = true; return; }
  if (!copyState() || !signedIn()) return;
  busy = true;
  try { do { again = false; await run(); } while (again); } catch { /* offline: the next time */ } finally { busy = false; }
}

async function run(): Promise<void> {
  const begun = copyState();
  if (!begun) return;
  // A clock that was ahead: all of it once more, instead of nothing until it is that late again.
  let s: CopyState = begun.at > Date.now() + 60_000 ? { begun: begun.begun, at: 0, after: '' } : begun;
  if (s.missed) {
    const is = await ask('me/history');
    if (is.code === 200 && is.may) s = { begun: s.begun, at: s.missed.at, after: s.missed.after };
  }
  for (;;) {
    const found = await invoke<Change[]>('history_changes', { since: s.at, after: s.after, limit: AT_ONCE });
    if (!found.length) break;
    const items: { id: string; at: number; entry: ReturnType<typeof entryOf> | null }[] = []; let size = 0, upTo = 0;
    for (const c of found) {
      // Nothing in it that could be read there.
      const entry = c.deleted || !(c.source || c.result) ? null : s.missed ? undefined : entryOf(c), more = entry ? sizeOf(entry) : 0;
      if (upTo && size + more > TOGETHER) break;
      if (entry !== undefined) items.push({ id: c.id, at: c.createdAt, entry });
      size += more; upTo++;
    }
    const r = items.length ? await ask('me/history/put', { begun: s.begun, items }) : { code: 200 };
    // Switched off or begun anew meanwhile, here or in another window.
    if (copyState()?.begun !== s.begun) return;
    // Switched off on the website, or somebody else is signed in now.
    if (r.code === 409) return keep(null);
    // No plan any more, or no room: new ones wait, but what is deleted here is still deleted there.
    if ((r.code === 402 || r.code === 507) && !s.missed) { s = { ...s, missed: { at: s.at, after: s.after, why: r.code === 402 ? 'plan' : 'full' } }; keep(s); continue; }
    if (r.code !== 200) return;
    const last = found[upTo - 1];
    s = { ...s, at: last.updatedAt, after: last.id }; keep(s);
    if (found.length < AT_ONCE && upTo === found.length) break;
    // Not more than our server takes from one address in a minute.
    await new Promise((f) => setTimeout(f, 700));
  }
  if (copyState()?.begun === s.begun) keep({ ...s, done: Date.now() });
}
