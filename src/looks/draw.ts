import { WINGS } from '@/boot/wings';

/** What the looks of the voice popup are drawn with. Sizes are in pixels of a popup 460 wide. */
export type G = CanvasRenderingContext2D;
export type Rgb = [number, number, number];

export const lerp = (a: number, b: number, k: number) => a + (b - a) * k;
export const clamp = (v: number, lo = 0, hi = 1) => Math.min(hi, Math.max(lo, v));
export const ease = (v: number) => { const k = clamp(v); return k * k * (3 - 2 * k); };
export const mix = (a: Rgb, b: Rgb, k: number): Rgb => [lerp(a[0], b[0], k), lerp(a[1], b[1], k), lerp(a[2], b[2], k)];
export const css = (c: Rgb) => `rgb(${c.map(Math.round).join(',')})`;

export function dot(g: G, x: number, y: number, r: number): void {
  g.beginPath();
  g.arc(x, y, Math.max(0, r), 0, Math.PI * 2);
  g.fill();
}

/** A bar of the wave: a line with round ends (roundRect is missing in the Safari of macOS 10.15 to 12). */
export function bar(g: G, x: number, y: number, tall: number, alpha: number, color: string, wide = 3): void {
  if (alpha <= 0.01) return;
  g.globalAlpha = clamp(alpha);
  g.strokeStyle = color;
  g.lineWidth = wide;
  g.lineCap = 'round';
  const reach = Math.max(0.01, (tall - wide) / 2);
  g.beginPath();
  g.moveTo(x + 1.5, y - reach);
  g.lineTo(x + 1.5, y + reach);
  g.stroke();
}

export function line(g: G, ...points: [number, number][]): void {
  g.beginPath();
  points.forEach((p, i) => (i ? g.lineTo(...p) : g.moveTo(...p)));
  g.stroke();
}

const to = (a: [number, number], b: [number, number], k: number): [number, number] => [lerp(a[0], b[0], k), lerp(a[1], b[1], k)];

/** An arm or a leg from a to b, bent at the joint; `side` says which way. */
export function limb(g: G, a: [number, number], b: [number, number], upper: number, lower: number, side: 1 | -1): void {
  const [dx, dy] = [b[0] - a[0], b[1] - a[1]];
  const far = Math.max(0.01, Math.hypot(dx, dy));
  const d = Math.min(upper + lower - 0.01, far);
  const along = (upper * upper - lower * lower + d * d) / (2 * d);
  const out = Math.sqrt(Math.max(0, upper * upper - along * along)) * side;
  const [ux, uy] = [dx / far, dy / far];
  line(g, a, [a[0] + ux * along - uy * out, a[1] + uy * along + ux * out], [a[0] + ux * d, a[1] + uy * d]);
}

let feathers: Path2D[] | null = null;
/** What each wing turns about when it beats, on the 512 x 512 logo. */
const PIVOT: [number, number][] = [[218, 292], [240, 350]];

/** The logo as a bird, `size` wide, with its wings turned by `beat`. */
export function bird(g: G, x: number, y: number, size: number, tilt: number, beat: number, color: string): void {
  feathers ??= WINGS.map((path) => new Path2D(path));
  g.save();
  g.fillStyle = color;
  g.translate(x, y);
  g.rotate(tilt);
  g.scale(size / 430, size / 430);
  g.translate(-256, -256);
  feathers.forEach((wing, i) => {
    g.save();
    g.translate(...PIVOT[i]);
    g.rotate(i ? -beat : beat);
    g.translate(-PIVOT[i][0], -PIVOT[i][1]);
    g.globalAlpha = i ? 1 : 0.82;
    g.fill(wing);
    g.restore();
  });
  g.restore();
}

/** How a rider stands at this moment. Everything from 0 to 1, angles in radians. */
export interface Pose {
  crouch: number;
  /** In the air. */
  air: number;
  /** Arms up: it is done. */
  cheer: number;
  /** The wheels. */
  roll: number;
  /** The board turning over under the feet; 0 when it does not. */
  flip: number;
  /** Knees to the chest and the hands on them, to go round. */
  tuck: number;
  /** A hand on the board. */
  grab: number;
  /** A hand up, to whoever is looking. */
  wave: number;
  /** On the bike: only the hands still hold on to it. */
  stretch: number;
  /** The arms come after the body: up when it goes down, and the other way round. In pixels. */
  arms: number;
  sway: number;
  beat: number;
  ink: string;
  soft: string;
  color: string;
  /** What the theme of the app gives them to wear and to carry. */
  costume?: Costume;
}

