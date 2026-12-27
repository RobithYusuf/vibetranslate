import { useEffect, useState, useCallback, useRef } from 'react';
import { listen, emit } from '@tauri-apps/api/event';
import { invoke } from '@tauri-apps/api/core';
import { TextCursor, X } from 'lucide-react';
import { useI18n } from '@/i18n';
import { useHandCursor } from '@/hooks/useHandCursor';
import PopupScene, { night } from '@/skins/PopupScene';
import { useSkin } from '@/skins/useSkin';
import { useAppStore } from '@/stores/appStore';
import PopupLook from '@/components/PopupLook';
import { VoiceBloom } from '@/components/VoiceBloom';
import { NotchShape, NO_NOTCH, type NotchLayout } from '@/components/NotchShape';
import type { LoadingState } from '@/services/loading';
import { isMac, languageName } from '@/utils/helpers';

/** The animation begins softly beside the words. */
const BESIDE = 'linear-gradient(90deg, transparent, #000 22%)';
const AT_WORK: LoadingState = { status: 'loading' };

/**
 * The "translating" HUD: a capsule in the middle of the active screen while a shortcut
 * translation (or enhance, or a screenshot) runs, and for a moment after it: done, or what went
 * wrong. It shares the voice popup's mark (VoiceBloom), so working and
 * finished read the same in both. The window itself is rounded natively (show_loading); the
 * page paints the capsule and its hairline edge.
 */
