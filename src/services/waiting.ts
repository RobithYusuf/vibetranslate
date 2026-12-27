import type { AIProvider } from '@/types';
import { diag, errorKind } from '@/services/diag';
import { foregroundContext, recordHistory, type ForegroundContext } from '@/services/history';
import { INSTANT_ENGINE, OFFLINE_ENGINES, writeHere } from '@/services/onThisComputer';
import { transcribe } from '@/services/transcription';
import { VOICE_AUTODETECT_FALLBACK_LANG } from '@/utils/constants';
import type { Doer, Step } from '@/utils/made';
import { withoutActingChars } from '@/utils/targetApp';
import { applyVoiceCorrections, fixBrandName, type VoiceCorrection } from '@/utils/voiceCorrections';

/** What of a dictation is needed to write it down once more. */
interface Said {
  blob: Blob;
  seconds: number;
  config: { provider: AIProvider; apiKeys: Record<AIProvider, string | null>; voiceSttEngine: string; sourceLang: string; voiceCorrections?: VoiceCorrection[] };
  app: string | null;
  context: Promise<ForegroundContext> | null;
}
/** A dictation that is over, while it is written down. */
export interface Waiting extends Said {
  text: string;
  by?: Doer;
  /** The best text there is so far. */
  heard: (text: string, by?: Doer) => void;
  over: () => void;
  ended: Promise<void>;
  since: number;
}

export function waitingFor(said: Said): Waiting {
  let over = () => {};
  const ended = new Promise<void>((yes) => { over = yes; });
  const w: Waiting = { ...said, text: '', ended, over: () => over(), since: performance.now(), heard: (text, by) => { if (text.trim()) { w.text = text; w.by = by; } } };
  return w;
}

/** Esc while one waits: the text goes nowhere, but the words were said. They are written into the history as they
 *  were heard; when nothing had come yet, the recording is written down once more, in peace. */
export async function keepInHistory(w: Waiting): Promise<void> {
  // The run that was given up may still have the text in its hands (it cannot be stopped at every point).
  await Promise.race([w.ended, new Promise((r) => setTimeout(r, 10_000))]);
  try {
    const { voiceSttEngine: engine, sourceLang: language } = w.config;
    if (!w.text) {
      if (engine === INSTANT_ENGINE || OFFLINE_ENGINES.includes(engine)) {
        const model = OFFLINE_ENGINES.includes(engine) ? engine : undefined;
        w.heard(await writeHere(w.blob, { model, language, seconds: w.seconds }), { by: model ?? 'whisper-turbo', at: 'here' });
      } else {
        let by: Doer | undefined;
        const text = await transcribe({ blob: w.blob, provider: w.config.provider, apiKeys: w.config.apiKeys, preferProvider: engine, language: language || 'auto', fallbackLanguage: VOICE_AUTODETECT_FALLBACK_LANG, onWho: (who) => { by = who; } });
        w.heard(text, by);
      }
    }
    if (!w.text) return;
    const heard = withoutActingChars(w.text);
    const result = fixBrandName(w.config.voiceCorrections?.length ? applyVoiceCorrections(heard, w.config.voiceCorrections) : heard);
    const where = await (w.context ?? foregroundContext());
    const made: Step[] = [{ did: 'heard', by: w.by?.by ?? '', at: w.by?.at ?? 'free', ms: 0 }];
    recordHistory({ kind: 'voice-original', source: result, result, sourceLang: language, app: w.app || where.app, window: where.window, made });
    diag('voice', `given up while waiting: kept in the history, chars=${result.length}`);
  } catch (e) {
    diag('voice', `given up while waiting, not kept: ${errorKind(String(e))}`);
  }
}
