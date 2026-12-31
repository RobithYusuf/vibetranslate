/** Whether version `a` is older than `b`: "1.0.9" is older than "1.0.10". What is no version is not older than anything, and nothing than it. */
export function isOlder(a: string, b: string): boolean {
  const parts = (v: string) => (/^\d+(?:\.\d+){0,3}$/.test(v) ? v.split('.').map(Number) : null), x = parts(a), y = parts(b);
  if (!x || !y) return false;
  for (let i = 0; i < 4; i++) if ((x[i] ?? 0) !== (y[i] ?? 0)) return (x[i] ?? 0) < (y[i] ?? 0);
  return false;
}
