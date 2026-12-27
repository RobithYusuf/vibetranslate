import { bar, clamp, css, ease, lerp, mix, type Costume, type G, type Rgb } from './draw';

/** What the popup is at: nothing yet, listening, writing the words down, translating them, done, or nobody said anything. */
export type Act = 'waits' | 'hears' | 'works' | 'turns' | 'done' | 'falls';

/** One bar of the wave. It keeps its number while it runs to the left. */
export interface Bar { x: number; id: number; v: number; edge: number }

/** Everything a look is told for one picture. */
export interface Frame {
  g: G;
  w: number;
  h: number;
  bars: Bar[];
  dt: number;
  /** `dt` in sixtieths of a second. */
  n: number;
  act: Act;
  busy: boolean;
  done: boolean;
  small: boolean;
  /** Since the act began, and altogether. */
  age: number;
  time: number;
  /** The voice, 0 to 1; how loud the syllable was that has just ended, in one picture only; and how loud they mostly are. */
  sound: number;
  peak: number;
  usual: number;
  ink: Rgb;
  /** Of what listens: red. Of what is done: green, or the theme's own. */
  red: Rgb;
  green: Rgb;
  soft: string;
  glow: Rgb;
  second: Rgb;
  own: Rgb | null;
  costume?: Costume;
  /** Only who rides, without the world around: it is cut out, to fall (tumble.ts). */
  alone?: boolean;
}

/** A look with a world of its own. `begin` is called before each dictation, not between waiting and listening. */
export interface World {
  begin(): void;
  draw(f: Frame): void;
  /** Where it is, in parts that fall one after the other: the middle, how wide and high, and how much later. */
  parts(w: number, h: number, small: boolean): { x: number; y: number; w: number; h: number; late: number }[];
}

/** How much of the theme's colour a bar has: the newest nearly all of it, half a popup later none. */
export const newest = (at: number): number => 0.85 * clamp((at - 0.45) / 0.55) ** 1.4;

/** The colour of who moves over the wave: that of the recording while it listens, then that of what is done. */
export const colorOf = (f: Frame): Rgb => mix(f.red, f.green, f.busy ? (f.act === 'works' ? ease(f.age / 300) : 1) : f.done ? 1 : 0);

/** The wave around somebody who gives light: what has been lit goes on shining for a while. */
export class LitWave {
  private readonly lit = new Map<number, number>();
  clear(): void { this.lit.clear(); }

  /** `light`: how bright it is at a place. In the end the bars lie down on `floor`, and `ring` runs through them. */
  draw(f: Frame, middle: number, reach: number, floor: number, light: (x: number) => number, ring: (x: number) => number = () => 0): void {
    const { g, w, h, n, small, busy, done, age: t, ink } = f;
    const flat = done ? ease((t - 60) / 260) : 0, down = done ? Math.max(0, 1 - t / 280) : 1;
    for (const b of f.bars) {
      const near = clamp(light(b.x + 1.5));
      const on = Math.max(near, (this.lit.get(b.id) ?? 0) * 0.965 ** n);
      if (on > 0.03) this.lit.set(b.id, on); else this.lit.delete(b.id);
      const late = done ? clamp(ring(b.x + 1.5)) : 0;
      const usual = small && !busy && !done ? f.red : f.own && !busy ? mix(ink, f.own, newest(b.x / w)) : ink;
      const color = mix(mix(usual, busy || done ? f.green : f.glow, done ? flat : on * 0.92), f.glow, late);
      const quiet = b.v * down < 0.04 && !small ? 0.45 : 1;
      const alpha = b.edge * (busy ? lerp(0.32, 1, on) : done ? lerp(0.32, 1, ease(t / 260)) : 1) * lerp(quiet, 1, Math.max(on, late));
      bar(g, b.x, lerp(middle, floor, flat) - late * 1.6, Math.max(small ? 0.09 : 0.07, b.v * down * reach + late * 0.08) * h, alpha, css(color), small ? 2.4 : undefined);
    }
    if (this.lit.size > 220) this.lit.clear();
    g.globalAlpha = 1;
  }
}

