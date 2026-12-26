import { useEffect, useId, useMemo, useRef } from 'react';

/**
 * The "working on it" mark of the voice popup: a small blob in the brand greens that keeps
 * changing shape (a soft pentagon, an oval, an eight-petal bloom, a clover, a leaf) while it
 * turns, inside a ring whose gradient slowly circles. When the work is done the blob folds
 * away and a check draws itself in the same ring, so working and finished read as one object.
 *
 * Every shape is the same number of points, so one eases into the next point by point. Driven
 * from requestAnimationFrame rather than SMIL: an SVG <animate> added after the page has loaded
 * (as this one is, each session) does not reliably run.
 */

const POINTS = 64;
const R = 6.6; // blob radius in a 24-unit box: big enough to read the shape at a glance

type Shape = (t: number) => [number, number];

/** A round shape with k soft lobes of depth a. */
const lobes = (k: number, a: number, turn = 0): Shape => (t) => {
  const r = R * (1 + a * Math.cos(k * (t + turn)));
  return [r * Math.cos(t), r * Math.sin(t)];
};
/** An ellipse, tilted by `tilt` radians. */
const ellipse = (sx: number, sy: number, tilt = 0): Shape => (t) => {
  const x = R * sx * Math.cos(t);
  const y = R * sy * Math.sin(t);
  return [x * Math.cos(tilt) - y * Math.sin(tilt), x * Math.sin(tilt) + y * Math.cos(tilt)];
};

const SHAPES: Shape[] = [
  lobes(5, 0.14, -Math.PI / 2),
  ellipse(0.8, 1.12),
  lobes(8, 0.15),
  lobes(4, 0.26, Math.PI / 4),
  ellipse(1.18, 0.66, -0.6),
];

function pointsOf(shape: Shape): number[] {
  const out: number[] = [];
  for (let i = 0; i < POINTS; i++) {
    const [x, y] = shape((i / POINTS) * Math.PI * 2);
    out.push(12 + x, 12 + y);
  }
  return out;
}
function pathOf(pts: number[]): string {
  let d = '';
  for (let i = 0; i < pts.length; i += 2) d += (i ? 'L' : 'M') + pts[i].toFixed(2) + ' ' + pts[i + 1].toFixed(2);
  return d + 'Z';
}
const SHAPE_POINTS = SHAPES.map(pointsOf);
const INITIAL_PATH = pathOf(SHAPE_POINTS[0]);
/** Time per shape: it holds a moment, then eases into the next. */
const STEP_MS = 860;
const HOLD = 0.28;
const easeInOut = (x: number) => (x < 0.5 ? 4 * x * x * x : 1 - Math.pow(-2 * x + 2, 3) / 2);

const reducedMotion = () =>
  typeof window !== 'undefined' && window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;

export function VoiceBloom({ done = false, size = 20, checkClassName = '' }: { done?: boolean; size?: number; checkClassName?: string }) {
  const id = useId().replace(/:/g, '');
  const still = useMemo(reducedMotion, []);
  const pathRef = useRef<SVGPathElement | null>(null);
  const glowRef = useRef<SVGPathElement | null>(null);

  useEffect(() => {
    if (still || done) return;
    let raf = 0;
    const start = performance.now();
    const n = SHAPE_POINTS.length;
    const buf = new Array<number>(POINTS * 2);
    const tick = (now: number) => {
      const t = (now - start) / STEP_MS;
      const i = Math.floor(t) % n;
      const frac = t - Math.floor(t);
      const k = frac < HOLD ? 0 : easeInOut((frac - HOLD) / (1 - HOLD));
      const a = SHAPE_POINTS[i];
      const b = SHAPE_POINTS[(i + 1) % n];
      // Each change of shape swells a little and settles: it breathes between shapes.
      const s = 1 + 0.1 * Math.sin(Math.PI * k);
      for (let j = 0; j < buf.length; j++) buf[j] = 12 + (a[j] + (b[j] - a[j]) * k - 12) * s;
      const d = pathOf(buf);
      pathRef.current?.setAttribute('d', d);
      glowRef.current?.setAttribute('d', d);
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [still, done]);

  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      className={'vt-bloom shrink-0' + (done ? ' is-done' : '')}
      aria-hidden="true"
    >
      <defs>
        <linearGradient id={`${id}-fill`} x1="0" y1="0" x2="1" y2="1">
          <stop offset="0" stopColor="#6EE7B7" />
          <stop offset="0.5" stopColor="#2DD4BF" />
          <stop offset="1" stopColor="#60A5FA" />
        </linearGradient>
        <linearGradient id={`${id}-ring`} x1="0" y1="0" x2="1" y2="1">
          <stop offset="0" stopColor="#34D399" />
          <stop offset="0.45" stopColor="#99F6E4" />
          <stop offset="1" stopColor="#38BDF8" stopOpacity="0.3" />
        </linearGradient>
        {/* A soft glow behind the blob, so it reads on black. */}
        <filter id={`${id}-glow`} x="-50%" y="-50%" width="200%" height="200%">
          <feGaussianBlur stdDeviation="1.6" />
        </filter>
      </defs>

      {/* The ring: a slowly circling gradient while working, a calm solid green when done. */}
      <g className="vt-bloom-ring">
        <circle cx="12" cy="12" r="10.8" fill="none" stroke={`url(#${id}-ring)`} strokeWidth="1.9" />
        {/* A bright bead riding the ring. */}
        <circle cx="12" cy="1.2" r="1.25" fill="#ECFDF5" />
      </g>
      <circle className="vt-bloom-ring-done" cx="12" cy="12" r="10.8" fill="none" stroke="rgb(var(--c-hot))" strokeWidth="1.9" />

      {/* The blob: turns as it changes shape, so its gradient swirls. */}
      <g className="vt-bloom-blob">
        <g className="vt-bloom-spin">
          <path ref={glowRef} d={INITIAL_PATH} fill="#2DD4BF" opacity="0.55" filter={`url(#${id}-glow)`} />
          <path ref={pathRef} d={INITIAL_PATH} fill={`url(#${id}-fill)`} />
        </g>
      </g>

      {/* Done: the check draws itself where the blob was. */}
      <path
        className={'vt-bloom-check ' + checkClassName}
        d="M7.4 12.4l3.1 3.1 6-6.4"
        fill="none"
        stroke="currentColor"
        strokeWidth="2.2"
        strokeLinecap="round"
        strokeLinejoin="round"
        pathLength={1}
      />
    </svg>
  );
}
