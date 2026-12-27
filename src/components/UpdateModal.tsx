import { useState } from 'react';
import { Download, RefreshCw, AlertTriangle, ChevronDown, ChevronRight } from 'lucide-react';
import logoMark from '@/assets/logo-mark.png';
import { useI18n } from '@/i18n';
import type { UpdatePhase, UpdateInfo } from '@/hooks/useUpdater';
import Bird from '@/skins/Bird';
import SkinScene from '@/skins/SkinScene';
import { useNoticeDressed, useSkin } from '@/skins/useSkin';
import { btnPrimary, btnSecondary } from './settings/ui';

interface UpdateModalProps {
  phase: UpdatePhase;
  info: UpdateInfo | null;
  progress: number; // 0..1
  stalled?: boolean; // no bytes for 30 s
  error: string | null;
  onInstall: () => void;
  onDismiss: () => void;
  onRetry: () => void;
  onSkip: () => void;
}

// Confirm-before-install update dialog. Never installs silently — the user sees the
// new version + release notes and decides. Shows download progress, then an
// "installing / will restart" state.
export default function UpdateModal({ phase, info, progress, stalled, error, onInstall, onDismiss, onRetry, onSkip }: UpdateModalProps) {
  const { t } = useI18n();
  const [showNotes, setShowNotes] = useState(false);
  const [skin] = useSkin();
  const [dressed] = useNoticeDressed();
  const visible = phase === 'available' || phase === 'downloading' || phase === 'installing' || phase === 'error';
  if (!visible) return null;

  const busy = phase === 'downloading' || phase === 'installing';
  const pct = Math.round(progress * 100);

  // Notes arrive from the manifest as "• line\n• line…" — render as a clean list. A single
  // paragraph (older manifests) falls back to plain text.
  const noteLines = (info?.notes || '')
    .split('\n')
    .map((l) => l.replace(/^[•\-]\s*/, '').trim())
    .filter(Boolean);
  const notesPanel = (
    <div className="bg-group-2 rounded-[8px] px-3.5 py-3 max-h-52 overflow-y-auto">
      <span className="text-[11px] font-semibold text-ink-2 uppercase tracking-[0.04em]">{t('updateWhatsNew')}</span>
      {noteLines.length > 1 ? (
        <ul className="mt-2 space-y-1.5">
          {noteLines.map((line, i) => (
            <li key={i} className="flex gap-2 text-[12.5px] text-ink leading-[1.5]">
              <span className="w-1 h-1 rounded-full bg-accent shrink-0 mt-[8px]" />
              <span>{line}</span>
            </li>
          ))}
        </ul>
      ) : (
        <p className="mt-1.5 text-[12.5px] text-ink whitespace-pre-line leading-[1.5]">
          {info?.notes?.trim() || t('updateGenericNotes')}
        </p>
      )}
    </div>
  );

  const title = phase === 'error' ? t('updateFailed')
    : phase === 'installing' ? t('updateInstalling')
    : phase === 'downloading' ? t('updateDownloading')
    : t('updateAvailable');

  // A sheet anchored under the toolbar (macOS style), over a dimmed window.
  return (
    <div className="vt-fade fixed inset-0 z-[9999] flex justify-center bg-[var(--scrim)] px-6">
      <div
        role="dialog"
        aria-modal="true"
        aria-label={title}
        className="vt-drop mt-[52px] self-start w-full max-w-[440px] bg-group rounded-b-[12px] shadow-sheet overflow-hidden"
      >
        {/* Header, with the picture of the theme and its bird above it */}
        {dressed && (
          <div className="relative h-[116px] overflow-hidden" aria-hidden="true" data-theme="dark" data-skin={skin}>
            <SkinScene skin={skin} lively className="h-full w-full" />
            <Bird skin={skin} body alive className="absolute bottom-[2px] left-1/2 w-[118px] -translate-x-1/2" />
          </div>
        )}
        <div className="flex items-center gap-3.5 px-5 pt-5 pb-4">
          <span className="w-11 h-11 rounded-[10px] bg-group-2 border border-line grid place-items-center shrink-0">
            <img src={logoMark} alt="" className="w-7 h-7 object-contain" draggable={false} />
          </span>
          <div className="flex-1 min-w-0">
            <h2 className="text-[15px] font-semibold text-ink">{title}</h2>
            {info && phase !== 'error' && (
              <p className="text-[12.5px] text-ink-2 mt-0.5">
                v{info.currentVersion} <span className="text-ink-3">→</span> <span className="text-accent-ink font-semibold">v{info.version}</span>
              </p>
            )}
          </div>
          {phase === 'error'
            ? <AlertTriangle size={19} className="text-danger shrink-0" />
            : busy
              ? <RefreshCw size={18} className="text-accent animate-spin shrink-0" />
              : <Download size={19} className="text-accent shrink-0" />}
        </div>

        {/* Body */}
        <div className="px-5 pb-5">
          {phase === 'available' && info && notesPanel}

          {phase === 'downloading' && (
            <div className="space-y-3">
              <div>
                <div className="h-1.5 w-full rounded-full bg-group-2 overflow-hidden">
                  <div className="h-full bg-accent rounded-full transition-[width] duration-200" style={{ width: `${pct || 4}%` }} />
                </div>
                <p className="mt-2 text-[12px] text-ink-2 tabular-nums">{pct > 0 ? `${pct}%` : t('updateStarting')}</p>
                {stalled && (
                  <p className="mt-1.5 text-[12px] text-warn">
                    {t('updateSlow')} {t('updateManualHint')}
                  </p>
                )}
              </div>
              {/* Something to read while waiting: a small toggle revealing the release notes */}
              {info?.notes && (
                <div className="space-y-2">
                  <button
                    type="button"
                    onClick={() => setShowNotes((v) => !v)}
                    className="flex items-center gap-1 text-[12px] text-ink-2 hover:text-ink transition-colors"
                  >
                    {showNotes ? <ChevronDown size={13} /> : <ChevronRight size={13} />}
                    {t('updateWhatsNew')}
                  </button>
                  {showNotes && notesPanel}
                </div>
              )}
            </div>
          )}

          {phase === 'installing' && (
            <p className="text-[12.5px] text-ink-2">{t('updateRestartNote')}</p>
          )}

          {phase === 'error' && (
            <div className="bg-danger-soft rounded-[8px] px-3.5 py-3">
              <p className="text-[12.5px] text-danger break-words">{error || 'Unknown error'}</p>
              <p className="mt-1 text-[11.5px] text-ink-2">{t('updateManualHint')}</p>
            </div>
          )}
        </div>

        {/* Footer */}
        {(phase === 'available' || phase === 'error' || phase === 'downloading') && (
          <div className="flex items-center gap-2 px-5 py-3 bg-group-2/70 border-t border-line">
            {phase === 'available' && (
              <button onClick={onSkip} className="mr-auto text-[12.5px] text-ink-2 hover:text-ink transition-colors">
                {t('updateSkip')}
              </button>
            )}
            <button onClick={onDismiss} className={`${phase !== 'available' ? 'ml-auto ' : ''}${btnSecondary}`}>
              {phase === 'error' ? t('updateClose') : phase === 'downloading' ? t('updateHide') : t('updateLater')}
            </button>
            {phase === 'error' && (
              <button onClick={onRetry} className={btnPrimary}>
                <RefreshCw size={13} /> {t('updateRetry')}
              </button>
            )}
            {phase === 'available' && (
              <button onClick={onInstall} className={btnPrimary}>
                <Download size={14} /> {t('updateNow')}
              </button>
            )}
          </div>
        )}
      </div>
    </div>
  );
}
