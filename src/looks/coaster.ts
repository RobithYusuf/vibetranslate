import { bar, clamp, css, dot, dress, ease, lerp, line, mix, type G, type Rgb } from './draw';
import { colorOf, newest, shine, type Frame, type World } from './frame';
import { asksFor } from './tricks';

/** The wave runs this far in a sixtieth of a second. */
const RUNS = (6 / 55) * 16.7;
const CARS = 3;
const WHITE: Rgb = [255, 255, 255], BLACK: Rgb = [0, 0, 0];

/** A loop in the track. `in`: how far the first car has come into it, below 0 while it has not reached it. */
interface Loop { x: number; r: number; grown: number; in: number; behind: boolean }
interface Bit { x: number; y: number; vx: number; vy: number; turn: number; life: number; color: string }
/** Where a car is: on the rail, and how it lies there. `hands`: up when it goes down, or round. */
interface Place { x: number; y: number; angle: number; hands: number }

/** A roller coaster: the voice builds the hills, the bars carry the track, and a loud word puts a loop in the way. */
export class Coaster implements World {
  private cars: [number, number][] = [];
  private x = -1; // the first car
  private fast = 0;
  private loop: Loop | null = null;
  private back = false; // it goes to the left: then everything is counted from the right
  private rested = 0;
  private passed = false;
  private thrill = 0;
  private hands = [0, 0, 0];
  private bits: Bit[] = [];
  private cheered = false;

  begin(): void {
    Object.assign(this, { x: -1, fast: 0, loop: null, back: false, rested: 600, passed: false, thrill: 0, hands: [0, 0, 0], bits: [], cheered: false });
  }

  draw(f: Frame): void {
    const { g, w, h, n, small, done, busy, age: t } = f;
    const size = clamp(h / 60, 0.5, 1) * (small ? 0.88 : 1), gap = 12.6 * size, train = gap * (CARS - 1);
    const floor = h * 0.94, home = w * (small ? 0.72 : 0.46) + (small ? 0 : train / 2), round = h * (small ? 0.22 : 0.26);
    if (this.x < 0) this.x = home;

    // To the left only while it is translated, and never turned round in the middle of a loop.
    const back = f.act === 'turns', inside = !!this.loop && this.loop.in >= 0 && !this.loop.behind;
    if (back !== this.back && !inside) {
      this.back = back;
      this.x = w - this.x + train;
      this.loop = null;
      this.passed = false;
    }
    const real = (x: number) => (this.back ? w - x : x);

    this.move(f, { home, train, round, size, inside });
    const { loop } = this;
    const track = this.hills(f, size, floor);
    const at = (x: number) => floor - track(x);
    const color = colorOf(f), rail = css(color);

    // The bars stand on the ground and carry it.
    const down = done ? ease((t - 60) / 260) : 0;
    for (const b of f.bars) {
      const x = real(b.x + 1.5), top = track(x) - 1.6 * size;
      const near = Math.exp(-(((x - this.x + train / 2) / (w * 0.09)) ** 2));
      const usual = small && !busy && !done ? f.red : f.own && !busy ? mix(f.ink, f.own, newest(b.x / w)) : f.ink;
      const alpha = b.edge * (busy ? 0.34 + 0.66 * near : b.v < 0.04 ? 0.4 : 0.95) * (1 - 0.6 * down);
      bar(g, b.x, floor - top / 2, Math.max(small ? 2 : 2.6, top), alpha, css(busy ? mix(usual, f.green, near * 0.85) : done ? mix(usual, f.green, down) : usual), small ? 2.2 : undefined);
    }
    g.globalAlpha = 1;
    if (!f.alone) {
      if (loop) this.ring(g, f, loop, real(loop.x), at(loop.x), size, rail);
      this.rails(g, f, at, real, size, rail);
    }

    const places = Array.from({ length: CARS }, (_, i) => this.place(i * gap, at, size));
    places.forEach((p, i) => { this.hands[i] += (Math.max(p.hands, this.thrill, done ? ease((t - 620) / 200) : 0) - this.hands[i]) * Math.min(1, 0.22 * n); });
    if (!done && f.peak > 0.45) this.sparks(f, real(places[2].x), places[2].y, size);
    if (done && !this.cheered && t > 640) {
      this.cheered = true;
      const paints = [f.glow, f.second, f.green, f.ink].map(css);
      for (let i = 0; i < (small ? 8 : 26); i++) this.bits.push({ x: w / 2 + (Math.random() - 0.5) * 34 * size, y: floor - 12 * size, vx: (Math.random() - 0.5) * 3.4 * size, vy: (-1.3 - Math.random() * 1.7) * size, turn: Math.random() * 6, life: 1, color: paints[i % 4] });
    }
    if (busy || inside) shine(g, f.glow, real(places[0].x) + (this.back ? -5 : 5) * size, places[0].y - 4 * size, 13 * size, 0.42);
    this.cars = places.map((p) => [real(p.x), p.y - 5 * size]);
    // The one in the middle last: it is where the eye is to rest.
    for (const i of [2, 0, 1]) {
      const p = places[i];
      g.save();
      g.translate(real(p.x), p.y);
      g.scale(this.back ? -size : size, size);
      g.rotate(p.angle);
      this.car(g, f, color, i, this.hands[i]);
      g.restore();
    }
    this.fall(f, floor);
    g.globalAlpha = 1;
  }

