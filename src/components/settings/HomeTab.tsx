import { useState } from 'react';
import { ClipboardPaste, Languages, Mic, PenLine, ScanText, Sparkles, type LucideIcon } from 'lucide-react';
import { useI18n, type TranslationKey } from '@/i18n';
import { useAppStore } from '@/stores/appStore';
import { isLinux, readsPictures } from '@/utils/helpers';
import { isSingleModifierTap } from '@/utils/mouseShortcut';
import { useShortcutHint } from '@/components/KeyboardHint';
import { LanguageLines } from './Languages';
import FeatureDemo, { type Ending, type Feature } from './FeatureDemo';
import { Badge, Group, Keys, Section, btnLink, btnPrimary, btnSecondary } from './ui';

interface Item {
  id: Feature;
  icon: LucideIcon;
  chip: string;
  title: TranslationKey;
  desc: TranslationKey;
  keys: string;
  /** Before and after the keys; without one before, the keys are the first step. */
  steps: [before: TranslationKey | null, ...after: TranslationKey[]];
  /** Switched off in the settings; `turnOn` switches it on. */
  off?: boolean;
  turnOn?: () => void;
}

const ORANGE = 'bg-tile-orange/[0.16] text-tile-orange';
const GREEN = 'bg-tile-green/[0.14] text-tile-green';
const BLUE = 'bg-tile-blue/[0.14] text-tile-blue';

/**
 * The first page: what the app can do, each with the user's own keys, shown on a small screen.
 * Most people skip a first-run guide, so nothing here has to be known beforehand.
 */
