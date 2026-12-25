import { useEffect } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { getCurrentWebviewWindow } from '@tauri-apps/api/webviewWindow';
import { isMac } from '@/utils/helpers';

/**
 * The hand over the buttons of a small window that leaves the keyboard to another app, the open one
 * where it can be moved, and the arrows over the edges that can be dragged: on a Mac
 * WebKit shows it only in the window with the keyboard (src-tauri/src/mac_pointer.rs).
 */
export function useHandCursor(): void {
  useEffect(() => {
    if (!isMac()) return;
    let now = 'default';
    const off = getCurrentWebviewWindow().listen<[number, number] | null>('pointer-at', ({ payload: at }) => {
      const under = at && !document.hasFocus() ? document.elementFromPoint(at[0], at[1]) : null;
      const cursor = under ? getComputedStyle(under).cursor : 'default';
      const next = cursor === 'pointer' || cursor === 'grab' || cursor.endsWith('-resize') ? cursor : 'default';
      // Once it has left, macOS has the arrow already.
      if (next !== now) void invoke('pointer_shape', { cursor: next }).catch(() => {});
      now = next;
    });
    return () => void off.then((f) => f());
  }, []);
}
