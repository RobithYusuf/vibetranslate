import { useEffect, useState } from 'react';
import { getVersion } from '@tauri-apps/api/app';
import { invoke } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';
import { useAppStore } from '@/stores/appStore';
import { isMac } from '@/utils/helpers';
import { isOlder } from '@/utils/versions';
import { ACCOUNT, accountMark, fetchCompanion, fetchSlip, signedIn, whoAsks } from './account';

/** What the server has for this computer, or why it does not give it. Null: no answer. `bought`: theirs on every day. `lowest`: older ones are exchanged at once. */
export type Offer = { is: 'ok'; version: string; size: number; sha256: string; url: string; tooOld: boolean; bought?: boolean; lowest?: string } | { is: 'signed out' | 'plan' } | null;
type Given = Extract<Offer, { is: 'ok' }>;
/** A program that is fetched beside the app and brings a page of its own (src-tauri/src/companion_file.rs). `may`: it can be used now. */
export interface Companion { title: Record<string, string>; there: string | null; offer: Offer; may: boolean; /** One is here that is too old to be started. */ old?: boolean; /** Counts the tickets it asked for: its page is opened again with a new one. */ round?: number }

const KEY = 'vt-companion', KEPT_MS = 7 * 86_400_000, AGAIN_MS = 3_600_000;
/** The version of the app that it was last brought up to: people know only that one. */
const WITH = 'vt-companion-with';
/** Its key was on when the internet had been away for too long: it is on again with the next yes. */
const WAITS = 'vt-companion-waits';
const stored = (k: string): string | null => { try { return localStorage.getItem(k); } catch { return null; } };
const store = (k: string, v: string | null): void => { try { if (v === null) localStorage.removeItem(k); else localStorage.setItem(k, v); } catch { /* asked again next time */ } };
interface Kept { at: number; /** Whose answer it was. */ who?: string; app?: string; may: boolean; title: Record<string, string>; offer?: Offer }
const read = (): Kept | null => { try { const k = JSON.parse(localStorage.getItem(KEY) ?? 'null') as Kept | null; return k?.title ? k : null; } catch { return null; } };
const TRIAL = !!import.meta.env.VITE_COMPANION_TRIAL; // a build of our own, to try the two together without the server

