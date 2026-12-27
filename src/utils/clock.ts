/**
 * One clock for all that moves in the background: everything is drawn in the same moment. What costs is not the drawing
 * but every time the window has to be shown anew, even for a single point: a third of a processor for Settings with a
 * theme. So there are few of those moments, and none when nobody is looking.
 */
const QUICK_MS = 1000 / 30;
/** With a mouse that lies still: scenery is slow. A popup is always quick. */
const CALM_MS = 1000 / 20;
/** So long after the mouse has moved it stays quick. */
const TOUCHED_MS = 2500;
/** Untouched for so long, everything comes to rest. */
const REST_AFTER_MS = 30_000;
const POPUP_MS = 12_000;
/** With another app in front sooner; but what is just coming in is finished. */
const AWAY_MS = 4000;
/** It slows down and gets going again; it does not stop dead. */
const SLOWS_MS = 700, WAKES_MS = 160;
/** At most this part of the time is for drawing: a slow computer gets fewer pictures, not a busy processor. */
const SHARE = 0.2;
/** The screen is asked a little early, or the picture after the next one would be the first to be had. */
const EARLY_MS = 9;

/** `speed`: 1, and less on the way to rest. */
type Draw = (now: number, speed: number) => void;
const drawers = new Set<Draw>();
let timer: ReturnType<typeof setTimeout> | undefined, frame = 0, last = 0, spent = 0;
/** Only the windows that stay open rest, and only they are calm. */
let until = Infinity, touchedAt = Infinity, speed = 1, resting = false;
let onRest: (rests: boolean) => void = () => {};

function rests(now: boolean): void {
  if (now === resting) return;
  resting = now;
  onRest(now);
}

function ask(): void {
  if (!drawers.size || timer !== undefined || frame || resting) return;
  const now = performance.now(), pace = Math.max(now - touchedAt > TOUCHED_MS ? CALM_MS : QUICK_MS, spent / SHARE);
  timer = setTimeout(() => {
    timer = undefined;
    frame = requestAnimationFrame(draw);
  }, Math.max(0, last + pace - EARLY_MS - now));
}

function draw(now: number): void {
  const passed = Math.min(100, now - last), began = performance.now(), sleepy = began > until;
  frame = 0;
  last = now;
  speed += ((sleepy ? 0 : 1) - speed) * (1 - Math.exp(-passed / (sleepy ? SLOWS_MS : WAKES_MS)));
  if (sleepy && speed < 0.03) { speed = 0; rests(true); return; }
  for (const one of [...drawers]) {
    if (!drawers.has(one)) continue;
    // What cannot be drawn stands still, and the others go on.
    try { one(now, speed); } catch (e) { drawers.delete(one); console.error(e); }
  }
  spent += (Math.min(60, performance.now() - began) - spent) * 0.1;
  ask();
}

function awakeFor(ms: number): void {
  until = Math.max(until, performance.now() + ms);
  if (!resting) return;
  // What it missed is not made up for.
  last = performance.now();
  rests(false);
  ask();
}

/** `one` is called for every picture until what comes back is called. A newcomer that finds everything at rest is drawn for
 *  a few seconds; not one that comes again and again by itself (`wakes`), or there would never be rest. */
export function everyPicture(one: Draw, wakes = true): () => void {
  drawers.add(one);
  if (wakes && (resting || until - performance.now() < 500)) awakeFor(AWAY_MS);
  ask();
  return () => {
    drawers.delete(one);
    if (drawers.size) return;
    clearTimeout(timer);
    timer = undefined;
    cancelAnimationFrame(frame);
    frame = 0;
  };
}

/** Something new is there to be seen. */
export const awake = (): void => awakeFor(POPUP_MS);

/** For a window that stays open: it rests when nobody touches it, and Settings sooner with another app in front. The popup of
 *  a translation is never in front, and rests once it has been read (`popup`). `told` hears of it. */
export function restWhenLeft(told: (rests: boolean) => void, popup = false): () => void {
  onRest = told;
  const after = popup ? POPUP_MS : REST_AFTER_MS;
  const touched = () => {
    if (!popup && !document.hasFocus()) return;
    touchedAt = performance.now();
    awakeFor(after);
  };
  const left = () => { if (!popup) until = performance.now() + AWAY_MS; };
  const hints = ['mousemove', 'mousedown', 'keydown', 'wheel', 'focus'] as const;
  hints.forEach((h) => window.addEventListener(h, touched, { passive: true, capture: true }));
  window.addEventListener('blur', left);
  touchedAt = performance.now();
  until = touchedAt + (popup || document.hasFocus() ? after : AWAY_MS);
  // Without anything to draw nobody would notice that it is time to rest: the endless movements of the styles do.
  const check = setInterval(() => { if (!drawers.size && performance.now() > until) rests(true); }, 2000);
  return () => {
    clearInterval(check);
    hints.forEach((h) => window.removeEventListener(h, touched, { capture: true }));
    window.removeEventListener('blur', left);
    until = touchedAt = Infinity;
    rests(false);
    onRest = () => {};
  };
}
