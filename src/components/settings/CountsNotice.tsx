import { useEffect } from 'react';
import { Info } from 'lucide-react';
import { useI18n } from '@/i18n';
import { useAppStore } from '@/stores/appStore';
import { Banner, btnGhost, btnSecondary } from '@/components/settings/ui';

/**
 * For people who have the app from before it counted anything: new ones read it on the welcome page. Nothing is counted until
 * this stands in a window they look at, and it stays until they press one of the two. Who chose before is not asked again.
 */
export default function CountsNotice() {
  const { t } = useI18n();
  const { counts, countsNotice } = useAppStore((s) => s.prefs), setPref = useAppStore((s) => s.setPref), due = counts === '' && countsNotice === '';
  useEffect(() => {
    if (!due) return;
    const look = () => { if (document.visibilityState === 'visible' && document.hasFocus()) { setPref('countsNotice', 'shown'); setPref('counts', 'yes'); } };
    look();
    window.addEventListener('focus', look);
    return () => window.removeEventListener('focus', look);
  }, [due, setPref]);
  if (!due && countsNotice !== 'shown') return null;
  const answer = (yes: boolean) => { setPref('counts', yes ? 'yes' : 'no'); setPref('countsNotice', 'done'); };
  return (
    <Banner
      tone="accent"
      icon={Info}
      action={(
        <span className="flex gap-1.5">
          <button type="button" onClick={() => answer(false)} className={btnGhost}>{t('countsStop')}</button>
          <button type="button" onClick={() => answer(true)} className={btnSecondary}>{t('countsFine')}</button>
        </span>
      )}
    >
      {t('countsTold')}
    </Banner>
  );
}
