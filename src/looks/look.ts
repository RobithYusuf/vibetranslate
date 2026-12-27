import { bar, bird, clamp, css, dot, ease, lerp, mix, onBike, onBoard, onSurf, type G, type Pose, type Rgb } from './draw';
import { Coaster } from './coaster';
import { Dragon } from './dragon';
import { newest, type Act, type Bar, type World } from './frame';
import { Rocket } from './rocket';
import type { Tint } from './tint';
import { FALLS_MS, Tumble } from './tumble';
import { asksFor, held, stunt, STYLE_MS, turned, type Stunt, type Style, type Trick } from './tricks';

/** The looks of the voice popup (Settings › Appearance). 'wave' is the one it always had and is not in here
 *  (VoiceWave.tsx): the others draw the same bars and add something to them. */
export const LOOKS = ['wave', 'light', 'glide', 'surf', 'skate', 'motor', 'dragon', 'rocket', 'coaster'] as const;
export { FALLS_MS };
export { newest };
export type { Act };
export type Look = (typeof LOOKS)[number];
export type Added = Exclude<Look, 'wave'>;
export const isLook = (v: unknown): v is Look => (LOOKS as readonly unknown[]).includes(v);

/** So long the popup stays for the end of a look. The text stands in its field by then. */
export const LOOK_ENDS_MS = 1250;

const PITCH = 6; // a bar and the gap after it
const STEP_MS = 55; // a new bar this often, as in VoiceWave
/** Pixels in a sixtieth of a second: so fast the wave runs, and so fast somebody rides over it when it stands. */
const PACE = (PITCH / STEP_MS) * 16.7;
const TICK = 16.7;
const LEAST = 0.07;

interface Drop { x: number; y: number; vx: number; vy: number; r: number; color: string }
interface Paint { pass: number; at: number; was: Rgb; is: Rgb }

const BLUE: Rgb = [90, 169, 255];
const GOLD: Rgb = [255, 206, 104];
const DARK = { red: [255, 81, 71] as Rgb, green: [31, 199, 146] as Rgb, soft: '#8E8E95' };
const LIGHT = { red: [255, 59, 48] as Rgb, green: [4, 140, 100] as Rgb, soft: '#77777D' };

/** These bring a world of their own, and move in it by their own rules. */
const WORLDS = { dragon: Dragon, rocket: Rocket, coaster: Coaster };

/** How each of them rides: the distance between its wheels, what it does to the ground, how high above its
 *  feet it turns, and what it can do: on the wave, a little above it, and as high as it goes (the first of
 *  these is the end as well). */
interface Rider { base: number; floats?: true; trail?: 'spray' | 'dust'; middle: number; styles: Style[]; small: Trick[]; big: Trick[] }
type Rides = Exclude<Added, 'light' | keyof typeof WORLDS>;
const RIDER: Record<Rides, Rider> = {
  glide: { base: 9, floats: true, middle: 18, styles: ['lean', 'low'], small: ['roll'], big: ['flip'] },
  surf: { base: 17, floats: true, trail: 'spray', middle: 11, styles: ['low', 'wave', 'lean'], small: ['grab', 'spin'], big: ['flip', 'spin'] },
  skate: { base: 11, middle: 12.5, styles: ['lean', 'wave', 'low'], small: ['kick', 'grab', 'spin'], big: ['flip', 'spin'] },
  motor: { base: 16, trail: 'dust', middle: 10.5, styles: ['lean', 'wave'], small: ['grab', 'fly'], big: ['flip', 'fly'] },
};
/** Not at every word: this long between two of them, and before a mere style. */
const REST_MS = 2200;
const STYLE_REST_MS = 1500;

/** One popup with a look, from the first sound to the end. Told the sound and the act, it draws the next picture. */
export class LookRun {
  private readonly look: Added;
  private readonly small: boolean;
  private readonly tint: Tint | null;
  private readonly world: World | null;
  private readonly glow: Rgb;
  private readonly second: Rgb;
  private past: number[] = [];
  private count = 0; // of all bars there ever were: a bar keeps its number while it runs
  private time = 0;
  private pushed = 0;
  private shift = 0;
  private act: Act = 'waits';
  private since = 0;
  private room = 0.2;
  private sound = 0;
  private climbs = 0; // as loud as this syllable got so far
  private peak = 0; // the syllable that has just been said, in one picture only
  private usual = 0.55; // how loud they mostly are
  private best = 0;

  // The rider.
  private x = -1;
  private y = -1;
  private vy = 0;
  private ground = 0;
  private flew = 0;
  private crouch = 0.2;
  private sinks = 0; // how fast the crouch changes: the knees are springs
  private arms = 0;
  private air = 0;
  private angle = 0;
  private roll = 0;
  private stunt: Stunt | null = null;
  private low = 0; // the ground, without its every bump
  private style: { kind: Style; at: number } | null = null;
  private leans = 0;
  private lows = 0;
  private waves = 0;
  private did = 0; // tricks so far
  private didAt = 0;
  private didPass = -1;
  private beat = 0;
  private dir: 1 | -1 = 1;
  private face = 1;
  private pass = 0;
  private from = 0;
  private hopped = false;
  private landed = 0;
  private trail = 0;
  private drops: Drop[] = [];
  private gifts: { x: number; y: number; vx: number; vy: number; turn: number; life: number; paper: string; ribbon: string }[] = [];
  private paint = new Map<number, Paint>();
  private lights: { x: number; y: number; vx: number; vy: number; life: number; r: number }[] = [];
  // The bird with the light, while somebody speaks: where it is, how fast, and what it leaves behind.
  private at: [number, number] | null = null;
  private vx = 0;
  private lifts = 0; // how fast it rises
  private stroke = 0; // the wings, at a syllable
  private tail: { x: number; y: number; at: number }[] = [];
  private rings: { x: number; at: number; force: number }[] = [];
  private lit = new Map<number, number>(); // bars the light has touched go on shining for a while
  private came: [number, number] = [0, 0]; // where it was when the act changed
  private figure: { kind: 'loop' | 'dive' | 'roll'; at: number } | null = null;
  private alone = false;
  /** Nobody said anything: who rides, ready to fall. */
  tumble: Tumble | null = null;
  /** It waits on its wave until it is told where to fall. */
  holds = false;
  private outside = false;

