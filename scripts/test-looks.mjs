#!/usr/bin/env node
/**
 * The looks of the recording popup (src/looks/): every one of them from the first sound to the end, on a
 * canvas that only writes down what is drawn. Run: node scripts/test-looks.mjs
 */
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';

const src = new URL('../src/', import.meta.url);
registerHooks({
  resolve: (name, from, next) => {
    if (name.startsWith('@/')) return next(new URL(`${name.slice(2)}.ts`, src).href, from);
    return next(/^\.\.?\/[^.]*$/.test(name) ? `${name}.ts` : name, from);
  },
});
globalThis.Path2D = class { constructor(path) { this.path = path; } };
const { LOOKS, LOOK_ENDS_MS, LookRun, isLook } = await import('../src/looks/look.ts');

/** A canvas that keeps the places and colours of the last picture, and refuses what is no number. */
function paper() {
  const state = { globalAlpha: 1 };
  let drawn = [], at = [0, 0], stack = [], placed = false;
  const number = (...n) => n.forEach((v) => assert.ok(Number.isFinite(v), `not a number: ${n}`));
  const g = new Proxy(state, {
    get: (s, k) => {
      if (k === 'drawn') return drawn;
      if (k in s) return s[k];
      if (k === 'createLinearGradient') return (...a) => { number(...a); return { addColorStop: (at) => number(at) }; };
      return (...a) => {
        number(...a.filter((v) => typeof v !== 'object'));
        if (k === 'clearRect') drawn = [];
        if (k === 'save') { placed = stack.length > 0 && placed; stack.push([...at]); }
        if (k === 'restore') { assert.ok(stack.length, 'restored more than was saved'); at = stack.pop(); }
        if (k === 'translate') at = [at[0] + a[0], at[1] + a[1]];
        if (k === 'moveTo' && stack.length === 0) drawn.push({ x: a[0], y: a[1], color: s.strokeStyle, alpha: s.globalAlpha });
        // The first place somebody is put to; what comes after that are arms, wheels and feathers.
        if (k === 'translate' && stack.length === 1 && !placed) { placed = true; drawn.push({ rider: true, x: at[0], y: at[1] }); }
      };
    },
    set: (s, k, v) => { if (typeof v === 'number') number(v); s[k] = v; return true; },
  });
  g.open = () => stack.length;
  return g;
}
const INK = [245, 245, 247];
/** `every`: ms between two pictures; `loud`: the voice. Gives back what stood there at the end of each act. */
function run(look, { small = false, every = 16, loud = 1, acts = [['hears', 4000], ['works', 1600], ['turns', 2600], ['done', LOOK_ENDS_MS]] } = {}) {
  const r = new LookRun(look, small), g = paper(), [w, h] = small ? [50, 26] : [428, 66], out = {};
  let t = 0, highest = Infinity, far = [Infinity, -Infinity];
  for (const [act, ms] of acts) {
    for (let k = 0; k < ms; k += every, t += every) {
      const word = Math.max(0, Math.sin(t / 95)) * (Math.sin(t / 700) > -0.4 ? 1 : 0);
      r.draw(g, w, h, act, act === 'hears' ? 0.15 + 0.7 * loud * word : 0, every, INK);
      const rider = g.drawn.findLast((d) => d.rider);
      if (rider) { highest = Math.min(highest, rider.y); far = [Math.min(far[0], rider.x), Math.max(far[1], rider.x)]; }
    }
    out[act] = g.drawn;
  }
  assert.equal(g.open(), 0, 'every save is restored');
  return { ...out, highest, far, w, h };
}

assert.deepEqual([...LOOKS], ['wave', 'light', 'glide', 'surf', 'skate', 'motor']);
assert.ok(isLook('skate') && !isLook('') && !isLook('toString') && !isLook(undefined));
for (const look of LOOKS.slice(1)) for (const small of [false, true]) for (const every of [16, 45]) for (const loud of [1, 0]) {
  const what = `${look}${small ? ' small' : ''} every ${every} ms${loud ? '' : ', nobody speaks'}`;
  const r = run(look, { small, every, loud });
  const bars = (act) => r[act].filter((d) => !d.rider);
  assert.ok(bars('hears').length > 5, `${what}: the wave is there while it listens`);
  const rider = r.done.findLast((d) => d.rider);
  if (rider) {
    assert.ok(Math.abs(rider.x - r.w / 2) < 3, `${what}: it ends in the middle, not at ${rider.x}`);
    assert.ok(rider.y > r.h * 0.3 && rider.y < r.h, `${what}: standing on the line, not at ${rider.y}`);
    assert.ok(r.highest > (look === 'light' ? 0 : small ? 4 : 14), `${what}: it does not fly out of the popup (${r.highest})`);
  } else assert.fail(`${what}: nobody there at the end`);
}
// The wave itself is the one people know: in its ink, as many bars, running at the same pace.
const heard = run('skate').hears.filter((d) => !d.rider);
assert.ok(heard.filter((d) => d.color === 'rgb(245,245,247)').length >= 60);
// Translated, what was passed has another colour; written down only, it has not.
const colours = (list) => new Set(list.filter((d) => !d.rider && d.alpha > 0.3).map((d) => d.color)).size;
assert.ok(colours(run('surf').turns) >= 2);
// The next dictation begins anew.
const twice = run('motor', { acts: [['hears', 1500], ['works', 900], ['done', 900], ['waits', 60], ['hears', 200]] });
assert.ok(twice.hears.length > 5);
// A picture is cheap: all of them together far below what one frame may take.
const g = paper(), all = LOOKS.slice(1).map((l) => new LookRun(l, false)), began = performance.now();
for (let i = 0; i < 300; i++) for (const r of all) r.draw(g, 428, 66, 'hears', 0.5 + 0.4 * Math.sin(i / 5), 16, INK);
const ms = (performance.now() - began) / 300;
assert.ok(ms < 8, `${ms.toFixed(2)} ms for all of them`);
console.log(`looks: ok (${ms.toFixed(2)} ms for a picture of all five)`);
