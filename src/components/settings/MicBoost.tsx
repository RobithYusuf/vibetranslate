import type { CSSProperties } from 'react';
import { useI18n } from '@/i18n';
import { MOST_BOOST } from '@/utils/micScore';
import { Row, Segmented } from './ui';

/** What it starts at when somebody sets it by hand and nothing is known: as "Boost" always did. */
const USUAL = 8;

/** How much louder the microphone is made: as much as it needs, a number set by hand, or not at all. */
export default function MicBoost({ on, db, known, mic, onChange }: {
  on: boolean;
  /** -1: automatic. */
  db: number;
  /** What was found for this microphone, null when it has not been heard yet. */
  known: number | null;
  mic: string;
  onChange: (on: boolean, db: number) => void;
}) {
  const { t } = useI18n();
  const how = !on ? 'off' : db < 0 ? 'auto' : 'hand';
  const at = `calc(8px + (100% - 16px) * ${Math.max(0, db) / MOST_BOOST})`;
  return (
    <Row
      title={t('micBoost')}
      desc={how === 'off' ? t('micBoostOffDesc')
        : how === 'hand' ? (known ? t('micBoostHandKnown').replace('{db}', String(known)) : t('micBoostHandDesc'))
        : known === null ? t('micBoostAutoNew')
        : known === 0 ? t('micBoostAutoNone').replace('{mic}', mic)
        : t('micBoostAutoKnown').replace('{db}', String(known)).replace('{mic}', mic)}
      aside={
        <Segmented
          className="w-[250px]"
          value={how}
          onChange={(v) => onChange(v !== 'off', v === 'hand' ? (db >= 0 ? db : known ?? USUAL) : -1)}
          options={[
            { value: 'auto', label: t('micBoostAuto') },
            { value: 'hand', label: t('micBoostHand') },
            { value: 'off', label: t('micBoostOff') },
          ]}
        />
      }
    >
      {how === 'hand' && (
        <div className="mt-2 flex items-center justify-end gap-2">
          <input
            type="range"
            min={0}
            max={MOST_BOOST}
            step={1}
            value={db}
            onChange={(e) => onChange(true, Number(e.target.value))}
            aria-label={t('micBoost')}
            aria-valuetext={`+${db} dB`}
            className="vt-range block w-[190px]"
            style={{ '--at': at } as CSSProperties}
          />
          <span className="w-[52px] text-right text-[12.5px] tabular-nums text-ink">+{db} dB</span>
        </div>
      )}
    </Row>
  );
}
