import { invoke } from '@tauri-apps/api/core';
import APP_CONFIG from '@/config';
import { getDeviceId } from '@/utils/deviceId';
import { isLinux, isMac } from '@/utils/helpers';

/**
 * An account, only for who wants more than the free day: signing in goes through the browser, and this computer keeps a
 * token of its own. What it is worth is decided on our server, each time anew.
 */
const NAME = 'account';
/** Only a sign that there is a token, so that nobody else is ever asked for their password store. Also the event's name. */
export const ACCOUNT = 'vt-account';
export const SITE = 'https://vibetranslate.web.id';
/** Another one with every sign-in and sign-out: what was said for one account counts for no other. */
const MARK = 'vt-account-mark';
export const accountMark = (): string => { try { return localStorage.getItem(MARK) ?? ''; } catch { return ''; } };

const has = () => { try { return localStorage.getItem(ACCOUNT) === '1'; } catch { return false; } };
let token = '';
const load = async () => { token = has() ? ((await invoke<string | null>('secret_get', { key: NAME }).catch(() => null)) ?? '') : ''; };
let loaded = load();
// Signed in or out in the settings window: the others hear of it.
if (typeof window !== 'undefined') window.addEventListener('storage', (e) => { if (e.key === ACCOUNT || e.key === MARK) loaded = load(); });

export const sessionHeader = (): Record<string, string> => (token ? { 'X-Session': token } : {});
export const signedIn = () => has();

async function keep(value: string): Promise<void> {
  if (value) await invoke('secret_set', { key: NAME, value }); else await invoke('secret_delete', { key: NAME }).catch(() => { /* it is worth nothing any more */ });
  token = value;
  localStorage.setItem(MARK, crypto.randomUUID());
  if (value) localStorage.setItem(ACCOUNT, '1'); else localStorage.removeItem(ACCOUNT);
  // For what is left, in the sidebar of this same window.
  window.dispatchEvent(new Event(ACCOUNT));
}

