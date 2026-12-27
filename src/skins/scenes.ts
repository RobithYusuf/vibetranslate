import { WINGS } from '@/boot/wings';
import type { Skin } from './skins';

/** The moving picture of a skin. Everything is drawn from the size it gets, so the same picture fills the
 *  panel of the first page, the corner of the sidebar and the cards one chooses from. */
type G = CanvasRenderingContext2D;
type P = [x: number, y: number];
const TAU = Math.PI * 2;
const clamp = (v: number, a = 0, b = 1) => Math.min(b, Math.max(a, v));
const lerp = (a: number, b: number, k: number) => a + (b - a) * k;
/** The same numbers every time: a hill must not move when the window changes its size. */
const dice = (seed: number) => () => { seed = (seed * 16807) % 2147483647; return seed / 2147483647; };

function sky(g: G, w: number, h: number, ...stops: string[]): void {
  const s = g.createLinearGradient(0, 0, 0, h);
  stops.forEach((c, i) => s.addColorStop(i / (stops.length - 1), c));
  g.fillStyle = s;
  g.fillRect(0, 0, w, h);
}
function glow(g: G, x: number, y: number, r: number, rgb: string, alpha: number): void {
  const s = g.createRadialGradient(x, y, 0, x, y, r);
  s.addColorStop(0, `rgba(${rgb},${alpha})`);
  s.addColorStop(0.4, `rgba(${rgb},${alpha * 0.35})`);
  s.addColorStop(1, `rgba(${rgb},0)`);
  g.fillStyle = s;
  g.fillRect(x - r, y - r, r * 2, r * 2);
}
/** The same light, for what is lit anew in every picture: made once for each colour, and laid down in its size. */
const lights = new Map<string, HTMLCanvasElement>();
const LIGHT = 128;
function shine(g: G, x: number, y: number, r: number, rgb: string, alpha: number): void {
  let light = lights.get(rgb);
  if (!light) {
    light = document.createElement('canvas');
    light.width = light.height = LIGHT;
    const on = light.getContext('2d');
    if (on) glow(on, LIGHT / 2, LIGHT / 2, LIGHT / 2, rgb, 1);
    lights.set(rgb, light);
  }
  const before = g.globalAlpha;
  g.globalAlpha = before * clamp(alpha);
  g.drawImage(light, x - r, y - r, r * 2, r * 2);
  g.globalAlpha = before;
}
function disc(g: G, x: number, y: number, r: number): void {
  g.beginPath();
  g.arc(x, y, Math.max(0, r), 0, TAU);
  g.fill();
}
function shape(g: G, ...points: P[]): void {
  g.beginPath();
  points.forEach((p, i) => (i ? g.lineTo(...p) : g.moveTo(...p)));
  g.closePath();
  g.fill();
}
function land(g: G, w: number, h: number, top: (x: number) => number): void {
  g.beginPath();
  g.moveTo(0, h);
  for (let x = 0; x <= w + 6; x += 6) g.lineTo(x, top(x));
  g.lineTo(w, h);
  g.closePath();
  g.fill();
}

abstract class Scene {
  protected t = 0;
  protected w = 0;
  protected h = 0;
  /** A picture 220 high is 1; what is drawn grows and shrinks with it. */
  protected u = 1;

  /** `blind`: only to let the time go by, nobody sees it. */
  draw(g: G, w: number, h: number, ms: number, blind = false): void {
    // Once, twice as many points as the page counts.
    const fine = blind ? 0 : g.getTransform().a;
    if (w !== this.w || h !== this.h) {
      [this.w, this.h, this.u] = [w, h, clamp(h / 220, 0.42, 1.4)];
      this.sheets.clear();
      this.sized();
    }
    if (fine && fine !== this.fine) this.sheets.clear();
    this.fine = fine;
    this.t += Math.min(60, ms);
    g.globalAlpha = 1;
    this.paint(g, w, h, Math.min(60, ms));
    g.globalAlpha = 1;
  }

  private sheets = new Map<string, { paper: HTMLCanvasElement; at: number }>();
  private fine = 0;

  /** What stands still is painted once, on a sheet of its own, and laid down from there: a sky and its hills were most of
   *  the work of every picture. `again`: what moves so slowly that nobody sees it step is painted that often (in ms).
   *  `from`: nothing of it lies higher than this. */
  protected sheet(g: G, name: string, paint: (g: G) => void, again = Infinity, from = 0): void {
    const { w, h, t, fine } = this, top = Math.max(0, Math.floor(from)), tall = h - top;
    if (!fine || tall <= 0) return;
    let s = this.sheets.get(name);
    if (!s || t - s.at >= again) {
      s ??= { paper: document.createElement('canvas'), at: 0 };
      s.at = t;
      const [across, down] = [Math.ceil(w * fine), Math.ceil(tall * fine)];
      if (s.paper.width !== across || s.paper.height !== down) { s.paper.width = across; s.paper.height = down; }
      const on = s.paper.getContext('2d');
      if (!on) return;
      on.setTransform(1, 0, 0, 1, 0, 0);
      on.globalAlpha = 1;
      on.globalCompositeOperation = 'source-over';
      on.clearRect(0, 0, across, down);
      on.setTransform(fine, 0, 0, fine, 0, -top * fine);
      paint(on);
      this.sheets.set(name, s);
    }
    g.drawImage(s.paper, 0, top, s.paper.width / fine, s.paper.height / fine);
  }

  protected sized(): void { /* nothing to lay out */ }
  protected abstract paint(g: G, w: number, h: number, ms: number): void;
}

/** What moves less than a pixel in this time is painted only so often. */
const SLOW_MS = 60;

/** What drifts through a picture: snow, petals, motes. */
interface Flake { x: number; y: number; z: number; a: number; s: number }
const flakes = (n: number, w: number, h: number): Flake[] =>
  Array.from({ length: Math.round(n) }, () => ({ x: Math.random() * w, y: Math.random() * h, z: 0.3 + Math.random() * 0.7, a: Math.random() * TAU, s: 0.6 + Math.random() * 0.8 }));

class Christmas extends Scene {
  private snow: Flake[] = [];
  private pines: { x: number; tall: number; back: boolean }[] = [];
  private dust: { x: number; y: number; life: number; vy: number }[] = [];

  protected sized(): void {
    this.snow = flakes(clamp((this.w * this.h) / 1500, 24, 90), this.w, this.h);
    const r = dice(77), n = Math.ceil(this.w / (30 * this.u));
    this.pines = Array.from({ length: n }, (_, i) => ({ x: ((i + 0.2 + r() * 0.6) / n) * this.w, tall: (34 + r() * 34) * this.u, back: r() > 0.45 })).sort((a, b) => Number(b.back) - Number(a.back));
  }

  private hill(layer: 0 | 1) {
    const { w, h, u } = this;
    return layer
      ? (x: number) => h - (26 + 13 * Math.sin(x / (74 * u) + 1.1) + 5 * Math.sin(x / (29 * u))) * u
      : (x: number) => h - (54 + 16 * Math.sin(x / (96 * u) + w) + 7 * Math.sin(x / (41 * u) + 2)) * u;
  }