  constructor(look: Added, small: boolean, tint: Tint | null = null) {
    this.look = look;
    this.small = small;
    this.tint = tint;
    this.world = look in WORLDS ? new WORLDS[look as keyof typeof WORLDS]() : null;
    this.glow = tint?.glow ?? GOLD;
    this.second = tint?.second ?? BLUE;
  }

  /** `sound`: 0 to 1 with the noise of the room; `ms`: since the last picture. */
  draw(g: G, w: number, h: number, act: Act, sound: number, ms: number, ink: Rgb): void {
    const dt = clamp(ms, 0, 50);
    this.time += dt;
    const usual = ink[0] > 128 ? DARK : LIGHT;
    // Small, the bars alone say that the microphone is on: those stay red.
    const color = this.tint ? { ...usual, red: this.small ? usual.red : this.tint.own, green: this.tint.own } : usual;
    if (act === 'falls' && this.act !== 'falls') this.tumble = this.letGo(g, w, h, ink, color);
    if (act !== this.act) {
      if (act === 'hears' && this.act !== 'hears') this.begin();
      if (act === 'done') {
        this.from = this.x;
        // One that has begun is the end: there is no time for a second.
        this.hopped = !!this.stunt;
      }
      if (this.at) this.came = this.at;
      this.act = act;
      this.since = this.time;
    }
    this.hear(sound, dt, Math.ceil(w / PITCH) + 3);
    const bars = this.bars(w);
    if (act === 'falls') {
      // It may fall further than the wave is high, where there is room for that.
      g.clearRect(0, 0, w, h * 4);
      const [y, reach] = this.look in WORLDS || this.look === 'light' ? [0.56, 0.62] : this.small ? [0.86, 0.32] : [0.735, 0.5];
      if (this.holds) this.since = this.time;
      this.tumble?.draw(g, h, bars, this.age, dt / TICK, { y: h * y, reach: h * reach, wide: this.small ? 2.4 : undefined }, ink, this.outside);
      return;
    }
    g.clearRect(0, 0, w, h);
    this.picture(g, w, h, bars, dt, ink, color);
  }

  /** `outside`: it is drawn in a window of its own from now on (services/fall.ts). */
  release(outside: boolean): void { this.holds = false; this.outside = outside; }
  get fallen(): boolean { return this.act === 'falls' && !this.holds && this.age > FALLS_MS; }

  private picture(g: G, w: number, h: number, bars: Bar[], dt: number, ink: Rgb, color: typeof DARK): void {
    if (this.look === 'light') this.withLight(g, w, h, bars, dt, ink, color);
    else if (this.world) {
      const { red, green, soft } = color, { act, busy, small, age, time, sound, peak, usual: mostly, second, glow, tint } = this;
      this.world.draw({ g, w, h, bars, dt, n: dt / TICK, act, busy, done: act === 'done', small, age, time, sound, peak, usual: mostly, ink, red, green, soft, glow, second, own: tint?.own ?? null, costume: tint?.costume, alone: this.alone });
    } else this.ride(g, w, h, bars, dt, ink, color, this.look as Rides);
    g.globalAlpha = 1;
  }

  /** Who rides, cut out of the picture as it was last, ready to fall. */
  private letGo(g: G, w: number, h: number, ink: Rgb, color: typeof DARK): Tumble {
    const scale = g.getTransform?.()?.a || 1, size = this.small ? 0.68 : 0.95 * clamp(h / 56, 0.66, 1);
    const sheet = typeof document === 'undefined' ? null : document.createElement('canvas');
    const on = sheet?.getContext('2d');
    if (sheet && on) {
      sheet.width = Math.ceil(w * scale);
      sheet.height = Math.ceil(h * scale);
      on.setTransform(scale, 0, 0, scale, 0, 0);
      this.alone = true;
      [this.drops, this.gifts, this.lights, this.tail, this.rings] = [[], [], [], [], []];
      // The one with the light without it: that has gone out.
      if (this.look === 'light') bird(on, this.at?.[0] ?? w / 2, this.at?.[1] ?? h / 2, h * (this.small ? 0.56 : 0.42), 0, 0.1, css(color.green));
      else this.picture(on, w, h, [], 0, ink, color);
      this.alone = false;
    }
    const middle = h * (this.small ? 0.86 : 0.735), wide = 46 * size;
    const parts = this.world?.parts(w, h, this.small) ?? (this.look === 'light'
      ? [{ x: this.at?.[0] ?? w / 2, y: this.at?.[1] ?? h / 2, w: Math.min(wide, h), h: Math.min(wide, h), late: 0 }]
      : [{ x: this.x, y: middle - Math.max(0, this.y) - 13 * size, w: wide, h: wide, late: 0 }]);
    const rope = parts.length > 4, first = parts.reduce((a, b) => (b.late < a.late ? b : a), parts[0]);
    const pieces = parts.map((p, i) => ({
      x: p.x - p.w / 2, y: p.y - p.h / 2, w: p.w, h: p.h, late: p.late,
      spin: rope ? 0 : (6.2 + i * 0.9) * (i % 2 ? -1 : 1) * (this.dir || 1), drift: rope ? 0 : (34 + i * 9) * (i % 2 ? -1 : 1) * (this.dir || 1),
    }));
    return new Tumble({ scale, pieces, at: [first.x, first.y], size }, sheet && on ? sheet : null);
  }

  private begin(): void {
    Object.assign(this, { past: [], drops: [], gifts: [], lights: [], x: -1, y: -1, vy: 0, dir: 1, face: 1, pass: 0, crouch: 0.2, sinks: 0, arms: 0, air: 0, angle: 0, stunt: null, style: null, leans: 0, lows: 0, waves: 0, did: 0, didAt: this.time - REST_MS + 700, didPass: -1, climbs: 0, peak: 0, usual: 0.55, best: 0, hopped: false, landed: 0, sound: 0, room: 0.2, tail: [], rings: [], figure: null });
    // Waiting for the microphone it is on its way already: it does not begin again.
    if (this.act !== 'waits') { this.at = null; this.world?.begin(); }
    this.lit.clear();
    this.paint.clear();
    this.pushed = this.time;
  }

