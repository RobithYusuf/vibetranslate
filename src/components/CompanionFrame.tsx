import { forwardRef, useImperativeHandle, useRef } from 'react';
import { useCompanionHost, type Around } from './companionHost';

/** Where the page of the companion program is (src-tauri/src/companion.rs). Windows gives such an address another form. */
export const HOME = navigator.userAgent.includes('Windows') ? 'http://companion.localhost' : 'companion://localhost';
export interface CompanionTells { tell: (event: string, data?: unknown) => void }

/** The page that a companion program brings, in a frame of this window. It cannot reach into the app: what it may have stands in companionHost.ts. */
const CompanionFrame = forwardRef<CompanionTells, { path?: string; title: string; around?: Around; onSays?: (what: string, data: unknown) => void; /** It has the microphone and the popup now. */ works?: boolean; className?: string; /** The text size of the window around it (CSS zoom). */ scale?: number }>(function CompanionFrame({ path = '/', title, around = {}, onSays, works = false, className = '', scale = 1 }, ref) {
  const frame = useRef<HTMLIFrameElement>(null), tell = useCompanionHost(frame, HOME, around, onSays ?? (() => {}), works);
  useImperativeHandle(ref, () => ({ tell }), [tell]);
  // A zoom that reaches into a frame is counted in one place and not in another (measured in WebKit: the page inside is 735 wide by one
  // measure, 792 by the next), and its right side is cut off. So the frame gets none, and is enlarged as a whole: the page inside is at every
  // text size as large as at the normal one.
  const style = scale === 1 ? undefined : { zoom: 1 / scale, width: `${100 / scale}%`, height: `${100 / scale}%`, transform: `scale(${scale})`, transformOrigin: '0 0' };
  return <div className="h-full w-full overflow-hidden"><iframe ref={frame} src={`${HOME}${path}`} title={title} style={style} className={`block h-full w-full border-0 bg-transparent ${className}`} /></div>;
});
export default CompanionFrame;