  protected paint(g: G, w: number, h: number, ms: number): void {
    const { u } = this;
    this.sheet(g, 'far', (g) => {
      sky(g, w, h, '#071A22', '#0F3634', '#235B4E');
      const moon: P = [w * 0.8, h * 0.24];
      glow(g, ...moon, 78 * u, '255,244,214', 0.42);
      g.fillStyle = '#FFF6DD';
      disc(g, ...moon, 16 * u);
      g.fillStyle = 'rgba(214,196,150,0.35)';
      disc(g, moon[0] - 5 * u, moon[1] - 3 * u, 3.2 * u);
      disc(g, moon[0] + 4 * u, moon[1] + 5 * u, 2.2 * u);

      g.fillStyle = '#5F8F8B';
      land(g, w, h, this.hill(0));
      for (const p of this.pines) if (p.back) this.pine(g, p.x, this.hill(0)(p.x) + 6 * u, p.tall * 0.72, true);
    });
    this.sleigh(g, ms);
    const home: P = [w * 0.17, this.hill(1)(w * 0.17) + 5 * u];
    this.smoke(g, ...home);
    const close = this.pines.filter((p) => !p.back && Math.abs(p.x - w * 0.17) > 34 * u);
    this.sheet(g, 'near', (g) => {
      this.cabin(g, ...home);
      const near = g.createLinearGradient(0, h - 46 * u, 0, h);
      near.addColorStop(0, '#E9F4F5');
      near.addColorStop(1, '#A9CCD0');
      g.fillStyle = near;
      land(g, w, h, this.hill(1));
      for (const p of close) this.pine(g, p.x, this.hill(1)(p.x) + 5 * u, p.tall, false);
    }, Infinity, h - 130 * u);
    for (const p of close) this.lamps(g, p.x, this.hill(1)(p.x) + 5 * u, p.tall);

    g.fillStyle = '#FFFFFF';
    for (const f of this.snow) {
      f.a += ms / 900;
      f.y += (ms / 1000) * (10 + 34 * f.z) * Math.sqrt(u);
      f.x += (Math.sin(f.a) * 9 - 7 * f.z) * (ms / 1000);
      if (f.y > h + 4) { f.y = -4; f.x = Math.random() * (w + 20); }
      if (f.x < -4) f.x = w + 4;
      g.globalAlpha = 0.25 + 0.65 * f.z;
      disc(g, f.x, f.y, f.z * f.s * 1.9 * Math.max(0.7, u));
    }
  }

  private pine(g: G, x: number, y: number, tall: number, far: boolean): void {
    const wide = tall * 0.56;
    g.fillStyle = far ? '#2B5A53' : '#4A3426';
    if (!far) g.fillRect(x - tall * 0.035, y - tall * 0.12, tall * 0.07, tall * 0.13);
    for (let i = 0; i < 3; i++) {
      const base = y - tall * (0.1 + i * 0.25), half = (wide / 2) * (1 - i * 0.24), top = base - tall * 0.42;
      g.fillStyle = far ? '#2F645B' : ['#0E3B2E', '#124636', '#17523F'][i];
      g.beginPath();
      g.moveTo(x, top);
      g.quadraticCurveTo(x + half * 0.42, base - tall * 0.12, x + half, base);
      g.quadraticCurveTo(x, base + tall * 0.06, x - half, base);
      g.quadraticCurveTo(x - half * 0.42, base - tall * 0.12, x, top);
      g.fill();
      if (far) continue;
      // Snow on the side of the moon, and lights along the edge.
      g.fillStyle = 'rgba(240,250,250,0.82)';
      g.beginPath();
      g.moveTo(x, top);
      g.quadraticCurveTo(x + half * 0.42, base - tall * 0.12, x + half, base);
      g.quadraticCurveTo(x + half * 0.44, base - tall * 0.04, x + half * 0.2, base - tall * 0.13);
      g.quadraticCurveTo(x + half * 0.16, base - tall * 0.24, x, top);
      g.fill();
    }
  }

  private lamps(g: G, x: number, y: number, tall: number): void {
    for (let i = 0; i < 3; i++) {
      const base = y - tall * (0.1 + i * 0.25), half = tall * 0.28 * (1 - i * 0.24);
      for (let k = 0; k < 3 - i; k++) {
        const at = (k + 0.5) / (3 - i), on = 0.45 + 0.55 * Math.sin(this.t / 420 + x + i * 2 + k * 1.7), lx = x - half * 0.78 + half * 1.35 * at, ly = base - tall * 0.02 + Math.sin(at * Math.PI) * tall * 0.045;
        const c = ['255,94,84', '255,206,110', '120,220,255'][(i + k) % 3];
        shine(g, lx, ly, tall * 0.13, c, 0.55 * on);
        g.fillStyle = `rgba(${c},${0.5 + 0.5 * on})`;
        disc(g, lx, ly, Math.max(0.8, tall * 0.021));
      }
    }
  }

  private smoke(g: G, x: number, y: number): void {
    const s = this.u;
    for (let i = 0; i < 4; i++) {
      const k = (this.t / 3800 + i / 4) % 1;
      g.fillStyle = `rgba(214,232,232,${0.26 * (1 - k)})`;
      disc(g, x + (11 + k * 16 + Math.sin(k * 7 + i) * 2) * s, y - (30 + k * 34) * s, (2.4 + k * 6) * s);
    }
    shine(g, x, y - 9 * s, 34 * s, '255,190,96', 0.42 + 0.05 * Math.sin(this.t / 260));
  }

  private cabin(g: G, x: number, y: number): void {
    const s = this.u;
    g.fillStyle = '#5A3A2A';
    g.fillRect(x - 15 * s, y - 16 * s, 30 * s, 18 * s);
    g.fillStyle = '#7A3B32';
    g.fillRect(x + 8 * s, y - 32 * s, 5 * s, 12 * s);
    g.fillStyle = '#EDF6F7';
    shape(g, [x - 20 * s, y - 14 * s], [x, y - 31 * s], [x + 20 * s, y - 14 * s], [x + 16 * s, y - 13 * s], [x, y - 26 * s], [x - 16 * s, y - 13 * s]);
    g.fillStyle = '#6B4431';
    shape(g, [x - 15 * s, y - 14 * s], [x, y - 26 * s], [x + 15 * s, y - 14 * s]);
    g.fillStyle = '#FFD98A';
    g.fillRect(x - 11 * s, y - 11 * s, 7 * s, 7 * s);
    g.fillRect(x + 4 * s, y - 11 * s, 7 * s, 7 * s);
    g.fillStyle = '#8C2F2F';
    g.fillRect(x - 2.6 * s, y - 11 * s, 5.2 * s, 13 * s);
  }

