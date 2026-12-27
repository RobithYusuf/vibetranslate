import { useEffect, useState } from 'react';
import { useI18n } from '@/i18n';
import Select from '@/components/Select';
import { DEFAULT_VOICE_SILENCE_SEC, VOICE_SILENCE, VOICE_SILENCE_CHOICES } from '@/utils/constants';
import { Row } from './ui';

const OWN = 'own';

/** Settings › Voice: how long it is quiet before a dictation ends by itself. The usual ones, or a time of one's own. */
export default function SilencePause({ value, onChange }: { value: number; onChange: (sec: number) => void }) {
  const { t, language } = useI18n();
  const [own, setOwn] = useState(!VOICE_SILENCE_CHOICES.includes(value));
  const n = (sec: number) => sec.toLocaleString(language);
  const [typed, setTyped] = useState(n(value));
  useEffect(() => { setTyped(value.toLocaleString(language)); if (!VOICE_SILENCE_CHOICES.includes(value)) setOwn(true); }, [value, language]);
  const take = () => {
    const sec = parseFloat(typed.replace(',', '.'));
    const fits = Number.isFinite(sec) ? Math.min(VOICE_SILENCE.max, Math.max(VOICE_SILENCE.min, Math.round(sec * 10) / 10)) : value;
    setTyped(n(fits));
    if (fits !== value) onChange(fits);
  };
  const word = (sec: number) => (sec === DEFAULT_VOICE_SILENCE_SEC ? t('voiceSilenceBest') : sec === VOICE_SILENCE_CHOICES[0] ? t('voiceSilenceFast') : '');
  return (
    <Row
      title={t('voiceSilenceLabel')}
      desc={own ? t('voiceSilenceRange').replace('{a}', n(VOICE_SILENCE.min)).replace('{b}', n(VOICE_SILENCE.max)) : t('voiceSilenceHint')}
      aside={
        <div className="flex items-center gap-2">
          {own && (
            <label className="flex shrink-0 items-center gap-1.5 text-[12.5px] text-ink-2">
              <input
                type="text"
                inputMode="decimal"
                value={typed}
                onChange={(e) => setTyped(e.target.value.replace(/[^\d.,]/g, '').slice(0, 4))}
                onBlur={take}
                onKeyDown={(e) => { if (e.key === 'Enter') take(); }}
                aria-label={t('voiceSilenceLabel')}
                className="h-[30px] w-[46px] rounded-control border border-line-strong bg-field text-center text-[13px] tabular-nums text-ink outline-none focus:border-accent focus:ring-[3px] focus:ring-accent/20"
              />
              {t('voiceSilenceSeconds')}
            </label>
          )}
          <Select
            value={own ? OWN : String(value)}
            onChange={(v) => { setOwn(v === OWN); if (v !== OWN) onChange(parseFloat(v)); }}
            options={[
              ...VOICE_SILENCE_CHOICES.map((sec) => ({ value: String(sec), label: `${n(sec)} ${t('voiceSilenceSeconds')}`, badge: word(sec) ? <span className="text-[11.5px] text-ink-2">{word(sec)}</span> : undefined })),
              { value: OWN, label: t('scaleOwn') },
            ]}
            className="w-[120px]"
            minWidth={120}
            menuWidth={184}
            maxHeight={300}
            ariaLabel={t('voiceSilenceLabel')}
          />
        </div>
      }
    />
  );
}
