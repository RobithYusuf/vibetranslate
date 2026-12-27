import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type PointerEvent as Pointer } from 'react';
import { createPortal } from 'react-dom';
import { Check, Copy, Loader2, Maximize2, Minus, Plus, Search, X } from 'lucide-react';
import toast from 'react-hot-toast';
import { useI18n } from '@/i18n';
import { setClipboardText } from '@/services/clipboard';
import { diag, errorKind } from '@/services/diag';
import { NoMoreToday, dictations, lately, lookThrough, readLooked, saveLooked, type Looked, type Wrong } from '@/services/wordMap';
import { useAppStore } from '@/stores/appStore';
import { isMac } from '@/utils/helpers';
import { MAX_QUICK_PHRASE, MAX_QUICK_TEXTS } from '@/utils/quickTexts';
import { applyVoiceCorrections, rememberCorrection, MAX_CORRECTIONS } from '@/utils/voiceCorrections';
import { REST, repeated, saidWith, wordMapOf, type MapWord, type Repeated, type Spoken } from '@/utils/wordMap';
import { btnGhost, btnPrimary, btnSecondary, fieldClass } from './ui';

const COLORS = ['#5b9dff', '#35c08f', '#ff7fa8', '#eba63c', '#a78bfa', '#38bdd0', '#9a9aa2'];
/** A word, a topic and the middle, and how far apart they stand. */
const ROW = 42, GAP = 26, WORD = 188, TOPIC = 142, MIDDLE = 140, TO_TOPIC = 224, TO_WORD = 440;
/** Room beside the words for the lines that tie them. */
const SIDE = 52;
const LEAST_ZOOM = 0.35, MOST_ZOOM = 2;

interface Placed { word: MapWord; x: number; y: number; side: 1 | -1; color: string; topic: number }
interface Branch { topic: number; name: string; color: string; x: number; y: number; side: 1 | -1; more: { x: number; y: number; n: number } | null }

const curve = (x1: number, y1: number, x2: number, y2: number) => `M${x1},${y1} C${(x1 + x2) / 2},${y1} ${(x1 + x2) / 2},${y2} ${x2},${y2}`;
const clamp = (n: number, a: number, b: number) => Math.min(b, Math.max(a, n));

/** Settings › History: what the user talks about, as a map over the whole window. It is there to be used: what
 *  was misheard goes to the dictionary, what is said over and over becomes a quick text. */
