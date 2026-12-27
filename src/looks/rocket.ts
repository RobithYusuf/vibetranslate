import { clamp, css, dot, ease, lerp, mix, type G, type Rgb } from './draw';
import { colorOf, Flight, LitWave, shine, type Frame, type World } from './frame';
import { asksFor } from './tricks';

const HOT: Rgb = [255, 118, 58];
interface Puff { x: number; y: number; vx: number; vy: number; r: number; life: number; fades: number; hot: boolean }

/** A rocket. The voice is its fuel: as loud as the word, so long the flame. It lands on its tail. */
export class Rocket implements World {
  private flight: Flight | null = null;
  private readonly wave = new LitWave();
  private stars: { x: number; y: number; z: number }[] = [];
  private puffs: Puff[] = [];
  private boost = 0;
  private wish = 0;
  private rested = 0;
  private flame = 0;
  private from = { x: 0, y: 0, angle: 0 };
  private was = 0;
  private trail = 0;

  begin(): void {
    this.flight = null;
    this.puffs = [];
    this.wave.clear();
    this.wish = this.boost = this.flame = 0;
  }

  draw(f: Frame): void {
    const { g, w, h, n, small, done, age: t } = f;
    const size = clamp(h / 60, 0.44, 1) * (small ? 1.12 : 1);
    const room = { w, edge: 12 * size, mid: h * 0.47, high: h * 0.2, long: small ? 34 : 150 * size, loop: h * 0.245 };
    this.flight ??= new Flight(small ? 8 : w * 0.16);
    const fly = this.flight;
    const power = f.act === 'hears' ? f.sound : f.busy ? 0.6 : 0;

    if (!this.stars.length) this.stars = Array.from({ length: small ? 5 : 18 }, (_, i) => ({ x: ((i * 0.618) % 1) * w, y: (0.06 + ((i * 0.377) % 1) * 0.88) * h, z: 0.3 + ((i * 0.731) % 1) * 0.7 }));
    if (!f.alone) this.space(f, power + this.boost * 0.4);

    const ground = h * 0.93, landed = 850;
    let [x, y, angle] = [fly.x, fly.y, fly.angle];
    if (!done) {
      if (f.peak) this.boost = Math.max(this.boost, f.peak);
      this.boost *= 0.93 ** n;
      this.rested += f.dt;
      if (f.peak && asksFor(f.peak, f.usual) === 2 && this.rested > 1500) this.wish = 900;
      if (f.busy && this.rested > 1300) this.wish = 400;
      this.wish = Math.max(0, this.wish - f.dt);
      const pace = (small ? 0.42 : 1) * (0.75 + 1.9 * power + 2.3 * this.boost) * (0.55 + 0.45 * size);
      if (fly.step(pace * n, room, this.wish > 0 && !small)) { this.wish = 0; this.rested = 0; }
      ({ x, y, angle } = fly);
      this.from = { x, y, angle };
      this.was = 0;
    } else {
      // Over the middle, upright, and down on its tail.
      const k = ease(t / 560), sinks = ease((t - 470) / (landed - 470));
      let round = -Math.PI / 2 - this.from.angle;
      if (round < -Math.PI) round += Math.PI * 2;
      x = lerp(this.from.x, w / 2, k);
      y = lerp(lerp(this.from.y, h * 0.32, k), ground - 11.5 * size, sinks) + (t > landed ? Math.sin((t - landed) / 60) * Math.exp(-(t - landed) / 90) * 1.6 : 0);
      angle = this.from.angle + round * ease((t - 60) / 480);
    }
    const thrust = done ? (t < landed ? 0.35 + 0.3 * ease((t - 380) / 200) : 0) : 0.16 + 0.95 * power + 0.35 * this.boost;
    this.flame += (thrust - this.flame) * Math.min(1, 0.35 * n);

    const [cx, cy] = [Math.cos(angle), Math.sin(angle)];
    const tail: [number, number] = [x - cx * 10 * size, y - cy * 10 * size];
    const color = colorOf(f);
    this.wave.draw(f, h * 0.56, 0.62, ground, (at) => Math.exp(-(((at - tail[0]) / (15 * size)) ** 2)) * (0.25 + this.flame), (at) => (t > landed ? Math.exp(-(((Math.abs(at - w / 2) - (t - landed) * 0.4) / 16) ** 2)) * Math.max(0, 1 - (t - landed) / 420) : 0));
    if (!f.alone) this.smoke(f, tail, [cx, cy], size, ground, done && t < landed && t > 560, landed);
    // Without fuel.
    if (f.alone) this.flame = 0;
    if (done && this.was < landed && t >= landed) for (let i = 0; i < (small ? 8 : 18); i++) {
      const side = i % 2 ? 1 : -1;
      this.puffs.push({ x: w / 2 + side * 3 * size, y: ground - 1, vx: side * (0.5 + Math.random() * 2) * size, vy: -Math.random() * 0.5, r: (1.4 + Math.random() * 1.6) * size, life: 1, fades: 0.03, hot: false });
    }
    this.was = t;

    if (this.flame > 0.03) shine(g, mix(f.glow, HOT, 0.4), tail[0] - cx * 5 * size, tail[1] - cy * 5 * size, Math.min((9 + 15 * this.flame) * size, h * 0.4), 0.5 * clamp(this.flame + 0.2));
    g.save();
    g.translate(x, y);
    g.rotate(angle);
    g.scale(size, size);
    this.ship(g, f, color, fly.facing);
    g.restore();
    g.globalAlpha = 1;
  }

  parts(_w: number, h: number, small: boolean): ReturnType<World['parts']> {
    const wide = 34 * clamp(h / 60, 0.44, 1) * (small ? 1.12 : 1);
    return [{ x: this.from.x, y: this.from.y, w: wide, h: wide, late: 0 }];
  }

