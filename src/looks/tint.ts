import type { Skin } from '@/skins/skins';
import type { Costume, Rgb } from './draw';

const COSTUME: Partial<Record<Skin, Costume>> = { ocean: 'snorkel', sunset: 'shades', rose: 'flower', gold: 'tophat', christmas: 'santa', newyear: 'party', ramadan: 'lantern' };

/** The colours a theme gives to what moves in the popup. The usual green one has none: it stays as it is. */
export interface Tint {
  /** Of the newest bars, of the bird, and of what is done. */
  own: Rgb;
  glow: Rgb;
  /** The other colour, for what is translated and for the water. */
  second: Rgb;
  costume?: Costume;
}

const rgb = (v: string): Rgb => v.trim().split(/\s+/).map(Number) as Rgb;

/** Read from the page, so that a new theme needs nothing here. `dark`: the popup is. */
export function tintOf(el: Element, dark: boolean): Tint | null {
  const skin = el.closest<HTMLElement>('[data-skin]')?.dataset.skin;
  if (!skin || skin === 'emerald') return null;
  const style = getComputedStyle(el);
  const [hot, accent, pressed] = ['hot', 'accent', 'pressed'].map((n) => rgb(style.getPropertyValue(`--c-${n}`)));
  if ([hot, accent, pressed].some((c) => c.length !== 3 || c.some(Number.isNaN))) return null;
  const costume = COSTUME[skin as Skin];
  return dark ? { own: hot, glow: hot, second: pressed, costume } : { own: accent, glow: hot, second: hot, costume };
}
