import { useCallback, useEffect, useRef, useState } from 'react';
import type { Word } from './Caption';
import { Lines, type LineView } from './lines';
import type { Look } from './look';

/** Several new words at once come one after the other. */
const APART_MS = 70;

/** The line that is shown now. A word that is there stays the same one, only its text may change: nothing jumps in twice. */
export function useLine(look: Look) {
  const [view, setView] = useState<{ line: string; words: Word[]; under: string }>({ line: '', words: [], under: '' });
  const lines = useRef(new Lines());
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const last = useRef('');
  const lookRef = useRef(look);
  lookRef.current = look;

  const show = useCallback(function put(v: LineView, under: string) {
    setView((was) => {
      const old = was.line === v.key ? was.words : [];
      let fresh = 0;
      return { line: v.key, under, words: v.words.map((text, i) => (old[i] ? (old[i].text === text ? old[i] : { text, delay: old[i].delay }) : { text, delay: fresh++ * APART_MS })) };
    });
    clearTimeout(timer.current);
    if (v.next !== null) timer.current = setTimeout(() => put(lines.current.view(performance.now()), under), v.next);
    else if (v.words.length) timer.current = setTimeout(() => put(lines.current.clear(), ''), lookRef.current.clearAfterMs);
  }, []);
  useEffect(() => () => clearTimeout(timer.current), []);

  const say = useCallback((sentence: string, words: string[], under = '') => {
    // The same once more, when a sentence turns out to be over: it does not stand longer for that.
    const now = `${sentence}|${words.join(' ')}|${under}`;
    if (now === last.current) return;
    last.current = now;
    show(lines.current.put(sentence, words, lookRef.current.wordsPerLine, performance.now()), under);
  }, [show]);
  const clear = useCallback(() => show(lines.current.clear(), ''), [show]);
  return { ...view, say, clear };
}
