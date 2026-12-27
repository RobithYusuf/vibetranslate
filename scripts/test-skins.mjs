#!/usr/bin/env node
/**
 * The themes of the whole app (src/skins/): each has its colours by day and by night with letters that can be
 * read, its bird, its name, and a picture that can be drawn in every size. Run: node scripts/test-skins.mjs
 */
import assert from 'node:assert/strict';
import { existsSync, readFileSync, statSync } from 'node:fs';
import { registerHooks } from 'node:module';

const src = new URL('../src/', import.meta.url);
registerHooks({
  resolve: (name, from, next) => {
    if (name.startsWith('@/')) return next(new URL(`${name.slice(2)}.ts`, src).href, from);
    return next(/^\.\.?\/[^.]*$/.test(name) ? `${name}.ts` : name, from);
  },
});
globalThis.Path2D = class { constructor(path) { this.path = path; } };
const { SKINS, isSkin } = await import('../src/skins/skins.ts');
const { sceneOf } = await import('../src/skins/scenes.ts');
const { TALL } = await import('../src/mascot/look.ts');
assert.ok(isSkin('christmas') && !isSkin('') && !isSkin('toString') && !isSkin(null));

const css = readFileSync(new URL('skins/skins.css', src), 'utf8') + readFileSync(new URL('styles.css', src), 'utf8').replace(/:root \{/, "[data-skin='emerald'] {");
const light = (c) => { const [r, g, b] = c.map((v) => (v / 255 <= 0.03928 ? v / 255 / 12.92 : ((v / 255 + 0.055) / 1.055) ** 2.4)); return 0.2126 * r + 0.7152 * g + 0.0722 * b; };
const ratio = (a, b) => { const [x, y] = [light(a), light(b)].sort((p, q) => q - p); return (x + 0.05) / (y + 0.05); };
const READ = [['text', 'group', 7], ['text', 'window', 7], ['text', 'accent-soft', 7], ['text-2', 'group', 4.5], ['text-2', 'window', 4.2], ['text-3', 'group', 4], ['on-accent', 'accent', 4.5], ['accent-ink', 'accent-soft', 4.5], ['accent-ink', 'group', 4.5]];
const good = (night) => Object.fromEntries([...readFileSync(new URL('styles.css', src), 'utf8').split(night ? "[data-theme='dark'] {" : ':root {')[1].matchAll(/--c-(ok[\w-]*): (\d+ \d+ \d+)/g)].slice(0, 3).map((x) => [x[1], x[2].split(' ').map(Number)]));
for (const night of [false, true]) { const v = good(night); assert.ok(ratio(v['ok-ink'], v['ok-soft']) >= 4.5 && v.ok[1] > v.ok[0], 'good news is green and can be read'); }
// While another app is in front the endless movements rest, and nothing else does: what comes in must be seen.
{
  const all = ['styles.css', 'skins/skins.css'].map((f) => readFileSync(new URL(f, src), 'utf8')).join('\n').replace(/\/\*[\s\S]*?\*\//g, '');
  const away = [...all.matchAll(/^\.vt-away[^{]*\{[^}]*\}/gm)].map((m) => m[0]).join('\n');
  assert.ok(away && !/\*/.test(away), 'not everything stands still');
  const endless = [...all.matchAll(/([^{}]+)\{[^{}]*\binfinite\b/g)].map((m) => m[1].trim()).filter((s) => !/vt-spin$/.test(s));
  assert.ok(endless.length >= 8);
  for (const s of endless) assert.ok(away.includes(s.replace('.is-moving', '')), `${s} moves without an end and does not rest`);
}
const words = ['en', 'id'].map((l) => readFileSync(new URL(`i18n/${l}.ts`, src), 'utf8')).join('\n'), picker = readFileSync(new URL('skins/SkinPicker.tsx', src), 'utf8');
for (const skin of SKINS) {
  for (const night of [false, true]) {
    const head = `${night ? "[data-theme='dark']" : ''}[data-skin='${skin}'] {`;
    const at = css.split('\n').findIndex((l) => l.trim().startsWith(head));
    assert.ok(at >= 0, `${skin} has no colours ${night ? 'by night' : 'by day'}`);
    const body = css.split('\n').slice(at).join('\n').split('}')[0];
    const v = Object.fromEntries([...body.matchAll(/--c-([\w-]+): (\d+ \d+ \d+)/g)].map((x) => [x[1], x[2].split(' ').map(Number)]));
    for (const [a, b, least] of READ) assert.ok(ratio(v[a], v[b]) >= least, `${head} ${a} on ${b}: ${ratio(v[a], v[b]).toFixed(2)}`);
  }
  const bird = new URL(`skins/birds/${skin}.webp`, src);
  assert.ok(existsSync(bird) && statSync(bird).size < 60_000, `${skin} has its bird, and a light one`);
  // The size stands in the head of the file (VP8X), one less than it is.
  const head = readFileSync(bird), long = (at) => 1 + head.readUIntLE(at, 3);
  assert.equal(head.toString('latin1', 12, 16), 'VP8X');
  assert.ok(Math.abs(TALL[skin] - long(27) / long(24)) < 0.01, `${skin} is ${(long(27) / long(24)).toFixed(3)} high for its width`);
  const name = picker.match(new RegExp(`${skin}: '(\\w+)'`))?.[1];
  assert.equal(words.split(`\n  ${name}:`).length - 1, 2, `${skin} has a name in both languages`);
}

// The popups wear what the app wears until somebody says otherwise, and only they.
{
  const { readPopupChoice, readPopupSkin, windowSkin } = await import('../src/skins/skins.ts');
  const kept = {};
  Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: { getItem: (k) => kept[k] ?? null, setItem: (k, v) => { kept[k] = v; } } });
  const at = (hash) => { globalThis.window = { location: { hash } }; return windowSkin(); };
  assert.deepEqual([at(''), at('#/recording'), readPopupChoice()], ['emerald', 'emerald', 'same']);
  kept.vibetranslate_skin = 'christmas';
  assert.deepEqual([at(''), at('#/recording'), at('#/popup'), at('#/loading')], Array(4).fill('christmas'));
  kept.vibetranslate_popup_skin = 'ocean';
  assert.deepEqual([at(''), at('#/recording'), at('#/subtitles'), readPopupSkin()], ['christmas', 'ocean', 'christmas', 'ocean']);
  kept.vibetranslate_popup_skin = 'something old';
  assert.equal(at('#/popup'), 'christmas');
  delete globalThis.window;
}

/** A canvas that refuses what is no number. */
function paper() {
  const number = (a) => a.forEach((v) => assert.ok(typeof v !== 'number' || Number.isFinite(v), `not a number: ${a}`));
  let open = 0;
  const g = new Proxy({}, {
    get: (s, k) => (k in s ? s[k] : k === 'open' ? open : (...a) => {
      number(a);
      if (k === 'save') open++;
      if (k === 'restore') assert.ok(open-- > 0, 'restored more than was saved');
      if (/Gradient/.test(k)) return { addColorStop: (at, c) => { assert.ok(at >= 0 && at <= 1, `a colour at ${at}`); assert.ok(!/NaN|undefined/.test(c), c); } };
      if (k === 'getTransform') return { a: 2 };
      if (k === 'getImageData') return { data: new Uint8ClampedArray(a[2] * a[3] * 4).fill(255) };
      return undefined;
    }),
    set: (s, k, v) => { assert.ok(!/NaN|undefined/.test(String(v)), `${String(k)} is ${v}`); s[k] = v; return true; },
  });
  return g;
}
globalThis.document = { createElement: () => { const g = paper(); return { width: 0, height: 0, getContext: () => g }; } };
let slowest = 0;
for (const skin of SKINS) for (const [w, h] of [[440, 236], [202, 118], [230, 146], [60, 30]]) for (const every of [32, 400]) {
  const scene = sceneOf(skin), g = paper(), began = performance.now();
  for (let t = 0; t < 32_000; t += Math.min(60, every)) scene.draw(g, w, h, every);
  assert.equal(g.open, 0, `${skin}: every save is restored`);
  slowest = Math.max(slowest, (performance.now() - began) / (32_000 / Math.min(60, every)));
}
// What is in the air of the popup: it stays few, it stays drawable, and a loud word stirs it.
const { Weather } = await import('../src/looks/weather.ts');
for (const skin of SKINS.filter((k) => k !== 'emerald')) for (const [w, h] of [[460, 114], [376, 86], [92, 30]]) {
  const air = new Weather(skin), g = paper();
  let calm = 0, most = 0;
  for (let t = 0; t < 40_000; t += 33) {
    air.draw(g, w, h, t > 8000 && t % 900 < 250 ? 0.8 : 0.1, t % 5000 ? 33 : 400);
    if (t < 8000) calm = air.bits.length;
    most = Math.max(most, air.bits.length);
  }
  assert.equal(g.open, 0, `${skin}: every save is restored`);
  assert.ok(calm >= 3 && calm < 25 && most > calm && most <= 80, `${skin} ${w}: ${calm} in calm air, ${most} at most`);
}
console.log(`skins: ok (${SKINS.length} of them, ${slowest.toFixed(2)} ms for the slowest picture)`);