  /** Across the sky every now and then, past the moon. */
  private sleigh(g: G, ms: number): void {
    const { w, h, u, t } = this;
    const every = 15_000, over = 8200, k = ((t + every - 2600) % every) / over;
    this.dust = this.dust.filter((d) => (d.life -= ms / 1500) > 0);
    for (const d of this.dust) {
      d.y += (d.vy * ms) / 1000;
      g.fillStyle = `rgba(255,214,120,${d.life * 0.85})`;
      disc(g, d.x, d.y, d.life * 1.5 * Math.max(0.7, u));
    }
    if (k > 1) return;
    const s = Math.max(0.5, u * 0.92), long = 130 * s;
    const at = (q: number): P => [lerp(-long, w + long, q), h * 0.36 - Math.sin(q * Math.PI) * h * 0.17 + Math.sin(q * 26) * 1.6 * s];
    const [x, y] = at(k), [x2, y2] = at(k + 0.01);
    if (Math.random() < 0.7) this.dust.push({ x: x - 26 * s, y: y + 6 * s, life: 1, vy: 6 + Math.random() * 12 });
    g.save();
    g.translate(x, y);
    g.rotate(Math.atan2(y2 - y, x2 - x));
    g.scale(s, s);
    g.lineCap = g.lineJoin = 'round';
    // The reins first, then three reindeer, the first with a red nose.
    g.strokeStyle = 'rgba(255,214,120,0.8)';
    g.lineWidth = 0.7;
    g.beginPath();
    g.moveTo(8, -5);
    g.quadraticCurveTo(40, -1, 84, -5);
    g.stroke();
    [34, 56, 78].forEach((dx, i) => this.reindeer(g, dx, t / 95 + i * 1.9, i === 2));
    // The sleigh.
    g.strokeStyle = '#F2C565';
    g.lineWidth = 1.7;
    g.beginPath();
    g.moveTo(-23, 9.5);
    g.lineTo(11, 9.5);
    g.quadraticCurveTo(18.5, 9, 16.5, 3);
    g.moveTo(-15, 9);
    g.lineTo(-14, 4);
    g.moveTo(6, 9);
    g.lineTo(5, 4);
    g.stroke();
    g.fillStyle = '#C4282F';
    g.beginPath();
    g.moveTo(-23, -8);
    g.quadraticCurveTo(-25, 5, -14, 5.5);
    g.lineTo(8, 5.5);
    g.quadraticCurveTo(15, 5, 14.5, -5);
    g.quadraticCurveTo(10, 0, 3, -1);
    g.quadraticCurveTo(-13, 0, -17.5, -8.5);
    g.quadraticCurveTo(-20, -11, -23, -8);
    g.fill();
    g.strokeStyle = '#F2C565';
    g.lineWidth = 1.1;
    g.beginPath();
    g.moveTo(-23, -8);
    g.quadraticCurveTo(-20, -11, -17.5, -8.5);
    g.quadraticCurveTo(-13, 0, 3, -1);
    g.quadraticCurveTo(10, 0, 14.5, -5);
    g.stroke();
    // The sack, and Santa: coat, beard, hat with its bobble, one hand waving.
    g.fillStyle = '#7B4B2A';
    disc(g, -13.5, -8, 6.4);
    g.fillStyle = '#9A6238';
    disc(g, -15, -10, 3.2);
    g.fillStyle = '#E0393E';
    g.beginPath();
    g.ellipse(0, -6.5, 5.8, 6.6, 0, 0, TAU);
    g.fill();
    g.strokeStyle = '#E0393E';
    g.lineWidth = 3;
    g.beginPath();
    g.moveTo(3, -8);
    g.lineTo(8, -5.4);
    g.stroke();
    const wave = Math.sin(t / 170) * 1.6;
    g.beginPath();
    g.moveTo(-3, -10);
    g.lineTo(-6.5 + wave, -15.5);
    g.stroke();
    g.fillStyle = '#FFFFFF';
    disc(g, -6.9 + wave, -16.6, 1.6);
    disc(g, 8.6, -5.2, 1.5);
    g.fillStyle = '#F3C6A5';
    disc(g, 1.4, -14.6, 3.3);
    g.fillStyle = '#FFFFFF';
    g.beginPath();
    g.ellipse(1.9, -12, 3.5, 3, 0.1, 0, TAU);
    g.fill();
    g.fillStyle = '#E0393E';
    g.beginPath();
    g.moveTo(-2.4, -16.4);
    g.quadraticCurveTo(0.5, -22.6, -6.2, -19.6 + wave * 0.4);
    g.quadraticCurveTo(-0.5, -23.8, 4.8, -16.8);
    g.fill();
    g.fillStyle = '#FFFFFF';
    g.fillRect(-2.7, -17.4, 7.8, 1.9);
    disc(g, -6.3, -19.3 + wave * 0.4, 1.5);
    g.restore();
  }

  private reindeer(g: G, x: number, run: number, first: boolean): void {
    const y = -4 + Math.sin(run) * 1.3;
    g.strokeStyle = g.fillStyle = '#8A5A36';
    g.lineWidth = 1.5;
    for (const [dx, phase] of [[-4.6, 0], [-3.2, 1.3], [4, 2.6], [5.2, 3.7]]) {
      const a = Math.sin(run + phase) * 0.95;
      g.beginPath();
      g.moveTo(x + dx, y + 1.6);
      g.lineTo(x + dx + Math.sin(a) * 4.4, y + 5.4);
      g.lineTo(x + dx + Math.sin(a) * 6.4 - 1.6, y + 8.6);
      g.stroke();
    }
    g.beginPath();
    g.ellipse(x, y, 7.2, 3.3, -0.06, 0, TAU);
    g.fill();
    g.lineWidth = 3;
    g.beginPath();
    g.moveTo(x + 5.4, y - 1);
    g.lineTo(x + 8.8, y - 6.2);
    g.stroke();
    g.beginPath();
    g.ellipse(x + 10.6, y - 7.2, 3.1, 1.9, 0.25, 0, TAU);
    g.fill();
    g.fillStyle = '#F4EADC';
    disc(g, x - 7.6, y - 1.6, 1.4);
    g.strokeStyle = '#D9B98C';
    g.lineWidth = 0.9;
    g.beginPath();
    for (const side of [0, 1.7]) {
      g.moveTo(x + 8.6 + side, y - 8.6);
      g.quadraticCurveTo(x + 6.4 + side, y - 11.6, x + 7.6 + side, y - 14.4);
      g.moveTo(x + 7 + side, y - 11.4);
      g.lineTo(x + 9.6 + side, y - 13);
    }
    g.stroke();
    if (first) shine(g, x + 13.6, y - 6.6, 8, '255,70,60', 0.75 + 0.2 * Math.sin(this.t / 200));
    g.fillStyle = first ? '#FF4B42' : '#3A2417';
    disc(g, x + 13.5, y - 6.6, first ? 1.3 : 0.8);
  }
}

interface Spark { x: number; y: number; vx: number; vy: number; life: number; slow: number; c: string; heavy: number; to?: P }

class NewYear extends Scene {
  private sparks: Spark[] = [];
  private rockets: { x: number; y: number; vy: number; top: number; c: string; kind: number }[] = [];
  private flashes: { x: number; y: number; life: number; c: string }[] = [];
  private houses: { x: number; w: number; tall: number; back: boolean; seed: number }[] = [];
  private next = 300;
  private shot = 0;

  protected sized(): void {
    this.sparks = [];
    this.rockets = [];
    this.houses = [];
    const r = dice(4242);
    for (const back of [true, false]) {
      for (let x = -6; x < this.w; ) {
        const wide = (14 + r() * 20) * this.u;
        this.houses.push({ x, w: wide, tall: (back ? 44 + r() * 52 : 20 + r() * 40) * this.u, back, seed: 1 + Math.floor(r() * 9999) });
        x += wide + (back ? 0 : r() * 5 * this.u);
      }
    }
  }

