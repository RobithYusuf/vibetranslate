import { bar, clamp, css, dot, ease, lerp, type G, type Rgb } from './draw';
import type { Bar } from './frame';

/** So long it takes until who rode is gone, and there is room for words. */
export const FALLS_MS = 1050;
const STARTLED_MS = 230;

/** A part of who rode, cut out of the last picture: its place there, and how it falls. */
export interface Piece { x: number; y: number; w: number; h: number; late: number; spin: number; drift: number }
/** Who rode, alone: the picture has `scale` points to one of ours. `at` is its middle. */
export interface Cut { scale: number; pieces: Piece[]; at: [number, number]; size: number }

/** Where a part is after `t` ms: up a little, and then down, faster and faster, turning as it goes. */
function falls(p: Piece, t: number, size: number): { x: number; y: number; turn: number } {
  const since = t - p.late, s = Math.max(0, since - STARTLED_MS * 0.72) / 1000;
  const hop = -7 * size * Math.sin(clamp(since / STARTLED_MS) * Math.PI);
  return { x: p.x + p.w / 2 + p.drift * s, y: p.y + p.h / 2 + hop + 640 * s * s * (0.6 + 0.4 * size), turn: p.spin * s * (1 + s) };
}

/** Draws all of it as it is after `t` ms. It gets fainter over the last stretch before `floor`. */
export function drawFall(g: G, image: CanvasImageSource, { pieces, scale, size }: Cut, t: number, floor = Infinity): void {
  for (const p of pieces) {
    const { x, y, turn } = falls(p, t, size);
    g.save();
    g.globalAlpha = clamp((floor - y) / 70);
    g.translate(x, y);
    g.rotate(turn);
    g.drawImage(image, p.x * scale, p.y * scale, p.w * scale, p.h * scale, -p.w / 2, -p.h / 2, p.w, p.h);
    g.restore();
  }
}

/** Nobody has said anything: the wave lies down under who rode on it. (Falling out of the popup it is drawn in a
 *  window of its own, src/fall/main.ts; where that cannot be, here, down to the edge.) */
export class Tumble {
  readonly cut: Cut;
  readonly image: HTMLCanvasElement | null;
  private dust: { x: number; y: number; vx: number; vy: number; r: number; life: number }[] = [];
  private left = false;

  constructor(cut: Cut, image: HTMLCanvasElement | null) {
    this.cut = cut;
    this.image = image;
  }

  draw(g: G, h: number, bars: Bar[], t: number, n: number, line: { y: number; reach: number; wide?: number }, ink: Rgb, outside: boolean): void {
    const { size, at: [x, y], pieces } = this.cut;
    const down = 1 - ease(t / 300);
    for (const b of bars) {
      const gives = Math.exp(-(((b.x - x) / 34) ** 2)) * Math.sin(clamp(t / 420) * Math.PI) * 5 * size;
      bar(g, b.x, line.y + gives, Math.max(line.wide ? 2.4 : 3, b.v * down * line.reach), b.edge * lerp(1, 0.32, ease(t / 420)), css(ink), line.wide);
    }
    g.globalAlpha = 1;

    // Startled: three short strokes over its head.
    const shock = Math.sin(clamp(t / 340) * Math.PI);
    if (shock > 0.02) {
      g.strokeStyle = css(ink);
      g.lineCap = 'round';
      g.lineWidth = 1.7 * size;
      g.globalAlpha = 0.9 * shock;
      for (const a of [-0.62, 0, 0.62]) {
        const [sx, sy] = [Math.sin(a), -Math.cos(a)], from = 17 * size, to = from + 5.5 * size * shock;
        g.beginPath();
        g.moveTo(x + sx * from, y + sy * from);
        g.lineTo(x + sx * to, y + sy * to);
        g.stroke();
      }
      g.globalAlpha = 1;
    }

    if (this.image && !outside) drawFall(g, this.image, this.cut, t);
    const first = pieces.length ? falls(pieces.reduce((a, b) => (b.late < a.late ? b : a)), t, size) : null;
    if (!this.left && first && first.y > h - 2) {
      this.left = true;
      for (let i = 0; i < 9; i++) this.dust.push({ x: first.x + (i - 4) * 2.4 * size, y: h - 2, vx: (i - 4) * 0.32 * size, vy: -(0.7 + Math.random() * 1.1) * size, r: (0.9 + Math.random() * 1.1) * size, life: 1 });
    }
    g.fillStyle = css(ink);
    this.dust = this.dust.filter((d) => {
      d.life -= 0.032 * n;
      d.x += d.vx * n;
      d.y += d.vy * n;
      d.vy += 0.045 * n;
      if (d.life <= 0) return false;
      g.globalAlpha = 0.5 * d.life;
      dot(g, d.x, d.y, d.r);
      return true;
    });
    g.globalAlpha = 1;
  }
}
