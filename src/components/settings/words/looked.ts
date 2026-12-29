import { useSyncExternalStore } from 'react';
import toast from 'react-hot-toast';
import { diag, errorKind } from '@/services/diag';
import { NoMoreToday, lookThrough, readLooked, saveLooked, onForgotten, type Looked } from '@/services/wordMap';
import { useAppStore } from '@/stores/appStore';
import type { TranslationKey } from '@/i18n';

/** What the AI found, and whether it is reading now. Kept outside the page: it may be left while the AI reads. */
interface State { looked: Looked; reading: { sentences: string[]; since: number } | null }

let state: State | null = null;
let turn = 0;
const heard = new Set<() => void>();
const now = (): State => (state ??= { looked: readLooked(), reading: null });
const put = (next: Partial<State>) => { state = { ...now(), ...next }; heard.forEach((f) => f()); };
const hear = (f: () => void) => { heard.add(f); return () => { heard.delete(f); }; };
// With the history gone, what is being read belongs to nothing any more.
onForgotten(() => { turn++; put({ looked: readLooked(), reading: null }); });

export const useLooked = (): State => useSyncExternalStore(hear, now);
export function keepLooked(looked: Looked): void { saveLooked(looked); put({ looked }); }

/** The answer, when it still comes, is thrown away. */
export const stopReading = () => { turn++; put({ reading: null }); };

/** Sends the sentences and keeps what comes back. Only after the user pressed the button that says so. */
export async function readWithAI(sentences: string[], words: string[], language: string, t: (k: TranslationKey) => string): Promise<void> {
  if (now().reading) return;
  const mine = ++turn;
  put({ reading: { sentences, since: Date.now() } });
  try {
    const found = await lookThrough(sentences, words, language);
    if (mine !== turn) return;
    const { looked } = now(), known = new Set([...looked.fine, ...useAppStore.getState().voiceCorrections.map((c) => c.from.toLowerCase())]);
    const wrong = found.wrong.filter((w) => !known.has(w.heard.toLowerCase()));
    // Where the user pulled a word it stays, as long as there is still such a topic.
    const topics = found.topics.map((g) => ({ name: g.name, words: [...g.words.filter((w) => (looked.moved[w.toLowerCase()] ?? g.name) === g.name || !found.topics.some((x) => x.name === looked.moved[w.toLowerCase()])), ...Object.keys(looked.moved).filter((w) => looked.moved[w] === g.name && !g.words.some((x) => x.toLowerCase() === w))] }));
    keepLooked({ ...looked, topics: topics.length ? topics : looked.topics, wrong, at: Date.now() });
    toast.success(t('wmTidied'), { id: 'word-map' });
  } catch (e) {
    if (mine !== turn) return;
    diag('history', `not looked through: ${errorKind(String(e))}`);
    toast.error(t(e instanceof NoMoreToday ? 'wmNoMore' : 'wmFailed'));
  } finally {
    if (mine === turn) put({ reading: null });
  }
}
