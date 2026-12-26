import { bar, bird, clamp, css, dot, ease, lerp, mix, onBike, onBoard, onSurf, type G, type Pose, type Rgb } from './draw';

/** The looks of the voice popup (Settings › Appearance). 'wave' is the one it always had and is not in here
 *  (VoiceWave.tsx): the others draw the same bars and add something to them. */
export const LOOKS = ['wave', 'light', 'glide', 'surf', 'skate', 'motor'] as const;
export type Look = (typeof LOOKS)[number];
export type Added = Exclude<Look, 'wave'>;
export const isLook = (v: unknown): v is Look => (LOOKS as readonly unknown[]).includes(v);

/** What the popup is at: nothing yet, listening, writing the words down, translating them, or done. */
export type Act = 'waits' | 'hears' | 'works' | 'turns' | 'done';
/** So long the popup stays for the end of a look. The text stands in its field by then. */
export const LOOK_ENDS_MS = 1050;

const PITCH = 6; // a bar and the gap after it
const STEP_MS = 55; // a new bar this often, as in VoiceWave
/** Pixels in a sixtieth of a second: so fast the wave runs, and so fast somebody rides over it when it stands. */
const PACE = (PITCH / STEP_MS) * 16.7;
const TICK = 16.7;
const LEAST = 0.07;

interface Bar { x: number; id: number; v: number; edge: number }
interface Drop { x: number; y: number; vx: number; vy: number; r: number; color: string }
interface Paint { pass: number; at: number; was: Rgb; is: Rgb }

const BLUE: Rgb = [90, 169, 255];
const DARK = { red: [255, 81, 71] as Rgb, green: [31, 199, 146] as Rgb, soft: '#8E8E95' };
const LIGHT = { red: [255, 59, 48] as Rgb, green: [4, 140, 100] as Rgb, soft: '#77777D' };

/** How each of them rides: the distance between its wheels, and what it does to the ground. */
const RIDER: Record<Exclude<Added, 'light'>, { base: number; floats?: true; trail?: 'spray' | 'dust' }> = {
  glide: { base: 9, floats: true },
  surf: { base: 17, floats: true, trail: 'spray' },
  skate: { base: 11 },
  motor: { base: 16, trail: 'dust' },
};

/** One popup with a look, from the first sound to the end. Told the sound and the act, it draws the next picture. */
export class LookRun {
  private readonly look: Added;
  private readonly small: boolean;
  private past: number[] = [];
  private count = 0; // of all bars there ever were: a bar keeps its number while it runs
  private time = 0;
  private pushed = 0;
  private shift = 0;
  private act: Act = 'waits';
  private since = 0;
  private room = 0.2;
  private sound = 0;
  private hitAt = -1000;
  private hit = false;

  // The rider.
  private x = -1;
  private y = -1;
  private vy = 0;
  private ground = 0;
  private flew = 0;
  private crouch = 0.2;
  private air = 0;
  private angle = 0;
  private roll = 0;
  private flip = 0;
  private beat = 0;
  private dir: 1 | -1 = 1;
  private face = 1;
  private pass = 0;
  private from = 0;
  private hopped = false;
  private landed = 0;
  private trail = 0;
  private drops: Drop[] = [];
  private paint = new Map<number, Paint>();
  private at: [number, number] | null = null; // where the bird with the light was last

  constructor(look: Added, small: boolean) {
    this.look = look;
    this.small = small;
  }

  /** `sound`: 0 to 1 with the noise of the room; `ms`: since the last picture. */
  draw(g: G, w: number, h: number, act: Act, sound: number, ms: number, ink: Rgb): void {
    const dt = clamp(ms, 0, 50);
    this.time += dt;
    if (act !== this.act) {
      if (act === 'hears' && this.act !== 'hears') this.begin();
      if (act === 'done') this.from = this.x;
      this.act = act;
      this.since = this.time;
    }
    this.hear(sound, dt, Math.ceil(w / PITCH) + 3);
    const bars = this.bars(w);
    const color = ink[0] > 128 ? DARK : LIGHT;
    g.clearRect(0, 0, w, h);
    if (this.look === 'light') this.withLight(g, w, h, bars, dt, ink, color);
    else this.ride(g, w, h, bars, dt, ink, color, this.look);
    g.globalAlpha = 1;
  }

  private begin(): void {
    Object.assign(this, { past: [], drops: [], x: -1, y: -1, vy: 0, dir: 1, face: 1, pass: 0, crouch: 0.2, air: 0, angle: 0, flip: 0, hopped: false, landed: 0, sound: 0, room: 0.2, at: null });
    this.paint.clear();
    this.pushed = this.time;
  }

