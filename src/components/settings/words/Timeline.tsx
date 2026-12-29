import { useId, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { Check, ChevronLeft, ChevronRight, Copy } from 'lucide-react';
import { useI18n } from '@/i18n';
import { setClipboardText } from '@/services/clipboard';
import { REST, daysOf, type Spoken, type Tidy, type WordMap as Words } from '@/utils/wordMap';
import { btnGhost, btnSecondary } from '../ui';
import { colorOf } from './colors';

const DAYS = 28, SIDE = 16, TOP = 36, FOOT = 26;

/** A line through all points that never swings past them. */
function smooth(p: [number, number][]): string {
  const step = p[1][0] - p[0][0];
  const lean = p.map((_, i) => {
    if (!i || i === p.length - 1) return 0;
    const a = p[i][1] - p[i - 1][1], b = p[i + 1][1] - p[i][1];
    return a * b <= 0 ? 0 : (2 * a * b) / (a + b) / step;
  });
  return p.reduce((d, [x, y], i) => (i ? `${d}C${p[i - 1][0] + step / 3},${p[i - 1][1] + (lean[i - 1] * step) / 3} ${x - step / 3},${y - (lean[i] * step) / 3} ${x},${y}` : `M${x},${y}`), '');
}

/** When something was talked about: a ridge for each topic over four weeks, and below it what was said on the chosen day. */
export default function Timeline({ map, said, tidy, query }: { map: Words; said: Spoken[]; tidy: Tidy; query: string }) {
  const { t, language } = useI18n();
  const id = useId().replace(/:/g, '');
  const today = new Date().toDateString();
  // Counted again when a new day begins, not with every picture.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const all = useMemo(() => daysOf(said, map, Date.now(), DAYS, tidy), [said, map, tidy, today]);
  const rows = useMemo(() => all.topics.map((d) => ({ ...d, name: map.topics[d.topic].name === REST ? t('wmRest') : map.topics[d.topic].name, rest: map.topics[d.topic].name === REST, color: colorOf(map.topics[d.topic].name, d.topic), total: d.days.reduce((a, b) => a + b, 0) })).filter((r) => r.total > 0), [all, map, t]);
  const [day, setDay] = useState(DAYS - 1);
  const [one, setOne] = useState<number | null>(null);
  const [over, setOver] = useState<number | null>(null);
  const [copied, setCopied] = useState(false);
  const q = query.trim().toLowerCase();
  const shown = (topic: number) => (one !== null ? one === topic : !q || map.topics[topic].name.toLowerCase().includes(q) || map.topics[topic].words.some((w) => w.key.includes(q)));

  const box = useRef<HTMLDivElement>(null);
  const [size, setSize] = useState({ w: 0, h: 0 });
  useLayoutEffect(() => {
    if (!box.current) return;
    const see = new ResizeObserver(([e]) => setSize({ w: e.contentRect.width, h: e.contentRect.height }));
    see.observe(box.current);
    return () => see.disconnect();
  }, []);

  const date = (n: number, o: Intl.DateTimeFormatOptions) => { const d = new Date(); d.setDate(d.getDate() - (DAYS - 1 - n)); return new Intl.DateTimeFormat(language === 'id' ? 'id-ID' : 'en-US', o).format(d); };
  const name = (n: number) => (n === DAYS - 1 ? t('histToday') : n === DAYS - 2 ? t('histYesterday') : date(n, { weekday: 'long', day: 'numeric', month: 'long' }));
  const x = (n: number) => SIDE + (n * (size.w - 2 * SIDE)) / (DAYS - 1);
  const most = Math.max(1, ...rows.flatMap((r) => r.days));
  const gap = rows.length ? (size.h - TOP - FOOT - 4) / rows.length : 0, tall = Math.min(gap * 1.5, 120);
  // A little calmer than the bare numbers, which stand in the note.
  const soft = (d: number[], n: number) => (d[n] * 2 + (d[n - 1] ?? d[n]) + (d[n + 1] ?? d[n])) / 4;
  const y = (row: number, d: number[], n: number) => TOP + gap * (row + 1) - (soft(d, n) / most) * tall;
  const sum = (n: number) => rows.reduce((a, r) => a + (shown(r.topic) ? r.days[n] : 0), 0);
  const best = Array.from({ length: DAYS }, (_, n) => n).reduce((a, n) => (sum(n) > sum(a) ? n : a), 0);
  const here = all.said[day].filter((s) => shown(s.topic));
  const at = (e: React.PointerEvent) => { const r = e.currentTarget.getBoundingClientRect(); return Math.max(0, Math.min(DAYS - 1, Math.round(((e.clientX - r.left - SIDE) / (r.width - 2 * SIDE)) * (DAYS - 1)))); };
  const copy = async () => { await setClipboardText(here.map((s) => s.text).join('\n')); setCopied(true); setTimeout(() => setCopied(false), 1600); };
  const note = over !== null ? rows.filter((r) => shown(r.topic) && r.days[over]).sort((a, b) => b.days[over] - a.days[over]) : [];

  if (!rows.length) return <p className="absolute left-1/2 top-1/2 w-[340px] -translate-x-1/2 -translate-y-1/2 text-center text-[13px] leading-[1.55] text-ink-2">{t('wmNoDays')}</p>;
  return (
    <div className="absolute inset-0 flex flex-col">
      <div className="flex shrink-0 flex-wrap gap-1.5 px-3 pt-2.5">
        {rows.map((r) => (
          <button key={r.topic} type="button" aria-pressed={one === r.topic} onClick={() => setOne((o) => (o === r.topic ? null : r.topic))} className={`flex items-center gap-1.5 rounded-full border px-2.5 py-0.5 text-[12.5px] transition-colors duration-150 ${one === r.topic ? 'border-ink-3 bg-selected text-ink' : 'border-line text-ink-2 hover:text-ink'}`}>
            <i className="h-2 w-2 rounded-full" style={{ background: r.color }} />{r.name}<b className="font-semibold tabular-nums text-ink">{r.total}</b>
          </button>
        ))}
      </div>
      <div
        ref={box} tabIndex={0} role="slider" aria-label={t('wmDay')} aria-valuemin={0} aria-valuemax={DAYS - 1} aria-valuenow={day} aria-valuetext={`${name(day)}, ${t('wmSentences').replace('{n}', String(here.length))}`}
        onKeyDown={(e) => { const s = { ArrowLeft: -1, ArrowRight: 1 }[e.key]; if (s) { e.preventDefault(); setDay((d) => Math.max(0, Math.min(DAYS - 1, d + s))); } }}
        onPointerDown={(e) => { if (e.button === 0) { e.currentTarget.setPointerCapture(e.pointerId); setDay(at(e)); } }}
        onPointerMove={(e) => { const n = at(e); setOver(n); if (e.buttons === 1) setDay(n); }}
        onPointerLeave={() => setOver(null)}
        className="relative min-h-[150px] flex-1 cursor-pointer touch-none select-none outline-none focus-visible:shadow-[inset_0_0_0_2px_rgb(var(--c-accent))]"
      >
        {size.w > 0 && (
          <svg width={size.w} height={size.h} className="absolute inset-0" aria-hidden="true">
            <defs>{rows.map((r, i) => <linearGradient key={r.topic} id={`${id}${r.topic}`} x1="0" x2="0" y1={TOP + gap * (i + 1) - tall} y2={TOP + gap * (i + 1)} gradientUnits="userSpaceOnUse"><stop offset="0" stopColor={r.color} stopOpacity="0.85" /><stop offset="1" stopColor={r.color} stopOpacity="0.06" /></linearGradient>)}</defs>
            {[6, 13, 20, 27].map((n) => (
              <g key={n}>
                <path d={`M${x(n)},${TOP - 8}V${size.h - FOOT}`} className="stroke-line" />
                <text x={x(n)} y={size.h - 9} textAnchor={n === DAYS - 1 ? 'end' : 'middle'} className="fill-[rgb(var(--c-text-2))] text-[11.5px]">{n === DAYS - 1 ? t('histToday') : date(n, { day: 'numeric', month: 'short' })}</text>
              </g>
            ))}
            <g className="vt-ridges">
              {rows.map((r, i) => {
                const base = TOP + gap * (i + 1), line = smooth(r.days.map((_, n) => [x(n), y(i, r.days, n)])), area = `${line}L${x(DAYS - 1)},${base}L${x(0)},${base}Z`;
                return (
                  <g key={r.topic} className="transition-opacity duration-150" opacity={shown(r.topic) ? 1 : 0.13}>
                    <path d={area} className="fill-window" /><path d={area} fill={`url(#${id}${r.topic})`} /><path d={line} fill="none" stroke={r.color} strokeWidth="2" />
                  </g>
                );
              })}
            </g>
            {sum(best) > 0 && best !== day && (
              <g><text x={Math.max(46, Math.min(size.w - 46, x(best)))} y={14} textAnchor="middle" className="fill-[rgb(var(--c-warn))] text-[11.5px] font-semibold">{t('wmBusiest')}</text><path d={`M${x(best) - 4},20h8l-4,5z`} className="fill-[rgb(var(--c-warn))]" /></g>
            )}
            <path d={`M${x(day)},${TOP - 12}V${size.h - FOOT + 2}`} className="stroke-ink" strokeWidth="1.5" />
            {rows.map((r, i) => shown(r.topic) && <circle key={r.topic} cx={x(day)} cy={y(i, r.days, day)} r="4.5" fill={r.color} className="stroke-ink" strokeWidth="2" />)}
          </svg>
        )}
        {over !== null && (
          <div className="pointer-events-none absolute top-6 z-10 min-w-[150px] rounded-[10px] border border-line-strong bg-window px-3 py-2 text-[12.5px] shadow-pop" style={over > DAYS / 2 ? { right: size.w - x(over) + 12 } : { left: x(over) + 12 }}>
            <p className="font-semibold text-ink">{name(over)}</p>
            {note.map((r) => <p key={r.topic} className="flex items-center gap-1.5 text-ink-2"><i className="h-2 w-2 rounded-full" style={{ background: r.color }} />{r.name}<b className="ml-auto pl-3 font-semibold tabular-nums text-ink">{r.days[over]}</b></p>)}
            {!note.length && <p className="text-ink-2">{t('wmNothingSaid')}</p>}
          </div>
        )}
      </div>
      <section className="h-[38%] min-h-[150px] shrink-0 overflow-y-auto border-t border-line bg-group/50 px-3.5 pb-3">
        <div className="sticky top-0 z-[1] -mx-3.5 flex items-center gap-1 bg-[color-mix(in_srgb,rgb(var(--c-group))_55%,rgb(var(--c-window)))] px-3.5 py-2">
          <button type="button" disabled={day === 0} onClick={() => setDay((d) => d - 1)} aria-label={t('wmDayBefore')} title={t('wmDayBefore')} className={`${btnGhost} w-7 !px-0`}><ChevronLeft size={15} /></button>
          <button type="button" disabled={day === DAYS - 1} onClick={() => setDay((d) => d + 1)} aria-label={t('wmDayAfter')} title={t('wmDayAfter')} className={`${btnGhost} w-7 !px-0`}><ChevronRight size={15} /></button>
          <h2 className="ml-1 text-[14.5px] font-semibold text-ink">{name(day)}</h2>
          <span className="ml-1.5 text-[12px] tabular-nums text-ink-2">{here.length ? t('wmSentences').replace('{n}', String(here.length)) : t('wmNothingSaid')}</span>
          {here.length > 0 && <button type="button" onClick={() => void copy()} className={`${btnSecondary} ml-auto`}>{copied ? <Check size={13} /> : <Copy size={13} />}{t(copied ? 'copied' : 'wmCopyAll')}</button>}
        </div>
        <div className="grid gap-x-4 gap-y-1.5 [grid-template-columns:repeat(auto-fill,minmax(min(100%,300px),1fr))]">
          {here.slice(0, 60).map((s, i) => (
            <div key={i} className="select-text border-l-[3px] py-0.5 pl-2.5" style={{ borderColor: colorOf(map.topics[s.topic].name, s.topic) }}>
              <p className="line-clamp-3 text-[13px] leading-[1.45] text-ink">{s.text}</p>
              <p className="text-[11.5px] tabular-nums text-ink-2">{[new Intl.DateTimeFormat(language === 'id' ? 'id-ID' : 'en-US', { hour: '2-digit', minute: '2-digit' }).format(new Date(s.at)), s.app].filter(Boolean).join(', ')}</p>
            </div>
          ))}
        </div>
      </section>
    </div>
  );
}
