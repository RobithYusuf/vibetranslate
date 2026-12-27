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
      if (k === 'createLinearGradient' || k === 'createRadialGradient') return (...a) => { number(...a); return { addColorStop: (at) => number(at) }; };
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
function run(look, { small = false, every = 16, loud = 1, tint = null, acts = [['hears', 4000], ['works', 1600], ['turns', 2600], ['done', LOOK_ENDS_MS]] } = {}) {
  const r = new LookRun(look, small, tint), g = paper(), [w, h] = small ? [50, 26] : [428, 66], out = {};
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

assert.deepEqual([...LOOKS], ['wave', 'light', 'glide', 'surf', 'skate', 'motor', 'dragon', 'rocket', 'coaster']);
const WORLDS = ['dragon', 'rocket', 'coaster'];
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
    assert.ok(r.highest > (look === 'light' || WORLDS.includes(look) ? 0 : small ? 4 : 14), `${what}: it does not fly out of the popup (${r.highest})`);
  } else assert.fail(`${what}: nobody there at the end`);
}
// The wave itself is the one people know: in its ink, as many bars, running at the same pace.
const heard = run('skate').hears.filter((d) => !d.rider);
assert.ok(heard.filter((d) => d.color === 'rgb(245,245,247)').length >= 60);
// Translated, what was passed has another colour; written down only, it has not.
const colours = (list) => new Set(list.filter((d) => !d.rider && d.alpha > 0.3).map((d) => d.color)).size;
assert.ok(colours(run('surf').turns) >= 2);
// Tricks: at a loud word, on the way over the standing wave and at the end, and down on the wave again, in
// the medium popup too. An ordinary voice gets styles on the wave and small ones, and silence nothing.
const { stunt, turned, held, asksFor } = await import('../src/looks/tricks.ts');
assert.ok(turned(0) === 0 && turned(1) === 1 && held(0) === 0 && held(1) === 0 && held(0.5) > 0.9);
for (const [w, h] of [[428, 66], [348, 44], [50, 26]]) for (const look of ['glide', 'surf', 'skate', 'motor']) for (const every of [16, 45]) for (const loud of [1.15, 0.72, 0]) {
  const what = `${look} on ${w} x ${h}, every ${every} ms, loud ${loud}`, small = h === 26;
  const r = new LookRun(look, small), g = paper(), done = {}, kinds = new Set(), styles = new Set();
  let t = 0, was = null, top = Infinity;
  for (const [act, ms] of [['hears', 14000], ['works', 4000], ['turns', 4000], ['done', LOOK_ENDS_MS]]) for (let k = (act === 'done' && was && (done.done = 1), 0); k < ms; k += every, t += every) {
    const word = Math.max(0, Math.sin(t / 95)) * (Math.sin(t / 700) > -0.4 ? 1 : 0);
    r.draw(g, w, h, act, act === 'hears' ? 0.15 + 0.7 * loud * word : 0, every, INK);
    if (r.stunt && r.stunt !== was) { done[act] = (done[act] ?? 0) + 1; kinds.add(r.stunt.kind); }
    was = r.stunt;
    if (r.style) styles.add(r.style.kind);
    top = Math.min(top, g.drawn.findLast((d) => d.rider).y - 27 * (small ? 0.68 : 0.95 * Math.min(1, h / 56)));
  }
  if (loud > 1) assert.ok(done.hears >= 3 && done.hears <= 7, `${what}: ${done.hears} tricks while it listens`);
  else assert.ok((done.hears ?? 0) <= (loud ? 2 : 0), `${what}: ${done.hears} tricks at an ordinary voice`);
  assert.ok(loud === 0.72 ? styles.size >= 2 : loud || !styles.size, `${what}: styles ${[...styles]}`);
  assert.equal(kinds.has('flip'), loud > 1 && !small, `${what}: over backwards only for a loud voice (${[...kinds]})`);
  assert.equal(done.done, 1, `${what}: one at the end, or the one under way`);
  if (!small) assert.ok(done.works >= 1 && done.turns >= 1, `${what}: on the way there and back`);
  assert.ok(!r.stunt, `${what}: down again before the popup goes`);
  assert.ok(top > -5, `${what}: the head stays in the popup (${top.toFixed(1)})`);
}
// Those with a world of their own: in the popup all the time, carried by the voice, and without a jump.
for (const look of WORLDS) for (const [w, h, small] of [[428, 63, false], [348, 43, false], [84, 26, true], [50, 26, true]]) for (const every of [16, 45]) {
  const what = `${look} on ${w} x ${h}, every ${every} ms`;
  const go = (loud, acts) => {
    const r = new LookRun(look, small), g = paper(), at = [];
    let t = 0;
    for (const [act, ms] of acts) for (let k = 0; k < ms; k += every, t += every) {
      const word = Math.max(0, Math.sin(t / 95)) * (Math.sin(t / 700) > -0.4 ? 1 : 0);
      r.draw(g, w, h, act, act === 'hears' ? 0.15 + 0.75 * loud * word : 0, every, INK);
      const m = r.world, p = m.flight ?? { x: m.x, y: h / 2 };
      at.push({ act, x: m.head?.x ?? p.x, y: m.head?.y ?? p.y, loops: !!m.loop || (m.flight && m.flight.arc?.total > 4), breath: m.breath > 0 });
    }
    return at;
  };
  const way = go(1.15, [['waits', 200], ['hears', 14000], ['works', 3000], ['turns', 3000], ['done', LOOK_ENDS_MS]]);
  if (look !== 'coaster') {
    for (const p of way) assert.ok(p.x > (p.act === 'waits' || p.act === 'hears' ? -40 : 0) && p.x < w && p.y > 1 && p.y < h - 1, `${what}: ${p.act} at ${p.x.toFixed(1)}, ${p.y.toFixed(1)}`);
    const steps = way.filter((p) => p.act !== 'done').map((p, i, all) => (i ? Math.hypot(p.x - all[i - 1].x, p.y - all[i - 1].y) : 0));
    assert.ok(Math.max(...steps) < 9 * (every / 16), `${what}: no jump (${Math.max(...steps).toFixed(1)})`);
    const far = (at) => at.reduce((sum, p, i) => sum + (i ? Math.hypot(p.x - at[i - 1].x, p.y - at[i - 1].y) : 0), 0);
    assert.ok(far(go(1, [['hears', 6000]])) > far(go(0, [['hears', 6000]])) * 1.6, `${what}: the voice carries it`);
  } else for (const p of way) assert.ok(p.x > -20 && p.x < w + 60, `${what}: the train is at ${p.x.toFixed(1)} while it ${p.act}`);
  if (!small) {
    assert.ok(way.some((p) => p.act === 'hears' && p.loops), `${what}: a loud word is a loop`);
    assert.ok(!go(0.35, [['hears', 9000]]).some((p) => p.loops), `${what}: a quiet one is not`);
    if (look === 'dragon') assert.ok(way.some((p) => p.breath), `${what}: it breathes fire`);
  }
}
// The bird with the light goes up and down the whole wave, never stands, and every syllable carries it.
for (const [w, h, small] of [[428, 54, false], [348, 36, false], [84, 26, true], [50, 26, true]]) for (const every of [16, 45]) {
  const way = (loud) => {
    const r = new LookRun('light', small), g = paper(), at = [];
    for (let t = 0; t < 12_000; t += every) {
      const word = Math.max(0, Math.sin(t / 95)) * (Math.sin(t / 700) > -0.4 ? 1 : 0);
      r.draw(g, w, h, 'hears', 0.15 + 0.75 * loud * word, every, INK);
      at.push(r.at);
    }
    return at;
  };
  const what = `light on ${w} x ${h}, every ${every} ms`, loud = way(1), quiet = way(0), far = (at) => Math.max(...at.map(([x]) => x)) - Math.min(...at.map(([x]) => x));
  const went = (at) => at.reduce((sum, [x], i) => sum + (i ? Math.abs(x - at[i - 1][0]) : 0), 0);
  assert.ok(far(loud) > w * 0.5, `${what}: from one end to the other (${far(loud).toFixed(0)})`);
  assert.ok(went(loud) > went(quiet) * 1.8, `${what}: the voice carries it (${went(loud).toFixed(0)} against ${went(quiet).toFixed(0)})`);
  const second = Math.round(1000 / every);
  for (const at of [loud, quiet]) for (let i = second; i < at.length; i++) assert.ok(at.slice(i - second, i).some(([x, y]) => Math.hypot(x - at[i][0], y - at[i][1]) > (small ? 1 : 3)), `${what}: it stands still at ${i * every} ms`);
  for (const [x, y] of [...loud, ...quiet]) assert.ok(x > 5 && x < w - 5 && y > h * 0.2 && y < h * 0.7, `${what}: inside the popup, not at ${x}, ${y}`);
}
// Written down at once it comes to the middle from where it was, not from the edge.
{
  const r = new LookRun('light', false), g = paper();
  let was = null;
  for (let t = 0; t < 7000; t += 16) {
    r.draw(g, 428, 54, t < 4000 ? 'hears' : t < 5000 ? 'works' : t < 5700 ? 'turns' : 'done', t < 4000 ? 0.15 + 0.6 * Math.max(0, Math.sin(t / 95)) : 0, 16, INK);
    const now = r.at;
    if (was && t < 5700) assert.ok(Math.abs(now[0] - was[0]) < 12 || Math.abs(now[0] - was[0]) > 400, `the bird jumps at ${t} ms: ${was} to ${now}`);
    was = now;
  }
}
assert.equal(stunt('flip', 10).high, 10);
assert.ok(stunt('spin', 10, 0).high < stunt('spin', 10, 1).high);
assert.deepEqual([asksFor(0.5, 0.5), asksFor(0.7, 0.6), asksFor(0.9, 0.6), asksFor(0.55, 0.3), asksFor(0.3, 0.3)], [0, 1, 2, 2, 0]);
// The next dictation begins anew.
const twice = run('motor', { acts: [['hears', 1500], ['works', 900], ['done', 900], ['waits', 60], ['hears', 200]] });
assert.ok(twice.hears.length > 5);
// A picture is cheap: all of them together far below what one frame may take.
// With a theme they wear its colours, a hat of its own, and at Christmas presents fall out of the sack.
for (const costume of ['santa', 'party', 'lantern', 'snorkel', 'flower', 'tophat', 'shades', undefined]) for (const look of LOOKS.slice(1)) for (const small of [false, true]) {
  run(look, { small, tint: { own: [240, 196, 102], glow: [240, 196, 102], second: [252, 220, 154], costume } });
}
{
  const r = new LookRun('skate', false, { own: [240, 196, 102], glow: [240, 196, 102], second: [252, 220, 154], costume: 'santa' }), pad = paper();
  let presents = 0;
  for (let t = 0; t < 30_000; t += 16) { r.draw(pad, 428, 66, 'hears', 0.15 + 0.75 * Math.max(0, Math.sin(t / 95)) * (Math.sin(t / 700) > -0.4 ? 1 : 0), 16, INK); presents = Math.max(presents, r.gifts.length); }
  assert.ok(presents >= 1 && presents < 8, `presents on the ground at once: ${presents}`);
}
// Nobody said anything: the wave lies down, whatever it was at, and it says when there is room for words.
for (const look of LOOKS.slice(1)) for (const small of [false, true]) for (const before of ['hears', 'works', 'turns']) {
  const r = new LookRun(look, small), pad = paper(), [w, h] = small ? [50, 26] : [348, 44];
  for (let t = 0; t < 1500; t += 16) r.draw(pad, w, h, before === 'hears' || t < 700 ? 'hears' : before, 0.2, 16, INK);
  r.holds = true;
  for (let t = 0; t < 2000; t += 16) r.draw(pad, w, h, 'falls', 0, 16, INK);
  assert.ok(!r.fallen, `${look}: it waits until it is told where to fall`);
  const { cut } = r.tumble;
  assert.ok(cut.pieces.length >= 1 && cut.pieces.every((p) => p.w > 0 && p.h > 0) && (before !== 'hears' || cut.pieces.some((p) => p.x + p.w > 0 && p.x < w)), `${look}: who falls is in the picture`);
  r.release(true);
  let ms = 0;
  for (; !r.fallen && ms < 4000; ms += 16) r.draw(pad, w, h, 'falls', 0, 16, INK);
  assert.ok(ms > 900 && ms < 1300, `${look}: gone after ${ms} ms`);
  assert.equal(pad.open(), 0);
}
const g = paper(), all = LOOKS.slice(1).map((l) => new LookRun(l, false)), began = performance.now();
for (let i = 0; i < 300; i++) for (const r of all) r.draw(g, 428, 66, 'hears', 0.5 + 0.4 * Math.sin(i / 5), 16, INK);
const ms = (performance.now() - began) / 300;
assert.ok(ms < 8, `${ms.toFixed(2)} ms for all of them`);
console.log(`looks: ok (${ms.toFixed(2)} ms for a picture of all of them)`);
