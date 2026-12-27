import type { CSSProperties } from 'react';

/** A slider with its value beside it. */
export function Range({ value, of: [least, most], step, label, onChange }: { value: number; of: readonly [number, number]; step: number; label: string; onChange: (n: number) => void }) {
  return (
    <>
      <input type="range" min={least} max={most} step={step} value={value} aria-label={label} onChange={(e) => onChange(Number(e.target.value))} className="vt-range relative block w-[170px]" style={{ '--at': `calc(8px + (100% - 16px) * ${(value - least) / (most - least)})` } as CSSProperties} />
      <span className="w-[30px] text-right text-[12.5px] tabular-nums text-ink">{value}</span>
    </>
  );
}