  protected paint(g: G, w: number, h: number, ms: number): void {
    const { u, t } = this, dt = ms / 1000;
    this.sheet(g, 'sky', (g) => sky(g, w, h, '#060A1E', '#141548', '#3C2A6B', '#7A3F74'));
    const r = dice(91);
    for (let i = 0; i < 34; i++) {
      g.fillStyle = `rgba(255,255,255,${0.15 + 0.4 * r() * (0.6 + 0.4 * Math.sin(t / 700 + i))})`;
      disc(g, r() * w, r() * h * 0.6, 0.4 + r() * 0.7);
    }
    if ((this.next -= ms) < 0) this.launch();

    g.globalCompositeOperation = 'lighter';
    this.flashes = this.flashes.filter((f) => (f.life -= dt * 2.2) > 0);
    for (const f of this.flashes) shine(g, f.x, f.y, 90 * u, f.c, 0.4 * f.life);
    this.rockets = this.rockets.filter((k) => {
      k.y += k.vy * dt;
      k.vy *= 1 - 0.5 * dt;
      g.strokeStyle = 'rgba(255,226,160,0.8)';
      g.lineWidth = 1.2 * Math.max(0.7, u);
      g.beginPath();
      g.moveTo(k.x, k.y);
      g.lineTo(k.x + Math.sin(k.y / 9) * 0.8, k.y + 11 * u);
      g.stroke();
      if (k.y > k.top) return true;
      this.burst(k.x, k.y, k.c, k.kind);
      return false;
    });
    g.lineCap = 'round';
    this.sparks = this.sparks.filter((p) => {
      p.life -= dt * p.slow;
      if (p.life <= 0) return false;
      if (p.to) {
        // The year: every spark flies to its place in it, stays a while, and falls.
        if (p.life > 0.34) { p.x += (p.to[0] - p.x) * Math.min(1, dt * 5.4); p.y += (p.to[1] - p.y) * Math.min(1, dt * 5.4); }
        else { p.vy += 34 * dt; p.y += p.vy * dt; }
      } else {
        const drag = Math.exp(-dt * 1.7);
        p.vx *= drag;
        p.vy = p.vy * drag + p.heavy * dt;
        p.x += p.vx * dt;
        p.y += p.vy * dt;
      }
      const a = p.to ? clamp(p.life * 3) * (0.8 + 0.2 * Math.sin(t / 60 + p.x)) : clamp(p.life * 1.9), wide = (p.to ? 1.7 : 1.9) * Math.max(0.62, u);
      // A tail as long as it is fast, and a bright head.
      if (!p.to || p.life > 0.8) {
        g.strokeStyle = `rgba(${p.c},${a * 0.6})`;
        g.lineWidth = wide;
        g.beginPath();
        g.moveTo(p.x - p.vx * 0.13, p.y - p.vy * 0.13);
        g.lineTo(p.x + 0.01, p.y);
        g.stroke();
      }
      g.fillStyle = `rgba(${p.c},${a})`;
      disc(g, p.x, p.y, wide * 0.62);
      return true;
    });
    g.globalCompositeOperation = 'source-over';
    // Their windows glimmer, but slowly.
    this.sheet(g, 'houses', (g) => { for (const b of this.houses) this.house(g, b, h); }, 200, h - 112 * u);
  }

  private launch(): void {
    const colors = ['255,204,110', '255,120,150', '120,220,255', '170,140,255', '130,255,190'];
    this.shot++;
    const year = this.shot % 5 === 2 && this.w > 150;
    this.rockets.push({
      x: year ? this.w / 2 : this.w * (0.14 + Math.random() * 0.72), y: this.h, vy: -this.h * (year ? 1.15 : 0.95 + Math.random() * 0.25),
      top: this.h * (year ? 0.32 : 0.16 + Math.random() * 0.26), c: colors[this.shot % colors.length], kind: year ? 3 : this.shot % 3,
    });
    this.next = year ? 3600 : 620 + Math.random() * 900;
  }

  private burst(x: number, y: number, c: string, kind: number): void {
    const { u } = this;
    this.flashes.push({ x, y, life: 1, c });
    if (kind === 3) return this.year(x, y);
    const n = kind === 2 ? 46 : 64, force = (kind === 1 ? 74 : 96) * u;
    for (let i = 0; i < n; i++) {
      const a = kind === 2 ? (i / n) * TAU : Math.random() * TAU, f = force * (kind === 2 ? 1 : Math.sqrt(Math.random()) * 1.15);
      this.sparks.push({
        x, y, vx: Math.cos(a) * f, vy: Math.sin(a) * f * (kind === 2 ? 0.55 : 1), life: 1, slow: kind === 1 ? 0.42 : 0.62 + Math.random() * 0.3,
        // The willow is gold and hangs down.
        c: kind === 1 ? '255,206,120' : Math.random() < 0.22 ? '255,255,255' : c, heavy: (kind === 1 ? 62 : 40) * u,
      });
    }
  }

  private year(x: number, y: number): void {
    const now = new Date(), text = String(now.getFullYear() + (now.getMonth() === 11 ? 1 : 0));
    const size = Math.min(this.w * 0.3, 60 * this.u), wide = size * 2.5, paper = document.createElement('canvas');
    paper.width = Math.ceil(wide);
    paper.height = Math.ceil(size * 1.2);
    const p = paper.getContext('2d', { willReadFrequently: true });
    if (!p) return;
    p.font = `800 ${size}px system-ui, sans-serif`;
    p.textAlign = 'center';
    p.textBaseline = 'middle';
    p.fillText(text, paper.width / 2, paper.height / 2);
    const dots = p.getImageData(0, 0, paper.width, paper.height).data, step = Math.max(2, Math.round(size / 15));
    for (let j = 0; j < paper.height; j += step) for (let i = 0; i < paper.width; i += step) {
      if (dots[(j * paper.width + i) * 4 + 3] < 130) continue;
      this.sparks.push({ x, y, vx: 0, vy: 0, life: 1, slow: 0.27 + Math.random() * 0.03, c: Math.random() < 0.25 ? '255,246,214' : '255,204,110', heavy: 0, to: [x - paper.width / 2 + i, y - paper.height / 2 + j] });
    }
  }

  private house(g: G, b: { x: number; w: number; tall: number; back: boolean; seed: number }, h: number): void {
    const top = h - b.tall, r = dice(b.seed), s = this.u;
    g.fillStyle = b.back ? '#1C1A47' : '#0B0D2A';
    g.fillRect(b.x, top, b.w + 0.6, b.tall);
    if (b.back && r() > 0.72) g.fillRect(b.x + b.w / 2 - 0.6 * s, top - 11 * s, 1.2 * s, 11 * s);
    const cell = 4.6 * s;
    for (let y = top + 3.4 * s; y < h - 2; y += cell) for (let x = b.x + 2.6 * s; x < b.x + b.w - 2.6 * s; x += cell) {
      const on = r();
      if (on < (b.back ? 0.72 : 0.62)) continue;
      g.fillStyle = `rgba(255,${on > 0.9 ? 236 : 204},${on > 0.9 ? 200 : 124},${(b.back ? 0.34 : 0.7) * (0.8 + 0.2 * Math.sin(this.t / 900 + on * 60))})`;
      g.fillRect(x, y, 2 * s, 2.3 * s);
    }
  }
}