export async function ask(path: string, body?: unknown, signal?: AbortSignal): Promise<{ code: number; [k: string]: any }> {
  await loaded;
  const res = await fetch(`${APP_CONFIG.API_URL}/api/${path}`, {
    method: body === undefined ? 'GET' : 'POST', cache: 'no-store', signal,
    headers: { 'X-Device-Id': getDeviceId(), ...sessionHeader(), ...(body === undefined ? {} : { 'Content-Type': 'application/json' }) },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  return { ...(await res.json().catch(() => ({}))), code: res.status };
}

export interface Features { login: boolean; premium: boolean; sync: boolean }
const FEATURES = 'vt-features';
const featuresOf = (f: Record<string, unknown> | null): Features => ({ login: f?.login === true, premium: f?.premium === true, sync: f?.sync === true });
/** What our server said last, for while it does not answer. */
export const lastFeatures = (): Features => { try { return featuresOf(JSON.parse(localStorage.getItem(FEATURES) ?? 'null')); } catch { return featuresOf(null); } };
/** What is switched on for this computer. Null: no answer. */
export async function askFeatures(): Promise<Features | null> {
  const f = await ask('features').catch(() => null);
  if (f?.code !== 200) return null;
  const now = featuresOf(f);
  try { localStorage.setItem(FEATURES, JSON.stringify(now)); } catch { /* asked again the next time */ }
  return now;
}
export const fetchFeatures = async (): Promise<Features> => (await askFeatures()) ?? lastFeatures();

/** Whether the plans can be bought now. */
export const plansOpen = (): Promise<boolean> => fetchFeatures().then((f) => f.premium);

/** A program beside the app: whether this account may have it, and from where. 0: no answer. */
export async function fetchCompanion(arch: string, app: string, /** It is wanted now, not only looked at: that may take one of the free days. */ use = false): Promise<{ code: number; [k: string]: any }> {
  const ctrl = new AbortController(), timer = setTimeout(() => ctrl.abort(), 8000); // AbortSignal.timeout() is missing on an older macOS
  try { await loaded; return await ask(`companion?arch=${encodeURIComponent(arch)}&app=${encodeURIComponent(app)}${use ? '&use=1' : ''}`, undefined, ctrl.signal); } catch { return { code: 0 }; } finally { clearTimeout(timer); }
}
/** With it the program beside the app may ask our server something in the name of who is signed in, for an hour. The sign-in itself stays here. 0: no answer. */
export async function fetchSlip(): Promise<{ code: number; [k: string]: any }> {
  const ctrl = new AbortController(), timer = setTimeout(() => ctrl.abort(), 8000);
  try { await loaded; return token ? await ask('steps/slip', {}, ctrl.signal) : { code: 401 }; } catch { return { code: 0 }; } finally { clearTimeout(timer); }
}
/** The headers that say who asks, for a file that Rust fetches. */
export const whoAsks = async (): Promise<Record<string, string>> => { await loaded; return { 'X-Device-Id': getDeviceId(), ...sessionHeader() }; };
/** Where the plans are shown. */
export const plansPage = (language: string): string => `${SITE}/${language === 'id' ? 'id/' : ''}premium/`;
/** Opens the account at the foot of the sidebar. */
export const OPEN_ACCOUNT = 'vt-account-open';

export interface Me {
  email: string;
  plan: { id: string; name: string; until: number; limits: Record<string, { used: number; limit: number }> } | null;
}

/** "MacBook Pro (16-inch, 2021), M1 Max": what the list of computers on the website shows. */
const computer = async (): Promise<string> => (await invoke<string>('computer_model').catch(() => '')) || (isMac() ? 'Mac' : isLinux() ? 'Linux' : 'Windows');
const TOLD = 'vt-computer';
/** Those that signed in before the app said its model tell it once. */
async function tellComputer(): Promise<void> {
  const name = await computer();
  try { if (localStorage.getItem(TOLD) === name) return; if ((await ask('me/computer', { device: name })).code === 200) localStorage.setItem(TOLD, name); } catch { /* the next time */ }
}

/** Null: this computer is no longer signed in (ended on the website, or the account is gone). Undefined: no answer, or one for who was signed in before. */
export async function fetchMe(): Promise<Me | null | undefined> {
  try {
    await loaded;
    const asked = token, r = await ask('me');
    if (asked !== token) return undefined;
    if (r.code === 401) { await keep(''); return null; }
    if (r.code === 200) void tellComputer();
    return r.code === 200 ? (r as unknown as Me) : undefined;
  } catch { return undefined; }
}

/** This computer gives its place back. Without a connection the token goes all the same, and the place ends on the website. */
export async function signOut(): Promise<void> {
  const ctrl = new AbortController(), timer = setTimeout(() => ctrl.abort(), 4000);
  await ask('me/end', {}, ctrl.signal).catch(() => { /* see above */ });
  clearTimeout(timer);
  await keep('');
}

export type SignIn = 'in' | 'refused' | 'over' | 'closed' | 'offline' | 'store' | 'cancelled';
export interface Waiting { number: number; url: string; computers?: { device: string; platform: string; seen_at: number }[] }

/**
 * Opens the browser and waits for the yes that is given there. `show` gets the number that the page asks for, and later the
 * computers of an account that has no place left: as soon as one of them is ended there, this one gets in.
 */
export async function signIn(lang: string, open: (url: string) => void, show: (w: Waiting) => void, signal: AbortSignal): Promise<SignIn> {
  const pause = () => new Promise<void>((done) => { setTimeout(done, 2000); });
  const platform = isMac() ? 'macos' : isLinux() ? 'linux' : 'windows';
  let start;
  try { start = await ask('login/start', { kind: 'app', platform, device: await computer(), lang }, signal); } catch { return signal.aborted ? 'cancelled' : 'offline'; }
  if (typeof start.url !== 'string' || !start.url.startsWith(`${APP_CONFIG.API_URL}/`)) return 'closed';
  const w: Waiting = { number: start.number, url: start.url };
  show(w); open(w.url);
  while (Date.now() / 1000 < start.until) {
    await pause();
    if (signal.aborted) return 'cancelled';
    // Without a connection for a moment: the next look asks again.
    const r = await ask('login/poll', { id: start.id, poll: start.poll }, signal).catch(() => null);
    if (signal.aborted) return 'cancelled';
    if (r?.status === 'refused' || r?.status === 'over') return r.status;
    if (r?.status === 'full') show({ ...w, computers: r.computers });
    if (r?.status === 'in') { try { await keep(r.token); return 'in'; } catch { return 'store'; } }
  }
  return 'over';
}
