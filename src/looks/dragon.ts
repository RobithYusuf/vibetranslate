import { clamp, css, dot, dress, ease, lerp, line, mix, type G, type Rgb } from './draw';
import { colorOf, Flight, LitWave, shine, type Frame, type World } from './frame';
import { asksFor } from './tricks';

const HOT: Rgb = [255, 96, 48];
const BLACK: Rgb = [0, 0, 0], WHITE: Rgb = [255, 255, 255];
/** Where its head has been. `up`: 1 its back is on the left of its way, -1 on the right, in between it rolls over. */
interface Past { x: number; y: number; front: boolean; depth: number; up: number }
interface Joint extends Past { nx: number; ny: number; wide: number }
interface Flame { x: number; y: number; vx: number; vy: number; r: number; life: number }

/** A dragon that swims in and out between the bars after its pearl, and speaks along: its mouth moves with the
 *  voice, and at a loud word it breathes fire. In the end it lies around the pearl. */
export class Dragon implements World {
  private flight: Flight | null = null;
  private readonly wave = new LitWave();
  private past: Past[] = [];
  private up = 1;
  private pearl = { x: 0, y: 0 };
  private flames: Flame[] = [];
  private breath = 0;
  private wish = 0;
  private rested = 0;
  private did = 0;
  private boost = 0;
  private mouth = 0;
  private from = { x: 0, y: 0, angle: 0, up: 1 };
  private ended = 0;
  private head = { x: 0, y: 0, angle: 0 };

  begin(): void {
    this.flight = null;
    this.past = [];
    this.flames = [];
    this.wave.clear();
    this.breath = this.wish = this.boost = this.mouth = this.did = 0;
  }

  draw(f: Frame): void {
    const { g, w, h, n, small, done, age: t } = f;
    const size = clamp(h / 60, 0.5, 1) * (small ? 1.05 : 1), thick = 7.4 * size;
    const ring = h * (small ? 0.24 : 0.27), long = 5.5 * ring * (small ? 0.95 : 1.1);
    const room = { w, edge: 8 * size, mid: h * 0.5, high: h * 0.23, long: small ? 27 : 74 * size, loop: h * 0.25 };
    const power = f.act === 'hears' ? f.sound : f.busy ? 0.4 : 0;
    if (!this.flight) {
      // Already on its way when the popup opens, all of it.
      this.flight = new Flight(small ? -long * 0.2 : -long * 0.4);
      for (let i = 0; i < 160 && this.flight.x < w * (small ? 0.4 : 0.26); i++) this.go(1.5, room, false);
      this.pearl = { x: this.flight.x + 20 * size, y: this.flight.y };
    }

    if (f.peak) this.boost = Math.max(this.boost, f.peak);
    this.boost *= 0.92 ** n;
    this.rested += f.dt;
    const asked = f.peak ? asksFor(f.peak, f.usual) : 0;
    if (asked && this.rested > (asked === 2 ? 1300 : 2100)) {
      if (asked === 2 && !small && this.did++ % 2 === 1) this.wish = 900; else this.breath = asked === 2 ? 460 : 170;
      this.rested = 0;
    }
    if (f.busy && !small && this.rested > 1500) { this.wish = 500; this.rested = 0; }
    this.wish = Math.max(0, this.wish - f.dt);
    this.breath = done ? 0 : Math.max(0, this.breath - f.dt);

    const centre = { x: w / 2, y: h * 0.5 };
    if (!done) {
      const far = (small ? 0.4 : 1) * (0.8 + 1.7 * power + 1.9 * this.boost) * (0.5 + 0.5 * size) * n;
      // In small steps: its body is as smooth as its way.
      for (let left = far; left > 0; left -= 1.4) if (this.go(Math.min(left, 1.4), room, this.wish > 0)) this.wish = 0;
      this.head = { x: this.flight.x, y: this.flight.y, angle: this.flight.angle };
      this.from = { ...this.head, up: this.up };
      this.ended = 0;
    } else {
      for (; this.ended < t; this.ended = Math.min(t, this.ended + 3)) this.curl(this.ended, centre, ring, h);
      this.curl(t, centre, ring, h);
    }
    this.cut(long + 6);

    const near = done ? centre : { x: clamp(this.head.x + Math.cos(this.head.angle) * 21 * size, 5 * size, w - 5 * size), y: clamp(this.head.y + Math.sin(this.head.angle) * 15 * size, h * 0.16, h * 0.84) };
    const pulls = 1 - (done ? 0.86 : 0.8) ** n;
    this.pearl.x += (near.x - this.pearl.x) * pulls;
    this.pearl.y += (near.y - this.pearl.y) * pulls;
    if (done && t > 520) this.pearl = { ...centre };
    this.mouth += ((this.breath ? 1 : done ? 0.1 : f.act === 'hears' ? clamp(f.sound * 1.5) : 0.12) - this.mouth) * Math.min(1, 0.4 * n);

    const color = colorOf(f), body = this.joints(long, thick);
    const { head, pearl } = this;
    this.ribbon(g, f, body, color, size, false);
    const late = t - 900;
    this.wave.draw(f, h * 0.56, 0.62, h * 0.93, (x) => Math.max(
      Math.exp(-(((x - pearl.x) / (13 * size)) ** 2)) * (0.35 + 0.65 * power),
      this.breath ? Math.exp(-(((x - head.x - Math.cos(head.angle) * 26 * size) / (22 * size)) ** 2)) : 0,
    ), (x) => (late > 0 ? Math.exp(-(((Math.abs(x - w / 2) - late * 0.42) / 15) ** 2)) * Math.max(0, 1 - late / 340) : 0));
    this.ribbon(g, f, body, color, size, true);
    this.fire(f, size);
    this.face(g, f, color, size);

    // The pearl last: it is what all this is about.
    const beat = 0.5 + 0.5 * Math.sin(f.time / 160);
    shine(g, f.glow, pearl.x, pearl.y, Math.min((done ? 15 + 5 * ease((t - 600) / 300) : 8 + 9 * power) * size, h * 0.42), 0.5 + 0.2 * beat);
    g.save();
    g.translate(pearl.x, pearl.y);
    const r = (done ? 2.5 + 1.3 * ease((t - 620) / 260) : 2.1 + 0.9 * power) * size;
    g.fillStyle = css(mix(f.glow, WHITE, 0.45));
    dot(g, 0, 0, r);
    g.fillStyle = '#FFFFFF';
    dot(g, -r * 0.28, -r * 0.3, r * 0.4);
    g.restore();
    g.globalAlpha = 1;
  }

