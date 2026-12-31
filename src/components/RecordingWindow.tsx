import { useEffect, useRef, useState } from 'react';
import { listen } from '@tauri-apps/api/event';
import { isMac } from '@/utils/helpers';
import CompanionFrame, { type CompanionTells } from './CompanionFrame';
import RecordingOverlay from './RecordingOverlay';
import { askForPage } from '@/services/companionPress';

/**
 * The popup's window. Mostly it is the app's own popup; when the key of a companion program was pressed, that program's page is in it until it
 * says that it has finished. The page stays loaded, unseen, as long as the window is there: the next press finds it ready.
 */
export default function RecordingWindow() {
  const [there, setThere] = useState(false), [shows, setShows] = useState(false), frame = useRef<CompanionTells>(null), early = useRef<unknown[]>([]);
  useEffect(() => {
    if (!isMac()) return;
    const un = listen('companion-press', ({ payload }) => { setThere(true); setShows(true); if (frame.current) frame.current.tell('press', payload); else early.current.push(payload); });
    return () => { void un.then((f) => f()); };
  }, []);
  useEffect(() => { if (there) early.current.splice(0).forEach((p) => frame.current?.tell('press', p)); }, [there]);
  return (
    <>
      <div className={shows ? 'hidden' : 'contents'}><RecordingOverlay /></div>
      {there && <div className={shows ? 'fixed inset-0' : 'hidden'}><CompanionFrame ref={frame} path="/popup.html" title="VibeTranslate" works={shows} onSays={(what) => { if (what === 'gone') setShows(false); else if (what === 'show') askForPage(); }} /></div>}
    </>
  );
}
