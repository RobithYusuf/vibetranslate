import { useCallback, useEffect, useMemo, useRef, useState, type CSSProperties, type PointerEvent as Pointer, type ReactNode } from 'react';
import { Check, Copy, Maximize2, Minus, Plus, X } from 'lucide-react';
import { useI18n } from '@/i18n';
import Select from '@/components/Select';
import { setClipboardText } from '@/services/clipboard';
import { REST, saidWith, type MapWord, type Spoken, type Tidy, type WordMap as Words } from '@/utils/wordMap';
import { btnGhost, btnSecondary, fieldClass } from '../ui';
import { colorOf } from './colors';
import { useSize, zoomOf } from './size';

/** A word, a topic and the middle, and how far apart they stand. */
const ROW = 40, GAP = 24, WORD = 136, TOPIC = 136, MIDDLE = 118, TO_TOPIC = 160, TO_WORD = 354;
/** Room beside the words for the lines that tie them. */
const SIDE = 24;
const LEAST_ZOOM = 0.35, MOST_ZOOM = 2;

interface Placed { word: MapWord; x: number; y: number; side: 1 | -1; color: string; topic: number }
interface Branch { topic: number; name: string; color: string; x: number; y: number; side: 1 | -1; n: number; more: { x: number; y: number; n: number } | null }

const curve = (x1: number, y1: number, x2: number, y2: number) => `M${x1},${y1} C${(x1 + x2) / 2},${y1} ${(x1 + x2) / 2},${y2} ${x2},${y2}`;
const clamp = (n: number, a: number, b: number) => Math.min(b, Math.max(a, n));
const at0 = (x: number, y: number): CSSProperties => ({ transform: `translate(${x}px, ${y}px)` });

interface Props {
  map: Words;
  said: Spoken[];
  tidy: Tidy;
  query: string;
  pick: string | null;
  onPick: (key: string | null) => void;
  onFix: (heard: string, right: string) => void;
  onMove: (key: string, topic: number) => void;
  onRename: (topic: number, name: string) => void;
  onHide: (key: string) => void;
  onList: (word: string) => void;
  onShowHidden: () => void;
  /** Along the lower edge: what there is to check. */
  bar: ReactNode;
}