class Ramadan extends Scene {
  private motes: Flake[] = [];
  protected sized(): void { this.motes = flakes(clamp((this.w * this.h) / 3400, 10, 34), this.w, this.h); }

  protected paint(g: G, w: number, h: number, ms: number): void {
    const { u, t } = this;
    this.sheet(g, 'far', (g) => this.night(g, w, h));
    const r = dice(55);
    for (let i = 0; i < 30; i++) {
      g.fillStyle = `rgba(255,246,220,${0.12 + 0.45 * r() * (0.6 + 0.4 * Math.sin(t / 800 + i * 2))})`;
      const [x, y, size] = [r() * w, r() * h * 0.55, 0.4 + r() * 0.7];
      // None on the moon.
      if (Math.hypot(x - w * 0.74, y - h * 0.27) > 22 * u) disc(g, x, y, size);
    }
    for (const f of this.motes) {
      f.a += ms / 1400;
      f.y -= (ms / 1000) * (3 + 8 * f.z);
      f.x += Math.sin(f.a) * (ms / 1000) * 6;
      if (f.y < -4) { f.y = h + 4; f.x = Math.random() * w; }
      g.fillStyle = `rgba(255,216,140,${(0.2 + 0.5 * f.z) * (0.6 + 0.4 * Math.sin(f.a * 2))})`;
      disc(g, f.x, f.y, f.z * f.s * 1.25 * Math.max(0.7, u));
    }
    const n = w > 300 ? 4 : w > 170 ? 3 : 2;
    for (let i = 0; i < n; i++) {
      const x = w * (0.1 + (0.5 * i) / Math.max(1, n - 1)), long = h * (0.2 + 0.13 * ((i * 7) % 3));
      this.lantern(g, x, long, Math.sin(t / (1250 + i * 140) + i * 1.8) * 0.075, 0.8 + 0.24 * ((i * 5) % 3) * 0.5, i);
    }
  }

  /** All that does not move: the moon, and the town under it. */
  private night(g: G, w: number, h: number): void {
    const { u } = this, [mx, my, mr] = [w * 0.74, h * 0.27, 21 * u];
    sky(g, w, h, '#061B26', '#0D3B45', '#1D6460', '#C08A4B');
    glow(g, mx, my, 92 * u, '255,226,158', 0.36);
    g.fillStyle = '#FFE9B8';
    // Two circles, cut where they meet.
    const [cx, cy, cr] = [mr * 0.42, -mr * 0.24, mr * 0.82], far = Math.hypot(cx, cy), to = Math.atan2(cy, cx);
    const one = Math.acos((mr * mr + far * far - cr * cr) / (2 * mr * far)), two = Math.acos((cr * cr + far * far - mr * mr) / (2 * cr * far));
    g.beginPath();
    g.arc(mx, my, mr, to + one, to - one + TAU);
    g.arc(mx + cx, my + cy, cr, to + Math.PI + two, to + Math.PI - two, true);
    g.closePath();
    g.fill();
    this.town(g, h - 12 * u, 0.86, 'rgba(12,62,66,0.75)', 31);
    this.town(g, h + 2 * u, 1.16, '#062029', 8);
  }

  /** Domes and minarets against the last light. */
  private town(g: G, floor: number, size: number, color: string, seed: number): void {
    const { w } = this, s = this.u * size, r = dice(seed);
    g.fillStyle = color;
    g.fillRect(0, floor - 9 * s, w, 40 * s);
    for (let x = 14 * s * r(); x < w + 30 * s; ) {
      const big = r() > 0.52, half = (big ? 19 : 9) * s, up = (big ? 25 : 14) * s, base = floor - (big ? 17 : 10) * s;
      g.fillRect(x - half, base, half * 2, 40 * s);
      g.beginPath();
      g.moveTo(x - half * 0.94, base);
      g.bezierCurveTo(x - half * 1.24, base - up * 0.62, x - half * 0.3, base - up * 0.8, x, base - up * 1.16);
      g.bezierCurveTo(x + half * 0.3, base - up * 0.8, x + half * 1.24, base - up * 0.62, x + half * 0.94, base);
      g.fill();
      g.fillRect(x - 0.6 * s, base - up * 1.4, 1.2 * s, up * 0.3);
      if (big) for (const side of [-1, 1]) {
        const mx = x + side * (half + 7 * s), tall = 50 * s;
        g.fillRect(mx - 1.9 * s, floor - tall, 3.8 * s, tall);
        g.fillRect(mx - 3.1 * s, floor - tall * 0.74, 6.2 * s, 1.9 * s);
        shape(g, [mx - 2.7 * s, floor - tall], [mx, floor - tall - 11 * s], [mx + 2.7 * s, floor - tall]);
        g.fillStyle = 'rgba(255,208,124,0.8)';
        g.fillRect(mx - 0.7 * s, floor - tall * 0.9, 1.4 * s, 3.4 * s);
        g.fillStyle = color;
      }
      x += half * 2 + (big ? 24 : 9) * s + r() * 12 * s;
    }
  }

  private lantern(g: G, x: number, long: number, swing: number, size: number, i: number): void {
    const s = this.u * size;
    g.save();
    g.translate(x, 0);
    g.rotate(swing);
    g.strokeStyle = 'rgba(240,206,130,0.75)';
    g.lineWidth = Math.max(0.6, 0.9 * s);
    g.beginPath();
    g.moveTo(0, -4);
    g.lineTo(0, long);
    g.stroke();
    g.translate(0, long);
    g.scale(s, s);
    const warm = 0.8 + 0.2 * Math.sin(this.t / 230 + i * 3) * Math.sin(this.t / 97 + i);
    shine(g, 0, 15, 42, '255,186,86', 0.55 * warm);
    g.fillStyle = '#D9A648';
    disc(g, 0, 1, 1.9);
    shape(g, [-6.5, 9], [0, 1.5], [6.5, 9]);
    g.fillRect(-7.6, 8.4, 15.2, 1.9);
    const light = g.createLinearGradient(0, 10, 0, 25);
    light.addColorStop(0, '#FFE7A8');
    light.addColorStop(0.5, '#FFB84F');
    light.addColorStop(1, '#E0752E');
    g.globalAlpha = 0.72 + 0.28 * warm;
    g.fillStyle = light;
    shape(g, [-6, 10.3], [6, 10.3], [8.2, 17], [5, 25], [-5, 25], [-8.2, 17]);
    g.globalAlpha = 1;
    g.strokeStyle = '#D9A648';
    g.lineWidth = 1.1;
    g.beginPath();
    for (const [a, b, c] of [[-6, -8.2, -5], [-2, -2.8, -1.7], [2, 2.8, 1.7], [6, 8.2, 5]]) {
      g.moveTo(a, 10.3);
      g.lineTo(b, 17);
      g.lineTo(c, 25);
    }
    g.moveTo(-8.2, 17);
    g.lineTo(8.2, 17);
    g.stroke();
    g.fillStyle = '#D9A648';
    g.fillRect(-6, 24.6, 12, 2);
    shape(g, [-3.4, 26.4], [3.4, 26.4], [0, 32]);
    g.restore();
  }
}

