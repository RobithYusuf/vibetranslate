import { useCallback, useEffect, useRef, useState } from 'react';
import { invoke } from '@tauri-apps/api/core';
import toast from 'react-hot-toast';
import { useI18n } from '@/i18n';
import { useAppStore } from '@/stores/appStore';
import { formatShortcut } from '@/utils/formatShortcut';
import { isLinux } from '@/utils/helpers';
import { sideModifierFromCode } from '@/utils/mouseShortcut';

/** The shortcuts that can be recorded. The later ones live in the preferences, under `<kind>Shortcut`. */
export const PREF_SHORTCUTS = ['voiceEdit', 'pasteLast', 'subtitles', 'readAloud', 'screenText', 'screenshot', 'companion'] as const;
type PrefShortcut = (typeof PREF_SHORTCUTS)[number];
const isPrefShortcut = (k: string): k is PrefShortcut => (PREF_SHORTCUTS as readonly string[]).includes(k);
export type RecKind = 'translate' | 'popup' | 'enhance' | 'voice' | 'voiceOriginal' | PrefShortcut;

// Modifier tokens (used to tell whether the combo already has a "real" key).
const MODIFIER_TOKENS = ['CommandOrControl', 'Control', 'Super', 'Alt', 'Shift'];

/** Listens for the keys or the mouse button of a new shortcut while `isRecording` says which one, and keeps it. */
export function useShortcutRecorder() {
  const { t } = useI18n();
  const {
    shortcut, popupShortcut, enhanceShortcut, voiceShortcut, voiceOriginalShortcut, prefs,
    setShortcut, setPopupShortcut, setEnhanceShortcut, setVoiceShortcut, setVoiceOriginalShortcut, setPref, setRecordingShortcut,
  } = useAppStore();
  const [isRecording, setIsRecording] = useState<RecKind | null>(null);
  const [savedShortcut, setSavedShortcut] = useState<{ which: string; shortcut: string } | null>(null);
  const [recordedKeys, setRecordedKeys] = useState<string[]>([]);

  // Apply a completed shortcut. Takes the keys array DIRECTLY (not from React state) so a
  // fast/synthetic keystroke — e.g. from a mouse-macro button that fires keydown+keyup in
  // microseconds — isn't lost to the keydown→keyup state-commit race. Guarded on isRecording
  // so a fallback call after it already finalized is a harmless no-op.
  const finalizeShortcut = useCallback((keys: string[]) => {
    const which = isRecording;
    if (!which) return;
    const singleFnKey = keys.length === 1 && /^F([1-9]|1[0-9]|2[0-4])$/i.test(keys[0]);
    // A mouse shortcut is any combo ENDING in a mouse button (Mouse1/3/4/5), with or without
    // modifiers — e.g. "Mouse3", "Alt+Mouse3", "CommandOrControl+Shift+Mouse4".
    const mouseShortcut = keys.length > 0 && /^Mouse\d+$/.test(keys[keys.length - 1]);
    const modifierTap = keys.length === 2 && (keys[0] === 'DoubleTap' || keys[0] === 'Tap');
    // One key alone is allowed, with a warning below (it fires every time it is pressed).
    const singleKey = keys.length === 1 && !MODIFIER_TOKENS.includes(keys[0]) && !mouseShortcut;
    if (keys.length < 2 && !singleFnKey && !singleKey && !mouseShortcut) return;
    // ⌘⇧ let go of without a third key: no system can register that, so keep listening.
    if (keys.every((k) => MODIFIER_TOKENS.includes(k))) { setRecordedKeys([]); return; }
    const newShortcut = keys.join('+');
    if (which === 'translate') setShortcut(newShortcut);
    else if (which === 'popup') setPopupShortcut(newShortcut);
    else if (which === 'enhance') setEnhanceShortcut(newShortcut);
    else if (which === 'voice') setVoiceShortcut(newShortcut);
    else if (which === 'voiceOriginal') setVoiceOriginalShortcut(newShortcut);
    else if (isPrefShortcut(which)) setPref(`${which}Shortcut`, newShortcut);
    setSavedShortcut({ which, shortcut: newShortcut });
    setIsRecording(null);
    setRecordedKeys([]);

    // Conflict check: warn (but still apply) on a duplicate within the app, an AltGr-risky
    // Ctrl+Alt+letter on Windows, or a combo the OS usually reserves.
    const macNow = navigator.platform.toUpperCase().indexOf('MAC') >= 0;
    const others = ([
      ['translate', shortcut], ['popup', popupShortcut],
      ['enhance', enhanceShortcut], ['voice', voiceShortcut], ['voiceOriginal', voiceOriginalShortcut],
      ...PREF_SHORTCUTS.map((k) => [k, prefs[`${k}Shortcut`]] as const),
    ] as const).filter(([k]) => k !== which).map(([, v]) => v);
    const reserved = macNow
      ? ['CommandOrControl+Space', 'CommandOrControl+Tab', 'CommandOrControl+Q', 'CommandOrControl+W', 'CommandOrControl+H', 'CommandOrControl+M', 'CommandOrControl+C', 'CommandOrControl+V', 'CommandOrControl+X', 'CommandOrControl+Z', 'CommandOrControl+A']
      : ['Alt+Tab', 'Alt+F4', 'CommandOrControl+Escape', 'CommandOrControl+Alt+Delete'];
    let warnKey: 'shortcutDupWarn' | 'shortcutAltGrWarn' | 'shortcutReservedWarn' | 'singleKeyWarn' | null = null;
    if (others.includes(newShortcut)) warnKey = 'shortcutDupWarn';
    else if (singleKey && !/^F(1[3-9]|2[0-4])$/i.test(keys[0])) warnKey = 'singleKeyWarn';
    else if (!macNow && /^CommandOrControl\+Alt\+[A-Za-z0-9]$/.test(newShortcut)) warnKey = 'shortcutAltGrWarn';
    else if (reserved.includes(newShortcut)) warnKey = 'shortcutReservedWarn';

    if (warnKey) {
      toast(t(warnKey), { icon: '⚠️', duration: 6000 });
    } else if (mouseShortcut || modifierTap) {
      // Mouse shortcuts (and double-tapped modifiers) need the native global hook, which requires Accessibility permission.
      // If it isn't active, tell the user how to enable it (and retry the hook once granted).
      // The hook only exists while something needs it, so the FIRST such shortcut starts it:
      // give the bindings a moment to reach it before asking whether it is running.
      window.setTimeout(() => {
        void invoke<boolean>('mouse_hook_active').then((active) => {
          if (active) {
            toast.success(t('shortcutSaved').replace('{keys}', formatShortcut(newShortcut, macNow)));
          } else {
            void invoke('restart_mouse_hook').catch(() => {});
            toast(t('mouseHookPermission'), { icon: '🖱️', duration: 9000 });
          }
        }).catch(() => toast.success(t('shortcutSaved').replace('{keys}', formatShortcut(newShortcut, macNow))));
      }, 600);
    } else {
      toast.success(t('shortcutSaved').replace('{keys}', formatShortcut(newShortcut, macNow)));
    }
  }, [isRecording, setShortcut, setPopupShortcut, setEnhanceShortcut, setVoiceShortcut, setVoiceOriginalShortcut, shortcut, popupShortcut, enhanceShortcut, voiceShortcut, voiceOriginalShortcut, prefs, setPref, t]);

  // Double-tapping a lone modifier records "DoubleTap+RightAlt" (left/right kept apart). Same
  // timing as the native hook: a press under 350 ms, the second press within 400 ms.
  // One tap, nothing after it for a moment: "Tap+RightAlt" (pressed once).
  const modTapRef = useRef<{ code: string; downAt: number; clean: boolean; lastUp: number; lastCode: string }>(
    { code: '', downAt: 0, clean: false, lastUp: 0, lastCode: '' },
  );
  const singleTapTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const cancelSingleTap = () => {
    if (singleTapTimer.current) clearTimeout(singleTapTimer.current);
    singleTapTimer.current = null;
  };
  useEffect(() => () => cancelSingleTap(), []);
  useEffect(() => { if (!isRecording) cancelSingleTap(); }, [isRecording]);

  const handleKeyDown = useCallback((e: KeyboardEvent) => {
    if (!isRecording) return;
    e.preventDefault();
    e.stopPropagation();
    cancelSingleTap(); // any press after a tap: not a single tap
    const side = sideModifierFromCode(e.code);
    const tap = modTapRef.current;
    if (side && !e.repeat) {
      const lone = [e.metaKey, e.ctrlKey, e.altKey, e.shiftKey].filter(Boolean).length <= 1;
      const now = performance.now();
      if (lone && tap.lastCode === e.code && now - tap.lastUp <= 400) {
        tap.lastCode = '';
        finalizeShortcut(['DoubleTap', side]);
        return;
      }
      tap.code = lone ? e.code : '';
      tap.downAt = now;
      tap.clean = lone;
      tap.lastCode = '';
    } else if (!side) {
      tap.clean = false;
      tap.lastCode = '';
    }

    const keys: string[] = [];
    // Primary modifier is platform-specific: on macOS it's Cmd (metaKey), on Windows/Linux
    // it's Ctrl (ctrlKey). Map the primary to the portable "CommandOrControl" token so the
    // recorded shortcut works on both platforms; the physical Win/Super key maps to "Super".
    const isMacKb = navigator.platform.toUpperCase().indexOf('MAC') >= 0;
    if (isMacKb) {
      if (e.metaKey) keys.push('CommandOrControl');   // Cmd
      else if (e.ctrlKey) keys.push('Control');
    } else {
      if (e.ctrlKey) keys.push('CommandOrControl');   // Ctrl (portable primary)
      else if (e.metaKey) keys.push('Super');         // Win / Super key
    }
    if (e.altKey) keys.push('Alt');
    if (e.shiftKey) keys.push('Shift');

    // Normalize the key name. e.key is unreliable for Space (' ') and for Option
    // combos (which produce special chars like '√'), so fall back to e.code.
    let key = e.key;
    if (key === ' ' || e.code === 'Space') key = 'Space';
    else if (key.length === 1) {
      if (/^Key[A-Z]$/.test(e.code)) key = e.code.slice(3);        // KeyV -> V
      else if (/^Digit[0-9]$/.test(e.code)) key = e.code.slice(5); // Digit1 -> 1
      else key = key.toUpperCase();
    }
    if (!['Meta', 'Control', 'Alt', 'Shift'].includes(key)) {
      keys.push(key);
    }
    setRecordedKeys(keys); // for the live display
    // If the combo has a real (non-modifier) key it's complete — finalize NOW, synchronously,
    // so fast/synthetic input (mouse-macro keystrokes) is captured reliably.
    const last = keys[keys.length - 1];
    if (keys.length > 0 && !MODIFIER_TOKENS.includes(last)) finalizeShortcut(keys);
  }, [isRecording, finalizeShortcut]);

  const handleKeyUp = useCallback((e: KeyboardEvent) => {
    if (!isRecording) return;
    e.preventDefault();
    const tap = modTapRef.current;
    if (sideModifierFromCode(e.code) && tap.code === e.code) {
      const now = performance.now();
      if (tap.clean && now - tap.downAt <= 350 && !isLinux()) {
        tap.lastCode = e.code;
        tap.lastUp = now;
        // No second press within the double-tap window: it was pressed once.
        const side = sideModifierFromCode(e.code);
        cancelSingleTap();
        singleTapTimer.current = setTimeout(() => {
          singleTapTimer.current = null;
          if (side && modTapRef.current.lastCode === e.code) {
            modTapRef.current.lastCode = '';
            finalizeShortcut(['Tap', side]);
          }
        }, 420);
      }
      tap.code = '';
    }
    // Fallback for slow human input where keydown didn't yet see a real key; no-op if
    // finalizeShortcut already ran (isRecording is null by then).
    finalizeShortcut(recordedKeys);
  }, [isRecording, recordedKeys, finalizeShortcut]);

  // Extract held keyboard modifiers from a mouse event, matching handleKeyDown's naming.
  const mouseMods = useCallback((e: MouseEvent) => {
    const mods: string[] = [];
    const isMacKb = navigator.platform.toUpperCase().indexOf('MAC') >= 0;
    if (isMacKb) {
      if (e.metaKey) mods.push('CommandOrControl');
      else if (e.ctrlKey) mods.push('Control');
    } else {
      if (e.ctrlKey) mods.push('CommandOrControl');
      else if (e.metaKey) mods.push('Super');
    }
    if (e.altKey) mods.push('Alt');
    if (e.shiftKey) mods.push('Shift');
    return mods;
  }, []);

  // Pressing an EXTRA button (middle=1, back=3, forward=4, side=5) starts a "pending hold": if the
  // user then clicks ANOTHER button it's a chord ("Hold3+Mouse0" = hold Back, left-click); if they
  // just release it, it's a plain single-button shortcut ("Mouse3"). Modifiers held at press time
  // are captured for combos like "⌥+Back".
  const pendingHoldRef = useRef<number | null>(null);
  const pendingHoldModsRef = useRef<string[]>([]);

  const handleMouseDown = useCallback((e: MouseEvent) => {
    if (!isRecording || isLinux()) return;
    // Second press while an extra button is held → chord (hold + this click).
    if (pendingHoldRef.current !== null && e.button !== pendingHoldRef.current) {
      e.preventDefault();
      e.stopPropagation();
      const hold = pendingHoldRef.current;
      pendingHoldRef.current = null;
      finalizeShortcut([...pendingHoldModsRef.current, `Hold${hold}`, `Mouse${e.button}`]);
      return;
    }
    // First press of an extra button → start a pending hold (wait for a second click or release).
    if (e.button === 1 || e.button >= 3) {
      e.preventDefault();
      e.stopPropagation();
      pendingHoldRef.current = e.button;
      pendingHoldModsRef.current = mouseMods(e);
    }
  }, [isRecording, finalizeShortcut, mouseMods]);

  const handleMouseUp = useCallback((e: MouseEvent) => {
    if (!isRecording) return;
    // Released the held extra button without a second click → plain single-button shortcut.
    if (pendingHoldRef.current !== null && e.button === pendingHoldRef.current) {
      e.preventDefault();
      e.stopPropagation();
      const hold = pendingHoldRef.current;
      pendingHoldRef.current = null;
      finalizeShortcut([...pendingHoldModsRef.current, `Mouse${hold}`]);
    }
  }, [isRecording, finalizeShortcut]);

  useEffect(() => {
    if (isRecording) {
      window.addEventListener('keydown', handleKeyDown, true);
      window.addEventListener('keyup', handleKeyUp, true);
      window.addEventListener('mousedown', handleMouseDown, true);
      window.addEventListener('mouseup', handleMouseUp, true);
    } else {
      pendingHoldRef.current = null; // clear any stale pending hold when recording stops
    }
    return () => {
      window.removeEventListener('keydown', handleKeyDown, true);
      window.removeEventListener('keyup', handleKeyUp, true);
      window.removeEventListener('mousedown', handleMouseDown, true);
      window.removeEventListener('mouseup', handleMouseUp, true);
    };
  }, [isRecording, handleKeyDown, handleKeyUp, handleMouseDown, handleMouseUp]);

  // While recording, tell the native mouse hook (via the shared flag) to stop swallowing/
  // triggering mouse buttons, so the button being pressed reaches this recorder and doesn't fire
  // its bound action. Covers every start/stop path since it just tracks isRecording.
  useEffect(() => {
    setRecordingShortcut(isRecording !== null);
  }, [isRecording, setRecordingShortcut]);

  return { isRecording, setIsRecording, savedShortcut, setSavedShortcut, recordedKeys, setRecordedKeys };
}
