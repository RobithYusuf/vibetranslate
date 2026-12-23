/**
 * Where a shortcut's keys are on the keyboard, and in which order they are pressed: for the
 * picture in the Guide. Not everyone knows which key "⌥" is.
 */
export interface KeyCap { id: string; label: string; x: number; y: number; w: number }
export interface HintStep {
  /** A key of the layout, or a mouse button ("m0" left, "m1" wheel, "m2" right, "m3" back, "m4" forward). */
  id: string;
  /** What to call it: "⌘ Command", "T". */
  name: string;
}
export interface Hint {
  /** Held down one after the other; the last one is pressed while the others are held. */
  steps: HintStep[];
  /** How often the last one is pressed (twice for a double tap). */
  times: number;
  /** Some part of the shortcut has no place in the picture. */
  unknown: boolean;
}

const TAP = /^(DoubleTap|Tap)\+(Left|Right)(Meta|Shift|Alt|Control)$/;
const NAMED: Record<string, [id: string, name: string]> = {
  Space: ['Space', 'Space'], Enter: ['Enter', '↵ Enter'], Return: ['Enter', '↵ Enter'], Tab: ['Tab', 'Tab'],
  Backspace: ['Backspace', '⌫ Backspace'], Escape: ['Escape', 'Esc'], CapsLock: ['CapsLock', 'Caps Lock'],
  ArrowLeft: ['ArrowLeft', '←'], ArrowRight: ['ArrowRight', '→'], ArrowUp: ['ArrowUp', '↑'], ArrowDown: ['ArrowDown', '↓'],
};
/** The key a shifted sign is printed on. */
const SHIFTED: Record<string, string> = {
  '~': '`', '!': '1', '@': '2', '#': '3', $: '4', '%': '5', '^': '6', '&': '7', '*': '8', '(': '9', ')': '0',
  _: '-', '{': '[', '}': ']', '|': '\\', ':': ';', '"': "'", '<': ',', '>': '.', '?': '/',
};

/** `side` puts "left" or "right" to a key's name in the user's language. */
export function hintFor(shortcut: string, mac: boolean, side: (key: string, side: 'Left' | 'Right') => string): Hint {
  const modName: Record<string, string> = mac
    ? { Meta: '⌘ Command', Alt: '⌥ Option', Control: '⌃ Control', Shift: '⇧ Shift' }
    : { Meta: 'Win', Alt: 'Alt', Control: 'Ctrl', Shift: 'Shift' };
  const tap = TAP.exec(shortcut);
  if (tap) {
    const where = tap[2] as 'Left' | 'Right';
    return { steps: [{ id: `${where}${tap[3]}`, name: side(modName[tap[3]], where) }], times: tap[1] === 'Tap' ? 1 : 2, unknown: false };
  }
  let unknown = false;
  const mod = (m: string): HintStep => ({ id: `Left${m}`, name: modName[m] });
  // "+" itself can be the key: "Alt++".
  const parts = shortcut.endsWith('++') ? [...shortcut.slice(0, -2).split('+'), '='] : shortcut.split('+');
  const steps = parts.filter(Boolean).map((k): HintStep => {
    switch (k) {
      case 'CommandOrControl': return mod(mac ? 'Meta' : 'Control');
      case 'Command': case 'Cmd': case 'Super': case 'Meta': return mod('Meta');
      case 'Control': case 'Ctrl': return mod('Control');
      case 'Alt': case 'Option': return mod('Alt');
      case 'Shift': return mod('Shift');
    }
    const button = /^(?:Hold|Mouse)(\d+)$/.exec(k);
    if (button) {
      if (Number(button[1]) > 4) unknown = true;
      return { id: `m${button[1]}`, name: `m${button[1]}` };
    }
    if (NAMED[k]) return { id: NAMED[k][0], name: NAMED[k][1] };
    const key = SHIFTED[k] ?? k.toUpperCase();
    if (!/^(F([1-9]|1[0-2])|[A-Z0-9]|[-=[\]\\;',./`])$/.test(key)) unknown = true;
    return { id: key, name: k.length === 1 ? k.toUpperCase() : k };
  });
  return { steps, times: 1, unknown };
}

export const UNIT = 40;
type Def = [id: string, label: string, w?: number];
const chars = (s: string): Def[] => [...s].map((c) => [c, c]);

/** An ordinary keyboard, 15 keys wide. The function row only when it is needed: it makes the rest smaller. */
export function keyboard(mac: boolean, used: string[]): { keys: KeyCap[]; rows: number } {
  const rows: Def[][] = [
    [...chars('`1234567890-='), ['Backspace', mac ? '⌫' : 'Back', 2]],
    [['Tab', mac ? '⇥' : 'Tab', 1.5], ...chars('QWERTYUIOP[]'), ['\\', '\\', 1.5]],
    [['CapsLock', mac ? '⇪' : 'Caps', 1.75], ...chars("ASDFGHJKL;'"), ['Enter', mac ? '↵' : 'Enter', 2.25]],
    [['LeftShift', mac ? '⇧' : 'Shift', 2.25], ...chars('ZXCVBNM,./'), ['RightShift', mac ? '⇧' : 'Shift', 2.75]],
    // A Mac laptop has no Control key on the right; a separate keyboard has.
    mac && !used.includes('RightControl')
      ? [['Fn', 'fn'], ['LeftControl', '⌃'], ['LeftAlt', '⌥'], ['LeftMeta', '⌘', 1.25], ['Space', '', 5.5], ['RightMeta', '⌘', 1.25], ['RightAlt', '⌥'], ['ArrowLeft', '←'], ['ArrowUp', '↑'], ['ArrowRight', '→']]
      : mac
        ? [['LeftControl', '⌃', 1.5], ['LeftAlt', '⌥', 1.25], ['LeftMeta', '⌘', 1.5], ['Space', '', 6.5], ['RightMeta', '⌘', 1.5], ['RightAlt', '⌥', 1.25], ['RightControl', '⌃', 1.5]]
        : [['LeftControl', 'Ctrl', 1.5], ['LeftMeta', 'Win', 1.25], ['LeftAlt', 'Alt', 1.25], ['Space', '', used.some((k) => k.startsWith('Arrow')) ? 4 : 7], ['RightAlt', 'Alt', 1.25], ['RightMeta', 'Win', 1.25], ['RightControl', 'Ctrl', 1.5],
          ...(used.some((k) => k.startsWith('Arrow')) ? [['ArrowLeft', '←'], ['ArrowUp', '↑'], ['ArrowRight', '→']] as Def[] : [])],
  ];
  if (used.some((k) => k === 'Escape' || /^F\d+$/.test(k))) {
    rows.unshift([['Escape', 'esc', 1.8], ...Array.from({ length: 12 }, (_, i): Def => [`F${i + 1}`, `F${i + 1}`, 1.1])]);
  }
  const keys: KeyCap[] = [];
  rows.forEach((row, r) => {
    let x = 0;
    for (const [id, label, w = 1] of row) {
      // The up and down arrows share one place, one above the other.
      if (id === 'ArrowUp') {
        const down = used.includes('ArrowDown');
        keys.push({ id: down ? 'ArrowDown' : 'ArrowUp', label: down ? '↓' : '↑', x: x * UNIT, y: r * UNIT, w: UNIT });
      } else keys.push({ id, label, x: x * UNIT, y: r * UNIT, w: w * UNIT });
      x += w;
    }
  });
  return { keys, rows: rows.length };
}
