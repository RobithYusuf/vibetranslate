/** The speech recognition of a browser (Chrome, Edge: the sound goes to Google or Microsoft). It ends by itself after a
 *  silence, about a minute, or a gap in the network, and is begun again for as long as it is wanted. Now and then it
 *  hangs: alive, but without a word to say. A healthy one always tells something, so a silent one is replaced. */
interface Heard extends Event { readonly results: ArrayLike<ArrayLike<{ transcript: string }> & { isFinal: boolean }> }
interface Recognition {
  lang: string; continuous: boolean; interimResults: boolean; maxAlternatives: number;
  onstart: (() => void) | null; onend: (() => void) | null; onsoundstart: (() => void) | null; onsoundend: (() => void) | null;
  onresult: ((e: Heard) => void) | null; onerror: ((e: Event & { error: string }) => void) | null;
  start(): void; abort(): void;
}
type Maker = new () => Recognition;

const maker = (): Maker | undefined => { const w = globalThis as unknown as { SpeechRecognition?: Maker; webkitSpeechRecognition?: Maker }; return w.SpeechRecognition ?? w.webkitSpeechRecognition; };
export const canHear = () => maker() !== undefined;

const FATAL = ['not-allowed', 'service-not-allowed', 'audio-capture', 'language-not-supported'];
const QUIET = ['no-speech', 'aborted'];
const HANGS_MS = 20_000;

interface Told {
  /** What is over since the last time, and what is being said. */
  words: (said: string[], open: string) => void;
  listening: () => void;
  /** It does not go on: no permission, no microphone. */
  failed: (why: string) => void;
}

export function hear(lang: string, told: Told): () => void {
  const Make = maker()!;
  let now: Recognition | null = null, wanted = true, failures = 0, open = '';
  let again: ReturnType<typeof setTimeout> | undefined, hangs: ReturnType<typeof setTimeout> | undefined;

  const begin = () => {
    if (!wanted || now) return;
    const r = new Make();
    let given = 0;
    r.lang = lang; r.continuous = true; r.interimResults = true; r.maxAlternatives = 1;
    const over = () => {
      if (now !== r) return;
      now = null;
      clearTimeout(hangs);
      // What was still open when it ended is not said again by the next one.
      if (open) { told.words([open], ''); open = ''; }
      if (wanted) again = setTimeout(begin, failures ? Math.min(8000, 250 * 2 ** (failures - 1)) : 50);
    };
    const alive = () => {
      if (now !== r) return;
      clearTimeout(hangs);
      hangs = setTimeout(() => { over(); try { r.abort(); } catch { /* it is gone */ } }, HANGS_MS);
    };
    r.onsoundstart = r.onsoundend = alive;
    r.onstart = () => { alive(); if (now === r) told.listening(); };
    r.onresult = (e) => {
      if (now !== r) return;
      alive();
      failures = 0;
      const said: string[] = [];
      let rest = '';
      for (let i = 0; i < e.results.length; i++) {
        const text = e.results[i][0]?.transcript.trim() ?? '';
        if (!e.results[i].isFinal) rest += ` ${text}`;
        else if (i >= given) { given = i + 1; if (text) said.push(text); }
      }
      rest = rest.trim();
      if (said.length || rest !== open) { open = rest; told.words(said, open); }
    };
    r.onerror = (e) => {
      if (now !== r) return;
      if (FATAL.includes(e.error)) { wanted = false; told.failed(e.error); } else if (!QUIET.includes(e.error)) failures++;
    };
    r.onend = over;
    now = r;
    alive();
    try { r.start(); } catch { failures++; over(); }
  };
  begin();
  return () => {
    wanted = false;
    clearTimeout(again); clearTimeout(hangs);
    const r = now;
    now = null;
    try { r?.abort(); } catch { /* it is gone */ }
  };
}
