import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { count } from '@/services/counts';
import { listen } from '@tauri-apps/api/event';
import { writeText } from '@tauri-apps/plugin-clipboard-manager';
import {
  Captions, ChevronLeft, Network, Copy, Check, Pin, Trash2, Search, Languages, Mic, ScanText, SpellCheck, AppWindow, X,
  History as HistoryIcon, LayoutGrid, List, Maximize2, PencilLine, Settings2,
} from 'lucide-react';
import toast from 'react-hot-toast';
import Toggle from '../Toggle';
import Select from '../Select';
import { Section, Group, Row, Segmented, btnSecondary, btnDanger, btnGhost, fieldClass, underLights } from './ui';
import FixWords from './FixWords';
import HistoryCopy from './HistoryCopy';
import { COPY, copyState } from '@/services/historyCopy';
import { Listen, ListenIcon } from './Listen';
import Made, { PLACE, doerName } from './Made';
import FilmText from './FilmText';
import Pages from './Pages';
import HistoryMap from './words/HistoryMap';
import { useLooked } from './words/looked';
import ReadableText from '@/components/ReadableText';
import { useI18n } from '@/i18n';
import type { TranslationKey } from '@/i18n';
import { useAppStore } from '@/stores/appStore';
import { languageName } from '@/utils/helpers';
import { minutes, seconds } from '@/utils/made';
import {
  listHistory, deleteHistory, setHistoryPinned, clearHistory, historyImage, openHistoryImage,
  type HistoryEntry, type HistoryKind,
} from '@/services/history';
import { forgetLooked } from '@/services/wordMap';

const PAGE = 25;

type Filter = 'all' | 'translate' | 'voice' | 'screenshot' | 'subtitle' | 'pinned';
type T = (key: TranslationKey) => string;

// One soft hue per kind: a tinted chip, never a loud fill, so a long list stays calm to read.
// Literal class names (Tailwind only generates what it can see).
const KIND: Record<HistoryKind, { icon: typeof Languages; label: TranslationKey; chip: string }> = {
  translate: { icon: Languages, label: 'histKindTranslate', chip: 'bg-tile-green/[0.14] text-tile-green' },
  popup: { icon: Languages, label: 'histKindPopup', chip: 'bg-tile-green/[0.14] text-tile-green' },
  enhance: { icon: SpellCheck, label: 'histKindEnhance', chip: 'bg-tile-purple/[0.14] text-tile-purple' },
  voice: { icon: Mic, label: 'histKindVoice', chip: 'bg-tile-pink/[0.12] text-tile-pink' },
  'voice-original': { icon: Mic, label: 'histKindVoiceOriginal', chip: 'bg-tile-pink/[0.12] text-tile-pink' },
  'voice-edit': { icon: Mic, label: 'histKindVoiceEdit', chip: 'bg-tile-purple/[0.14] text-tile-purple' },
  screenshot: { icon: ScanText, label: 'histKindScreenshot', chip: 'bg-tile-blue/[0.14] text-tile-blue' },
  subtitle: { icon: Captions, label: 'histKindSubtitle', chip: 'bg-tile-blue/[0.14] text-tile-blue' },
};
const kindOf = (k: string) => KIND[k as HistoryKind] ?? KIND.translate;

function dayKey(ms: number): string {
  const d = new Date(ms);
  return `${d.getFullYear()}-${d.getMonth()}-${d.getDate()}`;
}

function langPair(e: HistoryEntry): string {
  const ui = useAppStore.getState().uiLanguage;
  const from = e.sourceLang && e.sourceLang !== 'auto' ? languageName(e.sourceLang, ui) : '';
  const to = e.targetLang ? languageName(e.targetLang, ui) : '';
  // Written down as it was said: nothing went from one language to another.
  if (!to || e.kind === 'voice-original') return from || to;
  return from ? `${from} → ${to}` : `→ ${to}`;
}

/** The app, and its window where that says more. A title that begins with a sign for "busy" says the name
 *  of the app once more behind it (terminals do that): once is enough. */
