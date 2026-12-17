import { useEffect, useState, useCallback, useRef } from 'react';
import { listen, emit } from '@tauri-apps/api/event';
import { Check, X } from 'lucide-react';
import logoMark from '@/assets/logo-mark.png';
import { useI18n } from '@/i18n';
import { useAppStore } from '@/stores/appStore';
import { LANGUAGES } from '@/utils/constants';

export default function LoadingOverlay() {
  // Enable macOS rounded corners on mount (only on macOS)
  useEffect(() => {
    const isMac = navigator.platform.toUpperCase().indexOf('MAC') >= 0;
    if (isMac) {
      const moduleName = '@cloudworxx/tauri-plugin-mac-rounded-corners';
      import(/* @vite-ignore */ moduleName)
        .then((mod) => {
          mod.enableModernWindowStyle({ cornerRadius: 12 }).catch(() => {});
        })
        .catch(() => {});
    }
  }, []);
  const { t } = useI18n();
  const targetLang = useAppStore((st) => st.targetLang);
  const [dots, setDots] = useState('');
  const [status, setStatus] = useState<'loading' | 'done' | 'error'>('loading');
  const [errorHint, setErrorHint] = useState('');
  const [isEnhancing, setIsEnhancing] = useState(false);
  const [elapsedTime, setElapsedTime] = useState(0);
  const startTimeRef = useRef<number>(Date.now());
  const timerRef = useRef<ReturnType<typeof setInterval> | null>(null);

  // Reset function to clear and restart timer
  const resetTimer = useCallback(() => {
    startTimeRef.current = Date.now();
    setElapsedTime(0);
    setStatus('loading');
  }, []);

  // Animated dots
  useEffect(() => {
    const interval = setInterval(() => {
      setDots(d => d.length >= 3 ? '' : d + '.');
    }, 250);
    return () => clearInterval(interval);
  }, []);

  // Elapsed time counter - properly managed with ref
  useEffect(() => {
    // Clear any existing timer
    if (timerRef.current) {
      clearInterval(timerRef.current);
      timerRef.current = null;
    }
    
    if (status !== 'loading') return;
    
    timerRef.current = setInterval(() => {
      // Tenths of a second: the design shows "2.4s".
      const elapsed = Math.floor((Date.now() - startTimeRef.current) / 100) / 10;
      setElapsedTime(elapsed);
    }, 100);
    
    return () => {
      if (timerRef.current) {
        clearInterval(timerRef.current);
        timerRef.current = null;
      }
    };
  }, [status]);

  // Listen for loading events from main window
  useEffect(() => {
    const unlistenStatus = listen<{ status: string; isEnhancing?: boolean; message?: string }>('loading-status', (event) => {
      if (event.payload.status === 'done') {
        setStatus('done');
      } else if (event.payload.status === 'error') {
        setStatus('error');
        setErrorHint(event.payload.message || '');
      } else {
        // Reset everything for new loading
        setErrorHint('');
        resetTimer();
      }
      
      if (event.payload.isEnhancing !== undefined) {
        setIsEnhancing(event.payload.isEnhancing);
      }
    });

    // Also listen for show event to reset timer
    const unlistenShow = listen('loading-show', () => {
      resetTimer();
    });

    return () => {
      unlistenStatus.then(fn => fn());
      unlistenShow.then(fn => fn());
    };
  }, [resetTimer]);

  // Cancel handler
  const handleCancel = useCallback(async () => {
    await emit('translation-cancel');
  }, []);

  // Escape key to cancel
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && status === 'loading') {
        handleCancel();
      }
    };
    
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [status, handleCancel]);

  const isSuccess = status === 'done';
  const isError = status === 'error';
  const isLoading = status === 'loading';

  const getLoadingText = () => {
    if (isSuccess) return t('loadingDone');
    if (isError) return t('loadingFailed');
    return `${isEnhancing ? t('loadingEnhancing') : t('loadingTranslating')}${dots}`;
  };
  const targetName = LANGUAGES.find((l) => l.code === targetLang)?.name ?? '';
  const secs = `${elapsedTime.toFixed(1)}s`;

  // Progress ring around the logo tile: an accent arc spinning while working, a full ring in
  // the result colour once done.
  const ring = isError ? 'rgb(var(--c-danger))' : 'rgb(var(--c-accent))';

  return (
    <div className="h-screen w-screen flex items-center justify-center bg-hud-solid text-hud-ink overflow-hidden select-none">
      <div className="flex flex-col items-center gap-1.5 px-3 py-3">
        <div className="relative w-[60px] h-[60px] flex items-center justify-center">
          <svg className={`absolute inset-0 w-[60px] h-[60px] ${isLoading ? 'animate-spin' : ''}`} viewBox="0 0 60 60" aria-hidden="true">
            <circle cx="30" cy="30" r="27" fill="none" stroke="rgb(var(--c-line))" strokeWidth="3" opacity={isLoading ? 1 : 0} />
            <circle
              cx="30" cy="30" r="27" fill="none" stroke={ring} strokeWidth="3" strokeLinecap="round"
              strokeDasharray={isLoading ? '42 170' : '170 0'}
              style={{ transition: 'stroke-dasharray 320ms cubic-bezier(0.2, 0, 0, 1), stroke 200ms' }}
              transform="rotate(-90 30 30)"
            />
          </svg>
          <span className="relative z-10 w-9 h-9 rounded-[9px] bg-[#E3E3E6] grid place-items-center">
            <img src={logoMark} alt="VibeTranslate" className="w-6 h-6 object-contain" draggable={false} />
          </span>
          {isSuccess && (
            <span className="vt-badge absolute bottom-0 right-0 z-20 w-[18px] h-[18px] rounded-full bg-accent text-accent-on ring-2 ring-[rgb(var(--c-hud-solid))] grid place-items-center">
              <Check size={11} strokeWidth={3} />
            </span>
          )}
          {isError && (
            <span className="vt-badge absolute bottom-0 right-0 z-20 w-[18px] h-[18px] rounded-full bg-danger text-white ring-2 ring-[rgb(var(--c-hud-solid))] grid place-items-center">
              <X size={11} strokeWidth={3} />
            </span>
          )}
        </div>

        <div className="text-center mt-1">
          <div key={status} className={`vt-swap text-[12.5px] font-semibold ${isError ? 'text-danger' : ''}`}>{getLoadingText()}</div>
          {isError && errorHint && (
            <div className="text-[10.5px] text-hud-2 leading-snug mt-0.5 max-w-[134px]">{errorHint}</div>
          )}
          {isLoading && elapsedTime > 0 && (
            <div className="text-[11px] text-hud-2 tabular-nums mt-0.5">{secs}</div>
          )}
          {isSuccess && (
            <div className="text-[11px] text-hud-2 tabular-nums mt-0.5">{targetName ? `${targetName} · ${secs}` : secs}</div>
          )}
        </div>

        {/* Cancel button - show after 2 seconds */}
        {isLoading && elapsedTime >= 2 && (
          <button
            onClick={handleCancel}
            className="px-2.5 h-[20px] text-[11px] text-hud-2 bg-hud-ink/[0.06] hover:bg-hud-ink/[0.1] hover:text-hud-ink rounded-full transition-colors"
          >
            {t('cancel')}
          </button>
        )}
      </div>
    </div>
  );
}
