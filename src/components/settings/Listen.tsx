import { useEffect, useRef, useState } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { Loader2, Square, Volume2 } from 'lucide-react';
import toast from 'react-hot-toast';
import { useI18n } from '@/i18n';
import { currentEngine } from '@/services/currentEngine';
import type { HistoryEntry } from '@/services/history';
import { translateText } from '@/services/openai';
import { readAloud, stopReading, type Read } from '@/services/readAloud';
import { languageName } from '@/utils/helpers';
import { VOICE } from '@/services/subtitlePrefs';
import { heardAs, listenLanguages } from '@/utils/speaking';

/** One thing is read at a time: what is being read here, and how to begin and to stop it. */
function useReading() {
  const { t } = useI18n();
  const [now, setNow] = useState<string | null>(null);
  // Before the first word: null, or how much of the voice is there (it is fetched once, 0 to 1).
  const [comes, setComes] = useState<number | null>(null);
  const [starts, setStarts] = useState(false);
  const mine = useRef(0);
  useEffect(() => () => { if (mine.current) void stopReading(); }, []);
  const how: Parameters<typeof readAloud>[3] = { own: setComes };
  const read = async (key: string, begin: () => Promise<Read>) => {
    if (now === key) return void stopReading();
    const turn = ++mine.current;
    setNow(key);
    setStarts(true);
    const how = await begin().catch((e): Read => { toast.error(e instanceof Error ? e.message : String(e)); return 'stopped'; });
    if (mine.current !== turn) return;
    mine.current = 0;
    setNow(null);
    setStarts(false);
    setComes(null);
    if (how === 'novoice') toast.error(t('leNoVoice'));
    else if (how === 'failed') toast.error(t('leVoiceFailed'));
  };
  const heard = () => { setStarts(false); setComes(null); };
  const fetches = comes === null || comes >= 1 ? '' : `${t('subGetting').replace('{mb}', String(VOICE.mb))} ${Math.floor(comes * 100)}%`;
  return { now, read, how, heard, starts, fetches };
}

/** In the list: a small loudspeaker that reads the line as it is. */
export function ListenIcon({ entry }: { entry: HistoryEntry }) {
  const { t, language } = useI18n();
  const { now, read, how, heard, starts, fetches } = useReading();
  const label = fetches || t(now ? 'popupStopReading' : 'listenTitle');
  return (
    <button
      type="button"
      title={label}
      aria-label={label}
      onClick={() => void read('it', () => {
        const among = listenLanguages(entry, language);
        return readAloud(entry.result, among[0], heard, { among, ...how });
      })}
      className={`grid h-7 w-7 shrink-0 place-items-center rounded-[7px] transition-colors hover:bg-group-2 hover:text-ink ${now ? 'text-accent' : 'text-ink-3/70'}`}
    >
      {starts ? <Loader2 size={13} className="animate-spin" /> : now ? <Square size={11} fill="currentColor" /> : <Volume2 size={14} />}
    </button>
  );
}

/**
 * In an entry: how it sounds in each of its languages, slowly too, to learn it. What is selected is read
 * alone. In a language it is not written in, it is translated first.
 */
export function Listen({ entry }: { entry: HistoryEntry }) {
  const { t, language } = useI18n();
  const { now, read, how, heard, starts, fetches } = useReading();
  const [slow, setSlow] = useState(false);
  const [waits, setWaits] = useState('');
  const [made, setMade] = useState('');
  const had = useRef(new Map<string, string>()); // asked for once, however often it is listened to

  const say = async (lang: string, picked: string): Promise<Read> => {
    const speak = (text: string) => readAloud(text, lang, heard, { as: lang, rate: slow ? 0.6 : 1, ...how });
    const text = picked || heardAs(entry, lang);
    const found = await invoke<string>('text_language', { text: text.slice(0, 2000), among: listenLanguages(entry, language) }).catch(() => '');
    // Not sure, which is so for many a single word: said the way this language would say it.
    if (!found || found === lang) { setMade(''); return speak(text); }
    const before = had.current.get(`${lang} ${text}`);
    if (before) { setMade(before); return speak(before); }
    setWaits(lang);
    try {
      const { translatedText } = await translateText({ text, sourceLang: found, targetLang: lang, ...(await currentEngine()) });
      had.current.set(`${lang} ${text}`, translatedText);
      setMade(translatedText);
      setWaits('');
      return await speak(translatedText);
    } finally {
      setWaits('');
    }
  };

  const chip = 'vt-press inline-flex h-7 items-center gap-1.5 rounded-[7px] border px-2.5 text-[12px] font-medium transition-colors ';
  return (
    <div>
      <div className="flex flex-wrap items-center gap-1.5">
        <span className="mr-1 text-[12px] text-ink-2">{t('listenTitle')}</span>
        {listenLanguages(entry, language).map((lang) => (
          <button
            key={lang}
            type="button"
            // A click takes the selection away before it is read.
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => { const picked = (window.getSelection()?.toString() ?? '').trim(); void read(lang, () => say(lang, picked)); }}
            className={chip + (now === lang ? 'border-accent bg-accent-soft text-accent-ink' : 'border-line-strong bg-field text-ink hover:border-ink-3/60')}
          >
            {waits === lang || (now === lang && starts) ? <Loader2 size={12} className="animate-spin" /> : now === lang ? <Square size={10} fill="currentColor" /> : <Volume2 size={13} />}
            {languageName(lang, language)}
          </button>
        ))}
        <button type="button" aria-pressed={slow} onMouseDown={(e) => e.preventDefault()} onClick={() => setSlow(!slow)} className={chip + (slow ? 'border-accent bg-accent-soft text-accent-ink' : 'border-transparent text-ink-2 hover:text-ink')}>
          {t('listenSlow')}
        </button>
      </div>
      {made && <p className="mt-2 text-[13px] leading-[1.5] text-ink">{made}</p>}
      <p className="mt-1.5 text-[11.5px] leading-[1.4] text-ink-3" aria-live="polite">{fetches || t('listenHint')}</p>
    </div>
  );
}
