import { Check, AlertTriangle } from 'lucide-react';
import ShortcutGuide from './KeyboardHint';
import { useAppStore } from '@/stores/appStore';
import { useI18n } from '@/i18n';
import { useSubtitlesWork } from '@/services/subtitleSupport';
import { isMac, languageName, readsAloud, readsPictures } from '@/utils/helpers';
import { Section, Group, Row, Badge, Keys, btnLink, btnSecondary } from './settings/ui';

interface Props {
  /** What macOS has to allow, each with the way to its switch. `ok` is null while not known. */
  permissions: { name: string; ok: boolean | null; open: () => void }[];
  /** Jump to another Settings tab. */
  onOpenTab: (tab: 'home' | 'shortcuts' | 'about') => void;
  /** Open the first-run practice again. */
  onPractise: () => void;
}

/** Step marker: a filled check once done, a warning while it needs action, else the step number. */
function StepMark({ state, n }: { state: 'done' | 'warn' | 'todo'; n: number }) {
  if (state === 'done') {
    return <span className="w-6 h-6 rounded-full bg-accent text-accent-on grid place-items-center shrink-0"><Check size={14} strokeWidth={2.5} /></span>;
  }
  if (state === 'warn') {
    return <span className="w-6 h-6 rounded-full bg-warn-soft text-warn grid place-items-center shrink-0"><AlertTriangle size={13} /></span>;
  }
  return <span className="w-6 h-6 rounded-full border border-line-strong text-ink-2 text-[12px] font-medium grid place-items-center shrink-0">{n}</span>;
}

/**
 * Tutorial: what to do first, the user's ACTUAL shortcuts (read live from settings, so it never
 * shows a default the user has changed), the keys that work while recording, and where to go
 * when something breaks. Two columns, like the design: getting started | your shortcuts.
 */
