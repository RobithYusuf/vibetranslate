import { useEffect, useState, type ReactNode } from 'react';
import { ArrowRight, Play, Square } from 'lucide-react';
import { invoke } from '@tauri-apps/api/core';
import { emit, listen } from '@tauri-apps/api/event';
import { useI18n } from '@/i18n';
import Select from '@/components/Select';
import { SIZES, SUBTITLES_CHANGED, changed, intoLanguage, readSubtitlePrefs, saveSubtitlePrefs, type SubtitleLook, type SubtitlePrefs, type SubtitleSize, type SubtitleVoice } from '@/services/subtitlePrefs';
import { isMac, languageName } from '@/utils/helpers';
import { SPOKEN, canSay, type Spoken } from '@/utils/spokenLanguages';
import { Group, Keys, Row, Section, Segmented, btnPrimary, btnSecondary } from './ui';

type Shows = 'translation' | 'both' | 'said';
const BEHIND: Record<SubtitleLook, string> = { lines: 'vt-over-film', box: '', bare: 'vt-shadowed' };

/** Settings › Subtitles, first half: what the computer plays (a film, a meeting). The same choices as in the window
 *  of the subtitles itself (SubtitleOverlay.tsx), where somebody looks for them who has not opened it yet. */
export default function SubtitlesTab({ keys }: { keys: string }) {
  const { t, language } = useI18n();
  const [prefs, setPrefs] = useState<SubtitlePrefs>(readSubtitlePrefs);
  const [open, setOpen] = useState(false);
  const [canSpeak, setCanSpeak] = useState(false);

  useEffect(() => {
    void invoke<boolean>('subtitles_are_open').then(setOpen).catch(() => {});
    void invoke<boolean>('subtitles_can_speak').then(setCanSpeak).catch(() => {});
    const offs = [listen<boolean>('subtitles-open', (e) => setOpen(e.payload)), listen(SUBTITLES_CHANGED, () => setPrefs(readSubtitlePrefs()))];
    return () => { for (const off of offs) void off.then((f) => f()); };
  }, []);

  const change = (next: Partial<SubtitlePrefs>) => {
    // Read again: the window may have been dragged since.
    const now = changed(readSubtitlePrefs(), next);
    setPrefs(now);
    saveSubtitlePrefs(now);
    void emit(SUBTITLES_CHANGED);
  };

  const { from, translate } = prefs, to = intoLanguage(from, prefs.to, language);
  const shows: Shows = !translate ? 'said' : prefs.original ? 'both' : 'translation';
  const languages = SPOKEN.map((l) => ({ value: l as string, label: languageName(l, language) }));
  const pick = (label: string, value: Spoken, choose: (l: Spoken) => void, but?: Spoken) => (
    <Select ariaLabel={label} value={value} onChange={(v) => choose(v as Spoken)} options={languages.filter((l) => l.value !== but)} className="w-[150px]" maxHeight={260} minWidth={140} searchable />
  );
  const px = SIZES[prefs.size].px, both = shows === 'both';
  const sample = (text: string): ReactNode => <span className={BEHIND[prefs.look]}>{text}</span>;
  return (
    <>
      <Section>
        <Group>
          <div className="vt-subtitle-font relative flex h-[168px] flex-col items-center justify-end overflow-hidden rounded-t-group bg-[#1d3a3a] pb-5 text-center font-medium text-white [background-image:linear-gradient(180deg,#e0a878_0%,#7f9a92_38%,#2c5250_58%,#10282b_100%)]" aria-hidden="true">
            <span className="absolute left-2.5 top-2.5 rounded-control bg-accent-soft px-2.5 py-1 font-sans text-[12.5px] leading-[1.45] text-accent-ink" style={{ fontFamily: 'var(--app-font), sans-serif' }}>{t('ovSample')}</span>
            <div className={prefs.look === 'box' ? 'vt-sub-box' : ''} style={{ fontSize: px, lineHeight: 1.4 }}>
              <p>{sample(t(shows === 'said' ? 'subSampleSaid' : 'subSample'))}</p>
              {both && <p className="mt-1 text-white/80" style={{ fontSize: px * 0.62 }}>{t('subSampleSaid')}</p>}
            </div>
          </div>
          <Row
            title={t('subWatch')}
            desc={<span className="inline-flex items-center gap-2">{t('subWatchDesc')}{keys && <Keys shortcut={keys} />}</span>}
            aside={<button type="button" onClick={() => void invoke('subtitles_toggle').catch(() => {})} className={open ? btnSecondary : btnPrimary}>{open ? <Square size={11} className="fill-current" /> : <Play size={12} className="fill-current" />}{t(open ? 'ovEnd' : 'subStart')}</button>}
          />
        </Group>
      </Section>

      <Section title={t('filesLanguages')}>
        <Group>
          <Row
            title={t('subHeardInto')}
            aside={<>{pick(t('subHeard'), from, (l) => change({ from: l }))}{translate && <><ArrowRight size={14} className="shrink-0 text-ink-2" aria-hidden="true" />{pick(t('subInto'), to, (l) => change({ to: l }), from)}</>}</>}
          />
          <Row
            title={t('subShown')}
            aside={<Segmented<Shows> value={shows} onChange={(s) => change({ translate: s !== 'said', original: s === 'both' })} options={[{ value: 'translation', label: t('subShowTranslation') }, { value: 'both', label: t('subShowBoth') }, { value: 'said', label: t('subShowSaid') }]} className="w-[270px]" />}
          />
          {canSpeak && translate && canSay(to) && (
            <Row
              title={t('subVoice')}
              desc={t('subVoiceShort')}
              aside={<Select ariaLabel={t('subVoice')} value={prefs.voice} onChange={(v) => change({ voice: v as SubtitleVoice })} options={[{ value: 'off', label: t('subVoiceOff') }, { value: 'auto', label: t('subVoiceAuto') }, { value: 'high', label: t('subVoiceHigh') }, { value: 'low', label: t('subVoiceLow') }]} className="w-[150px]" minWidth={150} />}
            />
          )}
        </Group>
      </Section>

      <Section title={t('subLook')} footnote={t('subMore')}>
        <Group>
          <Row title={t('subSize')} aside={<Segmented<SubtitleSize> value={prefs.size} onChange={(size) => change({ size, own: undefined })} options={[{ value: 's', label: t('subSmall') }, { value: 'm', label: t('subMedium') }, { value: 'l', label: t('subLarge') }]} className="w-[270px]" />} />
          {isMac() && <Row title={t('subBehind')} aside={<Segmented<SubtitleLook> value={prefs.look} onChange={(look) => change({ look })} options={[{ value: 'lines', label: t('subLookLines') }, { value: 'box', label: t('subLookBox') }, { value: 'bare', label: t('subLookBare') }]} className="w-[330px]" />} />}
        </Group>
      </Section>
    </>
  );
}
