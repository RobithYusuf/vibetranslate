import { useRef, useState } from 'react';
import { getVersion } from '@tauri-apps/api/app';
import { emit } from '@tauri-apps/api/event';
import toast from 'react-hot-toast';
import { useI18n } from '@/i18n';
import { loadSettings, saveSettings } from '@/services/storage';
import type { Settings } from '@/types';
import { SETTINGS_REPLACED, settingsFromFile, settingsToFile, withSettings } from '@/utils/settingsFile';
import { useSaving } from './FilesTab';
import { btnPrimary, btnGhost, btnSecondary, Row } from './ui';

type Saved = Record<string, unknown>;
const MOST = 2_000_000;

/** The settings saved to a file and opened from one. */
export default function SettingsFile() {
  const { t } = useI18n();
  const { save, note } = useSaving();
  const input = useRef<HTMLInputElement | null>(null);
  const [found, setFound] = useState<Saved | null>(null);
  const [wrong, setWrong] = useState(false);

  const write = async () => {
    setFound(null);
    setWrong(false);
    const now = ((await loadSettings()) ?? {}) as unknown as Saved;
    const version = await getVersion().catch(() => '');
    await save('VibeTranslate-settings.json', new TextEncoder().encode(settingsToFile(now, version)));
  };
  const read = async (file: File | undefined) => {
    if (!file) return;
    const settings = file.size <= MOST ? settingsFromFile(await file.text()) : null;
    setFound(settings);
    setWrong(!settings);
  };
  const use = async () => {
    if (!found) return;
    const now = ((await loadSettings()) ?? {}) as unknown as Saved;
    await saveSettings(withSettings(now, found) as unknown as Settings);
    setFound(null);
    window.dispatchEvent(new Event(SETTINGS_REPLACED));
    void emit('settings-changed').catch(() => {});
    toast.success(t('settingsFileUsed'));
  };

  return (
    <Row
      title={t('settingsFile')}
      desc={t('settingsFileDesc')}
      aside={(
        <>
          <button type="button" onClick={() => void write()} className={btnSecondary}>{t('settingsFileSave')}</button>
          <button type="button" onClick={() => input.current?.click()} className={btnSecondary}>{t('settingsFileOpen')}</button>
          <input ref={input} type="file" accept=".json,application/json" className="hidden" aria-label={t('settingsFileOpen')} onChange={(e) => { void read(e.target.files?.[0]); e.target.value = ''; }} />
        </>
      )}
    >
      {found ? (
        <div className="mt-2.5 flex items-center gap-2 rounded-[8px] bg-group-2 px-3 py-2" role="alert">
          <span className="min-w-0 flex-1 text-[12.5px] text-ink">{t('settingsFileAsk')}</span>
          <button type="button" onClick={() => setFound(null)} className={btnGhost}>{t('cancel')}</button>
          <button type="button" onClick={() => void use()} className={btnPrimary}>{t('settingsFileUse')}</button>
        </div>
      ) : wrong ? <p className="mt-1.5 text-[12px] text-warn" role="alert">{t('settingsFileWrong')}</p>
        : note ? <div className="mt-1.5">{note}</div> : null}
    </Row>
  );
}
