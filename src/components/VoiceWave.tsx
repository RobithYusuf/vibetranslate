import { useEffect, useRef, type RefObject } from 'react';
import { css, mix, type Rgb } from '@/looks/draw';
import { newest } from '@/looks/look';
import { tintOf } from '@/looks/tint';
import { useSkin } from '@/skins/useSkin';

const BAR = 3;
const PITCH = 6;       // a bar and the gap after it
const STEP_MS = 55;    // a new bar this often: the wave runs at about 110 px a second
const FRAME_MS = 30;   // thirty pictures a second are enough for it
const LEAST = 0.07;    // a bar in silence, as a part of the height
const LOUD = 1;        // as loud as the meter goes

export type WaveMode = 'waits' | 'hears' | 'works' | 'done';

/**
 * The sound of the voice as it runs by, newest at the right: the big recording popup. It takes
 * its colour from the text around it. While the words are being written the last of it stays and
 * a light runs through; when they are there it lies down flat.
 */
export default function VoiceWave({ level, mode, className = '' }: {
  /** The sound now, 0 to 1, the noise of the room included. */
  level: RefObject<number>;
  mode: WaveMode;
  className?: string;
}) {
  const canvas = useRef<HTMLCanvasElement | null>(null);
  const past = useRef<number[]>([]);
  const height = useRef(1); // of the whole wave, on its way down once it is done
  const room = useRef(0.2); // what is heard when nobody speaks
  const [skin] = useSkin();

  useEffect(() => {
    const el = canvas.current;
    const g = el?.getContext('2d');
    if (!el || !g) return;
    const still = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    if (mode === 'waits') { past.current = []; height.current = 1; room.current = 0.2; }
    const color = getComputedStyle(el).color;
    const ink = (color.match(/[\d.]+/g) ?? ['245', '245', '247']).slice(0, 3).map(Number) as Rgb;
    const tint = tintOf(el, ink[0] > 128);
    const began = performance.now();
    let [pushed, drawn, smooth, frame] = [began, 0, 0, 0];

    const draw = (now: number) => {
      frame = requestAnimationFrame(draw);
      if (now - drawn < FRAME_MS) return;
      drawn = now;
      const [w, h, dpr] = [el.clientWidth, el.clientHeight, window.devicePixelRatio || 1];
      if (!w || !h) return;
      if (el.width !== Math.round(w * dpr)) { el.width = Math.round(w * dpr); el.height = Math.round(h * dpr); }
      const bars = Math.ceil(w / PITCH) + 1;
      if (mode === 'waits' || mode === 'hears') {
        const sound = mode === 'hears' ? level.current ?? 0 : 0;
        // The room is the quietest there was lately: down to it at once, up again only slowly.
        if (sound) room.current = Math.min(0.4, sound < room.current ? sound : room.current + (sound - room.current) * 0.003);
        const heard = Math.min(1, Math.max(0, (sound - room.current - 0.04) / (LOUD - room.current))) ** 1.3;
        smooth += (heard - smooth) * (heard > smooth ? 0.65 : 0.3);
        for (; now - pushed >= STEP_MS; pushed += STEP_MS) past.current.push(smooth);
        if (past.current.length > bars) past.current.splice(0, past.current.length - bars);
      }
      if (mode === 'done') height.current = Math.max(0, height.current - FRAME_MS / 320);
      const run = still || mode === 'works' || mode === 'done' ? 0 : Math.min(1, (now - pushed) / STEP_MS);
      const light = ((now - began) % 1500) / 1500 * 1.5 - 0.25;

      g.setTransform(dpr, 0, 0, dpr, 0, 0);
      g.clearRect(0, 0, w, h);
      g.strokeStyle = color;
      g.lineWidth = BAR;
      g.lineCap = 'round';
      for (let i = 0; i < bars; i++) {
        const x = w - BAR - (i + run - 1) * PITCH;
        if (x > w || x < -BAR) continue;
        const v = past.current[past.current.length - 1 - i] ?? 0;
        const tall = Math.max(LEAST, v * height.current) * h;
        // It fades out at the end it runs to.
        const edge = Math.min(1, Math.max(0, x / 56));
        const lit = mode === 'works' ? 0.3 + (still ? 0.3 : 0.7 * Math.exp(-(((x / w - light) / 0.12) ** 2))) : 1;
        g.globalAlpha = edge * lit * (v < 0.04 ? 0.45 : 1);
        if (tint) g.strokeStyle = css(mix(ink, tint.own, mode === 'works' ? Math.min(1, lit) * 0.9 : newest(x / w)));
        // A line with round ends: roundRect is missing in the older Safari of macOS 10.15 to 12.
        g.beginPath();
        const reach = Math.max(0.01, (tall - BAR) / 2);
        g.moveTo(x + BAR / 2, h / 2 - reach);
        g.lineTo(x + BAR / 2, h / 2 + reach);
        g.stroke();
      }
      if (mode === 'done' && !height.current) cancelAnimationFrame(frame);
    };
    frame = requestAnimationFrame(draw);
    return () => cancelAnimationFrame(frame);
  }, [mode, level, skin]);

  return <canvas ref={canvas} aria-hidden="true" className={`block ${className}`} />;
}
