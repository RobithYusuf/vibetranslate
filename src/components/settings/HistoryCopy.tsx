import { useEffect, useState } from 'react';
import { ExternalLink } from 'lucide-react';
import toast from 'react-hot-toast';
import Toggle from '../Toggle';
import { Badge, Row, btnPrimary, btnSecondary } from './ui';
import { useI18n } from '@/i18n';
import { OPEN_ACCOUNT, SITE, fetchFeatures, plansPage } from '@/services/account';
import { COPY, beginCopy, copyHistory, copyState, endCopy } from '@/services/historyCopy';
import { openShell } from '@/utils/openShell';

/** One's history on the website: switching it on and off. It stands on the account page there. Only shown while the server has it. */
export default function HistoryCopy() {
  const { t, language } = useI18n();
  const [there, setThere] = useState(false), [state, setState] = useState(copyState), [busy, setBusy] = useState(false), [asks, setAsks] = useState<'plan' | 'off' | null>(null);
  useEffect(() => { void fetchFeatures().then((f) => setThere(f.sync)); }, []);
  useEffect(() => {
    const look = () => setState(copyState());
    window.addEventListener(COPY, look); window.addEventListener('storage', look);
    return () => { window.removeEventListener(COPY, look); window.removeEventListener('storage', look); };
  }, []);
  // Who has it on must always be able to switch it off.
  if (!there && !state) return null;

  const begin = async () => {
    setBusy(true);
    const r = await beginCopy().finally(() => setBusy(false));
    if (r === 'on') { setAsks(null); void copyHistory(); } else if (r === 'signedOut') window.dispatchEvent(new Event(OPEN_ACCOUNT));
    else if (r === 'plan') setAsks(r); else toast.error(t(r === 'closed' ? 'hcClosed' : 'hcOffline'));
  };
  const end = async () => { setBusy(true); const ended = await endCopy().finally(() => setBusy(false)); setAsks(null); if (ended === 'gone') toast.success(t('hcGone')); else if (ended === 'stopped') toast(t('hcStopped'), { duration: 7000 }); else toast.error(t('hcOffline')); };
  const says = !state ? 'hcDesc' : state.missed ? (state.missed.why === 'plan' ? 'hcOver' : 'hcFull') : state.done ? 'hcDone' : 'hcBusy';

  return (
    <Row
      title={t('hcTitle')} desc={t(says)} badge={!state && <Badge>{t('hcBadge')}</Badge>}
      aside={(
        <>
          {state && asks !== 'off' && <button type="button" className={btnSecondary} onClick={() => void openShell(`${SITE}/${language === 'id' ? 'id/' : ''}account/#history`)}><ExternalLink size={13} /> {t('hcOpen')}</button>}
          <Toggle enabled={!!state} disabled={busy} onChange={(on) => { if (on) void begin(); else setAsks('off'); }} label={t('hcTitle')} />
        </>
      )}
    >
      {asks && (asks === 'off') === !!state && (
        <div className="mt-2.5 flex flex-wrap items-center gap-2 text-[12px] text-ink-2">
          <span className="min-w-0 flex-1 basis-40">{t(asks === 'off' ? 'hcSure' : 'hcPlan')}</span>
          {asks === 'plan' ? <button type="button" className={btnPrimary} onClick={() => void openShell(plansPage(language))}>{t('hcSee')}</button> : (
            <>
              <button type="button" className={btnSecondary} onClick={() => setAsks(null)}>{t('cancel')}</button>
              <button type="button" className={`${btnSecondary} text-danger`} disabled={busy} onClick={() => void end()}>{t('hcOff')}</button>
            </>
          )}
        </div>
      )}
    </Row>
  );
}