export default function HomeTab({ onShortcuts, onPractise, onScreenshots }: {
  onShortcuts: () => void;
  onPractise: () => void;
  onScreenshots: (on: boolean) => void;
}) {
  const { t } = useI18n();
  const s = useAppStore();
  // How a recording ends depends on the Voice tab, and one lone key cannot be held.
  const endingOf = (keys: string): Ending => (s.voiceHoldToTalk && !isSingleModifierTap(keys) ? 'release' : s.voiceAutoStop ? 'pause' : 'again');
  const SPEAK: Record<Ending, TranslationKey[]> = {
    again: ['homeSpeakNow', 'homeEndAgain'], release: ['homeSpeakHolding', 'homeEndRelease'], pause: ['homeSpeakNow', 'homeEndPause'],
  };
  const SAY_CHANGE: Record<Ending, TranslationKey> = { again: 'homeChangeAgain', release: 'homeChangeRelease', pause: 'homeChangePause' };
  const voice = { off: !s.voiceEnabled, turnOn: () => s.setVoiceEnabled(true) };
  // A column of voice, one of selected text, one of the rest.
  const items: Item[] = [
    { id: 'dictate', icon: Mic, chip: ORANGE, title: 'voiceOriginalLabel', desc: 'homeDictate', keys: s.voiceOriginalShortcut, steps: [null, ...SPEAK[endingOf(s.voiceOriginalShortcut)]], ...voice },
    { id: 'speak', icon: Mic, chip: ORANGE, title: 'voiceTranslateLabel', desc: 'homeSpeak', keys: s.voiceShortcut, steps: [null, ...SPEAK[endingOf(s.voiceShortcut)]], ...voice },
    { id: 'edit', icon: PenLine, chip: ORANGE, title: 'voiceEditLabel', desc: 'homeEdit', keys: s.prefs.voiceEditShortcut, steps: ['homeSelect', SAY_CHANGE[endingOf(s.prefs.voiceEditShortcut)]], ...voice },
    { id: 'translate', icon: Languages, chip: GREEN, title: 'translateReplace', desc: 'homeTranslate', keys: s.shortcut, steps: ['homeSelect', 'homeReplaced'] },
    { id: 'popup', icon: Languages, chip: GREEN, title: 'translatePopup', desc: 'homePopup', keys: s.popupShortcut, steps: ['homeSelect', 'homeInWindow'] },
    { id: 'improve', icon: Sparkles, chip: GREEN, title: 'enhanceMode', desc: 'homeImprove', keys: s.enhanceShortcut, steps: ['homeSelect', 'homeTidied'] },
    ...(readsPictures() ? [{
      id: 'screenshot' as const, icon: ScanText, chip: BLUE, title: 'screenshotTranslate' as const, desc: 'screenshotTranslateDesc' as const,
      keys: s.prefs.screenshotShortcut, steps: [null, 'homeDrag', 'homeInWindow'] as Item['steps'], off: !s.prefs.screenshotEnabled, turnOn: () => onScreenshots(true),
    }] : []),
    { id: 'again', icon: ClipboardPaste, chip: BLUE, title: 'pasteLastLabel', desc: 'homeAgain', keys: s.prefs.pasteLastShortcut, steps: ['homePlace', 'homePastedThere'] },
  ];
  const [picked, setPicked] = useState<Feature>('dictate');
  const [again, setAgain] = useState(0); // the same one picked once more: play it again
  const item = items.find((i) => i.id === picked) ?? items[0];
  const hint = useShortcutHint(item.keys);
  const [step, setStep] = useState(0); // where the picture is
  const [before, ...after] = item.steps;
  const steps = [...(before ? [t(before)] : []), item.keys ? hint.caption : t('homeNoKeys'), ...after.map((k) => t(k))];

  return (
    <>
      <Section>
        <div className="grid min-h-[262px] grid-cols-[minmax(0,1.42fr)_minmax(0,1fr)] overflow-hidden rounded-group border border-line bg-group">
          <FeatureDemo key={`${item.id}${again}`} feature={item.id} shortcut={item.keys} ending={endingOf(item.keys)} onStep={setStep} big={s.prefs.voicePopupSize === 'big'} position={isLinux() && s.voicePopupPosition === 'notch' ? 'top' : s.voicePopupPosition} />
          <div key={item.id} className="vt-swap flex flex-col px-5 py-[18px]">
            <h2 className="text-[17px] font-semibold leading-[1.25] tracking-[-0.01em] text-ink text-balance">{t(item.title)}</h2>
            <p className="mt-1.5 text-[13px] leading-[1.5] text-ink-2 text-pretty">{t(item.desc)}</p>
            {!item.off && (
              <ol className="mt-3.5 space-y-2">
                {steps.map((words, i) => (
                  <li key={i} className="flex gap-2.5 text-[12.5px] leading-[18px] text-ink">
                    <span className={`grid h-[18px] w-[18px] shrink-0 place-items-center rounded-full text-[11px] font-semibold tabular-nums transition-colors duration-200 ${step === i + 1 ? 'bg-accent text-accent-on' : 'bg-group-2 text-ink-2'}`}>{i + 1}</span>
                    <span className="min-w-0 text-pretty">{words}</span>
                  </li>
                ))}
              </ol>
            )}
            <div className="mt-auto pt-4">
              {item.off ? (
                <button type="button" onClick={item.turnOn} className={btnPrimary}>{t('homeTurnOn')}</button>
              ) : (
                <>
                  <div className="flex flex-wrap items-center gap-x-3.5 gap-y-2">
                    {item.id === 'translate' && <button type="button" onClick={onPractise} className={btnSecondary}>{t('tutPractise')}</button>}
                    <button type="button" onClick={onShortcuts} className={btnLink}>{t('homeChangeKeys')}</button>
                  </div>
                </>
              )}
            </div>
          </div>
        </div>
      </Section>

      <Section>
        <div aria-hidden="true" className="mb-2 grid auto-cols-fr grid-flow-col px-[3px] text-[13px] font-semibold leading-tight text-ink">
          <span>{t('homeByVoice')}</span><span>{t('homeSelected')}</span><span>{t('homeMore')}</span>
        </div>
        <div role="radiogroup" aria-label={t('homeAll')} className="grid auto-cols-fr grid-flow-col grid-rows-3 gap-px overflow-hidden rounded-group border border-line bg-line">
          {items.map((i) => {
            const on = i.id === item.id;
            return (
              <button
                key={i.id}
                type="button"
                role="radio"
                aria-checked={on}
                onClick={() => { setPicked(i.id); setAgain((n) => n + 1); }}
                className={`flex min-h-[62px] items-center gap-2.5 px-3 py-2 text-left outline-offset-[-2px] transition-colors duration-150 ${on ? 'bg-accent-soft' : 'bg-group hover:bg-group-2'}`}
              >
                <span className={`grid h-[30px] w-[30px] shrink-0 place-items-center rounded-[8px] ${i.chip} ${on ? '!bg-group' : ''}`}><i.icon size={16} strokeWidth={2} /></span>
                <span className="min-w-0 flex-1">
                  <span className="block text-[13px] font-medium leading-[1.3] text-ink">{t(i.title)}</span>
                  <span className="mt-1 flex h-[20px] items-center">{i.off ? <Badge>{t('off')}</Badge> : <Keys shortcut={i.keys} />}</span>
                </span>
              </button>
            );
          })}
          {/* A column with fewer features keeps its empty places part of the table. */}
          {items.length % 3 > 0 && Array.from({ length: 3 - (items.length % 3) }, (_, n) => <span key={n} aria-hidden="true" className="bg-group" />)}
        </div>
      </Section>

      <Section title={t('homeLanguages')} footnote={s.voiceEnabled ? t('homeLanguagesNote') : undefined}>
        <Group><LanguageLines /></Group>
      </Section>
    </>
  );
}
