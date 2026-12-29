import { useState } from 'react';
import { useI18n } from '@/i18n';
import { useAppStore } from '@/stores/appStore';
import { Group, btnPrimary, btnSecondary } from './ui';

const FIRST = 'vt-first-day';
/** Not on the first day: whoever has just installed it has nothing to tell yet, and other things to look at. */
function knowsUs(): boolean {
  try {
    const today = new Date().toDateString(), first = localStorage.getItem(FIRST);
    if (!first) localStorage.setItem(FIRST, today);
    return !!first && first !== today;
  } catch {
    return false;
  }
}

/** Asked once, on the first page: may we know how often each feature is used? Without a yes nothing is counted. */
export default function AskForCounts() {
  const { t } = useI18n();
  const counts = useAppStore((s) => s.prefs.counts), setPref = useAppStore((s) => s.setPref);
  const [ask] = useState(knowsUs);
  if (!ask || counts !== '') return null;
  return (
    <Group>
      <div className="flex flex-wrap items-center gap-x-4 gap-y-3 px-3.5 py-3">
        <div className="min-w-[280px] flex-1">
          <p className="text-[13px] font-medium text-ink">{t('countsAsk')}</p>
          <p className="mt-0.5 text-[12px] leading-[1.45] text-ink-2 text-pretty">{t('countsAskDesc')}</p>
        </div>
        <div className="flex shrink-0 gap-2">
          <button type="button" onClick={() => setPref('counts', 'no')} className={btnSecondary}>{t('countsNo')}</button>
          <button type="button" onClick={() => setPref('counts', 'yes')} className={btnPrimary}>{t('countsYes')}</button>
        </div>
      </div>
    </Group>
  );
}
