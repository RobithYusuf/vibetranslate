import { invoke } from '@tauri-apps/api/core';
import { emitTo, listen, type UnlistenFn } from '@tauri-apps/api/event';
import { diag } from '@/services/diag';
import type { Cut, Tumble } from '@/looks/tumble';

/** What the window under the popup is told: the picture of who falls, and where its canvas lies in the popup. */
export interface Thrown { picture: string; cut: Cut; left: number; top: number; zoom: number }

/** The window is not there yet: longer than this nobody waits for it. */
const WAITS_MS = 900;

/** Who rides falls out of the popup, onto the screen: that is drawn in a window of its own. False: there is none, and
 *  it falls behind the edge of the popup. */
export async function throwOut(tumble: Tumble | null, canvas: HTMLCanvasElement): Promise<boolean> {
  const image = tumble?.image;
  if (!image || !image.width) return false;
  const heard: UnlistenFn[] = [];
  let out = false;
  try {
    const box = canvas.getBoundingClientRect();
    const thrown: Thrown = { picture: image.toDataURL(), cut: tumble.cut, left: box.left, top: box.top, zoom: box.width / (canvas.clientWidth || box.width) };
    const on = new Promise<boolean>((done) => {
      setTimeout(() => done(false), WAITS_MS);
      void (async () => {
        heard.push(await listen('fall-ready', () => void emitTo('fall', 'fall-go', thrown)));
        heard.push(await listen('fall-on', () => done(true)));
        if (!(await invoke<boolean>('fall_open'))) done(false);
      })().catch(() => done(false));
    });
    out = await on;
  } catch { /* it falls inside */ }
  heard.forEach((stop) => stop());
  diag('voice', `nobody spoke: it falls ${out ? 'out of' : 'inside'} the popup`);
  if (!out) void invoke('fall_over').catch(() => {});
  return out;
}
