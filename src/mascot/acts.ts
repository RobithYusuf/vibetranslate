import type { Skin } from '@/skins/skins';
import type { Mood } from '@/skins/bird3d/relief';

// What the bird does with itself, and what flies about it. Everything is counted in widths of the bird.

/** One moment of an act: where the bird is beside its place, how far it comes out of an edge, and how it holds itself. */
export interface Pose { x: number; y: number; turn: number; out: number; mood: Partial<Mood> }
export type Act = 'loop' | 'spin' | 'skate' | 'juggle' | 'gum' | 'dance' | 'nap' | 'cheer' | 'peek' | 'bounce' | 'dizzy' | 'startle';
export const LASTS: Record<Act, number> = { loop: 1.5, spin: 1.9, skate: 3.6, juggle: 4, gum: 3.6, dance: 3.8, nap: 7, cheer: 1.9, peek: 2.6, bounce: 2, dizzy: 3.4, startle: 0.6 };
export const FREE: Act[] = ['loop', 'skate', 'juggle', 'gum', 'dance', 'spin', 'nap', 'cheer'];
export const DOCKED: Act[] = ['peek', 'dance', 'bounce', 'gum'];

const { sin, cos, PI, max, min, abs } = Math;
const clamp = (v: number, a = 0, b = 1) => max(a, min(b, v));
const smooth = (a: number, b: number, v: number) => { const k = clamp((v - a) / (b - a)); return k * k * (3 - 2 * k); };
/** Up and down again between a and b, like something thrown. */
const throwUp = (a: number, b: number, v: number) => { const k = (v - a) / (b - a); return k <= 0 || k >= 1 ? 0 : 4 * k * (1 - k); };
/** In at the beginning, out at the end. */
const fade = (k: number, by = 0.12) => smooth(0, by, k) * smooth(1, 1 - by, k);

