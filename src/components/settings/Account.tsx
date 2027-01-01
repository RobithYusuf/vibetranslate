import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import { User } from 'lucide-react';
import toast from 'react-hot-toast';
import { useI18n } from '@/i18n';
import { ACCOUNT, OPEN_ACCOUNT, SITE, askFeatures, fetchMe, lastFeatures, signIn, signOut, signedIn, type Me, type SignIn, type Waiting } from '@/services/account';
import { renewCompanion } from '@/services/companion';
import { btnGhost, btnPrimary, btnSecondary } from './ui';

const SAYS = { refused: 'acRefused', over: 'acOver', closed: 'acClosed', offline: 'acOffline', store: 'acStore' } as const;

/** Google's sign on a white button, as they ask for it: https://developers.google.com/identity/branding-guidelines */
const GoogleMark = () => (
  <svg viewBox="0 0 48 48" aria-hidden="true" className="h-3.5 w-3.5 shrink-0">
    <path fill="#EA4335" d="M24 9.5c3.54 0 6.71 1.22 9.21 3.6l6.85-6.85C35.9 2.38 30.47 0 24 0 14.62 0 6.51 5.38 2.56 13.22l7.98 6.19C12.43 13.72 17.74 9.5 24 9.5z" />
    <path fill="#4285F4" d="M46.98 24.55c0-1.57-.15-3.09-.38-4.55H24v9.02h12.94c-.58 2.96-2.26 5.48-4.78 7.18l7.73 6c4.51-4.18 7.09-10.36 7.09-17.65z" />
    <path fill="#FBBC05" d="M10.53 28.59c-.48-1.45-.76-2.99-.76-4.59s.27-3.14.76-4.59l-7.98-6.19C.92 16.46 0 20.12 0 24c0 3.88.92 7.54 2.56 10.78l7.97-6.19z" />
    <path fill="#34A853" d="M24 48c6.48 0 11.93-2.13 15.89-5.81l-7.73-6c-2.15 1.45-4.92 2.3-8.16 2.3-6.26 0-11.57-4.22-13.47-9.91l-7.98 6.19C6.51 42.62 14.62 48 24 48z" />
  </svg>
);
const googleButton = 'inline-flex h-7 items-center gap-2 whitespace-nowrap rounded-[7px] border border-[#747775] bg-white px-3 text-[12.5px] font-medium text-[#1f1f1f] transition-colors hover:bg-[#f2f2f2]';

/**
 * The account at the foot of the sidebar: who is signed in and with which plan. A click opens the rest above it: signing in,
 * what is left of the month, the pages on the website. While signing in is switched off there is only `children`.
 * `master` is the switch for the whole app: in the menu, and beside `children` while there is no menu. `ownKey`: neither translating nor dictating uses our server. `says` takes the place of the plan for a moment: saved, or a permission that is missing.
 */
