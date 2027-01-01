import { useEffect, useState } from 'react';
import { getVersion } from '@tauri-apps/api/app';
import { invoke } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';
import { useAppStore } from '@/stores/appStore';
import { isMac } from '@/utils/helpers';
import { isOlder } from '@/utils/versions';
import { ACCOUNT, fetchCompanion, whoAsks } from './account';

/** What the server has for this computer, or why it does not give it. Null: no answer. */
export type Offer = { is: 'ok'; version: string; size: number; sha256: string; url: string; tooOld: boolean } | { is: 'signed out' | 'plan' } | null;
/** A program that is fetched beside the app and brings a page of its own (src-tauri/src/companion_file.rs). `may`: it can be used now. */
export interface Companion { title: Record<string, string>; there: string | null; offer: Offer; may: boolean; /** One is here that is too old to be started. */ old?: boolean; /** Counts the tickets it asked for: its page is opened again with a new one. */ round?: number }

const KEY = 'vt-companion', KEPT_MS = 7 * 86_400_000, AGAIN_MS = 3_600_000;
interface Kept { at: number; may: boolean; title: Record<string, string>; offer?: Offer }
const read = (): Kept | null => { try { const k = JSON.parse(localStorage.getItem(KEY) ?? 'null') as Kept | null; return k?.title && Date.now() - k.at < KEPT_MS ? k : null; } catch { return null; } };
const TRIAL = !!import.meta.env.VITE_COMPANION_TRIAL; // a build of our own, to try the two together without the server

const isTitle = (v: unknown): v is Record<string, string> => !!v && typeof v === 'object' && typeof (v as Record<string, unknown>).en === 'string';
/** Whether it may be used says the server, and only it. Without an answer what it said last counts for some days. */
async function look(now: boolean, use: boolean): Promise<Companion | null> {
  if (!isMac()) return null;
  const [arch, there, app] = await Promise.all([invoke<string>('companion_arch'), invoke<string | null>('companion_version'), getVersion()]), was = read();
  const about = () => (there === null ? Promise.resolve(null) : invoke<{ title: Record<string, string> }>('companion_about').then((a) => a.title, () => null));
  if (TRIAL) { const title = await about(); return title && { title, there, offer: null, may: true }; }
  // It is here and may be used: asked once an hour whether that is still so, and whether there is a newer one.
  if (!now && there !== null && was?.may && was.offer && Date.now() - was.at < AGAIN_MS) return { title: was.title, there, offer: was.offer, may: true };
  const r = await fetchCompanion(arch, app, use);
  if (r.code === 404 || r.code === 503) { localStorage.removeItem(KEY); return null; }
  if (r.code === 200 && typeof r.ticket === 'string') await invoke('companion_ticket', { ticket: r.ticket, device: (await whoAsks())['X-Device-Id'] });
  const offer: Offer = r.code === 200 ? { is: 'ok', version: String(r.version), size: Number(r.size), sha256: String(r.sha256), url: String(r.url), tooOld: isOlder(app, String(r.app ?? '')) } : r.code === 401 ? { is: 'signed out' } : r.code === 403 ? { is: 'plan' } : null;
  const title = isTitle(r.title) ? r.title : was?.title;
  if (!title) return null;
  const may = offer ? offer.is === 'ok' : !!was?.may;
  if (offer) try { localStorage.setItem(KEY, JSON.stringify({ at: Date.now(), may, title, offer } satisfies Kept)); } catch { /* asked again next time */ }
  const old = there === null && (await invoke<boolean>('companion_outdated').catch(() => false));
  return { title, there, offer, may: may && there !== null, old };
}
let now: Companion | null = null, round = 0;
const heard = new Set<(c: Companion | null) => void>();
export async function lookForCompanion(atOnce = true, use = false): Promise<void> {
  let answered = true;
  now = await look(atOnce, use).catch(() => { answered = false; return now; });
  if (now) now.round = round;
  // Its key does nothing for somebody who may not use it any more: not theirs now, switched off for all, or no answer for too long.
  // One that only has to be exchanged keeps its key, also until the internet is back.
  const exchanged = !!now?.old && (now.offer === null || now.offer.is === 'ok');
  if (answered && !now?.may && !exchanged && useAppStore.getState().prefs.companionOn) useAppStore.getState().setPref('companionOn', false);
  heard.forEach((f) => f(now));
}
/** It wants a new ticket. Heard by the settings and by the hidden page, whichever is there. */
export function onTicketWanted(): () => void {
  const un = listen('companion-ticket', () => { round++; void lookForCompanion(true, true); });
  return () => { void un.then((f) => f()); };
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
/** Fetches what was offered; throws why it did not come. The one that runs ends, and the next look at its page starts the new one. */
export async function getCompanion(o: Extract<Offer, { is: 'ok' }>): Promise<void> {
  await invoke('companion_get', { offer: { version: o.version, size: o.size, sha256: o.sha256, url: o.url }, headers: await whoAsks() });
  await invoke('companion_ends').catch(() => { /* it did not run */ });
  await lookForCompanion();
}
/** One that is too old is exchanged without being asked for: nothing of it can run, and whoever only presses its key never sees its page. */
export async function renewCompanion(): Promise<void> {
  await lookForCompanion(false);
  if (now?.old && now.offer?.is === 'ok' && !now.offer.tooOld) await getCompanion(now.offer).catch(() => { /* in an hour again, or when its page is opened */ });
}
/** Takes the program away; its settings and what it kept stay. */
export async function removeCompanion(): Promise<void> {
  await invoke('companion_remove');
  useAppStore.getState().setPref('companionOn', false);
  await lookForCompanion();
}
/** A newer one than the one that is here, if this app can work with it. */
export const newerOf = (c: Companion): Extract<Offer, { is: 'ok' }> | null => (c.there !== null && c.offer?.is === 'ok' && !c.offer.tooOld && isOlder(c.there, c.offer.version) ? c.offer : null);
