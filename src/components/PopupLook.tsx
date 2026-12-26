import { useEffect, useRef, type RefObject } from 'react';
import { LookRun, type Act, type Added } from '@/looks/look';
import type { Rgb } from '@/looks/draw';
import { tintOf } from '@/looks/tint';
import { useSkin } from '@/skins/useSkin';

/** Sixty pictures a second at most: somebody who rides moves too fast for thirty. */
const FRAME_MS = 15;

const rgbOf = (color: string): Rgb => (color.match(/[\d.]+/g) ?? ['245', '245', '247']).slice(0, 3).map(Number) as Rgb;

/** The recording popup with one of the looks of Settings › Appearance (looks/look.ts), in the place of the
 *  wave (VoiceWave) or, `small`, of the few bars in the notch. It takes its ink from the text around it. */
export default function PopupLook({ look, level, act, small = false, className = '' }: {
  look: Added;
  /** The sound now, 0 to 1, the noise of the room included. */
  level: RefObject<number>;
  act: Act;
  small?: boolean;
  className?: string;
}) {
  const canvas = useRef<HTMLCanvasElement | null>(null);
  const now = useRef(act);
  now.current = act;
  const [skin] = useSkin();

  useEffect(() => {
    const el = canvas.current;
    const g = el?.getContext('2d');
    if (!el || !g) return;
    const ink = rgbOf(getComputedStyle(el).color);
    const run = new LookRun(look, small, tintOf(el, ink[0] > 128));
    let last = performance.now(), drawn = 0;
    let frame = requestAnimationFrame(function draw(t) {
      frame = requestAnimationFrame(draw);
      if (t - last < FRAME_MS) return;
      // With another app in front it stands still, but never empty: a few seconds of it are drawn in any case.
      if (drawn > 120 && document.documentElement.classList.contains('vt-away')) return;
      const [w, h, dpr] = [el.clientWidth, el.clientHeight, window.devicePixelRatio || 1];
      if (!w || !h) return;
      if (el.width !== Math.round(w * dpr) || el.height !== Math.round(h * dpr)) {
        el.width = Math.round(w * dpr);
        el.height = Math.round(h * dpr);
      }
      g.setTransform(dpr, 0, 0, dpr, 0, 0);
      run.draw(g, w, h, now.current, level.current ?? 0, t - last, ink);
      last = t;
      drawn++;
    });
    return () => cancelAnimationFrame(frame);
  }, [look, small, level, skin]);

  return <canvas ref={canvas} aria-hidden="true" className={`block ${className}`} />;
}