  /** Its head first, and the rest after it, as a rope that is let go. */
  parts(w: number, h: number, small: boolean): ReturnType<World['parts']> {
    const long = 2 * clamp(h / 60, 0.5, 1) * (small ? 1.05 : 1), all = this.past.map((p) => p.x), { x } = this.head;
    const [from, to] = [Math.max(0, Math.min(...all, x) - 8 * long), Math.min(w, Math.max(...all, x) + 8 * long)];
    return Array.from({ length: Math.ceil((to - from) / long) }, (_, i) => from + (i + 0.5) * long).map((at) => ({ x: at, y: h / 2, w: long + 0.6, h, late: Math.min(330, Math.max(0, Math.abs(at - x) - 8 * long) * 3.2) }));
  }

  private go(far: number, room: Parameters<Flight['step']>[1], wish: boolean): boolean {
    const fly = this.flight!, began = fly.step(far, room, wish);
    this.up += clamp(fly.facing - this.up, -far * 0.055, far * 0.055);
    this.leave(fly.x, fly.y, fly.front, fly.depth);
    return began;
  }

  private leave(x: number, y: number, front: boolean, depth: number): void {
    const last = this.past[this.past.length - 1];
    if (!last || Math.hypot(x - last.x, y - last.y) >= 1.1) this.past.push({ x, y, front, depth, up: this.up });
  }

