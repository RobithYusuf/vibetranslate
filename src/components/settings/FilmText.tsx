import { useEffect, useState } from 'react';
import { writeText } from '@tauri-apps/plugin-clipboard-manager';
import { Check, Copy, Loader2 } from 'lucide-react';
import { useI18n } from '@/i18n';
import { filmLines, type FilmLine, type HistoryEntry } from '@/services/history';
import { btnGhost, Segmented } from './ui';

/** "4:05", or "1:12:30" from an hour on. */
export function clock(s: number): string {
  const two = (n: number) => String(n).padStart(2, '0'), h = Math.floor(s / 3600), m = Math.floor(s / 60) % 60;
  return h ? `${h}:${two(m)}:${two(s % 60)}` : `${m}:${two(s % 60)}`;
}

/** All that was said in a film or a meeting, with its times; what is copied is the text alone. */
export default function FilmText({ entry }: { entry: HistoryEntry }) {
  const { t } = useI18n();
  const [lines, setLines] = useState<FilmLine[] | null>(null);
  const [which, setWhich] = useState<'out' | 'said'>('out');
  const [copied, setCopied] = useState(false);
  useEffect(() => {
    let gone = false;
    void filmLines(entry.id).then((l) => { if (!gone) setLines(l); }, () => { if (!gone) setLines([]); });
    return () => { gone = true; };
  }, [entry.id, entry.updatedAt]);
  const both = !!lines?.some((l) => l.said);
  const shown = (lines ?? []).map((l) => ({ at: l.at, text: which === 'said' ? l.said || l.out : l.out }));
  return (
    <div>
      <div className="mb-2 flex items-center justify-between gap-3">
        {both ? (
          <Segmented<'out' | 'said'> value={which} onChange={setWhich} className="w-[220px]" options={[{ value: 'out', label: t('histTranslation') }, { value: 'said', label: t('histOriginal') }]} />
        ) : <span className="text-[11.5px] font-semibold uppercase tracking-[0.05em] text-ink-3">{t('histOriginal')}</span>}
        <button type="button" disabled={!shown.length} className={btnGhost}
          onClick={() => void writeText(shown.map((l) => l.text).join('\n')).then(() => { setCopied(true); setTimeout(() => setCopied(false), 1400); })}>
          {copied ? <Check size={13} className="text-accent" /> : <Copy size={13} />}{copied ? t('copied') : t('histCopy')}
        </button>
      </div>
      {lines === null ? <Loader2 size={16} className="animate-spin text-ink-3" /> : (
        <div className="max-h-[320px] select-text space-y-1.5 overflow-auto rounded-[10px] bg-group-2/70 px-3 py-2.5 text-[13.5px] leading-[1.55] text-ink">
          {shown.map((l, i) => (
            <p key={i} className="flex gap-3">
              <span className="w-[46px] shrink-0 select-none text-right text-[11.5px] leading-[1.85] tabular-nums text-ink-3">{clock(l.at)}</span>
              <span className="min-w-0 flex-1">{l.text}</span>
            </p>
          ))}
        </div>
      )}
    </div>
  );
}
