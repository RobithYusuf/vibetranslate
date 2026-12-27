import { createContext, useCallback, useContext, useEffect, useState } from 'react';
import { isSkinKey, readNoticeDressed, readPopupChoice, readPopupSkin, saveNoticeDressed, savePopupChoice, saveSkin, windowSkin, type PopupPart, type PopupSkin, type Skin } from './skins';

/** Follows a choice that this window or another one may change. */
function useStored<T>(read: () => T): [T, (v: T) => void] {
  const [now, setNow] = useState<T>(read);
  useEffect(() => {
    const again = () => setNow(read());
    const other = (e: StorageEvent) => { if (isSkinKey(e.key)) again(); };
    window.addEventListener('vt-theme', again);
    window.addEventListener('storage', other);
    return () => { window.removeEventListener('vt-theme', again); window.removeEventListener('storage', other); };
  }, [read]);
  return [now, setNow];
}

/** A part of a page that wears something else: the samples of the popups in Settings. */
export const Worn = createContext<Skin | null>(null);

/** The skin this window (or this part of it) wears now. */
export function useSkin(): [Skin, (skin: Skin) => void] {
  const worn = useContext(Worn);
  const [skin, setSkin] = useStored(windowSkin);
  return [worn ?? skin, useCallback((next: Skin) => { setSkin(next); saveSkin(next); }, [setSkin])];
}

const popupOf = { voice: () => readPopupChoice('voice'), text: () => readPopupChoice('text') };
export function usePopupChoice(part: PopupPart = 'voice'): [PopupSkin, (own: PopupSkin) => void] {
  const [own, setOwn] = useStored(popupOf[part]);
  return [own, useCallback((next: PopupSkin) => { setOwn(next); savePopupChoice(next, part); }, [setOwn, part])];
}

const voiceSkin = () => readPopupSkin('voice');
export const usePopupSkin = (): Skin => useStored(voiceSkin)[0];

export function useNoticeDressed(): [boolean, (on: boolean) => void] {
  const [on, setOn] = useStored(readNoticeDressed);
  return [on, useCallback((next: boolean) => { setOn(next); saveNoticeDressed(next); }, [setOn])];
}
