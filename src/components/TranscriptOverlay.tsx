import { useEffect, useLayoutEffect, useRef, useState, type CSSProperties } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { emitTo, listen } from '@tauri-apps/api/event';
import { onLiveTranscript } from '@/services/sttStream';
import { useI18n } from '@/i18n';
import { isMac } from '@/utils/helpers';
import { Cap, finishCaps } from '@/components/KeyCaps';
import { night } from '@/skins/PopupScene';
import { useSkin } from '@/skins/useSkin';

const IS_MAC = navigator.platform.toUpperCase().indexOf('MAC') >= 0;
const MOD = IS_MAC ? '⌘' : 'Ctrl';

/**
 * Live transcript, in its own window under the listening pill.
 *
 * Separate from RecordingOverlay on purpose. The first version grew that pill to fit the text,
 * and the text ended up crowding the level bars and the done/cancel buttons — precisely what
 * the user is watching while they speak. Keeping them apart means the listening indicator is
 * exactly what it was before live dictation existed.
 *
 * Everything here is provisional by nature: these words WILL change as the recogniser hears
 * more, so they are styled as a draft, and only the final text is ever pasted anywhere.
 */
/** Words and the spaces between them, each tagged with which part of the text it is in. */
function tokens(text: string, k: 'final' | 'live'): { t: string; k: 'final' | 'live' }[] {
  return text ? text.split(/(\s+)/).filter(Boolean).map((t) => ({ t, k })) : [];
}

interface View { committed: string; live: string; keys: boolean; finishKey?: string; holdToTalk?: boolean; from?: number; black?: boolean; /** The dictation is over. */ over?: boolean }

const WIDTH = 520;
/** The panel folds up in this time (vt-panel in styles.css); the window has faded out by then, too. */
const FOLD_MS = 220;
const GROW_MS = 280;

/** Several words at once come one after the other, and a word that was heard anew only settles instead of coming in again.
 *  Kept from picture to picture: a delay that changes would start the movement anew. */
function useFlow(words: string[]) {
  const was = useRef<{ t: string; wait: number; turn: number }[]>([]);
  const before = was.current;
  let fresh = 0;
  was.current = words.map((t, i) => {
    const old = before[i];
    if (!old) return { t, wait: Math.min(fresh++ * 26, 210), turn: 0 };
    // "sel" that goes on to "selamat" is the same word, still being heard.
    if (old.t === t || t.toLowerCase().startsWith(old.t.toLowerCase())) return { ...old, t };
    return { t, wait: 0, turn: old.turn + 1 };
  });
  return was.current;
}