  /** To the middle in one sweep, and round it until its head comes to its tail. */
  private curl(t: number, centre: { x: number; y: number }, r: number, h: number): void {
    const { x, y, angle, up } = this.from, d = centre.x >= x ? 1 : -1, sweep = 470;
    if (t <= sweep) {
      const k = ease(t / sweep) * 0.6 + (t / sweep) * 0.4, [ex, ey] = [centre.x, centre.y + r], pull = Math.hypot(ex - x, ey - y) * 0.85;
      const [a, b, c, e] = [2 * k ** 3 - 3 * k * k + 1, k ** 3 - 2 * k * k + k, 3 * k * k - 2 * k ** 3, k ** 3 - k * k];
      const px = a * x + b * Math.cos(angle) * pull + c * ex + e * d * pull;
      const py = clamp(a * y + b * Math.sin(angle) * pull + c * ey, h * 0.12, h * 0.88);
      if (Math.hypot(px - this.head.x, py - this.head.y) > 0.05) this.head = { x: px, y: py, angle: Math.atan2(py - this.head.y, px - this.head.x) };
    } else {
      const u = clamp((t - sweep) / 640), round = (1 - (1 - u) ** 2.2) * Math.PI * 2.08;
      this.head = { x: centre.x + d * r * Math.sin(round), y: centre.y + r * Math.cos(round), angle: Math.atan2(-Math.sin(round), d * Math.cos(round)) };
    }
    this.up = lerp(up, -d, ease(t / 300)); // its back is outside
    this.leave(this.head.x, this.head.y, true, 0);
  }

  private cut(long: number): void {
    let far = 0;
    for (let i = this.past.length - 1; i > 0; i--) {
      far += Math.hypot(this.past[i].x - this.past[i - 1].x, this.past[i].y - this.past[i - 1].y);
      if (far > long) { this.past.splice(0, i - 1); return; }
    }
  }

  /** From the neck to the end of the tail, evenly. */
  private joints(long: number, thick: number): Joint[] {
    const count = 30, gap = long / count, out: Joint[] = [];
    const way = this.past;
    let i = way.length - 1, left = 0;
    let at: Past = { x: this.head.x, y: this.head.y, front: way[i]?.front ?? true, depth: way[i]?.depth ?? 0, up: this.up };
    for (let k = 0; k <= count; k++) {
      while (i >= 0 && left > 0) {
        const step = Math.hypot(way[i].x - at.x, way[i].y - at.y);
        if (step > left) {
          const u = left / step;
          at = { x: lerp(at.x, way[i].x, u), y: lerp(at.y, way[i].y, u), front: way[i].front, depth: way[i].depth, up: way[i].up };
          left = 0;
        } else { left -= step; at = way[i--]; }
      }
      const s = k / count;
      out.push({ ...at, nx: 0, ny: 0, wide: thick * (0.7 + 0.3 * Math.sin(Math.min(1, s * 2.4) * Math.PI * 0.5)) * (1 - 0.93 * s ** 1.9) * 0.5 });
      left = gap;
    }
    out.forEach((p, k) => {
      const [a, b] = [out[Math.min(count, k + 1)], out[Math.max(0, k - 1)]], far = Math.hypot(b.x - a.x, b.y - a.y) || 1;
      [p.nx, p.ny] = [(b.y - a.y) / far, -(b.x - a.x) / far];
    });
    return out;
  }

