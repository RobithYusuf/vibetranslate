import { invoke } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';
import { translations } from '@/i18n';
import { useAppStore } from '@/stores/appStore';
import { diag, errorKind } from '@/services/diag';
import { getClipboardText, setClipboardText } from '@/services/clipboard';
import { captureForegroundHwnd } from '@/services/keyboard';
import { endLoading, hideLoading, showLoading, type LoadingState } from '@/services/loading';
import { notify } from '@/services/notify';
import { selectedText } from '@/services/terminal';
import { withoutActingChars } from '@/utils/targetApp';
import { bestVoice, spokenParts } from '@/utils/speaking';
import { ownVoiceReady, ownVoiceSays, sayWithOwnVoice } from '@/services/ownVoice';

/** How it ended: read to the end, stopped, no voice for the language, or the voice gave up. */
export type Read = 'done' | 'stopped' | 'novoice' | 'failed';

let stop: (() => void) | null = null; // while this page is reading
let listening = false;

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** The computer's voices. They come a moment after the page asks for them the first time. */
async function voices(): Promise<SpeechSynthesisVoice[]> {
  if (typeof speechSynthesis === 'undefined') return [];
  for (let i = 0; i < 20; i++) {
    const all = speechSynthesis.getVoices();
    if (all.length) return all;
    await sleep(100);
  }
  return [];
}

/** Stops whatever is being read, in this window or another. Whether anything was. */
export const stopReading = () => invoke<boolean>('stop_reading_aloud').catch(() => false);

/**
 * Reads `text` aloud; nothing leaves the computer. With `own` it is the voice of the app, which is fetched
 * first when it is not there (`own` hears how far that is), else one of the computer's own. `lang` is taken
 * when the text itself does not tell, `as` whatever it tells; `among`: it is one of these. Only one thing is read at a time,
 * whichever window began it.
 */
export async function readAloud(text: string, lang: string, onStart?: () => void, { as = '', rate = 1, among, own }: { as?: string; rate?: number; among?: string[]; own?: (part: number) => void } = {}): Promise<Read> {
  if (!listening) {
    listening = true;
    await listen('read-aloud-stop', () => stop?.());
  }
  await stopReading();
  stop?.();
  const words = withoutActingChars(text);
  const found = as || (await invoke<string>('text_language', { text: words.slice(0, 2000), among }).catch(() => '')) || lang;
  if (own && ownVoiceSays(found)) {
    const how = await readWithOwn(words, found, rate < 1, onStart, own);
    if (how !== 'failed') return how;
    // The computer's own, rather than silence.
  }
  const voice = bestVoice(await voices(), found);
  if (!voice) {
    diag('read', `no voice for ${found || '?'}`);
    return 'novoice';
  }
  const parts = spokenParts(words);
  let over = false;
  const mine = () => { over = true; speechSynthesis.cancel(); };
  stop = mine;
  await invoke('set_reading_aloud', { on: true }).catch(() => {});
  const t0 = performance.now();
  let end: Read = 'done';
  try {
    for (const [i, part] of parts.entries()) {
      if (over) break;
      const ok = await new Promise<boolean>((done) => {
        const u = new SpeechSynthesisUtterance(part);
        u.voice = voice;
        u.lang = voice.lang;
        u.rate = rate;
        u.onstart = () => { if (i === 0) onStart?.(); };
        u.onend = () => done(true);
        u.onerror = (e) => {
          if (!over) diag('read', `voice gave up: ${e.error}`);
          done(false);
        };
        speechSynthesis.speak(u);
      });
      if (!ok && !over) {
        end = 'failed';
        break;
      }
    }
  } finally {
    if (stop === mine) {
      stop = null;
      await invoke('set_reading_aloud', { on: false }).catch(() => {});
    }
  }
  if (over) end = 'stopped';
  diag('read', `${end} ${voice.lang} chars=${words.length} after ${Math.round((performance.now() - t0) / 1000)}s`);
  return end;
}

async function readWithOwn(words: string, lang: string, slow: boolean, onStart: (() => void) | undefined, onPart: (part: number) => void): Promise<Read> {
  let over = false;
  let speech: ReturnType<typeof sayWithOwnVoice> | undefined;
  let leave = () => {};
  // Stopped while the voice is still being fetched: that goes on, but nobody waits for it.
  const left = new Promise<void>((ok) => { leave = ok; });
  const mine = () => { over = true; speech?.stop(); leave(); };
  stop = mine;
  await invoke('set_reading_aloud', { on: true }).catch(() => {});
  try {
    await Promise.race([ownVoiceReady((part) => { if (!over) onPart(part); }), left]);
    if (over) return 'stopped';
    speech = sayWithOwnVoice(words, lang, slow, () => onStart?.());
    return (await speech.done) ? 'done' : 'stopped';
  } catch (e) {
    if (over) return 'stopped';
    diag('read', `own voice not used: ${errorKind(String(e))}`);
    return 'failed';
  } finally {
    if (stop === mine) {
      stop = null;
      await invoke('set_reading_aloud', { on: false }).catch(() => {});
    }
  }
}

let busy = false;

/** The shortcut: the selected text is read; pressed again, it stops. */
export async function readSelected(): Promise<void> {
  if (busy || (await stopReading())) return;
  busy = true;
  const st = useAppStore.getState();
  const say = async (state: LoadingState) => {
    if (!st.loadingEnabled) {
      if (state.status === 'error' && state.note) await notify(translations[st.uiLanguage].readAloudLabel, translations[st.uiLanguage][state.note]);
      return;
    }
    await showLoading(state);
    await endLoading(state);
    await hideLoading();
  };
  try {
    const app = await captureForegroundHwnd().catch(() => '');
    const before = await getClipboardText();
    const { text } = await selectedText(app, before);
    // It is only listened to: what was copied before stays copied.
    if (text && before) await setClipboardText(before).catch(() => {});
    if (!text.trim()) return await say({ status: 'error', note: 'leNoSelection' });
    busy = false; // from here on the same keys mean stop
    const how = await readAloud(text, st.uiLanguage, () => void say({ status: 'done', what: 'speak', note: 'lnSpeakStop' }));
    if (how === 'novoice') await say({ status: 'error', note: 'leNoVoice' });
    else if (how === 'failed') await say({ status: 'error', note: 'leVoiceFailed' });
  } catch (e) {
    diag('read', `not read: ${errorKind(String(e))}`);
    await say({ status: 'error', note: 'leCopy' });
  } finally {
    busy = false;
  }
}