  /** Stars go by; the louder the voice, the longer they are drawn out. */
  private space(f: Frame, speed: number): void {
    const { g, w, n } = f;
    g.lineCap = 'round';
    g.strokeStyle = css(f.ink);
    for (const s of this.stars) {
      s.x -= s.z * (0.16 + 2.6 * speed) * n * (f.done ? 0.3 : 1);
      if (s.x < -12) { s.x = w + 4 + Math.random() * 20; s.y = (0.06 + Math.random() * 0.88) * f.h; }
      g.globalAlpha = (0.12 + 0.34 * s.z) * clamp(s.x / 40) * clamp((w - s.x) / 30);
      g.lineWidth = 0.6 + 0.6 * s.z;
      g.beginPath();
      g.moveTo(s.x, s.y);
      g.lineTo(s.x + 0.1 + s.z * 11 * clamp(speed) ** 1.5, s.y);
      g.stroke();
    }
  }

  private smoke(f: Frame, tail: [number, number], way: [number, number], size: number, ground: number, lands: boolean, landed: number): void {
    const { g, n } = f;
    this.trail += f.dt * (0.4 + 2.4 * this.flame);
    for (; this.trail > 34 && this.puffs.length < 70; this.trail -= 34) {
      if (f.done && f.age >= landed) continue;
      const hot = Math.random() < 0.45, wide = (Math.random() - 0.5) * 0.9;
      this.puffs.push({ x: tail[0] - way[0] * 6 * size, y: tail[1] - way[1] * 6 * size, vx: -way[0] * (0.7 + 1.2 * this.flame) - way[1] * wide - 0.3, vy: -way[1] * (0.7 + 1.2 * this.flame) + way[0] * wide, r: (hot ? 0.7 : 1.2 + Math.random()) * size, life: 1, fades: hot ? 0.034 : 0.026, hot });
    }
    if (this.trail > 34) this.trail = 0;
    this.puffs = this.puffs.filter((p) => {
      p.life -= p.fades * n;
      p.x += p.vx * n;
      p.y += p.vy * n;
      p.vx *= 0.965 ** n;
      p.vy *= 0.94 ** n;
      if (lands && p.y > ground - 2) { p.y = ground - 2; p.vx += (p.x < tail[0] ? -1 : 1) * 0.5; }
      if (!p.hot) p.r += 0.05 * n * size;
      if (p.life <= 0) return false;
      g.globalAlpha = p.hot ? clamp(p.life * 1.4) : 0.17 * p.life * Math.min(1, p.life * 1.6);
      g.fillStyle = css(p.hot ? mix(HOT, f.glow, p.life) : f.ink);
      dot(g, p.x, p.y, p.r);
      return true;
    });
    g.globalAlpha = 1;
  }

  /** Lying on its side, the nose to the right. `up`: which fin is nearer. */
  private ship(g: G, f: Frame, color: Rgb, up: 1 | -1): void {
    const far = (4 + 19 * this.flame) * (0.84 + 0.16 * Math.sin(f.time / 21) * Math.sin(f.time / 13));
    if (this.flame > 0.03) for (const [long, wide, paint] of [[far, 3.3, mix(f.glow, HOT, 0.75)], [far * 0.72, 2.3, f.glow], [far * 0.4, 1.3, [255, 252, 236] as Rgb]] as [number, number, Rgb][]) {
      g.fillStyle = css(paint);
      g.globalAlpha = 0.88;
      g.beginPath();
      g.moveTo(-8.4, -wide);
      g.quadraticCurveTo(-8.4 - long * 0.5, -wide * 0.9, -8.4 - long, 0);
      g.quadraticCurveTo(-8.4 - long * 0.5, wide * 0.9, -8.4, wide);
      g.fill();
    }
    g.globalAlpha = 1;
    g.fillStyle = f.soft;
    g.fillRect(-9, -2.2, 2.4, 4.4);
    // Fins, the body, its nose, a band, and the window.
    g.fillStyle = css(color);
    for (const k of [-1, 1]) {
      g.beginPath();
      g.moveTo(-1.6, 3.4 * k);
      g.quadraticCurveTo(-6, 4.6 * k, -10.6, 7.6 * k);
      g.quadraticCurveTo(-10, 4.4 * k, -7.6, 2.6 * k);
      g.fill();
    }
    g.fillStyle = css(f.ink);
    g.beginPath();
    g.moveTo(-7.6, -3);
    g.quadraticCurveTo(-1, -5.4, 5.4, -3.6);
    g.quadraticCurveTo(9.6, -2, 12, 0);
    g.quadraticCurveTo(9.6, 2, 5.4, 3.6);
    g.quadraticCurveTo(-1, 5.4, -7.6, 3);
    g.fill();
    g.fillStyle = css(color);
    g.beginPath();
    g.moveTo(6, -3.35);
    g.quadraticCurveTo(9.8, -1.9, 12, 0);
    g.quadraticCurveTo(9.8, 1.9, 6, 3.35);
    g.quadraticCurveTo(7.2, 0, 6, -3.35);
    g.fill();
    g.fillRect(-5.8, -3.75, 1.3, 7.5);
    dot(g, 1.7, 0, 2.35);
    g.fillStyle = css(mix(f.second, [255, 255, 255], 0.25));
    dot(g, 1.7, 0, 1.55);
    g.fillStyle = 'rgba(255,255,255,0.85)';
    dot(g, 2.2, -0.55 * up, 0.5);
    g.fillStyle = css(mix(color, [0, 0, 0], 0.28));
    g.beginPath();
    g.moveTo(-3, 0);
    g.lineTo(-10.8, 0.9 * up);
    g.lineTo(-7.6, -0.9 * up);
    g.fill();
  }
}