  /** The part of its body that is before or behind the bars, from the tail to the neck. */
  private ribbon(g: G, f: Frame, body: Joint[], color: Rgb, size: number, front: boolean): void {
    // What is behind the bars lies in their shade, the deeper the darker.
    const dim = (c: Rgb, p: Joint) => css(mix(c, BLACK, 0.42 * p.depth));
    const light = mix(color, WHITE, 0.42);
    const edge = (p: Joint, k: number) => [p.x + p.nx * p.wide * k * p.up, p.y + p.ny * p.wide * k * p.up] as [number, number];
    g.globalAlpha = 1;
    g.lineJoin = g.lineCap = 'round';
    const last = body.length - 1;
    for (let i = last; i > 0; i--) {
      const [a, b] = [body[i], body[i - 1]], skin = dim(color, b);
      if (b.front !== front || Math.hypot(a.x - b.x, a.y - b.y) < 0.01) continue;
      // The comb on its back, and a pair of legs that swing as it swims.
      if (i % 2 && i < last - 1) {
        const out = (2.5 + 1.1 * Math.sin(i * 1.7)) * size * (0.35 + 0.65 * (b.wide / (3.7 * size)));
        const [x, y] = edge(b, 1), [tx, ty] = [a.x - b.x, a.y - b.y], far = Math.hypot(tx, ty) || 1;
        g.fillStyle = dim(f.glow, b);
        g.beginPath();
        g.moveTo(...edge(a, 0.7));
        g.lineTo(x + b.nx * out * b.up + (tx / far) * out, y + b.ny * out * b.up + (ty / far) * out);
        g.lineTo(...edge(b, 0.7));
        g.fill();
      }
      if (i === 7 || i === 18) {
        const swing = Math.sin(f.time / 130 + i) * 1.6 * size, [x, y] = edge(b, -0.7), [ox, oy] = [-b.nx * b.up, -b.ny * b.up];
        const knee: [number, number] = [x + ox * 2.8 * size + oy * swing, y + oy * 2.8 * size - ox * swing];
        g.strokeStyle = skin;
        g.lineWidth = 1.7 * size;
        line(g, [x, y], knee, [knee[0] + ox * 1.6 * size - oy * 1.9 * size, knee[1] + oy * 1.6 * size + ox * 1.9 * size]);
      }
      g.fillStyle = g.strokeStyle = skin;
      g.lineWidth = 0.7;
      g.beginPath();
      g.moveTo(...edge(a, 1));
      g.lineTo(...edge(b, 1));
      g.lineTo(...edge(b, -1));
      g.lineTo(...edge(a, -1));
      g.closePath();
      g.fill();
      g.stroke();
      g.strokeStyle = dim(light, b);
      g.lineWidth = Math.max(0.5, b.wide * 0.55);
      line(g, edge(a, -0.62), edge(b, -0.62));
    }
    if (body[last].front === front) {
      // A tuft at the end of the tail.
      const [p, q] = [body[last], body[last - 2]], a = Math.atan2(p.y - q.y, p.x - q.x);
      g.strokeStyle = dim(f.glow, p);
      g.lineWidth = 1.3 * size;
      for (const k of [-0.6, 0, 0.6]) line(g, [p.x, p.y], [p.x + Math.cos(a + k) * 4.4 * size, p.y + Math.sin(a + k) * 4.4 * size]);
    }
  }

  private fire(f: Frame, size: number): void {
    const { g, n } = f, { x, y, angle } = this.head;
    // Along the wave, however steep it swims: straight up or down it would be out of the popup at once.
    const ahead = Math.atan2(Math.sin(angle) * 0.4 + (f.h * 0.5 - y) / f.h * 0.5, Math.cos(angle) || 0.01);
    if (this.breath) for (let i = 0; i < 3 * n && this.flames.length < 110; i++) {
      const a = ahead + (Math.random() - 0.5) * 0.42 + 0.06 * this.up, fast = (2 + Math.random() * 1.9) * size;
      this.flames.push({ x: x + Math.cos(angle) * 11 * size, y: y + Math.sin(angle) * 11 * size, vx: Math.cos(a) * fast, vy: Math.sin(a) * fast, r: (1.3 + Math.random() * 1.1) * size, life: 0.85 + Math.random() * 0.15 });
    }
    this.flames = this.flames.filter((p) => {
      p.life -= 0.042 * n;
      p.x += p.vx * n;
      p.y += (p.vy - (1 - p.life) * 0.5 * size) * n;
      p.r += 0.19 * n * size;
      if (p.life <= 0) return false;
      const color = p.life > 0.66 ? mix(f.glow, [255, 250, 226], (p.life - 0.66) * 3) : mix(HOT, f.glow, p.life / 0.66);
      shine(g, color, p.x, p.y, p.r * 2.5, p.life * 0.55);
      g.globalAlpha = clamp(p.life * 1.2);
      g.fillStyle = css(color);
      dot(g, p.x, p.y, p.r * (0.45 + 0.55 * p.life));
      return true;
    });
    g.globalAlpha = 1;
  }

