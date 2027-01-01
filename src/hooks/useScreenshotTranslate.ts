import { useCallback, useRef } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';
import { useAppStore } from '@/stores/appStore';
import { translateText } from '@/services/openai';
import { notify } from '@/services/notify';
import { countFailure } from '@/services/counts';
import { diag, errorKind } from '@/services/diag';
import { foregroundContext, recordHistory } from '@/services/history';
import { endLoading, hideLoading, showLoading, type LoadingState } from '@/services/loading';
import { openPopup, updatePopup, type PopupData } from '@/services/popup';
import { failureNote } from '@/utils/failure';
import { translations, type TranslationKey } from '@/i18n';
import { LANGUAGE_MAP } from '@/utils/constants';
import { step, type Step } from '@/utils/made';
import { isMac } from '@/utils/helpers';

interface Shot {
  text: string;
  image: string;
  /** Language of the text read on this device ('' = not sure). */
  lang: string;
  /** The capture is available to the popup (`screenshot_preview`). */
  preview: boolean;
  /** How it was taken: 'window' (one press) or 'region'. */
  mode: string;
}

/**
 * Which way to translate a screenshot. Usually it is text to READ, so text already in the
 * target language goes to the other language of the pair (an English dialog with "from
 * Indonesian to English" set comes out in Indonesian), instead of a copy of itself. With "from"
 * on auto there is no pair: then to the computer's language, or English when it is already that.
 */
export function screenshotDirection(detected: string, source: string, target: string, computer = navigator.language) {
  const known = detected && detected !== 'auto' && LANGUAGE_MAP[detected] ? detected : '';
  const from = known || source;
  if (!known || known !== target) return { from, to: target };
  const own = computer.split('-')[0].toLowerCase();
  const other = [source, own, 'en'].find((l) => l !== 'auto' && l !== known && LANGUAGE_MAP[l]);
  return { from, to: other ?? target };
}

/**
 * Screenshot → translate: drag a region, the text in it is read on this device (ocr.rs),
 * translated, and shown in the translation popup. macOS and Windows.
 */
