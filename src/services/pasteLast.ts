import { invoke } from '@tauri-apps/api/core';
import { useAppStore } from '@/stores/appStore';
import { diag, errorKind } from '@/services/diag';
import { captureForegroundHwnd, offerText, simulatePasteToApp } from '@/services/keyboard';
import { endLoading, hideLoading, showLoading, type LoadingState } from '@/services/loading';
import { isTerminalApp, sanitizeForTerminal, withoutActingChars } from '@/utils/targetApp';
import { failureNote } from '@/utils/failure';
import { sleep } from '@/utils/helpers';

let busy = false;

/**
 * Put the last result (a dictation, a translation, an improved text) where the user is now: it went
 * to the wrong place, or is wanted once more. The text comes from Rust, which keeps it while the app
 * runs, also when no history is kept.
 */
export async function pasteLast(): Promise<void> {
  if (busy) return;
  busy = true;
  const say = async (state: LoadingState) => {
    busy = false; // a second try need not wait until this is read
    if (!useAppStore.getState().loadingEnabled) return;
    await showLoading(state);
    await endLoading(state);
    await hideLoading();
  };
  try {
    const last = await invoke<{ kind: string; text: string } | null>('last_result');
    if (!last) return await say({ status: 'error', note: 'lnNothingYet' });
    // Where the user is now, not where the last dictation began: that is what the long pin records.
    const app = await captureForegroundHwnd(true, true).catch(() => '');
    const [pos, pid] = await Promise.all([
      invoke<[number, number] | null>('get_captured_target_pos').catch(() => null),
      invoke<number | null>('get_captured_target_pid').catch(() => null),
    ]);
    // Dictated line breaks are meant; those of a translation would run a command in a terminal.
    const dictated = last.kind.startsWith('voice');
    const text = !dictated && (await isTerminalApp(app)) ? sanitizeForTerminal(last.text) : withoutActingChars(last.text);
    await offerText(text);
    await sleep(50);
    const landed = await simulatePasteToApp(app, pos, pid, text, false);
    diag('keys', `last result pasted again chars=${text.length} ${landed ?? ''}`);
    if (landed === 'untaken' || landed === 'gone') await say({ status: 'done', what: 'copy', note: 'lnClickPaste' });
    else if (landed === 'unsure') await say({ status: 'done', what: 'paste', note: 'lnUnsure' });
    // Otherwise the text on the page says it.
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    diag('keys', `last result not pasted: ${errorKind(msg)}`);
    await say({ status: 'error', note: failureNote(msg) });
  } finally {
    busy = false;
  }
}