  /** The voice without the room, as in VoiceWave, and how loud the syllable was that has just been said. */
  private hear(sound: number, dt: number, most: number): void {
    this.peak = 0;
    if (this.act !== 'hears') return;
    const was = this.sound;
    if (sound) this.room = Math.min(0.4, sound < this.room ? sound : this.room + (sound - this.room) * 0.0016 * (dt / TICK));
    const heard = clamp((sound - this.room - 0.04) / (1 - this.room)) ** 1.3;
    this.sound += (heard - was) * (1 - (1 - (heard > was ? 0.42 : 0.17)) ** (dt / TICK));
    if (this.sound >= was) this.climbs = Math.max(this.climbs, this.sound);
    else if (this.climbs) {
      // Going down: that was its loudest.
      if (this.climbs > 0.2) {
        this.peak = this.climbs;
        this.usual += (this.peak - this.usual) * 0.12;
        this.best = Math.max(this.best, this.peak);
      }
      this.climbs = 0;
    }
    for (; this.time - this.pushed >= STEP_MS; this.pushed += STEP_MS) {
      this.past.push(this.sound);
      this.count++;
    }
    if (this.past.length > most) this.past.splice(0, this.past.length - most);
    this.shift = (this.time - this.pushed) / STEP_MS;
  }

  private bars(w: number): Bar[] {
    const out: Bar[] = [];
    for (let i = 0; i * PITCH < w + PITCH * 2; i++) {
      const x = w - 3 - (i + this.shift - 1) * PITCH;
      if (x > w || x < -3) continue;
      out.push({ x, id: this.count - i, v: this.past[this.past.length - 1 - i] ?? 0, edge: this.small ? 1 : clamp(x / 56) });
    }
    return out;
  }

  private get age(): number { return this.time - this.since; }
  private get busy(): boolean { return this.act === 'works' || this.act === 'turns'; }

  /** The wave as it always was, and the logo that carries light over it. While somebody speaks it flies up and
   *  down the wave: every syllable is a stroke of its wings and a ring of light through the bars, a loud
   *  word a figure in the air. At work it takes the light through the wave, and at the end it comes down. */
  private withLight(g: G, w: number, h: number, bars: Bar[], dt: number, ink: Rgb, { red, green }: typeof DARK): void {
    const t = this.age, { small } = this;
    const done = this.act === 'done';
    const speaks = this.act === 'hears' || this.act === 'waits';
    const middle = h * (small ? 0.5 : 0.56);
    this.stroke *= 0.9 ** (dt / TICK);
    this.beat += (dt / 1000) * (speaks ? 8 + 9 * this.sound + 12 * this.stroke : 17);
    const wings = 0.2 * (Math.sin(this.beat) * 0.72 - 0.28);
    if (speaks) return this.carry(g, w, h, middle, bars, dt, small ? red : ink, green, wings);
    this.tail = [];
    if (small) {
      const k = ease(t / 280), [x, y] = this.came[0] ? this.came : [w / 2, h / 2];
      return bird(g, lerp(x, w / 2, k), lerp(y, h / 2 - 1, k), h * lerp(0.56, 0.92, k), done ? -Math.PI * 2 * turned(t / 620) : 0, done ? 0.12 * Math.sin(t / 95) * Math.exp(-t / 200) : wings, css(green));
    }
    // It sets out from where it is.
    const back = this.act === 'turns';
    const ahead = t + (this.came[0] ? 1500 * clamp((back ? 1.2 - this.came[0] / w : this.came[0] / w + 0.2) / 1.4) : 0);
    const q = (ahead % 1500) / 1500;
    const light = back ? 1.2 - q * 1.4 : q * 1.4 - 0.2;
    const flat = done ? ease((t - 120) / 260) : 0;
    const land = t - 640;
    const give = done && land > 0 ? Math.sin(land / 75) * Math.exp(-land / 170) * 5 : 0;
    const down = done ? Math.max(0, 1 - t / 260) : 1;
    for (const b of bars) {
      const near = this.busy ? Math.exp(-(((b.x / w - light) / 0.12) ** 2)) : 0;
      const v = b.v * down * 0.78;
      const y = middle + flat * (h * 0.36 + give * Math.exp(-(((b.x - w / 2) / 46) ** 2)));
      // Where it comes down, the light runs off to both sides.
      const ring = done && land > -60 ? Math.exp(-(((Math.abs(b.x - w / 2) - (land + 60) * 0.42) / 20) ** 2)) * Math.max(0, 1 - (land + 60) / 560) : 0;
      const color = mix(mix(ink, green, done ? flat : near * 0.85), this.glow, ring);
      bar(g, b.x, y - ring * 1.5, Math.max(LEAST, v + ring * 0.09) * h, b.edge * (this.busy ? 0.3 + 0.7 * near : lerp(0.3, 1, ease(t / 260))) * lerp(v < 0.04 ? 0.45 : 1, 1, ring), css(color));
    }
    if (this.busy) {
      this.motes(g, w, h, (this.at?.[0] ?? light * w), h * 0.5, dt, 1);
      this.at = [light * w, lerp(this.came[1] || h * 0.42, h * 0.42, ease(t / 300)) + Math.sin(this.time / 170) * 2];
      // Every other time a loop on the way.
      const u = Math.floor(ahead / 1500) % 2 ? 0 : clamp((q - 0.34) / 0.36);
      this.halo(g, ...this.at, h, h * 0.5, 0.42);
      this.loop(g, ...this.at, h, u, back ? -1 : 1, h * 0.56, back ? -0.12 : 0.12, wings, green);
    } else if (done) {
      const k = ease(t / 640);
      const [x, y] = this.at ?? [w + 16, h * 0.3];
      this.halo(g, lerp(x, w / 2, k), lerp(y, h * 0.45, k), h, h * 0.62, 0.42 * (1 - k) + (land > -60 ? 0.6 * Math.exp(-(land + 60) / 260) : 0));
      this.loop(
        g, lerp(x, w / 2, k), lerp(y, h * 0.45, k) - Math.sin(k * Math.PI) * h * 0.06 + give, h, clamp((t - 60) / 560), x > w / 2 ? -1 : 1,
        lerp(h * 0.5, h * 0.72, k), lerp(-0.16, 0, k), land > 0 ? -0.05 * Math.exp(-land / 200) * Math.cos(land / 70) : wings, green,
      );
    }
  }

