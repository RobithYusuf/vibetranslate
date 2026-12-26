import { useCallback, useEffect, useState } from 'react';
import { isSkinKey, windowSkin } from '@/skins/skins';

/**
 * Light / dark / follow-macOS theme. Stored in localStorage, which every window of the app
 * shares (same origin), so the overlays and the popup follow the Settings choice; the
 * `storage` event carries a change to windows that are already open.
 */
export type ThemePref = 'system' | 'light' | 'dark';

const KEY = 'vibetranslate_theme';
const DARK_QUERY = '(prefers-color-scheme: dark)';

export function readThemePref(): ThemePref {
  try {
    const v = localStorage.getItem(KEY);
    if (v === 'light' || v === 'dark' || v === 'system') return v;
  } catch { /* storage unavailable */ }
  return 'system';
}

function resolve(pref: ThemePref): 'light' | 'dark' {
  if (pref !== 'system') return pref;
  return window.matchMedia?.(DARK_QUERY).matches ? 'dark' : 'light';
}

function apply(pref: ThemePref) {
  const mode = resolve(pref);
  document.documentElement.dataset.theme = mode;
  document.documentElement.dataset.skin = windowSkin();
}

/** Applies the theme to this window and keeps it in sync. Call once per window (App). */
export function useApplyTheme() {
  useEffect(() => {
    apply(readThemePref());
    const mq = window.matchMedia?.(DARK_QUERY);
    const onScheme = () => apply(readThemePref());
    const onStorage = (e: StorageEvent) => { if (e.key === KEY || isSkinKey(e.key)) apply(readThemePref()); };
    const onLocal = () => apply(readThemePref());
    mq?.addEventListener?.('change', onScheme);
    window.addEventListener('storage', onStorage);
    window.addEventListener('vt-theme', onLocal);
    return () => {
      mq?.removeEventListener?.('change', onScheme);
      window.removeEventListener('storage', onStorage);
      window.removeEventListener('vt-theme', onLocal);
    };
  }, []);
}

/** The stored preference plus a setter (Settings → Tampilan → Tema). */
export function useThemePref(): [ThemePref, (p: ThemePref) => void] {
  const [pref, setPref] = useState<ThemePref>(readThemePref);
  const set = useCallback((p: ThemePref) => {
    try { localStorage.setItem(KEY, p); } catch { /* storage unavailable */ }
    setPref(p);
    // `storage` only fires in OTHER windows; tell this one directly.
    window.dispatchEvent(new Event('vt-theme'));
  }, []);
  return [pref, set];
}

// Apply at import time, before React's first paint, so no window flashes the wrong mode.
if (typeof document !== 'undefined') apply(readThemePref());
