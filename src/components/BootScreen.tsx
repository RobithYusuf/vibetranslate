import { useEffect, useRef, useState } from 'react';
import { ACTS, UNITS, drawWings } from '@/boot/wings';
import { useI18n } from '@/i18n';
import logoMark from '@/assets/logo-mark.png';

/** The canvas, in CSS pixels, and how large a logo unit is in it. The icon in it is 256 wide. */
const W = 380;
const H = 300;
const SCALE = 0.5;
/** The flight to the sidebar. */
const FLIGHT = 640;
/** Waiting gets words only when it lasts. */
const WORDS_AFTER = 2200;
const WORDS = ['Starting…', 'Memulai…', '起動中…', 'Iniciando…', '시작하는 중…', 'Démarrage…'];

/** Rust sets this on the first Settings window of a run: later ones open without the show. */
export const firstOpen = () => (window as { __VT_FIRST_OPEN__?: boolean }).__VT_FIRST_OPEN__ === true;

const still = () => window.matchMedia('(prefers-reduced-motion: reduce)').matches;
/** Page pixels per CSS pixel: Text size zooms the page, and engines differ in what they report. */
const zoomOf = (el: HTMLElement) => el.getBoundingClientRect().width / Math.max(1, el.offsetWidth);

/**
 * What is shown until the app is ready (see boot/wings.ts), on top of the page it hides.
 * `ready`: the page beneath is drawn. `onStill`: the logo has formed, so the page may be built now
 * without a stutter showing. `onLeave`: the page is being uncovered. `onGone`: remove this.
 */