const isTitle = (v: unknown): v is Record<string, string> => !!v && typeof v === 'object' && typeof (v as Record<string, unknown>).en === 'string';
function offerOf(r: { code: number; [k: string]: any }, app: string): Offer {
  if (r.code === 200) return { is: 'ok', version: String(r.version), size: Number(r.size), sha256: String(r.sha256), url: String(r.url), tooOld: isOlder(app, String(r.app ?? '')), bought: r.bought === true, ...(typeof r.lowest === 'string' ? { lowest: r.lowest } : {}) };
  // Only in our server's own words: a network that stands in between (a hotel, a firewall) also says 401 and 403.
  return r.code === 401 && r.error === 'signed out' ? { is: 'signed out' } : r.code === 403 && r.error === 'plan' ? { is: 'plan' } : null;
}
/** Whether it may be used says the server, and only it. Without an answer what it said last counts for some days. */
async function look(now: boolean, use: boolean): Promise<Companion | null> {
  if (!isMac()) return null;
  const [arch, there, app] = await Promise.all([invoke<string>('companion_arch'), invoke<string | null>('companion_version'), getVersion()]), who = accountMark();
  let was = read();
  // Signed out, or somebody else signed in: nothing that was said before counts for them, and its ticket goes.
  if (was && (was.who ?? '') !== who) {
    was = { at: 0, who, may: false, title: was.title };
    store(KEY, JSON.stringify(was));
    await invoke('companion_forget').catch(() => { /* it ends when its ticket is over */ });
  }
  const about = () => (there === null ? Promise.resolve(null) : invoke<{ title: Record<string, string> }>('companion_about').then((a) => a.title, () => null));
  if (TRIAL) { const title = await about(); return title && { title, there, offer: null, may: true }; }
  // It is here and may be used: asked once an hour whether that is still so, and whether there is a newer one.
  if (!now && there !== null && was?.may && was.offer && was.app === app && Date.now() - was.at < AGAIN_MS) return { title: was.title, there, offer: was.offer, may: true };
  const r = await fetchCompanion(arch, app, use);
  // Meanwhile it is another account: theirs is asked for by itself.
  if (accountMark() !== who) throw new Error('another account');
  // Only in our server's own words, here too: a 503 can also be a server that is busy for a moment.
  if ((r.code === 404 && r.error === 'none') || (r.code === 503 && r.error === 'closed')) { store(KEY, null); return null; }
  if (r.code === 200 && typeof r.ticket === 'string') await invoke('companion_ticket', { ticket: r.ticket, device: (await whoAsks())['X-Device-Id'] });
  const offer = offerOf(r, app);
  const title = isTitle(r.title) ? r.title : was?.title;
  if (!title) return null;
  // `use` without an answer: the program has just said that its ticket is over, whatever was said last.
  const may = offer ? offer.is === 'ok' : !use && !!was?.may && Date.now() - was.at < KEPT_MS;
  if (offer) store(KEY, JSON.stringify({ at: Date.now(), who, app, may, title, offer } satisfies Kept));
  const old = there === null && (await invoke<boolean>('companion_outdated').catch(() => false));
  return { title, there, offer, may: may && there !== null, old };
}
let now: Companion | null = null, round = 0;
const heard = new Set<(c: Companion | null) => void>();
export const companionNow = (): Companion | null => now;
let turn: Promise<void> = Promise.resolve();
/** One after the other: an answer that was long under way must not undo a newer one. */
export function lookForCompanion(atOnce = true, use = false): Promise<void> {
  const mine = turn.then(() => looked(atOnce, use));
  turn = mine.catch(() => { /* whoever asked hears of it */ });
  return mine;
}
async function looked(atOnce: boolean, use: boolean): Promise<void> {
  let answered = true;
  now = await look(atOnce, use).catch(() => { answered = false; return now; });
  if (now) now.round = round;
  // Not theirs any more: it goes from this computer, its settings stay. Never without a clear no: whoever is offline or signed out keeps
  // the file, and the program itself stops when its ticket is over (7 days at most). In use: in an hour again.
  if (now?.offer?.is === 'plan' && (now.there !== null || now.old)) { const c = now; await invoke('companion_remove').then(() => { c.there = null; c.old = false; }, () => {}); }
  // Its key does nothing for somebody who may not use it any more: not theirs now, switched off for all, or no answer for too long.
  // One that only has to be exchanged keeps its key, also until the internet is back.
  const exchanged = !!now?.old && (now.offer === null || now.offer.is === 'ok');
  const { prefs, setPref } = useAppStore.getState();
  if (answered && !now?.may && !exchanged && !(use && now?.offer === null) && prefs.companionOn) { store(WAITS, now && now.offer === null ? '1' : null); setPref('companionOn', false); }
  else if (now?.may && stored(WAITS)) { store(WAITS, null); setPref('companionOn', true); }
  else if (now?.offer && now.offer.is !== 'ok') store(WAITS, null);
  heard.forEach((f) => f(now));
}
/** A slip, or that there is none: it waits for the answer. */
async function handSlip(): Promise<void> {
  const r = await fetchSlip();
  await invoke('companion_tell', { what: 'slip', data: { slip: r.code === 200 && typeof r.slip === 'string' ? r.slip : '', code: r.code } });
}
/** It wants a new ticket, or a slip. Heard by the settings and by the hidden page, whichever is there. */
export function onTicketWanted(): () => void {
  const un = [listen('companion-ticket', () => { round++; void lookForCompanion(true, true); }), listen('companion-slip', () => { void handSlip(); })];
  return () => { un.forEach((u) => void u.then((f) => f())); };
}
export function useCompanion(): Companion | null {
  const [c, set] = useState(now);
  useEffect(() => {
    const again = () => { void lookForCompanion(); };
    heard.add(set); void lookForCompanion(false);
    window.addEventListener(ACCOUNT, again);
    const deaf = onTicketWanted();
    return () => { deaf(); heard.delete(set); window.removeEventListener(ACCOUNT, again); };
  }, []);
  return c;
}
const fetched = async (o: Given, held = false): Promise<void> => invoke('companion_get', { offer: { version: o.version, size: o.size, sha256: o.sha256, url: o.url }, headers: await whoAsks(), held });
/** Fetches what was offered; throws why it did not come. The one that runs ends, and the next look at its page starts the new one. `idle`: only if nobody sees it. */
export async function getCompanion(o: Given, idle = false): Promise<void> {
  await fetched(o);
  store(WITH, await getVersion());
  await invoke('companion_ends', { idle }).catch(() => { /* it did not run */ });
  await lookForCompanion();
}
/**
 * It belongs to the app, and nobody has to know of it: it comes with an update of the app (`besideUpdate`). This is for what that left
 * open: the download broke off, it was bought since, or the one that is here cannot wait. A newer one alone waits for the next update.
 */
export async function renewCompanion(): Promise<void> {
  // Signed out with its key still on: that has to be found out too.
  if (!signedIn() && !useAppStore.getState().prefs.companionOn) return;
  await lookForCompanion(false);
  const c = now, app = await getVersion(), o = c?.offer?.is === 'ok' && !c.offer.tooOld ? c.offer : null;
  if (!c || !o) return;
  const newer = c.there !== null && isOlder(c.there, o.version), cannotWait = c.there !== null && !!o.lowest && isOlder(c.there, o.lowest);
  if (c.there !== null && !newer) return store(WITH, app);
  const due = c.old || (newer ? cannotWait || stored(WITH) !== app : o.bought);
  if (due) await getCompanion(o, !c.old && !cannotWait).catch(() => { /* in an hour again, or when its page is opened */ });
}
/** What comes with an update of the app to `app`: how large it is, the way to fetch it, and the way to put it in its place, or not. */
export interface Beside { size: number; get: (told: (part: number) => void) => Promise<void>; settle: (take: boolean) => Promise<void> }
/** Null: nothing comes with it, because it is not theirs, or there is no newer one. Nothing here may hold up the update itself. */
export async function besideUpdate(app: string): Promise<Beside | null> {
  if (!isMac() || TRIAL || !signedIn()) return null;
  try {
    const [arch, there, old] = await Promise.all([invoke<string>('companion_arch'), invoke<string | null>('companion_version'), invoke<boolean>('companion_outdated')]);
    const o = offerOf(await fetchCompanion(arch, app), app);
    if (o?.is !== 'ok' || o.tooOld || !(there === null ? old || o.bought : isOlder(there, o.version))) return null;
    let here = false;
    return {
      size: o.size,
      get: async (told) => {
        const un = await listen<number>('companion-coming', ({ payload }) => told(payload / 100));
        try { await fetched(o, true); here = true; } finally { un(); }
      },
      settle: async (take) => { await invoke('companion_settle', { take: take && here }); if (take && here) store(WITH, app); },
    };
  } catch { return null; }
}