export function pose(act: Act, k: number): Pose {
  const s = k * LASTS[act], p: Pose = { x: 0, y: 0, turn: 0, out: 0, mood: {} };
  switch (act) {
    case 'loop': { const a = smooth(0.12, 0.9, k) * 2 * PI, down = throwUp(0, 0.14, k); p.x = sin(a) * 0.5; p.y = -(1 - cos(a)) * 0.5 + down * 0.08; p.turn = (a * 180) / PI; p.mood = { flap: fade(k), squash: 1 - down * 0.12 }; break; }
    case 'spin': { const a = smooth(0.05, 0.7, k); p.y = -throwUp(0.05, 0.75, k) * 0.22; p.turn = smooth(0.7, 0.76, k) * sin(s * 13) * 11 * smooth(1, 0.8, k); p.mood = { yaw: a * PI * 6, flap: 0.9 * fade(k), lid: smooth(0.72, 0.78, k) * smooth(1, 0.92, k) * 0.6 }; break; }
    case 'skate': { const on = smooth(0.1, 0.2, k) * smooth(0.94, 0.84, k), jump = throwUp(0.42, 0.62, k), crouch = throwUp(0.34, 0.43, k) + throwUp(0.62, 0.7, k); p.x = sin((k - 0.16) * PI * 2.9) * 0.42 * on; p.y = -throwUp(0.08, 0.2, k) * 0.24 - jump * 0.5 + crouch * 0.05; p.turn = cos((k - 0.16) * PI * 2.9) * 13 * on - jump * 12; p.mood = { flap: 0.35 * on + jump * 0.6, squash: 1 - crouch * 0.16, x: cos((k - 0.16) * PI * 2.9) * 0.8 }; break; }
    case 'juggle': { const on = fade(k, 0.1); p.turn = sin(s * 6.9) * 5 * on; p.x = sin(s * 6.9) * 0.03 * on; p.mood = { flap: on * (0.35 + 0.3 * abs(sin(s * 6.9))), y: -0.75 * on, x: sin(s * 3.4) * 0.5 * on }; break; }
    case 'gum': { const pop = smooth(0.7, 0.72, k), shake = pop * smooth(0.95, 0.75, k); p.y = -throwUp(0.7, 0.84, k) * 0.22 + smooth(0.05, 0.6, k) * (1 - pop) * -0.05; p.turn = shake * sin(s * 32) * 9; p.mood = { x: 0, y: 0.1, calm: (1 - pop) * 0.7, flap: throwUp(0.7, 0.9, k), squash: 1 + (1 - pop) * smooth(0.1, 0.7, k) * 0.07 }; break; }
    case 'dance': { const on = fade(k, 0.08), b = s * 2.1 * PI; p.x = sin(b) * 0.15 * on; p.y = -abs(sin(b)) * 0.09 * on; p.turn = sin(b) * 15 * on; p.mood = { flap: 0.45 * on * abs(cos(b)), squash: 1 + 0.08 * cos(b * 2) * on, x: sin(b) * 0.7, lid: on * 0.35 }; break; }
    case 'nap': { const on = smooth(0, 0.12, k) * smooth(1, 0.97, k); p.y = 0.07 * on + sin(s * 1.6) * 0.012; p.turn = 9 * on; p.mood = { calm: on, lid: on, squash: 1 - 0.035 * on + sin(s * 1.6) * 0.025 * on, x: 0.25 * on, y: 0.5 * on }; break; }
    case 'cheer': { const a = throwUp(0.02, 0.32, k), b = throwUp(0.36, 0.66, k); p.y = -a * 0.3 - b * 0.42; p.mood = { flap: fade(k, 0.08), lid: 0.8 * fade(k), squash: 1 - throwUp(0.3, 0.38, k) * 0.16 - throwUp(0.64, 0.74, k) * 0.14, yaw: smooth(0.38, 0.66, k) * 2 * PI }; break; }
    case 'peek': { const hid = smooth(0.06, 0.24, k) * smooth(0.6, 0.52, k), pop = throwUp(0.52, 0.76, k); p.out = -hid * 0.66 + pop * 0.34; p.mood = { lid: smooth(0.6, 0.66, k) * smooth(0.95, 0.88, k), flap: pop }; break; }
    case 'bounce': { const a = throwUp(0.06, 0.4, k), b = throwUp(0.46, 0.84, k); p.out = a * 0.4 + b * 0.62; p.mood = { flap: max(a, b), squash: 1 - throwUp(0.38, 0.48, k) * 0.18 - throwUp(0.82, 0.94, k) * 0.14, yaw: smooth(0.48, 0.82, k) * 2 * PI }; break; }
    // It sways with its eyes going round, shakes its head at the end, and is itself again.
    case 'dizzy': { const on = smooth(0.84, 0.5, k) * smooth(0, 0.04, k), clear = throwUp(0.8, 0.98, k); p.turn = sin(s * 5.2) * 17 * on + sin(s * 38) * 7 * clear; p.x = sin(s * 2.6) * 0.09 * on; p.y = abs(cos(s * 5.2)) * 0.035 * on; p.mood = { lid: 0.42 * on, x: sin(s * 8) * on, y: cos(s * 8) * on, squash: 1 + sin(s * 5.2) * 0.04 * on, flap: clear * 0.6 }; break; }
    case 'startle': p.y = -throwUp(0, 1, k) * 0.2; p.mood = { flap: throwUp(0, 1, k), squash: 1 + throwUp(0, 0.5, k) * 0.1 }; break;
  }
  return p;
}

// ---- what flies about it. Each costume has its own.
type Kind = 'feather' | 'bubble' | 'ember' | 'petal' | 'dust' | 'snow' | 'paper' | 'glow' | 'note' | 'z' | 'bit';
interface Bit { kind: Kind; x: number; y: number; vx: number; vy: number; age: number; life: number; size: number; turn: number; spin: number; colour: string }
const THROWS: Record<Skin, [Kind, string[]]> = {
  emerald: ['feather', ['#34d399', '#0f9d74', '#a7f3d0']], ocean: ['bubble', ['#7dd3fc', '#38bdf8', '#e0f2fe']], sunset: ['ember', ['#fb923c', '#f97316', '#fde68a']], rose: ['petal', ['#f9a8d4', '#fbcfe8', '#ec4899']],
  gold: ['dust', ['#fcd34d', '#f59e0b', '#fef3c7']], christmas: ['snow', ['#ffffff', '#e0f2fe', '#fecaca']], newyear: ['paper', ['#c4b5fd', '#fcd34d', '#f472b6', '#67e8f9']], ramadan: ['glow', ['#fde68a', '#fbbf24', '#fef9c3']],
};
export const tintOf = (skin: Skin) => THROWS[skin][1][0];

