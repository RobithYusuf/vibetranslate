/**
 * The start animation: a voice becomes the wings of the logo.
 *
 * A line of sound trembles, folds upward from its middle, and its threads weave themselves into
 * the four feathers of the V. While the app is still loading the wings breathe and light runs
 * along the feathers. Then the logo's pale edge floods outward into the app icon, and
 * BootScreen flies it to its place in the sidebar.
 *
 * Everything is drawn from the time alone (no state between frames), so a frame dropped while the
 * app starts never leaves a trace. Units are those of the 512 x 512 logo.
 */

// The two wings, traced from the 512px logo (within 0.7 of a pixel).
const LEFT = 'M88.5 133.6C98.8 137.2 111.1 136.0 123.2 141.3C156.9 156.1 169.8 180.0 185.0 211.5C189.0 219.8 194.2 229.8 195.5 238.6C191.1 233.8 188.4 227.3 184.9 221.6C172.0 200.7 154.1 185.7 129.8 180.6C118.9 178.4 104.4 178.5 94.5 183.5C104.9 187.7 112.6 186.8 123.8 193.7C149.8 209.8 165.3 250.3 178.6 276.9C181.2 282.0 183.3 287.0 187.0 291.5C190.9 296.4 196.7 300.9 202.9 302.5C220.3 307.1 232.5 293.6 241.4 280.8C244.3 276.6 250.0 270.1 249.7 264.5C249.5 259.4 233.5 230.1 230.2 223.3C212.4 186.2 200.4 146.8 156.4 134.1C152.3 132.9 147.9 132.5 143.7 131.6C127.1 128.2 104.6 127.8 88.5 133.6Z';
const RIGHT = 'M196.1 311.8C198.3 325.1 221.9 365.9 233.3 374.2C248.6 385.5 267.2 384.2 281.5 372.0C293.9 361.4 300.8 344.6 307.8 330.3C317.2 311.1 326.9 291.9 336.2 272.7C347.3 249.9 359.6 218.2 378.5 201.0C386.0 194.2 395.7 188.7 405.6 186.2C409.9 185.2 414.3 184.9 418.4 183.5C410.0 178.7 399.0 179.0 389.5 179.8C358.8 182.4 338.2 205.0 323.3 229.8C320.6 234.2 319.3 238.9 315.6 242.5C316.7 232.0 322.8 221.3 327.3 211.7C342.1 179.8 356.3 154.0 391.1 140.6C402.3 136.2 416.6 136.8 424.4 133.5C409.9 127.0 383.9 128.7 368.5 131.9C348.6 136.0 331.3 143.6 317.4 158.9C287.3 191.9 262.6 299.2 222.8 312.4C213.5 315.4 204.9 311.7 196.1 311.8Z';
/** The left wing and the right one, on the 512 x 512 logo. */
export const WINGS = [LEFT, RIGHT] as const;

export const UNITS = 512;
/** When each act starts and how long it takes, in ms. */
export const ACTS = { voice: 0, fold: 430, foldFor: 640, tipLag: 170, fill: 1010, fillFor: 260, formed: 1290 } as const;

type P = [number, number];
interface Feather { wing: 0 | 1; strands: P[][] }
interface Wing { outline: P[]; reach: number[] }

const STRANDS = 11;
const POINTS = 34;
const CENTRE: P = [256, 262];
/** What each wing turns about when it beats. */
const PIVOT: P[] = [[218, 292], [240, 350]];
const SPAN = 262;

const lerp = (a: number, b: number, k: number) => a + (b - a) * k;
const clamp = (v: number, lo = 0, hi = 1) => Math.min(hi, Math.max(lo, v));
const smooth = (v: number) => { const k = clamp(v); return k * k * (3 - 2 * k); };
const out = (v: number, n = 3) => 1 - (1 - clamp(v)) ** n;
/** Gathers itself, then goes: a slow first tenth and a long, soft landing. */
const swoop = (v: number) => 1 - (1 - clamp(v) ** 1.7) ** 3.6;

function outlineOf(path: string): P[] {
  const n = path.match(/-?[\d.]+/g)!.map(Number);
  const pts: P[] = [[n[0], n[1]]];
  for (let i = 2; i < n.length; i += 6) {
    const [x0, y0] = pts[pts.length - 1];
    const [x1, y1, x2, y2, x3, y3] = n.slice(i, i + 6);
    for (let k = 1; k <= 14; k++) {
      const t = k / 14, u = 1 - t;
      pts.push([
        u * u * u * x0 + 3 * u * u * t * x1 + 3 * u * t * t * x2 + t * t * t * x3,
        u * u * u * y0 + 3 * u * u * t * y1 + 3 * u * t * t * y2 + t * t * t * y3,
      ]);
    }
  }
  return pts;
}

