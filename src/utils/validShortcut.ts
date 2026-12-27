import { encodeMouseShortcut } from '@/utils/mouseShortcut';

// Validate shortcut format - modifier + key, OR a single function key (F1–F24).
// Mouse shortcuts ("Mouse3", "Hold3+Mouse0", "Alt+Mouse4") are valid too. A plain "Mouse3" is a
// single part, so the keyboard rule below rejected it and every launch silently reset the
// binding the user had just recorded back to the default.
export function isValidShortcut(shortcut: string): boolean {
  if (!shortcut) return false;
  const mouse = encodeMouseShortcut(shortcut);
  // The left or right button alone would be taken away from every app, and from the page that could undo it.
  if (mouse === 0 || mouse === 2) return false;
  if (mouse !== null) return true;
  const parts = shortcut.split('+').map(p => p.trim());
  const isFunctionKey = /^F([1-9]|1[0-9]|2[0-4])$/i.test(shortcut.trim());
  if (parts.length < 2) return isFunctionKey || (!!parts[0] && !['control', 'ctrl', 'alt', 'shift', 'meta', 'command', 'commandorcontrol', 'super', 'doubletap'].includes(parts[0].toLowerCase()));

  // Last part should be the key (not a modifier)
  const lastPart = parts[parts.length - 1].toLowerCase();
  const modifiers = ['control', 'ctrl', 'alt', 'shift', 'meta', 'command', 'commandorcontrol', 'super'];

  // Last part should NOT be a modifier (it should be the actual key)
  return !modifiers.includes(lastPart);
}