export default function LoadingOverlay() {
  useHandCursor();
  const [skin] = useSkin();
  const { t, language } = useI18n();
  const targetLang = useAppStore((st) => st.targetLang);
  const look = useAppStore((st) => (st.prefs.loadingRides ? st.prefs.popupLook : 'wave'));
  const [state, setState] = useState<LoadingState>(AT_WORK);
  const { status, what = 'translate' } = state;
  const [elapsed, setElapsed] = useState(0);
  // Bumped on every show: re-keys the capsule so its entrance plays each time (the window is reused).
  const [showKey, setShowKey] = useState(0);
  const startRef = useRef<number>(Date.now());
  // What show_loading made of the window: the capsule, or a shape in the notch.
  const [layout, setLayout] = useState<NotchLayout | null>(null); // null: not told yet, nothing is drawn
  // In the notch: open while it is shown, folded back in before the window hides.
  const [open, setOpen] = useState(false);
  const hideIdRef = useRef<number | null>(null); // the hide this fold belongs to

  // "Same as voice popup" can put the indicator in the notch (show_loading decides, per show).
  useEffect(() => {
    void invoke<NotchLayout>('loading_layout').then(setLayout).catch(() => setLayout(NO_NOTCH));
    const un = listen<NotchLayout>('loading-layout', (e) => setLayout(e.payload));
    return () => { un.then((fn) => fn()); };
  }, []);

  // The body's canvas colour would show at the rounded corners: paint it like the capsule. In the
  // notch the window is see-through, and only the shape is drawn.
  useEffect(() => {
    const fill = layout?.notch ? 'transparent' : 'rgb(var(--c-hud-solid))';
    document.documentElement.style.background = fill;
    document.body.style.background = fill;
  }, [layout?.notch]);

  // Two frames after each show, so the folded shape is painted first and the opening is seen from
  // its start. Frames only run while the window is on screen, so the first show waits for it too.
  const known = layout !== null;
  useEffect(() => {
    if (!known) return;
    let id = requestAnimationFrame(() => { id = requestAnimationFrame(() => setOpen(true)); });
    return () => cancelAnimationFrame(id);
  }, [showKey, known]);

  // Seconds, while working.
  useEffect(() => {
    if (status !== 'loading') return;
    const id = setInterval(() => setElapsed((Date.now() - startRef.current) / 1000), 250);
    return () => clearInterval(id);
  }, [status]);

  useEffect(() => {
    const apply = (next: LoadingState | null, start = false) => {
      if (!next?.status) return;
      if (start) { startRef.current = Date.now(); setElapsed(0); }
      // Said again without its text (done, and then done with a hint): the text stays.
      setState((was) => ({ ...next, text: next.text ?? (start || next.status === 'error' ? undefined : was.text) }));
    };
    const unStatus = listen<LoadingState>('loading-status', (e) => apply(e.payload));
    const unShow = listen<LoadingState>('loading-show', (e) => {
      hideIdRef.current = null;
      apply(e.payload ?? AT_WORK, true);
      setShowKey((k) => k + 1);
    });
    // What was said while this page was still loading.
    void unStatus.then(() => invoke<LoadingState | null>('loading_state')).then((now) => apply(now)).catch(() => {});
    // Only sent in the notch: fold in, then say so (the capsule fades natively).
    const unHide = listen<number>('loading-hide', (e) => {
      hideIdRef.current = e.payload;
      setOpen(false);
    });
    return () => {
      unStatus.then((fn) => fn());
      unShow.then((fn) => fn());
      unHide.then((fn) => fn());
    };
  }, []);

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
  const targetName = targetLang ? languageName(targetLang, language) : '';
  // Only once it takes longer than usual: a running clock beside every short translation made it
  // seem slow.
  const secs = isLoading && elapsed >= 3 ? `${Math.floor(elapsed)}s` : '';

  // Nothing was selected: that is no failure, and the line under it says what to do.
  const nothing = state.note === 'leNoSelection' || state.note === 'lnNothingYet';
  // It came back as it was: "Translated" above "nothing to change" said two things.
  const same = state.note === 'lnSame';
  const title = nothing ? t(state.note === 'lnNothingYet' ? 'loadingNothingYet' : 'loadingNoText') : same ? t('lnSame') : isError ? t('loadingFailed')
    : status === 'done' ? t(what === 'enhance' ? 'loadingDoneEnhance' : what === 'copy' ? 'vsCopied' : what === 'speak' ? 'loadingSpeak' : what === 'paste' ? 'vsDone' : 'loadingDone')
    : what === 'translate' && targetName && !layout?.notch ? t('loadingTranslatingTo').replace('{lang}', targetName)
    : t(what === 'enhance' ? 'loadingEnhancing' : what === 'read' ? 'loadingReading' : 'loadingTranslating');

  // Second line: what to do or what went wrong; otherwise the text itself, so that it is seen that
  // the right one was taken, and what came of it.
  const note = state.note && !same ? (isMac() ? t(state.note) : t(state.note).replace('⌘V', 'Ctrl+V')).replace('{lang}', targetName) : '';
  const detail = note || state.text || '';

  // The notch's wings hold a word; a sentence gets a row of its own underneath.
  const notchRow = !!layout?.notch && !!note;
  useEffect(() => {
    if (layout?.notch) void invoke('set_loading_expanded', { expanded: notchRow }).catch(() => { /* cosmetic */ });
  }, [layout?.notch, notchRow]);

  // When the user wants it: somebody who rides over the wave, as in the voice popup (Settings › Appearance). Not beside a hint or a failure:
  // those need the room, and are to be read.
  const rides = look !== 'wave' && !isError && !note ? look : null;
  const act = status === 'done' ? 'done' : 'turns';

  if (!layout) return null;
  if (layout.notch) {
    // The mark and what it is doing on the left wing; its time and cancel on the right.
    return (
      <NotchShape
        layout={layout}
        open={open}
        message={notchRow ? note : null}
        failed={isError && !nothing}
        onFolded={() => {
          if (hideIdRef.current === null) return;
          void invoke('hide_loading', { folded: hideIdRef.current }).catch(() => {});
          hideIdRef.current = null;
        }}
        left={<>
          {isError ? (
            <span className={`vt-badge grid h-[22px] w-[22px] shrink-0 place-items-center rounded-full text-white ${nothing ? 'bg-white/20' : 'bg-danger'}`}>
              {nothing ? <TextCursor size={13} strokeWidth={2.25} /> : <X size={13} strokeWidth={2.75} />}
            </span>
          ) : (
            <span className="flex shrink-0"><VoiceBloom done={status === 'done'} size={22} checkClassName="text-white" /></span>
          )}
          <span key={status} className="vt-swap min-w-0 text-[11.5px] font-medium tracking-[-0.01em] text-[#F5F5F7]">
            <span className={`block truncate ${isError && !nothing ? 'text-[#FF6B6B]' : isLoading ? 'vt-shimmer' : ''}`}>{title}</span>
          </span>
        </>}
        right={<>
          {rides && <PopupLook key={showKey} look={rides} act={act} small className="h-[26px] w-[84px] shrink-0 text-[#F5F5F7]" />}
          {secs && <span className="shrink-0 text-[11.5px] tabular-nums text-[#A3A3A9]">{secs}</span>}
          {/* Cancel makes its own room when it comes (and gives it back), so the time sits at the
              edge for the usual short translation and never jumps. */}
          {!isError && (
            <span className={`flex shrink-0 justify-end overflow-hidden transition-[width,margin,opacity] duration-200 ${isLoading && elapsed >= 1.5 ? 'w-6 opacity-100' : 'pointer-events-none -ml-2 w-0 opacity-0'}`}>
              <button
                onClick={handleCancel}
                title={`${t('cancel')} (Esc)`}
                aria-label={t('cancel')}
                tabIndex={isLoading && elapsed >= 1.5 ? 0 : -1}
                className="grid h-6 w-6 shrink-0 cursor-pointer place-items-center rounded-full bg-white/[0.12] text-[#D4D4D8] transition-colors duration-200 hover:bg-white/[0.2] hover:text-white"
              >
                <X size={13} strokeWidth={2.5} />
              </button>
            </span>
          )}
        </>}
      />
    );
  }

  return (
    <div {...night(skin)} className={`relative h-screen w-screen select-none overflow-hidden bg-hud-solid text-hud-ink ${isMac() ? 'rounded-[20px] shadow-[inset_0_0_0_1px_var(--hud-line)]' : ''}`}>
      <PopupScene fade="side" sky className={rides ? 'opacity-35' : 'opacity-60'} />
      {rides && (
        <span key={`look-${showKey}`} className="absolute inset-y-0 right-0 w-[166px]" style={{ WebkitMaskImage: BESIDE, maskImage: BESIDE }}>
          <PopupLook look={rides} act={act} className="h-full w-full" />
        </span>
      )}
      <div key={showKey} className="vt-hud-in relative flex h-full w-full items-center gap-3.5 pl-4 pr-3">
        {!rides && <span className="relative grid h-10 w-10 shrink-0 place-items-center">
          {isError ? (
            <span className={`vt-badge grid h-9 w-9 place-items-center rounded-full ${nothing ? 'bg-hud-ink/[0.08] text-hud-ink' : 'bg-danger text-white'}`}>
              {nothing ? <TextCursor size={18} strokeWidth={2} /> : <X size={18} strokeWidth={2.75} />}
            </span>
          ) : (
            <VoiceBloom done={status === 'done'} size={40} checkClassName="text-hud-ink" />
          )}
        </span>}

        <span className={`flex min-w-0 flex-col leading-tight ${rides ? 'w-[164px]' : 'flex-1'}`}>
          <span key={status} className={`vt-swap truncate text-[15px] font-semibold tracking-[-0.01em] ${isError && !nothing ? 'text-danger' : ''}`}>
            {rides && isLoading && what === 'translate' ? t('loadingTranslating') : title}
          </span>
          {(detail || secs) && (
            <span className="mt-1 flex gap-2 text-[12.5px] text-hud-2" title={note || undefined}>
              {detail && <span key={status} dir="auto" className="vt-fade min-w-0 truncate">{detail}</span>}
              {secs && <span className="shrink-0 tabular-nums">{secs}</span>}
            </span>
          )}
        </span>

        {isLoading && (
          <button
            onClick={handleCancel}
            title={`${t('cancel')} (Esc)`}
            aria-label={t('cancel')}
            className={`grid h-8 w-8 shrink-0 place-items-center rounded-full text-hud-2 transition-[opacity,background-color,color] duration-200 hover:text-hud-ink ${rides ? 'ml-auto bg-hud-solid/80 hover:bg-hud-solid' : 'hover:bg-hud-ink/[0.08]'} ${
              elapsed >= 1.5 ? 'opacity-100' : 'pointer-events-none opacity-0'
            }`}
          >
            <X size={15} strokeWidth={2.25} />
          </button>
        )}
      </div>
    </div>
  );
}
