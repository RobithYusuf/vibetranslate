import { clamp, ease, lerp } from './draw';

/** What the riders do in the air: over backwards, once round, the board alone, a hand on the board
 *  (the motorbike: its tail out), stretched out behind the bike, over the wings. */
export type Trick = 'flip' | 'spin' | 'kick' | 'grab' | 'fly' | 'roll';
/** What they do without leaving the wave: on the back wheel, low with a hand down, a hand up. */
export type Style = 'lean' | 'low' | 'wave';

/** How long each is in the air, and how high it goes of the room there is. */
const LONG: Record<Trick, number> = { flip: 640, spin: 540, kick: 440, grab: 580, fly: 660, roll: 520 };
const HIGH: Record<Trick, number> = { flip: 1, spin: 0.8, kick: 0.62, grab: 0.95, fly: 0.95, roll: 0.5 };
/** Nobody jumps out of standing still: down first, this long. */
export const READY_MS = 110;
export const STYLE_MS = 950;

/** One of them under way. `at`: ms since the feet left the ground, below 0 while getting ready. */
export interface Stunt { kind: Trick; at: number; long: number; high: number; from: number }

/** `force`, 0 to 1: how loud it was. A flip needs its whole height, whatever the voice. */
export const stunt = (kind: Trick, room: number, force = 1): Stunt => {
  const k = kind === 'flip' ? lerp(0.85, 1, force) : lerp(0.55, 1, force);
  return { kind, at: -READY_MS, long: LONG[kind] * lerp(0.86, 1, k), high: room * HIGH[kind] * k, from: 0 };
};

/** How far round, 0 to 1: slow to begin, fast while they are small, and there before the ground is. */
export const turned = (u: number): number => {
  const k = clamp((u - 0.07) / 0.8);
  return k * k * k * (k * (6 * k - 15) + 10);
};
/** How small they make themselves: long at the start, small in the middle, long again to land. */
export const held = (u: number): number => ease((u - 0.08) / 0.22) * (1 - ease((u - 0.64) / 0.24));

/** How much a voice asks for: 0 a style on the wave, 1 a small trick, 2 a big one. Who speaks quietly is
 *  measured by what is usual for them. */
export const asksFor = (peak: number, usual: number): 0 | 1 | 2 =>
  peak > 0.76 || (peak > 0.5 && peak > usual + 0.22) ? 2 : peak > 0.63 || (peak > 0.4 && peak > usual + 0.12) ? 1 : 0;
