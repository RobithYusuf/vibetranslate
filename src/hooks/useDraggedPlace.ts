import { useCallback, useEffect, useRef, type PointerEvent } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';
import { getCurrentWindow } from '@tauri-apps/api/window';
import { savePlace, type Place } from '@/services/popupPlace';
import type { NotchLayout } from '@/components/NotchShape';

/** The notch leaves the edge when it is pulled this far, not when it is merely clicked. */
const PULL_PX = 8;

/** Drag this window by anything that is no button. Where it is left is kept, for the next time.
 *  Out of the notch it becomes a popup of its own first: `onLayout` gets its new shape. */
export function useDraggedPlace(layout: NotchLayout, onLayout: (l: NotchLayout) => void): (e: PointerEvent) => void {
  const movable = !!layout.movable;
  const { notch } = layout;
  const dragged = useRef(false);
  useEffect(() => {
    if (!movable) return;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let asked = 0;
    const tell = () => {
      asked = Date.now();
      void invoke<Place | null>('recording_moved').then((at) => { if (at) savePlace(at); }).catch(() => {});
    };
    const off = getCurrentWindow().onMoved(() => {
      if (!dragged.current) return; // the app put it there itself
      clearTimeout(timer);
      // On the way the live text follows it; once it rests, that is the place.
      if (Date.now() - asked > 60) tell();
      else timer = setTimeout(tell, 60);
    });
    // Shown again, by the app.
    const shown = listen('recording-layout', () => { dragged.current = false; });
    return () => {
      dragged.current = false;
      clearTimeout(timer);
      void off.then((f) => f());
      void shown.then((f) => f());
    };
  }, [movable]);
  return useCallback((e: PointerEvent) => {
    if (!movable || e.button !== 0 || (e.target as HTMLElement).closest('button')) return;
    e.preventDefault();
    const grab = [e.clientX / window.innerWidth, e.clientY / window.innerHeight];
    const go = () => {
      dragged.current = true;
      void invoke('move_with_mouse', { grab }).catch(() => {});
    };
    if (!notch) {
      go();
      return;
    }
    const from = { x: e.screenX, y: e.screenY };
    let held = true;
    const watch = new AbortController();
    const { signal } = watch;
    const letGo = () => { held = false; watch.abort(); };
    (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
    window.addEventListener('pointerup', letGo, { signal });
    window.addEventListener('pointercancel', letGo, { signal });
    let pulled = false;
    window.addEventListener('pointermove', (m) => {
      if (pulled || Math.hypot(m.screenX - from.x, m.screenY - from.y) < PULL_PX) return;
      pulled = true;
      dragged.current = true;
      void invoke<NotchLayout | null>('recording_leave_notch', { grab }).then((l) => {
        if (l) onLayout(l);
        if (l && held) go();
        watch.abort();
      }).catch(() => watch.abort());
    }, { signal });
  }, [movable, notch, onLayout]);
}
