import { useEffect, useState } from 'react';
import toast from 'react-hot-toast';
import { invoke } from '@tauri-apps/api/core';
import { AlertTriangle, Check, CheckCircle2, Copy, Download, FolderOpen, Globe, Loader2, RefreshCw, Send } from 'lucide-react';
import logo from '@/assets/logo.png';
import APP_CONFIG from '@/config';
import { useI18n } from '@/i18n';
import { diagClear, diagOpenFolder, diagReport } from '@/services/diag';
import { usePackaged } from '@/services/packaged';
import { removeCompanion, type Companion } from '@/services/companion';
import { useAppStore } from '@/stores/appStore';
import { getDeviceId } from '@/utils/deviceId';
import { openShell } from '@/utils/openShell';
import Toggle from '../Toggle';
import { btnDanger, btnGhost, btnPrimary, btnSecondary, fieldClass, Group, Row, Section } from './ui';

/** Copy or send the safe event log (src-tauri/src/diag.rs). Kept by Settings: what somebody has written is still there
 *  when they come back from another page. */
export function useProblemReport(perms: { accessibility: boolean; microphone: string } | null) {
  const [diagNote, setDiagNote] = useState('');
  const [diagState, setDiagState] = useState<'idle' | 'sending' | 'copied' | 'failed' | 'limit'>('idle');
  const [diagRefId, setDiagRefId] = useState('');
  const diagHeader = () => {
    const st = useAppStore.getState();
    return [
      `provider=${st.provider} engine=${st.voiceSttEngine} live=${st.voiceLiveMode} hold=${st.voiceHoldToTalk} autostop=${st.voiceAutoStop}`,
      `lang=${st.sourceLang}->${st.targetLang} voice=${st.prefs.voiceFrom || 'same'}->${st.prefs.voiceTo || 'same'} ui=${st.uiLanguage}`,
      perms ? `accessibility=${perms.accessibility ? 'granted' : 'missing'} mic=${perms.microphone}` : '',
    ].filter(Boolean).join('\n');
  };
  const copyDiagnostics = async () => {
    try {
      const report = await diagReport(diagHeader());
      await navigator.clipboard.writeText(diagNote.trim() ? `Note: ${diagNote.trim()}\n${report}` : report);
      setDiagState('copied');
      setTimeout(() => setDiagState('idle'), 2000);
    } catch {
      setDiagState('failed');
    }
  };
  const sendDiagnostics = async () => {
    setDiagState('sending');
    setDiagRefId('');
    // Manual timeout: AbortSignal.timeout() is missing from the WebKit on older macOS.
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 15000);
    try {
      const report = await diagReport(diagHeader());
      const res = await fetch(`${APP_CONFIG.API_URL}/api/diagnostics`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Device-Id': getDeviceId() },
        body: JSON.stringify({ report, note: diagNote.trim() }),
        signal: ctrl.signal,
      });
      if (res.status === 429) { setDiagState('limit'); return; }
      const data = await res.json().catch(() => ({})) as { id?: string };
      if (!res.ok || !data.id) throw new Error(`HTTP ${res.status}`);
      setDiagRefId(data.id);
      setDiagNote('');
      setDiagState('idle');
    } catch (err) {
      console.warn('[Diagnostics] send failed:', err);
      setDiagState('failed');
    } finally {
      clearTimeout(timer);
    }
  };
  return { diagNote, setDiagNote, diagState, diagRefId, setDiagRefId, copyDiagnostics, sendDiagnostics };
}

/** A program that was fetched beside the app: which one it is, and the way to be rid of it. */
function CompanionRow({ companion }: { companion: Companion }) {
  const { t, language } = useI18n(), [sure, setSure] = useState(false), name = companion.title[language] ?? companion.title.en;
  const remove = () => { setSure(false); removeCompanion().then(() => { toast.success(t('cgRemoved').replace('{name}', name)); }, (e) => { toast.error(t(/busy/.test(String(e)) ? 'cgBusy' : 'cgNotRemoved')); }); };
  return (
    <Row title={sure ? t('cgRemove').replace('{name}', name) : name} desc={sure ? t('cgRemoveSays') : t('cgVersion').replace('{v}', companion.there ?? '')} aside={sure
      ? <><button type="button" className={btnSecondary} onClick={() => setSure(false)}>{t('cancel')}</button><button type="button" className={btnDanger} onClick={remove}>{t('cgRemoveYes')}</button></>
      : <button type="button" className={`${btnSecondary} hover:text-danger`} onClick={() => setSure(true)}>{t('cgRemoveYes')}</button>} />
  );
}

/** Settings › About: the version, what is sent, and a report when something went wrong.
 *  All of it fits the window as it opens: 820 px high, a warning on top included. */