  /** The flight over the wave while somebody speaks. */
  private carry(g: G, w: number, h: number, middle: number, bars: Bar[], dt: number, ink: Rgb, green: Rgb, wings: number): void {
    const { small, peak } = this, n = dt / TICK, wide = clamp(w / 428, 0.24, 1);
    const size = h * (small ? 0.56 : 0.5), edge = size * (small ? 0.5 : 0.72);
    let [x, y] = this.at ?? [w * 0.8, h * 0.3];
    if (!this.at) { this.dir = -1; this.face = -1; }

    // Every syllable throws it forward and up; in between it glides on, slower and slower, but never stands.
    if (peak) {
      const force = clamp(peak);
      this.vx += this.dir * (0.5 + 2.6 * force) * wide;
      this.lifts -= (0.35 + 1.1 * force) * (h / 56);
      this.stroke = Math.max(this.stroke, 0.4 + 0.6 * force);
      this.rings.push({ x, at: this.time, force });
      const asked = asksFor(peak, this.usual);
      if (asked && !this.figure && !small && this.time - this.didAt > REST_MS * 0.8) {
        this.figure = { kind: asked === 2 ? (['loop', 'dive'] as const)[this.did++ % 2] : 'roll', at: 0 };
        this.didAt = this.time;
      }
    }
    const glides = this.dir * (0.42 + 0.9 * this.sound) * wide;
    this.vx = glides + (this.vx - glides) * 0.93 ** n;
    x += this.vx * n;
    if (x < edge * 1.6 && this.dir < 0) this.dir = 1;
    else if (x > w - edge && this.dir > 0) this.dir = -1;
    x = clamp(x, edge, w - edge * 0.7);
    this.face += clamp(this.dir - this.face, -0.11 * n, 0.11 * n);

    // As high as the bars under it are tall, on a spring; when nobody speaks it rocks on the air.
    const top = Math.max(0, ...bars.filter((b) => Math.abs(b.x - x) < size * 0.6).map((b) => b.v)) * h * 0.36;
    const calm = 1 - clamp(this.sound * 3);
    const rest = clamp(middle - h * 0.08 - top, h * 0.27, h * 0.5) + Math.sin(this.time / 420) * h * 0.075 * calm;
    this.lifts += ((rest - y) * 0.035 - this.lifts * 0.17) * n;
    y = clamp(y + this.lifts * n, h * 0.25, h * 0.62);
    this.at = [x, y];

    // A figure moves the bird, not the place it comes back to.
    const f = this.figure, u = f ? clamp((f.at += dt) / 620) : 0;
    const round = f && u < 1 ? turned(u) * Math.PI * 2 : 0, close = f && u < 1 ? held(u) : 0;
    if (u === 1) this.figure = null;
    const way = this.dir;
    const px = x + (f?.kind === 'loop' ? way * Math.sin(round) * h * 0.16 : 0);
    const py = clamp(y + (f?.kind === 'loop' ? h * 0.1 * close - (1 - Math.cos(round)) * h * 0.1 : f?.kind === 'dive' ? Math.sin(u * Math.PI) * (h * 0.74 - y) : 0), size * 0.42, h - size * 0.42);

    // The light on the bars: where it is, where a ring runs, and where it has just been.
    this.rings = this.rings.filter((o) => this.time - o.at < 700);
    const breath = 0.3 + 0.14 * Math.sin(this.time / 520);
    for (const b of bars) {
      let ring = 0;
      for (const o of this.rings) {
        const ago = this.time - o.at;
        ring = Math.max(ring, Math.exp(-(((Math.abs(b.x - o.x) - ago * 0.3 * Math.sqrt(wide)) / 11) ** 2)) * (1 - ago / 700) * (0.45 + 0.55 * o.force));
      }
      const near = Math.exp(-(((b.x - px) / (size * 0.85)) ** 2)) * clamp(breath + this.sound * 1.5 + close);
      const lit = Math.max(near, ring, (this.lit.get(b.id) ?? 0) * 0.965 ** n);
      if (lit > 0.03) this.lit.set(b.id, lit); else this.lit.delete(b.id);
      const v = Math.max(LEAST, b.v * (small ? 0.8 : 0.78)) + ring * 0.13;
      bar(g, b.x, middle, v * h, b.edge * lerp(b.v < 0.04 && !small ? 0.45 : 1, 1, lit), css(mix(ink, this.glow, clamp(lit))), small ? 2.4 : undefined);
    }
    if (this.lit.size > 200) for (const id of this.lit.keys()) if (id < this.count - 120) this.lit.delete(id);

    // Behind it a ribbon of light, longer the faster it is.
    this.tail.push({ x: px, y: py, at: this.time });
    this.tail = this.tail.filter((p) => this.time - p.at < 520);
    this.ribbon(g, size * 0.13);
    this.halo(g, px, py, h, size, breath * 0.7 + 0.4 * this.sound + 0.25 * this.stroke);
    this.motes(g, w, h, px - way * size * 0.2, py + size * 0.16, dt, small ? 0.6 : 1);

    // Turning back it is seen from the front for a moment.
    const side = Math.sin((this.face * Math.PI) / 2);
    g.save();
    g.translate(px, py);
    g.scale((side < 0 ? -1 : 1) * Math.sqrt(0.08 + 0.92 * side * side), f?.kind === 'roll' && round ? (Math.abs(Math.cos(round)) < 0.16 ? 0.16 : Math.cos(round)) : 1);
    const nose = clamp(this.lifts * 0.16, -0.34, 0.3) + (f?.kind === 'dive' ? Math.cos(u * Math.PI) * 0.7 * close : 0);
    bird(g, 0, 0, size * (1 - 0.1 * close), nose - (f?.kind === 'loop' ? round : 0), wings * (0.8 + 1.9 * this.stroke) * (1 - 0.7 * close), css(green));
    g.restore();
  }

  /** The light around the bird, flatter near the edge of the popup: cut off there it would look like a mistake. */
  private halo(g: G, x: number, y: number, h: number, r: number, alpha: number): void {
    g.save();
    g.translate(x, y);
    g.scale(1.2, clamp(Math.min(y, h - y) / (r * 0.78), 0.4, 1));
    this.shine(g, 0, 0, r, alpha);
    g.restore();
  }