export default function WordMap({ onClose }: { onClose: () => void }) {
  const { t, language } = useI18n();
  const corrections = useAppStore((s) => s.voiceCorrections);
  const setCorrections = useAppStore((s) => s.setVoiceCorrections);
  const quick = useAppStore((s) => s.prefs.quickTexts);
  const setPref = useAppStore((s) => s.setPref);
  const [spoken, setSpoken] = useState<Spoken[] | null>(null);
  const [looked, setLooked] = useState<Looked>(readLooked);
  const [works, setWorks] = useState(false);
  const [query, setQuery] = useState('');
  const [open, setOpen] = useState<number[]>([]);
  const [pick, setPick] = useState<string | null>(null);
  const [over, setOver] = useState<string | null>(null);
  const [todo, setTodo] = useState(false);
  const [ask, setAsk] = useState(false);

  useEffect(() => { void dictations().then(setSpoken).catch(() => setSpoken([])); }, []);
  const said = useMemo(() => (spoken ?? []).map((s) => ({ ...s, text: applyVoiceCorrections(s.text, corrections) })), [spoken, corrections]);
  const map = useMemo(() => wordMapOf(said, looked.topics, looked.wrong.map((w) => w.heard).filter((w) => !/\s/.test(w))), [said, looked]);
  const often = useMemo(() => repeated(said, quick.map((q) => q.text)), [said, quick]);
  const wrongOf = useMemo(() => new Map(looked.wrong.map((w) => [w.heard.toLowerCase(), w])), [looked]);

  const keep = (next: Looked) => { setLooked(next); saveLooked(next); };
  const settle = (w: Wrong, yes: boolean) => {
    if (yes && corrections.length >= MAX_CORRECTIONS && !corrections.some((c) => c.from.toLowerCase() === w.heard.toLowerCase())) return void toast.error(t('fixFull'));
    if (yes) {
      setCorrections(rememberCorrection(corrections, w.heard, w.right));
      toast.success(t('fixSaved').replace('{from}', w.heard).replace('{to}', w.right));
    }
    keep({ ...looked, wrong: looked.wrong.filter((x) => x.heard !== w.heard), fine: yes ? looked.fine : [...looked.fine, w.heard.toLowerCase()].slice(-200) });
    if (pick === w.heard.toLowerCase()) setPick(null);
  };
  const latest = useMemo(() => lately(said), [said]);
  const look = async () => {
    setAsk(false);
    setWorks(true);
    try {
      const found = await lookThrough(latest, [...map.words.values()].map((w) => w.text), language);
      const known = new Set([...looked.fine, ...corrections.map((c) => c.from.toLowerCase())]);
      const wrong = found.wrong.filter((w) => !known.has(w.heard.toLowerCase()));
      keep({ ...looked, topics: found.topics, wrong });
      setPick(null);
      setOpen([]);
      if (wrong.length) setTodo(true); else toast.success(t('wmTidied'));
    } catch (e) {
      diag('history', `not looked through: ${errorKind(String(e))}`);
      toast.error(t(e instanceof NoMoreToday ? 'wmNoMore' : 'wmFailed'));
    } finally {
      setWorks(false);
    }
  };

  const [size, setSize] = useState({ w: 0, h: 0 });
  /** So many words of a topic before "more": in a low window fewer, not smaller ones. */
  const most = size.h > 680 ? 7 : 5;

  // ---- where everything stands
  const { words, branches, height } = useMemo(() => {
    const q = query.trim().toLowerCase();
    const fits = (w: MapWord) => !q || w.key.includes(q) || [...w.with.keys()].some((k) => k.includes(q));
    const groups = map.topics.map((g, topic) => ({ topic, name: g.name === REST ? t('wmRest') : g.name, color: COLORS[g.name === REST ? 6 : topic % 6], all: g.words.filter(fits) })).filter((g) => g.all.length)
      .map((g) => { const all = q || open.includes(g.topic) || g.all.length <= most + 1 ? g.all : g.all.slice(0, most); return { ...g, shown: all, more: g.all.length - all.length }; });
    const rows = (g: (typeof groups)[number]) => g.shown.length + (g.more ? 1 : 0);
    const sides: [typeof groups, typeof groups] = [[], []], tall = [0, 0];
    // The largest first, each on the side where there is more room.
    for (const g of [...groups].sort((a, b) => rows(b) - rows(a))) { const s = tall[0] <= tall[1] ? 0 : 1; sides[s].push(g); tall[s] += rows(g) * ROW + GAP; }
    const words: Placed[] = [], branches: Branch[] = [];
    sides.forEach((list, s) => {
      const side = s ? 1 : -1;
      let y = -(tall[s] - GAP) / 2;
      for (const g of list) {
        const n = rows(g), x = side * TO_WORD;
        g.shown.forEach((word, i) => words.push({ word, x, y: y + i * ROW + ROW / 2, side, color: g.color, topic: g.topic }));
        branches.push({ topic: g.topic, name: g.name, color: g.color, side, x: side * TO_TOPIC, y: y + (n * ROW) / 2, more: g.more ? { x, y: y + (n - 0.5) * ROW, n: g.more } : null });
        y += n * ROW + GAP;
      }
    });
    return { words, branches, height: Math.max(...tall, 160) };
  }, [map, query, open, most, t]);

  const lit = over ?? pick;
  const me = words.find((w) => w.word.key === lit) ?? null;
  const near = me ? me.word.with : null;
  const bright = (key: string) => !me || key === lit || !!near?.has(key);
  const topics = new Set(me ? words.filter((w) => bright(w.word.key)).map((w) => w.topic) : []);

  // ---- moving about in it
  const area = useRef<HTMLDivElement>(null);
  const [at, setAt] = useState({ x: 0, y: 0, z: 1 });
  useLayoutEffect(() => {
    if (!area.current) return;
    const see = new ResizeObserver(([e]) => setSize({ w: e.contentRect.width, h: e.contentRect.height }));
    see.observe(area.current);
    return () => see.disconnect();
  }, []);
  const fit = useCallback(() => {
    const half = TO_WORD + WORD / 2, z = clamp(Math.min(size.w / (2 * (half + SIDE)), size.h / (height + 76)), 0.62, 1.1);
    // Not enough room beside the panel: the left half whole, rather than words cut off on both sides.
    setAt({ x: Math.max(0, (half + SIDE) * z - size.w / 2), y: 0, z });
  }, [size, height]);
  useEffect(fit, [fit]);
  // The chosen word stays in sight, also when the panel takes a part of the room.
  const chosen = words.find((w) => w.word.key === pick);
  useEffect(() => {
    if (!chosen || !size.w) return;
    setAt((a) => {
      const half = size.w / 2 - (WORD / 2 + SIDE) * a.z, tall = size.h / 2 - 40;
      return { ...a, x: clamp(a.x, -half - chosen.x * a.z, half - chosen.x * a.z), y: clamp(a.y, -tall - chosen.y * a.z, tall - chosen.y * a.z) };
    });
  }, [chosen, size]);
  const zoom = useCallback((by: number, px = 0, py = 0) => setAt((a) => {
    const z = clamp(a.z * by, LEAST_ZOOM, MOST_ZOOM);
    return { z, x: px - ((px - a.x) * z) / a.z, y: py - ((py - a.y) * z) / a.z };
  }), []);
  useEffect(() => {
    const el = area.current;
    if (!el) return;
    const wheel = (e: WheelEvent) => {
      e.preventDefault();
      const r = el.getBoundingClientRect();
      if (e.ctrlKey || e.metaKey) zoom(Math.exp(-e.deltaY * 0.01), e.clientX - r.left - r.width / 2, e.clientY - r.top - r.height / 2);
      else setAt((a) => ({ ...a, x: a.x - e.deltaX, y: a.y - e.deltaY }));
    };
    el.addEventListener('wheel', wheel, { passive: false });
    return () => el.removeEventListener('wheel', wheel);
  }, [zoom]);
  const drag = useRef<{ x: number; y: number; ax: number; ay: number; moved: boolean } | null>(null);
  const down = (e: Pointer) => { if (e.button === 0) drag.current = { x: e.clientX, y: e.clientY, ax: at.x, ay: at.y, moved: false }; };
  const move = (e: Pointer) => {
    const d = drag.current;
    if (!d || !e.buttons) return;
    if (!d.moved && Math.hypot(e.clientX - d.x, e.clientY - d.y) < 5) return;
    d.moved = true;
    setAt((a) => ({ ...a, x: d.ax + e.clientX - d.x, y: d.ay + e.clientY - d.y }));
  };
  /** Let go after moving the map: that was no click on what lies under the pointer. */
  const click = (what: () => void) => () => { if (!drag.current?.moved) what(); };

  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    box.current?.focus();
    const key = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      e.preventDefault();
      e.stopPropagation();
      if (ask) setAsk(false); else if (pick) setPick(null); else if (todo) setTodo(false); else onClose();
    };
    window.addEventListener('keydown', key, true);
    return () => window.removeEventListener('keydown', key, true);
  }, [onClose, pick, todo, ask]);

  const choose = (key: string) => {
    const w = map.words.get(key);
    if (w && !words.some((p) => p.word.key === key)) { setQuery(''); setOpen((o) => [...o, w.topic]); }
    setPick((p) => (p === key ? null : key));
    setOver(null);
  };
  const open2do = looked.wrong.length + often.length;
  const ties = me ? words.filter((w) => w.word.key !== lit && near?.has(w.word.key)) : [];
  const edge = WORD / 2;
  const empty = spoken !== null && !words.length;
  const word = pick ? map.words.get(pick) ?? null : null;
  return createPortal(
    <div ref={box} tabIndex={-1} role="dialog" aria-modal="true" aria-label={t('wmTitle')} className="vt-fade fixed inset-0 z-[55] flex flex-col bg-window text-ink outline-none">
      <div data-tauri-drag-region className={`flex shrink-0 items-center gap-2.5 border-b border-line py-2.5 pr-3 ${isMac() ? 'pl-[92px]' : 'pl-4'}`}>
        <div className="pointer-events-none mr-auto min-w-0">
          <h1 className="truncate text-[15px] font-semibold leading-[1.25]">{t('wmTitle')}</h1>
          <p className="truncate text-[12px] leading-[1.4] text-ink-2">{spoken === null ? t('wmCounting') : t('wmCount').replace('{n}', String(map.words.size)).replace('{m}', map.sentences.toLocaleString(language))}</p>
        </div>
        <div className="relative w-[222px] shrink-0">
          <Search size={14} className="pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2 text-ink-3" />
          <input value={query} onChange={(e) => setQuery(e.target.value)} placeholder={t('wmFind')} aria-label={t('wmFind')} className={`${fieldClass} pl-8`} />
        </div>
        {open2do > 0 && <button type="button" aria-pressed={todo && !pick} onClick={() => { setPick(null); setTodo((v) => (pick ? true : !v)); }} className={btnSecondary}>{t('wmTodo')}<span className="rounded-full bg-warn/20 px-1.5 text-[11.5px] font-semibold tabular-nums text-warn">{open2do}</span></button>}
        <button type="button" disabled={works || map.words.size < 6} onClick={() => { setPick(null); setAsk(true); }} className={btnPrimary}>{works && <Loader2 size={13} className="animate-spin" />}{t('wmTidy')}</button>
        <button type="button" onClick={onClose} aria-label={t('updateClose')} className={`${btnGhost} w-7 !px-0`}><X size={15} /></button>
      </div>
      <div className="flex min-h-0 flex-1">
        <div ref={area} onPointerDown={down} onPointerMove={move} className="relative min-w-0 flex-1 cursor-grab touch-none select-none overflow-hidden active:cursor-grabbing [background-image:linear-gradient(rgb(var(--c-text)/0.035)_1px,transparent_1px),linear-gradient(90deg,rgb(var(--c-text)/0.035)_1px,transparent_1px)] [background-size:32px_32px]" style={{ backgroundPosition: `${size.w / 2 + at.x}px ${size.h / 2 + at.y}px` }}>
          {empty ? (
            <p className="absolute left-1/2 top-1/2 w-[340px] -translate-x-1/2 -translate-y-1/2 text-center text-[13px] leading-[1.55] text-ink-2">{t(query ? 'histNoMatch' : 'wmEmpty')}</p>
          ) : spoken !== null && (
            <div className="absolute left-0 top-0 origin-top-left" style={{ transform: `translate(${size.w / 2 + at.x}px, ${size.h / 2 + at.y}px) scale(${at.z})` }}>
              <svg className="pointer-events-none absolute left-0 top-0 overflow-visible" width="1" height="1" fill="none" strokeWidth="2" aria-hidden="true">
                {branches.map((b) => (
                  <g key={b.topic} stroke={b.color} className="transition-opacity duration-150" opacity={!me || topics.has(b.topic) ? 1 : 0.2}>
                    <path d={curve((b.side * MIDDLE) / 2, 0, b.x - (b.side * TOPIC) / 2, b.y)} />
                    {words.filter((w) => w.topic === b.topic).map((w) => <path key={w.word.key} d={curve(b.x + (b.side * TOPIC) / 2, b.y, w.x - w.side * edge, w.y)} opacity={bright(w.word.key) ? 1 : 0.25} />)}
                    {b.more && <path d={curve(b.x + (b.side * TOPIC) / 2, b.y, b.more.x - b.side * edge, b.more.y)} opacity={me ? 0.25 : 1} />}
                  </g>
                ))}
                {me && ties.map((w) => {
                  const bend = Math.min(64, 26 + Math.abs(w.y - me.y) * 0.12), out = me.x + me.side * edge;
                  return <path key={w.word.key} className="stroke-ink" strokeWidth="1.5" strokeDasharray="5 5" d={w.side === me.side ? `M${out},${me.y} C${out + me.side * bend},${me.y} ${out + me.side * bend},${w.y} ${out},${w.y}` : curve(me.x - me.side * edge, me.y, w.x - w.side * edge, w.y)} />;
                })}
              </svg>
              <div className="absolute grid place-content-center rounded-[14px] bg-accent text-center text-accent-on" style={{ width: MIDDLE, height: 66, left: -MIDDLE / 2, top: -33 }}>
                <span className="text-[17px] font-semibold leading-[1.25]">{t('wmMiddle')}</span>
                <span className="text-[12.5px] tabular-nums">{t('wmSentences').replace('{n}', map.sentences.toLocaleString(language))}</span>
              </div>
              {branches.map((b) => (
                <div key={b.topic}>
                  <button
                    type="button"
                    onClick={click(() => setOpen((o) => (o.includes(b.topic) ? o.filter((x) => x !== b.topic) : [...o, b.topic])))}
                    className={`absolute grid place-items-center rounded-[11px] border border-[color-mix(in_srgb,var(--c)_60%,rgb(var(--c-group)))] bg-[color-mix(in_srgb,var(--c)_24%,rgb(var(--c-group)))] px-2 text-[15px] font-semibold leading-[1.2] text-ink transition-opacity duration-150 ${!me || topics.has(b.topic) ? '' : 'opacity-35'}`}
                    style={{ '--c': b.color, width: TOPIC, height: 46, left: b.x - TOPIC / 2, top: b.y - 23 } as CSSProperties}
                  >
                    <span className="line-clamp-2 text-balance">{b.name}</span>
                  </button>
                  {b.more && <button type="button" onClick={click(() => setOpen((o) => [...o, b.topic]))} className={`absolute rounded-[9px] border border-line-strong px-3 text-left text-[14px] text-ink-2 hover:text-ink ${me ? 'opacity-35' : ''}`} style={{ width: WORD, height: 34, left: b.more.x - edge, top: b.more.y - 17 }}>{t('wmMore').replace('{n}', String(b.more.n))}</button>}
                </div>
              ))}
              {words.map((w) => {
                const { key, text, count } = w.word, together = me && key !== lit ? near?.get(key) : undefined, wrong = wrongOf.has(key);
                return (
                  <button
                    key={key}
                    type="button"
                    aria-pressed={pick === key}
                    onPointerEnter={() => setOver(key)}
                    onPointerLeave={() => setOver(null)}
                    onFocus={(e) => { if (e.currentTarget.matches(':focus-visible')) setOver(key); }}
                    onBlur={() => setOver(null)}
                    onClick={click(() => choose(key))}
                    className={`absolute flex items-center gap-2 rounded-[9px] border px-3 text-left text-[14.5px] transition-[opacity,background-color] duration-150 ${key === lit ? 'border-[var(--c)] bg-group shadow-[inset_0_0_0_1px_var(--c)]' : together ? 'border-line-strong bg-selected' : 'border-line-strong bg-group hover:bg-group-2'} ${bright(key) ? '' : 'opacity-35'}`}
                    style={{ '--c': w.color, width: WORD, height: 34, left: w.x - edge, top: w.y - 17 } as CSSProperties}
                  >
                    <span className="min-w-0 flex-1 truncate">{text}</span>
                    {wrong && <span className="rounded-full bg-warn/20 px-1.5 text-[11.5px] font-semibold text-warn">{t('wmCheck')}</span>}
                    <span className="text-[12.5px] tabular-nums text-ink-2">{together ? t('wmTogether').replace('{n}', String(together)) : count}</span>
                  </button>
                );
              })}
            </div>
          )}
          {!empty && (
            <div onPointerDown={(e) => e.stopPropagation()} className="absolute bottom-3 left-1/2 flex -translate-x-1/2 cursor-default rounded-control border border-line bg-group p-0.5">
              <button type="button" onClick={() => zoom(1 / 1.2)} aria-label={t('filesSmaller')} className={`${btnGhost} w-7 !px-0`}><Minus size={14} /></button>
              <button type="button" onClick={() => zoom(1.2)} aria-label={t('filesLarger')} className={`${btnGhost} w-7 !px-0`}><Plus size={14} /></button>
              <button type="button" onClick={fit} aria-label={t('wmAll')} title={t('wmAll')} className={`${btnGhost} w-7 !px-0`}><Maximize2 size={13} /></button>
            </div>
          )}
        </div>
        {ask ? (
          <aside className="w-[312px] shrink-0 overflow-y-auto border-l border-line px-4 py-4">
            <h2 className="text-[17px] font-semibold leading-[1.3]">{t('wmTidy')}</h2>
            <p className="mt-2 text-[13px] leading-[1.55] text-ink-2 text-pretty">{t('wmTidyNote').replace('{n}', String(latest.length))}</p>
            <div className="mt-4 flex gap-2">
              <button type="button" onClick={() => void look()} className={btnPrimary}>{t('wmSend')}</button>
              <button type="button" onClick={() => setAsk(false)} className={btnSecondary}>{t('cancel')}</button>
            </div>
          </aside>
        ) : word ? (
          <aside className="w-[312px] shrink-0 overflow-y-auto border-l border-line px-4 py-4">
            <OneWord word={word} said={said} wrong={wrongOf.get(word.key)} map={map.words} onSettle={settle} onPick={choose} onClose={() => setPick(null)} />
          </aside>
        ) : todo && open2do > 0 && (
          <aside className="w-[312px] shrink-0 overflow-y-auto border-l border-line px-4 py-4">
            <div className="flex items-start gap-2"><h2 className="flex-1 text-[17px] font-semibold leading-[1.3]">{t('wmTodo')}</h2><button type="button" onClick={() => setTodo(false)} aria-label={t('updateClose')} className={`${btnGhost} w-7 !px-0`}><X size={15} /></button></div>
            {looked.wrong.length > 0 && <h3 className="mt-3 text-[12px] font-semibold text-ink-2">{t('wmMisheard')}</h3>}
            {looked.wrong.map((w) => <Misheard key={w.heard} wrong={w} onSettle={settle} />)}
            {often.length > 0 && <h3 className="mt-5 text-[12px] font-semibold text-ink-2">{t('wmOften')}</h3>}
            {often.map((r) => <Often key={r.text} said={r} full={quick.length >= MAX_QUICK_TEXTS} onSave={(phrase) => { setPref('quickTexts', [{ phrase, text: r.text }, ...quick]); toast.success(t('wmQuickSaved').replace('{phrase}', phrase)); }} />)}
          </aside>
        )}
      </div>
    </div>,
    document.body,
  );
}