export default function AboutTab({ appVersion, companion, update, checkingUpdate, onCheck, onWhatsNew, onHistory, report }: {
  appVersion: string;
  companion: Companion | null;
  update?: { waiting: string | null; checkedAt: number | null; show: () => void };
  checkingUpdate: boolean;
  onCheck?: () => void;
  onWhatsNew: () => void;
  onHistory: () => void;
  report: ReturnType<typeof useProblemReport>;
}) {
  const { t } = useI18n();
  const { uiLanguage, autoUpdateCheck, setAutoUpdateCheck, setPref } = useAppStore(), counts = useAppStore((s) => s.prefs.counts);
  const packaged = usePackaged();
  // Looked at while this page is open, and only then.
  const [weight, setWeight] = useState<{ memory: number; processor: number } | null>(null);
  useEffect(() => {
    let over = false;
    const look = () => void invoke<{ memory: number; processor: number }>('app_weight').then((w) => { if (!over) setWeight(w); }).catch(() => {});
    look();
    const timer = setInterval(look, 5000);
    return () => { over = true; clearInterval(timer); };
  }, []);
  return (
    <div className="space-y-6">
      <Section footnote={weight && t('aboutWeight').replace('{mb}', String(weight.memory)).replace('{cpu}', weight.processor.toLocaleString(uiLanguage))}>
        <Group>
          <div className="flex flex-wrap items-center gap-x-3.5 gap-y-2.5 px-3.5 py-3.5">
            <img src={logo} alt="" className="h-11 w-11 shrink-0 rounded-[11px]" draggable={false} />
            <div className="min-w-[180px] flex-1">
              <div className="flex items-center gap-1">
                <span className="font-brand text-[15px] font-bold leading-tight text-ink">VibeTranslate</span>
                <button type="button" onClick={() => { void openShell('https://vibetranslate.web.id'); }} title={t('aboutSite')} aria-label={t('aboutSite')} className="vt-press -my-1 grid h-6 w-6 place-items-center rounded-[6px] text-ink-3 hover:bg-group-2 hover:text-accent-ink">
                  <Globe size={14} />
                </button>
              </div>
              <div className="mt-0.5 text-[12px] text-ink-2">
                {t('versionLabel').replace('{v}', appVersion)}
                {(update?.waiting || update?.checkedAt) && `, ${update.waiting ? t('aboutWaiting').replace('{v}', update.waiting) : t('aboutLatest')}`}
              </div>
            </div>
            <div className="flex shrink-0 gap-2">
              <button onClick={onWhatsNew} className={btnSecondary}>{t('whatsNew')}</button>
              {packaged !== false ? null : update?.waiting ? (
                <button onClick={update.show} className={btnPrimary}><Download size={13} />{t('updateNow')}</button>
              ) : (
                <button onClick={onCheck} disabled={checkingUpdate || !onCheck} className={btnSecondary}>
                  <RefreshCw size={13} className={checkingUpdate ? 'animate-spin' : ''} />
                  {checkingUpdate ? t('checkingUpdate') : t('checkForUpdates')}
                </button>
              )}
            </div>
          </div>
          <p className="px-3.5 py-3 text-[13px] leading-[1.55] text-ink-2 text-pretty">{t('aboutApp')}</p>
          {packaged ? <Row title={t('storeUpdates')} desc={t('storeUpdatesDesc')} /> : <Row
            title={t('autoUpdateLabel')}
            desc={update?.checkedAt ? t('aboutChecked').replace('{when}', new Date(update.checkedAt).toLocaleString(uiLanguage, { day: 'numeric', month: 'long', hour: '2-digit', minute: '2-digit' })) : t('autoUpdateDesc')}
            aside={<Toggle enabled={autoUpdateCheck} onChange={setAutoUpdateCheck} label={t('autoUpdateLabel')} />}
          />}
          {companion && companion.there !== null && <CompanionRow companion={companion} />}
        </Group>
      </Section>

      <Section title={t('aboutData')}>
        <Group>
          <Row title={t('aboutSent')} desc={t('aboutSentDesc')} />
          <Row title={t('countsTitle')} desc={t('countsDesc')} aside={<Toggle enabled={counts === 'yes'} onChange={(on) => setPref('counts', on ? 'yes' : 'no')} label={t('countsTitle')} />} />
          <Row title={t('tabHistory')} desc={t('aboutHistoryDesc')} aside={<button onClick={onHistory} className={btnSecondary}>{t('aboutOpenHistory')}</button>} />
        </Group>
      </Section>

      {/* Diagnostics: report a problem with the safe event log. */}
      <Section title={t('reportProblem')} footnote={t('diagDesc')}>
        <Group>
          <div className="p-3.5 space-y-3">
            <textarea
              value={report.diagNote}
              onChange={(e) => report.setDiagNote(e.target.value.slice(0, 2000))}
              placeholder={t('diagNotePlaceholder')}
              rows={2}
              className={`${fieldClass} h-auto py-2 resize-none leading-[1.45]`}
            />
            <div className="flex flex-wrap items-center gap-2">
              <button onClick={() => { void report.sendDiagnostics(); }} disabled={report.diagState === 'sending'} className={btnPrimary}>
                {report.diagState === 'sending' ? <Loader2 size={13} className="animate-spin" /> : <Send size={13} />}
                {report.diagState === 'sending' ? t('diagSending') : t('diagSend')}
              </button>
              <button onClick={() => { void report.copyDiagnostics(); }} className={btnSecondary}>
                {report.diagState === 'copied' ? <Check size={13} /> : <Copy size={13} />}
                {report.diagState === 'copied' ? t('diagCopied') : t('diagCopy')}
              </button>
              <button onClick={() => { void diagOpenFolder().catch(() => {}); }} className={btnSecondary}>
                <FolderOpen size={13} /> {t('diagOpenFolder')}
              </button>
              <button onClick={() => { void diagClear().catch(() => {}); report.setDiagRefId(''); }} className={btnGhost}>
                {t('diagClear')}
              </button>
            </div>
            {report.diagRefId && (
              <div className="flex items-center gap-2 rounded-[8px] bg-accent-soft px-3 py-2 text-[12.5px] text-accent-ink">
                <CheckCircle2 size={14} className="shrink-0" />
                <span>{t('diagSent')}</span>
                <span className="font-mono font-semibold select-all">{report.diagRefId}</span>
              </div>
            )}
            {(report.diagState === 'failed' || report.diagState === 'limit') && (
              <div className="flex items-center gap-2 rounded-[8px] bg-warn-soft px-3 py-2 text-[12.5px] text-warn">
                <AlertTriangle size={14} className="shrink-0" /> {t(report.diagState === 'limit' ? 'diagSendLimit' : 'diagSendFailed')}
              </div>
            )}
          </div>
        </Group>
      </Section>
    </div>
  );
}
