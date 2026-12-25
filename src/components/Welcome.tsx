import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';
import { AlertTriangle, Check, Languages, Loader2, RotateCcw } from 'lucide-react';
import { useI18n, UI_LANGUAGES } from '@/i18n';
import { useAppStore } from '@/stores/appStore';
import { translateText } from '@/services/openai';
import { diag, errorKind } from '@/services/diag';
import { LANGUAGES } from '@/utils/constants';
import { isMac, languageName, readsPictures } from '@/utils/helpers';
import Select from '@/components/Select';
import SelectShow from '@/components/SelectShow';
import logoMark from '@/assets/logo-mark.png';
import { Banner, Segmented, btnGhost, btnLink, btnPrimary, btnSecondary } from '@/components/settings/ui';
import ShortcutGuide, { KeyPicture, useShortcutHint } from '@/components/KeyboardHint';

type Step = 'try' | 'allow' | 'done';
type Phase = 'idle' | 'working' | 'done' | 'failed';

// A message people really send. Never in the language it is about to be translated into.
const SAMPLE = {
  id: 'Halo, besok kita jadi rapat jam berapa ya?',
  en: 'Hi, what time are we meeting tomorrow?',
  es: 'Hola, ¿a qué hora nos reunimos mañana?',
};

// Which held key goes down on the picture.
const HELD: Record<string, (e: KeyboardEvent) => boolean> = {
  LeftMeta: (e) => e.metaKey, LeftControl: (e) => e.ctrlKey, LeftAlt: (e) => e.altKey, LeftShift: (e) => e.shiftKey,
};

/** The keys of a shortcut the user has down right now; all of them for a moment once it `fired`. */
function useHeldKeys(ids: string[], fired: boolean): string[] {
  const [held, setHeld] = useState<string[]>([]);
  useEffect(() => {
    const on = (e: KeyboardEvent) => setHeld(Object.keys(HELD).filter((k) => HELD[k](e)));
    const off = () => setHeld([]);
    window.addEventListener('keydown', on);
    window.addEventListener('keyup', on);
    window.addEventListener('blur', off);
    return () => {
      window.removeEventListener('keydown', on);
      window.removeEventListener('keyup', on);
      window.removeEventListener('blur', off);
    };
  }, []);
  return fired ? ids : held.filter((k) => ids.includes(k));
}

/**
 * The first thing a new user sees, instead of a page of settings: translate one sentence with the
 * real shortcut, then allow it in other apps, then where the app lives. The practice text is ours,
 * so it works before any permission: while this window is in front Rust sends the shortcut here
 * (practice_shortcuts) and not to the app behind it.
 */
