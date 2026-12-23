import { useEffect, useRef, type CSSProperties } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { useI18n } from '@/i18n';

const MIN = 10;
const MAX = 200;

/** How loud the app's own sounds are. Moving it plays `sound` at the new level. */
export default function SoundVolume({ value, onChange, sound }: {
  value: number;
  onChange: (percent: number) => void;
  sound: string;
}) {
  const { t } = useI18n();
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  useEffect(() => () => clearTimeout(timer.current), []);
  const change = (percent: number) => {
    onChange(percent);
    clearTimeout(timer.current);
    // Once the hand rests: a sound at every step on the way would only be noise.
    timer.current = setTimeout(() => {
      void invoke('set_sound_volume', { percent })
        .then(() => invoke('play_sound', { soundType: 'start', name: sound }))
        .catch(() => {});
    }, 180);
  };
  // Where the middle of the 16 px thumb is.
  const at = (percent: number) => `calc(8px + (100% - 16px) * ${(percent - MIN) / (MAX - MIN)})`;
  return (
    <>
      <span className="relative block w-[150px]">
        <span aria-hidden="true" className="absolute top-1/2 h-[10px] w-px -translate-y-1/2 bg-ink-3" style={{ left: at(100) }} />
        <input
          type="range"
          min={MIN}
          max={MAX}
          step={10}
          value={value}
          onChange={(e) => change(Number(e.target.value))}
          aria-label={t('soundVolume')}
          aria-valuetext={`${value}%`}
          className="vt-range relative block w-full"
          style={{ '--at': at(value) } as CSSProperties}
        />
      </span>
      <span className="w-[38px] text-right text-[12.5px] tabular-nums text-ink">{value}%</span>
    </>
  );
}
