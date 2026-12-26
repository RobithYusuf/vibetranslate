import type { ReactNode } from 'react';
import { isMac } from '@/utils/helpers';

const SIGNS: Record<string, string> = isMac()
  ? { Cmd: '⌘', Option: '⌥', Shift: '⇧', Ctrl: '⌃' }
  : { Shift: '⇧' };

/** A shortcut that arrives formatted ("Cmd + Option + V"), as one cap for each key. */
export const finishCaps = (keys: string) => (keys ? keys.split(' + ').map((p) => SIGNS[p] ?? p) : []);

export const Cap = ({ children }: { children: ReactNode }) => (
  <kbd className="inline-flex h-[20px] min-w-[20px] items-center justify-center whitespace-nowrap rounded-[5px] border border-key-line bg-key px-1 font-sans text-[11px] font-medium leading-none text-hud-ink">
    {children}
  </kbd>
);
