import { useEffect, useState, type ReactNode } from 'react';
import { listen } from '@tauri-apps/api/event';
import { AppWindow } from 'lucide-react';
import { useI18n, type TranslationKey } from '@/i18n';
import { OPEN_ACCOUNT, plansPage } from '@/services/account';
import { getCompanion, lookForCompanion, type Companion, type Offer } from '@/services/companion';
import { openShell } from '@/utils/openShell';
import { btnPrimary } from './ui';

/** Fetches it, and says how far it is. */
export function useFetching(offer: Offer): { part: number | null; problem: TranslationKey | null; get: () => void } {
  const [part, setPart] = useState<number | null>(null), [problem, setProblem] = useState<TranslationKey | null>(null);
  useEffect(() => { const un = listen<number>('companion-coming', ({ payload }) => setPart((p) => (p === null ? p : payload))); return () => { void un.then((f) => f()); }; }, []);
  const get = () => {
    if (offer?.is !== 'ok' || part !== null) return;
    setPart(0); setProblem(null);
    getCompanion(offer).catch((e) => { const why = String(e); setProblem(/busy/.test(why) ? 'cgBusy' : /429/.test(why) ? 'cgOften' : /not ours|not signed|arrive whole|larger/.test(why) ? 'cgNotOurs' : 'cgFailed'); }).finally(() => setPart(null));
  };
  return { part, problem, get };
}

/** In place of its page, as long as the program is not here or may not be used: what is missing, and one button for it. */
export default function CompanionGate({ companion: { offer, old, there }, title }: { companion: Companion; title: string }) {
  const { t, language } = useI18n(), { part, problem, get } = useFetching(offer);
  // It is here, and nobody could be asked for too long whether it may be used.
  const locked = offer === null && there !== null;
  // Bought in the browser: seen when one comes back from there. Or the internet is back.
  useEffect(() => { const back = () => { void lookForCompanion(true, locked); }; for (const e of ['focus', 'online']) window.addEventListener(e, back); return () => { for (const e of ['focus', 'online']) window.removeEventListener(e, back); }; }, [locked]);
  // Whoever opens the page wants it: it is fetched without a click. The button is for another try.
  const wanted = offer?.is === 'ok' && !offer.tooOld ? offer.version : '';
  // eslint-disable-next-line react-hooks/exhaustive-deps
  useEffect(() => { if (wanted) get(); }, [wanted]);
  const [says, button]: [TranslationKey, ReactNode] = offer?.is === 'signed out' ? ['cgInSays', <button type="button" className={btnPrimary} onClick={(e) => { e.stopPropagation(); window.dispatchEvent(new Event(OPEN_ACCOUNT)); }}>{t('acEnter')}</button>]
    : offer?.is === 'plan' ? ['cgPlanSays', <button type="button" className={btnPrimary} onClick={() => void openShell(plansPage(language))}>{t('acBuy')}</button>]
      : offer?.is !== 'ok' ? [locked ? 'cgLocked' : 'acOffline', <button type="button" className={btnPrimary} onClick={() => void lookForCompanion(true, locked)}>{t('popupRetry')}</button>]
        : offer.tooOld ? ['cgOld', null]
          : [old ? 'cgRenewSays' : 'cgGetSays', problem ? <button type="button" className={btnPrimary} onClick={get}>{t('cgGet').replace('{n}', String(Math.max(1, Math.round(offer.size / 1e6))))}</button> : <p className="text-[12.5px] tabular-nums text-ink-2">{t('cgComing').replace('{n}', String(part ?? 0))}</p>];
  return (
    <div className="flex h-full min-h-[340px] flex-col">
      <h1 data-tauri-drag-region className="h-[40px] shrink-0 truncate text-[20px] font-semibold tracking-[-0.01em] text-ink">{title}</h1>
      <div className="flex flex-1 flex-col items-center justify-center gap-2 pb-16 text-center">
        <span className="mb-2 grid h-14 w-14 place-items-center rounded-[14px] bg-accent-soft text-accent-ink"><AppWindow size={26} strokeWidth={1.8} aria-hidden="true" /></span>
        <p className="text-[17px] font-semibold tracking-[-0.01em] text-ink">{title}</p>
        <p className="max-w-[360px] text-[12.5px] leading-[1.55] text-ink-2">{t(says)}</p>
        {button && <div className="mt-3">{button}</div>}
        {part !== null && <div role="progressbar" aria-valuenow={part} aria-valuemin={0} aria-valuemax={100} aria-label={t('cgComing').replace('{n}', String(part))} className="mt-3 h-1 w-[200px] overflow-hidden rounded-full bg-group-2"><span className="block h-full rounded-full bg-accent transition-[width] duration-200" style={{ width: `${part}%` }} /></div>}
        {problem && <p role="alert" className="mt-2 max-w-[360px] text-[12px] leading-[1.5] text-warn">{t(problem)}</p>}
      </div>
    </div>
  );
}