  /** One car after the other. */
  parts(_w: number, h: number, small: boolean): ReturnType<World['parts']> {
    const size = clamp(h / 60, 0.5, 1) * (small ? 0.88 : 1);
    return this.cars.map(([x, y], i) => ({ x, y, w: 12.6 * size, h: 27 * size, late: i * 120 }));
  }

  /** How far the train gets in this picture. */
  private move(f: Frame, { home, train, round, size, inside }: { home: number; train: number; round: number; size: number; inside: boolean }): void {
    const { n, w, small, busy, done } = f, { loop } = this;
    const hears = !busy && !done;
    this.rested += f.dt;
    this.thrill = Math.max(0, this.thrill - 0.02 * n);
    const asked = f.peak ? asksFor(f.peak, f.usual) : 0;
    if (asked) this.thrill = Math.max(this.thrill, asked === 2 ? 1 : 0.8);
    if (hears && asked === 2 && !loop && !small && this.rested > 2400) {
      this.loop = { x: this.x + round * 2.1 + 16 * size, r: round, grown: 0, in: -1, behind: false };
      this.rested = 0;
    }
    if (loop) {
      loop.grown = Math.min(1, loop.grown + 0.07 * n);
      if (hears) loop.x -= RUNS * n;
      if (!loop.behind && loop.in < 0 && this.x >= loop.x) loop.in = this.x - loop.x;
      if (loop.x < -loop.r * 1.4 || (done && loop.behind)) this.loop = null;
    }
    if (inside && loop) {
      // Slower at the top, as everything is.
      const top = (1 - Math.cos(clamp(loop.in / loop.r, 0, Math.PI * 2))) / 2;
      loop.in += (done ? 7 : 4.7 - 1.5 * top) * size * n;
      const over = 2 * Math.PI * loop.r;
      this.x = loop.x + Math.max(0, loop.in - over);
      if (loop.in - train > over) { loop.behind = true; this.x = loop.x + loop.in - over; this.fast = 0; }
      return;
    }
    if (done) this.x += (w / 2 + train / 2 - this.x) * (1 - 0.88 ** n);
    else if (busy) {
      this.x += (small ? 1.1 : 3.3) * size * n;
      if (this.x - train > w + 12) { this.x = -8; this.loop = null; this.passed = false; }
      // One loop on every way across.
      if (!small && !this.loop && !this.passed && this.x < w * 0.4) { this.loop = { x: w * 0.54, r: round, grown: 0, in: -1, behind: false }; this.passed = true; }
    } else {
      // Down the hills it gains, up them it loses.
      this.fast += (this.lean * 0.16 - this.fast * 0.05) * n;
      this.x += (this.fast + (home - this.x) * 0.022) * n;
    }
  }
  private lean = 0;

