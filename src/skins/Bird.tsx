import { useEffect, useRef, useState, type CSSProperties } from 'react';
import christmas from './birds/christmas.webp';
import emerald from './birds/emerald.webp';
import gold from './birds/gold.webp';
import newyear from './birds/newyear.webp';
import ocean from './birds/ocean.webp';
import ramadan from './birds/ramadan.webp';
import rose from './birds/rose.webp';
import sunset from './birds/sunset.webp';
import type { Skin } from './skins';

const BIRD: Record<Skin, string> = { emerald, ocean, sunset, rose, gold, christmas, newyear, ramadan };

/** Thirty pictures a second, as the scenery behind it. */
const FRAME_MS = 32;
let birds = 0;

/**
 * The bird of the logo, dressed for the skin. The picture is there at once and floats (skins.css). With `body`
 * a bird with a real body takes its place as soon as it is ready: the same picture from the front, but it turns,
 * beats its wings and blinks. `alive`, it also looks at the mouse, and goes round once when it is clicked.
 */
export default function Bird({ skin, className = '', alive = false, body = alive }: { skin: Skin; className?: string; alive?: boolean; body?: boolean }) {
  const box = useRef<HTMLSpanElement>(null), canvas = useRef<HTMLCanvasElement>(null), jump = useRef<(() => void) | null>(null);
  const mouse = useRef({ x: 0, y: 0 });
  const [turns, setTurns] = useState(0);
  const [place, setPlace] = useState<CSSProperties | null>(null);

  useEffect(() => {
    if (!alive || window.matchMedia('(prefers-reduced-motion: reduce)').matches) return;
    let frame = 0;
    const look = (e: MouseEvent) => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => {
        const el = box.current;
        const r = el?.getBoundingClientRect();
        if (!el || !r?.width) return;
        const side = (v: number, half: number) => Math.max(-1, Math.min(1, v / half));
        mouse.current = { x: side(e.clientX - r.left - r.width / 2, 420), y: side(e.clientY - r.top - r.height / 2, 420) };
        el.style.setProperty('--px', mouse.current.x.toFixed(3));
        el.style.setProperty('--py', mouse.current.y.toFixed(3));
      });
    };
    window.addEventListener('mousemove', look, { passive: true });
    return () => { cancelAnimationFrame(frame); window.removeEventListener('mousemove', look); };
  }, [alive]);

  useEffect(() => {
    if (!body || window.matchMedia('(prefers-reduced-motion: reduce)').matches) return;
    const key = `bird${++birds}`;
    let gone = false, frame = 0, leave = () => {};
    void (async () => {
      const [{ theStage, ROOM }, { bookOf, fileOf }] = await Promise.all([import('./bird3d/stage'), import('./bird3d/files')]);
      const stage = theStage(), book = bookOf(skin);
      if (!stage || gone) return;
      await stage.enter(key, skin, book, fileOf);
      leave = () => stage.leave(key);
      const el = canvas.current, g = el?.getContext('2d');
      if (gone || !el || !g) return leave();
      // The drawing is larger than the picture, for the wings; laid so that the bird stands where the picture stood.
      const [x0, y0, x1, y1] = book.seen, start = (book.size * (1 - ROOM)) / 2, share = (v: number, of: number) => `${((v / of) * 100).toFixed(2)}%`;
      setPlace({ left: share(start - x0, x1 - x0), top: share(start - y0, y1 - y0), width: share(book.size * ROOM, x1 - x0) });
      jump.current = () => stage.tumble(key);
      let last = 0, time = 0, seen = true, shown = false;
      const look = new IntersectionObserver(([e]) => { seen = e.isIntersecting; });
      look.observe(el);
      leave = () => { look.disconnect(); jump.current = null; stage.leave(key); };
      frame = requestAnimationFrame(function next(ms) {
        frame = requestAnimationFrame(next);
        if (ms - last < FRAME_MS || !seen || (shown && alive && !document.hasFocus())) return;
        const dt = last ? Math.min(0.1, (ms - last) / 1000) : 0.016, size = Math.round(el.clientWidth * Math.min(2, window.devicePixelRatio || 1));
        last = ms;
        if (!size) return;
        if (el.width !== size) el.width = el.height = size;
        if (!stage.draw(key, g, size, (time += dt), dt, mouse.current)) { cancelAnimationFrame(frame); setPlace(null); return; }
        if (!shown) { shown = true; box.current?.classList.add('has-body'); }
      });
    })().catch(() => { /* the picture stays */ });
    const el = box.current;
    return () => { gone = true; cancelAnimationFrame(frame); leave(); el?.classList.remove('has-body'); setPlace(null); };
  }, [skin, body, alive]);

  return (
    <span ref={box} aria-hidden="true" onClick={alive ? () => (jump.current ? jump.current() : setTurns((n) => n + 1)) : undefined} className={`vt-bird select-none ${alive ? 'is-alive' : 'pointer-events-none'} ${className}`}>
      <span className="vt-bird-depth">
        <img key={turns} src={BIRD[skin]} alt="" draggable={false} className={`block w-full ${turns ? 'vt-bird-round' : ''}`} />
      </span>
      {body && <canvas ref={canvas} width={1} height={1} style={place ?? { width: 1 }} className="pointer-events-none absolute aspect-square max-w-none" />}
    </span>
  );
}
