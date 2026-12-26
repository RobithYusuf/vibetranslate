import { useRef, type CSSProperties, type PointerEvent, type ReactNode } from 'react';

/** A window's shape, decided natively on every show (RecordingLayout in commands.rs). */
export interface NotchLayout {
  notch: boolean;
  notchWidth: number;
  notchHeight: number;
  /** Room on each side of the housing. */
  wing: number;
  /** No camera housing on this display: the notch is drawn, and comes out of the screen's edge. */
  drawn: boolean;
  /** The big popup; in the notch it reaches `panel` below the bar. */
  big?: boolean;
  /** The smaller one of those with the wave. */
  medium?: boolean;
  /** The big one may be dragged. */
  movable?: boolean;
  panel?: number;
}

export const NO_NOTCH: NotchLayout = { notch: false, notchWidth: 0, notchHeight: 0, wing: 0, drawn: false };

/** The small notch: what it draws on each side of the housing, or its whole width where there is
 *  none, and how much lower than the whole one it is there. */
const SMALL_WING = 78;
const SMALL_DRAWN = 172;
const SMALL_LOWER = 2;
export const smallNotchWidth = (l: NotchLayout) => (l.drawn ? SMALL_DRAWN : l.notchWidth + 2 * SMALL_WING);

/** The longest the window waits for `onFolded` before it hides anyway (a shape closed before its
 *  first frame has nothing to fold, and never says so). */
export const NOTCH_FOLD_LIMIT_MS = 900;

/**
 * The black shape around the camera housing: one wing slides out from behind it on each side,
 * and back in when `open` ends. Pure black in both themes, so it reads as one with the hardware.
 * The window must stay until `onFolded`: hiding it on a timer cut the movement off whenever the
 * Mac was busy.
 */
export function NotchShape({ layout, open, small = false, smallLeft, smallRight, left, right, message, panel, failed, onFolded, onPointerDown, title }: {
  layout: NotchLayout;
  open: boolean;
  /** Drawn small, so that it covers less of what is under it, with only these two on it. */
  small?: boolean;
  smallLeft?: ReactNode;
  smallRight?: ReactNode;
  left: ReactNode;
  right: ReactNode;
  /** A row of its own under the notch; the wings only have room for a word. */
  message?: string | null;
  /** What stands below the bar all the time (layout.panel); a message takes its place. */
  panel?: ReactNode;
  failed?: boolean;
  onFolded: () => void;
  /** It can be pulled out of the edge. */
  onPointerDown?: (e: PointerEvent) => void;
  title?: string;
}) {
  // The part that arrives last: a drawn notch also has to leave the screen.
  const barRef = useRef<HTMLDivElement>(null);
  const wingRef = useRef<HTMLDivElement>(null);
  const last = () => (layout.drawn ? barRef.current : wingRef.current);

  const smallWidth = smallNotchWidth(layout);
  const cut = {
    '--vt-cut': `${(layout.notchWidth + 2 * layout.wing - smallWidth) / 2}px`,
    '--vt-cut-low': `${layout.drawn ? SMALL_LOWER : 0}px`,
    '--vt-wing': `${layout.wing}px`,
  } as CSSProperties;

  return (
    <div
      className={'vt-notch' + (open ? ' is-open' : '') + (small ? ' is-small' : '') + (message || panel ? ' has-row' : '') + (panel ? ' has-panel' : '') + (layout.drawn ? ' is-drawn' : '') + (onPointerDown ? ' cursor-grab' : '')}
      style={cut}
      title={title}
      onPointerDown={onPointerDown}
      onTransitionEnd={(e) => {
        if (!open && e.propertyName === 'transform' && e.target === last()) onFolded();
      }}
    >
      <div ref={barRef} className="vt-notch-bar" style={{ height: layout.notchHeight }}>
        <div className="vt-notch-slot vt-notch-slot-l" style={{ width: layout.wing + 14 }}>
          <div ref={wingRef} className="vt-notch-wing vt-notch-wing-l gap-2 pl-3">{left}</div>
        </div>
        <div className="vt-notch-core" style={{ width: layout.notchWidth }} aria-hidden="true" />
        <div className="vt-notch-slot vt-notch-slot-r" style={{ width: layout.wing + 14 }}>
          <div className="vt-notch-wing vt-notch-wing-r justify-end gap-2 pr-2.5">{right}</div>
        </div>
        {smallLeft !== undefined && (
          <div className="vt-notch-small" style={{ width: smallWidth, height: layout.notchHeight - (layout.drawn ? SMALL_LOWER : 0) }} aria-hidden={!small}>
            {smallLeft}
            {smallRight}
          </div>
        )}
      </div>
      {(message || panel) && (
        <div className="vt-notch-drop" style={{ width: layout.notchWidth + 2 * layout.wing }}>
          {panel ? (
            <div className={`vt-notch-row relative px-4 text-white ${layout.medium ? 'pb-1.5 pt-0.5' : 'pb-3 pt-1.5'}`}>
              {message
                ? <div role="alert" className={'vt-swap grid h-full place-items-center text-balance px-2 text-center text-[13px] font-medium leading-[1.4] ' + (failed ? 'text-[#F0565B]' : 'text-[#E4E4E7]')}>{message}</div>
                : panel}
              {onPointerDown && <span aria-hidden="true" className="absolute bottom-[4px] left-1/2 h-[3px] w-8 -translate-x-1/2 rounded-full bg-white/25" />}
            </div>
          ) : (
            <div role="alert" className={'vt-notch-row px-4 text-center text-[11.5px] font-medium leading-tight ' + (failed ? 'text-[#F0565B]' : 'text-[#D4D4D8]')}>
              {message}
            </div>
          )}
        </div>
      )}
    </div>
  );
}