export class Effects {
  private bits: Bit[] = [];
  private due = 0;
  get busy() { return this.bits.length > 0; }
  clear() { this.bits = []; }

  throwOne(skin: Skin, x: number, y: number, vx: number, vy: number, size: number, kind?: Kind, colour?: string): void {
    const [own, colours] = THROWS[skin];
    this.bits.push({ kind: kind ?? own, x, y, vx, vy, age: 0, life: kind === 'z' ? 2.2 : 0.8 + Math.random() * 0.9, size: size * (0.75 + Math.random() * 0.5), turn: Math.random() * 6, spin: (Math.random() - 0.5) * 7, colour: colour ?? colours[Math.floor(Math.random() * colours.length)] });
  }
  burst(skin: Skin, x: number, y: number, many: number, fast: number, size: number, kind?: Kind): void {
    for (let i = 0; i < many; i++) { const a = (i / many) * 2 * PI + Math.random() * 0.4, v = fast * (0.55 + Math.random() * 0.6); this.throwOne(skin, x, y, cos(a) * v, sin(a) * v - fast * 0.35, size, kind); }
  }

  /** What belongs to the act: `w` is how wide the bird is, `was` how far the act was a moment ago. */
  during(act: Act, k: number, was: number, skin: Skin, x: number, y: number, w: number, dt: number): void {
    const passed = (at: number) => was < at && k >= at;
    const every = (sec: number, go: () => void) => { this.due -= dt; if (this.due <= 0) { this.due = sec; go(); } };
    const r = () => Math.random() - 0.5;
    if (act === 'loop' && k > 0.12 && k < 0.9) every(0.035, () => this.throwOne(skin, x + r() * w * 0.2, y + r() * w * 0.2, r() * 30, 25 + r() * 30, w * 0.06));
    if (act === 'dance') every(0.42, () => this.throwOne(skin, x + (Math.random() < 0.5 ? -1 : 1) * w * 0.42, y - w * 0.12, r() * 40, -55, w * 0.1, 'note', tintOf(skin)));
    if (act === 'nap' && k > 0.12 && k < 0.95) every(1.05, () => this.throwOne(skin, x + w * 0.2, y - w * 0.2, 14, -26, w * 0.12, 'z', '#ffffff'));
    if (act === 'spin' && k < 0.7) every(0.05, () => { const a = Math.random() * 2 * PI; this.throwOne(skin, x + cos(a) * w * 0.4, y + sin(a) * w * 0.16, -sin(a) * 90, cos(a) * 40, w * 0.05); });
    if (act === 'cheer' && passed(0.5)) this.burst(skin, x, y - w * 0.1, 26, w * 2.1, w * 0.065);
    if (act === 'peek' && passed(0.58)) this.burst(skin, x, y, 12, w * 1.5, w * 0.06);
    if (act === 'bounce' && passed(0.65)) this.burst(skin, x, y, 12, w * 1.4, w * 0.06);
    if (act === 'gum' && passed(0.71)) this.burst(skin, x + w * 0.03, y + w * 0.06, 14, w * 1.7, w * 0.05, 'bit');
    if (act === 'skate' && passed(0.62)) this.burst(skin, x, y + w * 0.32, 8, w * 0.8, w * 0.045);
  }

