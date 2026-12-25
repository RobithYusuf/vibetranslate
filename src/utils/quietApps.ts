/** An app in which the shortcuts stand aside: how the system knows it, and its name for people. */
export interface QuietApp { id: string; name: string }

export const MAX_QUIET_APPS = 40;

export function sanitizeQuietApps(value: unknown): QuietApp[] {
  if (!Array.isArray(value)) return [];
  const seen = new Set<string>();
  return value
    .filter((v): v is Record<string, unknown> => !!v && typeof v === 'object')
    .map((v) => ({ id: String(v.id ?? '').slice(0, 200), name: String(v.name ?? '').slice(0, 80) }))
    .filter((a) => a.id.trim() && a.name.trim() && !seen.has(a.id) && !!seen.add(a.id))
    .slice(0, MAX_QUIET_APPS);
}