  /** The voice without the room, as in VoiceWave, and whether a syllable has just begun. */
  private hear(sound: number, dt: number, most: number): void {
    this.hit = false;
    if (this.act !== 'hears') return;
    const was = this.sound;
    if (sound) this.room = Math.min(0.4, sound < this.room ? sound : this.room + (sound - this.room) * 0.0016 * (dt / TICK));
    const heard = clamp((sound - this.room - 0.04) / (1 - this.room)) ** 1.3;
    this.sound += (heard - was) * (1 - (1 - (heard > was ? 0.42 : 0.17)) ** (dt / TICK));
    if (this.sound > 0.2 && this.sound - was > 0.028 * (dt / TICK) && this.time - this.hitAt > 210) {
      this.hit = true;
      this.hitAt = this.time;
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

  /** The wave as it always was. The light that runs through it at work is carried by the logo, which
   *  then comes down on the line. */
  private withLight(g: G, w: number, h: number, bars: Bar[], dt: number, ink: Rgb, { red, green }: typeof DARK): void {
    const t = this.age;
    const done = this.act === 'done';
    this.beat += (dt / 1000) * 17;
    const wings = 0.2 * (Math.sin(this.beat) * 0.72 - 0.28);
    if (this.small) {
      if (this.busy || done) return bird(g, w / 2, h / 2 - 1, h * 0.92, 0, done ? 0.12 * Math.sin(t / 95) * Math.exp(-t / 200) : wings, css(green));
      for (const b of bars) bar(g, b.x, h / 2, Math.max(LEAST, b.v) * h * 0.8, 1, css(red), 2.4);
      return;
    }
    const q = (t % 1500) / 1500;
    const light = this.act === 'turns' ? 1.2 - q * 1.4 : q * 1.4 - 0.2;
    const flat = done ? ease((t - 120) / 260) : 0;
    const land = t - 520;
    const give = done && land > 0 ? Math.sin(land / 75) * Math.exp(-land / 170) * 5 : 0;
    const down = done ? Math.max(0, 1 - t / 260) : 1;
    for (const b of bars) {
      const near = this.busy ? Math.exp(-(((b.x / w - light) / 0.12) ** 2)) : 0;
      const v = b.v * down;
      const y = h / 2 + flat * (h * 0.36 + give * Math.exp(-(((b.x - w / 2) / 46) ** 2)));
      bar(g, b.x, y, Math.max(LEAST, v) * h, b.edge * (this.busy ? 0.3 + 0.7 * near : 1) * (v < 0.04 ? 0.45 : 1), css(mix(ink, green, done ? flat : near * 0.85)));
    }
    if (this.busy) {
      this.at = [light * w, h * 0.42 + Math.sin(this.time / 170) * 2];
      bird(g, ...this.at, h * 0.56, this.act === 'turns' ? -0.12 : 0.12, wings, css(green));
    } else if (done) {
      const k = ease(t / 520);
      const [x, y] = this.at ?? [w + 16, h * 0.3];
      bird(g, lerp(x, w / 2, k), lerp(y, h * 0.45, k) - Math.sin(k * Math.PI) * h * 0.16 + give, lerp(h * 0.5, h * 0.72, k), lerp(-0.16, 0, k), land > 0 ? -0.05 * Math.exp(-land / 200) * Math.cos(land / 70) : wings, css(green));
    }
  }

  /** The bars are the ground, a hill around each of them: up and over it, off its top, and down again. */
  private ride(g: G, w: number, h: number, bars: Bar[], dt: number, ink: Rgb, { red, green, soft }: typeof DARK, look: Exclude<Added, 'light'>): void {
    const { small, busy, age: t } = this;
    const { base, floats, trail } = RIDER[look];
    const n = dt / TICK;
    const done = this.act === 'done';
    const size = small ? 0.68 : 0.95;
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
      this.x = lerp(clamp(this.from, -20, w + 20), w / 2, ease(t / 620));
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
    if (this.y < 0) this.y = this.ground = here;
    const wheels = (small ? 8 : base) * size;
    const slope = clamp((ground(this.x + wheels * 0.6) - ground(this.x - wheels * 0.6)) / (wheels * 1.2), -0.75, 0.75);
    const rise = clamp((here - this.ground) / Math.max(0.4, n), -3 * size, 2.6 * size);
    this.ground = here;
    let impact = 0;
    this.vy -= (floats ? 0.13 : 0.21) * size * n;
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

    // A jump of its own: at a loud syllable, and once when it is done.
    const last = done && !this.hopped && t > 250;
    if (this.y - here < 1.2 && ((this.hit && this.sound > 0.3) || last)) {
      this.vy = (last ? 2.5 : 1.45 + 1.25 * this.sound) * size * (floats ? 0.86 : 1);
      if (look === 'skate' && (last || this.sound > 0.62)) this.flip = 0.001;
      this.crouch = 0.9;
      if (last) this.hopped = true;
    }
    const flies = this.flew > 70;
    this.air += ((flies ? 1 : 0) - this.air) * Math.min(1, 0.2 * n);
    this.crouch += ((flies ? 0.28 : 0.24 + Math.min(0.5, Math.abs(slope) * 0.7)) - this.crouch) * Math.min(1, 0.13 * n);
    if (impact > 1.1 * size) this.crouch = Math.min(1, this.crouch + (impact * 0.24) / size);
    if (this.flip) this.flip = this.flip > Math.PI * 2 ? 0 : this.flip + (dt / 330) * Math.PI * 2;
    const lean = flies ? clamp((this.vy * -0.07) / size, -0.22, 0.3) - (look === 'motor' ? 0.12 : 0) : -Math.atan(slope) * this.dir;
    this.angle += (lean - this.angle) * Math.min(1, (flies ? 0.09 : 0.34) * n);
    this.roll += (PACE / (look === 'motor' ? 3.6 : 1.6)) * n;
    this.beat += (dt / 1000) * (flies ? 20 : 9);

    // What flies up where it lands, and behind it.
    const spray = css(trail === 'spray' ? mix(BLUE, ink, 0.25) : ink);
    if (impact > 1.5 * size) this.throwUp(small ? 3 : Math.min(9, 3 + Math.round(impact * 1.6)), this.x, middle - here, small ? 0.5 : 0.55 + impact * 0.17, small && !trail ? css(color) : spray, size);
    if (trail && !flies && !done && !small && (this.trail += dt) > (trail === 'spray' ? 26 : 60)) {
      this.trail = 0;
      this.throwUp(trail === 'spray' ? 2 : 1, this.x - this.dir * (trail === 'spray' ? 14 : 10) * size, middle - here, trail === 'spray' ? 0.9 : 0.6, spray, size);
    }
    if (done && !this.landed && t > 300 && impact > 1.2 * size) this.landed = this.time;

    if (look === 'surf') this.water(g, w, middle, ground);
    for (const b of bars) this.oneBar(g, b, w, middle, tall(b), ink, red, green);
    this.fall(g, w, middle, ground, n);

    const cheer = done ? ease((t - 820) / 230) : 0;
    const pose: Pose = {
      crouch: this.crouch * (1 - cheer * 0.75), air: this.air, cheer, roll: this.roll, flip: this.flip, sway: this.time / 260,
      beat: (Math.sin(this.beat) * 0.72 - 0.28) * 0.36 * (0.45 + 0.75 * this.air), ink: css(ink), soft, color: css(color),
    };
    g.save();
    g.globalAlpha = 1;
    g.translate(this.x, middle - this.y);
    // Turning round it is seen from the front for a moment, never as nothing.
    g.scale(size * (Math.abs(this.face) < 0.12 ? 0.12 * this.dir : this.face), size);
    g.rotate(this.angle - (look === 'motor' && done && !cheer ? 0.35 * Math.sin(clamp((t - 300) / 520) * Math.PI) : 0));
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
      this.pass++;
    }
    if (this.act !== 'turns') return;
    for (const b of bars) {
      const p = this.paint.get(b.id);
      if (Math.abs(b.x - this.x) < PACE * 2.2 * Math.max(1, n) && p?.pass !== this.pass) {
        this.paint.set(b.id, { pass: this.pass, at: this.time, was: p?.is ?? ink, is: p?.is === green ? BLUE : green });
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
    bar(g, b.x, y, tall, quiet, css(ink));
  }

  /** The surfer's ground is water: it stands as high as the voice, with the bars in it. */
  private water(g: G, w: number, middle: number, ground: (x: number) => number): void {
    const step = 4;
    const top: number[] = [];
    for (let x = -step; x <= w + step * 2; x += step) top.push(ground(x));
    const smooth = top.map((v, i) => ((top[i - 1] ?? v) + 2 * v + (top[i + 1] ?? v)) / 4);
    const fade = (alpha: number) => {
      const c = g.createLinearGradient(0, 0, w, 0);
      const at = (a: number) => `rgba(${BLUE.join(',')},${a})`;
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
