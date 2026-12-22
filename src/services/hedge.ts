import { fetch as rustFetch } from '@tauri-apps/plugin-http';
import { diag } from '@/services/diag';

type Send = (url: string, init: RequestInit) => Promise<Response>;

/**
 * Send a request, and send it once more when the first has no answer after `hedgeAfterMs` or
 * fails. The first complete answer wins. For requests that are harmless to send twice (the free
 * server counts two with the same X-Request-Id once).
 *
 * The second one goes out through Rust, which has connections of its own. Sent by the page again
 * it went over the very connection that was stuck (HTTP/2 shares one per server): 7 of 14
 * dictations that needed it ended in "server unreachable" anyway (log of 2026-12-19 to 22).
 */
export function hedgedFetch(
  url: string,
  init: RequestInit,
  { hedgeAfterMs, signal, area }: { hedgeAfterMs: number; signal?: AbortSignal; area: string },
  ways: [Send, Send] = [(u, i) => fetch(u, i), (u, i) => rustFetch(u, i)],
): Promise<Response> {
  return new Promise<Response>((resolve, reject) => {
    const ctrls: AbortController[] = [];
    let settled = false;
    let running = 0;
    const finish = (fn: () => void) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      signal?.removeEventListener('abort', onAbort);
      for (const c of ctrls) c.abort();
      fn();
    };
    const attempt = () => {
      const second = ctrls.length > 0;
      const ctrl = new AbortController();
      ctrls.push(ctrl);
      running++;
      // Rust's fetch takes fields out of what it is given: a copy each.
      ways[second ? 1 : 0](url, { ...init, signal: ctrl.signal })
        // With its body: an answer that stops halfway is no answer.
        .then(async (res) => new Response(await res.arrayBuffer(), { status: res.status, statusText: res.statusText, headers: res.headers }))
        .then(
          (res) => finish(() => {
            if (second) diag(area, 'answered over the second connection');
            resolve(res);
          }),
          (err: unknown) => {
            running--;
            if (settled) return;
            if (!second && ctrls.length === 1) again();
            else if (running === 0) finish(() => reject(err));
          },
        );
    };
    const again = () => {
      if (settled || ctrls.length > 1) return;
      clearTimeout(timer);
      diag(area, 'slow or failed connection, trying another one');
      attempt();
    };
    const onAbort = () => finish(() => reject(new DOMException('Aborted', 'AbortError')));
    const timer = setTimeout(again, hedgeAfterMs);
    if (signal?.aborted) { onAbort(); return; }
    signal?.addEventListener('abort', onAbort, { once: true });
    attempt();
  });
}
