import { useEffect, useState } from 'react';
import { ArrowRight, Languages, Mic } from 'lucide-react';
import { fetchAllowances, type Allowance, type Allowances } from '@/services/allowance';
import { ACCOUNT } from '@/services/account';
import { useI18n } from '@/i18n';
import { clockTime } from '@/utils/helpers';

/** While the window stays in front (a try in the Guide, a dictation into the app itself). */
const AGAIN_MS = 30_000;

/**
 * What is left of today's free use, at the foot of the sidebar. Only what runs on the free
 * server is listed: with an own key for both there is nothing to show.
 */
export default function FreeAllowance({ translate, dictate, rail, onOpen }: {
  translate: boolean;
  dictate: boolean;
  /** The narrow sidebar: icons only. */
  rail: boolean;
  /** Opens the page of what it counts. */
  onOpen: (tab: 'translate' | 'voice') => void;
}) {
  const { t, language } = useI18n();
  const [left, setLeft] = useState<Allowances | null>(null);
  const wanted = translate || dictate;

  // Asked only while the window is in front; a window in the background asks nothing.
  useEffect(() => {
    if (!wanted) return;
    const ctrl = new AbortController();
    let timer: ReturnType<typeof setInterval> | undefined;
    const load = () => {
      void fetchAllowances(ctrl.signal).then((a) => { if (a && !ctrl.signal.aborted) setLeft(a); });
    };
    const stop = () => { clearInterval(timer); timer = undefined; };
    const start = () => { stop(); load(); timer = setInterval(load, AGAIN_MS); };
    if (document.hasFocus()) start(); else load();
    window.addEventListener('focus', start);
    window.addEventListener(ACCOUNT, load);
    window.addEventListener('blur', stop);
    return () => {
      ctrl.abort();
      stop();
      window.removeEventListener('focus', start);
      window.removeEventListener(ACCOUNT, load);
      window.removeEventListener('blur', stop);
    };
  }, [wanted]);

  // A month that was paid for comes first; what is used up of it goes over to the free day.
  const paid = left?.plan, more = (a?: Allowance | null) => (a && a.used < a.limit ? a : null);
  const text = more(paid?.translate) ?? left?.translate, voice = more(paid?.transcribe) ?? left?.transcribe;
  const heading = t(paid && (text === paid.translate || voice === paid.transcribe) ? 'acLeftMonth' : 'freeLeft');
  const rows = ([
    translate && text && { id: 'translate', tab: 'translate', name: t('freeTranslations'), Icon: Languages, a: text },
    dictate && voice && { id: 'dictate', tab: 'voice', name: t('freeDictations'), Icon: Mic, a: voice },
  ] as (false | null | undefined | { id: string; tab: 'translate' | 'voice'; name: string; Icon: typeof Mic; a: Allowance })[])
    .filter((r) => !!r)
    .map((r) => {
      const n = Math.max(0, r.a.limit - r.a.used);
      const time = clockTime(r.a.resetAt, language);
      return {
        ...r, n, time,
        share: n / r.a.limit,
        low: n <= r.a.limit * 0.1,
        tip: t(paid && (r.a === paid.translate || r.a === paid.transcribe) ? 'acTip' : 'freeLeftTip').replace('{left}', String(n)).replace('{limit}', String(r.a.limit)).replace('{time}', time),
      };
    });
  if (!rows.length) return null;

  if (rail) {
    const R = 13, ROUND = 2 * Math.PI * R;
    return (
      <div className="w-full pt-3 pb-2 flex flex-col items-center gap-1.5" role="group" aria-label={heading}>
        {rows.map(({ id, tab, name, Icon, share, low, tip }) => (
          <button key={id} type="button" onClick={() => onOpen(tab)} title={`${name}: ${tip}`} aria-label={`${name}: ${tip}`}
            className={`relative grid h-8 w-8 place-items-center rounded-full ${low ? 'text-warn' : 'text-ink-2 hover:text-ink'}`}>
            <svg viewBox="0 0 32 32" className="absolute inset-0 -rotate-90" fill="none" strokeWidth="2.5" aria-hidden="true">
              <circle cx="16" cy="16" r={R} className="stroke-group-2" />
              {share > 0 && <circle cx="16" cy="16" r={R} strokeLinecap="round" strokeDasharray={`${share * ROUND} ${ROUND}`} className={low ? 'stroke-warn' : 'stroke-accent'} />}
            </svg>
            <Icon size={13} aria-hidden="true" />
          </button>
        ))}
      </div>
    );
  }

  const empty = rows.find((r) => r.n === 0);
  return (
    <div className="w-full px-3 pt-3 pb-2" role="group" aria-label={heading}>
      <div className="px-2 pb-0.5 text-[11px] text-ink-2">{heading}</div>
      {rows.map(({ id, tab, name, Icon, n, share, low, tip }) => (
        <button key={id} type="button" onClick={() => onOpen(tab)} title={tip} aria-label={`${name}: ${tip}`}
          className="flex h-6 w-full items-center gap-2 rounded-[6px] px-2 text-[11.5px] text-ink-2 transition-colors duration-150 hover:bg-selected/50 hover:text-ink">
          <Icon size={13} className="shrink-0" aria-hidden="true" />
          <span className="min-w-0 shrink-0 text-left">{name}</span>
          <span className="ml-auto h-[3px] w-[44px] min-w-0 shrink overflow-hidden rounded-full bg-group-2" aria-hidden="true">
            <span className={`block h-full rounded-full ${low ? 'bg-warn' : 'bg-accent'}`} style={{ width: `${share * 100}%` }} />
          </span>
          <span className={`min-w-[22px] text-right tabular-nums ${low ? 'font-semibold text-warn' : 'text-ink'}`}>{n}</span>
        </button>
      ))}
      {empty && (
        <button type="button" onClick={() => onOpen(empty.tab)} className="block w-full px-2 pt-0.5 text-left text-[11px] font-medium leading-snug text-warn hover:underline">
          {t('freeEmpty').replace('{time}', empty.time)} <ArrowRight size={10} className="inline" aria-hidden="true" />
        </button>
      )}
    </div>
  );
}
