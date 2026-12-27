import { useEffect, useRef, type RefObject } from 'react';
import { Weather } from '@/looks/weather';
import { useSkin } from '@/skins/useSkin';
import { everyPicture } from '@/utils/clock';

/** The air of the theme behind what the voice popup shows (looks/weather.ts). Nothing with the usual one. */
export default function PopupWeather({ level, className = '' }: { level: RefObject<number>; className?: string }) {
  const [skin] = useSkin();
  const canvas = useRef<HTMLCanvasElement | null>(null);
  useEffect(() => {
    const el = canvas.current;
    const g = el?.getContext('2d');
    if (skin === 'emerald' || !el || !g || window.matchMedia('(prefers-reduced-motion: reduce)').matches) return;
    const air = new Weather(skin);
    let last = performance.now(), size = '';
    return everyPicture((t) => {
      const [w, h, dpr] = [el.clientWidth, el.clientHeight, Math.min(2, window.devicePixelRatio || 1)];
      if (!w || !h) return;
      if (size !== `${w} ${h} ${dpr}`) {
        size = `${w} ${h} ${dpr}`;
        el.width = Math.round(w * dpr);
        el.height = Math.round(h * dpr);
      }
      g.setTransform(dpr, 0, 0, dpr, 0, 0);
      air.draw(g, w, h, level.current ?? 0, t - last);
      last = t;
    });
  }, [skin, level]);
  return skin === 'emerald' ? null : <canvas ref={canvas} aria-hidden="true" className={`pointer-events-none absolute inset-0 h-full w-full ${className}`} />;
}
