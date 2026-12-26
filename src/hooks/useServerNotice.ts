import { useEffect, useState } from 'react';
import APP_CONFIG from '@/config';

/** Coming back to the window asks again, but not more often than this. */
const AGAIN_MS = 5 * 60_000;
const PATIENCE_MS = 4000;

/**
 * What we have to tell everybody, such as "the free server is down until noon": null almost always.
 * It is only shown. Nothing in the app waits for it or depends on it, and there is nothing to unlock.
 */
export function useServerNotice(): string | null {
  const [notice, setNotice] = useState<string | null>(null);

  useEffect(() => {
    let asked = -AGAIN_MS, over = false;
    const ask = async () => {
      if (performance.now() - asked < AGAIN_MS) return;
      asked = performance.now();
      const giveUp = new AbortController(), timer = setTimeout(() => giveUp.abort(), PATIENCE_MS);
      try {
        const answer = await fetch(`${APP_CONFIG.API_URL}/api/status`, { signal: giveUp.signal });
        if (!answer.ok) return;
        const { warningMessage } = (await answer.json()) as { warningMessage?: unknown };
        if (!over) setNotice(typeof warningMessage === 'string' && warningMessage ? warningMessage : null);
      } catch {
        // Offline, or no answer: the last notice stays.
      } finally {
        clearTimeout(timer);
      }
    };
    void ask();
    window.addEventListener('focus', ask);
    return () => { over = true; window.removeEventListener('focus', ask); };
  }, []);

  return notice;
}
