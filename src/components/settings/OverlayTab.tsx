import { useCallback, useEffect, useRef, useState, type CSSProperties } from 'react';
import { createPortal } from 'react-dom';
import { Check, ChevronRight, Copy, ExternalLink, X } from 'lucide-react';
import { invoke } from '@tauri-apps/api/core';
import { emit, listen } from '@tauri-apps/api/event';
import { useI18n, type TranslationKey } from '@/i18n';
import Select from '@/components/Select';
import Toggle from '@/components/Toggle';
import Caption from '@/overlay/Caption';
import '@/overlay/caption.css';
import { ANIMATIONS, FONTS, PALETTES, STYLES, getStyle, type AnimationId, type FontChoice, type Label, type PaletteChoice } from '@/overlay/design';
import { wordsOf, type Told } from '@/overlay/lines';
import { RANGES, type Look } from '@/overlay/look';
import { useLine } from '@/overlay/useLine';
import { setClipboardText } from '@/services/clipboard';
import { diag, errorKind } from '@/services/diag';
import { downloadModels, missingModels } from '@/services/models';
import { OVERLAY_CHANGED, addressOf, otherLanguage, overlayModels, readOverlayPrefs, saveOverlayPrefs, type OverlayPrefs, type OverlayShows } from '@/services/overlayPrefs';
import { useAppStore } from '@/stores/appStore';
import { languageName } from '@/utils/helpers';
import { openShell } from '@/utils/openShell';
import { HEARD, SPOKEN, type Spoken } from '@/utils/spokenLanguages';
import { Group, Row, Section, Segmented, btnGhost, btnPrimary, btnSecondary } from './ui';

const STUDIO = 'https://overlay.vibetranslate.web.id';
type Stage = { is: 'off' } | { is: 'getting'; part: number } | { is: 'loading' } | { is: 'listening' } | { is: 'failed'; note: TranslationKey };

/** Says a few sentences over and over, word by word, as somebody would. */
function useSample(say: (sentence: string, words: string[], under?: string) => void, under: boolean) {
  const { t } = useI18n();
  useEffect(() => {
    const all = [t('ovSample1'), t('ovSample2')], below = [t('ovSample1Other'), t('ovSample2Other')];
    let n = 0, count = 0, timer: ReturnType<typeof setTimeout>;
    const next = () => {
      const words = wordsOf(all[n % all.length]);
      count++;
      say(`sample ${n}`, words.slice(0, count), under ? below[n % all.length] : '');
      if (count >= words.length) { n++; count = 0; }
      timer = setTimeout(next, count ? 260 : 2600);
    };
    next();
    return () => clearTimeout(timer);
  }, [say, under, t]);
}

