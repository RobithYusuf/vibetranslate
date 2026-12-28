import { invoke } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';
import type { Told } from '@/overlay/lines';
import { OneYou } from '@/utils/oneYou';
import { plainSpeech } from '@/utils/plainSpeech';
import { SubtitleFlow } from '@/utils/subtitleFlow';
import { diag, errorKind } from './diag';
import { startTranslator, type LocalTranslator } from './localTranslator';
import { OVERLAY_CHANGED, readOverlayPrefs, type OverlayPrefs } from './overlayPrefs';
import { OverlayWords } from './overlayWords';

const tell = (what: Told, keep = false) => void invoke('overlay_show', { message: JSON.stringify(what), keep }).catch(() => {});

/** Works in a hidden page for as long as the overlay is on: what the microphone hears becomes the words a
 *  streaming program shows. Nothing of it leaves the computer. */
export function runOverlay(uiLanguage: string): () => void {
  let prefs: OverlayPrefs = readOverlayPrefs(uiLanguage);
  let flow: SubtitleFlow | null = null;
  let translator: LocalTranslator | null = null;
  let round = 0;
  let over = false;
  /** The model was not there (yet): it is tried again when something is chosen, or has come. */
  let without = false;

  const begin = async () => {
    const mine = ++round;
    flow?.end();
    translator?.end();
    flow = translator = null;
    const { from, to, shows } = prefs;
    let own: LocalTranslator | null = null;
    without = false;
    if (shows !== 'said') {
      try {
        own = await startTranslator(from, to);
      } catch (e) {
        // The words themselves are better than an empty picture.
        diag('overlay', `no translation: ${errorKind(String(e))}`);
        if (mine === round) without = true;
      }
    }
    if (over || mine !== round) return own?.end();
    translator = own;
    const you = to === 'id' ? new OneYou() : null;
    const words = new OverlayWords(tell, shows === 'both' && own !== null);
    flow = new SubtitleFlow(own && (async (text) => {
      const out = await own.translate(plainSpeech(text, from));
      return you ? you.put(text, out) : out;
    }), (view) => words.put(view));
  };

  tell({ type: 'look', look: prefs.look }, true);
  void begin();
  const offs = [
    listen<{ said: string[]; open: string }>('overlay-heard', ({ payload }) => flow?.hear(payload.said, payload.open)),
    listen(OVERLAY_CHANGED, () => {
      const was = prefs;
      prefs = readOverlayPrefs(uiLanguage);
      tell({ type: 'look', look: prefs.look }, true);
      if (was.from !== prefs.from || was.to !== prefs.to || was.shows !== prefs.shows || without) void begin();
    }),
  ];
  return () => {
    over = true;
    round++;
    flow?.end();
    translator?.end();
    offs.forEach((off) => void off.then((f) => f()));
  };
}
