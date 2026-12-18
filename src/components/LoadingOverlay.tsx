import { useEffect, useState, useCallback, useRef } from 'react';
import { listen, emit } from '@tauri-apps/api/event';
import { invoke } from '@tauri-apps/api/core';
import { X } from 'lucide-react';
import { useI18n } from '@/i18n';
import { useAppStore } from '@/stores/appStore';
import { LANGUAGES } from '@/utils/constants';
import { VoiceBloom } from '@/components/VoiceBloom';
import { isMac } from '@/utils/helpers';

type Status = 'loading' | 'done' | 'error';

/** What show_loading made of the window: the capsule, or a shape in the notch. */
interface Layout { notch: boolean; notchWidth: number; notchHeight: number; wing: number }
const CAPSULE: Layout = { notch: false, notchWidth: 0, notchHeight: 0, wing: 0 };

/**
 * The "translating" HUD: a small capsule in the middle of the active screen while a shortcut
 * translation (or enhance) runs. It shares the voice popup's mark (VoiceBloom), so working and
 * finished read the same in both. The window itself is rounded natively (show_loading); the
 * page paints the capsule and its hairline edge.
 */
export default function LoadingOverlay() {
  const { t } = useI18n();
  const targetLang = useAppStore((st) => st.targetLang);
  const [status, setStatus] = useState<Status>('loading');
  const [errorHint, setErrorHint] = useState('');
  const [isEnhancing, setIsEnhancing] = useState(false);
  const [elapsed, setElapsed] = useState(0);
  // Bumped on every show: re-keys the capsule so its entrance plays each time (the window is reused).
  const [showKey, setShowKey] = useState(0);
  const startRef = useRef<number>(Date.now());
  const [layout, setLayout] = useState<Layout>(CAPSULE);

  // "Same as voice popup" can put the indicator in the notch (show_loading decides, per show).
  useEffect(() => {
    void invoke<Layout>('loading_layout').then(setLayout).catch(() => { /* capsule */ });
    const un = listen<Layout>('loading-layout', (e) => setLayout(e.payload));
    return () => { un.then((fn) => fn()); };
  }, []);

  // The body's canvas colour would show at the rounded corners: paint it like the shape.
  useEffect(() => {
    document.body.style.background = layout.notch ? '#000' : 'rgb(var(--c-hud-solid))';
  }, [layout.notch]);

  const reset = useCallback(() => {
    startRef.current = Date.now();
    setElapsed(0);
    setStatus('loading');
    setErrorHint('');
  }, []);

  // Tenths of a second while working.
  useEffect(() => {
    if (status !== 'loading') return;
    const id = setInterval(() => {
      setElapsed(Math.floor((Date.now() - startRef.current) / 100) / 10);
    }, 100);
    return () => clearInterval(id);
  }, [status]);

  useEffect(() => {
    const unStatus = listen<{ status: string; isEnhancing?: boolean; message?: string }>('loading-status', (event) => {
      const p = event.payload;
      if (p.status === 'done') {
        setElapsed(Math.floor((Date.now() - startRef.current) / 100) / 10);
        setStatus('done');
      } else if (p.status === 'error') {
        setStatus('error');
        setErrorHint(p.message || '');
      } else {
        reset();
      }
      if (p.isEnhancing !== undefined) setIsEnhancing(p.isEnhancing);
    });
    const unShow = listen('loading-show', () => {
      reset();
      setShowKey((k) => k + 1);
    });
    return () => {
      unStatus.then((fn) => fn());
      unShow.then((fn) => fn());
    };
  }, [reset]);

  const handleCancel = useCallback(async () => {
    await emit('translation-cancel');
  }, []);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && status === 'loading') handleCancel();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [status, handleCancel]);

  const isLoading = status === 'loading';
  const isError = status === 'error';
  const targetName = LANGUAGES.find((l) => l.code === targetLang)?.name ?? '';
  const secs = `${elapsed.toFixed(1)}s`;

  const title = isError
    ? t('loadingFailed')
    : status === 'done'
      ? t('loadingDone').replace(/!$/, '')
      : isEnhancing ? t('loadingEnhancing') : t('loadingTranslating');

  // Second line: where it is going and how long it took. An error shows its short reason.
  const detail = isError
    ? errorHint
    : [isEnhancing ? '' : targetName, isLoading && elapsed < 0.3 ? '' : secs].filter(Boolean).join(' · ');

  if (layout.notch) {
    // Hardware black around the notch: the mark on the left wing, the status, its time and
    // cancel on the right. Nothing is drawn where the camera housing sits.
    return (
      <div className="flex h-screen w-screen select-none items-stretch overflow-hidden bg-black text-[#F5F5F7]">
        <div key={`l${showKey}`} className="vt-hud-in flex shrink-0 items-center pl-4" style={{ width: layout.wing }}>
          {isError ? (
            <span className="vt-badge grid h-[22px] w-[22px] place-items-center rounded-full bg-danger text-white">
              <X size={13} strokeWidth={2.75} />
            </span>
          ) : (
            <VoiceBloom done={status === 'done'} size={22} checkClassName="text-white" />
          )}
        </div>
        <div className="shrink-0" style={{ width: layout.notchWidth }} />
        <div key={`r${showKey}`} className="vt-hud-in flex min-w-0 flex-1 items-center justify-end gap-1.5 pr-3">
          <span key={status} className="vt-swap flex min-w-0 items-baseline gap-1.5 text-[11.5px] font-medium" title={isError ? errorHint : undefined}>
            <span className={`truncate ${isError ? 'text-[#FF6B6B]' : isLoading ? 'vt-shimmer' : ''}`}>{title}</span>
            {!isError && (!isLoading || elapsed >= 0.3) && <span className="shrink-0 text-[11px] font-normal tabular-nums text-[#A3A3A9]">{secs}</span>}
          </span>
          {isLoading && (
            <button
              onClick={handleCancel}
              title={`${t('cancel')} (Esc)`}
              aria-label={t('cancel')}
              className={`grid h-6 w-6 shrink-0 cursor-pointer place-items-center rounded-full bg-white/[0.12] text-[#D4D4D8] transition-[opacity,background-color] duration-200 hover:bg-white/[0.2] hover:text-white ${
                elapsed >= 1.5 ? 'opacity-100' : 'pointer-events-none opacity-0'
              }`}
            >
              <X size={13} strokeWidth={2.5} />
            </button>
          )}
        </div>
      </div>
    );
  }

  return (
    <div className={`h-screen w-screen select-none overflow-hidden bg-hud-solid text-hud-ink ${isMac() ? 'rounded-[16px] shadow-[inset_0_0_0_1px_var(--hud-line)]' : ''}`}>
      <div key={showKey} className="vt-hud-in flex h-full w-full items-center gap-3 pl-3 pr-2.5">
        <span className="relative grid h-8 w-8 shrink-0 place-items-center">
          {isError ? (
            <span className="vt-badge grid h-7 w-7 place-items-center rounded-full bg-danger text-white">
              <X size={15} strokeWidth={2.75} />
            </span>
          ) : (
            <VoiceBloom done={status === 'done'} size={32} checkClassName="text-hud-ink" />
          )}
        </span>

        <span className="flex min-w-0 flex-1 flex-col leading-tight">
          <span key={status} className={`vt-swap truncate text-[13px] font-semibold tracking-[-0.01em] ${isError ? 'text-danger' : ''}`}>
            {title}
          </span>
          {detail && (
            <span className="mt-[3px] truncate text-[11.5px] tabular-nums text-hud-2" title={isError ? errorHint : undefined}>
              {detail}
            </span>
          )}
        </span>

        {isLoading && (
          <button
            onClick={handleCancel}
            title={`${t('cancel')} (Esc)`}
            aria-label={t('cancel')}
            className={`grid h-7 w-7 shrink-0 place-items-center rounded-full text-hud-2 transition-[opacity,background-color,color] duration-200 hover:bg-hud-ink/[0.08] hover:text-hud-ink ${
              elapsed >= 1.5 ? 'opacity-100' : 'pointer-events-none opacity-0'
            }`}
          >
            <X size={14} strokeWidth={2.25} />
          </button>
        )}
      </div>
    </div>
  );
}