export function Welcome({ permissions, accessibility, permsOk, onAllow, onDone }: {
  /** The macOS permission rows, live, from Settings. */
  permissions: ReactNode;
  /** null = not known yet, or not a Mac. */
  accessibility: boolean | null;
  permsOk: boolean;
  onAllow: () => void;
  onDone: (openTab?: 'home' | 'shortcuts') => void;
}) {
  const { t, language } = useI18n();
  const s = useAppStore();
  const mac = isMac();

  // Decided once: granting a permission must not make its own page vanish.
  const [skipAllow, setSkipAllow] = useState<boolean | null>(mac ? null : true);
  useEffect(() => {
    if (skipAllow === null && accessibility !== null) setSkipAllow(permsOk);
  }, [skipAllow, accessibility, permsOk]);
  const steps: Step[] = skipAllow ? ['try', 'done'] : ['try', 'allow', 'done'];
  const [step, setStep] = useState<Step>('try');
  const at = Math.max(0, steps.indexOf(step));

  const sample = s.targetLang !== language ? SAMPLE[language] : language === 'id' ? SAMPLE.en : SAMPLE.es;
  const [text, setText] = useState(sample);
  const [selected, setSelected] = useState(false);
  // Drawn by us, in the same look as SelectShow: a field shows its own only while it has the keyboard.
  const [range, setRange] = useState<[from: number, to: number]>([0, 0]);
  const [scrolled, setScrolled] = useState(0);
  const [phase, setPhase] = useState<Phase>('idle');
  const [missed, setMissed] = useState(false); // pressed with nothing selected
  const [stuck, setStuck] = useState(false);   // selected, but no press for a while
  const [fired, setFired] = useState(false);
  const field = useRef<HTMLTextAreaElement | null>(null);
  const run = useRef<AbortController | null>(null); // the translation in progress
  const [wayland, setWayland] = useState(false);
  useEffect(() => {
    void invoke<{ wayland: boolean }>('shortcut_problems').then((p) => setWayland(p.wayland)).catch(() => { /* a browser preview */ });
  }, []);

  const reset = useCallback(() => {
    run.current?.abort();
    run.current = null;
    setText(sample);
    setPhase('idle');
    setSelected(false);
    setMissed(false);
    setStuck(false);
  }, [sample]);
  useEffect(() => { reset(); }, [reset]);

  const readSelection = useCallback(() => {
    const f = field.current;
    const has = !!f && f.value.slice(f.selectionStart, f.selectionEnd).trim() !== '';
    setSelected(has);
    if (has) {
      setRange([f.selectionStart, f.selectionEnd]);
      setMissed(false);
    }
  }, []);
  // onSelect waits for the mouse button to come up; the block has to grow while it is dragged.
  useEffect(() => {
    const on = () => { if (document.activeElement === field.current) readSelection(); };
    document.addEventListener('selectionchange', on);
    return () => document.removeEventListener('selectionchange', on);
  }, [readSelection]);

  // The real thing on the practice text: only the selected part is translated and replaced.
  const practise = useCallback(async () => {
    const f = field.current;
    if (!f || run.current) return;
    setFired(true);
    setTimeout(() => setFired(false), 220);
    const [from, to] = [f.selectionStart, f.selectionEnd];
    const picked = f.value.slice(from, to);
    if (!picked.trim()) { setMissed(true); setPhase((p) => (p === 'failed' ? 'idle' : p)); return; }
    setMissed(false);
    setStuck(false);
    setPhase('working');
    const ctrl = new AbortController();
    run.current = ctrl;
    const st = useAppStore.getState();
    const custom = st.provider === 'custom';
    const model = custom ? st.customModel : st.model;
    try {
      const r = await translateText({
        text: picked,
        sourceLang: 'auto',
        targetLang: st.targetLang,
        apiKey: st.apiKeys[st.provider] || '',
        provider: st.provider,
        model: model === 'auto' ? undefined : model,
        baseURL: custom ? st.customBaseURL : undefined,
        signal: ctrl.signal,
      });
      if (ctrl.signal.aborted) return;
      const before = f.value;
      setText(before.slice(0, from) + r.translatedText + before.slice(to));
      setPhase('done');
      diag('app', 'welcome: practice translated');
      // Left selected, so it is plain what was replaced.
      requestAnimationFrame(() => { f.focus(); f.setSelectionRange(from, from + r.translatedText.length); });
    } catch (e) {
      if (ctrl.signal.aborted) return;
      diag('app', `welcome: practice failed ${errorKind(String(e))}`);
      setPhase('failed');
    } finally {
      if (run.current === ctrl) run.current = null;
    }
  }, []);

  useEffect(() => {
    if (step !== 'try') return;
    // Only while this window is in front: anywhere else the shortcut must do its real job.
    const set = (on: boolean) => { void invoke('practice_shortcuts', { on }).catch(() => {}); };
    const on = () => set(true);
    const off = () => set(false);
    if (document.hasFocus()) on();
    window.addEventListener('focus', on);
    window.addEventListener('blur', off);
    const un = listen<{ action: string; pressed: boolean }>('practice-action', ({ payload }) => {
      if (payload.pressed && (payload.action === 'translate' || payload.action === 'popup')) void practise();
    });
    return () => {
      off();
      window.removeEventListener('focus', on);
      window.removeEventListener('blur', off);
      void un.then((f) => f());
    };
  }, [step, practise]);

  useEffect(() => {
    if (step !== 'try' || !selected || phase !== 'idle') return;
    const id = setTimeout(() => setStuck(true), 12_000);
    return () => clearTimeout(id);
  }, [step, selected, phase]);
  useEffect(() => () => run.current?.abort(), []);

  // What to do now, as a picture: click three times to select, then the shortcut's keys.
  const hint = useShortcutHint(s.shortcut);
  const ids = hint.steps.map((k) => k.id);
  const held = useHeldKeys(ids, fired);
  const selecting = phase === 'idle' && (missed || !selected) && !held.length;

  // Shown on the sentence itself, until the pointer is there: then it is the user's turn.
  const [near, setNear] = useState(false);
  const [dragging, setDragging] = useState(false);
  const showing = selecting && !near && text.trim() !== '';

  const next = () => setStep(steps[Math.min(at + 1, steps.length - 1)]);
  const heading = 'text-[26px] font-semibold leading-[1.2] tracking-[-0.02em] text-ink text-balance';
  const body = 'mt-2 max-w-[52ch] text-[14px] leading-[1.55] text-ink-2 text-pretty';

  const tryStep = (
    <>
      <h1 className={heading}>{t('welTryTitle')}</h1>
      <p className={body}>{t('welTryBody')}</p>

      <div className="vt-practice-box mt-7 [@media(max-height:620px)]:mt-4 rounded-[14px] border border-line bg-group">
        <div className="relative overflow-hidden rounded-t-[14px]" onPointerEnter={() => setNear(true)} onPointerLeave={() => setNear(false)}>
        <textarea
          ref={field}
          value={text}
          onChange={(e) => setText(e.target.value)}
          onSelect={readSelection}
          onScroll={(e) => setScrolled(e.currentTarget.scrollTop)}
          readOnly={phase === 'working'}
          spellCheck={false}
          rows={2}
          aria-label={t('welFieldLabel')}
          className={`vt-practice block [@media(max-height:620px)]:h-[62px] w-full resize-none rounded-t-[14px] bg-transparent px-5 pb-3 pt-5 text-[18px] leading-[1.5] text-ink outline-none ${phase === 'working' ? 'is-working' : ''}`}
        />
        {selected && (
          <div aria-hidden="true" className="pointer-events-none absolute inset-x-0 top-0 whitespace-pre-wrap break-words px-5 pt-5 text-[18px] leading-[1.5] text-transparent" style={{ transform: `translateY(${-scrolled}px)` }}>
            {text.slice(0, range[0])}<span className={`vt-select-block ${phase === 'working' ? 'opacity-60' : ''}`}>{text.slice(...range)}</span>
          </div>
        )}
        {showing && <SelectShow text={text} onDown={setDragging} className="px-5 pt-5 text-[18px] leading-[1.5]" />}
        </div>
        <div className="flex items-center justify-between gap-3 border-t border-line px-5 py-2.5">
          <span className="text-[12.5px] text-ink-2">{t('welTo')}</span>
          <Select
            value={s.targetLang}
            onChange={s.setTargetLang}
            options={LANGUAGES.filter((l) => l.code !== 'auto').map((l) => ({ value: l.code, label: languageName(l.code, language), icon: <Languages size={14} /> }))}
            className="w-[200px]"
          />
        </div>
      </div>

      <div className="mt-6 [@media(max-height:620px)]:mt-3 flex items-center gap-6">
        {(selecting || !hint.unknown) && (
          <div className="grid h-[116px] w-[330px] shrink-0 place-items-center">
            <KeyPicture
              ids={selecting ? ['m0'] : ids}
              drawn={hint.unknown ? ['m0'] : [...ids, 'm0']}
              times={selecting ? 3 : hint.times}
              held={showing ? (dragging ? ['m0'] : undefined) : selecting ? undefined : held}
              play={phase === 'idle' && !showing}
              again={stuck}
              className="max-h-full"
            />
          </div>
        )}
        <div className="min-w-0 flex-1 text-[14px] leading-[1.5]" role="status" aria-live="polite">
          {phase === 'working' ? (
            <span className="inline-flex items-center gap-2 text-ink-2"><Loader2 size={15} className="animate-spin text-accent" />{t('welWorking')}</span>
          ) : phase === 'done' ? (
            <span className="flex flex-wrap items-center gap-x-4 gap-y-1">
              <span className="inline-flex items-center gap-2 font-medium text-ink"><Check size={16} strokeWidth={2.6} className="text-accent" />{t('welDone')}</span>
              <button type="button" onClick={reset} className={btnLink}><RotateCcw size={12} />{t('welAgain')}</button>
            </span>
          ) : phase === 'failed' ? (
            <span className="text-ink">{t('welFailed')}</span>
          ) : missed ? (
            <span className="text-ink">{t('welMissed')}</span>
          ) : selected ? (
            <>
              <span className="block font-medium text-ink">{t('welPress')}</span>
              <span className="mt-0.5 block text-[13px] text-ink-2">{hint.caption}</span>
              {stuck && (
                <span className="mt-1.5 block text-[12.5px] text-ink-2">
                  {wayland ? t('waylandNote') : (
                    <>
                      {t('welStuck')}{' '}
                      <button type="button" onClick={() => onDone('shortcuts')} className={`${btnLink} !text-[12.5px]`}>{t('welStuckAction')}</button>
                    </>
                  )}
                </span>
              )}
            </>
          ) : (
            <span className="text-ink-2">{t('welSelect')}</span>
          )}
        </div>
      </div>
    </>
  );

  const allowStep = (
    <>
      <h1 className={heading}>{t('welAllowTitle')}</h1>
      <p className={body}>{t('welAllowBody')}</p>
      <div className="mt-7">{permissions}</div>
    </>
  );

  const more: { title: string; desc: string; keys: string }[] = [
    { title: t('translateReplace'), desc: t('translateReplaceDesc'), keys: s.shortcut },
    { title: t('translatePopup'), desc: t('translatePopupDesc'), keys: s.popupShortcut },
    ...(s.voiceEnabled ? [{ title: t('voiceOriginalLabel'), desc: t('welDictateDesc'), keys: s.voiceOriginalShortcut }] : []),
    ...(readsPictures() && s.prefs.screenshotEnabled ? [{ title: t('screenshotTranslate'), desc: t('screenshotTranslateDesc'), keys: s.prefs.screenshotShortcut }] : []),
  ];
  const blocked = mac && accessibility === false;
  const doneStep = (
    <>
      <h1 className={heading}>{t(blocked ? 'welAlmostTitle' : 'welReadyTitle')}</h1>
      <p className={body}>{t(mac ? 'welReadyMac' : 'welReadyTray')}{!blocked && ` ${t('welReadyKeys')}`}</p>
      {blocked && (
        <div className="mt-6">
          <Banner icon={AlertTriangle} action={<button type="button" onClick={onAllow} className={btnPrimary}>{t('allowAccessibility')}</button>}>
            {t('welBlocked')}
          </Banner>
        </div>
      )}
      <div className="mt-5"><ShortcutGuide items={more} small /></div>
    </>
  );

  return (
    <div className="flex h-full flex-col bg-canvas text-ink">
      {/* On macOS the window buttons sit at the left of this row, and it is where the window is dragged. */}
      <div data-tauri-drag-region className={`flex h-[52px] shrink-0 items-center gap-2 pr-5 ${mac ? 'pl-[92px]' : 'pl-5'}`}>
        <span className="pointer-events-none mr-auto flex items-center gap-2 font-brand text-[14px] font-bold tracking-[-0.01em]">
          <img src={logoMark} alt="" data-vt-home className="h-[18px] w-[18px] object-contain" draggable={false} />
          VibeTranslate
        </span>
        <Segmented
          value={language}
          onChange={s.setUiLanguage}
          options={UI_LANGUAGES.map((l) => ({ value: l.code, label: l.nativeName }))}
        />
        <button type="button" onClick={() => onDone()} className={btnGhost}>{t('welSkip')}</button>
      </div>

      <main className="min-h-0 flex-1 overflow-y-auto px-8">
        <div key={step} className="vt-section mx-auto flex min-h-full w-full max-w-[600px] flex-col justify-center py-6 [@media(max-height:620px)]:py-2">
          {step === 'try' ? tryStep : step === 'allow' ? allowStep : doneStep}
        </div>
      </main>

      <footer className="mx-auto flex w-full max-w-[664px] shrink-0 items-center justify-between gap-4 px-8 pb-7 pt-3">
        <span className="text-[12.5px] tabular-nums text-ink-2">{skipAllow !== null && t('welStep').replace('{n}', String(at + 1)).replace('{total}', String(steps.length))}</span>
        <div className="flex items-center gap-2">
          {at > 0 && <button type="button" onClick={() => setStep(steps[at - 1])} className={btnGhost}>{t('welBack')}</button>}
          {step === 'done' ? (
            <>
              <button type="button" onClick={() => onDone('home')} className={btnGhost}>{t('welSettings')}</button>
              <button
                type="button"
                onClick={() => { onDone(); void invoke('hide_settings_window').catch(() => {}); }}
                className={blocked ? btnSecondary : btnPrimary}
              >
                {t('welClose')}
              </button>
            </>
          ) : (
            // Quiet until the step is done: the page's own action comes first.
            <button type="button" onClick={next} className={(step === 'try' ? phase === 'done' : accessibility) ? btnPrimary : btnSecondary}>
              {t(step === 'allow' && !accessibility ? 'welLater' : 'welNext')}
            </button>
          )}
        </div>
      </footer>
    </div>
  );
}
