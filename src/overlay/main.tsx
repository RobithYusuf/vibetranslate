import { useEffect, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { invoke } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';
import './caption.css';
import './page.css';
import Caption from './Caption';
import { FONTS } from './design';
import type { Told } from './lines';
import { DEFAULT_LOOK, lookOf, type Look } from './look';
import { useLine } from './useLine';

/** The page a streaming program shows over its picture, and the window that lies over the user's own screen
 *  (src-tauri/src/overlay.rs). Clear where nothing stands. */
function Page() {
  const [look, setLook] = useState<Look>(DEFAULT_LOOK);
  const { line, words, under, say, clear } = useLine(look);
  useEffect(() => {
    // All of them now: a change of style in the middle of a stream must not flicker.
    for (const f of FONTS) void document.fonts.load(`32px ${f.family}`).catch(() => {});
    const hear = (told: Told) => {
      if (told.type === 'look') setLook(lookOf(told.look));
      else if (told.type === 'words') say(told.sentence, told.words, told.under);
      else clear();
    };
    // Over the user's own screen, in a window of the app.
    if ('__TAURI_INTERNALS__' in window) {
      const off = listen<string>('overlay-told', ({ payload }) => hear(JSON.parse(payload) as Told));
      void off.then(() => invoke<string | null>('overlay_look')).then((l) => { if (l) hear(JSON.parse(l) as Told); });
      return () => { void off.then((f) => f()); };
    }
    // It connects again by itself, also after the app was closed for a while.
    const from = new EventSource(`/words?k=${encodeURIComponent(new URLSearchParams(location.search).get('k') ?? '')}`);
    from.onmessage = ({ data }) => hear(JSON.parse(data) as Told);
    from.onerror = () => {
      clear();
      // Refused, not cut off: the browser gives up then. The overlay may be switched on later.
      if (from.readyState === EventSource.CLOSED) setTimeout(() => location.reload(), 3000);
    };
    return () => from.close();
  }, [say, clear]);
  return <Caption look={look} line={line} words={words} under={under} />;
}

createRoot(document.getElementById('root')!).render(<Page />);
