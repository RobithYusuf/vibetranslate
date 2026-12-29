import { useEffect, useRef, useState } from 'react';
import { Check, ChevronRight, Copy, ExternalLink, Globe, Pause, Play, Maximize2, Mic, Square } from 'lucide-react';
import { invoke } from '@tauri-apps/api/core';
import { emit, listen } from '@tauri-apps/api/event';
import { useI18n, type TranslationKey } from '@/i18n';
import Select from '@/components/Select';
import Toggle from '@/components/Toggle';
import Caption from '@/overlay/Caption';
import '@/overlay/caption.css';
import { getStyle, type Label } from '@/overlay/design';
import { wordsOf, type Told } from '@/overlay/lines';
import { RANGES, type Look } from '@/overlay/look';
import { useLine } from '@/overlay/useLine';
import { setClipboardText } from '@/services/clipboard';
import { count } from '@/services/counts';
import { diag, errorKind } from '@/services/diag';
import { downloadModels, missingModels } from '@/services/models';
import { knownBoosts } from '@/services/micMemory';
import { OVERLAY_CHANGED, addressOf, otherLanguage, overlayModels, readOverlayPrefs, saveOverlayPrefs, type OverlayPrefs, type OverlayShows, type OverlayWhere } from '@/services/overlayPrefs';
import { useAppStore } from '@/stores/appStore';
import { isLinux, languageName } from '@/utils/helpers';
import { openShell } from '@/utils/openShell';
import { HEARD, SPOKEN, type Spoken } from '@/utils/spokenLanguages';
import OverlayBig from './OverlayBig';
import { Range } from './Range';
import { Group, Row, Section, Segmented, btnPrimary, btnSecondary } from './ui';

const STUDIO = 'https://overlay.vibetranslate.web.id';
type Stage = { is: 'off' } | { is: 'getting'; part: number } | { is: 'loading' } | { is: 'listening' } | { is: 'failed'; note: TranslationKey };

/** Says a few sentences over and over, word by word, as somebody would. Quiet while somebody really speaks. */
function useSample(say: (sentence: string, words: string[], under?: string) => void, clear: () => void, under: boolean, quiet: boolean) {
  const { t } = useI18n();
  const told = useRef(0); // no two with the same name: one that is over does not come back (lines.ts)
  useEffect(() => {
    if (quiet) return;
    told.current++;
    const all = [t('ovSample1'), t('ovSample2')], below = [t('ovSample1Other'), t('ovSample2Other')];
    let n = 0, count = 0, timer: ReturnType<typeof setTimeout>;
    const next = () => {
      const words = wordsOf(all[n % all.length]);
      count++;
      say(`sample ${told.current}`, words.slice(0, count), under ? below[n % all.length] : '');
      if (count >= words.length) { n++; count = 0; told.current++; }
      timer = setTimeout(next, count ? 260 : 2600);
    };
    next();
    return () => { clearTimeout(timer); clear(); };
  }, [say, clear, under, quiet, t]);
}

