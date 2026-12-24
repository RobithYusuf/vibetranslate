import { useEffect, useMemo, useRef, useState } from 'react';
import { ArrowRight } from 'lucide-react';
import toast from 'react-hot-toast';
import { btnPrimary, btnSecondary, fieldClass } from './ui';
import { useI18n } from '@/i18n';
import { useAppStore } from '@/stores/appStore';
import { correctHistory, listHistory, type HistoryEntry } from '@/services/history';
import { applyVoiceCorrections, hasWords, rememberCorrection, MAX_CORRECTION_LEN, MAX_CORRECTIONS } from '@/utils/voiceCorrections';

/** Dictations looked through to say how often a word is said, and from how many on that is a warning. */
const LOOK_BACK = 500;
const OFTEN = 5;

interface Word { start: number; end: number }

function wordsOf(text: string): Word[] {
  return [...text.matchAll(/[\p{L}\p{N}]+(?:['’._-][\p{L}\p{N}]+)*/gu)].map((m) => ({ start: m.index, end: m.index + m[0].length }));
}

/**
 * A misheard word, put right once and remembered: click it (or several next to each other), write it
 * the way it should be. The words of this dictation change, and every later one is replaced before
 * it is pasted (My words, utils/voiceCorrections.ts).
 */
export default function FixWords({ entry, text, picked, onDone }: {
  entry: HistoryEntry;
  /** What was heard: the words that can be clicked. */
  text: string;
  /** Selected with the mouse before this was opened. */
  picked: string;
  onDone: () => void;
}) {
  const { t } = useI18n();
  const corrections = useAppStore((s) => s.voiceCorrections);
  const setCorrections = useAppStore((s) => s.setVoiceCorrections);
  const words = useMemo(() => wordsOf(text), [text]);
  const [range, setRange] = useState<[number, number] | null>(null);
  const [from, setFrom] = useState(picked);
  const [to, setTo] = useState('');
  const [often, setOften] = useState(0);
  const toRef = useRef<HTMLInputElement>(null);

  const wrong = from.replace(/\s+/g, ' ').trim();
  const right = to.trim();
  const full = corrections.length >= MAX_CORRECTIONS && !corrections.some((c) => c.from.toLowerCase() === wrong.toLowerCase());
  const ready = !!wrong && !!right && wrong !== right && !full;

  useEffect(() => { if (picked) toRef.current?.focus(); }, [picked]);

  const pick = (i: number) => {
    let next: [number, number] | null = [i, i];
    if (range) {
      const [a, b] = range;
      if (a === i && b === i) next = null;
      else if (i === a - 1) next = [i, b];
      else if (i === b + 1) next = [a, i];
    }
    setRange(next);
    setFrom(next ? text.slice(words[next[0]].start, words[next[1]].end).replace(/\s+/g, ' ').slice(0, MAX_CORRECTION_LEN) : '');
    if (next) toRef.current?.focus();
  };

  // A word that is said all the time is better not replaced for good: say how often it was.
  useEffect(() => {
    setOften(0);
    if (!wrong) return;
    let live = true;
    const timer = setTimeout(() => {
      void listHistory({ query: wrong, kind: 'voice', limit: LOOK_BACK })
        .then((page) => { if (live) setOften(page.items.filter((e) => e.id !== entry.id && hasWords(e.source, wrong)).length); })
        .catch(() => { /* only a hint */ });
    }, 250);
    return () => { live = false; clearTimeout(timer); };
  }, [wrong, entry.id]);

  const save = () => {
    if (!ready) return;
    setCorrections(rememberCorrection(corrections, wrong, right));
    const fix = (s: string) => applyVoiceCorrections(s, [{ from: wrong, to: right }]);
    void correctHistory(entry.id, fix(entry.source), entry.kind === 'voice' ? entry.result : fix(entry.result)).catch(() => {});
    toast.success(t('fixSaved').replace('{from}', wrong).replace('{to}', right));
    onDone();
  };

  const pieces: React.ReactNode[] = [];
  let at = 0;
  words.forEach((w, i) => {
    if (w.start > at) pieces.push(<span key={`g${i}`} className={range && i > range[0] && i <= range[1] ? 'bg-accent/[0.16]' : ''}>{text.slice(at, w.start)}</span>);
    const on = !!range && i >= range[0] && i <= range[1];
    pieces.push(
      // Not a tab stop each: from the keyboard the word is typed in the field below.
      <button
        key={i}
        type="button"
        tabIndex={-1}
        aria-pressed={on}
        onClick={() => pick(i)}
        className={`cursor-pointer underline decoration-dotted decoration-from-font underline-offset-[5px] transition-colors ${
          on ? 'bg-accent/[0.16] text-accent-ink decoration-transparent' : 'decoration-ink-3/70 hover:bg-ink/[0.07]'
        } ${on && i === range[0] ? 'rounded-l-[4px]' : ''} ${on && i === range[1] ? 'rounded-r-[4px]' : ''} ${on ? '' : 'rounded-[4px]'}`}
      >
        {text.slice(w.start, w.end)}
      </button>,
    );
    at = w.end;
  });
  pieces.push(text.slice(at));

  return (
    <div className="vt-fade">
      <p className="mb-2 text-[12px] text-ink-2">{t('fixHint')}</p>
      <div className="whitespace-pre-wrap break-words text-[15px] leading-[1.75] text-ink">{pieces}</div>
      <form
        className="mt-3 border-t border-line pt-3"
        onSubmit={(e) => { e.preventDefault(); save(); }}
      >
        <div className="flex items-end gap-2">
          <label className="min-w-0 flex-1 text-[11.5px] text-ink-2">
            {t('fixHeard')}
            <input value={from} onChange={(e) => { setFrom(e.target.value); setRange(null); }} maxLength={MAX_CORRECTION_LEN} className={`${fieldClass} mt-1`} />
          </label>
          <ArrowRight size={14} className="mb-[9px] shrink-0 text-ink-3" />
          <label className="min-w-0 flex-1 text-[11.5px] text-ink-2">
            {t('fixRight')}
            <input ref={toRef} value={to} onChange={(e) => setTo(e.target.value)} maxLength={MAX_CORRECTION_LEN} className={`${fieldClass} mt-1`} />
          </label>
        </div>
        <div className="mt-2.5 flex items-center gap-2">
          <p aria-live="polite" className={`mr-auto text-[11.5px] leading-[1.45] ${full || often >= OFTEN ? 'text-warn' : 'text-ink-2'}`}>
            {full ? t('fixFull') : often >= OFTEN ? t('fixOften').replace('{n}', String(often)) : t('fixAlways')}
          </p>
          <button type="button" onClick={onDone} className={btnSecondary}>{t('cancel')}</button>
          <button type="submit" disabled={!ready} className={btnPrimary}>{t('fixSave')}</button>
        </div>
      </form>
    </div>
  );
}