export type Costume = 'santa' | 'party' | 'lantern' | 'snorkel' | 'flower' | 'tophat' | 'shades';

type At = [number, number];
/** On the head and in the hand, over everything else. `free` is a hand that holds nothing. Without a `chest`
 *  there is nobody to carry a sack. */
export function dress(g: G, p: Pick<Pose, 'costume' | 'arms' | 'sway'>, head: At, chest: At | null, free: At): void {
  const [x, y] = head, late = clamp(p.arms / 5, -1, 1); // what hangs comes after the body
  g.lineCap = g.lineJoin = 'round';
  switch (p.costume) {
    case 'santa': {
      // The sack over the shoulder, then the hat and its bobble.
      if (chest) {
        g.fillStyle = '#A9743F';
        dot(g, chest[0] - 5.6, chest[1] + 0.6 + late, 3.7);
        g.strokeStyle = '#7C5127';
        g.lineWidth = 1.1;
        line(g, [chest[0] - 3.6, chest[1] - 2.2 + late], [chest[0] - 0.4, chest[1] - 0.6]);
      }
      const tip: At = [x - 5.4, y - 3.6 + late * 1.8];
      g.fillStyle = '#E5383B';
      g.beginPath();
      g.moveTo(x - 2.8, y - 1.5);
      g.quadraticCurveTo(x - 1.6, y - 7.4, tip[0], tip[1]);
      g.quadraticCurveTo(x + 1.6, y - 6.6, x + 2.8, y - 1.5);
      g.fill();
      g.strokeStyle = '#FFFFFF';
      g.lineWidth = 1.7;
      line(g, [x - 2.7, y - 1.4], [x + 2.8, y - 1.4]);
      g.fillStyle = '#FFFFFF';
      dot(g, tip[0], tip[1], 1.25);
      return;
    }
    case 'party': {
      g.fillStyle = '#7C5CFF';
      g.beginPath();
      g.moveTo(x - 2.6, y - 1.7);
      g.lineTo(x - 0.6, y - 8.2);
      g.lineTo(x + 2.4, y - 1.9);
      g.fill();
      g.strokeStyle = '#FFD166';
      g.lineWidth = 0.9;
      line(g, [x - 1.8, y - 4.1], [x + 1.4, y - 3.5]);
      g.fillStyle = '#FFD166';
      dot(g, x - 0.6, y - 8.4, 1.05);
      // A sparkler, never twice the same.
      g.lineWidth = 0.7;
      line(g, free, [free[0] + 1.6, free[1] - 3.4]);
      for (let i = 0; i < 6; i++) {
        const a = p.sway * 9 + i * 1.05, far = 1.5 + 1.5 * Math.abs(Math.sin(p.sway * 23 + i * 2.4));
        line(g, [free[0] + 1.6, free[1] - 3.4], [free[0] + 1.6 + Math.cos(a) * far, free[1] - 3.4 + Math.sin(a) * far]);
      }
      return;
    }
    case 'lantern': {
      const hang: At = [free[0] + late * 1.2 + Math.sin(p.sway) * 0.7, free[1] + 2.4];
      g.strokeStyle = '#E8BE6A';
      g.lineWidth = 0.6;
      line(g, free, hang);
      const alpha = g.globalAlpha;
      g.globalAlpha = alpha * 0.26;
      g.fillStyle = '#FFCE78';
      dot(g, hang[0], hang[1] + 1.8, 5);
      g.globalAlpha = alpha;
      g.fillRect(hang[0] - 1.35, hang[1], 2.7, 3.7);
      g.fillStyle = '#B98A3A';
      g.fillRect(hang[0] - 1.7, hang[1] - 0.6, 3.4, 0.9);
      g.fillRect(hang[0] - 1.7, hang[1] + 3.3, 3.4, 0.9);
      return;
    }
    case 'snorkel':
      g.strokeStyle = '#FFD23F';
      g.lineWidth = 1.1;
      g.beginPath();
      g.moveTo(x + 1.4, y + 1.7);
      g.quadraticCurveTo(x - 3.6, y + 2.4, x - 3.3, y - 5.2);
      g.stroke();
      g.fillStyle = '#0B2B4F';
      g.fillRect(x + 0.1, y - 1.3, 3, 1.9);
      return;
    case 'flower':
      for (let i = 0; i < 5; i++) {
        g.fillStyle = '#FFC2D8';
        dot(g, x - 1.7 + Math.cos(i * 1.257) * 1.25, y - 2.4 + Math.sin(i * 1.257) * 1.25, 0.95);
      }
      g.fillStyle = '#FFE08A';
      dot(g, x - 1.7, y - 2.4, 0.7);
      return;
    case 'tophat':
      g.fillStyle = '#0E0D0C';
      g.strokeStyle = '#D6B068';
      g.lineWidth = 0.6;
      g.fillRect(x - 2.1, y - 7, 4.2, 4.9);
      g.strokeRect(x - 2.1, y - 7, 4.2, 4.9);
      g.fillRect(x - 3.6, y - 2.5, 7.2, 1);
      g.strokeRect(x - 3.6, y - 2.5, 7.2, 1);
      return;
    case 'shades':
      g.fillStyle = '#1B1014';
      g.fillRect(x + 0.2, y - 1, 2.8, 1.5);
      g.fillRect(x - 2.2, y - 0.8, 2.6, 0.6);
      return;
    default:
  }
}