export default function BootScreen({ intro, ready, onStill, onLeave, onGone }: {
  intro: boolean;
  ready: boolean;
  onStill: () => void;
  onLeave: () => void;
  onGone: () => void;
}) {
  const { t } = useI18n();
  const screen = useRef<HTMLDivElement>(null);
  const slide = useRef<HTMLDivElement>(null);
  const lift = useRef<HTMLDivElement>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  const leaving = useRef(0);
  const [formed, setFormed] = useState(() => !intro || still());
  const [word, setWord] = useState(-1);
  const calls = useRef({ onStill, onLeave, onGone });
  calls.current = { onStill, onLeave, onGone };

  // Draw. Without the show, the finished logo simply fades in.
  useEffect(() => {
    const c = canvas.current;
    const ctx = c?.getContext('2d');
    if (!c || !ctx) return;
    const quiet = still();
    const show = intro && !quiet;
    let begin = performance.now() - ACTS.formed;
    const icon = new Image();
    icon.src = logoMark;
    const dpr = Math.min(2, window.devicePixelRatio || 1) * zoomOf(c);
    c.width = Math.round(W * dpr);
    c.height = Math.round(H * dpr);
    let frame = 0;
    const wipe = () => { ctx.setTransform(1, 0, 0, 1, 0, 0); ctx.clearRect(0, 0, c.width, c.height); };
    const wings = (t: number, home: number) => {
      wipe();
      ctx.setTransform(dpr * SCALE, 0, 0, dpr * SCALE, (dpr * (W - UNITS * SCALE)) / 2, (dpr * (H - UNITS * SCALE)) / 2);
      drawWings(ctx, t, home, { dark: document.documentElement.dataset.theme !== 'light', icon: icon.complete ? icon : null });
    };
    const draw = () => {
      const now = performance.now();
      wings(quiet ? ACTS.formed : now - begin, leaving.current ? Math.min(1, (now - leaving.current) / 430) : 0);
      if (show && now - begin >= ACTS.formed) setFormed(true);
      if (!quiet) frame = requestAnimationFrame(draw);
    };
    if (show) {
      // In a window that has just been opened the first drawing is slow. It is made and wiped before the
      // clock starts, or the beginning of the show would be skipped.
      wings(ACTS.fill, 0);
      wipe();
      frame = requestAnimationFrame(() => { frame = requestAnimationFrame(() => { begin = performance.now(); draw(); }); });
    } else draw();
    return () => cancelAnimationFrame(frame);
  }, [intro]);

  // A key or a click ends the show early: nobody has to wait for it. The timer is for a window that is
  // not drawn, because it is hidden.
  useEffect(() => {
    if (formed) return;
    const end = () => setFormed(true);
    const timer = setTimeout(end, ACTS.formed + 600);
    window.addEventListener('pointerdown', end);
    window.addEventListener('keydown', end);
    return () => { clearTimeout(timer); window.removeEventListener('pointerdown', end); window.removeEventListener('keydown', end); };
  }, [formed]);
  useEffect(() => { if (formed) calls.current.onStill(); }, [formed]);

  useEffect(() => {
    if (ready) return;
    let next = setTimeout(function say() { setWord((n) => n + 1); next = setTimeout(say, 1500); }, WORDS_AFTER);
    return () => clearTimeout(next);
  }, [ready]);

  // The logo flies to where it lives in the page beneath, and lands on it.
  useEffect(() => {
    if (!formed || !ready) return;
    const from = canvas.current;
    if (!from) return;
    const home = [...document.querySelectorAll<HTMLElement>('[data-vt-home]')].reverse().find((el) => el.getBoundingClientRect().width > 0);
    calls.current.onLeave();
    leaving.current = performance.now();
    const quiet = still() || !home;
    const ease = 'cubic-bezier(0.2, 0, 0, 1)';
    screen.current?.querySelector('[data-cover]')?.animate([{ opacity: 1 }, { opacity: 0 }], { duration: quiet ? 200 : 380, delay: quiet ? 0 : 90, easing: 'ease-out', fill: 'both' });
    if (quiet) from.animate([{ opacity: 1 }, { opacity: 0 }], { duration: 200, fill: 'both' });
    else {
      const [a, b, zoom] = [from.getBoundingClientRect(), home.getBoundingClientRect(), zoomOf(from)];
      const dx = (b.left + b.width / 2 - a.left - a.width / 2) / zoom;
      const dy = (b.top + b.height / 2 - a.top - a.height / 2) / zoom;
      const size = b.width / zoom / (UNITS * SCALE);
      home.style.visibility = 'hidden';
      // Sideways and upward on different curves, so that it travels in an arc.
      slide.current?.animate([{ transform: 'none' }, { transform: `translateX(${dx}px)` }], { duration: FLIGHT, easing: 'cubic-bezier(0.45, 0, 0.1, 1)', fill: 'both' });
      lift.current?.animate([{ transform: 'none' }, { transform: `translateY(${dy}px) scale(${size})` }], { duration: FLIGHT, easing: 'cubic-bezier(0.3, 0, 0.15, 1)', fill: 'both' });
    }
    const land = setTimeout(() => {
      if (home) {
        home.style.visibility = '';
        if (!quiet) (home.parentElement ?? home).animate([{ transform: 'scale(1)' }, { transform: 'scale(1.12)', offset: 0.35 }, { transform: 'scale(1)' }], { duration: 320, easing: ease });
      }
      calls.current.onGone();
    }, quiet ? 200 : FLIGHT);
    return () => { clearTimeout(land); if (home) home.style.visibility = ''; };
  }, [formed, ready]);

  return (
    <div ref={screen} className={`fixed inset-0 z-[100] ${formed && ready ? 'pointer-events-none' : ''}`} role="status" aria-label={t('starting')}>
      <div data-cover className="absolute inset-0 bg-window" data-tauri-drag-region />
      <div className="pointer-events-none absolute inset-0 grid place-items-center overflow-hidden">
        <div ref={slide} className={intro ? '' : 'vt-fade'}>
          <div ref={lift}>
            <canvas ref={canvas} aria-hidden="true" className="block" style={{ width: W, height: H }} />
          </div>
        </div>
        {word >= 0 && !ready && (
          // The wait is said in one language after another: this is a translator, after all.
          <p key={word} aria-hidden="true" className="vt-boot-word absolute left-0 right-0 top-1/2 mt-[118px] text-center text-[13px] text-ink-2">
            {word === 0 ? t('starting') : WORDS.filter((w) => w !== t('starting'))[(word - 1) % (WORDS.length - 1)]}
          </p>
        )}
      </div>
    </div>
  );
}
