import { getFont, getPalette, getStyle, isAnimationId, isFontId, isPaletteId, isStyleId, type Align, type AnimationId, type Colors, type FontChoice, type PaletteChoice, type Position, type StyleId } from './design.ts';

/** How the overlay looks, as the user chose it. */
export interface Look {
  style: StyleId;
  animation: AnimationId;
  font: FontChoice;
  palette: PaletteChoice;
  align: Align;
  position: Position;
  /** Its place when that is free, in hundredths: 0 lies at the left or upper edge, 100 at the other one. */
  at: { x: number; y: number };
  /** Then a new line begins. */
  wordsPerLine: number;
  /** Nobody speaks: gone after this long. */
  clearAfterMs: number;
  /** In a picture of 1920 by 1080. */
  fontSize: number;
  uppercase: boolean;
  /** The newest word stands out. */
  marks: boolean;
}

export const DEFAULT_LOOK: Readonly<Look> = {
  style: 'tegas', animation: 'pop', font: 'auto', palette: 'auto', align: 'center', position: 'bottom', at: { x: 50, y: 88 },
  wordsPerLine: 5, clearAfterMs: 2000, fontSize: 72, uppercase: false, marks: true,
};

export const RANGES = { wordsPerLine: [1, 10], clearAfterMs: [500, 6000], fontSize: [32, 160] } as const;

function placeOf(v: unknown): Look['at'] {
  const s = (v !== null && typeof v === 'object' ? v : {}) as Record<string, unknown>, d = DEFAULT_LOOK.at;
  const part = (n: unknown, or: number) => (typeof n === 'number' && Number.isFinite(n) ? Math.min(100, Math.max(0, Math.round(n * 10) / 10)) : or);
  return { x: part(s.x, d.x), y: part(s.y, d.y) };
}

/** Whatever was stored, as a look that can be drawn. */
export function lookOf(v: unknown): Look {
  const s = (v !== null && typeof v === 'object' ? v : {}) as Record<string, unknown>, d = DEFAULT_LOOK;
  const number = (k: keyof typeof RANGES) => {
    const n = s[k];
    return typeof n === 'number' && Number.isFinite(n) ? Math.min(RANGES[k][1], Math.max(RANGES[k][0], Math.round(n))) : d[k];
  };
  const one = <T extends string>(x: unknown, of: readonly T[], or: T): T => (of.includes(x as T) ? (x as T) : or);
  return {
    style: isStyleId(s.style) ? s.style : d.style,
    animation: isAnimationId(s.animation) ? s.animation : d.animation,
    font: s.font === 'auto' || isFontId(s.font) ? s.font : d.font,
    palette: s.palette === 'auto' || isPaletteId(s.palette) ? s.palette : d.palette,
    align: one(s.align, ['left', 'center', 'right'], d.align),
    position: one(s.position, ['top', 'middle', 'bottom', 'free'], d.position),
    at: placeOf(s.at),
    wordsPerLine: number('wordsPerLine'),
    clearAfterMs: number('clearAfterMs'),
    fontSize: number('fontSize'),
    uppercase: typeof s.uppercase === 'boolean' ? s.uppercase : d.uppercase,
    marks: typeof s.marks === 'boolean' ? s.marks : d.marks,
  };
}

export const colorsOf = (l: Look): Colors => (l.palette === 'auto' ? getStyle(l.style) : getPalette(l.palette)).colors;

function clear(hex: string, alpha: number): string {
  const n = Number.parseInt(hex.slice(1), 16);
  return `rgba(${(n >> 16) & 255}, ${(n >> 8) & 255}, ${n & 255}, ${alpha})`;
}

/** The styles read nothing but these, so that any colours and letters go with any of them. Worked out here
 *  and not with color-mix: the browser inside OBS 28 to 30 does not know it. */
export function variables(l: Look): Record<string, string> {
  const style = getStyle(l.style), font = getFont(l.font === 'auto' ? style.font : l.font), c = colorsOf(l);
  return {
    '--cap-x': `${l.at.x}%`, '--cap-y': `${l.at.y}%`,
    '--cap-size': `${l.fontSize}px`, '--cap-font': font.family, '--cap-font-scale': String(font.scale), '--cap-weight': String(font.weight),
    '--cap-text': c.text, '--cap-accent': c.accent, '--cap-stroke': c.stroke, '--cap-stroke-soft': clear(c.stroke, 0.55), '--cap-box': clear(c.box, style.boxAlpha),
  };
}
