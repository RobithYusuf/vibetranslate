import { boostFor, learned, type Heard, type Known } from '@/utils/micScore';

/** What the app knows of each microphone it has heard, by name. Every window shares this storage:
 *  the recording popup learns, Settings shows. Loudness only, never sound. */
const KEY = 'vt-microphones';
const MOST = 12;

const isHeard = (h: unknown): h is Known => {
  const o = h as Known | null;
  return !!o && Number.isFinite(o.voiceDb) && Number.isFinite(o.noiseDb) && Number.isFinite(o.clipped) && (o.usualDb === undefined || Number.isFinite(o.usualDb));
};

function read(): Record<string, Known> {
  try {
    const raw = JSON.parse(localStorage.getItem(KEY) ?? '{}') as Record<string, unknown>;
    return Object.fromEntries(Object.entries(raw).filter((e): e is [string, Known] => isHeard(e[1])));
  } catch {
    return {};
  }
}

function write(name: string, h: Known): void {
  const all = read();
  delete all[name]; // the one used last stands last
  try {
    localStorage.setItem(KEY, JSON.stringify(Object.fromEntries([...Object.entries(all), [name, h] as const].slice(-MOST))));
  } catch { /* it is learned again next time */ }
}

/** The boost for every known microphone, in dB. */
export function knownBoosts(): Record<string, number> {
  return Object.fromEntries(Object.entries(read()).map(([name, h]) => [name, boostFor(h)]));
}

export const knownBoost = (name: string): number | null => knownBoosts()[name] ?? null;

/** How loud the voice usually is with this microphone, from the dictations. */
export const usualVoice = (name: string): number | undefined => read()[name]?.usualDb;

/** After a check: it was measured on purpose, so it counts alone. What is usual only dictations tell. */
export function rememberMic(name: string, h: Heard): void {
  if (name && h.voiceDb !== null && h.noiseDb !== null) write(name, { ...h, usualDb: read()[name]?.usualDb });
}

/** After a dictation. */
export function learnMic(name: string, now: Heard): void {
  const next = name ? learned(read()[name], now) : undefined;
  if (next) write(name, next);
}