export default function Account({ open, rail, says, ownKey, master, children }: { open: (url: string) => void; rail: boolean; says: ReactNode; ownKey: boolean; master: ReactNode; children: ReactNode }) {
  const { t, language } = useI18n();
  const [on, setOn] = useState(lastFeatures);
  const [mine, setMine] = useState(signedIn);
  const [me, setMe] = useState<Me | null | undefined>();
  const [asked, setAsked] = useState(false);
  const [waiting, setWaiting] = useState<Waiting | null>(null);
  const [problem, setProblem] = useState<Exclude<SignIn, 'in' | 'cancelled'> | null>(null);
  const trying = useRef<AbortController | null>(null);
  const [shown, setShown] = useState(false);
  const box = useRef<HTMLDivElement>(null);
  const had = useRef<string | null>(null);
  useEffect(() => {
    if (!shown) return;
    const away = (e: MouseEvent) => { if (!box.current?.contains(e.target as Node)) setShown(false); };
    const key = (e: KeyboardEvent) => { if (e.key === 'Escape') { e.stopPropagation(); setShown(false); box.current?.querySelector('button')?.focus(); } };
    document.addEventListener('mousedown', away);
    document.addEventListener('keydown', key, true);
    return () => { document.removeEventListener('mousedown', away); document.removeEventListener('keydown', key, true); };
  }, [shown]);

  const turn = useRef(0);
  const look = useCallback(() => {
    const mine = ++turn.current;
    if (!signedIn()) { setMine(false); setMe(undefined); return; }
    setMine(true);
    void fetchMe().then((m) => {
      if (mine !== turn.current) return; // signed out or asked again meanwhile
      setAsked(true); setMe(m); if (m === null) setMine(false);
      // A plan that was not there before: what belongs to it comes now, not with the next update.
      if (m?.plan && m.plan.id !== had.current) void renewCompanion();
      if (m !== undefined) had.current = m?.plan?.id ?? null;
    });
  }, []);
  useEffect(() => {
    let known = false, gone = false;
    const ask = () => { if (!known) void askFeatures().then((f) => { if (f && !gone) { known = true; setOn(f); } }); };
    ask();
    // Opened without internet: once it is there, or when one comes back to the app.
    window.addEventListener('online', ask);
    window.addEventListener('focus', ask);
    return () => { gone = true; window.removeEventListener('online', ask); window.removeEventListener('focus', ask); };
  }, [mine]);
  useEffect(() => {
    look();
    // Bought or signed out in the browser: seen when one comes back from there.
    window.addEventListener('focus', look);
    window.addEventListener('online', look);
    window.addEventListener(ACCOUNT, look);
    return () => { window.removeEventListener('focus', look); window.removeEventListener('online', look); window.removeEventListener(ACCOUNT, look); };
  }, [look]);
  useEffect(() => () => trying.current?.abort(), []);
  useEffect(() => { const up = () => setShown(true); window.addEventListener(OPEN_ACCOUNT, up); return () => window.removeEventListener(OPEN_ACCOUNT, up); }, []);
  if (!on.login && !mine) return <>{children}<span className="grid shrink-0 place-items-center pr-1">{master}</span></>;

  const page = (path: string) => open(`${SITE}/${language === 'id' ? 'id/' : ''}${path}/`);
  const start = async () => {
    trying.current?.abort();
    const mineToStop = trying.current = new AbortController();
    setProblem(null);
    const r = await signIn(language, open, setWaiting, mineToStop.signal);
    if (mineToStop.signal.aborted) return;
    setWaiting(null);
    if (r === 'in') { toast.success(t('acSignedIn')); setShown(false); look(); } else if (r !== 'cancelled') setProblem(r);
  };
  const number = (n: number) => n.toLocaleString(language);
  const plan = me?.plan, soon = !!plan && plan.until < Date.now() / 1000 + 3 * 86_400;
  const left = plan && ([[t('freeTranslations'), plan.limits.translate], [t('freeDictations'), plan.limits.transcribe]] as const);

  const name = me?.email ?? t(mine ? 'acTitle' : waiting ? 'acWait' : 'acEnter');
  const under = says ?? (plan ? (soon ? t('acSoonOver').replace('{d}', new Date(plan.until * 1000).toLocaleDateString(language, { day: 'numeric', month: 'long' })) : plan.name) : t(mine ? (me ? 'acNoPlan' : asked ? 'acOffline' : 'acLooking') : waiting && !waiting.computers ? 'acMatch' : 'acFor'));
  const until = plan && (plan.until > Date.now() / 1000 + 50 * 365 * 86400 ? t('acLife') : t('acUntil').replace('{plan}', plan.name).replace('{d}', new Date(plan.until * 1000).toLocaleDateString(language, { day: 'numeric', month: 'long', year: 'numeric' })));
  const line = 'flex h-7 w-full items-center rounded-[7px] px-2 text-left text-[13px] text-ink transition-colors hover:bg-ink/10';

  return (
    <div ref={box} className={`relative min-w-0 ${rail ? '' : 'flex-1'}`}>
      <button
        type="button"
        aria-haspopup="dialog"
        aria-expanded={shown}
        title={name}
        onClick={() => setShown((v) => !v)}
        className={`flex min-w-0 items-center gap-2 rounded-[8px] text-left transition-colors ${rail ? 'p-1' : 'w-full px-1.5 py-1'} ${shown ? 'bg-selected' : 'hover:bg-selected/70'}`}
      >
        <span aria-hidden="true" className={`grid h-7 w-7 shrink-0 place-items-center rounded-full text-[12.5px] font-semibold tabular-nums ${mine || waiting ? 'bg-accent-soft text-accent-ink' : 'bg-field text-ink-2'}`}>
          {waiting?.computers && !mine ? '!' : me ? me.email[0].toUpperCase() : <User size={15} strokeWidth={1.9} />}
        </span>
        {!rail && (
          <span className="min-w-0 flex-1 leading-tight">
            <span className="block truncate text-[12.5px] font-medium text-ink">{name}</span>
            <span aria-live="polite" className="block truncate text-[11.5px] text-ink-2">{under}</span>
          </span>
        )}
      </button>

      {shown && (
        <div role="dialog" aria-label={t('acTitle')} className="vt-pop-up absolute bottom-full left-0 z-50 mb-2 w-[272px] rounded-[12px] border border-line bg-field p-3 shadow-pop">
          {mine ? (
            <>
              <p className="truncate px-1 text-[13px] font-medium text-ink" title={me?.email}>{name}</p>
              <p className="mt-0.5 px-1 text-[11.5px] text-ink-2">{until ?? t(me ? 'acNoPlan' : asked ? 'acOffline' : 'acLooking')}</p>
              {left && (
                <div className="mt-3 space-y-2 px-1">
                  {left.map(([what, a]) => a && (
                    <div key={what} className="text-[11.5px] text-ink-2">
                      <div className="flex justify-between gap-2"><span>{what}</span><span className="tabular-nums text-ink">{t('acOf').replace('{n}', number(Math.max(0, a.limit - a.used))).replace('{max}', number(a.limit))}</span></div>
                      <div className="mt-1 h-[3px] overflow-hidden rounded-full bg-group-2" aria-hidden="true"><span className="block h-full rounded-full bg-accent" style={{ width: `${Math.max(0, 1 - a.used / a.limit) * 100}%` }} /></div>
                    </div>
                  ))}
                </div>
              )}
              {plan && ownKey && <p className="mt-2 px-1 text-[11.5px] leading-[1.45] text-ink-2">{t('acOwnKey')}</p>}
              {me && on.premium && plan?.id !== 'lifetime' && <button type="button" className={`mt-3 w-full ${plan ? btnSecondary : btnPrimary}`} onClick={() => page('premium')}>{t(plan ? 'acLonger' : 'acBuy')}</button>}
              <div className="mt-2 divide-y divide-ink/15 border-t border-ink/15">
                <div className="py-1"><button type="button" className={line} onClick={() => page('account')}>{t('acManage')}</button></div>
                <div className="py-1"><button type="button" className={line} onClick={() => { void signOut().then(() => { setShown(false); toast.success(t('acSignedOut')); }); }}>{t('acOut')}</button></div>
              </div>
            </>
          ) : waiting ? (
            <div className="text-center">
              {!waiting.computers && <p role="status" className="mx-auto mb-3 mt-1 grid h-[64px] w-[132px] place-items-center rounded-[12px] bg-accent-soft text-[34px] font-semibold tabular-nums tracking-[0.06em] text-accent-ink">{waiting.number}</p>}
              <p className="text-[13px] font-medium text-ink">{waiting.computers ? t('acFull').replace('{n}', String(waiting.computers.length)) : t('acWait')}</p>
              <p className="mt-1 text-[11.5px] leading-[1.45] text-ink-2">{t(waiting.computers ? 'acFullSays' : 'acWaitSays')}</p>
              <div className="mt-3 flex justify-center gap-2">
                <button type="button" className={btnGhost} onClick={() => { trying.current?.abort(); setWaiting(null); }}>{t('acCancel')}</button>
                <button type="button" className={btnSecondary} onClick={() => { if (waiting.computers) page('account'); else open(waiting.url); }}>{t(waiting.computers ? 'acManage' : 'acAgain')}</button>
              </div>
            </div>
          ) : (
            <div className="text-center">
              <p className="text-[12px] leading-[1.45] text-ink-2">{t('acFreeSays')}</p>
              <button type="button" className={`mt-3 w-full justify-center ${googleButton}`} onClick={() => { void start(); }}><GoogleMark />{t('acIn')}</button>
              {problem && <p role="alert" className="mt-2 text-[11.5px] font-medium text-danger">{t(SAYS[problem])}</p>}
            </div>
          )}
          <div className={`flex min-h-7 items-center justify-between gap-3 border-t border-ink/15 px-2 text-[13px] text-ink ${mine ? 'pt-1' : 'mt-3 pt-2'}`}>
            <span>{t('masterSwitch')}</span>
            {master}
          </div>
        </div>
      )}
    </div>
  );
}
