#!/usr/bin/env node
/** What moves in the background shares one clock: few pictures, fewer with a still mouse, none when nobody looks, and it
 *  gets going again (src/utils/clock.ts). Run: node scripts/test-clock.mjs */
import assert from 'node:assert/strict';

/** A screen of 60 pictures a second, a window and a time of our own. */
let now = 1000, n = 0, focused = true, heavy = 0;
const waits = new Map(), hears = {};
const at = (when, f) => { waits.set(++n, { when, f }); return n; };
globalThis.performance = { now: () => now };
globalThis.setTimeout = (f, ms) => at(now + ms, f);
globalThis.clearTimeout = globalThis.cancelAnimationFrame = (k) => { waits.delete(k); };
globalThis.requestAnimationFrame = (f) => { const when = Math.ceil((now + 0.01) / (1000 / 60)) * (1000 / 60); return at(when, () => f(when)); };
globalThis.setInterval = (f, ms) => { const again = () => { f(); at(now + ms, again); }; return at(now + ms, again); };
globalThis.clearInterval = () => {};
globalThis.document = { hasFocus: () => focused };
globalThis.window = { addEventListener: (k, f) => { (hears[k] ??= new Set()).add(f); }, removeEventListener: (k, f) => hears[k]?.delete(f) };
const does = (what) => hears[what]?.forEach((f) => f({}));
const run = (ms) => { const end = now + ms; for (;;) { const [k, v] = [...waits].sort((a, b) => a[1].when - b[1].when)[0] ?? []; if (!v || v.when > end) break; waits.delete(k); now = Math.max(now, v.when); v.f(); } now = end; };
const fresh = async () => { waits.clear(); for (const k in hears) delete hears[k]; focused = true; heavy = 0; return import(`../src/utils/clock.ts?${++n}`); };
const count = () => { const c = { seen: 0, speeds: [], moments: new Set() }; c.draw = (t, speed) => { c.seen++; c.speeds.push(speed); c.moments.add(t); now += heavy; }; c.in = (ms) => { c.seen = 0; c.speeds = []; run(ms); return c.seen / (ms / 1000); }; return c; };

{ // A popup of the voice: thirty a second, for as long as it is there, and everything in the same moment.
  const { everyPicture } = await fresh(), a = count(), b = count();
  const stop = everyPicture(a.draw), stopB = everyPicture(b.draw);
  assert.ok(Math.abs(a.in(4000) - 30) <= 1, `${a.seen / 4} a second`);
  assert.deepEqual([...a.moments], [...b.moments]);
  run(600_000);
  assert.ok(Math.abs(a.in(2000) - 30) <= 1, 'it never rests');
  stop(); stopB();
  assert.equal(a.in(1000), 0);
  assert.equal(waits.size, 0, 'nothing is left to run');
}
{ // Settings.
  const { everyPicture, restWhenLeft } = await fresh(), a = count(), told = [];
  everyPicture(a.draw);
  restWhenLeft((r) => told.push(r));
  a.in(3000);
  assert.ok(Math.abs(a.in(4000) - 20) <= 1, `a still mouse: ${a.seen / 4}`);
  does('mousemove');
  assert.ok(Math.abs(a.in(2000) - 30) <= 1, `it moves: ${a.seen / 2}`);
  a.in(33_000);
  assert.equal(a.in(5000), 0, 'untouched it rests');
  assert.deepEqual(told, [true]);
  does('mousemove');
  assert.ok(a.in(1000) >= 28 && a.speeds.at(-1) > 0.95, 'and it is there again at once');
  assert.deepEqual(told, [true, false]);
  // Another app comes to the front: soon at rest, by and by, and the mouse over it does not matter.
  focused = false; does('blur');
  a.in(8000);
  const falls = a.speeds.filter((v) => v < 0.99);
  assert.ok(falls.length > 10 && falls.every((v, i) => !i || v <= falls[i - 1]) && falls.at(-1) < 0.1, 'it slows down first');
  does('mousemove');
  assert.equal(a.in(3000), 0);
  // What comes in meanwhile is drawn as a whole, and rests too. What comes again and again by itself wakes nobody.
  const late = count();
  everyPicture(late.draw);
  assert.ok(late.in(3500) >= 60 / 3.5);
  a.in(4000);
  everyPicture(count().draw, false);
  assert.equal(a.in(2000), 0);
  focused = true; does('focus');
  assert.ok(a.in(1000) >= 28);
}
{ // Nothing is drawn, with the usual colours: the styles are told to rest all the same.
  const { restWhenLeft } = await fresh(), told = [];
  restWhenLeft((r) => told.push(r));
  run(40_000);
  assert.deepEqual(told, [true]);
}
{ // The popup of a translation is never in front: it rests once it has been read, and wakes for a new one.
  const { everyPicture, restWhenLeft, awake } = await fresh(), a = count();
  focused = false;
  everyPicture(a.draw);
  restWhenLeft(() => {}, true);
  assert.ok(a.in(8000) >= 19);
  a.in(8000);
  assert.equal(a.in(2000), 0);
  awake();
  assert.ok(a.in(1000) >= 18);
  a.in(16_000);
  does('mousemove');
  assert.ok(a.in(1000) >= 28);
}
{ // A slow computer gets fewer pictures; one that cannot draw something draws the rest.
  const { everyPicture } = await fresh(), a = count(), error = console.error;
  console.error = () => {};
  everyPicture(() => { throw new Error('no'); });
  everyPicture(a.draw);
  a.in(1000);
  assert.ok(a.seen >= 28);
  heavy = 20;
  a.in(4000);
  const few = a.in(4000);
  assert.ok(few > 5 && few < 14, `${few} a second`);
  console.error = error;
}
console.log('clock: ok');
