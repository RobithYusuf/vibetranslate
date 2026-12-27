import { formatModifierTap } from './mouseShortcut';

/** A shortcut in words, for a message: "Cmd + Option + T". */
export function formatShortcut(s: string, isMac: boolean): string {
  const tap = formatModifierTap(s, isMac);
  if (tap) return tap;
  // Friendly labels for mouse buttons (left/right included for chord triggers).
  const btnName = (n: string) =>
    ({ '0': 'Left', '1': 'Middle', '2': 'Right', '3': 'Back', '4': 'Forward', '5': 'Side' }[n] ?? `Btn ${n}`);
  // Label each token so combos (modifier + mouse, and hold-chords like "Hold3+Mouse0") render.
  const label = (part: string) => {
    let m: RegExpExecArray | null;
    if ((m = /^Hold(\d+)$/.exec(part))) return `🖱 ${btnName(m[1])} (hold)`;
    if ((m = /^Mouse(\d+)$/.exec(part))) return `🖱 ${btnName(m[1])}`;
    return part
      .replace('CommandOrControl', isMac ? 'Cmd' : 'Ctrl')
      .replace('Command', 'Cmd')
      .replace('Control', 'Ctrl')
      .replace('Alt', isMac ? 'Option' : 'Alt')
      .replace('Super', isMac ? 'Cmd' : 'Win');
  };
  return s.split('+').map(label).join(' + ');
}