/** Silk in the dark: threads of gold that flow over one another. */
class Gold extends Scene {
  private dust: Flake[] = [];
  protected sized(): void { this.dust = flakes(clamp((this.w * this.h) / 2600, 12, 46), this.w, this.h); }

  protected paint(g: G, w: number, h: number, ms: number): void {
    const { u, t } = this;
    const at = (t / 6200) % 1.6 - 0.3;
    this.sheet(g, 'far', (g) => {
      sky(g, w, h, '#0B0A08', '#16120B', '#221A0D');
      glow(g, w * 0.72, h * 0.34, 170 * u, '214,164,82', 0.2);
    });
    // Eight pixels a second at the most: every other picture is enough.
    this.sheet(g, 'silk', (g) => this.silk(g, w, h), SLOW_MS);
    // A light that runs over the silk.
    g.globalCompositeOperation = 'lighter';
    shine(g, w * at, h * 0.56, 96 * u, '255,220,150', 0.13);
    for (const f of this.dust) {
      f.a += ms / 1000;
      f.y -= (ms / 1000) * (2 + 5 * f.z);
      f.x += (ms / 1000) * 3 * f.z;
      if (f.y < -3) { f.y = h + 3; f.x = Math.random() * w; }
      const on = Math.max(0, Math.sin(f.a * f.s)) ** 6;
      g.fillStyle = `rgba(255,228,164,${0.12 + 0.8 * on})`;
      disc(g, f.x, f.y, (0.5 + 0.9 * f.z * on) * Math.max(0.8, u));
    }
    g.globalCompositeOperation = 'source-over';
  }

  private silk(g: G, w: number, h: number): void {
    const { u, t } = this, thread = g.createLinearGradient(0, 0, w, 0);
    for (const [k, c] of [[0, '104,74,28'], [0.3, '176,130,58'], [0.62, '232,196,124'], [1, '120,86,36']] as [number, string][]) thread.addColorStop(k, `rgb(${c})`);
    for (const [band, lift, deep, pace] of [[0, 0.42, 30, 5200], [1, 0.6, 38, 6800], [2, 0.78, 26, 4600]]) {
      for (let i = 0; i < 17; i++) {
        const k = i / 16;
        g.beginPath();
        for (let x = -8; x <= w + 8; x += 8) {
          const q = x / (118 * u);
          const y = h * lift + Math.sin(q + t / pace + band * 2.1 + k * 0.9) * deep * u * (0.5 + 0.5 * Math.sin(q * 0.42 + t / 8800 + band)) + (k - 0.5) * 42 * u * Math.sin(q * 0.55 + t / 7600 + band * 1.3);
          if (x < 0) g.moveTo(x, y); else g.lineTo(x, y);
        }
        g.strokeStyle = thread;
        g.globalAlpha = 0.1 + 0.5 * Math.sin(k * Math.PI) ** 2;
        g.lineWidth = Math.max(0.5, 0.8 * u);
        g.stroke();
      }
    }
  }
}

class Ocean extends Scene {
  private bubbles: Flake[] = [];
  protected sized(): void { this.bubbles = flakes(clamp((this.w * this.h) / 3000, 10, 36), this.w, this.h); }

  protected paint(g: G, w: number, h: number, ms: number): void {
    const { u } = this;
    this.sheet(g, 'water', (g) => {
      sky(g, w, h, '#1C78C8', '#0F4C92', '#082B5E', '#051A3D');
      this.rays(g, w, h);
    }, SLOW_MS);
    this.whale(g);
    this.sheet(g, 'ground', (g) => this.ground(g, w, h), SLOW_MS, h - 48 * u);
    for (const f of this.bubbles) {
      f.a += ms / 700;
      f.y -= (ms / 1000) * (11 + 26 * f.z) * Math.sqrt(u);
      f.x += Math.sin(f.a) * (ms / 1000) * 9;
      if (f.y < -6) { f.y = h + 6; f.x = Math.random() * w; }
      const size = f.z * f.s * 2.5 * Math.max(0.7, u);
      g.strokeStyle = `rgba(200,236,255,${0.2 + 0.4 * f.z})`;
      g.lineWidth = 0.8;
      g.beginPath();
      g.arc(f.x, f.y, size, 0, TAU);
      g.stroke();
      g.fillStyle = `rgba(255,255,255,${0.5 * f.z})`;
      disc(g, f.x - size * 0.35, f.y - size * 0.35, size * 0.24);
    }
  }

  private rays(g: G, w: number, h: number): void {
    const { u, t } = this;
    g.globalCompositeOperation = 'lighter';
    for (let i = 0; i < 6; i++) {
      const x = w * (0.06 + i * 0.18) + Math.sin(t / 3400 + i * 1.7) * 22 * u, wide = (13 + 10 * Math.sin(t / 2600 + i * 2.3)) * u;
      const ray = g.createLinearGradient(0, 0, 0, h * 0.95);
      ray.addColorStop(0, `rgba(150,220,255,${0.13 + 0.05 * Math.sin(t / 1900 + i)})`);
      ray.addColorStop(1, 'rgba(150,220,255,0)');
      g.fillStyle = ray;
      shape(g, [x, -4], [x + wide * 1.6, -4], [x + wide * 4.4 + 34 * u, h], [x + wide * 0.4 + 14 * u, h]);
    }
    g.globalCompositeOperation = 'source-over';
  }

  private ground(g: G, w: number, h: number): void {
    const { u, t } = this;
    for (const [far, color] of [[0, 'rgba(9,58,112,0.75)'], [1, 'rgba(5,32,72,0.92)']] as [number, string][]) {
      g.fillStyle = color;
      land(g, w, h, (x) => h - (far ? 17 : 32) * u - Math.sin(x / (46 * u) + far * 2) * 7 * u - Math.sin(x / (19 * u) + far) * 3 * u);
    }
    // Weed on the ground, in the current.
    const r = dice(63);
    g.lineCap = 'round';
    for (let i = 0; i < w / (15 * u); i++) {
      const x = r() * w, tall = (15 + r() * 27) * u, sway = Math.sin(t / 1300 + x / 30) * 6 * u;
      g.strokeStyle = r() > 0.5 ? '#0F5C74' : '#0B4560';
      g.lineWidth = (1.5 + r() * 1.5) * u;
      g.beginPath();
      g.moveTo(x, h + 2);
      g.quadraticCurveTo(x - sway * 0.5, h - tall * 0.55, x + sway, h - tall);
      g.stroke();
    }
  }

