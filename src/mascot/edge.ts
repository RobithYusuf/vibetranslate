// The edge of the screen that the bird sits in: where it is seen from the middle of the bird's window, and its shape.
export type Edge = 'left' | 'right' | 'top' | 'bottom';
/** From the middle of the window to the edges of the free screen (src-tauri/src/mascot.rs). */
export interface Room { left: number; top: number; right: number; bottom: number }

export const isSide = (e: Edge): boolean => e === 'left' || e === 'right';

/** A point `v` deep into the screen from this edge and `u` along it, seen from the middle of the window. */
export function onEdge(e: Edge, room: Room, u: number, v: number): [number, number] {
  switch (e) {
    case 'left': return [v - room.left, u];
    case 'right': return [room.right - v, u];
    case 'top': return [u, v - room.top];
    case 'bottom': return [u, room.bottom - v];
  }
}

/** The nearest edge to a point, and how far it is. */
export function nearestEdge(room: Room, x: number, y: number): [Edge, number] {
  const all: [Edge, number][] = [['left', x + room.left], ['right', room.right - x], ['top', y + room.top], ['bottom', room.bottom - y]];
  return all.sort((a, b) => a[1] - b[1])[0];
}

/** The edge growing into the screen, `a` to each side of `u` and `d` deep: round at its end, and flowing out of the edge
 *  at its foot, like a notch. `mid` is the middle of the window. */
export function bulge(e: Edge, room: Room, mid: number, u: number, a: number, d: number): string {
  if (d < 0.6) return '';
  const r = Math.min(20, d * 0.48), f = Math.min(16, d * 0.5);
  const p = (x: number, y: number) => onEdge(e, room, u + x, y).map((n) => (n + mid).toFixed(1)).join(' ');
  return `M${p(-a - f, -1)} L${p(-a - f, 0)} Q${p(-a, 0)} ${p(-a, f)} L${p(-a, d - r)} Q${p(-a, d)} ${p(-a + r, d)} L${p(a - r, d)} Q${p(a, d)} ${p(a, d - r)} L${p(a, f)} Q${p(a, 0)} ${p(a + f, 0)} L${p(a + f, -1)}Z`;
}