const whereOf = (e: HistoryEntry) => {
  const title = (e.window ?? '').replace(/^[\s\u2190-\u21FF\u25A0-\u25FF\u2700-\u27BF\u2800-\u28FF*•·…]+/u, '').trim();
  return [e.app, title.toLowerCase() === (e.app ?? '').toLowerCase() ? '' : title].filter(Boolean).join(' › ');
};

function KindChip({ kind, size = 24 }: { kind: string; size?: number }) {
  const k = kindOf(kind);
  const Icon = k.icon;
  return (
    <span className={`grid shrink-0 place-items-center rounded-[7px] ${k.chip}`} style={{ width: size, height: size }}>
      <Icon size={Math.round(size * 0.56)} strokeWidth={2} />
    </span>
  );
}

/** A screenshot entry's crop, read once per entry. Capped: each is an image (data URL) that
 *  would otherwise stay in memory for as long as the app runs. */
const imageCache = new Map<string, string | null>();
const IMAGE_CACHE_MAX = 40;
function cacheImage(id: string, src: string | null) {
  imageCache.delete(id);
  imageCache.set(id, src);
  while (imageCache.size > IMAGE_CACHE_MAX) {
    const oldest = imageCache.keys().next().value;
    if (oldest === undefined) break;
    imageCache.delete(oldest);
  }
}
function useShot(id: string, has: boolean): string | null {
  const [src, setSrc] = useState<string | null>(() => imageCache.get(id) ?? null);
  useEffect(() => {
    if (!has || imageCache.has(id)) return;
    let live = true;
    void historyImage(id).then((u) => {
      cacheImage(id, u);
      if (live) setSrc(u);
    }).catch(() => {});
    return () => { live = false; };
  }, [id, has]);
  return has ? src : null;
}

function CopyButton({ text, t }: { text: string; t: T }) {
  const [done, setDone] = useState(false);
  return (
    <button
      type="button"
      onClick={async () => {
        await writeText(text);
        setDone(true);
        setTimeout(() => setDone(false), 1400);
      }}
      className={btnGhost}
    >
      {done ? <Check size={13} className="text-accent" /> : <Copy size={13} />}
      {done ? t('copied') : t('histCopy')}
    </button>
  );
}

/** The columns of the list, the same in its head and in every line. A narrow window has no room for the model. */
const COLUMN = { model: 'w-[150px] shrink-0 u760:hidden', took: 'w-[58px] shrink-0 text-right', time: 'w-[56px] shrink-0 whitespace-nowrap text-right', last: 'w-7 shrink-0' };

function ListHead({ t }: { t: T }) {
  return (
    <span className="flex items-center gap-3 pr-2 text-[11px] text-ink-3">
      <span className={COLUMN.model}>{t('histColModel')}</span>
      <span className={COLUMN.took}>{t('histColTook')}</span>
      <span className={COLUMN.time}>{t('histColTime')}</span>
      <span className={`${COLUMN.last} -ml-1`} />
    </span>
  );
}

