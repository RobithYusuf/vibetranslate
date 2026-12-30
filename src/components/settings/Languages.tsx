import type { ReactNode } from 'react';
import { ArrowRight, Languages as LanguagesIcon, Mic, ScanSearch, TextCursorInput } from 'lucide-react';
import { useI18n } from '@/i18n';
import { useAppStore, voiceLanguages } from '@/stores/appStore';
import { LANGUAGES } from '@/utils/constants';
import { languageName, readsPictures } from '@/utils/helpers';
import Select from '@/components/Select';

const iconOf = (code: string) => (code === 'auto' ? <ScanSearch size={14} /> : <LanguagesIcon size={14} />);

/** The languages to choose from, by name; `auto` only where the app may find out by itself. */
function useLanguages() {
  const { t, language } = useI18n();
  const nameOf = (code: string) => (code === 'auto' ? t('autoDetect') : languageName(code, language));
  const list = (auto: boolean) => LANGUAGES.filter((l) => auto || l.code !== 'auto').map((l) => ({ value: l.code as string, label: nameOf(l.code), icon: iconOf(l.code) }));
  /** Voice goes along with the languages for text until it is given its own. */
  const forVoice = (auto: boolean, text: string) => [{ value: '', label: nameOf(text), description: t('langAsText'), icon: iconOf(text) }, ...list(auto)];
  return { nameOf, list, forVoice };
}

/** What the voice features hear and write, as two selects. */
function useVoiceSelects(className: string) {
  const { t } = useI18n();
  const s = useAppStore();
  const { forVoice } = useLanguages();
  return {
    from: <Select ariaLabel={t('langSpoken')} value={s.prefs.voiceFrom} onChange={(v) => s.setPref('voiceFrom', v)} options={forVoice(true, s.sourceLang)} className={className} maxHeight={260} minWidth={140} searchable />,
    to: <Select ariaLabel={t('langSpokenTo')} value={s.prefs.voiceTo} onChange={(v) => s.setPref('voiceTo', v)} options={forVoice(false, s.targetLang)} className={className} maxHeight={260} minWidth={140} searchable />,
  };
}

const isSame = (from: string, to: string) => from !== 'auto' && from === to;

function Line({ icon, title, from, middle, to, same }: { icon: ReactNode; title: string; from: ReactNode; middle: ReactNode; to: ReactNode; same: boolean }) {
  const { t } = useI18n();
  return (
    <div className="px-3.5 py-2.5">
      {/* Without room for both (large text, a small window) the menus go under the name. */}
      <div className="flex flex-wrap items-center gap-2">
        <span className="flex min-w-0 grow-[9999] basis-[160px] items-center gap-2.5 text-[13px] text-ink"><span className="shrink-0 text-ink-2">{icon}</span><span className="min-w-0 leading-[1.3]">{title}</span></span>
        <div className="grid min-w-0 grow basis-[436px] grid-cols-[minmax(0,1fr)_28px_minmax(0,1fr)] items-center gap-2">
          {from}
          {middle}
          {to}
        </div>
      </div>
      {same && <p className="mt-2 text-right text-[12px] leading-[1.4] text-warn">{t('langSame')}</p>}
    </div>
  );
}

/** Home: from which language to which, for text and for voice. */
export function LanguageLines() {
  const { t } = useI18n();
  const s = useAppStore();
  const { list } = useLanguages();
  const voice = useVoiceSelects('w-full');
  const spoken = voiceLanguages(s);
  const arrow = <ArrowRight size={14} aria-hidden="true" />;
  return (
    <>
      <Line
        icon={<TextCursorInput size={16} />}
        title={t(readsPictures() ? 'langText' : 'langTextOnly')}
        from={<Select ariaLabel={t('fromLang')} value={s.sourceLang} onChange={s.setSourceLang} options={list(true)} className="w-full" maxHeight={260} minWidth={140} searchable />}
        middle={s.sourceLang === 'auto'
          ? <span className="grid place-items-center text-ink-3">{arrow}</span>
          : <button type="button" onClick={s.swapLanguages} title={t('swapLanguages')} aria-label={t('swapLanguages')} className="grid h-7 w-7 place-items-center rounded-control bg-group-2 text-ink-2 transition-colors hover:text-ink">{arrow}</button>}
        to={<Select ariaLabel={t('toLang')} value={s.targetLang} onChange={s.setTargetLang} options={list(false)} className="w-full" maxHeight={260} minWidth={140} searchable />}
        same={isSame(s.sourceLang, s.targetLang)}
      />
      {s.voiceEnabled && (
        <Line icon={<Mic size={16} />} title={t('langVoice')} from={voice.from} middle={<span className="grid place-items-center text-ink-3">{arrow}</span>} to={voice.to} same={isSame(spoken.from, spoken.to)} />
      )}
    </>
  );
}

/** The page of a feature: the same choice, from the left to the right, each side with its name. */
export function LanguagePair({ of }: { of: 'text' | 'voice' }) {
  const { t } = useI18n();
  const s = useAppStore();
  const { list } = useLanguages();
  const voice = useVoiceSelects('w-full');
  const spoken = voiceLanguages(s);
  const text = of === 'text';
  const same = text ? isSame(s.sourceLang, s.targetLang) : isSame(spoken.from, spoken.to);
  const swaps = text && s.sourceLang !== 'auto';
  const side = (name: string, select: ReactNode) => (
    <div className="min-w-0">
      <p className="mb-1.5 text-[12px] font-medium text-ink-2">{name}</p>
      {select}
    </div>
  );
  return (
    <div className="px-3.5 py-3">
      <div className="grid grid-cols-[minmax(0,1fr)_32px_minmax(0,1fr)] items-end gap-2">
        {side(t(text ? 'langFrom' : 'langSpoken'), text
          ? <Select ariaLabel={t('fromLang')} value={s.sourceLang} onChange={s.setSourceLang} options={list(true)} className="w-full" maxHeight={260} minWidth={140} searchable />
          : voice.from)}
        {swaps
          ? <button type="button" onClick={s.swapLanguages} title={t('swapLanguages')} aria-label={t('swapLanguages')} className="mb-px grid h-7 w-8 place-items-center rounded-control bg-group-2 text-ink-2 transition-colors hover:text-ink"><ArrowRight size={14} aria-hidden="true" /></button>
          : <span className="grid h-7 place-items-center text-ink-3"><ArrowRight size={15} aria-hidden="true" /></span>}
        {side(t('langInto'), text
          ? <Select ariaLabel={t('toLang')} value={s.targetLang} onChange={s.setTargetLang} options={list(false)} className="w-full" maxHeight={260} minWidth={140} searchable />
          : voice.to)}
      </div>
      {same && <p className="mt-2 text-[12px] leading-[1.4] text-warn">{t('langSame')}</p>}
    </div>
  );
}