/** What the user talks about, by topic. A click reads the sentences; a word is pulled to where it belongs. */
export default function Canvas({ map, said, tidy, query, pick, onPick, onFix, onMove, onRename, onHide, onList, onShowHidden, bar }: Props) {
  const { t, language } = useI18n();
  const [open, setOpen] = useState<number[]>([]);
  const [topic, setTopic] = useState<number | null>(null);
  const [over, setOver] = useState<string | null>(null);
  const area = useRef<HTMLDivElement>(null);
  const size = useSize(area);
  const named = useCallback((name: string) => (name === REST ? t('wmRest') : name), [t]);
  // Another map: its topics have other numbers.
  useEffect(() => { setTopic(null); setOpen([]); }, [map]);

  // ---- where everything stands
  const head = 32, foot = bar ? 104 : 46, free = size.h - head - foot;
  const { words, branches, height } = useMemo(() => {
    const q = query.trim().toLowerCase();
    const fits = (w: MapWord) => !q || w.key.includes(q) || [...w.with.keys()].some((k) => k.includes(q));
    /** So many words of a topic before "more": where there is little room fewer, not smaller ones. */
    const lay = (most: number) => {
      const groups = map.topics.map((g, i) => ({ topic: i, name: g.name, color: colorOf(g.name, i), n: g.words.length, all: g.words.filter(fits) })).filter((g) => g.all.length)
        .map((g) => { const shown = q || open.includes(g.topic) || g.all.length <= most + 1 ? g.all : g.all.slice(0, most); return { ...g, shown, more: g.all.length - shown.length }; });
      const rows = (g: (typeof groups)[number]) => Math.max(1.4, g.shown.length + (g.more ? 1 : 0));
      const sides: [typeof groups, typeof groups] = [[], []], tall = [0, 0];
      // The largest first, each on the side where there is more room.
      for (const g of [...groups].sort((a, b) => rows(b) - rows(a))) { const s = tall[0] <= tall[1] ? 0 : 1; sides[s].push(g); tall[s] += rows(g) * ROW + GAP; }
      const words: Placed[] = [], branches: Branch[] = [];
      sides.forEach((list, s) => {
        const side = s ? 1 : -1;
        let y = -(tall[s] - GAP) / 2;
        for (const g of list) {
          const n = rows(g), x = side * TO_WORD, first = y + ((n - g.shown.length - (g.more ? 1 : 0)) * ROW) / 2 + ROW / 2;
          g.shown.forEach((word, i) => words.push({ word, x, y: first + i * ROW, side, color: g.color, topic: g.topic }));
          branches.push({ topic: g.topic, name: g.name, color: g.color, side, n: g.n, x: side * TO_TOPIC, y: y + (n * ROW) / 2, more: g.more ? { x, y: first + g.shown.length * ROW, n: g.more } : null });
          y += n * ROW + GAP;
        }
      });
      return { words, branches, height: Math.max(...tall, 160) - GAP };
    };
    let most = 9, all = lay(most);
    while (most > 3 && all.height * 0.86 > free) all = lay(--most);
    return all;
  }, [map, query, open, free]);

  const lit = over ?? pick;
  const me = words.find((w) => w.word.key === lit) ?? null;
  const near = me ? me.word.with : null;
  const bright = (key: string) => !me || key === lit || !!near?.has(key);
  const topics = new Set(me ? words.filter((w) => bright(w.word.key)).map((w) => w.topic) : topic !== null ? [topic] : []);
  const dim = (n: number) => (me !== null || topic !== null) && !topics.has(n);

  // ---- moving about in it
  const [at, setAt] = useState({ x: 0, y: 0, z: 1 });
  const fit = useCallback(() => {
    const half = TO_WORD + WORD / 2 + SIDE;
    setAt({ x: 0, y: (head - foot) / 2, z: clamp(Math.min(size.w / (2 * half), free / height), 0.45, 1.1) });
  }, [size, height, free, foot]);
  useEffect(fit, [fit]);
  const zoom = useCallback((by: number, px = 0, py = 0) => setAt((a) => {
    const z = clamp(a.z * by, LEAST_ZOOM, MOST_ZOOM);
    return { z, x: px - ((px - a.x) * z) / a.z, y: py - ((py - a.y) * z) / a.z };
  }), []);
  useEffect(() => {
    const el = area.current;
    if (!el) return;
    const wheel = (e: WheelEvent) => {
      if ((e.target as Element).closest?.('[data-still]')) return;
      e.preventDefault();
      const r = el.getBoundingClientRect(), page = zoomOf(el);
      if (e.ctrlKey || e.metaKey) zoom(Math.exp(-e.deltaY * 0.01), (e.clientX - r.left - r.width / 2) / page, (e.clientY - r.top - r.height / 2) / page);
      else setAt((a) => ({ ...a, x: a.x - e.deltaX, y: a.y - e.deltaY }));
    };
    el.addEventListener('wheel', wheel, { passive: false });
    return () => el.removeEventListener('wheel', wheel);
  }, [zoom]);

  // A word that is pulled comes along and can be let go on a topic; anywhere else the whole map moves.
  const drag = useRef<{ x: number; y: number; ax: number; ay: number; key: string | null; moved: boolean } | null>(null);
  const [pulled, setPulled] = useState<{ key: string; x: number; y: number; to: number | null } | null>(null);
  const down = (e: Pointer) => {
    if (e.button !== 0) return;
    drag.current = { x: e.clientX, y: e.clientY, ax: at.x, ay: at.y, key: (e.target as Element).closest<HTMLElement>('[data-word]')?.dataset.word ?? null, moved: false };
  };
  const move = (e: Pointer) => {
    const d = drag.current;
    if (!d || !e.buttons) return;
    const page = zoomOf(area.current!), x = (e.clientX - d.x) / page, y = (e.clientY - d.y) / page;
    if (!d.moved && Math.hypot(x, y) < 5) return;
    d.moved = true;
    if (!d.key) return setAt((a) => ({ ...a, x: d.ax + x, y: d.ay + y }));
    const to = document.elementsFromPoint(e.clientX, e.clientY).map((n) => n.closest<HTMLElement>('[data-topic]')).find(Boolean);
    setOver(null);
    setPulled({ key: d.key, x: x / at.z, y: y / at.z, to: to ? Number(to.dataset.topic) : null });
  };
  const up = (e: Pointer) => {
    if (pulled) {
      if (e.type === 'pointerup' && pulled.to !== null && map.words.get(pulled.key)?.topic !== pulled.to) onMove(pulled.key, pulled.to);
      setPulled(null);
    }
    // After the click that comes with it: that was none on what lies under the pointer.
    setTimeout(() => { drag.current = null; }, 0);
  };
  const click = (what: () => void) => () => { if (!drag.current?.moved) what(); };

  useEffect(() => {
    if (!pick && topic === null) return;
    const key = (e: KeyboardEvent) => { if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); onPick(null); setTopic(null); } };
    window.addEventListener('keydown', key, true);
    return () => window.removeEventListener('keydown', key, true);
  }, [pick, topic, onPick]);

  const choose = (key: string) => {
    const w = map.words.get(key);
    if (w && !words.some((p) => p.word.key === key)) setOpen((o) => [...o, w.topic]);
    setTopic(null);
    onPick(pick === key ? null : key);
    setOver(null);
  };
  const ties = me && !pulled ? words.filter((w) => w.word.key !== lit && near?.has(w.word.key)) : [];
  const edge = WORD / 2;
  const word = pick ? map.words.get(pick) ?? null : null;
  const side = word ? words.find((w) => w.word.key === pick)?.side : branches.find((b) => b.topic === topic)?.side;
  const shape = branches.map((b) => `${b.topic}:${b.y}`).join() + words.map((w) => w.word.key).join();
  const others = map.topics.map((g, i) => ({ value: String(i), label: named(g.name) })).filter((o) => map.topics[Number(o.value)].name !== REST || word?.topic === Number(o.value));
  return (
    <div
      ref={area} onPointerDown={down} onPointerMove={move} onPointerUp={up} onPointerCancel={up}
      className="absolute inset-0 cursor-grab touch-none select-none overflow-hidden rounded-group active:cursor-grabbing [background-image:radial-gradient(rgb(var(--c-text)/0.075)_1px,transparent_1.2px)] [background-size:22px_22px]"
    >
      {!words.length ? (
        <p className="absolute left-1/2 top-1/2 w-[340px] -translate-x-1/2 -translate-y-1/2 text-center text-[13px] leading-[1.55] text-ink-2">{t(query ? 'histNoMatch' : 'wmEmpty')}</p>
      ) : size.w > 0 && (
        <div className="absolute left-0 top-0 origin-top-left" style={{ transform: `translate(${size.w / 2 + at.x}px, ${size.h / 2 + at.y}px) scale(${at.z})` }}>
          <svg key={shape} className="vt-lines pointer-events-none absolute left-0 top-0 overflow-visible" width="1" height="1" fill="none" strokeWidth="2" aria-hidden="true">
            {branches.map((b) => (
              <g key={b.topic} stroke={b.color} className="transition-opacity duration-150" opacity={dim(b.topic) ? 0.2 : 1}>
                <path d={curve((b.side * MIDDLE) / 2, 0, b.x - (b.side * TOPIC) / 2, b.y)} />
                {words.filter((w) => w.topic === b.topic && w.word.key !== pulled?.key).map((w) => <path key={w.word.key} d={curve(b.x + (b.side * TOPIC) / 2, b.y, w.x - w.side * edge, w.y)} opacity={bright(w.word.key) ? 1 : 0.25} />)}
                {b.more && <path d={curve(b.x + (b.side * TOPIC) / 2, b.y, b.more.x - b.side * edge, b.more.y)} opacity={me ? 0.25 : 1} />}
              </g>
            ))}
            {me && ties.filter((w) => w.side === me.side).map((w) => {
              const bend = Math.min(22, 12 + Math.abs(w.y - me.y) * 0.06), out = me.x + me.side * edge;
              return <path key={w.word.key} className="stroke-ink" strokeWidth="1.5" strokeDasharray="4 4" d={`M${out},${me.y} C${out + me.side * bend},${me.y} ${out + me.side * bend},${w.y} ${out},${w.y}`} opacity="0.6" />;
            })}
          </svg>
          <div className="absolute grid place-content-center rounded-[14px] bg-accent text-center text-accent-on" style={{ width: MIDDLE, height: 60, left: -MIDDLE / 2, top: -30 }}>
            <span className="text-[15.5px] font-semibold leading-[1.25]">{t('wmMiddle')}</span>
            <span className="text-[11.5px] tabular-nums">{t('wmSentences').replace('{n}', map.sentences.toLocaleString(language))}</span>
          </div>
          {branches.map((b) => (
            <div key={b.topic}>
              <button
                type="button" data-topic={map.topics[b.topic].name === REST ? undefined : b.topic} aria-pressed={topic === b.topic}
                onClick={click(() => { onPick(null); setTopic((x) => (x === b.topic ? null : b.topic)); })}
                className={`vt-moves absolute left-0 top-0 grid place-content-center rounded-[11px] border border-[color-mix(in_srgb,var(--c)_60%,rgb(var(--c-group)))] bg-[color-mix(in_srgb,var(--c)_24%,rgb(var(--c-group)))] px-2 text-center text-ink hover:bg-[color-mix(in_srgb,var(--c)_36%,rgb(var(--c-group)))] ${dim(b.topic) && !pulled ? 'opacity-30' : ''} ${pulled?.to === b.topic ? 'shadow-[0_0_0_4px_color-mix(in_srgb,var(--c)_55%,transparent)]' : ''}`}
                style={{ '--c': b.color, width: TOPIC, height: 48, ...at0(b.x - TOPIC / 2, b.y - 24) } as CSSProperties}
              >
                {/* A long name takes both lines: the number of words stands in the panel as well. */}
                <span className={`font-semibold ${named(b.name).length > 16 ? 'line-clamp-2 text-[12.5px] leading-[1.25] text-balance' : 'truncate text-[13.5px] leading-[1.3]'}`} style={{ maxWidth: TOPIC - 14 }} title={named(b.name)}>{named(b.name)}</span>
                {named(b.name).length <= 16 && <span className="text-[11.5px] tabular-nums text-ink-2">{t('wmWords').replace('{n}', String(b.n))}</span>}
              </button>
              {b.more && <button type="button" onClick={click(() => setOpen((o) => [...o, b.topic]))} className={`vt-moves absolute left-0 top-0 rounded-[9px] border border-line-strong bg-window px-3 text-left text-[13px] text-ink-2 hover:text-ink ${dim(b.topic) ? 'opacity-30' : ''}`} style={{ width: WORD, height: 32, ...at0(b.more.x - edge, b.more.y - 16) }}>{t('wmMore').replace('{n}', String(b.more.n))}</button>}
            </div>
          ))}
          {words.map((w) => {
            const { key, text, count } = w.word, away = pulled?.key === key ? pulled : null, together = me && key !== lit ? near?.get(key) : undefined;
            return (
              <button
                key={key} type="button" data-word={key} aria-pressed={pick === key}
                onPointerEnter={() => { if (!drag.current?.moved) setOver(key); }} onPointerLeave={() => setOver(null)}
                onFocus={(e) => { if (e.currentTarget.matches(':focus-visible')) setOver(key); }} onBlur={() => setOver(null)}
                onClick={click(() => choose(key))}
                className={`absolute left-0 top-0 flex items-center gap-2 rounded-[9px] border px-3 text-left text-[13.5px] ${away ? 'z-10 cursor-grabbing border-[var(--c)] bg-selected shadow-pop' : 'vt-moves'} ${key === lit ? 'border-[var(--c)] bg-group shadow-[inset_0_0_0_1px_var(--c)]' : together ? 'border-line-strong bg-selected' : 'border-line-strong bg-group'} ${(me && !together && key !== lit) || (topic !== null && w.topic !== topic) ? 'opacity-30' : ''}`}
                style={{ '--c': w.color, width: WORD, height: 32, ...at0(w.x - edge + (away?.x ?? 0), w.y - 16 + (away?.y ?? 0)) } as CSSProperties}
              >
                <span className="min-w-0 flex-1 truncate text-ink">{text}</span>
                <span className="text-[12px] tabular-nums text-ink-2">{count}</span>
              </button>
            );
          })}
        </div>
      )}
      {words.length > 0 && !word && topic === null && <p className="pointer-events-none absolute left-3.5 top-2.5 text-[12px] text-ink-2">{t('wmMapHint')}</p>}
      <div data-still onPointerDown={(e) => e.stopPropagation()} className="absolute inset-x-2.5 bottom-2.5 flex cursor-default flex-col gap-2">
        {words.length > 0 && (
          <div className="flex items-end justify-between">
            {tidy.hidden.length > 0 ? <button type="button" onClick={onShowHidden} className={btnSecondary}>{t('wmHidden').replace('{n}', String(tidy.hidden.length))}</button> : <span />}
            <div className="flex rounded-control border border-line bg-group p-0.5">
              <button type="button" onClick={() => zoom(1 / 1.2)} aria-label={t('filesSmaller')} className={`${btnGhost} w-7 !px-0`}><Minus size={14} /></button>
              <button type="button" onClick={() => zoom(1.2)} aria-label={t('filesLarger')} className={`${btnGhost} w-7 !px-0`}><Plus size={14} /></button>
              <button type="button" onClick={fit} aria-label={t('wmAll')} title={t('wmAll')} className={`${btnGhost} w-7 !px-0`}><Maximize2 size={13} /></button>
            </div>
          </div>
        )}
        {bar}
      </div>
      {(word || topic !== null) && (
        // Over the side the word is not on, so that it stays in sight with those that belong to it.
        <aside data-still onPointerDown={(e) => e.stopPropagation()} className={`vt-fade absolute inset-y-2.5 z-10 w-[272px] cursor-default select-text overflow-y-auto rounded-group border border-line-strong bg-window px-4 py-3.5 shadow-pop ${side === 1 ? 'left-2.5' : 'right-2.5'}`}>
          {word ? (
            <OneWord key={word.key} word={word} said={said} tidy={tidy} topics={others} onFix={onFix} onMove={onMove} onHide={onHide} onList={onList} onClose={() => onPick(null)} />
          ) : topic !== null && map.topics[topic] && (
            <OneTopic key={topic} name={named(map.topics[topic].name)} fixed={map.topics[topic].name === REST} words={map.topics[topic].words} said={said} tidy={tidy} onRename={(name) => onRename(topic, name)} onClose={() => setTopic(null)} />
          )}
        </aside>
      )}
    </div>
  );
}

