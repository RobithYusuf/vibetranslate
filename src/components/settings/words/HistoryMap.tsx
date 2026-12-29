import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ChartNoAxesColumn, ChevronLeft, ChevronRight, ListChecks, Network, X } from 'lucide-react';
import toast from 'react-hot-toast';
import { useI18n } from '@/i18n';
import { dictations, lately, type Looked, type Wrong } from '@/services/wordMap';
import { useAppStore } from '@/stores/appStore';
import { MAX_QUICK_TEXTS } from '@/utils/quickTexts';
import { MAX_CORRECTIONS, applyVoiceCorrections, rememberCorrection } from '@/utils/voiceCorrections';
import { REST, alike, repeated, wordMapOf, type Spoken } from '@/utils/wordMap';
import { Segmented, btnGhost, btnPrimary, btnSecondary } from '../ui';
import Canvas from './Canvas';
import Checks, { type Found } from './Checks';
import Reading, { AskFirst } from './Reading';
import Timeline from './Timeline';
import { keepLooked, readWithAI, stopReading, useLooked } from './looked';
import { useRest } from './size';
import { done } from './undo';

type Part = 'canvas' | 'time' | 'check';

/** History as a map: what is talked about, when, and what of it can be tidied. */
export default function HistoryMap({ query, pick, onPick, onList }: { query: string; pick: string | null; onPick: (key: string | null) => void; onList: (word: string) => void }) {
  const { t, language } = useI18n();
  const corrections = useAppStore((s) => s.voiceCorrections), setCorrections = useAppStore((s) => s.setVoiceCorrections);
  const quick = useAppStore((s) => s.prefs.quickTexts), setPref = useAppStore((s) => s.setPref);
  const { looked, reading } = useLooked();
  const [spoken, setSpoken] = useState<Spoken[] | null>(null);
  const [part, setPart] = useState<Part>('canvas');
  const [ask, setAsk] = useState(false);
  const [later, setLater] = useState(false);
  const stage = useRef<HTMLDivElement>(null);
  const rest = useRest(stage, 360, `${spoken === null} ${part === 'check'}`);
  useEffect(() => { void dictations().then(setSpoken).catch(() => setSpoken([])); }, []);
  // Something new was found: the bar says so again.
  useEffect(() => { setLater(false); }, [looked.at]);

  const said = useMemo(() => (spoken ?? []).map((s) => ({ ...s, text: applyVoiceCorrections(s.text, corrections) })), [spoken, corrections]);
  const tidy = useMemo(() => ({ same: looked.same, hidden: looked.hidden }), [looked.same, looked.hidden]);
  const map = useMemo(() => wordMapOf(said, looked.topics, [], tidy), [said, looked.topics, tidy]);
  const latest = useMemo(() => lately(said), [said]);
  const found = useMemo<Found>(() => {
    const kept = new Set(looked.kept), none = new Set(looked.noQuick), misheard = new Set(looked.wrong.flatMap((w) => w.heard.toLowerCase().split(/\s+/)));
    return {
      wrong: looked.wrong,
      same: alike(map, looked.apart),
      // Only once the AI has sorted them: what it found no topic for.
      dull: looked.topics.length ? (map.topics.find((g) => g.name === REST)?.words ?? []).map((w) => w.key).filter((k) => !kept.has(k) && !misheard.has(k)).slice(0, 24) : [],
      often: repeated(said, [...quick.map((q) => q.text), ...none]),
    };
  }, [looked, map, said, quick]);
  const n = found.wrong.length + found.same.length + (found.dull.length ? 1 : 0) + found.often.length;

  /** One change, with the way back. */
  const change = (next: Partial<Looked>, text: string, dictionary = corrections, texts = quick) => {
    const was = { looked, corrections, quick };
    keepLooked({ ...looked, ...next });
    if (dictionary !== corrections) setCorrections(dictionary);
    if (texts !== quick) setPref('quickTexts', texts);
    done(text, t('undo'), () => { keepLooked(was.looked); setCorrections(was.corrections); setPref('quickTexts', was.quick); });
  };
  const fix = (list: Wrong[]) => {
    const known = new Set(corrections.map((c) => c.from.toLowerCase()));
    if (corrections.length + list.filter((w) => !known.has(w.heard.toLowerCase())).length > MAX_CORRECTIONS) return void toast.error(t('fixFull'));
    const gone = new Set(list.map((w) => w.heard));
    change({ wrong: looked.wrong.filter((w) => !gone.has(w.heard)) }, list.length === 1 ? t('fixSaved').replace('{from}', list[0].heard).replace('{to}', list[0].right) : t('wmFixedMany').replace('{n}', String(list.length)), list.reduce((all, w) => rememberCorrection(all, w.heard, w.right), corrections));
  };
  const leave = (list: Wrong[]) => {
    const gone = new Set(list.map((w) => w.heard));
    change({ wrong: looked.wrong.filter((w) => !gone.has(w.heard)), fine: [...looked.fine, ...list.map((w) => w.heard.toLowerCase())].slice(-200) }, list.length === 1 ? t('wmLeft').replace('{word}', list[0].heard) : t('wmLeftMany').replace('{n}', String(list.length)));
  };
  /** The topics as they are now, written down so that one of them can be changed. */
  const topics = () => map.topics.filter((g) => g.name !== REST).map((g) => ({ name: g.name, words: g.words.map((w) => w.key) }));
  const move = (key: string, to: number) => {
    const name = map.topics[to]?.name, text = map.words.get(key)?.text ?? key;
    if (!name || name === REST) return;
    change({ topics: topics().map((g) => ({ ...g, words: g.name === name ? [...g.words.filter((w) => w !== key), key] : g.words.filter((w) => w !== key) })), moved: { ...looked.moved, [key]: name } }, t('wmMoved').replace('{word}', text).replace('{topic}', name));
  };
  const rename = (topic: number, name: string) => {
    const old = map.topics[topic].name;
    change({ topics: topics().map((g) => (g.name === old ? { ...g, name } : g)), moved: Object.fromEntries(Object.entries(looked.moved).map(([w, g]) => [w, g === old ? name : g])) }, t('wmRenamed').replace('{topic}', name));
  };
  const hide = (words: string[]) => {
    onPick(null);
    change({ hidden: [...new Set([...looked.hidden, ...words])] }, words.length === 1 ? t('wmHiddenOne').replace('{word}', words[0]) : t('wmHiddenMany').replace('{n}', String(words.length)));
  };
  const read = () => { setAsk(false); onPick(null); if (part === 'check') setPart('canvas'); void readWithAI(latest, [...map.words.values()].map((w) => w.text), language, t); };
  const start = () => (looked.at ? read() : setAsk(true));

  const pickOne = useCallback((key: string | null) => onPick(key), [onPick]);
  const enough = latest.length >= 5 && map.words.size >= 6;
  const example = found.wrong.length ? t('wmBarWrong').replace('{words}', found.wrong.slice(0, 3).map((w) => `“${w.heard}”`).join(', ')) : t('wmBarOther');
  const bar = n > 0 && !later && !reading && !pick && (
    <div className="flex w-full items-center gap-2 rounded-[11px] border border-warn/40 bg-group py-1.5 pl-2 pr-1.5 shadow-pop">
      <button type="button" onClick={() => setPart('check')} className="group flex min-w-0 flex-1 items-center gap-2.5 rounded-[8px] px-1.5 py-1 text-left">
        <span className="grid h-7 min-w-7 shrink-0 place-items-center rounded-full bg-warn/20 px-1.5 text-[13px] font-semibold tabular-nums text-warn">{n}</span>
        <span className="min-w-0 flex-1"><span className="block text-[13px] font-semibold text-ink group-hover:underline">{t('wmBar').replace('{n}', String(n))}</span><span className="block truncate text-[12px] text-ink-2">{example}</span></span>
      </button>
      <button type="button" onClick={() => setPart('check')} className={btnPrimary}>{t('wmBarGo')}<ChevronRight size={13} /></button>
      <button type="button" onClick={() => setLater(true)} aria-label={t('wmLater')} title={t('wmLater')} className={`${btnGhost} w-7 !px-0`}><X size={14} /></button>
    </div>
  );
  if (spoken === null) return null;
  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center gap-2">
        {part === 'check' ? (
          <button type="button" onClick={() => setPart('canvas')} className={`${btnGhost} -ml-1.5 !pl-1 font-medium`}><ChevronLeft size={16} />{t('wmBackToMap')}</button>
        ) : (
          <Segmented<Exclude<Part, 'check'>> value={part} onChange={(p) => { onPick(null); setPart(p); }} options={[{ value: 'canvas', label: t('wmPartCanvas'), icon: <Network size={13} /> }, { value: 'time', label: t('wmPartTime'), icon: <ChartNoAxesColumn size={13} /> }]} />
        )}
        {/* Gives way first: the buttons stay in one row. */}
        <span className="min-w-0 flex-1 basis-0 truncate text-[12px] tabular-nums text-ink-2">{part !== 'check' && t('wmCount').replace('{n}', String(map.words.size)).replace('{m}', map.sentences.toLocaleString(language))}</span>
        <button type="button" aria-pressed={part === 'check'} onClick={() => setPart((p) => (p === 'check' ? 'canvas' : 'check'))} className={`${btnSecondary} ${part === 'check' ? '!bg-selected' : ''}`}><ListChecks size={14} />{t('wmTodo')}{n > 0 && <span className="rounded-full bg-warn/20 px-1.5 text-[11.5px] font-semibold tabular-nums text-warn">{n}</span>}</button>
        <button type="button" disabled={!enough || !!reading} onClick={start} className={looked.at ? btnSecondary : btnPrimary}>{t(looked.at ? 'wmTidyAgain' : 'wmTidy')}</button>
      </div>
      {part === 'check' && !reading && !ask ? (
        n > 0 ? (
          <Checks
            found={found} said={said} full={quick.length >= MAX_QUICK_TEXTS} onFix={fix} onLeave={leave}
            onJoin={(g) => change({ same: { ...Object.fromEntries(Object.entries(looked.same).map(([a, b]) => [a, g.includes(b) ? g[0] : b])), ...Object.fromEntries(g.slice(1).map((w) => [w, g[0]])) } }, t('wmJoined').replace('{word}', g[0]))}
            onApart={(g) => change({ apart: [...looked.apart, ...g].slice(-300) }, t('wmLeftMany').replace('{n}', String(g.length)))}
            onHide={hide} onKeep={(w) => change({ kept: [...looked.kept, ...w].slice(-300) }, w.length === 1 ? t('wmLeft').replace('{word}', w[0]) : t('wmLeftMany').replace('{n}', String(w.length)))}
            onQuick={(r, phrase) => change({}, t('wmQuickSaved').replace('{phrase}', phrase), corrections, [{ phrase, text: r.text }, ...quick])}
            onNoQuick={(r) => change({ noQuick: [...looked.noQuick, r.text].slice(-100) }, t('wmLeftSentence'))}
          />
        ) : (
          <div className="grid place-items-center gap-1 rounded-group border border-dashed border-line-strong px-6 py-14 text-center">
            <p className="text-[14px] font-semibold text-ink">{t(looked.at ? 'wmAllDone' : 'wmNotLooked')}</p>
            <p className="max-w-[380px] text-[12.5px] leading-[1.5] text-ink-2">{t(looked.at ? 'wmAllDoneNote' : 'wmNotLookedNote')}</p>
          </div>
        )
      ) : (
        <div ref={stage} style={{ height: rest }} className="relative overflow-hidden rounded-group border border-line bg-group/30">
          {part === 'time' ? <Timeline map={map} said={said} tidy={tidy} query={query} /> : (
            <Canvas
              map={map} said={said} tidy={tidy} query={query} pick={pick} onPick={pickOne} bar={bar || null}
              onFix={(heard, right) => { onPick(null); fix([{ heard, right }]); }} onMove={(k, to) => { onPick(null); move(k, to); }} onRename={rename} onHide={(k) => hide([k])} onList={onList}
              onShowHidden={() => change({ hidden: [], kept: [...looked.kept, ...looked.hidden].slice(-300) }, t('wmShown').replace('{n}', String(looked.hidden.length)))}
            />
          )}
          {reading ? <Reading {...reading} onStop={stopReading} /> : ask && <AskFirst n={latest.length} onYes={read} onNo={() => setAsk(false)} />}
        </div>
      )}
    </div>
  );
}
