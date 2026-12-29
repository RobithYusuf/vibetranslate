import { useLayoutEffect, useState, type RefObject } from 'react';

/** Text size zooms the page (App.tsx). What the mouse and getBoundingClientRect say is then larger than the numbers a
 *  page is laid out with; clientWidth and offsetWidth are not. Divide by this to get from the one to the other. */
export const zoomOf = (el: HTMLElement): number => el.getBoundingClientRect().width / Math.max(1, el.offsetWidth) || 1;

/** How large something is, in the numbers it is laid out with. */
export function useSize(ref: RefObject<HTMLElement | null>): { w: number; h: number } {
  const [size, setSize] = useState({ w: 0, h: 0 });
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const look = () => setSize((s) => (s.w === el.clientWidth && s.h === el.clientHeight ? s : { w: el.clientWidth, h: el.clientHeight }));
    const see = new ResizeObserver(look);
    see.observe(el);
    look();
    return () => see.disconnect();
  }, [ref]);
  return size;
}

/** The height that is left below something down to the foot of the page it scrolls in, at least `least`. Measured, not
 *  counted with vh: that does not know the text size. */
export function useRest(ref: RefObject<HTMLElement | null>, least: number, again: unknown): number {
  const [height, setHeight] = useState(least);
  useLayoutEffect(() => {
    const el = ref.current, page = el?.closest<HTMLElement>('.overflow-y-auto');
    if (!el || !page) return;
    const look = () => {
      const top = (el.getBoundingClientRect().top - page.getBoundingClientRect().top) / zoomOf(page) + page.scrollTop;
      setHeight(Math.max(least, Math.floor(page.clientHeight - top - (parseFloat(getComputedStyle(page).paddingBottom) || 0))));
    };
    const see = new ResizeObserver(look);
    see.observe(page);
    // What stands above it may wrap into a second row.
    if (el.parentElement) see.observe(el.parentElement);
    look();
    return () => see.disconnect();
  }, [ref, least, again]);
  return height;
}
