import { invoke } from '@tauri-apps/api/core';
import { Volume2 } from 'lucide-react';
import Select from '../Select';
import { useI18n } from '@/i18n';
import { isMac } from '@/utils/helpers';

/** The system sounds play_sound accepts by name (commands.rs MAC_SOUNDS / WIN_SOUNDS). */
const MAC_SOUNDS = ['Tink', 'Pop', 'Ping', 'Glass', 'Purr', 'Bottle', 'Frog', 'Funk', 'Hero', 'Morse', 'Submarine', 'Blow', 'Sosumi', 'Basso'];
const WIN_SOUNDS = ['Tink', 'Pop', 'Ping', 'Glass', 'Purr', 'Hero', 'Basso'];

/** Pick a cue sound; choosing one plays it, and the speaker button plays it again. */
export default function SoundPicker({ value, onChange, type }: {
  value: string;
  onChange: (v: string) => void;
  type: 'start' | 'success';
}) {
  const { t } = useI18n();
  const names = isMac() ? MAC_SOUNDS : WIN_SOUNDS;
  const play = (name: string) => { void invoke('play_sound', { soundType: type, name }).catch(() => {}); };
  return (
    <div className="flex items-center gap-1.5">
      <Select
        value={names.includes(value) ? value : names[0]}
        onChange={(v) => { onChange(v); play(v); }}
        options={names.map((n) => ({ value: n, label: n }))}
        minWidth={130}
      />
      <button
        type="button"
        onClick={() => play(value)}
        title={t('soundPreview')}
        aria-label={t('soundPreview')}
        className="grid h-[30px] w-[30px] shrink-0 place-items-center rounded-control border border-line-strong bg-field text-ink-2 transition-colors hover:text-ink active:scale-95"
      >
        <Volume2 size={14} />
      </button>
    </div>
  );
}