  /** The height of the track over the ground, without its every bump, and flat where a loop stands. */
  private hills(f: Frame, size: number, floor: number): (x: number) => number {
    const { w, h, done, age: t, small } = f, step = 4, down = done ? Math.max(0, 1 - t / 300) : 1;
    const low = 3.4 * size, reach = Math.min(h * 0.5, floor - 26 * size), wide = small ? 7 : 11;
    const raw: number[] = [];
    for (let x = -24; x <= w + 24; x += step) {
      const from = this.back ? w - x : x;
      raw.push(f.bars.reduce((top, b) => {
        const d = Math.abs(b.x + 1.5 - from);
        return d < wide * 3 ? Math.max(top, b.v * down * reach - (d / wide) ** 2 * 3.2 * size) : top;
      }, 0));
    }
    const soft = (v: number[]) => v.map((y, i) => ((v[i - 1] ?? y) + 2 * y + (v[i + 1] ?? y)) / 4);
    const hills = soft(soft(soft(raw))), { loop } = this;
    return (x) => {
      const i = clamp((x + 24) / step, 0, hills.length - 1.001), k = Math.floor(i);
      const y = low + lerp(hills[k], hills[k + 1] ?? hills[k], i - k);
      return loop ? lerp(low, y, 1 - loop.grown * (1 - ease((Math.abs(x - loop.x) - loop.r * 0.5) / (loop.r * 1.5)))) : y;
    };
  }

  private place(behind: number, at: (x: number) => number, size: number): Place {
    const { loop } = this;
    let x = this.x - behind;
    if (loop && loop.in >= 0 && !loop.behind) {
      const into = loop.in - behind, over = 2 * Math.PI * loop.r;
      if (into > 0 && into < over) {
        const a = into / loop.r;
        return { x: loop.x + loop.r * Math.sin(a), y: at(loop.x) - loop.r * (1 - Math.cos(a)), angle: -a, hands: 1 };
      }
      x = loop.x + (into <= 0 ? into : into - over);
    }
    const slope = (at(x + 4 * size) - at(x - 4 * size)) / (8 * size);
    if (!behind) this.lean = clamp(slope, -0.8, 0.8);
    return { x, y: at(x), angle: Math.atan(slope), hands: clamp(slope * 2.2 - 0.15) };
  }

  private rails(g: G, f: Frame, at: (x: number) => number, real: (x: number) => number, size: number, rail: string): void {
    const { w, small } = f, fade = (x: number) => (small ? 1 : clamp(x / 46));
    // In pieces: at the old end it fades like the bars.
    g.lineCap = 'butt';
    for (const [drop, wide, alpha] of [[0, 1.7, 1], [2.6, 0.9, 0.5]]) {
      g.strokeStyle = rail;
      g.lineWidth = wide * size;
      for (let x = 0; x < w; x += 6) {
        g.globalAlpha = alpha * fade(real(x));
        line(g, [real(x), at(x) + drop * size], [real(x + 3), at(x + 3) + drop * size], [real(x + 6.4), at(x + 6.4) + drop * size]);
      }
    }
    g.globalAlpha = 1;
  }

  private ring(g: G, f: Frame, loop: Loop, x: number, y: number, size: number, rail: string): void {
    const { r, grown } = loop, whole = ease(grown) * Math.PI * 2;
    g.globalAlpha = 0.34 * grown;
    g.strokeStyle = css(f.ink);
    g.lineWidth = 1.2 * size;
    line(g, [x - r * 0.72, y - r * 0.35], [x - r * 1.25, y + 3 * size]);
    line(g, [x + r * 0.72, y - r * 0.35], [x + r * 1.25, y + 3 * size]);
    for (const [out, wide, alpha] of [[0, 1.7, 1], [2.6, 0.9, 0.5]]) {
      g.globalAlpha = alpha;
      g.strokeStyle = rail;
      g.lineWidth = wide * size;
      g.beginPath();
      // It is built from the ground up, both ways at once.
      g.arc(x, y - r, r + out * size, Math.PI / 2 - whole / 2, Math.PI / 2 + whole / 2);
      g.stroke();
    }
    g.lineWidth = 0.8 * size;
    for (let i = 0; i < 18; i++) {
      const a = (i / 18) * Math.PI * 2;
      if (Math.abs(((a + Math.PI) % (Math.PI * 2)) - Math.PI) > whole / 2) continue;
      const [cx, cy] = [Math.sin(a), Math.cos(a)];
      line(g, [x + cx * r, y - r + cy * r], [x + cx * (r + 2.6 * size), y - r + cy * (r + 2.6 * size)]);
    }
    g.globalAlpha = 1;
  }

