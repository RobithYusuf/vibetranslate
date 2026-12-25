import { useAppStore } from '@/stores/appStore';

/** Where the large recording popup was dragged to, as a part of the screen (commands.rs, Place).
 *  The popup writes it, the shortcut reads it: every window shares this storage. */
const KEY = 'vt-popup-place';
export type Place = [number, number];

export function readPlace(): Place | null {
  try {
    const at = JSON.parse(localStorage.getItem(KEY) ?? 'null') as unknown;
    return Array.isArray(at) && at.length === 2 && at.every(Number.isFinite) ? (at as Place) : null;
  } catch {
    return null;
  }
}

export function savePlace(at: Place | null): void {
  try {
    if (at) localStorage.setItem(KEY, JSON.stringify(at));
    else localStorage.removeItem(KEY);
  } catch { /* it starts at its usual place */ }
}

/** What show_recording needs to know of how the user wants the popup. */
export function popupShape(): { position: string; big: boolean; place: { at: Place | null } | null } {
  const { prefs, voicePopupPosition } = useAppStore.getState();
  const big = prefs.voicePopupSize === 'big';
  const movable = big && prefs.voicePopupMovable;
  // The notch stays where it is: what can be moved is a popup of its own.
  return { position: movable && voicePopupPosition === 'notch' ? 'top' : voicePopupPosition, big, place: movable ? { at: readPlace() } : null };
}
