import { useCallback, useEffect, useRef, type PointerEvent } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { getCurrentWindow } from '@tauri-apps/api/window';
import { savePlace, type Place } from '@/services/popupPlace';

/** Drag this window by anything that is no button. Where it is left is kept, for the next time. */
export function useDraggedPlace(movable: boolean): (e: PointerEvent) => void {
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
    return () => {
      dragged.current = false;
      clearTimeout(timer);
      void off.then((f) => f());
    };
  }, [movable]);
  return useCallback((e: PointerEvent) => {
    if (!movable || e.button !== 0 || (e.target as HTMLElement).closest('button')) return;
    e.preventDefault();
    dragged.current = true;
    void getCurrentWindow().startDragging().catch(() => {});
  }, [movable]);
}
