/** Asks the server for the translation of lines, empty where it gave none back. Throws `UsedUp` when
 *  there is nothing left for today. */
export type AskForLines = (lines: string[], signal: AbortSignal) => Promise<string[]>;

export class UsedUp extends Error {
  constructor() {
    super('used up');
  }
}

/** What the server takes at once (worker/src/routes/lines.ts), and how much of it comes back in time. */
const LINES = 40;
const LETTERS = 4_000;
const LONGEST = 600;
/** So many are on their way together. */
const TOGETHER = 2;
/** After this many without an answer the rest is not even asked for. */
const FAILURES = 2;

/** Portions the server can take. A sentence that is too long for it is in none of them. */
export function portions(lines: string[]): number[][] {
  const all: number[][] = [];
  let now: number[] = [], letters = 0;
  lines.forEach((l, i) => {
    if (!l.trim() || l.length > LONGEST) return;
    if (now.length === LINES || (now.length && letters + l.length > LETTERS)) {
      all.push(now);
      [now, letters] = [[], 0];
    }
    now.push(i);
    letters += l.length;
  });
  return now.length ? [...all, now] : all;
}

export interface Translated {
  lines: string[];
  /** So many were left to the translator on this computer, and why. */
  here: number;
  why: 'used up' | 'no answer' | null;
}

/**
 * The sentences of a recording in another language. With `online` an AI on the server does it, many at a
 * time, so that it can tell a misheard word from those around it. Whatever does not come from there (no
 * connection, an empty line, the day's allowance gone) the translator on this computer does: there is
 * always a whole text in the end. `here` gets that one ready, which can mean a download, only when needed.
 */
export async function translateSentences(lines: string[], { online, here, onPart, signal }: {
  online: AskForLines | null;
  here: () => Promise<(line: string) => Promise<string>>;
  onPart: (part: number) => void;
  signal: AbortSignal;
}): Promise<Translated> {
  const out: string[] = lines.map((l) => (l.trim() ? '' : l));
  let why: Translated['why'] = null, failures = 0, done = 0;
  const count = (n: number) => onPart((done += n) / lines.length);
  const stop = () => { if (signal.aborted) throw new DOMException('', 'AbortError'); };
  if (online) {
    const waiting = portions(lines);
    const work = async () => {
      for (let p = waiting.shift(); p; p = waiting.shift()) {
        const some = p;
        try {
          const got = await online(some.map((i) => lines[i]), signal);
          some.forEach((i, n) => { out[i] = got[n]?.trim() ?? ''; });
          count(some.filter((i) => out[i]).length);
        } catch (e) {
          stop();
          if (e instanceof UsedUp) why = 'used up';
          else why ??= 'no answer';
          if (e instanceof UsedUp || ++failures >= FAILURES) waiting.length = 0;
        }
      }
    };
    await Promise.all(Array.from({ length: TOGETHER }, work));
    stop();
  }
  const left = out.flatMap((o, i) => (o === '' && lines[i].trim() ? [i] : []));
  if (left.length) {
    const translate = await here();
    for (const i of left) {
      stop();
      out[i] = await translate(lines[i]);
      count(1);
    }
    stop();
  }
  return { lines: out, here: left.length, why };
}