/** Settings › Overlay: what one says, as moving subtitles in OBS and other streaming programs. */
export default function OverlayTab() {
  const { t, language } = useI18n();
  const mic = useAppStore((s) => s.prefs.micDeviceName);
  const [prefs, setPrefs] = useState<OverlayPrefs>(() => readOverlayPrefs(language));
  const [stage, setStage] = useState<Stage>({ is: 'off' });
  const [viewers, setViewers] = useState(0);
  const [copied, setCopied] = useState(false);
  const [choosing, setChoosing] = useState(false);
  const running = stage.is === 'loading' || stage.is === 'listening';
  const round = useRef(0);

  const change = (next: Partial<OverlayPrefs>) => {
    const now = { ...prefs, ...next };
    if (now.to === now.from) now.to = otherLanguage(now.from);
    setPrefs(now);
    saveOverlayPrefs(now);
    void emit(OVERLAY_CHANGED);
    // Another language needs another listener, and perhaps a download first. How it looks changes at once.
    if (running && (now.from !== prefs.from || now.to !== prefs.to || now.shows !== prefs.shows)) void start(now);
  };
  const look = (next: Partial<Look>) => change({ look: { ...prefs.look, ...next } });

  const start = async (p = prefs) => {
    const mine = ++round.current;
    try {
      const need = await missingModels(overlayModels(p));
      if (need.length) {
        setStage({ is: 'getting', part: 0 });
        await downloadModels(need, (part) => { if (mine === round.current) setStage({ is: 'getting', part }); });
      }
    } catch (e) {
      diag('overlay', `not downloaded: ${errorKind(String(e))}`);
      if (mine === round.current) setStage({ is: 'failed', note: 'filesNoDownload' });
      return;
    }
    if (mine !== round.current) return;
    setStage({ is: 'loading' });
    try {
      await invoke('overlay_start', { key: p.key, model: HEARD[p.from][0], lang: p.from, mic: mic || null });
      void emit(OVERLAY_CHANGED);
    } catch (e) {
      diag('overlay', `not started: ${errorKind(String(e))}`);
      if (mine !== round.current) return;
      setStage({ is: 'failed', note: String(e) === 'port' ? 'ovPort' : 'ovFailed' });
      void invoke('overlay_stop').catch(() => {});
    }
  };
  const stop = () => {
    round.current++;
    setStage({ is: 'off' });
    setViewers(0);
    void invoke('overlay_stop').catch(() => {});
  };

  useEffect(() => {
    // It goes on while the settings are closed.
    void invoke<{ on: boolean; viewers: number }>('overlay_state').then((s) => { if (s.on) { setStage({ is: 'listening' }); setViewers(s.viewers); } }).catch(() => {});
    const off = listen<{ state: string; microphone?: boolean }>('overlay-state', ({ payload }) => {
      if (payload.state === 'failed') {
        void invoke('overlay_stop').catch(() => {});
        setStage({ is: 'failed', note: payload.microphone ? 'ovNoMic' : 'ovFailed' });
      } else setStage((s) => (s.is === 'off' || s.is === 'failed' ? s : { is: payload.state === 'loading' ? 'loading' : 'listening' }));
    });
    return () => { void off.then((f) => f()); };
  }, []);
  useEffect(() => {
    if (!running) return;
    const timer = setInterval(() => void invoke<{ viewers: number }>('overlay_state').then((s) => setViewers(s.viewers)).catch(() => {}), 2000);
    return () => clearInterval(timer);
  }, [running]);

  const sample = useLine(prefs.look);
  useSample(sample.say, prefs.shows === 'both');

  const copy = async () => {
    await setClipboardText(addressOf(prefs));
    setCopied(true);
    setTimeout(() => setCopied(false), 1600);
  };
  /** To put it in its place without having to speak. */
  const send = () => {
    const words = wordsOf(t('ovSample1'));
    words.forEach((_, i) => setTimeout(() => {
      const told: Told = { type: 'words', sentence: `try ${words.length}`, words: words.slice(0, i + 1), under: prefs.shows === 'both' ? t('ovSample1Other') : '' };
      void invoke('overlay_show', { message: JSON.stringify(told), keep: false }).catch(() => {});
    }, i * 260));
  };

  const name = (l: Label) => l[language === 'id' ? 'id' : 'en'];
  const languages = SPOKEN.map((l) => ({ value: l as string, label: languageName(l, language) }));
  const status = stage.is === 'failed' ? t(stage.note)
    : stage.is === 'getting' ? `${t('filesDownloading')} ${Math.floor(stage.part * 100)}%`
    : stage.is === 'loading' ? t('ovLoading')
    : stage.is === 'listening' ? t(viewers ? 'ovShown' : 'ovNobody') : t('ovDesc');
  const mb = 'px-3.5 py-3';
  return (
    <>
      <Section>
      <Group>
        <div className="relative h-[132px] overflow-hidden bg-[#26282c] [background-image:linear-gradient(120deg,#30343b,#1f2125)]">
          <Caption look={{ ...prefs.look, fontSize: Math.round(20 + prefs.look.fontSize / 5), position: 'middle' }} line={sample.line} words={sample.words} under={sample.under} small />
        </div>
        <Row
          title={t('ovTitle')}
          desc={<span role="status" className={stage.is === 'failed' ? 'text-warn' : ''}>{status}</span>}
          aside={<Toggle enabled={stage.is !== 'off' && stage.is !== 'failed'} onChange={(on) => (on ? void start() : stop())} label={t('ovTitle')} />}
        />
      </Group>
      </Section>

      <Section title={t('ovObs')} footnote={t('ovObsNote')}>
      <Group>
        <div className={`flex items-center gap-2 ${mb}`}>
          <code className="min-w-0 flex-1 select-text truncate rounded-control bg-field px-2.5 py-1.5 text-[12.5px] text-ink" title={addressOf(prefs)}>{addressOf(prefs)}</code>
          <button type="button" onClick={() => void copy()} className={btnPrimary}>{copied ? <Check size={14} /> : <Copy size={14} />}{t(copied ? 'copied' : 'filesCopy')}</button>
          <button type="button" disabled={!running} onClick={send} className={btnSecondary}>{t('ovTry')}</button>
        </div>
      </Group>
      </Section>

      <Section title={t('filesLanguages')}>
      <Group>
        <Row title={t('ovSpeak')} aside={<Select ariaLabel={t('ovSpeak')} value={prefs.from} onChange={(v) => change({ from: v as Spoken })} options={languages} className="w-[150px]" maxHeight={260} minWidth={140} searchable />} />
        <Row
          title={t('subShown')}
          aside={(
            <>
              <Segmented<OverlayShows> value={prefs.shows} onChange={(shows) => change({ shows })} options={[{ value: 'said', label: t('ovSaid') }, { value: 'translated', label: t('subShowTranslation') }, { value: 'both', label: t('subShowBoth') }]} className="w-[270px]" />
              {prefs.shows !== 'said' && <Select ariaLabel={t('subInto')} value={prefs.to} onChange={(v) => change({ to: v as Spoken })} options={languages.filter((l) => l.value !== prefs.from)} className="w-[130px]" maxHeight={260} minWidth={130} searchable />}
            </>
          )}
        />
      </Group>
      </Section>

      <Section title={t('subLook')}>
      <Group>
        <Row
          title={t('ovStyle')}
          desc={t('ovStyleDesc')}
          aside={<button type="button" aria-haspopup="dialog" onClick={() => setChoosing(true)} className={btnSecondary}>{name(getStyle(prefs.look.style).label)}<ChevronRight size={13} className="-mr-1 text-ink-3" /></button>}
        />
        <Row title={t('subSize')} aside={<Range value={prefs.look.fontSize} of={RANGES.fontSize} step={4} label={t('subSize')} onChange={(fontSize) => look({ fontSize })} />} />
        <Row title={t('ovPlace')} aside={<Segmented value={prefs.look.position} onChange={(position) => look({ position })} options={[{ value: 'top', label: t('ovTop') }, { value: 'middle', label: t('ovMiddle') }, { value: 'bottom', label: t('ovBottom') }]} className="w-[240px]" />} />
        <Row title={t('ovWords')} aside={<Range value={prefs.look.wordsPerLine} of={RANGES.wordsPerLine} step={1} label={t('ovWords')} onChange={(wordsPerLine) => look({ wordsPerLine })} />} />
      </Group>
      </Section>

      <Section>
      <Group>
        <Row title={t('ovStudio')} desc={t('ovStudioDesc')} aside={<button type="button" onClick={() => void openShell(STUDIO).catch(() => {})} className={btnSecondary}>{t('ovStudioSee')}<ExternalLink size={13} /></button>} />
      </Group>
      </Section>
      {choosing && createPortal(<Styles look={prefs.look} onChange={look} onClose={() => setChoosing(false)} />, document.body)}
    </>
  );
}

