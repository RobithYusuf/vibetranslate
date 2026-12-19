import { useCallback, useRef } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { emit } from '@tauri-apps/api/event';
import { useAppStore } from '@/stores/appStore';
import { translateText } from '@/services/openai';
import { notify } from '@/services/notify';
import { diag } from '@/services/diag';
import { foregroundContext, recordHistory, loadingPosition } from '@/services/history';
import { LANGUAGE_MAP } from '@/utils/constants';

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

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
 * Indonesian to English" set comes out in Indonesian), instead of a copy of itself.
 */
export function screenshotDirection(detected: string, source: string, target: string) {
  const known = detected && detected !== 'auto' && LANGUAGE_MAP[detected] ? detected : '';
  const from = known || source;
  const to = known && known === target && source !== 'auto' && source !== known ? source : target;
  return { from, to };
}

/**
 * Screenshot → translate: drag a region (the system crosshair), the text in it is read on
 * this device (ocr.rs), translated, and shown in the translation popup. macOS only.
 */
export function useScreenshotTranslate() {
  const busyRef = useRef(false);

  /** `mode` 'window': take the window under the pointer at once; 'region': drag a region. */
  return useCallback(async (mode: 'window' | 'region' = 'region') => {
    if (busyRef.current) return;
    busyRef.current = true;
    const st = useAppStore.getState();
    let loadingShown = false;
    try {
      // The app in front before the crosshair appears: where the text was.
      const ctx = await foregroundContext();
      let shot: Shot | null;
      try {
        shot = await invoke<Shot | null>('screenshot_text', { mode });
      } catch (e) {
        if (String(e).includes('permission')) {
          diag('screenshot', 'screen recording not granted');
          await notify(
            'Allow Screen Recording',
            'Turn on VibeTranslate in System Settings › Privacy & Security › Screen Recording, then press the shortcut again.',
          );
          void invoke('open_screen_recording_settings').catch(() => {});
          return;
        }
        throw e;
      }
      if (shot === null) return; // Esc: nothing to do
      const text = shot.text;
      if (!text.trim()) {
        await notify('No text found', 'There was no readable text in that area. Try a larger or sharper region.');
        return;
      }
      const { from, to } = screenshotDirection(shot.lang, st.sourceLang, st.targetLang);
      diag('screenshot', `read chars=${text.length} lang=${shot.lang || '?'} ${from}->${to} by=${shot.mode}`);

      if (st.loadingEnabled) {
        try {
          await invoke('show_loading', { x: null, y: null, position: loadingPosition() });
          await emit('loading-status', { status: 'loading', isEnhancing: false });
          loadingShown = true;
        } catch { /* the indicator is optional */ }
      }
      const model = st.provider === 'custom' ? st.customModel : st.model;
      const result = await translateText({
        text,
        sourceLang: from,
        targetLang: to,
        apiKey: st.apiKeys[st.provider] || '',
        provider: st.provider,
        model: model === 'auto' ? undefined : model,
        baseURL: st.provider === 'custom' ? st.customBaseURL : undefined,
      });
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
      if (loadingShown) {
        await invoke('hide_loading').catch(() => {});
        loadingShown = false;
      }
      await invoke('show_popup');
      const data = {
        original: text,
        translated: result.translatedText,
        sourceLang: result.detectedLang || from,
        targetLang: to,
        shot: { id: Date.now(), app: ctx.app || undefined, at: Date.now(), preview: shot.preview },
      };
      // Same as the popup shortcut: the popup may still be loading its listeners.
      await sleep(300);
      await emit('translation-result', data);
      await sleep(200);
      await emit('translation-result', data);
      if (st.soundEnabled) void invoke('play_sound', { soundType: 'success' }).catch(() => {});
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      diag('screenshot', `failed: ${msg.slice(0, 80)}`);
      if (loadingShown) {
        await emit('loading-status', { status: 'error', message: 'Failed' }).catch(() => {});
        await sleep(1600);
      }
      await notify('Screenshot translation failed', msg.substring(0, 160));
      if (st.soundEnabled) void invoke('play_sound', { soundType: 'error' }).catch(() => {});
    } finally {
      if (loadingShown) await invoke('hide_loading').catch(() => {});
      busyRef.current = false;
    }
  }, []);
}
