import { useAppStore, type PopupSize } from '@/stores/appStore';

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

/** Left at the top in the middle, where the notch is: back into it. */
const atNotch = ([x, y]: Place) => y <= 0.06 && Math.abs(x - 0.5) <= 0.08;

/** What show_recording needs to know of how the user wants the popup. */
export function popupShape(): { position: string; size: PopupSize; place: { at: Place | null } | null } {
  const { prefs, voicePopupPosition } = useAppStore.getState();
  const size = prefs.popupSize;
  const movable = size !== 'compact' && prefs.voicePopupMovable;
  const notch = voicePopupPosition === 'notch';
  let at = movable ? readPlace() : null;
  if (at && notch && atNotch(at)) at = null;
  // In the notch until it is pulled out of it; from then on a popup of its own, where it was left.
  return { position: at && notch ? 'top' : voicePopupPosition, size, place: movable ? { at } : null };
}