export function useScreenshotTranslate() {
  // The latest press. One that comes while an earlier one still waits for its region replaces it.
  const runRef = useRef(0);
  const stepRef = useRef<'idle' | 'choosing' | 'working'>('idle');

  /** `mode` 'window': take the window under the pointer at once; 'region': drag a region. */
  return useCallback(async (mode: 'window' | 'region' = 'region') => {
    if (stepRef.current === 'working') {
      diag('screenshot', 'pressed again while the last one is being translated');
      return;
    }
    const run = ++runRef.current;
    const mine = () => run === runRef.current;
    stepRef.current = 'choosing';
    diag('screenshot', `pressed (${mode})`);
    const st = useAppStore.getState();
    // Every press ends in something to see. The indicator says it where the user is looking; the
    // system's own notification may be switched off, or lost among others.
    let shown = false;
    const say = async (note: TranslationKey, title: string, body: string) => {
      void notify(title, body);
      if (!st.loadingEnabled) return;
      const state: LoadingState = { status: 'error', note };
      shown = true;
      await showLoading(state);
      if (mine()) stepRef.current = 'idle'; // trying again need not wait until this is read
      await endLoading(state);
    };
    // The app in front before the crosshair appears: where the text was.
    const place = foregroundContext();
    // The window with the result opens as soon as the choice is made, and shows the picture and how
    // far it is: reading a full window takes a second or more on a busy Mac, and with nothing on the
    // screen the shortcut seemed dead. (All that changes it goes through `popup`, one by one.)
    const id = Date.now();
    let data: PopupData | null = null;
    let popup: Promise<unknown> = Promise.resolve();
    const tell = (next: Partial<PopupData>) => {
      const first = !data;
      const now: PopupData = data = { original: '', translated: '', sourceLang: st.sourceLang, targetLang: st.targetLang, ...data, ...next };
      popup = popup.then<unknown>(() => (first ? openPopup(now) : updatePopup(now))).catch((e) => { diag('screenshot', `window: ${errorKind(String(e))}`); });
      return popup;
    };
    const un = await listen<boolean>('screenshot-taken', async (e) => {
      if (!mine()) return;
      stepRef.current = 'working';
      const { app } = await place;
      if (!mine() || (data && data.stage !== 'reading')) return; // read already
      void tell({ stage: 'reading', shot: { id, app: app || undefined, at: id, preview: e.payload, whole: mode === 'window' } });
    });
    // The window's cancel button.
    const cancel = new AbortController();
    const unCancel = await listen('translation-cancel', () => {
      cancel.abort();
      // Another one may be taken at once: this one is still reading, but nobody waits for it.
      if (mine()) stepRef.current = 'idle';
    });
    try {
      const ctx = await place;
      let shot: Shot | null;
      try {
        shot = await invoke<Shot | null>('screenshot_text', { mode, hint: translations[st.uiLanguage].shotHint });
      } catch (e) {
        if (String(e).includes('open again')) {
          await say('leScreenAgain', 'Open VibeTranslate again', 'Screen Recording is allowed. It takes effect once the app was opened again.');
          return;
        }
        if (String(e).includes('permission')) {
          diag('screenshot', 'screen recording not granted');
          void invoke('open_screen_recording_settings').catch(() => {});
          await say('leScreenAccess', 'Allow Screen Recording',
            'Turn on VibeTranslate in System Settings › Privacy & Security › Screen Recording, then press the shortcut again.');
          return;
        }
        throw e;
      }
      if (shot === null || cancel.signal.aborted) return; // Esc, cancelled, or pressed again
      const text = shot.text;
      if (!text.trim()) {
        diag('screenshot', `no text found by=${shot.mode}`);
        await tell({ stage: 'failed', note: 'leNoTextInPicture', shot: { id, app: ctx.app || undefined, at: id, preview: shot.preview, whole: shot.mode === 'window' } });
        return;
      }
      const { from, to } = screenshotDirection(shot.lang, st.sourceLang, st.targetLang);
      diag('screenshot', `read chars=${text.length} lang=${shot.lang || '?'} ${from}->${to} by=${shot.mode}`);

      const made: Step[] = [{ did: 'read', by: isMac() ? 'vision' : 'windows-ocr', at: 'here', ms: 0 }];
      const origin = { kind: 'screenshot' as const, app: ctx.app, window: ctx.window, image: shot.image, made };
      void tell({ stage: 'translating', original: text, sourceLang: from, targetLang: to, from: origin, shot: { id, app: ctx.app || undefined, at: id, preview: shot.preview, whole: shot.mode === 'window' } });
      const t0 = performance.now();
      const model = st.provider === 'custom' ? st.customModel : st.model;
      const result = await translateText({
        text,
        sourceLang: from,
        targetLang: to,
        apiKey: st.apiKeys[st.provider] || '',
        provider: st.provider,
        model: model === 'auto' ? undefined : model,
        baseURL: st.provider === 'custom' ? st.customBaseURL : undefined,
        signal: cancel.signal,
      });
      if (cancel.signal.aborted) return;
      recordHistory({
        ...origin,
        source: text,
        result: result.translatedText,
        sourceLang: result.detectedLang || from,
        targetLang: to,
        made: [...made, step('translated', result.who, t0)],
      });
      await tell({ stage: undefined, translated: result.translatedText, sourceLang: result.detectedLang || from });
      diag('screenshot', `translated in ${Math.round(performance.now() - t0)}ms, shown`);
      if (st.soundEnabled) void invoke('play_sound', { soundType: 'success' }).catch(() => {});
    } catch (e) {
      if (cancel.signal.aborted) return;
      const msg = e instanceof Error ? e.message : String(e);
      diag('screenshot', `failed: ${errorKind(msg)}`);
      countFailure(msg);
      if (st.soundEnabled) void invoke('play_sound', { soundType: 'error' }).catch(() => {});
      // Read, but not translated: the window has the text, and a button to try once more.
      if (data) await tell({ stage: 'failed', note: failureNote(msg) });
      else await say(failureNote(msg), 'Screenshot translation failed', msg.substring(0, 160));
    } finally {
      un();
      unCancel();
      if (shown) await hideLoading();
      if (mine()) stepRef.current = 'idle';
    }
  }, []);
}
