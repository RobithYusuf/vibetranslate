import { useCallback, useEffect, useRef, useState } from 'react';
import toast from 'react-hot-toast';
import { useI18n } from '@/i18n';
import { ACCOUNT, SITE, fetchFeatures, fetchMe, signIn, signOut, signedIn, type Me, type SignIn, type Waiting } from '@/services/account';
import { Badge, Group, Row, Section, btnGhost, btnPrimary, btnSecondary } from './ui';

const SAYS = { refused: 'acRefused', over: 'acOver', closed: 'acClosed', offline: 'acOffline', store: 'acStore' } as const;

/** The account under General: signing in, the plan, what is left of the month. Not there at all while signing in is switched off. */
export default function Account({ open }: { open: (url: string) => void }) {
  const { t, language } = useI18n();
  const [on, setOn] = useState({ login: false, premium: false });
  const [mine, setMine] = useState(signedIn);
  const [me, setMe] = useState<Me | null | undefined>();
  const [asked, setAsked] = useState(false);
  const [waiting, setWaiting] = useState<Waiting | null>(null);
  const [problem, setProblem] = useState<Exclude<SignIn, 'in' | 'cancelled'> | null>(null);
  const trying = useRef<AbortController | null>(null);

  const look = useCallback(() => {
    if (!signedIn()) { setMine(false); setMe(undefined); return; }
    setMine(true);
    void fetchMe().then((m) => { setAsked(true); setMe(m); if (m === null) setMine(false); });
  }, []);
  useEffect(() => { void fetchFeatures().then(setOn); }, [mine]);
  useEffect(() => {
    look();
    // Bought or signed out in the browser: seen when one comes back from there.
    window.addEventListener('focus', look);
    window.addEventListener(ACCOUNT, look);
    return () => { window.removeEventListener('focus', look); window.removeEventListener(ACCOUNT, look); };
  }, [look]);
  useEffect(() => () => trying.current?.abort(), []);
  if (!on.login && !mine) return null;

  const page = (path: string) => open(`${SITE}/${language === 'id' ? 'id/' : ''}${path}/`);
  const start = async () => {
    trying.current?.abort();
    const mineToStop = trying.current = new AbortController();
    setProblem(null);
    const r = await signIn(language, open, setWaiting, mineToStop.signal);
    if (mineToStop.signal.aborted) return;
    setWaiting(null);
    if (r === 'in') { toast.success(t('acSignedIn')); look(); } else if (r !== 'cancelled') setProblem(r);
  };
  const number = (n: number) => n.toLocaleString(language);
  const plan = me?.plan;
  const left = plan && ([[t('freeTranslations'), plan.limits.translate], [t('freeDictations'), plan.limits.transcribe]] as const);

  let row;
  if (mine) row = (
    <Row
      title={<span className="block truncate" title={me?.email}>{me?.email ?? t('acTitle')}</span>}
      badge={plan ? <Badge tone="accent" dot>{plan.name}</Badge> : undefined}
      desc={plan ? plan.until > Date.now() / 1000 + 50 * 365 * 86400 ? t('acLife') : t('acUntil').replace('{plan}', plan.name).replace('{d}', new Date(plan.until * 1000).toLocaleDateString(language, { day: 'numeric', month: 'long', year: 'numeric' })) : me ? t('acNoPlan') : t(asked ? 'acOffline' : 'acLooking')}
      aside={<>
        <button type="button" className={btnGhost} onClick={() => { void signOut().then(() => toast.success(t('acSignedOut'))); }}>{t('acOut')}</button>
        <button type="button" className={btnSecondary} onClick={() => page('account')}>{t('acManage')}</button>
        {me && on.premium && plan?.id !== 'lifetime' && <button type="button" className={plan ? btnSecondary : btnPrimary} onClick={() => page('premium')}>{t(plan ? 'acLonger' : 'acBuy')}</button>}
      </>}
    >
      {left && (
        <div className="mt-2.5 grid grid-cols-2 gap-x-6 gap-y-2">
          {left.map(([name, a]) => a && (
            <div key={name} className="text-[11.5px] text-ink-2">
              <div className="flex justify-between gap-2"><span>{name}</span><span className="tabular-nums text-ink">{t('acOf').replace('{n}', number(Math.max(0, a.limit - a.used))).replace('{max}', number(a.limit))}</span></div>
              <div className="mt-1 h-[3px] overflow-hidden rounded-full bg-group-2" aria-hidden="true"><span className="block h-full rounded-full bg-accent" style={{ width: `${Math.max(0, 1 - a.used / a.limit) * 100}%` }} /></div>
            </div>
          ))}
        </div>
      )}
    </Row>
  );
  else if (waiting) row = (
    <Row
      title={t(waiting.computers ? 'acFull' : 'acWait')} desc={t(waiting.computers ? 'acFullSays' : 'acWaitSays')}
      aside={<>
        <button type="button" className={btnGhost} onClick={() => { trying.current?.abort(); setWaiting(null); }}>{t('acCancel')}</button>
        <button type="button" className={btnSecondary} onClick={() => { if (waiting.computers) page('account'); else open(waiting.url); }}>{t(waiting.computers ? 'acManage' : 'acAgain')}</button>
        {!waiting.computers && <span role="status" className="grid h-10 min-w-[52px] place-items-center rounded-[9px] bg-accent-soft px-3 text-[20px] font-semibold tabular-nums text-accent-ink">{waiting.number}</span>}
      </>}
    />
  );
  else row = (
    <Row title={t('acFree')} desc={t('acFreeSays')} aside={<button type="button" className={btnPrimary} onClick={() => { void start(); }}>{t('acIn')}</button>}>
      {problem && <p role="alert" className="mt-1.5 text-[11.5px] font-medium text-danger">{t(SAYS[problem])}</p>}
    </Row>
  );
  return <Section title={t('acTitle')}><Group>{row}</Group></Section>;
}
