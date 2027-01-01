import { invoke } from '@tauri-apps/api/core';
import toast from 'react-hot-toast';
import type { TranslationKey } from '@/i18n';
import { formatShortcut } from '@/utils/formatShortcut';

const MODIFIERS = ['CommandOrControl', 'Control', 'Super', 'Alt', 'Shift'];

/** A new shortcut was kept: says so, or what may be wrong with it. `others`: the ones of everything else. */
export function saySaved(shortcut: string, others: string[], t: (key: TranslationKey) => string): void {
  const keys = shortcut.split('+'), mac = navigator.platform.toUpperCase().indexOf('MAC') >= 0;
  const mouse = /^Mouse\d+$/.test(keys[keys.length - 1]), tap = keys.length === 2 && (keys[0] === 'DoubleTap' || keys[0] === 'Tap');
  // One key alone is allowed, with a warning (it fires every time it is pressed).
  const single = keys.length === 1 && !MODIFIERS.includes(keys[0]) && !mouse;
  const reserved = mac
    ? ['CommandOrControl+Space', 'CommandOrControl+Tab', 'CommandOrControl+Q', 'CommandOrControl+W', 'CommandOrControl+H', 'CommandOrControl+M', 'CommandOrControl+C', 'CommandOrControl+V', 'CommandOrControl+X', 'CommandOrControl+Z', 'CommandOrControl+A']
    : ['Alt+Tab', 'Alt+F4', 'CommandOrControl+Escape', 'CommandOrControl+Alt+Delete'];
  // A duplicate within the app, one key that is also typed, an AltGr-risky Ctrl+Alt+letter on Windows, or a combination the system usually has.
  const warn: TranslationKey | null = others.includes(shortcut) ? 'shortcutDupWarn'
    : single && !/^F(1[3-9]|2[0-4])$/i.test(keys[0]) ? 'singleKeyWarn'
    : !mac && /^CommandOrControl\+Alt\+[A-Za-z0-9]$/.test(shortcut) ? 'shortcutAltGrWarn'
    : reserved.includes(shortcut) ? 'shortcutReservedWarn' : null;
  const good = () => { toast.success(t('shortcutSaved').replace('{keys}', formatShortcut(shortcut, mac))); };
  if (warn) { toast(t(warn), { icon: '⚠️', duration: 6000 }); return; }
  if (!mouse && !tap) { good(); return; }
  // Mouse shortcuts (and modifiers that are tapped) need the native global hook, which requires Accessibility permission.
  // If it isn't active, tell the user how to enable it (and retry the hook once granted).
  // The hook only exists while something needs it, so the FIRST such shortcut starts it:
  // give the bindings a moment to reach it before asking whether it is running.
  window.setTimeout(() => {
    void invoke<boolean>('mouse_hook_active').then((active) => {
      if (active) { good(); return; }
      void invoke('restart_mouse_hook').catch(() => {});
      toast(t('mouseHookPermission'), { icon: '🖱️', duration: 9000 });
    }).catch(good);
  }, 600);
}

/** A shortcut as it is kept: keys and mouse buttons with a plus between them, and at least one that is no modifier. */
export const isShortcut = (s: unknown): s is string => typeof s === 'string' && s.length <= 60 && /^[^\s+]{1,20}(\+[^\s+]{1,20}){0,4}$/.test(s) && s.split('+').some((k) => !MODIFIERS.includes(k));
