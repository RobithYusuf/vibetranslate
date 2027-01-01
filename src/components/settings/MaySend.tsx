import Toggle from '../Toggle';
import { Row } from './ui';
import { useI18n } from '@/i18n';
import { useAppStore } from '@/stores/appStore';

/** Under a model on this computer: whether the online one may do it when that fails. Off until somebody wants it. */
export default function MaySend() {
  const { t } = useI18n(), on = useAppStore((s) => s.prefs.offlineMaySend), setPref = useAppStore((s) => s.setPref);
  return <Row title={t('offlineMaySend')} desc={t('offlineMaySendDesc')} aside={<Toggle enabled={on} onChange={(v) => setPref('offlineMaySend', v)} label={t('offlineMaySend')} />} />;
}