  /** One soft band along the way it came, `thick` at the bird and nothing at the end. */
  private ribbon(g: G, thick: number): void {
    const way = this.tail, last = way.length - 1;
    if (last < 3) return;
    const side = (k: 1 | -1) => way.map((p, i) => {
      const [a, b] = [way[Math.max(0, i - 2)], way[Math.min(last, i + 2)]];
      const [dx, dy] = [b.x - a.x, b.y - a.y], long = Math.hypot(dx, dy) || 1;
      const wide = thick * (i / last) ** 1.3 * clamp((last - i) / 4 + 0.1) * k;
      return [p.x - (dy / long) * wide, p.y + (dx / long) * wide];
    });
    const [first, head] = [way[0], way[last]];
    // Going round it may be where it began: a gradient needs two places.
    const c = g.createLinearGradient(first.x, first.y, head.x + (Math.hypot(head.x - first.x, head.y - first.y) < 1 ? 1 : 0), head.y);
    c.addColorStop(0, `rgba(${this.glow.join(',')},0)`);
    c.addColorStop(1, `rgba(${this.glow.join(',')},0.72)`);
    g.globalAlpha = 1;
    g.fillStyle = c;
    g.beginPath();
    [...side(1), ...side(-1).reverse()].forEach(([x, y], i) => (i ? g.lineTo(x, y) : g.moveTo(x, y)));
    g.closePath();
    g.fill();
  }

  private shine(g: G, x: number, y: number, r: number, alpha: number): void {
    const s = g.createRadialGradient(x, y, 0, x, y, Math.max(1, r));
    s.addColorStop(0, `rgba(${this.glow.join(',')},${clamp(alpha)})`);
    s.addColorStop(0.45, `rgba(${this.glow.join(',')},${clamp(alpha * 0.32)})`);
    s.addColorStop(1, `rgba(${this.glow.join(',')},0)`);
    g.globalAlpha = 1;
    g.fillStyle = s;
    g.beginPath();
    g.arc(x, y, Math.max(1, r), 0, Math.PI * 2);
    g.fill();
  }

  /** Sparks of light: a few all the time, a handful at a loud word. They float off with the wave and go out. */
  private motes(g: G, w: number, h: number, x: number, y: number, dt: number, size: number): void {
    const n = dt / TICK;
    this.trail += dt * (this.act === 'hears' ? 0.35 + 1.5 * this.sound : 1);
    const now = Math.min(3, Math.floor(this.trail / 46)) + (this.peak > 0.5 ? Math.round(3 + this.peak * 7) : 0);
    this.trail %= 46;
    for (let i = 0; i < now && this.lights.length < 70; i++) {
      const burst = i > 1 ? 1.7 : 1;
      this.lights.push({ x: x + (Math.random() - 0.5) * h * 0.24, y: y + (Math.random() - 0.5) * h * 0.14, vx: -0.35 - Math.random() * 0.9 * burst, vy: (Math.random() - 0.62) * 0.9 * burst, life: 1, r: (0.7 + Math.random() * 1.2) * size });
    }
    this.lights = this.lights.filter((p) => {
      p.life -= 0.0125 * n;
      p.vy += 0.008 * n;
      p.x += p.vx * n;
      p.y += (p.vy + Math.sin((this.time + p.r * 900) / 260) * 0.12) * n;
      if (p.life <= 0 || p.x < -4 || p.x > w + 4 || p.y > h + 4) return false;
      const on = clamp(p.life * 1.5) * (0.7 + 0.3 * Math.sin(this.time / 85 + p.r * 40));
      this.shine(g, p.x, p.y, p.r * 3.6, on * 0.42);
      g.globalAlpha = clamp(on);
      g.fillStyle = 'rgb(255,244,208)';
      dot(g, p.x, p.y, p.r * 0.62);
      return true;
    });
    g.globalAlpha = 1;
  }

  /** The bird somewhere on a loop (`u`, 0 to 1) that begins and ends where it flies. */
  private loop(g: G, x: number, y: number, h: number, u: number, dir: 1 | -1, size: number, tilt: number, wings: number, color: Rgb): void {
    const round = turned(u) * Math.PI * 2;
    const [r, low] = [h * 0.13, h * 0.1 * held(u)];
    bird(g, x + dir * Math.sin(round) * r, y + low - (1 - Math.cos(round)) * r, size * (1 - 0.12 * held(u)), tilt - dir * round, wings * (1 - 0.8 * held(u)), css(color));
  }

