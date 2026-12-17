interface ToggleProps {
  enabled: boolean;
  onChange: (enabled: boolean) => void;
  size?: 'sm' | 'md';
  disabled?: boolean;
  label?: string;
}

// macOS-style switch: emerald track when on, neutral when off.
export default function Toggle({ enabled, onChange, size = 'md', disabled = false, label }: ToggleProps) {
  const s = size === 'sm'
    ? { track: 'w-[30px] h-[18px]', thumb: 'w-[14px] h-[14px]', on: 'translate-x-[14px]' }
    : { track: 'w-[38px] h-[22px]', thumb: 'w-[18px] h-[18px]', on: 'translate-x-[18px]' };

  return (
    <button
      type="button"
      role="switch"
      aria-checked={enabled}
      aria-label={label}
      disabled={disabled}
      onClick={() => !disabled && onChange(!enabled)}
      className={`relative inline-flex shrink-0 items-center rounded-full p-[2px] transition-colors duration-200 ease-[cubic-bezier(0.2,0,0,1)] ${s.track} ${
        enabled ? 'bg-accent' : 'bg-line-strong'
      } ${disabled ? 'opacity-50 cursor-not-allowed' : 'cursor-pointer'}`}
    >
      <span
        className={`pointer-events-none inline-block rounded-full bg-white shadow-[0_1px_2px_rgba(0,0,0,0.25),0_0_0_0.5px_rgba(0,0,0,0.06)] transition-transform duration-200 ease-[cubic-bezier(0.2,0,0,1)] ${s.thumb} ${
          enabled ? s.on : 'translate-x-0'
        }`}
      />
    </button>
  );
}