/** Somebody on a skateboard, seen from the side, on their way to the right. */
export function onBoard(g: G, p: Pose): void {
  const { crouch: c, air: a, cheer, ink, color } = p;
  const deck = -3.6;
  const tuck = a * 2.2;
  g.lineCap = 'round';
  g.lineJoin = 'round';

  g.save();
  g.translate(0, -tuck);
  if (p.flip) {
    g.translate(0, deck);
    g.rotate(Math.sin(p.flip) * 0.25);
    g.scale(1, Math.cos(p.flip));
    g.translate(0, -deck);
  }
  g.strokeStyle = g.fillStyle = color;
  g.beginPath();
  g.lineWidth = 1.7;
  g.moveTo(-10, -5.4);
  g.quadraticCurveTo(-8.2, -3.6, -6, -3.6);
  g.lineTo(6, -3.6);
  g.quadraticCurveTo(8.2, -3.6, 10, -5.4);
  g.stroke();
  for (const x of [-5.4, 5.4]) {
    g.fillStyle = ink;
    dot(g, x, -1.35, 1.45);
    g.fillStyle = color;
    dot(g, x + Math.cos(p.roll) * 0.5, -1.35 + Math.sin(p.roll) * 0.5, 0.5);
  }
  g.restore();

  // The feet leave the board while it turns.
  const foot = deck - 1.2 - tuck - (p.flip ? 3.2 * Math.sin(p.flip / 2) : 0);
  const hip: [number, number] = [-0.8 - c * 1.6, foot - 9.6 * (1 - 0.46 * c)];
  const chest: [number, number] = [hip[0] + 2.2 + c * 2.6 + p.grab * 1.2, hip[1] - 7.4 * (1 - 0.12 * c - 0.16 * p.grab)];
  const head: [number, number] = [chest[0] + 1.5 + c * 0.5 + p.tuck * 0.7, chest[1] - 3.7 + p.tuck * 1.1];
  const s = Math.sin(p.sway) * 0.8;
  g.strokeStyle = ink;
  g.lineWidth = 2.3;
  limb(g, hip, [-4.6, foot], 5.4, 5.4, 1);
  limb(g, hip, [4.8, foot], 5.4, 5.4, -1);
  g.lineWidth = 2.1;
  const shin: [number, number] = [2.6, foot - 3.4];
  const back = to([chest[0] + lerp(-6.6, -5.2, cheer), chest[1] + lerp(1.4 - 4.2 * a - s, -5.6, cheer) - p.arms - p.grab * 2.4], shin, p.tuck);
  const hi: [number, number] = [chest[0] - 4.6 + Math.sin(p.sway * 3.4) * 1.2, chest[1] - 6]; // behind the head, clear of the face
  const front = to(to([chest[0] + lerp(6.9, 6.3, cheer), chest[1] + lerp(1.8 - 3.4 * a + s, -2.4, cheer) - p.arms], shin, p.tuck), [6.4, foot + 0.6], p.grab);
  limb(g, chest, to(back, hi, p.wave), 4, 3.8, Math.max(cheer, p.wave) > 0.5 ? -1 : 1);
  limb(g, chest, front, 4, 3.8, 1);
  g.strokeStyle = color;
  g.lineWidth = 3.5;
  line(g, [hip[0] + 0.3, hip[1] - 0.6], chest);
  // A head, and a cap on it.
  g.fillStyle = ink;
  dot(g, head[0], head[1], 2.55);
  g.fillStyle = color;
  g.beginPath();
  g.arc(head[0], head[1] - 0.35, 2.6, Math.PI, 0);
  g.fill();
  g.fillRect(head[0], head[1] - 1, 3.9, 0.95);
  dress(g, p, head, chest, front);
}

