import { useEffect, useState } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { disable, enable, isEnabled } from '@tauri-apps/plugin-autostart';

// The app from the Microsoft Store is the same program in a package (src-tauri/src/packaged.rs).
// The Store updates it, and Windows starts it at login by a task of the package.

let asked: Promise<boolean> | null = null;

/** Whether the app runs as a package of the Store. */
export const isPackaged = (): Promise<boolean> => (asked ??= invoke<boolean>('is_packaged').catch(() => false));

/** The same for a page; null until it is known. */
export function usePackaged(): boolean | null {
  const [packaged, setPackaged] = useState<boolean | null>(null);
  useEffect(() => {
    let here = true;
    void isPackaged().then((is) => { if (here) setPackaged(is); });
    return () => { here = false; };
  }, []);
  return packaged;
}

/** Whether the system starts the app at login. */
export const startsAtLogin = async (): Promise<boolean> =>
  (await isPackaged()) ? invoke<boolean>('packaged_starts_at_login') : isEnabled();

/** Switches it, and says what became of it: Windows may keep it off (then its own page for that opens). */
export const setStartAtLogin = async (on: boolean): Promise<boolean> => {
  if (await isPackaged()) return invoke<boolean>('packaged_start_at_login', { on });
  await (on ? enable() : disable());
  return on;
};