/** Settings › Overlay: what one says, as moving subtitles in a streaming program. It can be tried right here, too. */
export default function OverlayTab() {
  const { t, language } = useI18n();
  const mic = useAppStore((s) => s.prefs.micDeviceName), autoGain = useAppStore((s) => s.micAutoGain), boostDb = useAppStore((s) => s.prefs.micBoostDb);
  const [prefs, setPrefs] = useState<OverlayPrefs>(() => readOverlayPrefs(language));
  const [stage, setStage] = useState<Stage>({ is: 'off' });
  const [viewers, setViewers] = useState(0);
  /** The page in the browser is open and listens. */
  const [tab, setTab] = useState(false);
  const [copied, setCopied] = useState(false);
  const [big, setBig] = useState(false);
  /** Switched on only to try it here: it ends with the page, unless a program shows it by now. */
  const [trial, setTrial] = useState(false);
  const ends = useRef(false);
  ends.current = trial && !viewers;
  const running = stage.is === 'loading' || stage.is === 'listening';
  /** From the click on: our sentences must not be taken for what the user said. */
  const begun = running || stage.is === 'getting';
  const round = useRef(0);

  const change = (next: Partial<OverlayPrefs>) => {
    const now = { ...prefs, ...next };
    if (now.to === now.from) now.to = otherLanguage(now.from);
    setPrefs(now);
    saveOverlayPrefs(now);
    void emit(OVERLAY_CHANGED);
    if (running && !trial && now.where !== prefs.where) void invoke('overlay_float', { shown: now.where !== 'program' }).catch(() => {});
    // Another language needs another listener, and perhaps a download first. How it looks changes at once.
    if (running && (now.from !== prefs.from || now.to !== prefs.to || now.shows !== prefs.shows || now.ears !== prefs.ears)) void start(now);
  };
  const look = (next: Partial<Look>) => change({ look: { ...prefs.look, ...next } });

  const start = async (p = prefs, onlyHere = trial) => {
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
    count(p.ears === 'browser' ? 'overlayChrome' : 'overlay');
    try {
      await invoke('overlay_start', { key: p.key, model: HEARD[p.from][0], lang: p.from, mic: mic || null, loud: { autoGain, boostDb: boostDb >= 0 ? boostDb : null, boosts: knownBoosts() }, browser: p.ears === 'browser' });
      if (p.ears === 'browser') void openTab(mine);
      void emit(OVERLAY_CHANGED);
      if (p.where !== 'program' && !onlyHere) await invoke('overlay_float', { shown: true });
    } catch (e) {
      diag('overlay', `not started: ${errorKind(String(e))}`);
      if (mine !== round.current) return;
      count('overlayFailed');
      setStage({ is: 'failed', note: String(e) === 'port' ? 'ovPort' : 'ovFailed' });
      void invoke('overlay_stop').catch(() => {});
    }
  };
  /** The page that listens. One that is still open from before comes back by itself within two seconds. */
  const openTab = async (mine: number) => {
    await new Promise((r) => setTimeout(r, 2600));
    const there = await invoke<{ on: boolean; browser: boolean | null }>('overlay_state').catch(() => null);
    if (mine === round.current && there?.on && there.browser === false) await openHere();
  };
  const openHere = async () => {
    const opened = await invoke<boolean>('overlay_browser', { indonesian: language === 'id' }).catch(() => false);
    if (!opened) await openShell(`http://127.0.0.1:7790/hear?k=${prefs.key}&u=${language === 'id' ? 'id' : 'en'}`).catch(() => {});
  };
  const stop = () => {
    round.current++;
    setTrial(false);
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
    const timer = setInterval(() => void invoke<{ viewers: number; browser: boolean | null }>('overlay_state').then((s) => { setViewers(s.viewers); setTab(s.browser === true); }).catch(() => {}), 2000);
    return () => clearInterval(timer);
  }, [running]);

  useEffect(() => () => { if (ends.current) void invoke('overlay_stop').catch(() => {}); }, []);

  const sample = useLine(prefs.look), spoken = useLine(prefs.look);
  useSample(sample.say, sample.clear, prefs.shows === 'both', begun || !prefs.sample);
  const { say, clear } = spoken;
  const [heard, setHeard] = useState(false);
  useEffect(() => {
    if (!running) return;
    setHeard(false);
    clear();
    // The same words a streaming program gets.
    const off = listen<string>('overlay-told', ({ payload }) => {
      const told = JSON.parse(payload) as Told;
      if (told.type === 'words') { setHeard(true); say(told.sentence, told.words, told.under); }
      else if (told.type === 'clear') clear();
    });
    return () => { void off.then((f) => f()); };
  }, [running, say, clear]);
  const seen = begun ? spoken : sample;

  const address = addressOf(prefs);
  const copy = async () => {
    await setClipboardText(address);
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
    : stage.is === 'loading' ? t(prefs.ears === 'browser' ? 'ovTabOpens' : 'ovLoading')
    : stage.is === 'listening' && prefs.ears === 'browser' && !tab ? t('ovTabGone')
    : stage.is === 'listening' && !trial ? t(prefs.where === 'screen' ? 'ovFloats' : viewers ? 'ovShown' : 'ovNobody') : t('ovDesc');
  const mb = 'px-3.5 py-3';
  const hint = stage.is === 'getting' ? status
    : running && !heard ? t(stage.is === 'loading' ? (prefs.ears === 'browser' ? 'ovTabOpens' : 'ovLoading') : 'ovSayIt')
    : !begun && !prefs.sample ? t('ovSampleOff') : '';
  // Nobody has to wonder where these words come from; and they can be stopped.
  const Turn = prefs.sample ? Pause : Play;
  const mark = !begun && (
    <button type="button" aria-pressed={prefs.sample} onClick={() => change({ sample: !prefs.sample })} title={t(prefs.sample ? 'ovSampleStop' : 'ovSamplePlay')} className="inline-flex h-7 items-center gap-1.5 rounded-control bg-accent-soft px-2.5 text-[12.5px] font-medium text-accent-ink transition hover:brightness-110">
      <Turn size={11} className="fill-current" />{t('ovSample')}
    </button>
  );
  /** In the large view there has to be something to pull, also without the sentences. */
  const still = !begun && !prefs.sample ? wordsOf(t('ovWord')).map((text) => ({ text, delay: 0 })) : null;
  const speak = running
    ? <button type="button" onClick={stop} className={btnSecondary}><Square size={11} className="fill-current" />{t('ovEnd')}</button>
    : <button type="button" disabled={stage.is === 'getting'} onClick={() => { setTrial(true); void start(prefs, true); }} className={btnPrimary}><Mic size={13} />{t('ovSpeakHere')}</button>;
  return (
    <>
      <Section>
      <Group>
        <div className="relative h-[168px] overflow-hidden rounded-t-group bg-[#26282c] [background-image:linear-gradient(120deg,#30343b,#1f2125)]">
          <Caption look={{ ...prefs.look, fontSize: Math.round(20 + prefs.look.fontSize / 5), position: 'middle' }} line={seen.line} words={seen.words} under={seen.under} small />
          {hint && <p className="absolute inset-x-0 top-1/2 -translate-y-1/2 text-center text-[13.5px] text-white/75">{hint}</p>}
          <div className="absolute left-2.5 top-2.5">{mark}</div>
          <div className="absolute right-2.5 top-2.5 flex items-center gap-1.5">{speak}<button type="button" aria-pressed={prefs.ears === 'browser'} onClick={() => change({ ears: prefs.ears === 'browser' ? 'here' : 'browser' })} aria-label={t('ovEarsBrowser')} title={t(prefs.ears === 'browser' ? 'ovEarsBrowserDesc' : 'ovEarsTry')} className={`grid h-7 w-7 place-items-center rounded-control text-white transition-colors ${prefs.ears === 'browser' ? 'bg-accent' : 'bg-black/35 hover:bg-black/55'}`}><Globe size={14} /></button><button type="button" onClick={() => setBig(true)} aria-label={t('ovEnlarge')} title={t('ovEnlarge')} className="grid h-7 w-7 place-items-center rounded-control bg-black/35 text-white/85 hover:bg-black/55 hover:text-white"><Maximize2 size={13} /></button></div>
        </div>
        <Row
          title={t('ovTitle')}
          desc={<span role="status" className={stage.is === 'failed' ? 'text-warn' : ''}>{status}</span>}
          aside={<Toggle enabled={stage.is !== 'off' && stage.is !== 'failed' && !trial} onChange={(on) => { if (on) { setTrial(false); void start(prefs, false); } else stop(); }} label={t('ovTitle')} />}
        />
        {!isLinux() && (
          <Row
            title={t('ovWhere')}
            desc={t(prefs.where === 'program' ? 'ovWhereProgram' : 'ovWhereScreen')}
            aside={<Segmented<OverlayWhere> value={prefs.where} onChange={(where) => change({ where })} options={[{ value: 'program', label: t('ovInProgram') }, { value: 'screen', label: t('ovOnScreen') }, { value: 'both', label: t('subShowBoth') }]} className="w-[300px]" />}
          />
        )}
      </Group>
      </Section>

      <Section title={t('filesLanguages')}>
      <Group>
        <Row title={t('ovSpeak')} aside={<Select ariaLabel={t('ovSpeak')} value={prefs.from} onChange={(v) => change({ from: v as Spoken })} options={languages} className="w-[150px]" maxHeight={260} minWidth={140} searchable />} />
        <Row
          title={t('ovEars')}
          desc={t(prefs.ears === 'browser' ? 'ovEarsBrowserDesc' : 'ovEarsHereDesc')}
          aside={(
            <>
              {prefs.ears === 'browser' && running && !tab && <button type="button" onClick={() => void openHere()} className={btnSecondary}>{t('ovTabOpen')}</button>}
              <Segmented<OverlayPrefs['ears']> value={prefs.ears} onChange={(ears) => change({ ears })} options={[{ value: 'here', label: t('ovEarsHere') }, { value: 'browser', label: t('ovEarsBrowser') }]} className="w-[230px]" />
            </>
          )}
        />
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

      {prefs.where !== 'screen' && <Section title={t('ovObs')} footnote={t('ovObsNote')}>
      <Group>
        <div className={`flex items-center gap-2 ${mb}`}>
          <code className="min-w-0 flex-1 select-text truncate rounded-control bg-field px-2.5 py-1.5 text-[12.5px] text-ink" title={address}>{address}</code>
          <button type="button" onClick={() => void copy()} className={btnPrimary}>{copied ? <Check size={14} /> : <Copy size={14} />}{t(copied ? 'copied' : 'filesCopy')}</button>
          <button type="button" disabled={!running} onClick={send} className={btnSecondary}>{t('ovTry')}</button>
        </div>
      </Group>
      </Section>}

      <Section title={t('subLook')}>
      <Group>
        <Row
          title={t('ovStyle')}
          desc={t('ovStyleDesc')}
          aside={<button type="button" aria-haspopup="dialog" onClick={() => setBig(true)} className={`${btnSecondary} !h-auto !py-1 !pl-1`}><span className="block h-[30px] w-[86px] overflow-hidden rounded-[5px] [background-image:linear-gradient(120deg,#5a6270,#343840)]"><Caption look={{ ...prefs.look, animation: 'none', fontSize: 11, position: 'middle', align: 'center' }} line="chosen" words={wordsOf(t('ovWord')).map((text) => ({ text, delay: 0 }))} small /></span>{name(getStyle(prefs.look.style).label)}<ChevronRight size={13} className="-mr-1 text-ink-3" /></button>}
        />
        <Row title={t('subSize')} aside={<Range value={prefs.look.fontSize} of={RANGES.fontSize} step={4} label={t('subSize')} onChange={(fontSize) => look({ fontSize })} />} />
        <Row title={t('ovPlace')} aside={<Segmented value={prefs.look.position} onChange={(position) => { look({ position }); if (position === 'free') setBig(true); }} options={[{ value: 'top', label: t('ovTop') }, { value: 'middle', label: t('ovMiddle') }, { value: 'bottom', label: t('ovBottom') }, { value: 'free', label: t('ovFree') }]} className="w-[290px]" />} />
        <Row title={t('ovWords')} aside={<Range value={prefs.look.wordsPerLine} of={RANGES.wordsPerLine} step={1} label={t('ovWords')} onChange={(wordsPerLine) => look({ wordsPerLine })} />} />
      </Group>
      </Section>

      <Section>
      <Group>
        <Row title={t('ovStudio')} desc={t('ovStudioDesc')} aside={<button type="button" onClick={() => void openShell(STUDIO).catch(() => {})} className={btnSecondary}>{t('ovStudioSee')}<ExternalLink size={13} /></button>} />
      </Group>
      </Section>
      {big && <OverlayBig look={prefs.look} mark={mark} line={still ? 'still' : seen.line} words={still ?? seen.words} under={seen.under} onLook={look} onClose={() => setBig(false)}>{speak}</OverlayBig>}
    </>
  );
}