/** Somebody on a long surfboard: low, the arms wide, in shorts. When it is done they stand beside the
 *  board, which is set up on its end. */
export function onSurf(g: G, p: Pose): void {
  const { air: a, cheer, ink, color } = p;
  const c = 0.45 + 0.55 * p.crouch;
  g.lineCap = 'round';
  g.lineJoin = 'round';

  g.save();
  g.translate(lerp(0, -8.5, cheer), lerp(-1.4 - a, -15, cheer));
  g.rotate(lerp(0, -Math.PI / 2 + 0.07, cheer));
  g.fillStyle = g.strokeStyle = color;
  g.beginPath();
  g.moveTo(-16, -0.4);
  g.quadraticCurveTo(-3, 2.9, 18, -3.4);
  g.quadraticCurveTo(1, -3.1, -16, -0.4);
  g.fill();
  g.beginPath();
  g.moveTo(-12.6, 0.3);
  g.lineTo(-9.4, 0.8);
  g.lineTo(-13.4, 3.4);
  g.fill();
  g.strokeStyle = ink;
  g.lineWidth = 0.8;
  line(g, [-9, -0.5], [10, -1.6]);
  g.restore();

  const foot = lerp(-3 - a, 0, cheer);
  const stand = c * (1 - cheer);
  const hip: [number, number] = [-1.4 - stand * 2.4, foot - 9.8 * (1 - 0.52 * stand)];
  const chest: [number, number] = [hip[0] + 0.6 + stand * 3.4, hip[1] - 7.6 * (1 - 0.14 * stand)];
  const s = Math.sin(p.sway) * 1.1;
  g.strokeStyle = ink;
  g.lineWidth = 2.3;
  limb(g, hip, [lerp(-7, -3, cheer), foot], 5.5, 5.4, 1);
  limb(g, hip, [lerp(5.6, 1.6, cheer), foot], 5.5, 5.4, -1);
  g.lineWidth = 3.2;
  line(g, hip, chest);
  g.lineWidth = 2.1;
  const shin: [number, number] = [2.4, foot - 3.2];
  const hi: [number, number] = [chest[0] - 5 + Math.sin(p.sway * 3.4) * 1.2, chest[1] - 6];
  limb(g, chest, to(to([lerp(chest[0] - 7.7, -7.6, cheer), lerp(chest[1] - 1.8 - 2.6 * a - s - p.arms - p.grab * 2, chest[1] + 2.6, cheer)], shin, p.tuck), hi, p.wave), 4, 3.9, -1);
  const front = to(to([chest[0] + lerp(7.7, 5.6, cheer), chest[1] + lerp(-0.4 - 2.4 * a + s, -4.4, cheer) - p.arms], shin, p.tuck), [7.4, foot + 0.4], p.grab);
  limb(g, chest, front, 4, 3.9, 1);
  g.strokeStyle = color;
  g.lineWidth = 4.1;
  line(g, [hip[0], hip[1] - 0.5], [hip[0] + 0.5, hip[1] + 1.7]);
  // A bare head with the hair blown back.
  const head: [number, number] = [chest[0] + 1.1, chest[1] - 3.9];
  g.fillStyle = ink;
  dot(g, head[0], head[1], 2.5);
  g.strokeStyle = color;
  g.lineWidth = 1.5;
  g.beginPath();
  g.arc(head[0], head[1], 2.3, Math.PI * 0.95, Math.PI * 1.7);
  g.stroke();
  line(g, [head[0] - 2.2, head[1] + 0.2], [head[0] - 3.9, head[1] + 0.9 - s * 0.4]);
  dress(g, p, head, chest, front);
}

