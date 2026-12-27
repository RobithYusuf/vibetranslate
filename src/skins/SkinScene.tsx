import { useEffect, useRef } from 'react';
import { everyPicture } from '@/utils/clock';
import { sceneOf } from './scenes';
import type { Skin } from './skins';

/** The moving picture of a skin, as large as its place. It stands still while it is out of sight, the window rests
 *  (utils/clock.ts), or the system asks for less movement. */
export default function SkinScene({ skin, className = '' }: { skin: Skin; className?: string }) {
  const canvas = useRef<HTMLCanvasElement | null>(null);
  useEffect(() => {
    const el = canvas.current;
    const g = el?.getContext('2d');
    if (!el || !g) return;
    const scene = sceneOf(skin);
    const still = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    let last = 0, size = '', stop = () => {};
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
    if (ahead && el.clientWidth) for (let i = 0; i < 55; i++) scene.draw(ahead, el.clientWidth, el.clientHeight, 60, true);
    draw(16);
    if (still) return;
    const go = () => {
      stop();
      last = 0;
      stop = everyPicture((t, speed) => {
        draw((last ? t - last : 16) * speed);
        last = t;
      });
    };
    const look = new IntersectionObserver((all) => { if (all[all.length - 1].isIntersecting) go(); else stop(); });
    look.observe(el);
    go();
    return () => { stop(); look.disconnect(); };
  }, [skin]);
  return <canvas ref={canvas} aria-hidden="true" className={`block ${className}`} />;
}
