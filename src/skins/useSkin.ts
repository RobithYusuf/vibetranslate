import { useCallback, useEffect, useState } from 'react';
import { readSkin, saveSkin, SKIN_KEY, type Skin } from './skins';

/** The skin the app wears now, in every window that asks. */
export function useSkin(): [Skin, (skin: Skin) => void] {
  const [skin, setSkin] = useState<Skin>(readSkin);
  useEffect(() => {
    const read = () => setSkin(readSkin());
    const other = (e: StorageEvent) => { if (e.key === SKIN_KEY) read(); };
    window.addEventListener('vt-theme', read);
    window.addEventListener('storage', other);
    return () => { window.removeEventListener('vt-theme', read); window.removeEventListener('storage', other); };
  }, []);
  return [skin, useCallback((next: Skin) => { setSkin(next); saveSkin(next); }, [])];
}
