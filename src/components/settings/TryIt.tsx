import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { emitTo, listen } from '@tauri-apps/api/event';
import { getCurrentWindow } from '@tauri-apps/api/window';
import { Check, Loader2 } from 'lucide-react';
import { useI18n, type TranslationKey } from '@/i18n';
import { useAppStore } from '@/stores/appStore';
import { diag, errorKind } from '@/services/diag';
import { enhanceText, translateText } from '@/services/openai';
import { openPopup, updatePopup } from '@/services/popup';
import { readAloud, stopReading } from '@/services/readAloud';
import type { VoiceStatus } from '@/types';
import type { BrainActionName } from '@/utils/bindings';
import { sampleOf, type Ending, type Feature } from './FeatureDemo';
import { btnPrimary, shortcutKeys } from './ui';
import { SkinBackdrop } from '@/skins/SkinParts';

type Phase = 'ready' | 'starting' | 'hearing' | 'working' | 'reading' | 'done' | 'failed';

/** The shortcut that does the same; a file has a page of its own. */
const ACTION: Partial<Record<Feature, BrainActionName>> = {
  dictate: 'voiceOriginal', speak: 'voice', edit: 'voiceEdit', translate: 'translate', popup: 'popup', improve: 'enhance',
  readAloud: 'readAloud', again: 'pasteLast', screenshot: 'screenshotRegion', screenText: 'screenText',
};
/** What the popup of the recording is at. */
const STATUS: Partial<Record<VoiceStatus, Phase>> = { recording: 'hearing', transcribing: 'working', translating: 'working' };
const spoken = (f: Feature) => f === 'dictate' || f === 'speak' || f === 'edit';
const pictured = (f: Feature) => f === 'screenshot' || f === 'screenText';

/** The user's own engine, as everywhere else. */
function engine() {
  const s = useAppStore.getState();
  const custom = s.provider === 'custom';
  const model = custom ? s.customModel : s.model;
  return { targetLang: s.targetLang, apiKey: s.apiKeys[s.provider] || '', provider: s.provider, model: model === 'auto' ? undefined : model, baseURL: custom ? s.customBaseURL : undefined };
}

/**
 * Trying a feature on the first page. It is the real thing, on a text of ours that stands where the
 * picture was: nothing gets into another app, whichever one is behind this window. The feature's own
 * shortcut does the same while the text is there. `view` is null until it is tried.
 */