  /** The bars are the ground, a hill around each of them: up and over it, off its top, and down again. */
  private ride(g: G, w: number, h: number, bars: Bar[], dt: number, ink: Rgb, { red, green, soft }: typeof DARK, look: Rides): void {
    const { small, busy, age: t } = this;
    const { base, floats, trail, styles, small: light, big } = RIDER[look];
    const n = dt / TICK;
    const done = this.act === 'done';
    const size = small ? 0.68 : 0.95 * clamp(h / 56, 0.66, 1);
    const highest = h * (small ? 0.32 : 0.5);
    const middle = h * (small ? 0.86 : 0.735);
    const down = done ? Math.max(0, 1 - t / 300) : 1;
    const color = mix(red, green, busy ? (this.act === 'works' ? ease(t / 300) : 1) : done ? 1 : 0);
    if (this.x < 0 && !busy) this.x = w * (small ? 0.45 : 0.4);

    // At work the wave stands still. In the small one the ground goes on moving instead: there is no way to ride.
    if (small && busy) {
      this.x += (w / 2 - this.x) * 0.08 * n;
      this.dir = this.act === 'turns' ? -1 : 1;
      for (const b of bars) b.v = 0.12 + 0.62 * Math.max(0, Math.sin((b.x + this.dir * this.time * 0.075) / 8.5));
    } else if (busy) this.cross(w, bars, n, ink, green);
    else if (done) {
      this.x = lerp(clamp(this.from, -20, w + 20), w / 2, ease(t / 760));
      this.dir = this.from > w / 2 + 4 ? -1 : 1;
    }
    this.face += clamp(this.dir - this.face, -0.16 * n, 0.16 * n);

    const tall = (b: Bar) => Math.max(3, Math.max(LEAST, b.v * down) * highest);
    const hill = small ? 7 : 9.5;
    const ground = (x: number) => bars.reduce((top, b) => {
      const d = Math.abs(b.x + 1.5 - x);
      return d < hill * 3.2 ? Math.max(top, tall(b) / 2 - (d / hill) ** 2 * 3.1) : top;
    }, 1.6);

    const here = ground(this.x);
    if (this.y < 0) this.y = this.ground = this.low = here;
    const wheels = (small ? 8 : base) * size;
    const slope = clamp((ground(this.x + wheels * 0.6) - ground(this.x - wheels * 0.6)) / (wheels * 1.2), -0.75, 0.75);
    const rise = clamp((here - this.ground) / Math.max(0.4, n), -3 * size, 2.6 * size);
    this.ground = here;
    this.low += (here - this.low) * Math.min(1, 0.16 * n);
    const falls = (floats ? 0.13 : 0.21) * size;
    let impact = 0;
    const s = this.stunt;
    const u = s ? clamp(s.at / s.long) : 0;
    if (s && (s.at += dt) >= 0) {
      // Up and down again along one curve, onto the ground as it is by then.
      const now = clamp(s.at / s.long);
      if (s.at - dt < 0) s.from = this.y;
      this.y = Math.max(here, lerp(s.from, this.low, now) + 4 * s.high * now * (1 - now));
      this.vy = 0;
      this.flew = s.at;
      if (now === 1) {
        impact = Math.max(1.7 * size, (6.5 * s.high * TICK) / s.long);
        this.y = here;
        this.flew = 0;
        this.stunt = null;
        this.didAt = this.time;
      }
    } else {
      // No faster up than ends below the edge of the popup.
      this.vy = Math.min(this.vy, Math.sqrt(2 * falls * Math.max(0, middle - 27 * size - this.y))) - falls * n;
      const next = this.y + this.vy * n;
      if (next <= here) {
        impact = Math.max(0, rise - this.vy);
        this.y = here;
        this.vy = rise > 0 ? rise * 0.92 : Math.max(rise, -1.2);
        this.flew = 0;
      } else {
        this.y = next;
        this.flew += dt;
      }
    }

    // As loud as the word, so high the jump: hardly any at an ordinary one. Now and then, once on the way
    // over the standing wave, and at the end, something more: a style on the wave, a small trick, or a big one.
    const { peak } = this;
    if (!this.stunt && this.y - here < 1.2) {
      const rested = this.time - this.didAt;
      const last = done && !this.hopped && t > 80;
      const passes = busy && !small && this.didPass !== this.pass && this.x > 50 && this.x < w - 50 && (this.x - w * 0.5) * this.dir > -w * 0.16;
      const asked = last || passes ? (this.best > 0.63 ? 2 : 1) : peak ? asksFor(peak, this.usual) : 0;
      if (last || passes || (peak && asked && rested > REST_MS)) {
        const flat = (k: Trick) => !small || k === 'kick' || k === 'spin' || k === 'roll';
        const kinds = (asked === 2 ? big : light).filter(flat);
        const kind = (last ? kinds[0] : kinds[this.did++ % kinds.length]) ?? 'spin';
        this.stunt = stunt(kind, clamp(middle - this.low - 27 * size - 1, small ? 3 : 5, 17 * size) * (look === 'glide' ? 0.45 : 1), last || passes ? 1 : clamp((peak - 0.45) / 0.45));
        this.didPass = this.pass;
        this.style = null;
        if (last) this.hopped = true;
      } else if (peak && !asked && !this.style && rested > STYLE_REST_MS) {
        this.style = { kind: styles[this.did++ % styles.length], at: 0 };
      } else if (peak > 0.42 && !this.style) {
        this.vy = (0.8 + 2 * peak * peak) * size * (floats ? 0.86 : 1);
        this.sinks += 0.14 * peak;
      }
    }
    if (this.style && ((this.style.at += dt) > STYLE_MS || done)) {
      this.style = null;
      this.didAt = this.time;
    }
    // Into it and out of it again, never at once.
    const towards = (v: number, kind: Style) => v + ((this.style?.kind === kind && this.style.at < STYLE_MS * 0.72 ? 1 : 0) - v) * (1 - 0.86 ** n);
    this.leans = towards(this.leans, 'lean');
    this.lows = towards(this.lows, 'low');
    this.waves = towards(this.waves, 'wave');
    const ready = !!this.stunt && this.stunt.at < 0;
    const flies = this.flew > 70;
    const tucked = s && s.at >= 0 ? held(u) : 0;
    this.air += ((flies ? 1 : 0) - this.air) * Math.min(1, 0.2 * n);
    // Knees and arms: they go past where they are to be, and come back.
    if (impact > 1.1 * size) this.sinks += Math.min(0.24, (impact * 0.075) / size);
    const bent = ready ? 1 : tucked > 0.02 ? lerp(0.12, 0.95, tucked) : flies ? 0.18 : Math.max(this.lows, 0.24 + Math.min(0.5, Math.abs(slope) * 0.7)) - 0.14 * Math.max(this.waves, this.leans);
    const lift = ready ? -3 : s && u > 0 && u < 0.22 ? 3 : clamp(this.sinks * 26, -2.6, 3.2);
    for (let left = n; left > 0; left--) {
      const part = Math.min(1, left);
      this.sinks += ((bent - this.crouch) * 0.1 - this.sinks * 0.36) * part;
      this.crouch = clamp(this.crouch + this.sinks * part, 0, 1.05);
      this.arms += (lift - this.arms) * 0.24 * part;
    }
    const lean = s && s.at >= 0 ? 0 : flies ? clamp((this.vy * -0.07) / size, -0.22, 0.3) - (look === 'motor' ? 0.12 : 0) : -Math.atan(slope) * this.dir;
    this.angle += (lean - this.angle) * Math.min(1, (flies ? 0.09 : 0.34) * n);
    this.roll += (PACE / (look === 'motor' ? 3.6 : 1.6)) * n;
    this.beat += (dt / 1000) * (flies ? 20 : 9);

    // What flies up where it lands, and behind it.
    const spray = css(trail === 'spray' ? mix(this.second, ink, 0.25) : ink);
    if (impact > 1.5 * size) this.throwUp(small ? 3 : Math.min(9, 3 + Math.round(impact * 1.6)), this.x, middle - here, small ? 0.5 : 0.55 + impact * 0.17, small && !trail ? css(color) : spray, size);
    if (trail && !flies && !done && !small && (this.trail += dt) > (trail === 'spray' ? 26 : 60)) {
      this.trail = 0;
      this.throwUp(trail === 'spray' ? 2 : 1, this.x - this.dir * (trail === 'spray' ? 14 : 10) * size, middle - here, trail === 'spray' ? 0.9 : 0.6, spray, size);
    }
    if (done && !this.landed && t > 300 && impact > 1.2 * size) this.landed = this.time;

    if (look === 'surf' && !this.alone) this.water(g, w, middle, ground);
    for (const b of bars) this.oneBar(g, b, w, middle, tall(b), ink, red, green);
    this.fall(g, w, middle, ground, n);
    this.presents(g, middle, ground, n);

    const cheer = done ? ease((t - 880) / 230) : 0;
    const now = s && s.at >= 0 ? clamp(s.at / s.long) : 0;
    const [round, close] = s && now < 1 ? [turned(now) * Math.PI * 2, held(now)] : [0, 0];
    const kind = s?.kind;
    const pose: Pose = {
      crouch: this.crouch * (1 - cheer * 0.75), air: this.air * (1 - close * 0.6), cheer, roll: this.roll, flip: kind === 'kick' ? round : 0,
      tuck: kind === 'flip' ? close : kind === 'spin' ? close * 0.55 : 0, grab: kind === 'grab' ? close : this.lows, wave: this.waves, stretch: kind === 'fly' ? close : 0,
      arms: this.arms * (1 - cheer), sway: this.time / 260,
      // On its back at the top of a loop the bird holds its wings still.
      beat: (Math.sin(this.beat) * 0.72 - 0.28) * 0.36 * (0.45 + 0.75 * this.air) * (1 - 0.8 * close), ink: css(ink), soft, color: css(color), costume: this.tint?.costume,
    };
    // At the top of a trick something falls out of the sack, or goes off.
    if (s && s.at >= 0 && s.at - dt < s.long * 0.42 && s.at >= s.long * 0.42) this.surprise(middle - this.y - 12 * size, size);
    g.save();
    g.globalAlpha = 1;
    g.translate(this.x, middle - this.y);
    // Turning round it is seen from the front for a moment: narrow, but never as thin as paper.
    const side = Math.sin((this.face * Math.PI) / 2) * (kind === 'spin' ? Math.cos(round) : 1);
    g.scale(size * Math.sqrt(0.09 + 0.91 * side * side) * (side < 0 || (!side && this.dir < 0) ? -1 : 1), size);
    if (kind === 'flip' || kind === 'grab' || kind === 'roll') {
      const at = -RIDER[look].middle * (look === 'glide' ? (kind === 'flip' ? 1 : 0.62) : 1 - 0.22 * close);
      g.translate(0, at);
      if (kind === 'roll') g.scale(1, Math.abs(Math.cos(round)) < 0.14 ? 0.14 : Math.cos(round));
      else g.rotate(kind === 'flip' ? -round : (look === 'motor' ? 0.62 : -0.5) * close);
      g.translate(0, -at);
    }
    // The bike on its back wheel, once more.
    const wheel = look === 'motor' && done ? 0.42 * Math.sin(clamp((t - 800) / 450) * Math.PI) : 0;
    if (wheel) { g.translate(-8, 0); g.rotate(-wheel); g.translate(8, 0); }
    g.rotate(this.angle);
    if (this.leans > 0.01) {
      // Up on what is behind: the back wheels, the tail of the board.
      const [at, far] = look === 'motor' ? [-8, 0.42] : look === 'surf' ? [-11, 0.24] : look === 'glide' ? [0, 0.4] : [-5.4, 0.3];
      g.translate(at, 0);
      g.rotate(-this.leans * far * (1 + 0.12 * Math.sin(this.time / 90)));
      g.translate(-at, 0);
    }
    if (look === 'glide' && this.lows > 0.01) g.rotate(this.lows * 0.38);
    if (look === 'motor') onBike(g, pose);
    else if (look === 'glide') bird(g, 0, -11 - this.air * 1.5, 25, 0, pose.beat, pose.color);
    else if (look === 'surf') onSurf(g, pose);
    else onBoard(g, pose);
    g.restore();
  }

