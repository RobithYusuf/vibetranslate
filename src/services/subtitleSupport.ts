import { useEffect, useState } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { isLinux } from '@/utils/helpers';

let known: boolean | null = null;

/** Can this computer hear what it plays? Not Linux, and not a Mac before macOS 14.2. */
export function useSubtitlesWork(): boolean {
  const [works, setWorks] = useState(known ?? !isLinux());
  useEffect(() => {
    if (known !== null) return;
    void invoke<boolean>('subtitles_supported').then((yes) => { known = yes; setWorks(yes); }).catch(() => {});
  }, []);
  return works;
}
