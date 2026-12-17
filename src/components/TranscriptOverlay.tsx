import { useEffect, useRef, useState } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { emitTo, listen } from '@tauri-apps/api/event';
import { onLiveTranscript } from '@/services/sttStream';
import { useI18n } from '@/i18n';

const IS_MAC = navigator.platform.toUpperCase().indexOf('MAC') >= 0;
const MOD = IS_MAC ? '⌘' : 'Ctrl';

// finishKey arrives formatted ("Cmd + Option + V"); show it as key caps.
const CAP: Record<string, string> = IS_MAC
  ? { Cmd: '⌘', Option: '⌥', Shift: '⇧', Ctrl: '⌃' }
  : { Shift: '⇧' };
const finishCaps = (k: string) => k.split(' + ').map((p) => CAP[p] ?? p);

const Cap = ({ children }: { children: React.ReactNode }) => (
  <kbd className="inline-flex h-[20px] min-w-[20px] items-center justify-center rounded-[5px] border border-key-line bg-key px-1 font-sans text-[11px] font-medium leading-none text-hud-ink">
    {children}
  </kbd>
);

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

export function TranscriptOverlay() {
  // Frozen (editable) text and the part still being recognised, from RecordingOverlay, which
  // owns the dictation. `keys`: whether edit keys reach the overlay right now (they do only
  // while one of our windows holds the keyboard; on Windows it may not).
  const { t } = useI18n();
  const [committed, setCommitted] = useState('');
  const [live, setLive] = useState('');
  const [keys, setKeys] = useState(false);
  const [finishKey, setFinishKey] = useState('');
  const [holdToTalk, setHoldToTalk] = useState(false);
  const [focused, setFocused] = useState(false);
  const text = committed || live;
  const boxRef = useRef<HTMLDivElement>(null);
  const hintsRef = useRef<HTMLDivElement>(null);
  const contentRef = useRef<HTMLParagraphElement>(null);
  // When the user scrolled up on purpose, reading back, the tail-follow waits instead of
  // yanking the view down on every new word.
  const userScrolledAtRef = useRef(0);

  // Round the NATIVE window, the same way the listening pill does. rounded-2xl on the div
  // only curves the content — the rectangular webview showed through at the corners as four
  // pale wedges, which is exactly how it was reported.
  useEffect(() => {
    const isMac = navigator.platform.toUpperCase().indexOf('MAC') >= 0;
    if (isMac) {
      const moduleName = '@cloudworxx/tauri-plugin-mac-rounded-corners';
      import(/* @vite-ignore */ moduleName)
        .then((mod) => { mod.enableModernWindowStyle({ cornerRadius: 16 }).catch(() => {}); })
        .catch(() => {});
    }
  }, []);

  useEffect(() => {
    let un: (() => void) | undefined;
    onLiveTranscript((p) => {
      // A final result means the window is about to hide; clearing here keeps the PREVIOUS
      // session's sentence from flashing up when the next session opens the window.
      if (p.isFinal) { setCommitted(''); setLive(''); }
    }).then((f) => { un = f; });
    const unView = listen<{ committed: string; live: string; keys: boolean; finishKey?: string; holdToTalk?: boolean }>('transcript-view', (e) => {
      setCommitted(e.payload.committed);
      setLive(e.payload.live);
      setKeys(e.payload.keys);
      setFinishKey(e.payload.finishKey || '');
      setHoldToTalk(!!e.payload.holdToTalk);
    });
    const onFocus = () => setFocused(true);
    const onBlur = () => setFocused(false);
    window.addEventListener('focus', onFocus);
    window.addEventListener('blur', onBlur);
    return () => {
      un?.();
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

  // Follow the tail: a long dictation should show what was said last, not the beginning —
  // unless the user scrolled up in the last few seconds to read something back.
  // And size the window to the content; Rust caps it relative to the screen, after which the
  // text scrolls inside it.
  const lastHeightRef = useRef(0);
  useEffect(() => {
    const el = boxRef.current;
    if (el && Date.now() - userScrolledAtRef.current > 3000) el.scrollTop = el.scrollHeight;
    if (!el) return;
    // The text's own height, not the box's: the box fills the window, so measuring it could
    // only ever grow the window, never shrink it back after a deletion. 22 = the box padding
    // (pt-3 + pb-2.5).
    const want = Math.ceil((contentRef.current?.offsetHeight ?? 0) + 22 + (hintsRef.current?.offsetHeight ?? 0));
    if (Math.abs(want - lastHeightRef.current) < 4) return;
    lastHeightRef.current = want;
    void invoke('resize_transcript_window', { height: want }).catch(() => { /* cosmetic */ });
  }, [committed, live, keys, focused]);

  const onScroll = () => {
    const el = boxRef.current;
    if (!el) return;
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

  return (
    <div className="h-screen w-screen flex flex-col bg-hud-solid text-hud-ink overflow-hidden select-none">
      <div ref={boxRef} onScroll={onScroll} className="flex-1 min-h-0 overflow-y-auto px-3.5 pt-3 pb-2.5">
        {text ? (
          <p ref={contentRef} className="text-[13.5px] leading-[1.55]">
            {/* Frozen text is final and editable; the rest can still change as the
                recogniser hears more, so it is drawn lighter. */}
            {/* Word by word, keyed by position across both parts: a new word eases in, and
                a word that goes from provisional to final only changes colour in place. */}
            {[...tokens(committed, 'final'), ...(committed && live ? [{ t: ' ', k: 'final' as const }] : []), ...tokens(live, 'live')].map((w, i) => (
              /^\s+$/.test(w.t) ? w.t : (
                <span key={i} className={'vt-word ' + (w.k === 'final' ? 'text-hud-ink' : 'text-hud-2')}>{w.t}</span>
              )
            ))}
            {/* Static, not pulsing. A blinking caret next to text that is ALREADY changing on
                its own reads as the whole overlay flickering — which is exactly how it was
                reported. The text updating is signal enough that something is happening. */}
            <span className="ml-1 inline-block h-[14px] w-[3px] translate-y-[2px] rounded-[1px] bg-hud-2" />
          </p>
        ) : (
          <p ref={contentRef} className="vt-shimmer text-[13px] italic text-hud-2">{t('vsListening')}…</p>
        )}
      </div>
      {/* One quiet line. With the keyboard here: the edit keys. Without it (another app in
          front): only how to finish — the pill above already says it is still listening. */}
      {text && (
        <div ref={hintsRef} className="shrink-0 border-t border-hud-line px-3.5 py-2 text-[11px] text-hud-2 flex flex-wrap items-center gap-x-3 gap-y-1.5">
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
  );
}
