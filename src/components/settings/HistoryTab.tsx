import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { listen } from '@tauri-apps/api/event';
import { writeText } from '@tauri-apps/plugin-clipboard-manager';
import { Copy, Check, Pin, Trash2, Search, Languages, Mic, ScanText, Sparkles, AppWindow, History as HistoryIcon } from 'lucide-react';
import toast from 'react-hot-toast';
import Toggle from '../Toggle';
import Select from '../Select';
import { Section, Group, Row, Segmented, btnSecondary, btnDanger, btnGhost, fieldClass } from './ui';
import { useI18n } from '@/i18n';
import type { TranslationKey } from '@/i18n';
import { useAppStore } from '@/stores/appStore';
import { LANGUAGE_MAP } from '@/utils/constants';
import { listHistory, deleteHistory, setHistoryPinned, clearHistory, type HistoryEntry, type HistoryKind } from '@/services/history';

const PAGE = 40;
const iconBtn = 'grid h-6 w-6 cursor-pointer place-items-center rounded-[6px] text-ink-3 transition-colors hover:bg-group-2 hover:text-ink';

const KIND_ICON: Record<HistoryKind, typeof Languages> = {
  translate: Languages,
  popup: Languages,
  enhance: Sparkles,
  voice: Mic,
  'voice-original': Mic,
  screenshot: ScanText,
};
const KIND_LABEL: Record<HistoryKind, TranslationKey> = {
  translate: 'histKindTranslate',
  popup: 'histKindPopup',
  enhance: 'histKindEnhance',
  voice: 'histKindVoice',
  'voice-original': 'histKindVoiceOriginal',
  screenshot: 'histKindScreenshot',
};

type Filter = 'all' | 'translate' | 'voice' | 'screenshot' | 'pinned';