/** A small dirt bike and who rides it. */
export function onBike(g: G, p: Pose): void {
  const { crouch: c, air: a, ink, soft, color } = p;
  const cheer = Math.max(p.cheer, p.wave * 0.85);
  const alpha = g.globalAlpha;
  const hub = -3.7 + a * 0.6;
  g.lineCap = 'round';
  g.lineJoin = 'round';
  g.strokeStyle = ink;
  for (const x of [-8, 8]) {
    g.lineWidth = 1.7;
    g.beginPath();
    g.arc(x, hub, 2.9, 0, Math.PI * 2);
    g.stroke();
    g.lineWidth = 0.7;
    g.globalAlpha = alpha * 0.75;
    for (let k = 0; k < 3; k++) {
      const [cx, cy] = [Math.cos(p.roll + (k * Math.PI) / 3) * 2.6, Math.sin(p.roll + (k * Math.PI) / 3) * 2.6];
      line(g, [x - cx, hub - cy], [x + cx, hub + cy]);
    }
    g.globalAlpha = alpha;
  }
  // The springs: it sinks when it lands and comes up when it flies.
  const d = c * 1.3 - a * 0.8;
  g.lineWidth = 1.3;
  line(g, [-8, -3.7], [-1.5, -5.2 + d]);
  line(g, [8, -3.7], [4.9, -11.4 + d]);
  g.strokeStyle = g.fillStyle = soft;
  g.lineWidth = 1.5;
  line(g, [-1, -4.3 + d], [-9.8, -6.2 + d]);
  g.beginPath();
  g.moveTo(-2.4, -4 + d);
  g.lineTo(2.6, -4 + d);
  g.lineTo(3.4, -7 + d);
  g.lineTo(-2.6, -7 + d);
  g.fill();
  g.strokeStyle = g.fillStyle = color;
  g.beginPath();
  g.moveTo(-9.6, -10 + d);
  g.quadraticCurveTo(-4, -8.8 + d, -1, -9.2 + d);
  g.quadraticCurveTo(1.4, -11.6 + d, 5, -10.6 + d);
  g.lineTo(3.4, -6.8 + d);
  g.lineTo(-2.4, -6.8 + d);
  g.closePath();
  g.fill();
  g.lineWidth = 1.3;
  line(g, [6, -8.6 + d], [10.6, -8.4 + d]);

  const hand: [number, number] = [4.4, -12.8 + d];
  // Stretched out they lie in the air behind the handlebars; over backwards they are close to the bike.
  const out = p.stretch;
  const hip = to([-3.4 - cheer * 1.4, -12.2 + d - 1.6 * a + c * 1.6 - cheer * 1.6 + p.tuck * 1.4], [-7.2, -17.4], out);
  const chest = to([1 - cheer * 3 + p.tuck, -17.6 + d - 1.6 * a + c * 2.2 - cheer * 2 + p.tuck * 2], [-0.8, -17.9], out);
  const head = to([3 - cheer * 3.4 + p.tuck, -21 + d - 1.4 * a + c * 2.4 - cheer * 2 + p.tuck * 2.4], [2.9, -19.8], out);
  g.strokeStyle = ink;
  line(g, [4.9, -11.4 + d], hand);
  g.lineWidth = 2.2;
  limb(g, hip, to([-0.6, -5 + d], [-16.2, -15.6], out), 4.6, 4.6, -1);
  if (out > 0.02) limb(g, hip, to([-0.6, -5 + d], [-15.4, -18.6], out), 4.6, 4.6, -1);
  g.strokeStyle = color;
  g.lineWidth = 3.4;
  line(g, hip, chest);
  g.strokeStyle = ink;
  g.lineWidth = 1.9;
  limb(g, chest, [lerp(hand[0], chest[0] + 6.2, cheer), lerp(hand[1], chest[1] - 3.4, cheer)], 3.6, 3.4, 1);
  // The helmet, its visor and its peak.
  g.fillStyle = color;
  dot(g, head[0], head[1], 2.9);
  g.fillStyle = ink;
  g.fillRect(head[0] + 0.6, head[1] - 1, 2.6, 1.7);
  g.strokeStyle = color;
  g.lineWidth = 1;
  line(g, [head[0] + 0.4, head[1] - 2.4], [head[0] + 4, head[1] - 2.9]);
  // Both hands are needed here: what is carried hangs behind the seat.
  dress(g, p, head, chest, p.costume === 'party' || p.costume === 'lantern' ? [-10.4, -11.4 + d] : hand);
}