/** Dense view: what came out and where it was written, then who did it, how long that took, and when. */
function ListRow({ e, time, t, onOpen }: { e: HistoryEntry; time: string; t: T; onOpen: () => void }) {
  const { language } = useI18n();
  const where = whereOf(e);
  // Two at most: who listened and who translated. The rest is in the details.
  const by = (e.made ?? []).filter((s) => s.by && s.did !== 'tidied').slice(0, 2);
  const ms = (e.made ?? []).reduce((sum, s) => sum + s.ms, 0), long = minutes(ms), took = long ? '' : ms > 0 ? seconds(Math.max(ms, 50), language) : '';
  // Subtitles: that is how long the film was, not how long one waited.
  const from = [where || e.source, long ? t('madeMinutes').replace('{n}', String(long)) : ''].filter(Boolean).join(', ');
  return (
    <div className="flex items-center pr-2 transition-colors first:rounded-t-group last:rounded-b-group hover:bg-group-2/70">
      <button type="button" onClick={onOpen} className="flex min-w-0 flex-1 cursor-pointer items-center gap-3 py-2.5 pl-3 pr-2 text-left">
        <KindChip kind={e.kind} size={26} />
        <span className="min-w-0 flex-1">
          <span className="block truncate text-[13px] leading-[1.35] text-ink">{e.result}</span>
          <span className="mt-0.5 block truncate text-[11.5px] leading-[1.35] text-ink-3">{from}</span>
        </span>
        {e.image && <ScanText size={12} className="shrink-0 text-ink-3" aria-label={t('histKindScreenshot')} />}
        {e.pinned && <Pin size={12} className="shrink-0 fill-current text-accent" aria-label={t('histFilterPinned')} />}
        <span className={`${COLUMN.model} space-y-0.5 text-[11.5px] leading-[1.35] text-ink-2`}>
          {by.map((s, i) => {
            const Icon = PLACE[s.at]?.icon ?? PLACE.free.icon;
            return (
              <span key={i} className="flex items-center gap-1.5" title={t(PLACE[s.at]?.name ?? PLACE.free.name)}>
                <Icon size={12} className="shrink-0 text-ink-3" />
                <span className="truncate">{doerName(s.by, t)}</span>
              </span>
            );
          })}
        </span>
        <span className={`${COLUMN.took} text-[11.5px] tabular-nums text-ink-2`}>{took && t('madeSeconds').replace('{n}', took)}</span>
        <span className={`${COLUMN.time} text-[11.5px] tabular-nums text-ink-3`}>{time}</span>
      </button>
      {e.kind === 'subtitle' ? <span className={COLUMN.last} /> : <ListenIcon entry={e} />}
    </div>
  );
}

/** Visual view: the crop on top for screenshots, then the result and the original. */
function Card({ e, time, t, onOpen }: { e: HistoryEntry; time: string; t: T; onOpen: () => void }) {
  const shot = useShot(e.id, !!e.image);
  const k = kindOf(e.kind);
  const where = whereOf(e);
  const pair = langPair(e);
  return (
    <button
      type="button"
      onClick={onOpen}
      className="flex min-w-0 cursor-pointer flex-col overflow-hidden rounded-group border border-line bg-group text-left transition-[border-color,box-shadow] hover:border-line-strong hover:shadow-control"
    >
      {e.image && (
        <span className="block h-[96px] w-full overflow-hidden border-b border-line bg-group-2">
          {shot && <img src={shot} alt="" className="h-full w-full object-cover object-top" draggable={false} />}
        </span>
      )}
      <span className="flex min-w-0 flex-1 flex-col gap-1.5 p-3">
        <span className="flex items-center gap-2 text-[11.5px] text-ink-3">
          <KindChip kind={e.kind} size={20} />
          <span className="truncate font-medium text-ink-2">{t(k.label)}</span>
          {e.pinned && <Pin size={11} className="shrink-0 fill-current text-accent" />}
          <span className="ml-auto shrink-0 tabular-nums">{time}</span>
        </span>
        <span className="line-clamp-3 text-[13px] leading-[1.5] text-ink">{e.result}</span>
        {e.source && e.source !== e.result && (
          <span className="line-clamp-2 text-[12px] leading-[1.45] text-ink-3">{e.source}</span>
        )}
        {(where || pair) && (
          <span className="mt-auto flex min-w-0 items-center gap-1 pt-1 text-[11px] text-ink-3">
            {where && <><AppWindow size={11} className="shrink-0" /><span className="truncate">{where}</span></>}
            {pair && <span className={`shrink-0 ${where ? 'ml-auto pl-2' : ''}`}>{pair}</span>}
          </span>
        )}
      </span>
    </button>
  );
}

