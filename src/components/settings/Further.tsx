import { useState, type ReactNode } from 'react';
import { ChevronDown } from 'lucide-react';

/** What hardly anybody has to touch, folded away. */
export default function Further({ title, says, open: atFirst, children }: { title: string; says: string; open: boolean; children: ReactNode }) {
  const [open, setOpen] = useState(atFirst);
  return (
    <div className="overflow-hidden rounded-group border border-line bg-group">
      <button type="button" aria-expanded={open} onClick={() => setOpen(!open)} className="flex w-full items-center gap-3 px-3.5 py-2.5 text-left transition-colors hover:bg-group-2">
        <span className="min-w-0 flex-1">
          <span className="block text-[13px] text-ink">{title}</span>
          <span className="mt-0.5 block text-[11.5px] leading-[1.4] text-ink-2">{says}</span>
        </span>
        <ChevronDown size={15} className={`shrink-0 text-ink-3 transition-transform duration-200 ${open ? 'rotate-180' : ''}`} />
      </button>
      {open && <div className="vt-swap divide-y divide-line border-t border-line">{children}</div>}
    </div>
  );
}
