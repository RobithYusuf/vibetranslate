import { useRef, type ReactNode } from 'react';

/** A window's shape, decided natively on every show (RecordingLayout in commands.rs). */
export interface NotchLayout {
  notch: boolean;
  notchWidth: number;
  notchHeight: number;
  /** Room on each side of the housing. */
  wing: number;
  /** No camera housing on this display: the notch is drawn, and comes out of the screen's edge. */
  drawn: boolean;
}

export const NO_NOTCH: NotchLayout = { notch: false, notchWidth: 0, notchHeight: 0, wing: 0, drawn: false };

/** The longest the window waits for `onFolded` before it hides anyway (a shape closed before its
 *  first frame has nothing to fold, and never says so). */
export const NOTCH_FOLD_LIMIT_MS = 900;

/**
 * The black shape around the camera housing: one wing slides out from behind it on each side,
 * and back in when `open` ends. Pure black in both themes, so it reads as one with the hardware.
 * The window must stay until `onFolded`: hiding it on a timer cut the movement off whenever the
 * Mac was busy.
 */
export function NotchShape({ layout, open, left, right, message, failed, onFolded }: {
  layout: NotchLayout;
  open: boolean;
  left: ReactNode;
  right: ReactNode;
  /** A row of its own under the notch; the wings only have room for a word. */
  message?: string | null;
  failed?: boolean;
  onFolded: () => void;
}) {
  // The part that arrives last: a drawn notch also has to leave the screen.
  const barRef = useRef<HTMLDivElement>(null);
  const wingRef = useRef<HTMLDivElement>(null);
  const last = () => (layout.drawn ? barRef.current : wingRef.current);

  return (
    <div
      className={'vt-notch' + (open ? ' is-open' : '') + (message ? ' has-row' : '') + (layout.drawn ? ' is-drawn' : '')}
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
      </div>
      {message && (
        <div className="vt-notch-drop" style={{ width: layout.notchWidth + 2 * layout.wing }}>
          <div role="alert" className={'vt-notch-row px-4 text-center text-[11.5px] font-medium leading-tight ' + (failed ? 'text-[#F0565B]' : 'text-[#D4D4D8]')}>
            {message}
          </div>
        </div>
      )}
    </div>
  );
}
