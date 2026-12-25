import { useCallback, useEffect, useState } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { X } from 'lucide-react';
import { useI18n } from '@/i18n';
import { useAppStore } from '@/stores/appStore';
import { MAX_QUIET_APPS, type QuietApp } from '@/utils/quietApps';
import Select from '../Select';
import { Row } from './ui';

/** Apps in which the shortcuts stand aside (src-tauri/src/quiet_apps.rs): chosen from those that are open. */
export default function QuietApps() {
  const { t } = useI18n();
  const list = useAppStore((s) => s.prefs.quietApps);
  const setPref = useAppStore((s) => s.setPref);
  const [open, setOpen] = useState<QuietApp[]>([]);
  const look = useCallback(() => { void invoke<QuietApp[]>('open_apps').then(setOpen).catch(() => {}); }, []);
  // The app is often opened only now, on the way here.
  useEffect(() => {
    look();
    window.addEventListener('focus', look);
    return () => window.removeEventListener('focus', look);
  }, [look]);
  const more = open.filter((a) => !list.some((q) => q.id === a.id));
  return (
    <Row
      title={t('quietApps')}
      desc={t('quietAppsDesc')}
      aside={list.length < MAX_QUIET_APPS && (
        <Select
          value=""
          placeholder={t('quietAppsAdd')}
          ariaLabel={t('quietAppsAdd')}
          onChange={(id) => { const app = open.find((a) => a.id === id); if (app) setPref('quietApps', [...list, app]); }}
          options={more.map((a) => ({ value: a.id, label: a.name }))}
          className="w-[220px]"
          maxHeight={260}
          searchable
        />
      )}
    >
      {list.length > 0 && (
        <ul className="mt-2 flex flex-wrap gap-1.5">
          {list.map((a) => (
            <li key={a.id} className="flex h-7 max-w-full items-center gap-1 rounded-[7px] bg-group-2 pl-2.5 pr-1 text-[12.5px] text-ink">
              <span className="truncate">{a.name}</span>
              <button type="button" onClick={() => setPref('quietApps', list.filter((q) => q.id !== a.id))} aria-label={t('quietAppsRemove').replace('{name}', a.name)} title={t('quietAppsRemove').replace('{name}', a.name)} className="grid h-5 w-5 shrink-0 place-items-center rounded-[5px] text-ink-3 transition-colors hover:bg-ink/[0.08] hover:text-danger">
                <X size={12} />
              </button>
            </li>
          ))}
        </ul>
      )}
    </Row>
  );
}