/** Everything about one entry, in a sheet over the tab. Esc or a click outside closes it. */
function Detail({ e, when, t, onClose }: { e: HistoryEntry; when: string; t: T; onClose: () => void }) {
  const shot = useShot(e.id, !!e.image);
  const k = kindOf(e.kind);
  const where = whereOf(e);
  const pair = langPair(e);
  // What was heard: the dictation itself, or the words that were then translated.
  const heard = e.kind === 'voice-original' ? 'result' : e.kind === 'voice' ? 'source' : null;
  const [fixing, setFixing] = useState<string | null>(null); // what was selected when it was opened
  const fixButton = (
    <button
      type="button"
      onClick={() => {
        const marked = (window.getSelection()?.toString() ?? '').trim();
        setFixing(marked.length <= 60 && !marked.includes('\n') ? marked : '');
      }}
      className={btnGhost}
    >
      <PencilLine size={13} /> {t('fixButton')}
    </button>
  );
  return (
    <div className={`vt-fade fixed inset-0 z-[60] !mt-0 flex items-center justify-center bg-black/35 p-6 backdrop-blur-[2px] ${underLights()}`} onMouseDown={onClose}>
      <div
        role="dialog"
        aria-modal="true"
        aria-label={t(k.label)}
        className="vt-pop flex max-h-full w-full max-w-[640px] flex-col overflow-hidden rounded-[14px] border border-line bg-window shadow-pop"
        onMouseDown={(ev) => ev.stopPropagation()}
      >
        <div className="flex items-center gap-2.5 border-b border-line px-4 py-3">
          <KindChip kind={e.kind} size={28} />
          <div className="min-w-0 flex-1">
            <div className="truncate text-[13px] font-semibold text-ink">
              {t(k.label)}{pair ? <span className="ml-2.5 font-normal text-ink-2">{pair}</span> : null}
            </div>
            <div className="truncate text-[11.5px] text-ink-3">{when}</div>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="grid h-7 w-7 place-items-center rounded-full text-ink-3 transition-colors hover:bg-group-2 hover:text-ink"
            aria-label={t('histClose')}
          >
            <X size={15} />
          </button>
        </div>

        <div className="min-h-0 flex-1 space-y-4 overflow-auto px-4 py-4">
          {shot && (
            <button
              type="button"
              onClick={() => void openHistoryImage(e.id)}
              className="group relative block w-full cursor-zoom-in overflow-hidden rounded-[10px] border border-line bg-group-2"
              title={t('histOpenImage')}
            >
              <img src={shot} alt="" className="mx-auto block max-h-[240px] object-contain" draggable={false} />
              <span className="absolute right-2 top-2 flex items-center gap-1 rounded-full bg-black/60 px-2 py-1 text-[11px] text-white opacity-0 transition-opacity group-hover:opacity-100">
                <Maximize2 size={11} /> {t('histOpenImage')}
              </span>
            </button>
          )}
          {e.kind === 'subtitle' ? <FilmText entry={e} /> : <div>
            <div className="mb-1 flex items-center justify-between">
              <span className="text-[11.5px] font-semibold uppercase tracking-[0.05em] text-ink-3">
                {e.kind === 'voice-original' ? t('histKindVoiceOriginal') : e.kind === 'enhance' ? t('histKindEnhance') : t('histTranslation')}
              </span>
              <span className="flex items-center gap-1">
                {heard === 'result' && fixing === null && fixButton}
                <CopyButton text={e.result} t={t} />
              </span>
            </div>
            {heard === 'result' && fixing !== null
              ? <FixWords entry={e} text={e.result} picked={fixing} onDone={() => setFixing(null)} />
              : <ReadableText text={e.result} className="text-[15px] leading-[1.6] text-ink" />}
          </div>}
          {e.kind !== 'subtitle' && e.source && e.source !== e.result && (
            <div className="rounded-[10px] bg-group-2/70 px-3 py-2.5">
              <div className="mb-1 flex items-center justify-between">
                <span className="text-[11.5px] font-semibold uppercase tracking-[0.05em] text-ink-3">{t('histOriginal')}</span>
                <span className="flex items-center gap-1">
                  {heard === 'source' && fixing === null && fixButton}
                  <CopyButton text={e.source} t={t} />
                </span>
              </div>
              {heard === 'source' && fixing !== null
                ? <FixWords entry={e} text={e.source} picked={fixing} onDone={() => setFixing(null)} />
                : <ReadableText text={e.source} className="text-[13px] leading-[1.6] text-ink-2" />}
            </div>
          )}
          {e.kind !== 'subtitle' && <Listen entry={e} />}
          {!!e.made?.length && <Made steps={e.made} />}
          {where && (
            <div className="flex items-start gap-1.5 text-[12px] text-ink-2">
              <AppWindow size={13} className="mt-[2px] shrink-0 text-ink-3" />
              <span className="min-w-0 break-words">{where}</span>
            </div>
          )}
        </div>

        <div className="flex items-center gap-1 border-t border-line px-3 py-2.5">
          <button type="button" onClick={() => void setHistoryPinned(e.id, !e.pinned)} className={btnGhost}>
            <Pin size={13} className={e.pinned ? 'fill-current text-accent' : ''} />
            {e.pinned ? t('histUnpin') : t('histPin')}
          </button>
          <button
            type="button"
            onClick={() => { void deleteHistory(e.id); onClose(); }}
            className={`${btnGhost} ml-auto hover:text-danger`}
          >
            <Trash2 size={13} /> {t('histDelete')}
          </button>
        </div>
      </div>
    </div>
  );
}

