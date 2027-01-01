import { invoke } from '@tauri-apps/api/core';
import { translations, type TranslationKey } from '@/i18n';
import { useAppStore } from '@/stores/appStore';
import { diag, errorKind } from '@/services/diag';
import { setClipboardText } from '@/services/clipboard';
import { beginning, endLoading, hideLoading, setLoading, showLoading, type LoadingState } from '@/services/loading';
import { notify } from '@/services/notify';
import { withoutActingChars } from '@/utils/targetApp';

let run = 0;

/**
 * The text in a region of the screen, on the clipboard as it is written there. It is read on this
 * computer; neither the picture nor the text is kept.
 */
export async function copyScreenText(): Promise<void> {
  const mine = ++run; // pressed again: the crosshair of the last one is gone
  const st = useAppStore.getState();
  const fail = async (note: TranslationKey) => {
    if (!st.loadingEnabled) return await notify(translations[st.uiLanguage].screenTextLabel, translations[st.uiLanguage][note]);
    const state: LoadingState = { status: 'error', note };
    await showLoading(state);
    await endLoading(state);
    await hideLoading();
  };
  try {
    const shot = await invoke<{ text: string } | null>('screenshot_text', { mode: 'region', hint: translations[st.uiLanguage].shotCopyHint, keep: false });
    if (!shot || mine !== run) return; // Esc
    const text = withoutActingChars(shot.text).trim();
    diag('screenshot', `text copied chars=${text.length}`);
    if (!text) return await fail('leNoTextInPicture');
    await setClipboardText(text);
    const done: LoadingState = { status: 'done', what: 'copy', text: beginning(text) };
    if (!st.loadingEnabled) return await notify(translations[st.uiLanguage].vsCopied, beginning(text));
    await showLoading(done);
    await setLoading(done);
    await endLoading(done);
    await hideLoading();
  } catch (e) {
    const msg = String(e);
    if (msg.includes('open again')) return await fail('leScreenAgain');
    if (msg.includes('permission')) {
      diag('screenshot', 'screen recording not granted');
      void invoke('open_screen_recording_settings').catch(() => {});
      return await fail('leScreenAccess');
    }
    diag('screenshot', `text not copied: ${errorKind(msg)}`);
    await fail('leNoTextInPicture');
  }
}
