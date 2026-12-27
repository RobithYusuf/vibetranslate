import { useState } from 'react';
import { ChevronLeft, ChevronRight } from 'lucide-react';
import { useI18n } from '@/i18n';
import { pagesAround } from '@/utils/pages';

const button = 'grid h-7 min-w-7 place-items-center rounded-control px-1.5 text-[12.5px] tabular-nums transition-colors';

/** Under a long list: what of it is shown, and the way to every other page. */
export default function Pages({ page, size, total, onPage }: { page: number; size: number; total: number; onPage: (page: number) => void }) {
  const { t, language } = useI18n();
  const [wanted, setWanted] = useState('');
  const last = Math.max(1, Math.ceil(total / size));
  if (last < 2) return null;
  const n = (v: number) => v.toLocaleString(language);
  const go = (to: number) => { if (to >= 1 && to <= last && to !== page) onPage(to); };
  const range = t('histRange').replace('{a}', n((page - 1) * size + 1)).replace('{b}', n(Math.min(total, page * size))).replace('{n}', n(total));
  return (
    <nav aria-label={t('histPages')} className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2 px-px pt-1">
      <span className="text-[12px] text-ink-2 tabular-nums">{range}</span>
      <div className="flex items-center gap-3">
        <div className="flex items-center gap-0.5">
          <button type="button" disabled={page <= 1} onClick={() => go(page - 1)} aria-label={t('histPrevPage')} title={t('histPrevPage')} className={`${button} text-ink-2 hover:bg-group-2 hover:text-ink disabled:pointer-events-none disabled:opacity-35`}><ChevronLeft size={15} /></button>
          {pagesAround(page, last).map((p, i) => (p === 0
            ? <span key={`gap${i}`} aria-hidden="true" className={`${button} text-ink-3`}>…</span>
            : <button key={p} type="button" onClick={() => go(p)} aria-current={p === page ? 'page' : undefined} aria-label={`${t('histPages')} ${p}`} className={`${button} ${p === page ? 'bg-accent-soft font-semibold text-accent-ink' : 'text-ink-2 hover:bg-group-2 hover:text-ink'}`}>{n(p)}</button>))}
          <button type="button" disabled={page >= last} onClick={() => go(page + 1)} aria-label={t('histNextPage')} title={t('histNextPage')} className={`${button} text-ink-2 hover:bg-group-2 hover:text-ink disabled:pointer-events-none disabled:opacity-35`}><ChevronRight size={15} /></button>
        </div>
        {last > 7 && (
          <form
            className="flex items-center gap-2"
            onSubmit={(e) => {
              e.preventDefault();
              const to = parseInt(wanted, 10);
              if (Number.isFinite(to)) go(Math.min(last, Math.max(1, to)));
              setWanted('');
            }}
          >
            <label className="flex items-center gap-2 text-[12px] text-ink-2">
              {t('histGoTo')}
              <input
                value={wanted}
                onChange={(e) => setWanted(e.target.value.replace(/\D/g, '').slice(0, 5))}
                inputMode="numeric"
                placeholder={String(page)}
                className="h-7 w-[46px] rounded-control border border-line-strong bg-field px-1 text-center text-[12.5px] tabular-nums text-ink placeholder:text-ink-3 focus:border-accent focus:outline-none focus:ring-[3px] focus:ring-accent/20"
              />
            </label>
          </form>
        )}
      </div>
    </nav>
  );
}
