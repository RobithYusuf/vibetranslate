// Encode a mouse shortcut string into the compact key the native hook (mouse_hook.rs) matches on,
// or null if the string isn't a mouse shortcut. Shared bit layout with Rust:
//   bits 0-7   = trigger button (DOM: left 0, middle 1, right 2, back 3, forward 4, side 5…)
//   bit 8      = Cmd/Ctrl primary   bit 9 = Shift   bit 10 = Alt   bit 11 = Control (mac secondary)
//   bit 12     = Super (Windows key)
//   bits 16-23 = HOLD extra button (0 = none; for "hold a button + click" chords)
// The primary "CommandOrControl" is ⌘ on macOS and Ctrl on Windows — the native hook sets bit 8
// for whichever that platform's primary is, so the same recorded shortcut matches on both.
// Examples: "Mouse3" → 3, "Alt+Mouse3" → 3 | (1<<10), "Hold3+Mouse0" → 0 | (3<<16).
// A lone modifier pressed twice, left and right told apart: "DoubleTap+RightAlt". Same native hook
// (bit 24 + the modifier id in bits 0-7, see mouse_hook.rs), so it works in every app and needs no
// keyboard-plugin registration. Pressed ONCE: "Tap+RightAlt" (bit 25 on top), fired when the
// modifier is let go with nothing else pressed meanwhile (Option+E still types é).
export const SIDE_MODIFIERS = [
  'LeftMeta', 'RightMeta', 'LeftShift', 'RightShift', 'LeftAlt', 'RightAlt', 'LeftControl', 'RightControl',
] as const;
export type SideModifier = (typeof SIDE_MODIFIERS)[number];
const MOD_TAP = 1 << 24;
const MOD_TAP_SINGLE = 1 << 25;
const MOD_TAP_RE = /^(DoubleTap|Tap)\+(Left|Right)(Meta|Shift|Alt|Control)$/;

/** A lone modifier pressed once ("Tap+RightAlt"): it fires on release, so it cannot be held. */
export function isSingleModifierTap(shortcut: string): boolean {
  return MOD_TAP_RE.exec(shortcut)?.[1] === 'Tap';
}

/** KeyboardEvent.code of a modifier ("AltRight") -> our token ("RightAlt"), else null. */
export function sideModifierFromCode(code: string): SideModifier | null {
  const m = /^(Meta|Shift|Alt|Control)(Left|Right)$/.exec(code);
  return m ? (`${m[2]}${m[1]}` as SideModifier) : null;
}

/** "2× Right Option" / "1× Right Option" label, or null when the shortcut is not a modifier tap. */
export function formatModifierTap(shortcut: string, mac: boolean): string | null {
  const m = MOD_TAP_RE.exec(shortcut);
  if (!m) return null;
  const names: Record<string, string> = mac
    ? { Meta: 'Cmd', Shift: 'Shift', Alt: 'Option', Control: 'Control' }
    : { Meta: 'Win', Shift: 'Shift', Alt: 'Alt', Control: 'Ctrl' };
  return `${m[1] === 'Tap' ? '1×' : '2×'} ${m[2]} ${names[m[3]]}`;
}

/**
 * The shortcut with Shift added before its key ("CommandOrControl+Alt+O" becomes
 * "CommandOrControl+Alt+Shift+O"), for a second action on the same keys. Null for a mouse
 * shortcut, or one that already holds Shift.
 */
export function withShift(shortcut: string): string | null {
  if (!shortcut || encodeMouseShortcut(shortcut) !== null) return null;
  const parts = shortcut.split('+');
  if (parts.length < 2 || parts.some((p) => p.toLowerCase() === 'shift')) return null;
  return [...parts.slice(0, -1), 'Shift', parts[parts.length - 1]].join('+');
}

export function encodeMouseShortcut(shortcut: string): number | null {
  if (!shortcut) return null;
  const tap = MOD_TAP_RE.exec(shortcut);
  if (tap) {
    return MOD_TAP | (tap[1] === 'Tap' ? MOD_TAP_SINGLE : 0) | (SIDE_MODIFIERS.indexOf(`${tap[2]}${tap[3]}` as SideModifier) + 1);
  }
  let button: number | null = null;
  let hold = 0;
  let mods = 0;
  for (const p of shortcut.split('+')) {
    let m: RegExpExecArray | null;
    if ((m = /^Mouse(\d+)$/.exec(p))) {
      button = parseInt(m[1], 10) & 0xff;
    } else if ((m = /^Hold(\d+)$/.exec(p))) {
      hold = parseInt(m[1], 10) & 0xff;
    } else {
      switch (p) {
        case 'CommandOrControl':
        case 'Command':
          mods |= 1 << 8; // primary (⌘ on macOS / Ctrl on Windows)
          break;
        case 'Shift':
          mods |= 1 << 9;
          break;
        case 'Alt':
        case 'Option':
          mods |= 1 << 10;
          break;
        case 'Control':
          mods |= 1 << 11; // macOS secondary Ctrl
          break;
        case 'Super':
        case 'Meta':
          mods |= 1 << 12; // Windows key
          break;
      }
    }
  }
  if (button === null) return null;
  return button | mods | (hold << 16);
}
