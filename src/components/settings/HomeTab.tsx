import { useEffect, useState } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';
import { Captions, ClipboardPaste, Copy, FileText, Languages, Mic, PenLine, ScanText, SpellCheck, Volume2, type LucideIcon } from 'lucide-react';
import { useI18n, type TranslationKey } from '@/i18n';
import { useAppStore } from '@/stores/appStore';
import { useSubtitlesWork } from '@/services/subtitleSupport';
import { isLinux, readsAloud, readsPictures } from '@/utils/helpers';
import { isSingleModifierTap } from '@/utils/mouseShortcut';
import { useShortcutHint } from '@/components/KeyboardHint';
import { LanguageLines } from './Languages';
import FeatureDemo, { type Ending, type Feature } from './FeatureDemo';
import { useTryIt } from './TryIt';
import { Badge, Group, Keys, Section, btnLink, btnPrimary } from './ui';

interface Item {
  id: Feature;
  /** The heading it stands under. */
  under: TranslationKey;
  icon: LucideIcon;
  chip: string;
  title: TranslationKey;
  desc: TranslationKey;
  keys: string;
  /** Before and after the keys; without one before, the keys are the first step. */
  steps: [before: TranslationKey | null, ...after: TranslationKey[]];
  /** It has a page of its own instead of keys. */
  page?: { name: TranslationKey; open: () => void };
  /** Switched off in the settings; `turnOn` switches it on. */
  off?: boolean;
  turnOn?: () => void;
}

const PINK = 'bg-tile-pink/[0.12] text-tile-pink';
const GREEN = 'bg-tile-green/[0.14] text-tile-green';
const BLUE = 'bg-tile-blue/[0.14] text-tile-blue';
const PURPLE = 'bg-tile-purple/[0.14] text-tile-purple';

/**
 * The first page: what the app can do, each with the user's own keys, shown on a small screen.
 * Most people skip a first-run guide, so nothing here has to be known beforehand.
 */
