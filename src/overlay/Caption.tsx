import { memo, useEffect, useRef, useState, type CSSProperties } from 'react';
import { variables, type Look } from './look';

export interface Word { text: string; delay: number }

/** So long the line before is on its way out (base.css). The next one waits for it: both stand in the same place. */
const LEAVES_MS = 110;

const Words = ({ look, words, leaving = false, wait }: { look: Look; words: Word[]; leaving?: boolean; /** The first so many words come so much later. */ wait?: { ms: number; words: number } }) => (
  <div className={`cap-line ${words.length ? '' : 'cap-empty'} ${leaving ? 'cap-leaves' : ''}`}>
    {words.map((w, i) => (
      <span key={i} className={`cap-word cap-anim-${look.animation} ${look.marks && i === words.length - 1 ? 'cap-latest' : ''}`} style={{ animationDelay: `${w.delay + (wait && i < wait.words ? wait.ms : 0)}ms` }}>
        <span className="cap-ink">{w.text}</span>
      </span>
    ))}
  </div>
);

/** One line of the overlay in its style. `small`: a sample, not the picture of a stream. */
function Caption({ look, line, words, under = '', small = false }: { look: Look; line: string; words: Word[]; under?: string; small?: boolean }) {
  const before = useRef({ line, words });
  // Kept for as long as the line stands: another delay would play a word's entrance again.
  const begun = useRef({ line, ms: 0, words: 0 });
  if (begun.current.line !== line) begun.current = { line, ms: before.current.words.length && look.animation !== 'none' ? LEAVES_MS : 0, words: words.length };
  const [gone, setGone] = useState<{ line: string; words: Word[] } | null>(null);
  useEffect(() => {
    const was = before.current;
    before.current = { line, words };
    // In a scene that is not shown nothing ends: the old lines would all come at once with it.
    if (was.line !== line && was.words.length && look.animation !== 'none' && !document.hidden) setGone(was);
  }, [line, words, look.animation]);
  useEffect(() => {
    if (!gone) return;
    const timer = setTimeout(() => setGone(null), LEAVES_MS);
    return () => clearTimeout(timer);
  }, [gone]);
  return (
    <div
      className={`cap-stage ${small ? 'cap-thumb' : ''} ${look.uppercase ? 'cap-upper' : ''}`}
      data-style={look.style} data-anim={look.animation} data-align={look.align} data-position={look.position}
      style={variables(look) as CSSProperties}
    >
      {gone && <div key={`gone ${gone.line}`} className="cap-now"><Words look={look} words={gone.words} leaving /></div>}
      <div key={line} className="cap-now">
        <Words look={look} words={words} wait={begun.current} />
        {under && words.length > 0 && <div className="cap-under">{under}</div>}
      </div>
    </div>
  );
}

export default memo(Caption);