export function TranscriptOverlay() {
  // Frozen (editable) text and the part still being recognised, from RecordingOverlay, which
  // owns the dictation. `keys`: whether edit keys reach the overlay right now (they do only
  // while one of our windows holds the keyboard; on Windows it may not).
  const { t } = useI18n();
  const [skin] = useSkin();
  const [view, setView] = useState<View>({ committed: '', live: '', keys: false });
  const { committed, live, keys, finishKey = '', holdToTalk = false } = view;
  const [focused, setFocused] = useState(false);
  // macOS: the window is clear, and the panel comes out of the popup above it and folds back into it, as the notch does.
  // Elsewhere the window itself is the panel.
  const [open, setOpen] = useState(false);
  const [folding, setFolding] = useState(false);
  const panelRef = useRef<HTMLDivElement>(null);
  const [place, setPlace] = useState({ height: 74, above: false });
  const closing = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const text = committed || live;
  const boxRef = useRef<HTMLDivElement>(null);
  const hintsRef = useRef<HTMLDivElement>(null);
  const contentRef = useRef<HTMLParagraphElement>(null);
  // When the user scrolled up on purpose, reading back, the tail-follow waits instead of
  // yanking the view down on every new word.
  const userScrolledAtRef = useRef(0);
  const gliding = useRef(0);
  const lastHeightRef = useRef(0);

  useEffect(() => {
    let un: (() => void) | undefined;
    const close = () => {
      setOpen(false);
      setFolding(true);
      clearTimeout(closing.current);
      // The words stay as they are while it folds. After that they go: the PREVIOUS session's
      // sentence must not flash up when the next one opens the window.
      closing.current = setTimeout(() => { setFolding(false); setView((v) => ({ ...v, committed: '', live: '' })); lastHeightRef.current = 0; }, FOLD_MS);
    };
    onLiveTranscript((p) => { if (p.isFinal) close(); }).then((f) => { un = f; });
    const unView = listen<View>('transcript-view', (e) => {
      if (e.payload.over) { close(); return; }
      clearTimeout(closing.current);
      setView(e.payload);
    });
    const onFocus = () => setFocused(true);
    const onBlur = () => setFocused(false);
    window.addEventListener('focus', onFocus);
    window.addEventListener('blur', onBlur);
    document.documentElement.style.background = document.body.style.background = isMac() ? 'transparent' : '';
    return () => {
      un?.();
      clearTimeout(closing.current);
      unView.then((f) => f());
      window.removeEventListener('focus', onFocus);
      window.removeEventListener('blur', onBlur);
    };
  }, []);

  // Enter/Esc must work no matter which of the two overlay windows happens to hold the
  // keyboard. When this window appeared it could take key focus from the listening pill, and
  // then Enter went nowhere — the user was left clicking the checkmark by hand. Rather than
  // fight over focus, both windows drive the same events.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Enter') { e.preventDefault(); void emitTo('recording', 'voice-stop'); }
      else if (e.key === 'Escape') { e.preventDefault(); void emitTo('recording', 'voice-cancel'); }
      else if (e.key === 'Backspace') { e.preventDefault(); void emitTo('recording', 'voice-edit', e.metaKey || e.ctrlKey ? 'all' : 'word'); }
      else if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'z') { e.preventDefault(); void emitTo('recording', 'voice-edit', 'undo'); }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  // Size the window to the content; Rust caps it relative to the screen, after which the text
  // scrolls inside it. It grows before the panel does and shrinks after it, so that the panel
  // can take its time: it used to jump to its new height with every line.
  useLayoutEffect(() => {
    if (!text) return;
    // The text's own height, not the box's: the box fills the window, so measuring it could
    // only ever grow the window, never shrink it back after a deletion. 22 = the box padding
    // (pt-3 + pb-2.5).
    const want = Math.ceil((contentRef.current?.offsetHeight ?? 0) + 22 + (hintsRef.current?.offsetHeight ?? 0));
    const last = lastHeightRef.current;
    if (Math.abs(want - last) < 4) { setOpen(true); return; }
    lastHeightRef.current = want;
    const fit = () => invoke<{ height: number; above: boolean }>('resize_transcript_window', { height: want });
    if (last && want < last && isMac()) {
      setPlace((p) => ({ ...p, height: Math.max(74, want) }));
      setTimeout(() => { if (lastHeightRef.current === want) void fit().catch(() => { /* cosmetic */ }); }, GROW_MS);
      return;
    }
    void fit().then((p) => {
      if (lastHeightRef.current !== want) return;
      setPlace(p);
      requestAnimationFrame(() => {
        // The side it opens from is settled first: else it came from the one of the time before.
        if (panelRef.current) void getComputedStyle(panelRef.current).clipPath;
        setOpen(true);
      });
    }).catch(() => setOpen(true));
  }, [committed, live, keys, focused, text]);

  // Follow the tail: a long dictation should show what was said last, not the beginning —
  // unless the user scrolled up in the last few seconds to read something back. It glides there.
  useEffect(() => {
    let frame = 0;
    const follow = () => {
      const el = boxRef.current;
      if (!el || Date.now() - userScrolledAtRef.current <= 3000) return;
      const left = el.scrollHeight - el.clientHeight - el.scrollTop;
      if (left < 1) return;
      gliding.current = Date.now();
      el.scrollTop += Math.max(1, left * 0.2);
      frame = requestAnimationFrame(follow);
    };
    frame = requestAnimationFrame(follow);
    return () => cancelAnimationFrame(frame);
  }, [committed, live, place]);
  const onScroll = () => {
    const el = boxRef.current;
    if (!el) return;
    if (Date.now() - gliding.current < 120) return; // our own glide, not the user
    const atBottom = el.scrollHeight - el.scrollTop - el.clientHeight < 8;
    userScrolledAtRef.current = atBottom ? 0 : Date.now();
  };

  const keysHere = keys || focused;

  const hint = (caps: string[], label: string) => (
    <span className="flex items-center gap-1">
      {caps.map((c, i) => <Cap key={i}>{c}</Cap>)}
      <span className="ml-0.5">{label}</span>
    </span>
  );

  const words = [...tokens(committed, 'final'), ...(committed && live ? [{ t: ' ', k: 'final' as const }] : []), ...tokens(live, 'live')];
  const flow = useFlow(words.map((w) => w.t));
  const mac = isMac();

  return (
    <div className={`h-screen w-screen flex flex-col select-none ${place.above ? 'justify-end' : ''}`}>
      <div
        ref={panelRef}
        {...(view.black ? { 'data-theme': 'dark', ...(skin === 'emerald' ? {} : { 'data-skin': skin }) } : night(skin))}
        className={`flex flex-col text-hud-ink overflow-hidden ${view.black ? 'bg-black' : 'bg-hud-solid'} ${mac ? `vt-panel rounded-[16px] shadow-[inset_0_0_0_1px_var(--hud-line)] ${place.above ? 'is-above' : ''} ${open ? 'is-open' : folding ? 'is-folding' : ''}` : 'h-full'}`}
        style={mac ? ({ height: place.height, '--vt-side': `${Math.max(0, (WIDTH - (view.from ?? WIDTH)) / 2)}px` } as CSSProperties) : undefined}
      >
      <div ref={boxRef} onScroll={onScroll} className="vt-panel-part flex-1 min-h-0 overflow-y-auto px-3.5 pt-3 pb-2.5 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden">
        {text ? (
          <p ref={contentRef} className="text-[13.5px] leading-[1.55]">
            {/* Frozen text is final and editable; the rest can still change as the
                recogniser hears more, so it is drawn lighter. */}
            {/* Word by word, keyed by position across both parts: a new word eases in, and
                a word that goes from provisional to final only changes colour in place. */}
            {words.map((w, i) => (
              /^\s+$/.test(w.t) ? w.t : (
                <span
                  key={`${i}-${flow[i].turn}`}
                  className={(flow[i].turn ? 'vt-word-anew ' : 'vt-word ') + (w.k === 'final' ? 'text-hud-ink' : 'text-hud-2')}
                  style={flow[i].wait ? { animationDelay: `${flow[i].wait}ms` } : undefined}
                >{w.t}</span>
              )
            ))}
          </p>
        ) : (
          <p ref={contentRef} className="vt-shimmer text-[13px] italic text-hud-2">{t('vsListening')}…</p>
        )}
      </div>
      {/* One quiet line. With the keyboard here: the edit keys. Without it (another app in
          front): only how to finish — the pill above already says it is still listening. */}
      {text && (
        <div ref={hintsRef} className="vt-panel-part shrink-0 border-t border-hud-line px-3.5 py-2 text-[11px] text-hud-2 flex flex-wrap items-center gap-x-3 gap-y-1.5">
          {keysHere ? (
            <>
              {hint(['⌫'], t('transcriptDelWord'))}
              {hint([MOD, '⌫'], t('tutKeyClear'))}
              {hint([MOD, 'Z'], t('tutKeyUndo'))}
              {hint(['↵'], t('tutKeyPaste'))}
              {hint(['esc'], t('tutKeyCancel'))}
            </>
          ) : finishKey ? (
            <span className="flex items-center gap-1">
              <span className="mr-0.5">{holdToTalk ? t('transcriptRelease') : t('transcriptPress')}</span>
              {finishCaps(finishKey).map((c, i) => <Cap key={i}>{c}</Cap>)}
              <span className="ml-0.5">{t('transcriptToFinish')}</span>
            </span>
          ) : null}
        </div>
      )}
      </div>
    </div>
  );
}