function Misheard({ wrong, onSettle }: { wrong: Wrong; onSettle: (w: Wrong, yes: boolean) => void }) {
  const { t } = useI18n();
  const [right, setRight] = useState(wrong.right);
  return (
    <div className="border-b border-line py-3 last:border-0">
      <p className="text-[13px] leading-[1.45] text-ink"><span className="font-medium text-warn">{wrong.heard}</span> {t('wmMeant')}</p>
      <input value={right} onChange={(e) => setRight(e.target.value)} maxLength={60} aria-label={t('wmMeant')} className={`${fieldClass} mt-1.5`} />
      <div className="mt-2 flex gap-2">
        <button type="button" disabled={!right.trim() || right.trim() === wrong.heard} onClick={() => onSettle({ ...wrong, right: right.trim() }, true)} className={btnPrimary}>{t('wmYes')}</button>
        <button type="button" onClick={() => onSettle(wrong, false)} className={btnSecondary}>{t('wmNo')}</button>
      </div>
    </div>
  );
}

function Often({ said, full, onSave }: { said: Repeated; full: boolean; onSave: (phrase: string) => void }) {
  const { t } = useI18n();
  const [phrase, setPhrase] = useState('');
  return (
    <div className="border-b border-line py-3 last:border-0">
      <p className="text-[13px] leading-[1.5] text-ink">{said.text}</p>
      <p className="mt-0.5 text-[12px] text-ink-2">{t('wmTimes').replace('{n}', String(said.times))}</p>
      <form className="mt-2 flex gap-2" onSubmit={(e) => { e.preventDefault(); if (phrase.trim() && !full) onSave(phrase.trim()); }}>
        <input value={phrase} onChange={(e) => setPhrase(e.target.value)} maxLength={MAX_QUICK_PHRASE} placeholder={t('wmPhrase')} aria-label={t('wmPhrase')} className={fieldClass} />
        <button type="submit" disabled={!phrase.trim() || full} className={btnSecondary}>{t('wmSave')}</button>
      </form>
    </div>
  );
}

