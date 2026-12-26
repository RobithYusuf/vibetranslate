import type { Skin } from '@/skins/skins';
import { clamp, type G } from './draw';

/** What is in the air of the voice popup: snow at Christmas, bubbles in the ocean. A little of it all the
 *  time and more at a loud word, always faint enough to read through. The usual theme has clear air. */
type Kind = 'snow' | 'spark' | 'lamp' | 'bubble' | 'mote' | 'petal' | 'dust';
interface Air { kind: Kind; colors: string[]; many: number; /** Pixels in a sixtieth of a second. */ vx: number; vy: number; r: [number, number]; alpha: number }

const AIR: Record<Exclude<Skin, 'emerald'>, Air> = {
  ocean: { kind: 'bubble', colors: ['150,202,255', '206,232,255'], many: 11, vx: 0, vy: -0.42, r: [1.4, 3.6], alpha: 0.6 },
  sunset: { kind: 'mote', colors: ['255,188,148', '255,138,76', '255,214,150'], many: 12, vx: -0.2, vy: -0.14, r: [0.8, 1.9], alpha: 0.6 },
  rose: { kind: 'petal', colors: ['255,190,212', '248,150,184', '255,216,228'], many: 9, vx: -0.34, vy: 0.36, r: [2, 3.4], alpha: 0.62 },
  gold: { kind: 'dust', colors: ['238,212,160', '214,176,104'], many: 18, vx: -0.26, vy: 0.02, r: [0.5, 1.3], alpha: 0.75 },
  christmas: { kind: 'snow', colors: ['255,255,255'], many: 20, vx: -0.12, vy: 0.38, r: [0.7, 1.9], alpha: 0.62 },
  newyear: { kind: 'spark', colors: ['255,214,120', '196,160,255', '255,150,190', '140,206,255'], many: 9, vx: 0, vy: 0.05, r: [0.6, 1.3], alpha: 0.8 },
  ramadan: { kind: 'lamp', colors: ['255,206,120', '248,220,158'], many: 8, vx: 0.05, vy: -0.16, r: [1, 2.1], alpha: 0.7 },
};

interface Bit { x: number; y: number; vx: number; vy: number; r: number; color: string; phase: number; /** Counts down for those of a burst; the others stay. */ life: number; burst: boolean }

export class Weather {
  private readonly air: Air;
  private bits: Bit[] = [];
  private time = 0;
  private gust = 0;
  private quiet = true;
  private readonly chance: () => number;

  constructor(skin: Exclude<Skin, 'emerald'>, chance: () => number = Math.random) {
    this.air = AIR[skin];
    this.chance = chance;
  }

  private bit(x: number, y: number): Bit {
    const { colors, r, vx, vy } = this.air, c = this.chance, s = 0.6 + 0.8 * c();
    return { x, y, vx: vx * s, vy: vy * s, r: r[0] + (r[1] - r[0]) * c() ** 1.6, color: colors[Math.floor(c() * colors.length) % colors.length], phase: c() * 6.3, life: 1, burst: false };
  }

  /** `sound`: 0 to 1; `ms`: since the last picture. */
  draw(g: G, w: number, h: number, sound: number, ms: number): void {
    const n = clamp(ms, 0, 60) / 16.7, c = this.chance, { kind, many, alpha } = this.air;
    this.time += clamp(ms, 0, 60);
    while (this.bits.filter((b) => !b.burst).length < Math.max(3, Math.round((many * w) / 440))) this.bits.push(this.bit(c() * w, c() * h));
    // A loud word after a quiet moment: a gust, or a small firework.
    if (sound < 0.34) this.quiet = true;
    else if (sound > 0.58 && this.quiet) {
      this.quiet = false;
      this.gust = 1;
      const x = w * (0.35 + 0.6 * c()), y = h * (kind === 'bubble' || kind === 'lamp' ? 0.9 : 0.15 + 0.3 * c());
      for (let i = 0, count = kind === 'spark' ? 16 : 7; i < count && this.bits.length < 80; i++) {
        const b = this.bit(x + (c() - 0.5) * 18, y), way = (i / count) * Math.PI * 2, force = kind === 'spark' ? 0.9 + 0.5 * c() : 0.5;
        this.bits.push({ ...b, x: kind === 'spark' ? x : b.x, vx: b.vx + Math.cos(way) * force, vy: b.vy + Math.sin(way) * force * (kind === 'spark' ? 0.8 : 0.5), burst: true });
      }
    }
    this.gust *= 0.96 ** n;
    g.clearRect(0, 0, w, h);
    this.bits = this.bits.filter((b) => {
      const sway = Math.sin(this.time / 900 + b.phase);
      if (b.burst) { b.life -= 0.013 * n; b.vx *= 0.975 ** n; if (kind === 'spark') b.vy += 0.012 * n; }
      b.x += (b.vx * (1 + this.gust * 2.6) + sway * 0.13) * n;
      b.y += b.vy * (1 + this.gust * 0.7) * n;
      if (b.burst ? b.life <= 0 : false) return false;
      if (!b.burst) {
        // Out at one side, in again at the other.
        if (b.x < -6) b.x = w + 5; else if (b.x > w + 6) b.x = -5;
        if (b.y < -6) { b.y = h + 5; b.x = c() * w; } else if (b.y > h + 6) { b.y = -5; b.x = c() * w; }
      }
      // The words stand in the lower part: hardly anything passes behind them.
      const edge = clamp((b.y + 4) / 12) * clamp((h + 4 - b.y) / 12) * (1 - 0.72 * clamp((b.y / h - 0.56) / 0.12));
      const glimmer = kind === 'snow' || kind === 'petal' || kind === 'bubble' ? 1 : 0.55 + 0.45 * Math.sin(this.time / 340 + b.phase * 3);
      this.shape(g, b, alpha * edge * glimmer * (b.burst ? clamp(b.life * 1.6) : 1));
      return true;
    });
    g.globalAlpha = 1;
  }

  private shape(g: G, b: Bit, alpha: number): void {
    const round = (r: number) => { g.beginPath(); g.arc(b.x, b.y, r, 0, Math.PI * 2); };
    g.globalAlpha = clamp(alpha);
    if (this.air.kind === 'bubble') {
      g.strokeStyle = `rgb(${b.color})`;
      g.lineWidth = 0.9;
      round(b.r);
      g.stroke();
      g.fillStyle = 'rgb(255,255,255)';
      g.beginPath();
      g.arc(b.x - b.r * 0.35, b.y - b.r * 0.35, b.r * 0.24, 0, Math.PI * 2);
      g.fill();
      return;
    }
    g.fillStyle = `rgb(${b.color})`;
    if (this.air.kind === 'petal') {
      const turn = this.time / 700 + b.phase;
      g.save();
      g.translate(b.x, b.y);
      g.rotate(turn);
      g.scale(1, 0.42 + 0.3 * Math.sin(turn * 1.7));
      g.beginPath();
      g.arc(0, 0, b.r, 0, Math.PI * 2);
      g.fill();
      g.restore();
      return;
    }
    if (this.air.kind !== 'snow') {
      g.globalAlpha = clamp(alpha * 0.24);
      round(b.r * 2.8);
      g.fill();
      g.globalAlpha = clamp(alpha);
    }
    round(b.r);
    g.fill();
  }
}