  /** Across the standing wave, to the right while the words are written and back while they are
   *  translated. Then every bar that was passed turns over into the next colour. */
  private cross(w: number, bars: Bar[], n: number, ink: Rgb, green: Rgb): void {
    const dir = this.act === 'turns' ? -1 : 1;
    if (this.dir !== dir) { this.dir = dir; this.pass++; }
    this.x += dir * PACE * 1.35 * n * Math.abs(this.face);
    if (this.x > w + 20 || this.x < -20) {
      this.x = this.x > 0 ? -20 : w + 20;
      this.y = -1;
      this.stunt = null;
      this.pass++;
    }
    if (this.act !== 'turns') return;
    for (const b of bars) {
      const p = this.paint.get(b.id);
      if (Math.abs(b.x - this.x) < PACE * 2.2 * Math.max(1, n) && p?.pass !== this.pass) {
        this.paint.set(b.id, { pass: this.pass, at: this.time, was: p?.is ?? ink, is: p?.is === green ? this.second : green });
      }
    }
  }

  private oneBar(g: G, b: Bar, w: number, y: number, tall: number, ink: Rgb, red: Rgb, green: Rgb): void {
    const { small, busy, age: t } = this;
    if (small) return bar(g, b.x, y, tall, this.act === 'done' ? 0.45 : 1, css(this.act === 'hears' ? red : this.act === 'waits' ? ink : green), 2.4);
    const quiet = b.edge * (b.v < 0.04 ? 0.45 : 1);
    const ends = clamp(b.x / 50) * clamp((w - b.x) / 50);
    const p = this.paint.get(b.id);
    if (busy) {
      const turn = p ? clamp((this.time - p.at) / 240) : 0;
      const lit = Math.exp(-(((b.x - this.x) / (w * 0.1)) ** 2));
      const alpha = lerp(quiet, ends * (b.v < 0.04 ? 0.5 : 1), ease(t / 300)) * (p ? 0.92 : 0.34 + 0.66 * lit);
      return bar(g, b.x, y, tall * Math.max(0.1, Math.abs(Math.cos(turn * Math.PI))), alpha, css(p ? (turn > 0.5 ? p.is : p.was) : ink));
    }
    if (this.act === 'done') {
      // Where it lands for the last time a small wave runs off to both sides.
      const ago = this.time - this.landed;
      const ring = this.landed ? Math.exp(-(((Math.abs(b.x - this.x) - ago * 0.22) / 12) ** 2)) * Math.max(0, 1 - ago / 500) * 5 : 0;
      return bar(g, b.x, y - ring * 0.6, tall + ring, ends * 0.75, css(mix(p?.is ?? ink, green, ease(t / 300))));
    }
    bar(g, b.x, y, tall, quiet, css(this.tint ? mix(ink, this.tint.own, newest(b.x / w)) : ink));
  }