/** The same line with evenly spaced points. */
function even(line: P[], count: number): P[] {
  const at = [0];
  for (let i = 1; i < line.length; i++) at.push(at[i - 1] + Math.hypot(line[i][0] - line[i - 1][0], line[i][1] - line[i - 1][1]));
  const total = at[at.length - 1];
  let i = 1;
  return Array.from({ length: count }, (_, k) => {
    const d = (total * k) / (count - 1);
    while (i < at.length - 1 && at[i] < d) i++;
    const f = (d - at[i - 1]) / Math.max(1e-6, at[i] - at[i - 1]);
    return [lerp(line[i - 1][0], line[i][0], f), lerp(line[i - 1][1], line[i][1], f)] as P;
  });
}

const nearest = (line: P[], [x, y]: P) => line.reduce((best, p, i) =>
  Math.hypot(p[0] - x, p[1] - y) < Math.hypot(line[best][0] - x, line[best][1] - y) ? i : best, 0);

/** The threads between two edges of a feather, from its root (a rounded end) to its tip. */
function weave(wing: 0 | 1, a: P[], b: P[], root: P[]): Feather {
  const [ea, eb] = [even(a, POINTS), even(b, POINTS)];
  const ends = even(root, STRANDS * 2 + 1);
  return {
    wing,
    strands: Array.from({ length: STRANDS }, (_, j) => {
      const k = (j + 0.5) / STRANDS;
      const end = ends[j * 2 + 1];
      return ea.map((p, i) => {
        const bend = (1 - i / (POINTS - 1)) ** 5;
        return [
          lerp(p[0], eb[i][0], k) + (end[0] - lerp(ea[0][0], eb[0][0], k)) * bend,
          lerp(p[1], eb[i][1], k) + (end[1] - lerp(ea[0][1], eb[0][1], k)) * bend,
        ] as P;
      });
    }),
  };
}

function build(): { feathers: Feather[]; wings: Wing[] } {
  const l = outlineOf(LEFT), r = outlineOf(RIGHT);
  const cut = (line: P[], from: P, to: P) => {
    const [a, b] = [nearest(line, from), nearest(line, to)];
    return a <= b ? line.slice(a, b + 1) : line.slice(b, a + 1).reverse();
  };
  const lTip: P = l[0], lNotch: P = [195.5, 238.6], lLow: P = [94.5, 183.5], lRoot: P = [226, 298];
  const rTip: P = [424.4, 133.5], rNotch: P = [315.6, 242.5], rLow: P = [418.4, 183.5], rRoot: P = [238, 377];
  const open = l.slice(0, -1); // its last point is its first again
  const lTop = [...l.slice(nearest(open, [249.7, 264.5]))];
  const rTop = r.slice(nearest(r, rTip)).reverse();
  const feathers = [
    weave(0, lTop, [lRoot, ...cut(open, lNotch, lTip)], cut(open, [249.7, 264.5], lRoot)),
    weave(0, [lRoot, ...cut(open, lNotch, lLow)], cut(open, [187, 291.5], lLow), cut(open, lRoot, [187, 291.5])),
    weave(1, rTop, [rRoot, ...cut(r, rNotch, rTip)], cut(r, r[0], rRoot)),
    weave(1, [rRoot, ...cut(r, rNotch, rLow)], cut(r, [281.5, 372], rLow), cut(r, rRoot, [281.5, 372])),
  ];
  const wings = [l, r].map((outline, w) => ({
    outline,
    reach: outline.map((p) => clamp((PIVOT[w][1] - p[1]) / (PIVOT[w][1] - 130))),
  }));
  return { feathers, wings };
}

let shape: ReturnType<typeof build> | null = null;

export interface Look {
  dark: boolean;
  /** The finished icon, shown for the last moments: it carries the logo's own shading. */
  icon?: CanvasImageSource | null;
}

type RGB = [number, number, number];
const LOGO: RGB = [43, 142, 120];
const PALE: RGB = [223, 224, 226];
const mix = (a: RGB, b: RGB, k: number): RGB => [lerp(a[0], b[0], k), lerp(a[1], b[1], k), lerp(a[2], b[2], k)];
const css = ([r, g, b]: RGB, a = 1) => `rgba(${r | 0},${g | 0},${b | 0},${a})`;