function Range({ value, of: [least, most], step, label, onChange }: { value: number; of: readonly [number, number]; step: number; label: string; onChange: (n: number) => void }) {
  return (
    <>
      <input type="range" min={least} max={most} step={step} value={value} aria-label={label} onChange={(e) => onChange(Number(e.target.value))} className="vt-range relative block w-[170px]" style={{ '--at': `calc(8px + (100% - 16px) * ${(value - least) / (most - least)})` } as CSSProperties} />
      <span className="w-[30px] text-right text-[12.5px] tabular-nums text-ink">{value}</span>
    </>
  );
}

/** Every style with a word or two in it, and what can be changed in it. */
function Styles({ look, onChange, onClose }: { look: Look; onChange: (l: Partial<Look>) => void; onClose: () => void }) {
  const { t, language } = useI18n();
  const box = useRef<HTMLDivElement>(null);
  const name = useCallback((l: Label) => l[language === 'id' ? 'id' : 'en'], [language]);
  useEffect(() => {
    box.current?.querySelector<HTMLElement>('[aria-checked="true"]')?.focus();
    const key = (e: KeyboardEvent) => { if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); onClose(); } };
    window.addEventListener('keydown', key);
    return () => window.removeEventListener('keydown', key);
  }, [onClose]);
  const words = wordsOf(t('ovWord')).map((text) => ({ text, delay: 0 }));
  const usual = { value: 'auto', label: t('ovUsual') };
  const pick = 'min-w-0 flex-1';
  return (
    <div className="vt-fade fixed inset-0 z-[60] flex items-center justify-center bg-black/35 p-6 backdrop-blur-[2px]" onMouseDown={onClose}>
      <div ref={box} role="dialog" aria-modal="true" aria-label={t('ovStyle')} className="vt-pop flex max-h-full w-full max-w-[720px] flex-col overflow-hidden rounded-[14px] border border-line bg-window shadow-pop" onMouseDown={(e) => e.stopPropagation()}>
        <div className="flex items-center justify-between border-b border-line px-4 py-3">
          <span className="text-[14px] font-semibold text-ink">{t('ovStyle')}</span>
          <button type="button" onClick={onClose} className={`${btnGhost} w-7 !px-0`} aria-label={t('updateClose')}><X size={15} /></button>
        </div>
        <div role="radiogroup" aria-label={t('ovStyle')} className="grid grid-cols-2 gap-2.5 overflow-y-auto p-4 min-[620px]:grid-cols-4">
          {STYLES.map((s) => {
            const on = look.style === s.id;
            return (
              <button key={s.id} type="button" role="radio" aria-checked={on} onClick={() => onChange({ style: s.id })} className={`vt-press min-w-0 rounded-[9px] border p-1.5 ${on ? 'border-accent bg-accent-soft shadow-[inset_0_0_0_1px_rgb(var(--c-accent))]' : 'border-line-strong bg-field hover:bg-group-2'}`}>
                <span className="block h-[62px] overflow-hidden rounded-[6px] [background-image:linear-gradient(120deg,#5a6270,#343840)]">
                  <Caption look={{ ...look, style: s.id, animation: 'none', fontSize: 19, position: 'middle', align: 'center' }} line={s.id} words={words} small />
                </span>
                <span className="mt-1.5 block truncate text-[12.5px] text-ink">{name(s.label)}</span>
              </button>
            );
          })}
        </div>
        <div className="space-y-3 border-t border-line px-4 py-3">
          <div className="flex gap-2.5">
            <label className={`${pick} text-[12px] text-ink-2`}>{t('ovFont')}<Select ariaLabel={t('ovFont')} value={look.font} onChange={(v) => onChange({ font: v as FontChoice })} options={[usual, ...FONTS.map((f) => ({ value: f.id as string, label: f.label }))]} className="mt-1 w-full" maxHeight={240} minWidth={150} /></label>
            <label className={`${pick} text-[12px] text-ink-2`}>{t('ovColors')}<Select ariaLabel={t('ovColors')} value={look.palette} onChange={(v) => onChange({ palette: v as PaletteChoice })} options={[usual, ...PALETTES.map((p) => ({ value: p.id as string, label: name(p.label) }))]} className="mt-1 w-full" maxHeight={240} minWidth={150} /></label>
            <label className={`${pick} text-[12px] text-ink-2`}>{t('ovMoves')}<Select ariaLabel={t('ovMoves')} value={look.animation} onChange={(v) => onChange({ animation: v as AnimationId })} options={ANIMATIONS.map((a) => ({ value: a.id as string, label: name(a.label) }))} className="mt-1 w-full" maxHeight={240} minWidth={150} /></label>
          </div>
          <div className="flex flex-wrap items-center gap-x-6 gap-y-2 text-[13px] text-ink">
            <span className="flex items-center gap-2"><Toggle size="sm" enabled={look.marks} onChange={(marks) => onChange({ marks })} label={t('ovMarks')} />{t('ovMarks')}</span>
            <span className="flex items-center gap-2"><Toggle size="sm" enabled={look.uppercase} onChange={(uppercase) => onChange({ uppercase })} label={t('ovUpper')} />{t('ovUpper')}</span>
          </div>
        </div>
      </div>
    </div>
  );
}