/** The History tab: everything translated on this device, newest first. */
export default function HistoryTab() {
  const { t, language } = useI18n();
  const prefs = useAppStore((s) => s.prefs);
  const setPref = useAppStore((s) => s.setPref);
  const [query, setQuery] = useState('');
  const [filter, setFilter] = useState<Filter>('all');
  const [items, setItems] = useState<HistoryEntry[]>([]);
  const [total, setTotal] = useState(0);
  const [loaded, setLoaded] = useState(false);
  const [detailId, setDetailId] = useState<string | null>(null);
  const [confirmClear, setConfirmClear] = useState(false);
  const [showSettings, setShowSettings] = useState(false);
  const [copies, setCopies] = useState(() => !!copyState());
  useEffect(() => { const look = () => setCopies(!!copyState()); window.addEventListener(COPY, look); return () => window.removeEventListener(COPY, look); }, []);
  const [page, setPage] = useState(1);
  const toCheck = useLooked().looked.wrong.length;
  /** The map in place of the list, the word that is open in it, and the one the list was opened with from there. */
  const [map, setMap] = useState(false);
  const [pick, setPick] = useState<string | null>(null);
  const [from, setFrom] = useState<string | null>(null);
  const top = useRef<HTMLDivElement>(null);
  const view = prefs.historyLook;

  const load = useCallback(async () => {
    try {
      // "Text" covers translate, popup and enhance.
      const found = await listHistory({ query, kind: filter === 'translate' ? 'text' : filter, offset: (page - 1) * PAGE, limit: PAGE });
      setTotal(found.total);
      // The last one on the last page was deleted, or older ones went away meanwhile.
      const last = Math.max(1, Math.ceil(found.total / PAGE));
      if (page > last) setPage(last); else setItems(found.items);
    } catch {
      setItems([]);
      setTotal(0);
    } finally {
      setLoaded(true);
    }
  }, [query, filter, page]);

  // Typing filters as you go, a beat after the last key.
  useEffect(() => {
    const id = setTimeout(() => { void load(); }, query ? 160 : 0);
    return () => clearTimeout(id);
  }, [load, query]);

  useEffect(() => {
    const un = listen('history-changed', () => { void load(); });
    return () => { un.then((fn) => fn()); };
  }, [load]);

  const detail = detailId ? items.find((e) => e.id === detailId) ?? null : null;
  useEffect(() => {
    if (!detailId) return;
    const onKey = (ev: KeyboardEvent) => { if (ev.key === 'Escape') setDetailId(null); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [detailId]);

  const locale = language === 'id' ? 'id-ID' : 'en-US';
  const timeFmt = useMemo(() => new Intl.DateTimeFormat(locale, { hour: '2-digit', minute: '2-digit' }), [locale]);
  const dayFmt = useMemo(() => new Intl.DateTimeFormat(locale, { weekday: 'long', day: 'numeric', month: 'long' }), [locale]);
  const fullFmt = useMemo(() => new Intl.DateTimeFormat(locale, { dateStyle: 'full', timeStyle: 'short' }), [locale]);
  const todayLabel = t('histToday');
  const yesterdayLabel = t('histYesterday');

  const groups = useMemo(() => {
    const today = dayKey(Date.now());
    const yest = dayKey(Date.now() - 86_400_000);
    const out: { key: string; label: string; items: HistoryEntry[] }[] = [];
    for (const e of items) {
      const k = dayKey(e.createdAt);
      const last = out[out.length - 1];
      if (last && last.key === k) last.items.push(e);
      else out.push({ key: k, label: k === today ? todayLabel : k === yest ? yesterdayLabel : dayFmt.format(new Date(e.createdAt)), items: [e] });
    }
    return out;
  }, [items, dayFmt, todayLabel, yesterdayLabel]);

  const retention = [7, 30, 90, 365].map((d) => ({ value: String(d), label: t('histDays').replace('{n}', String(d)) }));
  const empty = loaded && items.length === 0;

  return (
    <div ref={top} className="space-y-6">
      {showSettings && (
        <Section title={t('histSettings')} footnote={t(copies ? 'hcNote' : 'histPrivacyNote')}>
          <Group>
            <Row
              title={t('histKeep')}
              desc={t('histKeepDesc')}
              aside={<Toggle enabled={prefs.historyEnabled} onChange={(v) => setPref('historyEnabled', v)} label={t('histKeep')} />}
            />
            <Row
              title={t('histSubtitles')}
              desc={t('histSubtitlesDesc')}
              className={prefs.historyEnabled ? '' : 'opacity-50'}
              aside={<Toggle enabled={prefs.historySubtitles && prefs.historyEnabled} disabled={!prefs.historyEnabled} onChange={(v) => setPref('historySubtitles', v)} label={t('histSubtitles')} />}
            />
            <Row
              title={t('histRetention')}
              aside={
                <Select
                  value={String(prefs.historyDays)}
                  onChange={(v) => setPref('historyDays', Number(v))}
                  options={retention.some((r) => r.value === String(prefs.historyDays))
                    ? retention
                    : [...retention, { value: String(prefs.historyDays), label: t('histDays').replace('{n}', String(prefs.historyDays)) }]}
                  minWidth={120}
                />
              }
            />
            <HistoryCopy />
            {total > 0 && (
              <Row
                title={t('histClear')}
                desc={confirmClear ? t('histClearConfirm') : t(copies ? 'hcClear' : 'histClearDesc')}
                aside={confirmClear ? (
                  <>
                    <button type="button" className={btnSecondary} onClick={() => setConfirmClear(false)}>{t('cancel')}</button>
                    <button
                      type="button"
                      className={btnDanger}
                      onClick={() => { setConfirmClear(false); forgetLooked(); void clearHistory().then(() => toast.success(t('histCleared'))); }}
                    >
                      {t('histClear')}
                    </button>
                  </>
                ) : (
                  <button type="button" className={`${btnSecondary} hover:text-danger`} onClick={() => setConfirmClear(true)}>
                    <Trash2 size={13} /> {t('histClear')}
                  </button>
                )}
              />
            )}
          </Group>
        </Section>
      )}
      <section className="vt-section space-y-3">
        <div className="flex items-center gap-2">
          <div className="relative flex-1">
            <Search size={14} className="pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2 text-ink-3" />
            <input
              value={query}
              onChange={(e) => { setQuery(e.target.value); setPage(1); setFrom(null); }}
              placeholder={t(map ? 'wmFind' : 'histSearch')}
              className={`${fieldClass} pl-8`}
              aria-label={t(map ? 'wmFind' : 'histSearch')}
            />
          </div>
          <Segmented<'cards' | 'list' | 'map'>
            value={map ? 'map' : view}
            onChange={(v) => {
              if ((v === 'map') !== map) { setQuery(''); setPage(1); }
              if (v === 'map') { if (!map) count('map'); } else setPref('historyLook', v);
              setMap(v === 'map'); setFrom(null); setPick(null);
            }}
            className="w-[112px] shrink-0"
            options={[
              { value: 'list', label: <List size={14} />, title: t('histViewList') },
              { value: 'cards', label: <LayoutGrid size={14} />, title: t('histViewCards') },
              { value: 'map', label: <span className="relative"><Network size={14} />{toCheck > 0 && !map && <i className="absolute -right-1.5 -top-1 h-1.5 w-1.5 rounded-full bg-warn" />}</span>, title: t('histViewMap') },
            ]}
          />
          <button
            type="button"
            onClick={() => setShowSettings((v) => !v)}
            aria-expanded={showSettings}
            aria-label={t('histSettings')}
            title={t('histSettings')}
            className={`${btnSecondary} w-8 shrink-0 !px-0 ${showSettings ? '!bg-selected' : ''}`}
          >
            <Settings2 size={14} className="shrink-0" />
          </button>
        </div>
        {map ? (
          <HistoryMap query={query} pick={pick} onPick={setPick} onList={(word) => { setMap(false); setFrom(word); setFilter('all'); setQuery(word); setPage(1); }} />
        ) : (
        <>
        {from && (
          <div className="flex items-center gap-2 rounded-control bg-accent-soft py-1 pl-1 pr-3 text-[12.5px] text-accent-ink">
            <button type="button" onClick={() => { setMap(true); setQuery(''); setPage(1); setFrom(null); }} className="flex h-7 items-center gap-1 rounded-control pl-1 pr-2 font-medium hover:underline"><ChevronLeft size={15} />{t('wmBackToMap')}</button>
            <span className="truncate">{t('wmListOf').replace('{word}', from)}</span>
          </div>
        )}
        <Segmented<Filter>
          value={filter}
          onChange={(v) => { setFilter(v); setPage(1); }}
          options={[
            { value: 'all', label: t('histFilterAll') },
            { value: 'translate', label: t('histFilterText') },
            { value: 'voice', label: t('histFilterVoice') },
            { value: 'screenshot', label: t('histFilterScreenshot') },
            ...(prefs.historySubtitles || filter === 'subtitle' ? [{ value: 'subtitle' as const, label: t('histKindSubtitle') }] : []),
            { value: 'pinned', label: t('histFilterPinned') },
          ]}
        />

        {empty ? (
          <div className="flex flex-col items-center gap-2 rounded-group border border-dashed border-line-strong px-6 py-12 text-center">
            <span className="grid h-10 w-10 place-items-center rounded-full bg-group-2 text-ink-3"><HistoryIcon size={20} /></span>
            <div className="text-[13px] font-medium text-ink">{query || filter !== 'all' ? t('histNoMatch') : t('histEmpty')}</div>
            {!query && filter === 'all' && (
              <p className="max-w-[340px] text-[12px] leading-[1.5] text-ink-2">{prefs.historyEnabled ? t('histEmptyDesc') : t('histOffDesc')}</p>
            )}
          </div>
        ) : (
          groups.map((g, i) => (
            <div key={g.key} className="space-y-2">
              <div className="flex items-end justify-between px-px pt-1">
                <h3 className="text-[11.5px] font-semibold uppercase tracking-[0.05em] text-ink-3">{g.label}</h3>
                {view === 'list' && i === 0 && <ListHead t={t} />}
              </div>
              {view === 'list' ? (
                <Group>
                  {g.items.map((e) => (
                    <ListRow key={e.id} e={e} t={t} time={timeFmt.format(new Date(e.createdAt))} onOpen={() => setDetailId(e.id)} />
                  ))}
                </Group>
              ) : (
                <div className="grid grid-cols-2 items-start gap-2.5 [&>:last-child:nth-child(odd)]:col-span-2">
                  {g.items.map((e) => (
                    <Card key={e.id} e={e} t={t} time={timeFmt.format(new Date(e.createdAt))} onOpen={() => setDetailId(e.id)} />
                  ))}
                </div>
              )}
            </div>
          ))
        )}

        <Pages page={page} size={PAGE} total={total} onPage={(p) => { setPage(p); top.current?.closest('.overflow-y-auto')?.scrollTo({ top: 0 }); }} />
        </>
        )}
      </section>

      {detail && <Detail e={detail} t={t} when={fullFmt.format(new Date(detail.createdAt))} onClose={() => setDetailId(null)} />}
    </div>
  );
}