/** A soft light around a place. */
export function shine(g: G, color: Rgb, x: number, y: number, r: number, alpha: number): void {
  const c = color.map(Math.round).join(','), s = g.createRadialGradient(x, y, 0, x, y, Math.max(1, r));
  s.addColorStop(0, `rgba(${c},${clamp(alpha)})`);
  s.addColorStop(0.45, `rgba(${c},${clamp(alpha * 0.32)})`);
  s.addColorStop(1, `rgba(${c},0)`);
  g.globalAlpha = 1;
  g.fillStyle = s;
  g.beginPath();
  g.arc(x, y, Math.max(1, r), 0, Math.PI * 2);
  g.fill();
}

/** The room a flight has. `high`: how far it goes up and down around `mid`; `long`: from one hill to the next. */
export interface Room { w: number; edge: number; mid: number; high: number; long: number; loop: number }

/** A way through the air without a corner in it: up and down, round at both ends, and round and round when asked. */
export class Flight {
  x: number;
  y = 0;
  angle = 0;
  dir: 1 | -1 = 1;
  private phase = 0;
  private arc: { x: number; y: number; r: number; at: number; total: number; side: 1 | -1 } | null = null;
  constructor(x: number) { this.x = x; }

  /** On the way up it is in front of the wave, on the way down behind it. */
  get front(): boolean { return this.arc ? true : Math.cos(this.phase) < 0; }
  /** How far behind it, 0 to 1. */
  get depth(): number { return this.arc ? 0 : clamp(Math.cos(this.phase)); }
  /** Which way it will look when the turn is over. */
  get facing(): 1 | -1 { return this.arc && this.arc.total < 4 ? (this.dir > 0 ? -1 : 1) : this.dir; }

  /** On by `far` pixels. With `wish` it loops at the next top or bottom; says so when it begins. */
  step(far: number, room: Room, wish = false): boolean {
    const { arc } = this;
    if (arc) {
      arc.at = Math.min(arc.total, arc.at + far / arc.r);
      this.x = arc.x + this.dir * arc.r * Math.sin(arc.at);
      this.y = arc.y + arc.side * arc.r * (1 - Math.cos(arc.at));
      this.angle = Math.atan2(arc.side * Math.sin(arc.at), this.dir * Math.cos(arc.at));
      if (arc.at === arc.total) {
        if (arc.total < 4) {
          this.dir = this.dir > 0 ? -1 : 1;
          this.phase = (arc.side * Math.PI) / 2;
        }
        this.phase += 1e-3;
        this.arc = null;
      }
      return false;
    }
    const k = (2 * Math.PI) / room.long, was = Math.cos(this.phase);
    const on = far / Math.hypot(1, room.high * k * was);
    this.x += this.dir * on;
    this.phase += k * on;
    const is = Math.cos(this.phase);
    this.y = room.mid + room.high * Math.sin(this.phase);
    this.angle = Math.atan2(room.high * k * is, this.dir);
    if (was * is > 0) return false;
    // At a top or a bottom it flies level: from here an arc goes on without a corner.
    const side = Math.sin(this.phase) < 0 ? 1 : -1;
    this.phase = (-side * Math.PI) / 2 + 1e-3;
    this.y = room.mid - side * room.high;
    const left = this.dir > 0 ? room.w - room.edge - this.x : this.x - room.edge;
    if (left < room.long / 2 + room.high) this.arc = { x: this.x, y: this.y, r: room.high, at: 0, total: Math.PI, side };
    else if (wish) this.arc = { x: this.x, y: this.y, r: room.loop, at: 0, total: Math.PI * 2, side };
    return !!this.arc && this.arc.total > 4;
  }
}
