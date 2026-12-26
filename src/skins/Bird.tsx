import { useEffect, useRef, useState } from 'react';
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

/**
 * The bird of the logo, dressed for the skin (skins.css moves it). It floats and breathes; `alive`, it also
 * turns towards the mouse as something with depth would, and goes round once when it is clicked.
 */
export default function Bird({ skin, className = '', alive = false }: { skin: Skin; className?: string; alive?: boolean }) {
  const box = useRef<HTMLSpanElement>(null);
  const [turns, setTurns] = useState(0);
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
        el.style.setProperty('--px', side(e.clientX - r.left - r.width / 2, 420).toFixed(3));
        el.style.setProperty('--py', side(e.clientY - r.top - r.height / 2, 420).toFixed(3));
      });
    };
    window.addEventListener('mousemove', look, { passive: true });
    return () => { cancelAnimationFrame(frame); window.removeEventListener('mousemove', look); };
  }, [alive]);
  return (
    <span ref={box} aria-hidden="true" onClick={alive ? () => setTurns((n) => n + 1) : undefined} className={`vt-bird select-none ${alive ? 'is-alive' : 'pointer-events-none'} ${className}`}>
      <span className="vt-bird-depth">
        <img key={turns} src={BIRD[skin]} alt="" draggable={false} className={`block w-full ${turns ? 'vt-bird-round' : ''}`} />
      </span>
    </span>
  );
}
