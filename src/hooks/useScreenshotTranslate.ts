import { useCallback, useRef } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { emit } from '@tauri-apps/api/event';
import { useAppStore } from '@/stores/appStore';
import { translateText } from '@/services/openai';
import { notify } from '@/services/notify';
import { diag } from '@/services/diag';
import { foregroundContext, recordHistory, loadingPosition } from '@/services/history';

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/**
 * Screenshot → translate: drag a region (the system crosshair), the text in it is read on
 * this device (ocr.rs), translated, and shown in the translation popup. macOS only.
 */
export function useScreenshotTranslate() {
  const busyRef = useRef(false);

  return useCallback(async () => {
    if (busyRef.current) return;
    busyRef.current = true;
    const st = useAppStore.getState();
    let loadingShown = false;
    try {
      // The app in front before the crosshair appears: where the text was.
      const ctx = await foregroundContext();
      let shot: { text: string; image: string } | null;
      try {
        shot = await invoke<{ text: string; image: string } | null>('screenshot_text');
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
      diag('screenshot', `read chars=${text.length}`);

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
        sourceLang: st.sourceLang,
        targetLang: st.targetLang,
        apiKey: st.apiKeys[st.provider] || '',
        provider: st.provider,
        model: model === 'auto' ? undefined : model,
        baseURL: st.provider === 'custom' ? st.customBaseURL : undefined,
      });
      recordHistory({
        kind: 'screenshot',
        source: text,
        result: result.translatedText,
        sourceLang: result.detectedLang || st.sourceLang,
        targetLang: st.targetLang,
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
        sourceLang: result.detectedLang || st.sourceLang,
        targetLang: st.targetLang,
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
