import { useState } from 'react';
import { AlertTriangle, Check, CheckCircle2, Copy, Download, ExternalLink, FolderOpen, Loader2, RefreshCw, Send } from 'lucide-react';
import logo from '@/assets/logo.png';
import APP_CONFIG from '@/config';
import { useI18n } from '@/i18n';
import { diagClear, diagOpenFolder, diagReport } from '@/services/diag';
import { useAppStore } from '@/stores/appStore';
import { getDeviceId } from '@/utils/deviceId';
import { openShell } from '@/utils/openShell';
import Toggle from '../Toggle';
import { btnGhost, btnPrimary, btnSecondary, fieldClass, Group, Row, Section } from './ui';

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

/** Settings › About: the version, what is sent, and a report when something went wrong.
 *  All of it fits the window as it opens: 820 px high, a warning on top included. */
export default function AboutTab({ appVersion, update, checkingUpdate, onCheck, onWhatsNew, onHistory, report }: {
  appVersion: string;
  update?: { waiting: string | null; checkedAt: number | null; show: () => void };
  checkingUpdate: boolean;
  onCheck?: () => void;
  onWhatsNew: () => void;
  onHistory: () => void;
  report: ReturnType<typeof useProblemReport>;
}) {
  const { t } = useI18n();
  const { uiLanguage, autoUpdateCheck, setAutoUpdateCheck } = useAppStore();
  return (
    <div className="space-y-6">
      <Section>
        <Group>
          <div className="flex flex-wrap items-center gap-x-3.5 gap-y-2.5 px-3.5 py-3.5">
            <img src={logo} alt="" className="h-11 w-11 shrink-0 rounded-[11px]" draggable={false} />
            <div className="min-w-[180px] flex-1">
              <div className="font-brand text-[15px] font-bold leading-tight text-ink">VibeTranslate</div>
              <div className="mt-0.5 text-[12px] text-ink-2">
                {t('versionLabel').replace('{v}', appVersion)}
                {(update?.waiting || update?.checkedAt) && ` · ${update.waiting ? t('aboutWaiting').replace('{v}', update.waiting) : t('aboutLatest')}`}
              </div>
            </div>
            <div className="flex shrink-0 gap-2">
              <button onClick={onWhatsNew} className={btnSecondary}>{t('whatsNew')}</button>
              {update?.waiting ? (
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
          <Row
            title={t('autoUpdateLabel')}
            desc={update?.checkedAt ? t('aboutChecked').replace('{when}', new Date(update.checkedAt).toLocaleString(uiLanguage, { day: 'numeric', month: 'long', hour: '2-digit', minute: '2-digit' })) : t('autoUpdateDesc')}
            aside={<Toggle enabled={autoUpdateCheck} onChange={setAutoUpdateCheck} label={t('autoUpdateLabel')} />}
          />
          <div className="flex flex-wrap gap-2 px-3.5 py-2.5">
            {([
              ['aboutSite', 'aboutSiteDesc', 'https://vibetranslate.web.id'],
              ['aboutCode', 'aboutCodeDesc', 'https://github.com/RobithYusuf/vibetranslate'],
              ['aboutParts', 'aboutPartsDesc', 'https://github.com/RobithYusuf/vibetranslate/blob/main/src-tauri/resources/THIRD-PARTY-NOTICES.md'],
            ] as const).map(([title, desc, url]) => (
              <button key={title} onClick={() => { void openShell(url); }} title={t(desc)} className={btnSecondary}>{t(title)}<ExternalLink size={13} /></button>
            ))}
          </div>
        </Group>
      </Section>

      <Section title={t('aboutData')}>
        <Group>
          <Row title={t('aboutSent')} desc={t('aboutSentDesc')} />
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
