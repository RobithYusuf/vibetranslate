import APP_CONFIG from '@/config';
import { getDeviceId } from '@/utils/deviceId';
import { appHeader } from './appTag';

/** One kind of use of the free server, for this install and today. */
export interface Allowance {
  used: number;
  /** 0 = no limit. */
  limit: number;
  /** When it starts again, in unix seconds. */
  resetAt: number;
}

export interface Allowances {
  translate: Allowance | null;
  transcribe: Allowance | null;
  /** Of a month that was paid for, until then. Each kind goes over to the free day when its month is used up. */
  plan: { until: number; translate: Allowance | null; transcribe: Allowance | null } | null;
}

const read = (a: unknown): Allowance | null => {
  const q = a as Partial<Allowance> | undefined;
  return q && typeof q.used === 'number' && typeof q.limit === 'number' && q.limit > 0 && typeof q.resetAt === 'number'
    ? (q as Allowance)
    : null;
};

/** What is left of today's free translations and dictations. Asking does not use any. Null when the server does not say. */
export async function fetchAllowances(signal?: AbortSignal): Promise<Allowances | null> {
  try {
    const res = await fetch(`${APP_CONFIG.API_URL}/api/quota`, {
      cache: 'no-store',
      headers: { 'X-Device-Id': getDeviceId(), ...appHeader() },
      signal,
    });
    if (!res.ok) return null;
    const body = await res.json();
    const p = body?.plan, of = (a: unknown) => read({ ...(a as object), resetAt: p.until });
    const plan = typeof p?.until === 'number' ? { until: p.until, translate: of(p.translate), transcribe: of(p.transcribe) } : null;
    return { translate: read(body?.translate), transcribe: read(body?.transcribe), plan };
  } catch {
    return null;
  }
}
