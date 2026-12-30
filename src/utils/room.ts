/**
 * How wide the settings window is for what stands in it: large text is CSS zoom on the page, and a media query knows
 * nothing of it. So the pages ask for a class on <html> instead (`w880:` in Tailwind: at least 880 px of room, `u880:`
 * less than that; tailwind.config.js has the same list).
 */
const STEPS = [620, 700, 720, 760, 820, 880, 940, 980];
export const ROOM = 'vt-room';

export const roomWidth = (): number => window.innerWidth / (Number((document.body.style as CSSStyleDeclaration & { zoom?: string }).zoom) || 1);

/** After the window or the size of the text has changed. */
export function tellRoom(): void {
  const w = roomWidth();
  for (const n of STEPS) document.documentElement.classList.toggle(`w${n}`, w >= n);
  window.dispatchEvent(new Event(ROOM));
}
