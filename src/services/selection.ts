import { invoke } from '@tauri-apps/api/core';
import { getClipboardText, setClipboardText } from '@/services/clipboard';
import { getTerminalSelection, simulateCopy, simulateTerminalCopy } from '@/services/keyboard';
import { isLinux } from '@/utils/helpers';
import { isTerminalApp } from '@/utils/targetApp';
import { MAX_TRANSLATE_CHARS } from '@/utils/constants';

export type SelectionProblem = 'none' | 'long' | 'terminal';
export interface Selection { text: string; problem?: SelectionProblem }

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
/** How many times the clipboard has changed, where the system counts it (not on Linux). */
const clipboardSerial = () => invoke<number | null>('clipboard_serial').catch(() => null);

/**
 * Copies what is selected in the app in front and returns it, or '' when nothing was copied (the
 * clipboard is then as it was: `before`). The clipboard has to CHANGE for its text to count:
 * without that, "nothing selected" sent whatever was copied last to be translated and pasted.
 * It is polled, because a busy app can answer well after a fixed wait.
 */
export async function copySelection(before: string, waitMs: number, tries = 2): Promise<string> {
  if (isLinux() && (await isTerminalApp(''))) return getTerminalSelection().catch(() => '');
  const serial = await clipboardSerial();
  // No counter: put something there that the copy must replace.
  const marker = serial === null ? `__vt_copy_${Date.now()}__` : null;
  if (marker) await setClipboardText(marker).catch(() => { /* the copy may still work */ });
  const restore = async () => {
    if (marker || (await clipboardSerial()) !== serial) await setClipboardText(before).catch(() => { /* nothing to put back */ });
  };
  try {
    for (let i = 0; i < tries; i++) {
      if (i > 0) await sleep(100);
      await simulateCopy();
      const deadline = performance.now() + waitMs;
      do {
        if (marker || (await clipboardSerial()) !== serial) {
          const text = await getClipboardText();
          if (text.trim() && text !== marker) return text;
        }
        await sleep(50);
      } while (performance.now() < deadline);
    }
  } catch (err) {
    await restore();
    throw err;
  }
  await restore();
  return '';
}

/**
 * The text selected in the terminal in front, on Windows and Linux. Both can be asked for it;
 * only on Windows is there a copy to fall back to (on Linux the key would reach the running
 * program as an interrupt).
 */
export async function copyTerminalSelection(): Promise<string> {
  let nothing = false;
  const direct = await getTerminalSelection().catch((e: unknown) => { nothing = /no text selected/i.test(String(e)); return ''; });
  // With nothing selected, the right-click below does not copy in the old console: it pastes.
  if (direct.trim() || nothing || isLinux()) return direct;
  const serial = await clipboardSerial();
  try {
    for (let i = 0; i < 2; i++) {
      await simulateTerminalCopy();
      await sleep(200);
      // Not by comparing the text: copying the same line again looked like a failure, and the
      // second right-click of the retry then pasted it.
      if ((await clipboardSerial()) !== serial) return await getClipboardText();
    }
  } catch (err) {
    console.warn('[Selection] terminal copy failed:', err);
  }
  // Not what was there before: that may be a password, copied long ago.
  return '';
}

/**
 * The text selected in the app in front, read by copying it; the user's clipboard is put back.
 * Never in a terminal: ⌃C there stops the running program, and a paste types instead of replacing.
 */
export async function readSelection(app: string): Promise<Selection> {
  if (await isTerminalApp(app)) return { text: '', problem: 'terminal' };
  const before = await getClipboardText();
  const text = await copySelection(before, 900, 1);
  if (!text) return { text: '', problem: 'none' };
  // An empty clipboard (or a picture, which reads as empty) cannot be written back as text.
  await setClipboardText(before).catch(() => { /* the edit replaces it anyway */ });
  if (text.length > MAX_TRANSLATE_CHARS) return { text: '', problem: 'long' };
  return { text };
}
