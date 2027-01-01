import { useEffect, useState } from 'react';

/** Before the first round hardly anything: a page that stands still looks as if nothing came. */
const FIRST = 250;
const REST = 1000;
const COME = 300;
const PRESS = 90;
const SWEEP = 950;
const STAY = 1500;

type Now = { from: number; pointer: boolean; down: boolean };

/**
 * Shows what "select the text" means, on the text itself: a pointer goes down behind the last
 * letter and is dragged to the first, and a dark block grows over the letters. Drawn over a field
 * with the same type and padding.
 */
export default function SelectShow({ text, onDown, className = '' }: {
  text: string;
  /** The mouse button is held. */
  onDown: (down: boolean) => void;
  className?: string;
}) {
  const [now, setNow] = useState<Now>({ from: text.length, pointer: false, down: false });
  useEffect(() => {
    const none: Now = { from: text.length, pointer: false, down: false };
    const still = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    let frame = 0;
    let timer: ReturnType<typeof setTimeout>;
    const show = (n: Now) => { setNow(n); onDown(n.down); };
    const after = (ms: number, then: () => void) => { timer = setTimeout(then, ms); };
    const sweep = () => {
      const t0 = performance.now();
      const step = () => {
        const x = Math.min(1, (performance.now() - t0) / SWEEP);
        // Off at once, slower towards the end: the block must not wait behind the button.
        const eased = 1 - (1 - x) ** 1.8;
        show({ from: Math.round(text.length * (1 - eased)), pointer: true, down: true });
        if (x < 1) frame = requestAnimationFrame(step);
        else after(250, () => { show({ from: 0, pointer: true, down: false }); after(STAY, () => round()); });
      };
      step();
    };
    const round = (rest = REST) => {
      show(none);
      after(rest, () => {
        if (still) { show({ from: 0, pointer: false, down: false }); after(STAY, () => round()); return; }
        show({ ...none, pointer: true });
        after(COME, () => { show({ ...none, pointer: true, down: true }); after(PRESS, sweep); });
      });
    };
    round(FIRST);
    return () => { clearTimeout(timer); cancelAnimationFrame(frame); onDown(false); };
  }, [text, onDown]);

  return (
    <div aria-hidden="true" className={`pointer-events-none absolute inset-x-0 top-0 select-none whitespace-pre-wrap break-words text-transparent ${className}`}>
      {text.slice(0, now.from)}
      <span className="relative">
        <svg viewBox="0 0 12 22" className={`vt-select-pointer absolute left-[-7px] top-[-1px] h-[26px] w-[14px] ${now.pointer ? 'is-here' : ''} ${now.down ? 'is-down' : ''}`}>
          <path d="M2 1.5c2 0 4 .6 4 2.4v14.2c0 1.8-2 2.4-4 2.4M10 1.5c-2 0-4 .6-4 2.4v14.2c0 1.8 2 2.4 4 2.4" />
          <path d="M2 1.5c2 0 4 .6 4 2.4v14.2c0 1.8-2 2.4-4 2.4M10 1.5c-2 0-4 .6-4 2.4v14.2c0 1.8 2 2.4 4 2.4" />
        </svg>
      </span>
      <span className="vt-select-block">{text.slice(now.from)}</span>
    </div>
  );
}