  private whale(g: G): void {
    const { w, h, u, t } = this, s = Math.max(0.5, u) * 0.9, long = 90 * s, k = ((t + 6000) % 26_000) / 21_000;
    if (k > 1) return;
    const x = lerp(w + long, -long, k), y = h * 0.44 + Math.sin(k * 9) * 9 * u, beat = Math.sin(t / 620);
    g.save();
    g.translate(x, y);
    g.scale(s, s);
    g.rotate(Math.cos(k * 9) * 0.07);
    const skin = g.createLinearGradient(0, -20, 0, 22);
    skin.addColorStop(0, '#2C6FB4');
    skin.addColorStop(0.55, '#174A85');
    skin.addColorStop(1, '#0D3363');
    g.fillStyle = skin;
    // The tail goes up and down, a little after the body.
    g.save();
    g.translate(48, 1);
    g.rotate(beat * 0.2);
    g.beginPath();
    g.moveTo(-9, -5);
    g.quadraticCurveTo(14, -2, 22, beat * 3);
    g.quadraticCurveTo(30, -15 + beat * 4, 40, -13 + beat * 6);
    g.quadraticCurveTo(33, -3 + beat * 5, 27, 1 + beat * 4);
    g.quadraticCurveTo(35, 5 + beat * 5, 38, 14 + beat * 6);
    g.quadraticCurveTo(26, 12 + beat * 4, 21, 4 + beat * 3);
    g.quadraticCurveTo(12, 6, -9, 7);
    g.fill();
    g.restore();
    g.beginPath();
    g.moveTo(-54, 3);
    g.bezierCurveTo(-54, -18, -26, -21, 0, -17);
    g.bezierCurveTo(24, -13, 40, -7, 52, -2);
    g.quadraticCurveTo(50, 5, 40, 8);
    g.bezierCurveTo(18, 16, -10, 19, -32, 16);
    g.quadraticCurveTo(-52, 14, -54, 3);
    g.fill();
    g.fillStyle = 'rgba(206,232,250,0.86)';
    g.beginPath();
    g.moveTo(-53, 5);
    g.quadraticCurveTo(-34, 9, -14, 7);
    g.quadraticCurveTo(-2, 14, -16, 17);
    g.quadraticCurveTo(-50, 18, -53, 5);
    g.fill();
    g.strokeStyle = 'rgba(23,74,133,0.5)';
    g.lineWidth = 0.7;
    for (let i = 0; i < 4; i++) {
      g.beginPath();
      g.moveTo(-49 + i * 2, 8 + i * 2.1);
      g.quadraticCurveTo(-32, 11 + i * 2, -13, 9 + i * 2.1);
      g.stroke();
    }
    g.fillStyle = '#0F3A6E';
    g.save();
    g.translate(-14, 11);
    g.rotate(0.5 + beat * 0.16);
    g.beginPath();
    g.moveTo(-6, -2);
    g.quadraticCurveTo(6, 8, 20, 17);
    g.quadraticCurveTo(4, 17, -8, 3);
    g.fill();
    g.restore();
    g.fillStyle = '#04142B';
    disc(g, -36, 1, 1.7);
    g.fillStyle = '#FFFFFF';
    disc(g, -36.5, 0.5, 0.6);
    g.restore();
  }
}

class Sunset extends Scene {
  protected paint(g: G, w: number, h: number): void {
    const { u, t } = this;
    const sun: P = [w * 0.68, h * 0.55], size = 34 * u, sea = h * 0.76;
    this.sheet(g, 'far', (g) => this.evening(g, w, h, sun, size, sea));
    for (let i = 0; i < 5; i++) {
      const y = h * (0.16 + i * 0.1), x = ((t / (190 - i * 22) + i * 137 * u) % (w + 220 * u)) - 110 * u, wide = (46 + i * 13) * u;
      g.fillStyle = `rgba(255,${150 + i * 16},${132 - i * 8},${0.2 + i * 0.035})`;
      g.beginPath();
      g.ellipse(x, y, wide, 3.6 * u, 0, 0, TAU);
      g.ellipse(x + wide * 0.28, y - 3.4 * u, wide * 0.55, 3.8 * u, 0, 0, TAU);
      g.fill();
    }
    const flock = ((t / 21_000) % 1.25) * (w + 120 * u) - 60 * u;
    g.strokeStyle = 'rgba(58,18,40,0.85)';
    g.lineWidth = Math.max(0.9, 1.3 * u);
    g.lineCap = 'round';
    for (let i = 0; i < 7; i++) {
      const row = Math.ceil(i / 2), side = i % 2 ? -1 : 1, x = flock - row * 11 * u, y = h * 0.28 + side * row * 5.4 * u + Math.sin(t / 900 + i) * 2 * u, up = Math.sin(t / 150 + i * 0.8) * 2.6 * u;
      g.beginPath();
      g.moveTo(x - 4.4 * u, y - up);
      g.quadraticCurveTo(x - 1.6 * u, y - 1.4 * u, x, y);
      g.quadraticCurveTo(x + 1.6 * u, y - 1.4 * u, x + 4.4 * u, y - up);
      g.stroke();
    }
    // The way of the sun on the water.
    for (let i = 0; i < 11; i++) {
      const y = sea + 2 + (i * (h - sea)) / 11, wide = (size * (1.1 - i * 0.045)) * (0.6 + 0.4 * Math.sin(t / 420 + i * 1.9));
      g.fillStyle = `rgba(255,214,140,${0.62 - i * 0.045})`;
      g.fillRect(sun[0] - wide + Math.sin(t / 700 + i) * 4 * u, y, wide * 2, Math.max(1, 1.5 * u));
    }
  }

  private evening(g: G, w: number, h: number, sun: P, size: number, sea: number): void {
    const { u } = this;
    sky(g, w, h, '#2A1440', '#7A2A5C', '#D4553F', '#FBA14E');
    glow(g, ...sun, 150 * u, '255,196,110', 0.55);
    const disk = g.createLinearGradient(0, sun[1] - size, 0, sun[1] + size);
    disk.addColorStop(0, '#FFF0BE');
    disk.addColorStop(1, '#FF8A4A');
    g.fillStyle = disk;
    disc(g, ...sun, size);
    const water = g.createLinearGradient(0, sea, 0, h);
    water.addColorStop(0, '#C9543F');
    water.addColorStop(1, '#3A1640');
    g.fillStyle = water;
    g.fillRect(0, sea, w, h - sea);
    // Two headlands that run out into the water.
    for (const [near, long, floor, high, color] of [[0, 0.58, sea + 1, 44, '#6E2450'], [1, 0.5, h + 2, 74, '#2A0F2E']] as [number, number, number, number, string][]) {
      const end = w * long;
      g.fillStyle = color;
      g.beginPath();
      g.moveTo(0, floor);
      for (let x = 0; x <= end; x += 5) {
        const k = 1 - x / end;
        g.lineTo(x, floor - (k ** (near ? 0.75 : 1.15)) * high * u - Math.sin(x / (15 * u) + near) * 2.4 * u * k);
      }
      g.lineTo(end, floor);
      g.closePath();
      g.fill();
    }
  }
}

/** Blossom, and its petals on the wind. */
class Rose extends Scene {
  private petals: Flake[] = [];
  private blossom: { x: number; y: number; r: number; a: number }[] = [];
  protected sized(): void {
    this.petals = flakes(clamp((this.w * this.h) / 3200, 9, 34), this.w, this.h);
    const r = dice(19);
    this.blossom = Array.from({ length: 30 }, () => { const k = r() ** 0.8; return { x: this.w - k * 158 * this.u + (r() - 0.5) * 24 * this.u, y: (13 + 46 * (1 - k) + (r() - 0.5) * 36) * this.u, r: (3.6 + r() * 3.6) * this.u, a: r() * TAU }; });
  }

