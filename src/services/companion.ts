import { useEffect, useState } from 'react';
import { getVersion } from '@tauri-apps/api/app';
import { invoke } from '@tauri-apps/api/core';
import { useAppStore } from '@/stores/appStore';
import { isMac } from '@/utils/helpers';
import { isOlder } from '@/utils/versions';
import { ACCOUNT, fetchCompanion, whoAsks } from './account';

/** What the server has for this computer, or why it does not give it. Null: no answer. */
export type Offer = { is: 'ok'; version: string; size: number; sha256: string; url: string; tooOld: boolean } | { is: 'signed out' | 'plan' } | null;
/** A program that is fetched beside the app and brings a page of its own (src-tauri/src/companion_file.rs). `may`: it can be used now. */
export interface Companion { title: Record<string, string>; there: string | null; offer: Offer; may: boolean }

const KEY = 'vt-companion', KEPT_MS = 7 * 86_400_000, A_DAY = 86_400_000;
interface Kept { at: number; may: boolean; title: Record<string, string>; offer?: Offer }
const read = (): Kept | null => { try { const k = JSON.parse(localStorage.getItem(KEY) ?? 'null') as Kept | null; return k?.title && Date.now() - k.at < KEPT_MS ? k : null; } catch { return null; } };
const TRIAL = !!import.meta.env.VITE_COMPANION_TRIAL; // a build of our own, to try the two together without the server

const isTitle = (v: unknown): v is Record<string, string> => !!v && typeof v === 'object' && typeof (v as Record<string, unknown>).en === 'string';
/** Whether it may be used says the server, and only it. Without an answer what it said last counts for some days. */
async function look(now: boolean): Promise<Companion | null> {
  if (!isMac()) return null;
  const [arch, there, app] = await Promise.all([invoke<string>('companion_arch'), invoke<string | null>('companion_version'), getVersion()]), was = read();
  const about = () => (there === null ? Promise.resolve(null) : invoke<{ title: Record<string, string> }>('companion_about').then((a) => a.title, () => null));
  if (TRIAL) { const title = await about(); return title && { title, there, offer: null, may: true }; }
  // It is here and may be used: asked once a day whether that is still so, and whether there is a newer one.
  if (!now && there !== null && was?.may && was.offer && Date.now() - was.at < A_DAY) return { title: was.title, there, offer: was.offer, may: true };
  const r = await fetchCompanion(arch, app);
  if (r.code === 404 || r.code === 503) { localStorage.removeItem(KEY); return null; }
  const offer: Offer = r.code === 200 ? { is: 'ok', version: String(r.version), size: Number(r.size), sha256: String(r.sha256), url: String(r.url), tooOld: isOlder(app, String(r.app ?? '')) } : r.code === 401 ? { is: 'signed out' } : r.code === 403 ? { is: 'plan' } : null;
  const title = isTitle(r.title) ? r.title : was?.title;
  if (!title) return null;
  const may = offer ? offer.is === 'ok' : !!was?.may;
  if (offer) try { localStorage.setItem(KEY, JSON.stringify({ at: Date.now(), may, title, offer } satisfies Kept)); } catch { /* asked again next time */ }
  return { title, there, offer, may: may && there !== null };
}
let now: Companion | null = null;
const heard = new Set<(c: Companion | null) => void>();
export async function lookForCompanion(atOnce = true): Promise<void> {
  now = await look(atOnce).catch(() => now);
  // Its key does nothing for somebody who may not use it any more.
  if (now?.offer && !now.may && useAppStore.getState().prefs.companionOn) useAppStore.getState().setPref('companionOn', false);
  heard.forEach((f) => f(now));
}
export function useCompanion(): Companion | null {
  const [c, set] = useState(now);
  useEffect(() => {
    const again = () => { void lookForCompanion(); };
    heard.add(set); void lookForCompanion(false);
    window.addEventListener(ACCOUNT, again);
    return () => { heard.delete(set); window.removeEventListener(ACCOUNT, again); };
  }, []);
  return c;
}
/** Fetches what was offered; throws why it did not come. The one that runs ends, and the next look at its page starts the new one. */
export async function getCompanion(o: Extract<Offer, { is: 'ok' }>): Promise<void> {
  await invoke('companion_get', { offer: { version: o.version, size: o.size, sha256: o.sha256, url: o.url }, headers: await whoAsks() });
  await invoke('companion_ends').catch(() => { /* it did not run */ });
  await lookForCompanion();
}
/** Takes the program away; its settings and what it kept stay. */
export async function removeCompanion(): Promise<void> {
  await invoke('companion_remove');
  useAppStore.getState().setPref('companionOn', false);
  await lookForCompanion();
}
/** A newer one than the one that is here, if this app can work with it. */
export const newerOf = (c: Companion): Extract<Offer, { is: 'ok' }> | null => (c.there !== null && c.offer?.is === 'ok' && !c.offer.tooOld && isOlder(c.there, c.offer.version) ? c.offer : null);
