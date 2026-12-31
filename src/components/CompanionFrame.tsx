import { forwardRef, useImperativeHandle, useRef } from 'react';
import { useCompanionHost, type Around } from './companionHost';

/** Where the page of the companion program is (src-tauri/src/companion.rs). Windows gives such an address another form. */
export const HOME = navigator.userAgent.includes('Windows') ? 'http://companion.localhost' : 'companion://localhost';
export interface CompanionTells { tell: (event: string, data?: unknown) => void }

/** The page that a companion program brings, in a frame of this window. It cannot reach into the app: what it may have stands in companionHost.ts. */
const CompanionFrame = forwardRef<CompanionTells, { path?: string; title: string; around?: Around; onSays?: (what: string, data: unknown) => void; /** It has the microphone and the popup now. */ works?: boolean; className?: string }>(function CompanionFrame({ path = '/', title, around = {}, onSays, works = false, className = '' }, ref) {
  const frame = useRef<HTMLIFrameElement>(null), tell = useCompanionHost(frame, HOME, around, onSays ?? (() => {}), works);
  useImperativeHandle(ref, () => ({ tell }), [tell]);
  return <iframe ref={frame} src={`${HOME}${path}`} title={title} className={`block h-full w-full border-0 bg-transparent ${className}`} />;
});
export default CompanionFrame;
