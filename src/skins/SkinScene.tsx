import { useEffect, useRef } from 'react';
import { sceneOf } from './scenes';
import type { Skin } from './skins';

/** Thirty pictures a second: it is scenery, and it must not cost what the app's work needs. */
const FRAME_MS = 32;

/** The moving picture of a skin, as large as its place. It stands still while the window is not in front,
 *  is out of sight, or the system asks for less movement. */
export default function SkinScene({ skin, className = '', lively = false }: {
  skin: Skin;
  className?: string;
  /** Also while the window is not in front (the cards one chooses from). */
  lively?: boolean;
}) {
  const canvas = useRef<HTMLCanvasElement | null>(null);
  useEffect(() => {
    const el = canvas.current;
    const g = el?.getContext('2d');
    if (!el || !g) return;
    const scene = sceneOf(skin);
    const still = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    let last = 0, frame = 0, seen = true, size = '';
    const draw = (ms: number) => {
      const [w, h, dpr] = [el.clientWidth, el.clientHeight, Math.min(2, window.devicePixelRatio || 1)];
      if (!w || !h) return;
      if (size !== `${w} ${h} ${dpr}`) {
        size = `${w} ${h} ${dpr}`;
        el.width = Math.round(w * dpr);
        el.height = Math.round(h * dpr);
      }
      g.setTransform(dpr, 0, 0, dpr, 0, 0);
      scene.draw(g, w, h, ms);
    };
    // Something is going on in the first picture already. On a canvas of one point it costs next to nothing.
    const paper = document.createElement('canvas');
    paper.width = paper.height = 1;
    const ahead = paper.getContext('2d');
    if (ahead && el.clientWidth) for (let i = 0; i < 55; i++) scene.draw(ahead, el.clientWidth, el.clientHeight, 60);
    draw(16);
    if (still) return;
    const look = new IntersectionObserver(([e]) => { seen = e.isIntersecting; });
    look.observe(el);
    frame = requestAnimationFrame(function next(t) {
      frame = requestAnimationFrame(next);
      if (t - last < FRAME_MS || !seen || !(lively || document.hasFocus())) return;
      draw(last ? t - last : 16);
      last = t;
    });
    return () => { cancelAnimationFrame(frame); look.disconnect(); };
  }, [skin, lively]);
  return <canvas ref={canvas} aria-hidden="true" className={`block ${className}`} />;
}