  /** The things it plays with: a board, balls, chewing gum. */
  props(g: CanvasRenderingContext2D, act: Act, k: number, skin: Skin, x: number, y: number, w: number, turn: number, groundY: number): void {
    const s = k * LASTS[act], colour = THROWS[skin][1];
    if (act === 'skate') {
      const on = smooth(0.02, 0.14, k), off = smooth(0.86, 1, k), flip = smooth(0.44, 0.6, k) * 2 * PI, air = throwUp(0.42, 0.62, k), feet = y + w * 0.29;
      g.save(); g.globalAlpha = smooth(0.02, 0.1, k) * smooth(1, 0.92, k);
      g.translate(x - (1 - on) * w * 1.1 + off * w * 1.2, on < 1 || off > 0 ? groundY + w * 0.3 : feet + air * w * 0.03); g.rotate((turn * PI) / 180); g.scale(1, cos(flip));
      const L = w * 0.29, H = w * 0.045;
      g.lineCap = 'round'; g.lineWidth = H; g.strokeStyle = colour[0]; g.beginPath(); g.moveTo(-L, -H * 1.1); g.quadraticCurveTo(-L * 0.8, 0, -L * 0.6, 0); g.lineTo(L * 0.6, 0); g.quadraticCurveTo(L * 0.8, 0, L, -H * 1.1); g.stroke();
      for (const at of [-0.5, 0.5]) { g.fillStyle = '#f5f5f4'; g.beginPath(); g.arc(at * L, H * 1.15, H * 0.72, 0, 2 * PI); g.fill(); g.fillStyle = '#44403c'; g.beginPath(); g.arc(at * L, H * 1.15, H * 0.28, 0, 2 * PI); g.fill(); }
      g.restore();
    }
    if (act === 'dizzy') {
      // Stars go round its head; those behind it are smaller and fainter.
      const on = smooth(0, 0.08, k) * smooth(0.88, 0.72, k), lean = (turn * PI) / 180, top = w * 0.33;
      for (let i = 0; i < 5; i++) {
        const a = s * 4.4 + (i / 5) * 2 * PI, front = (sin(a) + 1) / 2, R = w * (0.034 + 0.026 * front) * on;
        if (R < 0.4) continue;
        const ox = cos(a) * w * 0.33, oy = sin(a) * w * 0.085 - top;
        g.save();
        g.globalAlpha = on * (0.45 + 0.55 * front);
        g.translate(x + ox * cos(lean) - oy * sin(lean), y + ox * sin(lean) + oy * cos(lean)); g.rotate(s * 3 + i);
        g.fillStyle = i % 2 ? '#fef3c7' : '#fbbf24'; g.strokeStyle = 'rgb(120 72 0 / .35)'; g.lineWidth = R * 0.16; g.lineJoin = 'round';
        g.beginPath(); for (let q = 0; q < 10; q++) { const b = (q * PI) / 5 - PI / 2, far = q % 2 ? R * 0.46 : R; g.lineTo(cos(b) * far, sin(b) * far); } g.closePath(); g.fill(); g.stroke();
        g.restore();
      }
    }
    if (act === 'juggle') {
      const on = fade(k, 0.1);
      for (let i = 0; i < 3; i++) {
        const c = (s * 0.78 + i / 3) % 1, right = c < 0.5, h = (c % 0.5) * 2, from = right ? -1 : 1;
        const bx = x + from * w * 0.42 * (1 - 2 * h), by = y - w * 0.12 - 4 * h * (1 - h) * w * 0.62 * on, R = w * 0.062 * on;
        const shine = g.createRadialGradient(bx - R * 0.35, by - R * 0.4, R * 0.1, bx, by, R + 0.1); shine.addColorStop(0, '#ffffff'); shine.addColorStop(0.45, colour[i % colour.length]); shine.addColorStop(1, colour[0]);
        g.fillStyle = shine; g.beginPath(); g.arc(bx, by, R, 0, 2 * PI); g.fill();
      }
    }
    if (act === 'gum' && k > 0.06 && k < 0.71) {
      const R = w * 0.25 * smooth(0.06, 0.7, k) * (1 + 0.04 * sin(s * 9)), gx = x + w * 0.03, gy = y - w * 0.02 + R * 0.75;
      const skinOf = g.createRadialGradient(gx - R * 0.35, gy - R * 0.4, R * 0.05, gx, gy, R); skinOf.addColorStop(0, 'rgb(255 240 248 / .95)'); skinOf.addColorStop(0.35, 'rgb(255 160 205 / .88)'); skinOf.addColorStop(1, 'rgb(236 72 153 / .82)');
      g.fillStyle = skinOf; g.beginPath(); g.ellipse(gx, gy, R, R * 0.96, 0, 0, 2 * PI); g.fill();
      g.fillStyle = 'rgb(255 255 255 / .75)'; g.beginPath(); g.ellipse(gx - R * 0.38, gy - R * 0.42, R * 0.18, R * 0.1, -0.7, 0, 2 * PI); g.fill();
    }
  }