export function useTryIt(feature: Feature, shortcut: string, ending: Ending): { view: ReactNode; button: ReactNode; close: () => void } {
  const { t, language } = useI18n();
  const target = useAppStore((s) => s.targetLang);
  const action = ACTION[feature];
  const sample = sampleOf(feature, language, target);
  const [open, setOpen] = useState(false);
  const [phase, setPhase] = useState<Phase>('ready');
  const [text, setText] = useState('');
  const [note, setNote] = useState<TranslationKey | null>(null);
  const field = useRef<HTMLTextAreaElement | null>(null);
  const made = useRef<string | null>(null); // what the last try put there
  const part = useRef<[from: number, to: number]>([0, 0]); // what of it is changed
  const job = useRef<AbortController | null>(null);
  const now = useRef<Phase>('ready');
  now.current = phase;

  const fail = useCallback((why: TranslationKey) => { setNote(why); setPhase('failed'); }, []);
  const put = useCallback((words: string) => {
    const f = field.current;
    const all = f?.value ?? '';
    const [from, to] = part.current;
    const next = all.slice(0, from) + words + all.slice(to);
    made.current = next;
    setText(next);
    setPhase('done');
    // Left selected, so it is plain what is new.
    requestAnimationFrame(() => { f?.focus(); f?.setSelectionRange(from, from + words.length); });
  }, []);

  const close = useCallback(() => {
    job.current?.abort();
    job.current = null;
    if (now.current === 'starting' || now.current === 'hearing' || now.current === 'working') void emitTo('recording', 'voice-cancel').catch(() => {});
    if (now.current === 'reading') void stopReading();
    made.current = null;
    setOpen(false);
    setPhase('ready');
    setNote(null);
  }, []);
  useEffect(() => close, [close]);
  useEffect(() => { close(); }, [feature, close]);

  const run = useCallback(async () => {
    if (!action || job.current || !['ready', 'done', 'failed'].includes(now.current)) return;
    diag('app', `home: tried ${feature}`);
    const f = field.current;
    // The first time, and once a result stands there: begin with our sentence. What the user wrote stays.
    const fresh = !f || f.value === made.current || (!f.value.trim() && sample !== '');
    const all = fresh ? sample : f.value;
    const picked = !fresh && f.selectionEnd > f.selectionStart ? [f.selectionStart, f.selectionEnd] as const : [0, all.length] as const;
    part.current = feature === 'again' ? [all.length, all.length] : [...picked];
    const words = all.slice(...part.current);
    setOpen(true);
    setText(all);
    setNote(null);
    made.current = null;
    // Seen selected before anything happens to it.
    await new Promise<void>((r) => requestAnimationFrame(() => requestAnimationFrame(() => r())));
    field.current?.focus();
    field.current?.setSelectionRange(...part.current);

    if (spoken(feature) || pictured(feature)) {
      if (feature === 'edit' && !words.trim()) return fail('veNoSelection');
      if (spoken(feature)) setPhase('starting');
      await invoke('try_feature', { action, text: feature === 'edit' ? words : '' }).catch(() => fail('tryFailed'));
      return;
    }
    if (feature === 'again') {
      const last = await invoke<{ text: string } | null>('last_result').catch(() => null);
      if (last) put(last.text); else fail('lnNothingYet');
      return;
    }
    if (!words.trim()) return fail('leNoSelection');
    if (feature === 'readAloud') {
      setPhase('reading');
      const how = await readAloud(words, language);
      if (how === 'novoice' || how === 'failed') fail(how === 'novoice' ? 'leNoVoice' : 'leVoiceFailed');
      else setPhase((p) => (p === 'reading' ? 'done' : p));
      return;
    }
    const ctrl = new AbortController();
    job.current = ctrl;
    setPhase('working');
    try {
      const e = engine();
      if (feature === 'popup') {
        const data = { original: words, translated: '', sourceLang: 'auto', targetLang: e.targetLang };
        await openPopup({ ...data, stage: 'translating' });
        const r = await translateText({ ...e, text: words, sourceLang: 'auto', signal: ctrl.signal }).catch(async (why: unknown) => {
          await updatePopup({ ...data, stage: 'failed' });
          throw why;
        });
        if (ctrl.signal.aborted) return;
        await updatePopup({ ...data, translated: r.translatedText, sourceLang: r.detectedLang || 'auto' });
        setPhase('done');
      } else {
        const r = feature === 'improve'
          ? await enhanceText({ ...e, text: words, signal: ctrl.signal })
          : await translateText({ ...e, text: words, sourceLang: 'auto', signal: ctrl.signal });
        if (!ctrl.signal.aborted) put(r.translatedText);
      }
    } catch (why) {
      if (ctrl.signal.aborted) return;
      diag('app', `home: ${feature} failed ${errorKind(String(why))}`);
      fail('tryFailed');
    } finally {
      if (job.current === ctrl) job.current = null;
    }
  }, [action, feature, sample, language, fail, put]);

  // The recording is made elsewhere (the brain and its popup); here it is only followed.
  useEffect(() => {
    if (!open || !spoken(feature)) return;
    const heard = listen<string>('practice-text', (e) => put(e.payload));
    const status = listen<VoiceStatus>('practice-status', ({ payload }) => {
      const at = STATUS[payload];
      if (at) setPhase(at);
    });
    // Without a word: cancelled, or nothing was heard. The popup said why.
    const over = listen('voice-finished', () => setTimeout(() => setPhase((p) => (p === 'done' ? p : 'ready')), 60));
    return () => { for (const un of [heard, status, over]) void un.then((f) => f()); };
  }, [open, feature, put]);
  useEffect(() => {
    if (phase !== 'starting') return;
    const id = setTimeout(() => fail('tryFailed'), 9000);
    return () => clearTimeout(id);
  }, [phase, fail]);

  // The keys do the same here, while this window is in front.
  const press = useRef(run);
  press.current = run;
  useEffect(() => {
    if (!open || !action || pictured(feature)) return;
    const set = (on: boolean) => { void invoke('practice_shortcuts', { on, actions: [action] }).catch(() => {}); };
    const on = () => set(true);
    const off = () => set(false);
    if (document.hasFocus()) on();
    window.addEventListener('focus', on);
    window.addEventListener('blur', off);
    const un = listen<{ pressed: boolean }>('practice-action', ({ payload }) => {
      if (!payload.pressed) return;
      if (now.current === 'reading') void stopReading(); else void press.current();
    });
    return () => {
      off();
      window.removeEventListener('focus', on);
      window.removeEventListener('blur', off);
      void un.then((f) => f());
    };
  }, [open, action, feature]);
  // The popup of the recording had the keyboard.
  useEffect(() => { if (open && phase === 'done' && spoken(feature)) void getCurrentWindow().setFocus().catch(() => {}); }, [open, phase, feature]);

  const button = !action ? null : phase === 'hearing' ? (
    <button type="button" onClick={() => { setPhase('working'); void emitTo('recording', 'voice-stop'); }} className={btnPrimary}>{t('tryFinish')}</button>
  ) : phase === 'reading' ? (
    <button type="button" onClick={() => void stopReading()} className={btnPrimary}>{t('tryStop')}</button>
  ) : (
    <button type="button" onClick={() => void run()} disabled={phase === 'starting' || phase === 'working'} className={btnPrimary}>{t(open ? 'welAgain' : 'tryIt')}</button>
  );
  if (!open) return { view: null, button, close };

  const keys = shortcutKeys(shortcut);
  const waiting: Partial<Record<Phase, TranslationKey>> = {
    starting: 'tryStarting',
    hearing: feature === 'edit' ? 'trySayChange' : ending === 'pause' ? 'trySpeakPause' : 'trySpeak',
    working: feature === 'improve' || feature === 'edit' ? 'tryImproving' : feature === 'dictate' ? 'tryWriting' : 'welWorking',
    reading: 'tryReading',
  };
  const line = phase === 'failed' ? t(note ?? 'tryFailed')
    : phase === 'done' ? t(keys.length ? 'tryElsewhere' : 'tryNoKeys')
    : pictured(feature) ? t('tryDrag')
    // Before it is said, an empty field speaks for itself.
    : waiting[phase] ? t(waiting[phase]) : sample ? t('tryYours') : '';
  const view = (
    <div className="vt-demo relative isolate flex h-full flex-col items-center px-5 pb-4 pt-6">
      <SkinBackdrop />
      <div className="vt-demo-window vt-swap flex min-h-0 w-full max-w-[420px] flex-1 flex-col overflow-hidden rounded-[9px] bg-field">
        <div aria-hidden="true" className="vt-demo-title flex h-[19px] shrink-0 items-center gap-[4px] border-b border-line bg-group-2 px-2">
          {[0, 1, 2].map((n) => <span key={n} className="h-[6px] w-[6px] rounded-full bg-line-strong" />)}
        </div>
        {pictured(feature) ? (
          <div className="min-h-0 flex-1 p-3">
            <div className="vt-demo-sign grid h-full place-items-center rounded-[6px] px-4 text-center text-[22px] font-semibold leading-tight">{sample}</div>
          </div>
        ) : (
          <textarea
            ref={field}
            value={text}
            onChange={(e) => setText(e.target.value)}
            readOnly={phase === 'working' || phase === 'starting' || phase === 'hearing'}
            spellCheck={false}
            placeholder={t(spoken(feature) ? 'tryPlaceSpoken' : 'tryPlace')}
            aria-label={t('welFieldLabel')}
            className={`vt-try block min-h-0 w-full flex-1 resize-none bg-transparent px-3.5 py-3 text-[14px] leading-[1.5] text-ink outline-none placeholder:text-ink-3 ${phase === 'working' ? 'opacity-60' : ''}`}
          />
        )}
      </div>
      <div role="status" aria-live="polite" className="mt-3 flex min-h-[28px] max-w-full shrink-0 flex-wrap items-center justify-center gap-x-2 gap-y-1.5 text-center text-[12.5px] leading-[1.4] text-white">
        {(phase === 'starting' || phase === 'working') && <Loader2 size={14} className="shrink-0 animate-spin" />}
        {phase === 'hearing' && <span className="h-[7px] w-[7px] shrink-0 rounded-full bg-rec" />}
        {phase === 'done' && <Check size={14} strokeWidth={3} className="shrink-0" />}
        <span className="text-pretty">{line}</span>
        {phase === 'done' && keys.length > 0 && (
          <span className="flex shrink-0 gap-x-2">
            {keys.map((k, i) => <kbd key={i} className="vt-demo-key !h-[24px] !min-w-[24px] !px-1.5 !text-[12px]">{k}</kbd>)}
          </span>
        )}
      </div>
    </div>
  );
  return { view, button, close };
}
