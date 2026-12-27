/** So long after another app came to the front: what was just coming in may finish. */
const AFTER_MS = 4000;

/** While another app is in front nobody in Settings gets a picture to draw. Whoever draws asks for the next one again and
 *  again, also when there is nothing to do, and that alone kept the graphics card awake. Asked for meanwhile, it is
 *  given when Settings is in front again. `away`: another app is in front. Returns what is to be called on a change. */
export function restFrames(away: () => boolean, w: Pick<Window, 'requestAnimationFrame' | 'cancelAnimationFrame'> = window, now: () => number = () => performance.now()): () => void {
  const ask = w.requestAnimationFrame.bind(w), drop = w.cancelAnimationFrame.bind(w);
  // What waits has a number below zero, and keeps it: whoever asked may still take it back later.
  const waits = new Map<number, FrameRequestCallback>(), given = new Map<number, number>();
  let last = 0, since: number | null = away() ? now() : null;
  w.requestAnimationFrame = (draw) => {
    if (since === null || now() - since < AFTER_MS) return ask(draw);
    waits.set(--last, draw);
    return last;
  };
  w.cancelAnimationFrame = (n) => {
    if (n >= 0) return drop(n);
    waits.delete(n);
    const real = given.get(n);
    if (real !== undefined) { given.delete(n); drop(real); }
  };
  return () => {
    if (away()) { since ??= now(); return; }
    since = null;
    for (const [n, draw] of waits) given.set(n, ask((t) => { given.delete(n); draw(t); }));
    waits.clear();
  };
}
