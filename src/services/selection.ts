import { invoke } from '@tauri-apps/api/core';
import { getClipboardText, setClipboardText } from '@/services/clipboard';
import { simulateCopy } from '@/services/keyboard';
import { isMacTerminalApp } from '@/hooks/useTranslation';
import { isMac } from '@/utils/helpers';
import { MAX_TRANSLATE_CHARS } from '@/utils/constants';

export type SelectionProblem = 'none' | 'long' | 'terminal';
export interface Selection { text: string; problem?: SelectionProblem }

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/**
 * The text selected in the app in front, read by copying it; the user's clipboard is put back.
 * Never in a terminal: ⌃C there stops the running program, and a paste types instead of replacing.
 */
export async function readSelection(app: string): Promise<Selection> {
  const terminal = isMac() ? isMacTerminalApp(app) : await invoke<boolean>('target_is_terminal').catch(() => false);
  if (terminal) return { text: '', problem: 'terminal' };
  const before = await getClipboardText();
  // Something the copy must replace: tells "nothing was selected" from "the same text again".
  const marker = `__vt_copy_${Date.now()}__`;
  let text = '';
  try {
    await setClipboardText(marker);
    await simulateCopy();
    const deadline = performance.now() + 900;
    do {
      const now = await getClipboardText();
      if (now && now !== marker) { text = now; break; }
      await sleep(40);
    } while (performance.now() < deadline);
  } finally {
    // An empty clipboard (or a picture, which reads as empty) cannot be written back as text.
    await setClipboardText(before).catch(() => { /* the edit replaces it anyway */ });
  }
  if (!text.trim()) return { text: '', problem: 'none' };
  if (text.length > MAX_TRANSLATE_CHARS) return { text: '', problem: 'long' };
  return { text };
}
