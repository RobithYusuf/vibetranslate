import { useEffect, useRef, type RefObject } from 'react';
import { LookRun, type Act, type Added } from '@/looks/look';
import type { Rgb } from '@/looks/draw';
import { tintOf } from '@/looks/tint';
import { throwOut } from '@/services/fall';
import { useSkin } from '@/skins/useSkin';
import { everyPicture } from '@/utils/clock';

/** Sixty pictures a second at most: somebody who rides moves too fast for thirty. */
const FRAME_MS = 15;

const rgbOf = (color: string): Rgb => (color.match(/[\d.]+/g) ?? ['245', '245', '247']).slice(0, 3).map(Number) as Rgb;

/** A text is translated: nobody speaks, but there has to be a wave to ride on. */
const quietly = (t: number): number => Math.max(0, 0.42 + 0.3 * Math.sin(t / 130) * Math.sin(t / 410) + 0.22 * Math.sin(t / 67 + 1));

/** The recording popup with one of the looks of Settings › Appearance (looks/look.ts), in the place of the
 *  wave (VoiceWave) or, `small`, of the few bars in the notch. It takes its ink from the text around it.
 *  Without a `level` it is the popup of a text that is being translated, and on its way already when that opens. */
export default function PopupLook({ look, level, act, small = false, sample = false, className = '', onFallen }: {
  look: Added;
  /** The sound now, 0 to 1, the noise of the room included. */
  level?: RefObject<number>;
  act: Act;
  small?: boolean;
  /** Only shown to be chosen, in Settings: with everything else there, and it rests with it. */
  sample?: boolean;
  className?: string;
  /** `act` is 'falls', and it is gone. */
  onFallen?: () => void;
}) {
  const canvas = useRef<HTMLCanvasElement | null>(null);
  const now = useRef(act);
  now.current = act;
  const gone = useRef(onFallen);
  gone.current = onFallen;
  const [skin] = useSkin();

  useEffect(() => {
    const el = canvas.current;
    const g = el?.getContext('2d');
    if (!el || !g) return;
    const ink = rgbOf(getComputedStyle(el).color);
    const run = new LookRun(look, small, tintOf(el, ink[0] > 128));
    let last = performance.now(), drawn = 0, falling = false, told = false;
    const draw = (t: number) => {
      const [w, h, dpr] = [el.clientWidth, el.clientHeight, window.devicePixelRatio || 1];
      if (!w || !h) return;
      if (el.width !== Math.round(w * dpr) || el.height !== Math.round(h * dpr)) {
        el.width = Math.round(w * dpr);
        el.height = Math.round(h * dpr);
      }
      g.setTransform(dpr, 0, 0, dpr, 0, 0);
      if (!level && !drawn) for (let i = 0; i < 150; i++) run.draw(g, w, h, 'hears', quietly(i * 16.7), 16.7, ink);
      if (now.current === 'falls' && !falling) {
        falling = run.holds = true;
        // It may come into the picture only now, after the words were looked for.
        if (!drawn) for (let i = 0; i < 90; i++) run.draw(g, w, h, 'hears', 0.2, 16.7, ink);
        run.draw(g, w, h, 'falls', 0, 0, ink);
        void throwOut(run.tumble, el).then((outside) => run.release(outside));
      }
      run.draw(g, w, h, now.current, level ? level.current ?? 0 : now.current === 'done' ? 0 : quietly(t), t - last, ink);
      last = t;
      drawn++;
      if (run.fallen && !told) { told = true; gone.current?.(); }
    };
    if (sample) return everyPicture(draw);
    let frame = requestAnimationFrame(function next(t) {
      frame = requestAnimationFrame(next);
      if (t - last >= FRAME_MS) draw(t);
    });
    return () => cancelAnimationFrame(frame);
  }, [look, small, sample, level, skin]);

  return <canvas ref={canvas} aria-hidden="true" className={`block ${className}`} />;
}