  /** One car, its wheels at the origin, on its way to the right. */
  private car(g: G, f: Frame, color: Rgb, i: number, hands: number): void {
    const first = i === 0, sway = f.time / 120 + i * 1.7;
    g.lineCap = g.lineJoin = 'round';
    // Those who sit in it, behind its side.
    for (const seat of [-2.7, 2.3]) {
      const head: [number, number] = [seat + 0.3 - hands * 0.4, -9.9 - hands * 0.3], chest: [number, number] = [seat, -6.4];
      const shirt = css(mix(seat < 0 ? f.glow : f.second, BLACK, 0.12));
      // Sleeves in the colour of the shirt, and a hand at the end of each.
      for (const k of [-1, 1]) {
        const hand: [number, number] = [seat + lerp(3.4, k * 3.1 + Math.sin(sway * 1.9 + k + seat) * 0.7, hands), lerp(-6.4, -13.2, hands)];
        g.strokeStyle = shirt;
        g.lineWidth = 1.25;
        line(g, chest, [seat + lerp(1.8, k * 2.7, hands), lerp(-5.6, -8.6, hands)], hand);
        g.fillStyle = css(f.ink);
        dot(g, hand[0], hand[1], 0.85);
      }
      g.strokeStyle = shirt;
      g.lineWidth = 2.8;
      line(g, chest, [seat, -4]);
      g.fillStyle = css(f.ink);
      dot(g, head[0], head[1], 2.05);
      // Their hair in the wind.
      g.strokeStyle = css(seat < 0 ? f.second : f.glow);
      g.lineWidth = 1.3;
      g.beginPath();
      g.arc(head[0], head[1], 1.9, Math.PI * 0.95, Math.PI * 1.75);
      g.stroke();
      line(g, [head[0] - 1.8, head[1] - 0.2], [head[0] - 3.7, head[1] - 0.2 + Math.sin(sway * 1.5 + seat) * 0.8]);
      if (first && seat > 0) dress(g, { costume: f.costume, arms: Math.sin(sway) * 1.4, sway: sway / 2 }, [head[0], head[1] + 0.2], chest, [seat + 3.4, lerp(-6.6, -13.6, hands)]);
    }
    g.fillStyle = css(color);
    g.beginPath();
    g.moveTo(-5.6, -1.9);
    g.lineTo(-6.1, -7.1);
    g.quadraticCurveTo(-5.2, -7.6, -4.7, -6.2);
    g.lineTo(first ? 4.4 : 4.9, -5.6);
    if (first) { g.quadraticCurveTo(9.2, -5.4, 9.4, -2.6); g.quadraticCurveTo(9, -1.8, 7.6, -1.9); } else { g.lineTo(5.9, -5.2); g.lineTo(5.6, -1.9); }
    g.closePath();
    g.fill();
    g.strokeStyle = css(mix(color, WHITE, 0.55));
    g.lineWidth = 0.9;
    line(g, [-5, -3.7], [first ? 8 : 5, -3.4]);
    if (!first) { g.strokeStyle = f.soft; g.lineWidth = 1; line(g, [5.8, -2.4], [7.4, -2.4]); }
    for (const x of [-3.5, 3.5]) {
      g.fillStyle = css(mix(f.ink, BLACK, 0.1));
      dot(g, x, -1.2, 1.35);
      g.fillStyle = css(mix(color, BLACK, 0.35));
      dot(g, x, -1.2, 0.55);
    }
  }

  private sparks(f: Frame, x: number, y: number, size: number): void {
    const way = this.back ? 1 : -1;
    for (let i = 0; i < 2 + Math.round(f.peak * 4) && this.bits.length < 60; i++) {
      this.bits.push({ x: x + way * 4 * size, y: y - 1, vx: way * (1 + Math.random() * 2.2) * size, vy: -Math.random() * 1.3 * size, turn: 0, life: 0.55, color: css(f.glow) });
    }
  }

  private fall(f: Frame, floor: number): void {
    const { g, n } = f;
    this.bits = this.bits.filter((p) => {
      p.life -= 0.017 * n;
      p.vy += 0.075 * n;
      p.x += p.vx * n;
      p.y = Math.min(floor, p.y + p.vy * n);
      p.vx *= 0.97 ** n;
      p.turn += 0.2 * n;
      if (p.life <= 0) return false;
      g.globalAlpha = clamp(p.life * 1.8);
      g.fillStyle = p.color;
      if (p.turn < 5 && f.act !== 'done') dot(g, p.x, p.y, 0.9);
      else g.fillRect(p.x - 1.1, p.y - 0.9 * Math.abs(Math.cos(p.turn)), 2.2, 0.4 + 1.6 * Math.abs(Math.cos(p.turn)));
      return true;
    });
    g.globalAlpha = 1;
  }
}
