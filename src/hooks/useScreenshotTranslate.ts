import { useCallback, useRef } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';
import { useAppStore } from '@/stores/appStore';
import { translateText } from '@/services/openai';
import { notify } from '@/services/notify';
import { diag, errorKind } from '@/services/diag';
import { foregroundContext, recordHistory } from '@/services/history';
import { endLoading, hideLoading, setLoading, showLoading, type LoadingState } from '@/services/loading';
import type { TranslationKey } from '@/i18n';
import { LANGUAGE_MAP } from '@/utils/constants';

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
 * Screenshot → translate: drag a region (the system crosshair), the text in it is read on
 * this device (ocr.rs), translated, and shown in the translation popup. macOS only.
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
    let shown: Promise<void> | null = null;
    const say = async (note: TranslationKey, title: string, body: string) => {
      void notify(title, body);
      if (!st.loadingEnabled) return;
      const state: LoadingState = { status: 'error', note };
      if (shown) await shown;
      else await (shown = showLoading(state));
      if (mine()) stepRef.current = 'idle'; // trying again need not wait until this is read
      await endLoading(state);
    };
    // From the moment there is a picture: reading a full window takes a second or more on a busy
    // Mac, and with nothing on the screen the shortcut seemed dead.
    const un = await listen('screenshot-taken', () => {
      if (!mine() || shown) return;
      stepRef.current = 'working';
      if (st.loadingEnabled) shown = showLoading({ status: 'loading', what: 'read' });
    });
    // The indicator's cancel button.
    const cancel = new AbortController();
    const unCancel = await listen('translation-cancel', () => cancel.abort());
    try {
      // The app in front before the crosshair appears: where the text was.
      const ctx = await foregroundContext();
      let shot: Shot | null;
      try {
        shot = await invoke<Shot | null>('screenshot_text', { mode });
      } catch (e) {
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
        await say('leNoTextInPicture', 'No text found', 'There was no readable text in that area. Try a larger or sharper region.');
        return;
      }
      const { from, to } = screenshotDirection(shot.lang, st.sourceLang, st.targetLang);
      diag('screenshot', `read chars=${text.length} lang=${shot.lang || '?'} ${from}->${to} by=${shot.mode}`);

      if (shown) {
        await shown;
        await setLoading({ status: 'loading', what: 'translate' });
      }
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
        kind: 'screenshot',
        source: text,
        result: result.translatedText,
        sourceLang: result.detectedLang || from,
        targetLang: to,
        app: ctx.app,
        window: ctx.window,
        image: shot.image,
      });
      const data = {
        original: text,
        translated: result.translatedText,
        sourceLang: result.detectedLang || from,
        targetLang: to,
        shot: { id: Date.now(), app: ctx.app || undefined, at: Date.now(), preview: shot.preview },
      };
      await invoke('show_popup', { result: data });
      diag('screenshot', `translated in ${Math.round(performance.now() - t0)}ms, shown`);
      if (st.soundEnabled) void invoke('play_sound', { soundType: 'success' }).catch(() => {});
    } catch (e) {
      if (cancel.signal.aborted) return;
      const msg = e instanceof Error ? e.message : String(e);
      diag('screenshot', `failed: ${errorKind(msg)}`);
      if (st.soundEnabled) void invoke('play_sound', { soundType: 'error' }).catch(() => {});
      await say(/unavailable|unreachable|load failed|connection/i.test(msg) ? 'leUnreachable' : /quota/i.test(msg) ? 'leQuota' : /busy|rate limit/i.test(msg) ? 'leBusy' : 'leOther',
        'Screenshot translation failed', msg.substring(0, 160));
    } finally {
      un();
      unCancel();
      if (shown) await hideLoading();
      if (mine()) stepRef.current = 'idle';
    }
  }, []);
}
