import { useEffect, useState, type CSSProperties } from 'react';
import { useI18n, type TranslationKey } from '@/i18n';
import { TEXT_PX, UI_SCALE_OPTIONS, customScaleId, scaleValueFor } from '@/utils/constants';
import { Row, Segmented } from './ui';

const NAMES: Record<string, TranslationKey> = { sm: 'scaleSm', md: 'scaleMd', lg: 'scaleLg', xl: 'scaleXl' };
const GLYPH: Record<string, string> = { sm: 'text-[13px]', md: 'text-[15px]', lg: 'text-[17px]', xl: 'text-[19px]' };
const OWN = 'own';

/** Settings › Appearance: how large the text is. Four sizes, or one's own in pixels. */
export default function TextSize({ value, onChange }: { value: string; onChange: (id: string) => void }) {
  const { t } = useI18n();
  const own = !UI_SCALE_OPTIONS.some((s) => s.id === value);
  const px = Math.round(scaleValueFor(value) * TEXT_PX.normal);
  // Only once the hand lets go: the whole page grows with it, and would take the slider away from
  // under the mouse. Until then the line below shows what it will look like.
  const [wanted, setWanted] = useState(px);
  const [typed, setTyped] = useState(String(px));
  useEffect(() => { setWanted(px); setTyped(String(px)); }, [px]);
  const take = (n: number) => {
    const fits = Math.min(TEXT_PX.max, Math.max(TEXT_PX.min, Math.round(n)));
    setWanted(fits);
    setTyped(String(fits));
    if (fits !== px || !own) onChange(customScaleId(fits));
  };
  const type = () => (/^\d+$/.test(typed.trim()) ? take(Number(typed)) : setTyped(String(px)));
  const at = `calc(8px + (100% - 16px) * ${(wanted - TEXT_PX.min) / (TEXT_PX.max - TEXT_PX.min)})`;

  const option = (id: string, glyph: string, name: TranslationKey) => ({
    value: id,
    label: (
      <span className="flex flex-col items-center gap-0.5 py-0.5 leading-none">
        <span className={`${glyph} font-bold`}>{id === OWN ? <>{own ? px : 'A'}<span className="text-[10px] font-medium">{own ? 'px' : '…'}</span></> : 'A'}</span>
        <span className="text-[10.5px]">{t(name)}</span>
      </span>
    ),
  });

  return (
    <Row
      title={t('textSize')}
      desc={t('textSizeDesc')}
      aside={
        <Segmented
          tall
          className="w-[350px]"
          value={own ? OWN : value}
          onChange={(id) => onChange(id === OWN ? customScaleId(px) : id)}
          options={[...UI_SCALE_OPTIONS.map((s) => option(s.id, GLYPH[s.id] ?? 'text-[15px]', NAMES[s.id] ?? 'scaleMd')), option(OWN, 'text-[15px]', 'scaleOwn')]}
        />
      }
    >
      {own && (
        <div className="mt-2.5 flex flex-wrap items-center gap-x-3 gap-y-1 rounded-[8px] bg-group-2 px-3 py-1.5">
          <span className="min-w-[min(100%,215px)] flex-1 truncate leading-[1.5] text-ink" style={{ fontSize: `${(wanted / px) * TEXT_PX.normal}px` }}>{t('scaleSample')}</span>
          <span className="flex shrink-0 items-center gap-3">
            <input
              type="range"
              min={TEXT_PX.min}
              max={TEXT_PX.max}
              step={1}
              value={wanted}
              onChange={(e) => { setWanted(Number(e.target.value)); setTyped(e.target.value); }}
              onPointerUp={(e) => take(Number(e.currentTarget.value))}
              onKeyUp={(e) => take(Number(e.currentTarget.value))}
              onBlur={(e) => take(Number(e.currentTarget.value))}
              aria-label={t('textSize')}
              aria-valuetext={`${wanted} px`}
              className="vt-range block w-[170px] shrink-0"
              style={{ '--at': at } as CSSProperties}
            />
            <label className="flex shrink-0 items-center gap-1 text-[12.5px] text-ink-2">
              <input
                type="text"
                inputMode="numeric"
                value={typed}
                onChange={(e) => setTyped(e.target.value.replace(/\D/g, '').slice(0, 2))}
                onBlur={type}
                onKeyDown={(e) => { if (e.key === 'Enter') type(); }}
                aria-label={`${t('textSize')} (${TEXT_PX.min}–${TEXT_PX.max} px)`}
                className="h-7 w-[38px] rounded-control border border-line-strong bg-field text-center text-[13px] tabular-nums text-ink outline-none focus:border-accent"
              />
              px
            </label>
          </span>
        </div>
      )}
    </Row>
  );
}
