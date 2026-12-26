import { useState, type ReactNode } from 'react';
import {
  AlertTriangle, Captions, Check, ChevronDown, ClipboardPaste, Copy, Languages, Mic, PenLine, PictureInPicture2, RotateCcw, ScanText, Speech, SpellCheck, Volume2,
  type LucideIcon,
} from 'lucide-react';
import { useAppStore } from '@/stores/appStore';
import { useI18n, type TranslationKey } from '@/i18n';
import { useSubtitlesWork } from '@/services/subtitleSupport';
import { isMac, languageName, readsAloud, readsPictures } from '@/utils/helpers';
import { KeyPicture, useShortcutHint } from './KeyboardHint';
import { Section, Group, Keys, btnLink, btnSecondary } from './settings/ui';

interface Props {
  /** What macOS has to allow, each with the way to its switch. `ok` is null while not known. */
  permissions: { name: string; ok: boolean | null; open: () => void }[];
  /** Jump to another Settings tab. */
  onOpenTab: (tab: 'home' | 'shortcuts' | 'about' | 'voice') => void;
  /** Open the first-run practice again. */
  onPractise: () => void;
}

interface Item { id: string; icon: LucideIcon; tint: string; title: TranslationKey; desc: TranslationKey; keys: string }
interface Question { id: string; ask: TranslationKey; answer: ReactNode }

// The same colours as on the first page: voice, text, screen, the rest.
const [PINK, GREEN, BLUE, PURPLE] = ['text-tile-pink', 'text-tile-green', 'text-tile-blue', 'text-tile-purple'];

/** One of the first steps: done, waiting for something, or still to be tried. */
function Step({ n, state, title, says, children }: { n: number; state: 'done' | 'warn' | 'todo'; title: string; says: string; children: ReactNode }) {
  return (
    <div className="flex min-w-0 flex-col gap-2.5 bg-group px-4 py-3.5">
      <div className="flex items-center gap-2">
        <span className={`grid h-[22px] w-[22px] shrink-0 place-items-center rounded-full text-[12px] font-medium ${
          state === 'done' ? 'bg-accent text-accent-on' : state === 'warn' ? 'bg-warn-soft text-warn' : 'border border-line-strong text-ink-2'}`}
        >
          {state === 'done' ? <Check size={13} strokeWidth={2.5} /> : state === 'warn' ? <AlertTriangle size={12} /> : n}
        </span>
        <span className="text-[13px] font-semibold text-ink">{title}</span>
      </div>
      <p className="flex-1 text-pretty text-[12.5px] leading-[1.45] text-ink-2">{says}</p>
      <div>{children}</div>
    </div>
  );
}

/**
 * The guide. Everything the app can do stands on the first page already, so here is only what does not: three
 * steps to begin with, which keys to press, and answers to the questions people have. One thing at a time
 * is open; it used to be a page of paragraphs that nobody read to the end.
 */
