import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import { flushSync } from 'react-dom';
import { invoke } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';
import { AlertTriangle, Check, Languages, Loader2, Monitor, Moon, RotateCcw, Sun } from 'lucide-react';
import { useI18n, UI_LANGUAGES } from '@/i18n';
import { useAppStore } from '@/stores/appStore';
import { translateText } from '@/services/openai';
import { countWelcome } from '@/services/counts';
import { diag, errorKind } from '@/services/diag';
import { LANGUAGES } from '@/utils/constants';
import { isMac, languageName, readsPictures } from '@/utils/helpers';
import Select from '@/components/Select';
import SelectShow from '@/components/SelectShow';
import logoMark from '@/assets/logo-mark.png';
import { useThemePref } from '@/components/settings/theme';
import Toggle from '@/components/Toggle';
import { Banner, Group, Keys, Row, Segmented, btnGhost, btnLink, btnPrimary, btnSecondary } from '@/components/settings/ui';
import { KeyPicture, useShortcutHint } from '@/components/KeyboardHint';

type Step = 'set' | 'try';
type Phase = 'idle' | 'working' | 'done' | 'failed';
const SEEN = 'vt-welcome-seen';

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
 * The first thing a new user sees, in two steps: the few things worth choosing (and what macOS has to allow), then one
 * sentence translated with the real shortcut. The practice text is ours, so it works before any permission: while this
 * window is in front Rust sends the shortcut here (practice_shortcuts) and not to the app behind it.
 */