export default function TutorialTab({ permissions, onOpenTab, onPractise }: Props) {
  const { t } = useI18n();
  const subtitles = useSubtitlesWork();
  const s = useAppStore();
  const MOD = isMac() ? '⌘' : 'Ctrl';
  const targetName = languageName(s.targetLang, s.uiLanguage);

  const shortcuts: { title: string; desc: string; keys: string }[] = [
    { title: t('translateReplace'), desc: t('translateReplaceDesc'), keys: s.shortcut },
    { title: t('translatePopup'), desc: t('translatePopupDesc'), keys: s.popupShortcut },
  ];
  if (s.voiceEnabled) {
    shortcuts.push(
      { title: t('voiceTranslateLabel'), desc: t('voiceTranslateRowDesc'), keys: s.voiceShortcut },
      { title: t('voiceOriginalLabel'), desc: t('voiceOriginalRowDesc'), keys: s.voiceOriginalShortcut },
      { title: t('voiceEditLabel'), desc: t('voiceEditRowDesc'), keys: s.prefs.voiceEditShortcut },
    );
  }
  shortcuts.push({ title: t('pasteLastLabel'), desc: t('pasteLastDesc'), keys: s.prefs.pasteLastShortcut });
  if (readsAloud()) shortcuts.push({ title: t('readAloudLabel'), desc: t('readAloudDesc'), keys: s.prefs.readAloudShortcut });
  if (subtitles) shortcuts.push({ title: t('subtitlesLabel'), desc: t('subtitlesDesc'), keys: s.prefs.subtitlesShortcut });
  if (readsPictures() && s.prefs.screenshotEnabled) {
    shortcuts.push({ title: t('screenshotTranslate'), desc: t('screenshotTranslateDesc'), keys: s.prefs.screenshotShortcut });
  }
  if (readsPictures()) shortcuts.push({ title: t('screenTextLabel'), desc: t('screenTextDesc'), keys: s.prefs.screenTextShortcut });

  const missing = permissions.some((p) => p.ok === false);

  const recKeys: { keys: string[]; label: string; live?: boolean }[] = [
    { keys: ['↵'], label: t('tutKeyPaste') },
    { keys: ['esc'], label: t('tutKeyCancel') },
    ...(s.voiceLiveMode ? [
      { keys: ['⌫'], label: t('tutKeyDeleteWord'), live: true },
      { keys: [MOD, '⌫'], label: t('tutKeyClear'), live: true },
      { keys: [MOD, 'Z'], label: t('tutKeyUndo'), live: true },
    ] : []),
  ];

  const tip = (b: string, d: string) => (
    <li><span className="text-ink font-medium">{b}</span> {d}</li>
  );

  return (
    <div className="grid grid-cols-1 min-[860px]:grid-cols-2 gap-6 items-start">
      <div className="space-y-6 min-w-0">
        {/* 1. Get started: three steps, the first one live-checked */}
        <Section title={t('tutSetupTitle')}>
          <Group>
            {isMac() && (
              <div className="flex items-start gap-3 px-3.5 py-3">
                <StepMark state={missing ? 'warn' : 'done'} n={1} />
                <div className="flex-1 min-w-0">
                  <div className={`text-[13px] leading-[1.45] ${missing ? 'text-ink' : 'text-ink-2'}`}>{t('tutStepPerms')}</div>
                  <ul className="mt-1.5 space-y-1">
                    {permissions.map((p) => (
                      <li key={p.name} className="flex items-center gap-2 text-[12px]">
                        {p.ok === false
                          ? <AlertTriangle size={13} className="shrink-0 text-warn" aria-label={t('permMissing')} />
                          : <Check size={13} strokeWidth={2.5} className={`shrink-0 ${p.ok ? 'text-accent-ink' : 'text-ink-3'}`} aria-label={p.ok ? t('permGranted') : undefined} />}
                        <span className="min-w-0 truncate text-ink">{p.name}</span>
                        <button onClick={p.open} className={`${btnLink} ml-auto shrink-0`}>{t(p.ok === false ? 'screenshotAllow' : 'tutOpen')}</button>
                      </li>
                    ))}
                  </ul>
                </div>
              </div>
            )}
            <div className="flex items-start gap-3 px-3.5 py-3">
              <StepMark state="done" n={2} />
              <div className="flex-1 min-w-0">
                <div className="text-[13px] leading-[1.45] text-ink-2">{t('tutStepLang')}</div>
                <div className="flex items-center gap-2 mt-1.5 text-[12px] text-ink-2">
                  {t('tutStepLangNow')} <Badge tone="accent" size="md">{targetName}</Badge>
                  <button onClick={() => onOpenTab('home')} className={`${btnLink} ml-1`}>{t('tutChange')}</button>
                </div>
              </div>
            </div>
            <div className="flex items-start gap-3 px-3.5 py-3">
              <StepMark state="todo" n={isMac() ? 3 : 2} />
              <div className="flex-1 min-w-0">
                <div className="text-[13px] leading-[1.45] text-ink">{t('tutStepUse')}</div>
                <button onClick={onPractise} className={`${btnSecondary} mt-2`}>{t('tutPractise')}</button>
              </div>
            </div>
          </Group>
        </Section>

        {/* 2. Keys while recording (voice only) */}
        {s.voiceEnabled && (
          <Section title={t('tutRecordingTitle')} footnote={`${t(s.voiceHoldToTalk ? 'voiceHoldHint' : 'voiceTapHint')} ${t('tutRecordingNote')}`}>
            <Group>
              {recKeys.map((k) => (
                <div key={k.label} className="flex items-center gap-3 px-3.5 h-[40px]">
                  <Keys keys={k.keys} className="w-[64px]" />
                  <span className="flex-1 text-[13px] text-ink">{k.label}</span>
                  {k.live && <Badge>{t('tutLiveOnly')}</Badge>}
                </div>
              ))}
            </Group>
          </Section>
        )}

        {/* 3. Good to know */}
        <Section title={t('tutTipsTitle')}>
          <ul className="space-y-1.5 text-[12px] leading-[1.5] text-ink-2 px-px">
            {tip(t('tipAlwaysRunning'), t('tipAlwaysRunningDesc'))}
            <li>
              <span className="text-ink font-medium">{t('tipBuiltinFree')}</span> {t('tipBuiltinFreeDesc')}{' '}
              <span className="text-ink font-medium">{t('tipOwnApiKey')}</span> {t('tipOwnApiKeyDesc')}
            </li>
            {tip(t('tipMessagingApps'), t('tipMessagingAppsDesc'))}
            {tip(t('tutTipMouse'), t('tutTipMouseDesc'))}
          </ul>
        </Section>
      </div>

      <div className="space-y-6 min-w-0">
        {/* 4. The user's own shortcuts */}
        <Section title={
          <span className="flex items-center justify-between">
            {t('tutShortcutsTitle')}
            <button onClick={() => onOpenTab('shortcuts')} className={`${btnLink} text-[12.5px]`}>{t('tutChange')}</button>
          </span>
        }>
          <ShortcutGuide items={shortcuts} />
        </Section>

        {/* 5. Help */}
        <Section title={t('tutHelpTitle')}>
          <Group>
            <Row
              title={<span className="font-medium">{t('reportProblem')}</span>}
              desc={t('tutHelpDiag')}
              aside={<button onClick={() => onOpenTab('about')} className={btnSecondary}>{t('tutOpen')}</button>}
            />
            {s.voiceEnabled && <Row title={<span className="font-medium">{t('tutHelpMicTitle')}</span>} desc={t('tutHelpMic')} />}
          </Group>
        </Section>
      </div>
    </div>
  );
}