  draw(g: CanvasRenderingContext2D, dt: number): void {
    this.bits = this.bits.filter((b) => (b.age += dt) < b.life);
    for (const b of this.bits) {
      const light = b.kind === 'bubble' || b.kind === 'z' || b.kind === 'note' || b.kind === 'glow' || b.kind === 'ember';
      b.vy += (light ? -20 : 190) * dt; const drag = Math.exp(-dt * (b.kind === 'feather' || b.kind === 'petal' || b.kind === 'snow' ? 3 : 1.6)); b.vx *= drag; b.vy *= drag;
      b.x += (b.vx + (light || b.kind === 'feather' ? sin(b.age * 5 + b.turn) * 14 : 0)) * dt; b.y += b.vy * dt; if (!light) b.turn += b.spin * dt;
      const a = min(1, b.age * 9) * smooth(b.life, b.life * 0.55, b.age), S = b.size;
      g.save(); g.globalAlpha = a; g.translate(b.x, b.y); g.fillStyle = g.strokeStyle = b.colour;
      switch (b.kind) {
        case 'feather': g.rotate(b.turn); g.beginPath(); g.moveTo(-S, 0); g.quadraticCurveTo(-S * 0.2, -S * 0.62, S, 0); g.quadraticCurveTo(-S * 0.2, S * 0.5, -S, 0); g.fill(); break;
        case 'petal': g.rotate(b.turn); g.beginPath(); g.ellipse(0, 0, S * 0.85, S * 0.5, 0, 0, 2 * PI); g.fill(); break;
        case 'paper': g.rotate(b.turn); g.scale(1, cos(b.age * 9)); g.fillRect(-S * 0.7, -S * 0.42, S * 1.4, S * 0.84); break;
        case 'bubble': g.lineWidth = max(1, S * 0.16); g.beginPath(); g.arc(0, 0, S * 0.85, 0, 2 * PI); g.stroke(); g.globalAlpha = a * 0.25; g.fill(); break;
        case 'note': g.rotate(sin(b.age * 5) * 0.25); g.lineWidth = S * 0.17; g.beginPath(); g.ellipse(-S * 0.2, S * 0.45, S * 0.34, S * 0.25, -0.4, 0, 2 * PI); g.fill(); g.beginPath(); g.moveTo(S * 0.1, S * 0.4); g.lineTo(S * 0.1, -S * 0.6); g.quadraticCurveTo(S * 0.5, -S * 0.42, S * 0.48, -S * 0.02); g.stroke(); break;
        case 'z': g.font = `700 ${S * (0.8 + b.age * 0.35)}px system-ui`; g.fillText('z', 0, 0); break;
        case 'bit': g.fillStyle = '#f472b6'; g.beginPath(); g.ellipse(0, 0, S, S * 0.6, b.turn, 0, 2 * PI); g.fill(); break;
        default: { const soft = g.createRadialGradient(0, 0, 0, 0, 0, S); soft.addColorStop(0, b.colour); soft.addColorStop(0.45, b.colour); soft.addColorStop(1, 'rgb(255 255 255 / 0)'); g.fillStyle = soft; g.beginPath(); g.arc(0, 0, S, 0, 2 * PI); g.fill(); }
      }
      g.restore();
    }
  }
}