/** How far the wings are turned from their place in the logo, in radians. Up is positive. */
function beat(t: number, calm: number): number {
  const landed = t - ACTS.fold - ACTS.foldFor;
  const settle = landed > -220 ? 0.15 * Math.exp(-(landed + 220) / 210) * Math.sin((landed + 220) / 108) : 0;
  const idle = 0.045 * smooth((t - ACTS.formed) / 900) * Math.sin(((t - ACTS.formed) / 2800) * Math.PI * 2);
  return (settle + idle) * calm;
}

function turned(p: P, wing: number, angle: number, reach: number): P {
  const a = angle * reach * reach * (wing ? -1 : 1);
  const [cx, cy] = PIVOT[wing];
  const [dx, dy] = [p[0] - cx, p[1] - cy];
  const [c, s] = [Math.cos(a), Math.sin(a)];
  return [cx + dx * c - dy * s, cy + dx * s + dy * c];
}

/** Where a point of a thread is while it is still sound. `x` runs from -1 to 1. */
function sound(x: number, tone: number, t: number): P {
  // Three swells, one for each beat of the name: Vibe, Trans, late.
  const said = 0.34 + 0.66 * Math.abs(Math.sin((t / 470) * Math.PI * 1.5 + 0.35));
  const swell = said * smooth(t / 170) * Math.cos((x * Math.PI) / 2) ** 2;
  const wave = Math.sin(x * 7.2 - t / 62) + 0.45 * Math.sin(x * 13.5 + t / 47 + tone * 1.8);
  return [CENTRE[0] + x * SPAN, CENTRE[1] + 46 * swell * tone * wave];
}

/** The tile's shape, `half` as wide as it is from its middle to a side. */
function tile(ctx: CanvasRenderingContext2D, half: number, round: number) {
  const [a, b] = [UNITS / 2 - half, UNITS / 2 + half];
  ctx.beginPath();
  ctx.moveTo(a + round, a);
  ctx.arcTo(b, a, b, b, round);
  ctx.arcTo(b, b, a, b, round);
  ctx.arcTo(a, b, a, a, round);
  ctx.arcTo(a, a, b, a, round);
  ctx.closePath();
}

/**
 * Draw the moment `t` (ms since the start). `home`: 0 while waiting, to 1 when it is the app icon.
 * The context is already scaled so that the logo's 512 units lie where they should.
 */
