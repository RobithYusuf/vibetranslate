import { APP_CONFIG } from '@/config';
import { asWritten } from '@/utils/asWritten';
import { getDeviceId } from '@/utils/deviceId';
import { appHeader } from './appTag';
import { UsedUp, type AskForLines } from './recordingTranslation';
import { withTimeout } from './openai';

/** The server has 45 seconds for a portion. */
const MOST_MS = 50_000;

/** The sentences of a recording, translated on our server (worker/src/routes/lines.ts). */
export const serverLines = (from: string, to: string): AskForLines => async (lines, signal) => {
  const res = await fetch(`${APP_CONFIG.API_URL}/api/lines`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-Device-Id': getDeviceId(), ...appHeader() },
    body: JSON.stringify({ from, to, lines }),
    signal: withTimeout(signal, MOST_MS),
  });
  if (res.status === 429) throw new UsedUp();
  if (!res.ok) throw new Error(`server ${res.status}`);
  const { lines: out } = (await res.json()) as { lines?: unknown };
  if (!Array.isArray(out)) throw new Error('no lines');
  return lines.map((l, i) => (typeof out[i] === 'string' && out[i] ? asWritten(l, out[i], to) : ''));
};
