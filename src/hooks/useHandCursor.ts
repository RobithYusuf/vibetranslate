import { useEffect } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { getCurrentWebviewWindow } from '@tauri-apps/api/webviewWindow';
import { isMac } from '@/utils/helpers';

/**
 * The hand over the buttons of a small window that leaves the keyboard to another app: on a Mac
 * WebKit shows it only in the window with the keyboard (src-tauri/src/mac_pointer.rs).
 */
export function useHandCursor(): void {
  useEffect(() => {
    if (!isMac()) return;
    let hand = false;
    const off = getCurrentWebviewWindow().listen<[number, number] | null>('pointer-at', ({ payload: at }) => {
      const under = at && !document.hasFocus() ? document.elementFromPoint(at[0], at[1]) : null;
      const on = under !== null && getComputedStyle(under).cursor === 'pointer';
      // Once it has left, macOS has the arrow already.
      if (on !== hand) void invoke('pointer_hand', { on }).catch(() => {});
      hand = on;
    });
    return () => void off.then((f) => f());
  }, []);
}