  protected paint(g: G, w: number, h: number, ms: number): void {
    const { u, t } = this;
    this.sheet(g, 'far', (g) => {
      sky(g, w, h, '#2B1230', '#6E2A52', '#C25C7E', '#F3A9AE');
      glow(g, w * 0.3, h * 0.42, 130 * u, '255,220,214', 0.42);
      g.fillStyle = '#FFE8E0';
      disc(g, w * 0.3, h * 0.42, 24 * u);
      for (const [k, color, lift] of [[0, 'rgba(140,58,98,0.55)', 58], [1, 'rgba(92,34,74,0.8)', 36], [2, '#3A1538', 16]] as [number, string, number][]) {
        g.fillStyle = color;
        land(g, w, h, (x) => h - lift * u - (0.5 + 0.5 * Math.sin(x / ((46 - k * 9) * u) + k * 1.9)) * (30 - k * 8) * u);
      }
    });
    this.sheet(g, 'branch', (g) => this.branch(g, w, Math.sin(t / 2300) * 2.4 * u), SLOW_MS);
    for (const f of this.petals) {
      f.a += (ms / 1000) * (1.1 + f.z);
      f.y += (ms / 1000) * (9 + 17 * f.z);
      f.x -= (ms / 1000) * (13 + 19 * f.z + Math.sin(f.a) * 12);
      if (f.y > h + 6 || f.x < -8) { f.x = w * (0.3 + Math.random() * 0.8); f.y = -6; }
      g.save();
      g.translate(f.x, f.y);
      g.rotate(f.a);
      g.scale(1, 0.3 + 0.7 * Math.abs(Math.cos(f.a * 1.4)));
      g.globalAlpha = 0.45 + 0.55 * f.z;
      g.fillStyle = f.s > 1 ? '#FFD3DF' : '#FFB3C8';
      const size = f.z * 4.6 * Math.max(0.7, u);
      g.beginPath();
      g.moveTo(0, -size);
      g.bezierCurveTo(size * 0.95, -size * 0.7, size * 0.75, size * 0.7, 0, size);
      g.bezierCurveTo(-size * 0.75, size * 0.7, -size * 0.95, -size * 0.7, 0, -size);
      g.fill();
      g.restore();
    }
    g.globalAlpha = 1;
  }

  private branch(g: G, w: number, sway: number): void {
    const { u } = this;
    g.strokeStyle = '#2A1020';
    g.lineCap = 'round';
    for (const [dx, dy, wide] of [[-164, 52, 4.2], [-120, 22, 2.8], [-86, 74, 2.4]]) {
      g.lineWidth = wide * u;
      g.beginPath();
      g.moveTo(w + 6, 6 * u);
      g.quadraticCurveTo(w + dx * 0.42 * u, (dy * 0.2 + 8) * u, w + dx * u + sway, dy * u + sway);
      g.stroke();
    }
    for (const b of this.blossom) {
      const x = b.x + sway * clamp((w - b.x) / (120 * u)), y = b.y + sway * 0.7;
      for (let i = 0; i < 5; i++) {
        g.fillStyle = i % 2 ? '#FFC2D4' : '#FFD9E4';
        const a = b.a + (i * TAU) / 5;
        disc(g, x + Math.cos(a) * b.r * 0.62, y + Math.sin(a) * b.r * 0.62, b.r * 0.6);
      }
      g.fillStyle = '#E0587F';
      disc(g, x, y, b.r * 0.26);
    }
  }
}

/** The usual green, on its card only: the northern lights, and birds of the logo far away under them. */
class Emerald extends Scene {
  private wings: Path2D[] = [];

  protected paint(g: G, w: number, h: number): void {
    const { u, t } = this;
    this.sheet(g, 'lights', (g) => this.lightsOfTheNorth(g, w, h), SLOW_MS);
    if (!this.wings.length) this.wings = WINGS.map((path) => new Path2D(path));
    for (let i = 0; i < 5; i++) {
      const s = (0.026 + 0.012 * ((i * 3) % 4)) * u, x = ((t / (34 + i * 6) + i * 83 * u) % (w + 60)) - 30, y = h * (0.2 + 0.075 * i) + Math.sin(t / 900 + i * 2) * 4 * u;
      g.save();
      g.translate(x, y);
      g.scale(s, s * (0.72 + 0.34 * Math.sin(t / 130 + i * 1.3)));
      g.translate(-256, -256);
      g.fillStyle = `rgba(214,255,238,${0.5 + 0.1 * i})`;
      for (const wing of this.wings) g.fill(wing);
      g.restore();
    }
  }

  private lightsOfTheNorth(g: G, w: number, h: number): void {
    const { u, t } = this;
    sky(g, w, h, '#04140F', '#0A2E24', '#14523F');
    const r = dice(37);
    for (let i = 0; i < 40; i++) {
      g.fillStyle = `rgba(226,255,244,${0.12 + 0.5 * r() * (0.6 + 0.4 * Math.sin(t / 800 + i * 1.7))})`;
      disc(g, r() * w, r() * h * 0.7, 0.4 + r() * 0.7);
    }
    g.globalCompositeOperation = 'lighter';
    for (const [k, rgb] of [[0, '16,185,129'], [1, '45,212,191'], [2, '110,231,183']] as [number, string][]) {
      for (let x = -4; x < w + 4; x += 3) {
        const q = x / (92 * u) + k * 2.2, foot = h * (0.5 + 0.09 * k) + Math.sin(q + t / (4200 - k * 500)) * 22 * u + Math.sin(q * 2.3 - t / 3100) * 8 * u;
        const tall = (62 + 34 * Math.sin(q * 1.7 + t / 2300 + k)) * u, on = 0.09 + 0.09 * Math.sin(q * 3.1 - t / 1500 + k * 2);
        const c = g.createLinearGradient(0, foot - tall, 0, foot + 7 * u);
        c.addColorStop(0, `rgba(${rgb},0)`);
        c.addColorStop(0.82, `rgba(${rgb},${on})`);
        c.addColorStop(1, `rgba(${rgb},0)`);
        g.fillStyle = c;
        g.fillRect(x, foot - tall, 3.4, tall + 7 * u);
      }
    }
    g.globalCompositeOperation = 'source-over';
    for (const [lift, color] of [[34, '#0C3A2C'], [19, '#06211A']] as [number, string][]) {
      g.fillStyle = color;
      land(g, w, h, (x) => h - (lift + 9 * Math.sin(x / (44 * u) + lift) + 5 * Math.sin(x / (17 * u) + lift * 2)) * u);
    }
  }
}

const MAKE: Record<Skin, new () => Scene> = { emerald: Emerald, ocean: Ocean, sunset: Sunset, rose: Rose, gold: Gold, christmas: Christmas, newyear: NewYear, ramadan: Ramadan };
export const sceneOf = (skin: Skin): Scene => new MAKE[skin]();
export type { Scene };