  /** The surfer's ground is water: it stands as high as the voice, with the bars in it. */
  private water(g: G, w: number, middle: number, ground: (x: number) => number): void {
    const step = 4;
    const top: number[] = [];
    for (let x = -step; x <= w + step * 2; x += step) top.push(ground(x));
    const smooth = top.map((v, i) => ((top[i - 1] ?? v) + 2 * v + (top[i + 1] ?? v)) / 4);
    const fade = (alpha: number) => {
      const c = g.createLinearGradient(0, 0, w, 0);
      const at = (a: number) => `rgba(${this.second.join(',')},${a})`;
      c.addColorStop(0, at(0));
      c.addColorStop(0.16, at(alpha));
      c.addColorStop(this.act === 'hears' ? 1 : 0.86, at(alpha));
      if (this.act !== 'hears') c.addColorStop(1, at(0));
      return c;
    };
    const swell = (x: number) => Math.sin(x / 15 + this.time / 210) * 0.8;
    g.globalAlpha = 1;
    g.beginPath();
    smooth.forEach((v, i) => { const x = (i - 1) * step; if (i) g.lineTo(x, middle - v - swell(x)); else g.moveTo(x, middle - v - swell(x)); });
    g.strokeStyle = fade(0.95);
    g.lineWidth = this.small ? 1.2 : 1.6;
    g.lineJoin = 'round';
    g.stroke();
    for (let i = smooth.length - 1; i >= 0; i--) g.lineTo((i - 1) * step, middle + smooth[i] * 0.55 + 2);
    g.closePath();
    g.fillStyle = fade(0.24);
    g.fill();
  }

  private throwUp(count: number, x: number, y: number, force: number, color: string, size: number): void {
    for (let i = 0; i < count && this.drops.length < 60; i++) {
      this.drops.push({
        x: x + (Math.random() - 0.5) * 6 * size, y, color,
        vx: -this.dir * (0.3 + Math.random() * 1.1) * force * (i % 3 ? 1 : -0.7),
        vy: (0.6 + Math.random() * 1.5) * force,
        r: (0.7 + Math.random() * 0.8) * (this.small ? 0.7 : 1),
      });
    }
  }

  /** Presents at Christmas, fireworks at New Year, a little of the theme's colour otherwise. */
  private surprise(y: number, size: number): void {
    const what = this.tint?.costume;
    if (!what) return;
    if (what === 'santa') {
      const [paper, ribbon] = this.did % 2 ? ['#2FA46A', '#FFD166'] : ['#E5383B', '#FFFFFF'];
      this.gifts.push({ x: this.x - this.dir * 6 * size, y, vx: -this.dir * 0.35, vy: -1.1, turn: 0, life: 1, paper, ribbon });
      return;
    }
    const colors = what === 'party' ? ['#FFD166', '#C4A0FF', '#FF96BE', '#8CCEFF'] : [css(this.glow), css(this.second)];
    const count = what === 'party' ? 18 : 7;
    for (let i = 0; i < count && this.drops.length < 60; i++) {
      const way = (i / count) * Math.PI * 2, force = (what === 'party' ? 1.5 : 0.9) * (0.7 + Math.random() * 0.5);
      this.drops.push({ x: this.x, y, vx: Math.cos(way) * force, vy: -Math.sin(way) * force, r: 0.7 + Math.random() * 0.6, color: colors[i % colors.length] });
    }
  }

  private presents(g: G, middle: number, ground: (x: number) => number, n: number): void {
    this.gifts = this.gifts.filter((p) => {
      p.vy += 0.075 * n;
      p.x += p.vx * n - (this.act === 'hears' && p.life < 1 ? PACE * n : 0);
      p.y += p.vy * n;
      p.turn += p.vx * 0.12 * n;
      const floor = middle - ground(p.x) - 2.6;
      if (p.y > floor) {
        // It lands, hops once, and goes away with the wave.
        p.y = floor;
        p.vy = p.life === 1 ? -0.8 : 0;
        p.vx = 0;
        p.turn = 0;
        p.life -= 0.012 * n;
      }
      if (p.life <= 0 || p.x < -8) return false;
      g.save();
      g.globalAlpha = clamp(p.life * 2);
      g.translate(p.x, p.y);
      g.rotate(p.turn);
      g.fillStyle = p.paper;
      g.fillRect(-2.7, -2.4, 5.4, 5);
      g.fillStyle = p.ribbon;
      g.fillRect(-0.55, -2.4, 1.1, 5);
      g.fillRect(-2.7, -0.6, 5.4, 1);
      dot(g, -1.1, -3, 0.9);
      dot(g, 1.1, -3, 0.9);
      g.restore();
      return true;
    });
    g.globalAlpha = 1;
  }

  private fall(g: G, w: number, middle: number, ground: (x: number) => number, n: number): void {
    g.globalAlpha = 0.85;
    this.drops = this.drops.filter((p) => {
      p.x += (p.vx - (this.act === 'hears' ? PACE * 0.55 : 0)) * n;
      p.vy -= 0.11 * n;
      p.y -= p.vy * n;
      if ((p.vy < 0 && p.y > middle - ground(p.x)) || p.x < -5 || p.x > w + 5) return false;
      g.fillStyle = p.color;
      dot(g, p.x, p.y, p.r);
      return true;
    });
  }
}