function OneWord({ word, said, wrong, map, onSettle, onPick, onClose }: { word: MapWord; said: Spoken[]; wrong?: Wrong; map: Map<string, MapWord>; onSettle: (w: Wrong, yes: boolean) => void; onPick: (key: string) => void; onClose: () => void }) {
  const { t, language } = useI18n();
  const [copied, setCopied] = useState(false);
  const all = useMemo(() => saidWith(said, word.key, 40), [said, word.key]);
  const day = useMemo(() => new Intl.DateTimeFormat(language === 'id' ? 'id-ID' : 'en-US', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' }), [language]);
  const near = [...word.with].sort((a, b) => b[1] - a[1]).slice(0, 8);
  const copy = async () => { await setClipboardText(all.map((s) => s.text).join('\n')); setCopied(true); setTimeout(() => setCopied(false), 1600); };
  return (
    <>
      <div className="flex items-start gap-2"><h2 className="min-w-0 flex-1 text-[20px] font-semibold leading-[1.25] [overflow-wrap:anywhere]">{word.text}</h2><button type="button" onClick={onClose} aria-label={t('updateClose')} className={`${btnGhost} w-7 !px-0`}><X size={15} /></button></div>
      <p className="mt-0.5 text-[12.5px] tabular-nums text-ink-2">{t('wmTimes').replace('{n}', String(word.count))}</p>
      {wrong && <Misheard key={wrong.heard} wrong={wrong} onSettle={onSettle} />}
      {near.length > 0 && <h3 className="mt-4 text-[12px] font-semibold text-ink-2">{t('wmNear')}</h3>}
      <div className="mt-2 flex flex-wrap gap-1.5">{near.map(([k]) => <button key={k} type="button" onClick={() => onPick(k)} className={btnSecondary}>{map.get(k)?.text ?? k}</button>)}</div>
      <div className="mt-5 flex items-center justify-between"><h3 className="text-[12px] font-semibold text-ink-2">{t('wmYours')}</h3><button type="button" onClick={() => void copy()} className={btnGhost}>{copied ? <Check size={13} /> : <Copy size={13} />}{t(copied ? 'copied' : 'wmCopyAll')}</button></div>
      {all.slice(0, 12).map((s) => (
        <div key={`${s.at} ${s.text}`} className="select-text border-b border-line py-2 last:border-0">
          <p className="line-clamp-4 text-[13px] leading-[1.5] text-ink">{s.text}</p>
          <p className="mt-0.5 text-[11.5px] text-ink-2">{[day.format(new Date(s.at)), s.app].filter(Boolean).join(', ')}</p>
        </div>
      ))}
    </>
  );
}