export function Welcome({ permissions, accessibility, autoStart, onAutoStart, onAllow, onDone }: {
  /** The macOS permission rows, live, from Settings. */
  permissions: ReactNode;
  /** null = not known yet, or not a Mac. */
  accessibility: boolean | null;
  autoStart: boolean;
  onAutoStart: (on: boolean) => void;
  onAllow: () => void;
  onDone: (openTab?: 'home' | 'shortcuts') => void;
}) {
  const { t, language } = useI18n();
  const s = useAppStore();
  const mac = isMac();

  // Opened again from the guide: everything is chosen already, so straight to the practice.
  const [step, setStep] = useState<Step>(s.prefs.welcomeDone ? 'try' : 'set');
  const [theme, setTheme] = useThemePref();
  // Usage numbers are on unless somebody says no, and nothing is counted before this page was left (services/counts.ts).
  const [counts, setCounts] = useState(s.prefs.welcomeDone ? s.prefs.counts === 'yes' : s.prefs.counts !== 'no');
  // Seen once already, and not finished then.
  const [again] = useState(() => { try { return localStorage.getItem(SEEN) !== null; } catch { return false; } });
  useEffect(() => { try { localStorage.setItem(SEEN, '1'); } catch { /* then it counts as the first time */ } }, []);
  const leave = (tab?: 'home' | 'shortcuts') => {
    if (!s.prefs.welcomeDone) {
      s.setPref('counts', counts ? 'yes' : 'no');
      if (counts) countWelcome([step === 'set' ? 'welcomeFirst' : phase === 'done' ? 'welcomeWorked' : phase === 'failed' ? 'welcomeFailed' : 'welcomeUntried', ...(accessibility === false ? ['welcomeNoAccess'] : []), ...(again ? ['welcomeAgain'] : [])]);
    }
    onDone(tab);
  };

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
      const [from, to] = [f.selectionStart, f.selectionEnd];
      setRange((was) => (was[0] === from && was[1] === to ? was : [from, to]));
      setMissed(false);
    }
  }, []);
  // onSelect waits for the mouse button to come up; the block has to grow while it is dragged.
  useEffect(() => {
    const on = () => { if (document.activeElement === field.current) readSelection(); };
    // That event comes a moment after the pointer: while the button is down it is looked at in each picture, so that the block stays with the hand.
    let frame = 0;
    const follow = () => { flushSync(readSelection); frame = requestAnimationFrame(follow); };
    const down = (e: PointerEvent) => { if (e.target === field.current) { cancelAnimationFrame(frame); frame = requestAnimationFrame(follow); } };
    const up = () => cancelAnimationFrame(frame);
    document.addEventListener('selectionchange', on);
    document.addEventListener('pointerdown', down);
    const ends = ['pointerup', 'pointercancel', 'blur'];
    ends.forEach((e) => window.addEventListener(e, up));
    return () => { up(); document.removeEventListener('selectionchange', on); document.removeEventListener('pointerdown', down); ends.forEach((e) => window.removeEventListener(e, up)); };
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

  const heading = 'text-[26px] font-semibold leading-[1.2] tracking-[-0.02em] text-ink text-balance';
  const body = 'mt-2 max-w-[52ch] text-[14px] leading-[1.55] text-ink-2 text-pretty';

  const more: { title: string; desc: string; keys: string }[] = [
    { title: t('translatePopup'), desc: t('translatePopupDesc'), keys: s.popupShortcut },
    ...(s.voiceEnabled ? [{ title: t('voiceOriginalLabel'), desc: t('welDictateDesc'), keys: s.voiceOriginalShortcut }] : []),
    ...(readsPictures() && s.prefs.screenshotEnabled ? [{ title: t('screenshotTranslate'), desc: t('screenshotTranslateDesc'), keys: s.prefs.screenshotShortcut }] : []),
  ];
  const blocked = mac && accessibility === false;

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
      </div>

      <div className="mt-6 [@media(max-height:620px)]:mt-3 flex items-center gap-6">
        {phase !== 'done' && (selecting || !hint.unknown) && (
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
                      <button type="button" onClick={() => leave('shortcuts')} className={`${btnLink} !text-[12.5px]`}>{t('welStuckAction')}</button>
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
      {phase === 'done' && (
        <div className="vt-swap mt-5">
          <div className="mb-2 text-[13px] font-semibold text-ink">{t('welMore')}</div>
          <Group>{more.map((m) => <Row key={m.title} title={m.title} desc={m.desc} aside={<Keys shortcut={m.keys} />} />)}</Group>
        </div>
      )}
      {blocked && (
        <div className="mt-5">
          <Banner icon={AlertTriangle} action={<button type="button" onClick={onAllow} className={btnPrimary}>{t('allowAccessibility')}</button>}>
            {t('welBlocked')}
          </Banner>
        </div>
      )}
      <p className="mt-5 text-[12.5px] leading-[1.5] text-ink-2">{t(mac ? 'welReadyMac' : 'welReadyTray')}</p>
    </>
  );

  const setPage = (
    <>
      <h1 className={heading}>{t('welSetTitle')}</h1>
      <p className={body}>{t('welSetBody')}</p>
      <Group className="mt-5">
        <Row
          title={t('welTo')}
          aside={(
            <Select
              value={s.targetLang}
              onChange={s.setTargetLang}
              options={LANGUAGES.filter((l) => l.code !== 'auto').map((l) => ({ value: l.code, label: languageName(l.code, language), icon: <Languages size={14} /> }))}
              className="w-[220px]"
            />
          )}
        />
        <Row
          title={t('welLook')}
          aside={<Segmented className="w-[300px]" value={theme} onChange={setTheme} options={[{ value: 'system', label: t('themeSystem'), icon: <Monitor size={13} /> }, { value: 'light', label: t('themeLight'), icon: <Sun size={13} /> }, { value: 'dark', label: t('themeDark'), icon: <Moon size={13} /> }]} />}
        />
        <Row title={t('startAtLogin')} desc={t('startAtLoginDesc')} aside={<Toggle enabled={autoStart} onChange={onAutoStart} label={t('startAtLogin')} />} />
        <Row title={t('countsTitle')} desc={t('countsDesc')} aside={<Toggle enabled={counts} onChange={setCounts} label={t('countsTitle')} />} />
      </Group>
      {permissions && <div className="mt-5">{permissions}</div>}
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
        <button type="button" onClick={() => leave()} className={btnGhost}>{t('welSkip')}</button>
      </div>

      <main className="min-h-0 flex-1 overflow-y-auto px-8">
        <div key={step} className="vt-section mx-auto flex min-h-full w-full max-w-[600px] flex-col justify-center py-6 [@media(max-height:620px)]:py-2">
          {step === 'try' ? tryStep : setPage}
        </div>
      </main>

      <footer className="mx-auto flex w-full max-w-[664px] shrink-0 items-center justify-between gap-4 px-8 pb-7 pt-3">
        <span className="text-[12.5px] tabular-nums text-ink-2">{t('welStep').replace('{n}', step === 'set' ? '1' : '2').replace('{total}', '2')}</span>
        <div className="flex items-center gap-2">
          {step === 'set' ? <button type="button" onClick={() => setStep('try')} className={btnPrimary}>{t('welNext')}</button> : (
            <>
              <button type="button" onClick={() => setStep('set')} className={btnGhost}>{t('welBack')}</button>
              <button type="button" onClick={() => leave('home')} className={btnGhost}>{t('welSettings')}</button>
              {/* Quiet until the sentence is translated: the page's own action comes first. */}
              <button type="button" onClick={() => { leave(); void invoke('hide_settings_window').catch(() => {}); }} className={phase === 'done' && !blocked ? btnPrimary : btnSecondary}>{t('welClose')}</button>
            </>
          )}
        </div>
      </footer>
    </div>
  );
}