export default function HomeTab({ onShortcuts, onScreenshots, onFiles }: {
  onShortcuts: () => void;
  onScreenshots: (on: boolean) => void;
  onFiles: () => void;
}) {
  const { t } = useI18n();
  const subtitles = useSubtitlesWork();
  const s = useAppStore();
  // How a recording ends depends on the Voice tab, and one lone key cannot be held.
  const endingOf = (keys: string): Ending => (s.voiceHoldToTalk && !isSingleModifierTap(keys) ? 'release' : s.voiceAutoStop ? 'pause' : 'again');
  const SPEAK: Record<Ending, TranslationKey[]> = {
    again: ['homeSpeakNow', 'homeEndAgain'], release: ['homeSpeakHolding', 'homeEndRelease'], pause: ['homeSpeakNow', 'homeEndPause'],
  };
  const SAY_CHANGE: Record<Ending, TranslationKey> = { again: 'homeChangeAgain', release: 'homeChangeRelease', pause: 'homeChangePause' };
  const voice = { off: !s.voiceEnabled, turnOn: () => s.setVoiceEnabled(true) };
  const items: Item[] = [
    { id: 'dictate', under: 'homeByVoice', icon: Mic, chip: PINK, title: 'voiceOriginalLabel', desc: 'homeDictate', keys: s.voiceOriginalShortcut, steps: [null, ...SPEAK[endingOf(s.voiceOriginalShortcut)]], ...voice },
    { id: 'speak', under: 'homeByVoice', icon: Mic, chip: PINK, title: 'voiceTranslateLabel', desc: 'homeSpeak', keys: s.voiceShortcut, steps: [null, ...SPEAK[endingOf(s.voiceShortcut)]], ...voice },
    { id: 'edit', under: 'homeByVoice', icon: PenLine, chip: PINK, title: 'voiceEditLabel', desc: 'homeEdit', keys: s.prefs.voiceEditShortcut, steps: ['homeSelect', SAY_CHANGE[endingOf(s.prefs.voiceEditShortcut)]], ...voice },
    { id: 'translate', under: 'homeSelected', icon: Languages, chip: GREEN, title: 'translateReplace', desc: 'homeTranslate', keys: s.shortcut, steps: ['homeSelect', 'homeReplaced'] },
    { id: 'popup', under: 'homeSelected', icon: Languages, chip: GREEN, title: 'translatePopup', desc: 'homePopup', keys: s.popupShortcut, steps: ['homeSelect', 'homeInWindow'] },
    { id: 'improve', under: 'homeSelected', icon: SpellCheck, chip: GREEN, title: 'enhanceMode', desc: 'homeImprove', keys: s.enhanceShortcut, steps: ['homeSelect', 'homeTidied'] },
    ...(subtitles ? [{
      id: 'subtitles' as const, under: 'homeScreen' as const, icon: Captions, chip: BLUE, title: 'subtitlesLabel' as const, desc: 'subtitlesDesc' as const,
      keys: s.prefs.subtitlesShortcut, steps: [null, 'homePlayVideo', 'homeLineShows'] as Item['steps'],
    }] : []),
    ...(readsPictures() ? [{
      id: 'screenshot' as const, under: 'homeScreen' as const, icon: ScanText, chip: BLUE, title: 'screenshotTranslate' as const, desc: 'screenshotTranslateDesc' as const,
      keys: s.prefs.screenshotShortcut, steps: [null, 'homeDrag', 'homeInWindow'] as Item['steps'], off: !s.prefs.screenshotEnabled, turnOn: () => onScreenshots(true),
    }, {
      id: 'screenText' as const, under: 'homeScreen' as const, icon: Copy, chip: BLUE, title: 'screenTextLabel' as const, desc: 'screenTextDesc' as const,
      keys: s.prefs.screenTextShortcut, steps: [null, 'homeDrag', 'homeCopied'] as Item['steps'],
    }] : []),
    { id: 'files', under: 'homeMore', icon: FileText, chip: PURPLE, title: 'filesLabel', desc: 'filesDesc', keys: '', steps: [null, 'filesStepDrop', 'filesStepLanguage', 'filesStepBack'], page: { name: 'tabFiles', open: onFiles } },
    ...(readsAloud() ? [{
      id: 'readAloud' as const, under: 'homeMore' as const, icon: Volume2, chip: PURPLE, title: 'readAloudLabel' as const, desc: 'readAloudDesc' as const,
      keys: s.prefs.readAloudShortcut, steps: ['homeSelect', 'homeListen'] as Item['steps'],
    }] : []),
    { id: 'again', under: 'homeMore', icon: ClipboardPaste, chip: PURPLE, title: 'pasteLastLabel', desc: 'homeAgain', keys: s.prefs.pasteLastShortcut, steps: ['homePlace', 'homePastedThere'] },
  ];
  const [picked, setPicked] = useState<Feature>('dictate');
  const [again, setAgain] = useState(0); // the same one picked once more: play it again
  const item = items.find((i) => i.id === picked) ?? items[0];
  const hint = useShortcutHint(item.keys);
  const [step, setStep] = useState(0); // where the picture is
  const [before, ...after] = item.steps;
  const steps = [...(before ? [t(before)] : []), ...(item.page ? [] : [item.keys ? hint.caption : t('homeNoKeys')]), ...after.map((k) => t(k))];
  const headings = [...new Set(items.map((i) => i.under))];
  const trial = useTryIt(item.id, item.keys, s.voiceAutoStop ? 'pause' : 'again');
  // The subtitles are a window of their own, over whatever plays.
  const [subtitled, setSubtitled] = useState(false);
  useEffect(() => {
    void invoke<boolean>('subtitles_are_open').then(setSubtitled).catch(() => { /* a browser preview */ });
    const un = listen<boolean>('subtitles-open', (e) => setSubtitled(e.payload));
    return () => { void un.then((f) => f()); };
  }, []);

  return (
    <>
      <Section>
        <div className="grid min-h-[262px] grid-cols-[minmax(0,1.42fr)_minmax(0,1fr)] overflow-hidden rounded-group border border-line bg-group">
          {trial.view ?? <FeatureDemo key={`${item.id}${again}`} feature={item.id} shortcut={item.keys} ending={endingOf(item.keys)} onStep={setStep} big={s.prefs.popupSize === 'big'} position={isLinux() && s.voicePopupPosition === 'notch' ? 'top' : s.voicePopupPosition} />}
          <div key={item.id} className="vt-swap flex flex-col px-5 py-[18px]">
            <h2 className="text-[17px] font-semibold leading-[1.25] tracking-[-0.01em] text-ink text-balance">{t(item.title)}</h2>
            <p className="mt-1.5 text-[13px] leading-[1.5] text-ink-2 text-pretty">{t(item.desc)}</p>
            {!item.off && (
              <ol className="mt-3.5 space-y-2">
                {steps.map((words, i) => (
                  <li key={i} className="flex gap-2.5 text-[12.5px] leading-[18px] text-ink">
                    <span className={`grid h-[18px] w-[18px] shrink-0 place-items-center rounded-full text-[11px] font-semibold tabular-nums transition-colors duration-200 ${!trial.view && step === i + 1 ? 'bg-accent text-accent-on' : 'bg-group-2 text-ink-2'}`}>{i + 1}</span>
                    <span className="min-w-0 text-pretty">{words}</span>
                  </li>
                ))}
              </ol>
            )}
            <div className="mt-auto pt-4">
              {item.off ? (
                <button type="button" onClick={item.turnOn} className={btnPrimary}>{t('homeTurnOn')}</button>
              ) : (
                <div className="flex flex-wrap items-center gap-x-3.5 gap-y-2">
                  {item.page
                    ? <button type="button" onClick={item.page.open} className={btnPrimary}>{t('filesOpen')}</button>
                    : item.id === 'subtitles'
                      ? <button type="button" onClick={() => void invoke('subtitles_toggle').catch(() => {})} className={btnPrimary}>{t(subtitled ? 'tryOff' : 'tryIt')}</button>
                      : trial.button}
                  {!item.page && <button type="button" onClick={onShortcuts} className={btnLink}>{t('homeChangeKeys')}</button>}
                </div>
              )}
            </div>
          </div>
        </div>
      </Section>

      <Section>
        {/* One kind per row, read from left to right. */}
        <div role="radiogroup" aria-label={t('homeAll')} className="flex flex-col gap-px overflow-hidden rounded-group border border-line bg-line">
          {headings.map((under) => {
            const row = items.filter((i) => i.under === under);
            return (
              <div key={under} className="grid grid-cols-3 gap-px min-[960px]:grid-cols-[104px_repeat(3,minmax(0,1fr))]">
                <div className="col-span-3 flex items-center bg-group px-3.5 pb-0.5 pt-2.5 text-[13px] font-semibold leading-tight text-ink min-[960px]:col-span-1 min-[960px]:py-2.5">{t(under)}</div>
                {row.map((i) => {
                  const on = i.id === item.id;
                  return (
                    <button
                      key={i.id}
                      type="button"
                      role="radio"
                      aria-checked={on}
                      onClick={() => { trial.close(); setPicked(i.id); setAgain((n) => n + 1); }}
                      className={`flex min-h-[64px] items-center gap-2.5 px-3 py-2.5 text-left outline-offset-[-2px] transition-colors duration-150 ${on ? 'bg-accent-soft' : 'bg-group hover:bg-group-2'}`}
                    >
                      <span className={`grid h-[28px] w-[28px] shrink-0 place-items-center rounded-[7px] ${i.chip} ${on ? '!bg-group' : ''}`}><i.icon size={16} strokeWidth={2} /></span>
                      <span className="flex min-w-0 flex-1 flex-col gap-1">
                        <span className="text-[13px] font-medium leading-[1.3] text-ink text-pretty">{t(i.title)}</span>
                        <span className="flex h-[20px] items-center">{i.off ? <Badge>{t('off')}</Badge> : i.page ? <span className="text-[12px] text-ink-2">{t('homeOnPage').replace('{page}', t(i.page.name))}</span> : <Keys shortcut={i.keys} />}</span>
                      </span>
                    </button>
                  );
                })}
                {row.length < 3 && <div className="bg-group" style={{ gridColumn: `span ${3 - row.length}` }} />}
              </div>
            );
          })}
        </div>
      </Section>

      <Section title={t('homeLanguages')} footnote={s.voiceEnabled ? t('homeLanguagesNote') : undefined}>
        <Group><LanguageLines /></Group>
      </Section>
    </>
  );
}