  private face(g: G, f: Frame, color: Rgb, size: number): void {
    const { x, y, angle } = this.head, { up, mouth } = this;
    const gold = css(f.glow), sway = f.time / 210;
    g.save();
    g.translate(x, y);
    g.rotate(angle);
    g.scale(size, size * (up < 0 ? -1 : 1) * Math.max(0.3, Math.abs(up)));
    g.lineCap = g.lineJoin = 'round';
    // The mane, the horns, and the lower jaw behind the upper one.
    g.fillStyle = gold;
    for (const [px, py, k] of [[-9.6, -6.2, 0], [-12, -1.4, 1.2], [-9.8, 3.6, 2.4]] as const) {
      g.beginPath();
      g.moveTo(-1.4, -3.8);
      g.quadraticCurveTo(-6, py * 0.7 - 1.4, px, py + Math.sin(sway + k) * 1.2);
      g.quadraticCurveTo(-5, py * 0.5 + 1.6, -1.4, 3.6);
      g.fill();
    }
    g.strokeStyle = gold;
    g.lineWidth = 1.5;
    for (const [bx, tx, ty] of [[-1, -9.4, -9], [1, -5.6, -10.8]]) {
      g.beginPath();
      g.moveTo(bx, -3.4);
      g.quadraticCurveTo(bx - 1.6, -8.4, tx, ty);
      g.stroke();
    }
    g.save();
    g.translate(-0.6, 1.4);
    g.rotate(0.06 + 0.62 * mouth);
    g.fillStyle = css(mix(color, BLACK, 0.24));
    g.beginPath();
    g.moveTo(-1.6, -0.6);
    g.lineTo(9.6, 0.2);
    g.quadraticCurveTo(10.2, 2, 7.6, 2.5);
    g.quadraticCurveTo(2, 4, -2.4, 2.6);
    g.fill();
    g.fillStyle = '#FFFFFF';
    for (const k of [5, 7.6]) { g.beginPath(); g.moveTo(k, 0); g.lineTo(k + 0.7, -1.5); g.lineTo(k + 1.4, 0.1); g.fill(); }
    g.restore();
    if (mouth > 0.2) {
      g.globalAlpha = clamp(mouth * 0.9);
      g.fillStyle = css(mix(HOT, f.glow, 0.4));
      g.beginPath();
      g.moveTo(1, 1.6);
      g.lineTo(9, 1.3);
      g.lineTo(7.6, 1.4 + 4 * mouth);
      g.fill();
      g.globalAlpha = 1;
    }
    g.fillStyle = css(color);
    g.beginPath();
    g.moveTo(-5.4, -3.5);
    g.quadraticCurveTo(-0.6, -6.2, 3.2, -3.7);
    g.quadraticCurveTo(6.6, -3.7, 8.4, -3);
    g.quadraticCurveTo(12.2, -2.9, 12, -0.2);
    g.quadraticCurveTo(11.8, 1.5, 9, 1.4);
    g.lineTo(0.4, 2.2);
    g.quadraticCurveTo(-3.6, 4, -5.6, 3.3);
    g.closePath();
    g.fill();
    g.fillStyle = '#FFFFFF';
    for (const k of [6.4, 9]) { g.beginPath(); g.moveTo(k, 1.2); g.lineTo(k + 0.7, 2.9); g.lineTo(k + 1.4, 1.1); g.fill(); }
    // An eye under a brow, a nostril, and two whiskers that come after the head.
    g.fillStyle = '#FFF7D6';
    dot(g, 2.7, -2, 1.35);
    g.fillStyle = '#17130A';
    dot(g, 3.15, -1.95, 0.72);
    g.strokeStyle = gold;
    g.lineWidth = 1.1;
    line(g, [0.6, -4.1], [4.4, -3.5]);
    g.fillStyle = css(mix(color, BLACK, 0.5));
    dot(g, 10.1, -1.5, 0.55);
    g.lineWidth = 0.9;
    for (const [k, down] of [[0, 1], [1.7, 0.45]]) {
      g.beginPath();
      g.moveTo(9.6, 0.6);
      g.bezierCurveTo(8, (6 + Math.sin(sway * 1.6 + k) * 1.8) * down, 0, (4 + Math.sin(sway * 1.6 + k + 1) * 3) * down + 3, -7, (7 + Math.sin(sway * 1.6 + k + 2) * 3) * down + 1);
      g.stroke();
    }
    dress(g, { costume: f.costume === 'santa' || f.costume === 'tophat' || f.costume === 'party' || f.costume === 'flower' || f.costume === 'lantern' ? f.costume : undefined, arms: Math.sin(sway) * 2, sway }, [-0.4, -2.6], null, [3, 5 + 4 * mouth]);
    g.restore();
  }
}
