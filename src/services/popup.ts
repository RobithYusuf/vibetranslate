import { invoke } from '@tauri-apps/api/core';
import type { TranslationKey } from '@/i18n';
import type { HistoryKind } from '@/services/history';
import type { Step } from '@/utils/made';

/** What the result window shows (TranslationPopup). It opens as soon as the text is known, and the
 *  translation comes into the same window. */
export interface PopupData {
  /** How far it is. Not set: finished. */
  stage?: 'reading' | 'translating' | 'failed';
  original: string;
  translated: string;
  sourceLang: string;
  targetLang: string;
  /** Not a translation: the text was improved, in its own language. */
  improved?: boolean;
  /** The result is on the clipboard already. */
  copied?: boolean;
  /** It can be put in place of the text that was selected. */
  replaceable?: boolean;
  /** What went wrong, or why the result is shown here. */
  note?: TranslationKey;
  /** For the history entry, when a second try is made in the window itself. */
  from?: { kind: HistoryKind; app: string; window: string; image?: string; made?: Step[] };
  /** Set when the text was read from a screenshot (useScreenshotTranslate). */
  shot?: {
    id: number;
    /** The app the region was taken over. */
    app?: string;
    at: number;
    /** Whether the capture can be fetched with `screenshot_preview`. */
    preview: boolean;
    /** A whole window was taken, in one press: perhaps only a part of it was meant. */
    whole?: boolean;
  };
}

export async function openPopup(result: PopupData): Promise<void> {
  await invoke('show_popup', { result });
}

/** Resolves to false when the user has closed it meanwhile. It does not open again. */
export async function updatePopup(result: PopupData): Promise<boolean> {
  return await invoke<boolean>('update_popup', { result }).catch(() => false);
}