function dayKey(ms: number): string {
  const d = new Date(ms);
  return `${d.getFullYear()}-${d.getMonth()}-${d.getDate()}`;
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
  const [open, setOpen] = useState<string | null>(null);
  const [copied, setCopied] = useState<string | null>(null);
  const [confirmClear, setConfirmClear] = useState(false);
  const shownRef = useRef(PAGE);

  const load = useCallback(async (count: number) => {
    try {
      // "translate" covers the popup too; the native filter matches one kind at a time.
      const page = await listHistory({ query, kind: filter === 'translate' ? 'all' : filter, limit: filter === 'translate' ? 500 : count });
      let list = page.items;
      let n = page.total;
      if (filter === 'translate') {
        list = list.filter((e) => e.kind === 'translate' || e.kind === 'popup' || e.kind === 'enhance');
        n = list.length;
        list = list.slice(0, count);
      }
      setItems(list);
      setTotal(n);
    } catch {
      setItems([]);
      setTotal(0);
    } finally {
      setLoaded(true);
    }
  }, [query, filter]);

  // Typing filters as you go, a beat after the last key.
  useEffect(() => {
    shownRef.current = PAGE;
    const id = setTimeout(() => { void load(PAGE); }, query ? 160 : 0);
    return () => clearTimeout(id);
  }, [load, query]);

  useEffect(() => {
    const un = listen('history-changed', () => { void load(shownRef.current); });
    return () => { un.then((fn) => fn()); };
  }, [load]);

  const locale = language === 'id' ? 'id-ID' : 'en-US';
  const timeFmt = useMemo(() => new Intl.DateTimeFormat(locale, { hour: '2-digit', minute: '2-digit' }), [locale]);
  const dayFmt = useMemo(() => new Intl.DateTimeFormat(locale, { weekday: 'long', day: 'numeric', month: 'long' }), [locale]);
  const dayLabel = (ms: number) => {
    const today = new Date();
    const yest = new Date(Date.now() - 86_400_000);
    if (dayKey(ms) === dayKey(today.getTime())) return t('histToday');
    if (dayKey(ms) === dayKey(yest.getTime())) return t('histYesterday');
    return dayFmt.format(new Date(ms));
  };

  const groups = useMemo(() => {
    const out: { key: string; label: string; items: HistoryEntry[] }[] = [];
    for (const e of items) {
      const k = dayKey(e.createdAt);
      const last = out[out.length - 1];
      if (last && last.key === k) last.items.push(e);
      else out.push({ key: k, label: dayLabel(e.createdAt), items: [e] });
    }
    return out;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [items, dayFmt, t]);

  const copy = async (e: HistoryEntry) => {
    await writeText(e.result);
    setCopied(e.id);
    setTimeout(() => setCopied((c) => (c === e.id ? null : c)), 1400);
  };

  const langPair = (e: HistoryEntry) => {
    const from = e.sourceLang && e.sourceLang !== 'auto' ? LANGUAGE_MAP[e.sourceLang] || e.sourceLang : '';
    const to = e.targetLang ? LANGUAGE_MAP[e.targetLang] || e.targetLang : '';
    if (!to) return from;
    return from ? `${from} → ${to}` : `→ ${to}`;
  };

  const retention = [7, 30, 90, 365].map((d) => ({ value: String(d), label: t('histDays').replace('{n}', String(d)) }));

  return (
    <div className="space-y-6">
      <Section footnote={t('histPrivacyNote')}>
        <Group>
          <Row
            title={t('histKeep')}
            desc={t('histKeepDesc')}
            aside={<Toggle enabled={prefs.historyEnabled} onChange={(v) => setPref('historyEnabled', v)} label={t('histKeep')} />}
          />
          <Row
            title={t('histRetention')}
            aside={
              <Select
                value={String(prefs.historyDays)}
                onChange={(v) => setPref('historyDays', Number(v))}
                options={retention.some((r) => r.value === String(prefs.historyDays)) ? retention : [...retention, { value: String(prefs.historyDays), label: t('histDays').replace('{n}', String(prefs.historyDays)) }]}
                minWidth={120}
              />
            }
          />
        </Group>
      </Section>

      <section className="vt-section space-y-3">
        <div className="flex items-center gap-2">
          <div className="relative flex-1">
            <Search size={14} className="pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2 text-ink-3" />
            <input
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder={t('histSearch')}
              className={`${fieldClass} pl-8`}
              aria-label={t('histSearch')}
            />
          </div>
        </div>
        <Segmented<Filter>
          value={filter}
          onChange={setFilter}
          options={[
            { value: 'all', label: t('histFilterAll') },
            { value: 'translate', label: t('histFilterText') },
            { value: 'voice', label: t('histFilterVoice') },
            { value: 'screenshot', label: t('histFilterScreenshot') },
            { value: 'pinned', label: t('histFilterPinned') },
          ]}
        />

        {loaded && items.length === 0 ? (
          <div className="flex flex-col items-center gap-2 rounded-group border border-dashed border-line-strong px-6 py-10 text-center">
            <HistoryIcon size={22} className="text-ink-3" />
            <div className="text-[13px] font-medium text-ink">{query || filter !== 'all' ? t('histNoMatch') : t('histEmpty')}</div>
            {!query && filter === 'all' && <p className="max-w-[320px] text-[12px] leading-[1.45] text-ink-2">{prefs.historyEnabled ? t('histEmptyDesc') : t('histOffDesc')}</p>}
          </div>
        ) : (
          groups.map((g) => (
            <div key={g.key} className="space-y-1.5">
              <h3 className="px-px text-[11.5px] font-semibold uppercase tracking-[0.04em] text-ink-3">{g.label}</h3>
              <Group>
                {g.items.map((e) => {
                  const Icon = KIND_ICON[e.kind] ?? Languages;
                  const expanded = open === e.id;
                  const where = [e.app, e.window && e.window !== e.app ? e.window : ''].filter(Boolean).join(' · ');
                  return (
                    <div key={e.id} className="group px-3.5 py-2.5">
                      <div className="flex items-center gap-2 text-[11.5px] text-ink-3">
                        <Icon size={13} className="shrink-0" aria-label={t(KIND_LABEL[e.kind] ?? 'histKindTranslate')} />
                        <span className="shrink-0">{t(KIND_LABEL[e.kind] ?? 'histKindTranslate')}</span>
                        {langPair(e) && <span className="shrink-0">· {langPair(e)}</span>}
                        {where && (
                          <span className="flex min-w-0 items-center gap-1" title={where}>
                            · <AppWindow size={12} className="shrink-0" /> <span className="truncate">{where}</span>
                          </span>
                        )}
                        <span className="ml-auto flex shrink-0 items-center gap-0.5">
                          <span className={`flex items-center gap-0.5 transition-opacity ${expanded ? 'opacity-100' : 'opacity-0 group-hover:opacity-100 group-focus-within:opacity-100'}`}>
                            <button type="button" onClick={() => void copy(e)} className={iconBtn} title={t('histCopy')} aria-label={t('histCopy')}>
                              {copied === e.id ? <Check size={13} className="text-accent" /> : <Copy size={13} />}
                            </button>
                            {!e.pinned && (
                              <button type="button" onClick={() => void setHistoryPinned(e.id, true)} className={iconBtn} title={t('histPin')} aria-label={t('histPin')}>
                                <Pin size={13} />
                              </button>
                            )}
                            <button type="button" onClick={() => void deleteHistory(e.id)} className={`${iconBtn} hover:text-danger`} title={t('histDelete')} aria-label={t('histDelete')}>
                              <Trash2 size={13} />
                            </button>
                          </span>
                          {e.pinned && (
                            <button type="button" onClick={() => void setHistoryPinned(e.id, false)} className={`${iconBtn} text-accent`} title={t('histUnpin')} aria-label={t('histUnpin')}>
                              <Pin size={13} className="fill-current" />
                            </button>
                          )}
                          <span className="pl-1 tabular-nums">{timeFmt.format(new Date(e.createdAt))}</span>
                        </span>
                      </div>
                      <button
                        type="button"
                        onClick={() => setOpen(expanded ? null : e.id)}
                        className="mt-1 block w-full cursor-pointer text-left"
                        aria-expanded={expanded}
                      >
                        <p className={`text-[13px] leading-[1.45] text-ink select-text ${expanded ? 'whitespace-pre-wrap' : 'line-clamp-2'}`}>{e.result}</p>
                        {e.source && e.source !== e.result && (
                          <p className={`mt-0.5 text-[12px] leading-[1.45] text-ink-2 select-text ${expanded ? 'whitespace-pre-wrap' : 'line-clamp-1'}`}>{e.source}</p>
                        )}
                      </button>
                    </div>
                  );
                })}
              </Group>
            </div>
          ))
        )}

        {items.length < total && (
          <div className="flex justify-center">
            <button
              type="button"
              className={btnSecondary}
              onClick={() => { shownRef.current += PAGE; void load(shownRef.current); }}
            >
              {t('histMore').replace('{n}', String(total - items.length))}
            </button>
          </div>
        )}
      </section>

      {total > 0 && filter === 'all' && !query && (
        <div className="flex items-center justify-end gap-2">
          {confirmClear ? (
            <>
              <span className="text-[12px] text-ink-2">{t('histClearConfirm')}</span>
              <button type="button" className={btnSecondary} onClick={() => setConfirmClear(false)}>{t('cancel')}</button>
              <button
                type="button"
                className={btnDanger}
                onClick={() => {
                  setConfirmClear(false);
                  void clearHistory().then(() => toast.success(t('histCleared')));
                }}
              >
                {t('histClear')}
              </button>
            </>
          ) : (
            <button type="button" className={`${btnGhost} hover:text-danger`} onClick={() => setConfirmClear(true)}>
              <Trash2 size={13} /> {t('histClear')}
            </button>
          )}
        </div>
      )}
    </div>
  );
}
