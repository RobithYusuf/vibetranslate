import { encodeMouseShortcut, withShift } from '@/utils/mouseShortcut';

/** What a shortcut does. The brain page (App.tsx, #/brain) runs it when Rust reports the press. */
export type BrainActionName =
  | 'translate'
  | 'popup'
  | 'terminal'
  | 'enhance'
  | 'voice'
  | 'voiceOriginal'
  | 'voiceEdit'
  | 'screenshot'
  | 'screenshotRegion';

export interface BrainAction {
  action: BrainActionName;
  pressed: boolean;
}

/** Sent to Rust (brain.rs set_bindings), which registers the shortcuts and keeps them for the next launch. */
export interface BindingsSpec {
  keys: { shortcut: string; action: BrainActionName }[];
  mouse: { key: number; action: BrainActionName }[];
  tray: {
    translate: string;
    popup: string;
    terminal: string;
    enhance: string;
    voice: string;
    voiceOriginal: string;
    voiceEdit: string;
    voiceEnabled: boolean;
    enhanceEnabled: boolean;
  };
  autoUpdate: boolean;
  skippedUpdate: string;
}

export interface BindingsInput {
  appEnabled: boolean;
  shortcut: string;
  popupShortcut: string;
  terminalShortcut: string;
  enhanceShortcut: string;
  enhanceEnabled: boolean;
  voiceEnabled: boolean;
  voiceShortcut: string;
  voiceOriginalShortcut: string;
  voiceEditShortcut: string;
  screenshotOn: boolean;
  screenshotShortcut: string;
  screenshotOnePress: boolean;
  autoUpdateCheck: boolean;
  skippedUpdateVersion: string | null;
}

// A standalone function key (F1–F24) is a valid global hotkey on its own.
const isFunctionKey = (s: string) => /^F([1-9]|1[0-9]|2[0-4])$/i.test(s.trim());

/** A combo for the keyboard shortcut plugin (a mouse shortcut belongs to the native mouse hook). */
export function isKeyboardShortcut(shortcut: string): boolean {
  if (!shortcut) return false;
  if (encodeMouseShortcut(shortcut) !== null) return false;
  if (/[´`~§±]/.test(shortcut)) return false;
  const parts = shortcut.split('+');
  // A single key is allowed (a function key, or any other key the user chose despite the
  // warning Settings shows); a lone modifier is not.
  if (parts.length < 2) return isFunctionKey(shortcut) || !['control', 'ctrl', 'alt', 'shift', 'meta', 'command', 'commandorcontrol', 'super', 'doubletap'].includes(shortcut.trim().toLowerCase());
  return shortcut.length >= 3;
}

/** The enabled shortcuts, in the order the first match wins when two features share one. */
export function buildBindings(s: BindingsInput): BindingsSpec {
  const active: [string, BrainActionName][] = [];
  if (s.appEnabled) {
    active.push(
      [s.shortcut, 'translate'],
      [s.popupShortcut, 'popup'],
      [s.terminalShortcut, 'terminal'],
      [s.enhanceShortcut, 'enhance'],
    );
    if (s.voiceEnabled) active.push([s.voiceShortcut, 'voice'], [s.voiceOriginalShortcut, 'voiceOriginal'], [s.voiceEditShortcut, 'voiceEdit']);
    if (s.screenshotOn) {
      active.push([s.screenshotShortcut, 'screenshot']);
      // One press takes the window under the pointer; Shift + the shortcut still drags a region.
      const region = s.screenshotOnePress ? withShift(s.screenshotShortcut) : null;
      if (region) active.push([region, 'screenshotRegion']);
    }
  }
  const keys: BindingsSpec['keys'] = [];
  const mouse: BindingsSpec['mouse'] = [];
  // Edit by voice came later, with a default some people already gave to something else: theirs wins.
  const taken = active.some(([shortcut, action]) => action !== 'voiceEdit' && shortcut === s.voiceEditShortcut);
  for (const [shortcut, action] of active) {
    if (taken && action === 'voiceEdit') continue;
    const key = encodeMouseShortcut(shortcut);
    if (key !== null) mouse.push({ key, action });
    else if (isKeyboardShortcut(shortcut)) keys.push({ shortcut, action });
  }
  return {
    keys,
    mouse,
    tray: {
      translate: s.shortcut,
      popup: s.popupShortcut,
      terminal: s.terminalShortcut,
      enhance: s.enhanceShortcut,
      voice: s.voiceShortcut,
      voiceOriginal: s.voiceOriginalShortcut,
      voiceEdit: s.voiceEditShortcut,
      voiceEnabled: s.voiceEnabled,
      enhanceEnabled: s.enhanceEnabled,
    },
    autoUpdate: s.autoUpdateCheck,
    skippedUpdate: s.skippedUpdateVersion ?? '',
  };
}