export function drawWings(ctx: CanvasRenderingContext2D, t: number, home: number, look: Look): void {
  shape ??= build();
  const { feathers, wings } = shape;
  const { dark } = look;
  const calm = 1 - smooth(home / 0.3);
  const angle = beat(t, calm);
  const filled = smooth((t - ACTS.fill) / ACTS.fillFor);
  const grown = out(t / 360, 3);
  const done = smooth((home - 0.62) / 0.38);
  const light: RGB = dark ? [134, 239, 196] : [16, 146, 104];
  const deep: RGB = dark ? [20, 168, 128] : [22, 112, 92];

  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';

  const paths = wings.map(({ outline, reach }, w) => {
    const path = new Path2D();
    outline.forEach((p, i) => { const [x, y] = turned(p, w, angle, reach[i]); if (i) path.lineTo(x, y); else path.moveTo(x, y); });
    path.closePath();
    return path;
  });

  // The logo gets its pale edge, and the tile grows out from behind it.
  if (home > 0) {
    ctx.save();
    tile(ctx, UNITS / 2, 104);
    ctx.clip();
    const spread = out((home - 0.06) / 0.5, 2.4);
    const half = lerp(70, UNITS / 2, spread);
    ctx.fillStyle = css(PALE);
    if (home > 0.06) { tile(ctx, half, half * lerp(1, 104 / 256, spread)); ctx.fill(); }
    const flood = 30 * smooth(home / 0.12);
    ctx.strokeStyle = ctx.fillStyle = css(PALE);
    ctx.lineWidth = flood;
    for (const path of paths) { ctx.stroke(path); ctx.fill(path); }
    ctx.restore();
  }

  if (filled > 0) {
    const body = ctx.createLinearGradient(256, 125, 256, 385);
    const toLogo = smooth(home / 0.5);
    body.addColorStop(0, css(mix(dark ? [72, 208, 162] : [38, 152, 122], LOGO, toLogo), filled));
    body.addColorStop(1, css(mix(dark ? [24, 150, 118] : [24, 118, 97], LOGO, toLogo), filled));
    ctx.fillStyle = body;
    for (const path of paths) ctx.fill(path);
  }

  // Light running up the finished feathers, over and over while the app is still starting.
  const waited = t - ACTS.formed - 260;
  if (waited > 0 && calm > 0) {
    const head = lerp(430, 60, (waited % 2400) / 1300);
    if (head > 60) {
      const sheen = ctx.createLinearGradient(256, head - 75, 256, head + 75);
      const glow: RGB = dark ? [196, 255, 230] : [140, 236, 200];
      for (const [at, a] of [[0, 0], [0.3, 0.12], [0.5, 0.5], [0.62, 0.2], [1, 0]]) sheen.addColorStop(at, css(glow, a * calm));
      ctx.fillStyle = sheen;
      for (const path of paths) ctx.fill(path);
    }
  }

  const threads = 1 - smooth((t - ACTS.fill) / (ACTS.fillFor + 40));
  if (threads > 0) {
    ctx.save();
    if (dark) ctx.globalCompositeOperation = 'lighter';
    const freed = smooth((t - ACTS.fold) / 320);
    const run = (t - ACTS.fold - 40) / 620;
    const shine = smooth((t - ACTS.fold) / 200) * threads;
    const bright: RGB = dark ? [214, 255, 238] : [120, 226, 190];
    feathers.forEach(({ wing, strands }, f) => {
      const side = wing ? 1 : -1;
      strands.forEach((strand, j) => {
        const across = (j + 0.5) / STRANDS;
        // Both wings share their threads: as sound, each is one line from end to end.
        const n = (f % 2) * STRANDS + j;
        const tone = Math.sin(n * 2.399) * (0.35 + 0.65 * ((n * 0.618) % 1));
        // Threads of different lengths, so that the line of sound thins out at its ends.
        const length = lerp(grown * (0.5 + 0.5 * ((n * 0.382 + 0.2) % 1)), 1, freed);
        const last = length * (POINTS - 1);
        const line: P[] = [];
        const at = (i: number): P => {
          const s = i / (POINTS - 1);
          const [i0, i1, fr] = [Math.floor(i), Math.min(POINTS - 1, Math.ceil(i)), i - Math.floor(i)];
          const place: P = [lerp(strand[i0][0], strand[i1][0], fr), lerp(strand[i0][1], strand[i1][1], fr)];
          const k = swoop((t - ACTS.fold - ACTS.tipLag * s - (f % 2) * 34 - across * 26) / (ACTS.foldFor - ACTS.tipLag));
          const from = sound(side * s, tone, t);
          const to = turned(place, wing, angle, clamp((PIVOT[wing][1] - place[1]) / (PIVOT[wing][1] - 130)));
          // On its way up a thread swings wide and crosses its neighbours, like a turning ribbon.
          const mid = Math.sin(Math.PI * k) * s;
          return [
            lerp(from[0], to[0], k) + side * mid * (26 + 30 * tone),
            lerp(from[1], to[1], k) + mid * (30 - 44 * (across - 0.5) + 26 * tone),
          ];
        };
        for (let i = 0; i < last; i++) line.push(at(i));
        line.push(at(last));
        if (line.length < 3) return;
        const colour = mix(light, deep, (f % 2) * 0.45 + across * 0.5);
        const draw = (a: number, b: number, width: number, alpha: number, c: RGB) => {
          const [i0, i1] = [Math.max(0, Math.floor(a)), Math.min(line.length - 1, Math.ceil(b))];
          if (i1 - i0 < 1 || alpha < 0.004) return;
          ctx.beginPath();
          ctx.moveTo(line[i0][0], line[i0][1]);
          for (let i = i0 + 1; i < i1; i++) {
            ctx.quadraticCurveTo(line[i][0], line[i][1], (line[i][0] + line[i + 1][0]) / 2, (line[i][1] + line[i + 1][1]) / 2);
          }
          ctx.lineTo(line[i1][0], line[i1][1]);
          ctx.lineWidth = width;
          ctx.strokeStyle = css(c, alpha);
          ctx.stroke();
        };
        const thick = smooth((t - ACTS.fill + 130) / 300);
        // A soft glow, short of the ends so that it never shows as a cap around the tips.
        if (dark) for (const [cutOff, w] of [[3, 9], [6, 17]]) draw(cutOff, line.length - 1 - cutOff, w, 0.018 * threads * (1 - thick), colour);
        draw(0, POINTS, lerp(1.7, 5, thick), (dark ? lerp(0.42, 0.3, thick) : 0.66) * threads, colour);
        const head = (run - (across - 0.5) * 0.12 - (f % 2) * 0.06) * POINTS;
        for (const [len, a] of [[7, 0.1], [4.5, 0.15], [2, 0.22]]) draw(head - len, head + len, 2.2, a * shine, bright);
      });
    });
    ctx.restore();
  }

  if (done > 0 && look.icon) {
    ctx.save();
    ctx.globalAlpha = done;
    ctx.drawImage(look.icon, 0, 0, UNITS, UNITS);
    ctx.restore();
  }
}
