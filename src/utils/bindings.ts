import { encodeMouseShortcut, withShift } from '@/utils/mouseShortcut';

/** What a shortcut does. The brain page (App.tsx, #/brain) runs it when Rust reports the press. */
export type BrainActionName =
  | 'translate'
  | 'popup'
  | 'enhance'
  | 'voice'
  | 'voiceOriginal'
  | 'voiceEdit'
  | 'pasteLast'
  | 'subtitles'
  | 'readAloud'
  | 'screenText'
  | 'screenshot'
  | 'screenshotRegion'
  /** The page of a companion program (services/companion.ts). */
  | 'companion';

export interface BrainAction {
  action: BrainActionName;
  pressed: boolean;
  /** Tried on the first page of Settings: the result goes back there. For a change by voice, the text to change. */
  practice?: string;
}

/** Sent to Rust (brain.rs set_bindings), which registers the shortcuts and keeps them for the next launch. */
export interface BindingsSpec {
  keys: { shortcut: string; action: BrainActionName }[];
  mouse: { key: number; action: BrainActionName }[];
  tray: {
    translate: string;
    popup: string;
    enhance: string;
    voice: string;
    voiceOriginal: string;
    voiceEdit: string;
    subtitles: string;
    voiceEnabled: boolean;
    screenText: string;
    /** The language of the menu. */
    lang: string;
  };
  autoUpdate: boolean;
  skippedUpdate: string;
  /** Apps in which no shortcut works. */
  quietApps: string[];
  /** How often each feature is used may be told (services/counts.ts). */
  counts: boolean;
}

export interface BindingsInput {
  appEnabled: boolean;
  shortcut: string;
  popupShortcut: string;
  enhanceShortcut: string;
  voiceEnabled: boolean;
  voiceShortcut: string;
  voiceOriginalShortcut: string;
  voiceEditShortcut: string;
  pasteLastShortcut: string;
  subtitlesShortcut: string;
  readAloudShortcut: string;
  screenTextShortcut: string;
  /** Empty: it is off, or there is none. */
  companionShortcut?: string;
  screenshotOn: boolean;
  screenshotShortcut: string;
  screenshotOnePress: boolean;
  uiLanguage: string;
  autoUpdateCheck: boolean;
  skippedUpdateVersion: string | null;
  quietApps: string[];
  counts: boolean;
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
      [s.enhanceShortcut, 'enhance'],
      [s.pasteLastShortcut, 'pasteLast'],
      [s.subtitlesShortcut, 'subtitles'],
      [s.readAloudShortcut, 'readAloud'],
      [s.screenTextShortcut, 'screenText'],
    );
    if (s.voiceEnabled) active.push([s.voiceShortcut, 'voice'], [s.voiceOriginalShortcut, 'voiceOriginal'], [s.voiceEditShortcut, 'voiceEdit']);
    if (s.companionShortcut) active.push([s.companionShortcut, 'companion']);
    if (s.screenshotOn) {
      active.push([s.screenshotShortcut, 'screenshot']);
      // One press takes the window under the pointer; Shift + the shortcut still drags a region.
      const region = s.screenshotOnePress ? withShift(s.screenshotShortcut) : null;
      if (region) active.push([region, 'screenshotRegion']);
    }
  }
  const keys: BindingsSpec['keys'] = [];
  const mouse: BindingsSpec['mouse'] = [];
  // These came later, in this order, with a default some people already gave to something else:
  // what was there before wins.
  const later: BrainActionName[] = ['voiceEdit', 'pasteLast', 'subtitles', 'readAloud', 'screenText', 'companion'];
  for (const [shortcut, action] of active) {
    if (active.some(([other, does]) => other === shortcut && later.indexOf(does) < later.indexOf(action))) continue;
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
      enhance: s.enhanceShortcut,
      voice: s.voiceShortcut,
      voiceOriginal: s.voiceOriginalShortcut,
      voiceEdit: s.voiceEditShortcut,
      subtitles: s.subtitlesShortcut,
      voiceEnabled: s.voiceEnabled,
      screenText: s.screenTextShortcut,
      lang: s.uiLanguage,
    },
    autoUpdate: s.autoUpdateCheck,
    skippedUpdate: s.skippedUpdateVersion ?? '',
    quietApps: s.quietApps,
    counts: s.counts,
  };
}