export default function TutorialTab({ permissions, onOpenTab, onPractise }: Props) {
  const { t } = useI18n();
  const subtitles = useSubtitlesWork();
  const s = useAppStore();
  const MOD = isMac() ? '⌘' : 'Ctrl';
  const missing = permissions.filter((p) => p.ok === false);

  const items: Item[] = [
    ...(s.voiceEnabled ? [
      { id: 'dictate', icon: Mic, tint: PINK, title: 'voiceOriginalLabel', desc: 'homeDictate', keys: s.voiceOriginalShortcut },
      { id: 'speak', icon: Speech, tint: PINK, title: 'voiceTranslateLabel', desc: 'homeSpeak', keys: s.voiceShortcut },
      { id: 'edit', icon: PenLine, tint: PINK, title: 'voiceEditLabel', desc: 'homeEdit', keys: s.prefs.voiceEditShortcut },
    ] as Item[] : []),
    { id: 'translate', icon: Languages, tint: GREEN, title: 'translateReplace', desc: 'homeTranslate', keys: s.shortcut },
    { id: 'popup', icon: PictureInPicture2, tint: GREEN, title: 'translatePopup', desc: 'homePopup', keys: s.popupShortcut },
    { id: 'improve', icon: SpellCheck, tint: GREEN, title: 'enhanceMode', desc: 'homeImprove', keys: s.enhanceShortcut },
    ...(subtitles ? [{ id: 'subtitles', icon: Captions, tint: BLUE, title: 'subtitlesLabel', desc: 'subtitlesDesc', keys: s.prefs.subtitlesShortcut }] as Item[] : []),
    ...(readsPictures() && s.prefs.screenshotEnabled ? [{ id: 'screenshot', icon: ScanText, tint: BLUE, title: 'screenshotTranslate', desc: 'screenshotTranslateDesc', keys: s.prefs.screenshotShortcut }] as Item[] : []),
    ...(readsPictures() ? [{ id: 'screenText', icon: Copy, tint: BLUE, title: 'screenTextLabel', desc: 'screenTextDesc', keys: s.prefs.screenTextShortcut }] as Item[] : []),
    ...(readsAloud() ? [{ id: 'readAloud', icon: Volume2, tint: PURPLE, title: 'readAloudLabel', desc: 'readAloudDesc', keys: s.prefs.readAloudShortcut }] as Item[] : []),
    { id: 'again', icon: ClipboardPaste, tint: PURPLE, title: 'pasteLastLabel', desc: 'homeAgain', keys: s.prefs.pasteLastShortcut },
  ];
  const [picked, setPicked] = useState('');
  const [again, setAgain] = useState(0);
  const item = items.find((i) => i.id === picked) ?? items[0];
  const hint = useShortcutHint(item.keys);
  const ids = hint.steps.map((k) => k.id);

  const recording: [keys: string[], does: TranslationKey][] = [
    [['↵'], 'tutKeyPaste'],
    [['esc'], 'tutKeyCancel'],
    ...(s.voiceLiveMode ? [[['⌫'], 'tutKeyDeleteWord'], [[MOD, '⌫'], 'tutKeyClear'], [[MOD, 'Z'], 'tutKeyUndo']] as [string[], TranslationKey][] : []),
  ];
  const go = (tab: Parameters<Props['onOpenTab']>[0], name: TranslationKey) => (
    <button type="button" onClick={() => onOpenTab(tab)} className={`${btnSecondary} mt-2.5`}>{t(name)}</button>
  );
  const questions: Question[] = [
    ...(s.voiceEnabled ? [{
      id: 'keys', ask: 'askRecordingKeys', answer: (
        <>
          <ul className="grid gap-x-6 gap-y-2 min-[720px]:grid-cols-2">
            {recording.map(([keys, does]) => <li key={does} className="flex items-center gap-3"><Keys keys={keys} className="w-[58px]" /><span className="text-ink">{t(does)}</span></li>)}
          </ul>
          <p className="mt-2.5">{t(s.voiceHoldToTalk ? 'voiceHoldHint' : 'voiceTapHint')} {t('tutRecordingNote')}</p>
        </>
      ),
    }] as Question[] : []),
    { id: 'closed', ask: 'askClosed', answer: t('answerClosed') },
    { id: 'popup', ask: 'askPopup', answer: t('answerPopup') },
    { id: 'free', ask: 'askFree', answer: t('answerFree') },
    { id: 'mouse', ask: 'askMouse', answer: <>{t('answerMouse')}<br />{go('shortcuts', 'askOpenShortcuts')}</> },
    ...(s.voiceEnabled ? [{ id: 'mic', ask: 'askMic', answer: <>{t('answerMic')}<br />{go('voice', 'askOpenMic')}</> }] as Question[] : []),
    { id: 'broken', ask: 'askBroken', answer: <>{t('tutHelpDiag')}<br />{go('about', 'askReport')}</> },
  ];
  const [open, setOpen] = useState('');

  return (
    <div className="space-y-6">
      <Section title={t('tutSetupTitle')}>
        <div className={`grid gap-px overflow-hidden rounded-group border border-line bg-line ${isMac() ? 'min-[700px]:grid-cols-3' : 'min-[620px]:grid-cols-2'}`}>
          {isMac() && (
            <Step n={1} state={missing.length ? 'warn' : 'done'} title={t('stepAllow')} says={missing.length ? t('stepAllowMissing').replace('{names}', missing.map((p) => p.name).join(', ')) : t('stepAllowDone')}>
              {missing.length > 0 && <button type="button" onClick={missing[0].open} className={btnSecondary}>{t('screenshotAllow')}</button>}
            </Step>
          )}
          <Step n={isMac() ? 2 : 1} state="done" title={t('stepLanguage')} says={t('stepLanguageNow').replace('{language}', languageName(s.targetLang, s.uiLanguage))}>
            <button type="button" onClick={() => onOpenTab('home')} className={btnSecondary}>{t('tutChange')}</button>
          </Step>
          <Step n={isMac() ? 3 : 2} state="todo" title={t('stepTry')} says={t('stepTrySays')}>
            <button type="button" onClick={onPractise} className={btnSecondary}>{t('tutPractise')}</button>
          </Step>
        </div>
      </Section>

      <Section title={t('tutKeysTitle')}>
        <div className="grid grid-cols-[minmax(0,216px)_minmax(0,1fr)] overflow-hidden rounded-group border border-line bg-group">
          <div role="radiogroup" aria-label={t('tutKeysTitle')} className="border-r border-line p-1.5">
            {items.map((i) => (
              <button
                key={i.id}
                type="button"
                role="radio"
                aria-checked={i === item}
                onClick={() => { setPicked(i.id); setAgain((n) => n + 1); }}
                className={`flex h-[31px] w-full items-center gap-2.5 rounded-[7px] px-2 text-left text-[12.5px] transition-colors ${i === item ? 'bg-accent-soft font-medium text-ink' : 'text-ink-2 hover:bg-group-2 hover:text-ink'}`}
              >
                <i.icon size={15} className={`shrink-0 ${i.tint}`} />
                <span className="min-w-0 truncate">{t(i.title)}</span>
              </button>
            ))}
          </div>
          <div key={item.id} className="vt-swap flex min-w-0 flex-col px-5 py-4">
            <h3 className="text-[15px] font-semibold leading-tight text-ink">{t(item.title)}</h3>
            <p className="mt-1 text-pretty text-[12.5px] leading-[1.45] text-ink-2">{t(item.desc)}</p>
            <div className="grid flex-1 place-items-center py-3.5">
              {item.keys && !hint.unknown && <KeyPicture ids={ids} times={hint.times} again={again} className={`max-w-[440px] ${ids.every((k) => /^m\d/.test(k)) ? 'max-h-[130px]' : ''}`} />}
            </div>
            <div className="flex items-center gap-3 text-[12.5px] text-ink">
              <span className="min-w-0 flex-1 text-pretty" aria-live="polite">{item.keys ? hint.caption : t('homeNoKeys')}</span>
              {item.keys && <button type="button" onClick={() => setAgain((n) => n + 1)} title={t('kbReplay')} aria-label={t('kbReplay')} className="shrink-0 text-ink-3 transition-colors hover:text-ink"><RotateCcw size={13} /></button>}
              <button type="button" onClick={() => onOpenTab('shortcuts')} className={`${btnLink} shrink-0`}>{t('homeChangeKeys')}</button>
            </div>
          </div>
        </div>
      </Section>

      <Section title={t('askTitle')}>
        <Group>
          {questions.map((q) => {
            const on = open === q.id;
            return (
              <div key={q.id}>
                <button type="button" aria-expanded={on} onClick={() => setOpen(on ? '' : q.id)} className="flex min-h-[42px] w-full items-center gap-3 px-3.5 py-2 text-left text-[13px] text-ink transition-colors hover:bg-group-2">
                  <span className={`min-w-0 flex-1 ${on ? 'font-medium' : ''}`}>{t(q.ask)}</span>
                  <ChevronDown size={15} className={`shrink-0 text-ink-3 transition-transform duration-200 ${on ? 'rotate-180' : ''}`} />
                </button>
                {on && <div className="vt-swap max-w-[60ch] text-pretty px-3.5 pb-5 pt-0.5 text-[12.5px] leading-[1.5] text-ink-2">{q.answer}</div>}
              </div>
            );
          })}
        </Group>
      </Section>
    </div>
  );
}