const formsOf = (tidy: Tidy, key: string) => Object.keys(tidy.same).filter((k) => tidy.same[k] === key);

function Head({ title, note, onClose }: { title: string; note: string; onClose: () => void }) {
  const { t } = useI18n();
  return (
    <div className="flex items-start gap-2">
      <div className="min-w-0 flex-1"><h2 className="text-[17px] font-semibold leading-[1.25] [overflow-wrap:anywhere]">{title}</h2><p className="mt-0.5 text-[12px] tabular-nums text-ink-2">{note}</p></div>
      <button type="button" onClick={onClose} aria-label={t('histClose')} title={t('histClose')} className={`${btnGhost} w-7 !px-0`}><X size={15} /></button>
    </div>
  );
}
const small = 'mb-1.5 mt-3.5 block text-[11.5px] font-semibold text-ink-2';

function Sentences({ list }: { list: { at: number; app: string; text: string }[] }) {
  const { t, language } = useI18n();
  const [copied, setCopied] = useState(false);
  const day = useMemo(() => new Intl.DateTimeFormat(language === 'id' ? 'id-ID' : 'en-US', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' }), [language]);
  const copy = async () => { await setClipboardText(list.map((s) => s.text).join('\n')); setCopied(true); setTimeout(() => setCopied(false), 1600); };
  return (
    <>
      <div className="mt-3 flex items-center justify-between"><h3 className="text-[11.5px] font-semibold text-ink-2">{t('wmYours')}</h3><button type="button" onClick={() => void copy()} className={`${btnGhost} -mr-2`}>{copied ? <Check size={13} /> : <Copy size={13} />}{t(copied ? 'copied' : 'wmCopyAll')}</button></div>
      {list.slice(0, 20).map((s) => (
        <div key={`${s.at} ${s.text}`} className="border-b border-line py-2 last:border-0">
          <p className="line-clamp-4 text-[13px] leading-[1.45] text-ink">{s.text}</p>
          <p className="mt-0.5 text-[11.5px] text-ink-2">{[day.format(new Date(s.at)), s.app].filter(Boolean).join(', ')}</p>
        </div>
      ))}
    </>
  );
}

function OneWord({ word, said, tidy, topics, onFix, onMove, onHide, onList, onClose }: { word: MapWord; said: Spoken[]; tidy: Tidy; topics: { value: string; label: string }[]; onFix: Props['onFix']; onMove: Props['onMove']; onHide: Props['onHide']; onList: Props['onList']; onClose: () => void }) {
  const { t } = useI18n();
  const [right, setRight] = useState(word.text);
  const all = useMemo(() => saidWith(said, word.key, 60, formsOf(tidy, word.key)), [said, word.key, tidy]);
  const ok = right.trim() && right.trim() !== word.text;
  return (
    <>
      <Head title={word.text} note={t('wmTimes').replace('{n}', String(word.count))} onClose={onClose} />
      <label className={small} htmlFor="wm-right">{t('wmWrong')}</label>
      <form className="flex gap-1.5" onSubmit={(e) => { e.preventDefault(); if (ok) onFix(word.text, right.trim()); }}>
        <input id="wm-right" value={right} onChange={(e) => setRight(e.target.value)} maxLength={60} className={fieldClass} />
        <button type="submit" disabled={!ok} className={btnSecondary}>{t('wmSave')}</button>
      </form>
      <p className={small}>{t('wmTopic')}</p>
      <Select ariaLabel={t('wmTopic')} value={String(word.topic)} onChange={(v) => onMove(word.key, Number(v))} options={topics} className="w-full" />
      <div className="mt-2.5 grid grid-cols-2 gap-1.5">
        <button type="button" onClick={() => onHide(word.key)} className={btnSecondary}>{t('wmHide')}</button>
        <button type="button" onClick={() => onList(word.text)} className={btnSecondary}>{t('wmInList')}</button>
      </div>
      <Sentences list={all} />
    </>
  );
}

function OneTopic({ name, fixed, words, said, tidy, onRename, onClose }: { name: string; fixed: boolean; words: MapWord[]; said: Spoken[]; tidy: Tidy; onRename: (name: string) => void; onClose: () => void }) {
  const { t } = useI18n();
  const [own, setOwn] = useState(name);
  const all = useMemo(() => {
    const had = new Set<string>();
    return words.slice(0, 12).flatMap((w) => saidWith(said, w.key, 40, formsOf(tidy, w.key))).filter((s) => !had.has(s.text) && had.add(s.text)).sort((a, b) => b.at - a.at);
  }, [words, said, tidy]);
  const ok = own.trim() && own.trim() !== name;
  return (
    <>
      <Head title={name} note={t('wmWords').replace('{n}', String(words.length))} onClose={onClose} />
      {!fixed && (
        <>
          <label className={small} htmlFor="wm-name">{t('wmTopicName')}</label>
          <form className="flex gap-1.5" onSubmit={(e) => { e.preventDefault(); if (ok) onRename(own.trim()); }}>
            <input id="wm-name" value={own} onChange={(e) => setOwn(e.target.value)} maxLength={32} className={fieldClass} />
            <button type="submit" disabled={!ok} className={btnSecondary}>{t('wmSave')}</button>
          </form>
        </>
      )}
      <Sentences list={all} />
    </>
  );
}
