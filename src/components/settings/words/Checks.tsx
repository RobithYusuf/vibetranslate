import { useMemo, useState, type ReactNode } from 'react';
import { ArrowRight, X } from 'lucide-react';
import { useI18n } from '@/i18n';
import type { Wrong } from '@/services/wordMap';
import { MAX_QUICK_PHRASE } from '@/utils/quickTexts';
import { sentencesOf, type Repeated, type Spoken } from '@/utils/wordMap';
import { Group, Section, btnGhost, btnPrimary, btnSecondary, fieldClass } from '../ui';

export interface Found { wrong: Wrong[]; same: string[][]; dull: string[]; often: Repeated[] }
interface Props {
  found: Found;
  said: Spoken[];
  /** No room for another quick text. */
  full: boolean;
  onFix: (list: Wrong[]) => void;
  onLeave: (list: Wrong[]) => void;
  onJoin: (words: string[]) => void;
  onApart: (words: string[]) => void;
  onHide: (words: string[]) => void;
  onKeep: (words: string[]) => void;
  onQuick: (said: Repeated, phrase: string) => void;
  onNoQuick: (said: Repeated) => void;
}

/** Everything that was found, at once: each is put right or left alone. What is left alone is not asked about again. */
export default function Checks({ found, said, full, onFix, onLeave, onJoin, onApart, onHide, onKeep, onQuick, onNoQuick }: Props) {
  const { t } = useI18n();
  const { wrong, same, dull, often } = found;
  // Written over in the page before all are put right together.
  const [own, setOwn] = useState<Record<string, string>>({});
  const now = (w: Wrong): Wrong => ({ heard: w.heard, right: (own[w.heard] ?? w.right).trim() });
  const all = wrong.map(now).filter((w) => w.right && w.right !== w.heard);
  return (
    <div className="space-y-6">
      {wrong.length > 0 && (
        <Section>
          <div className="mb-2 flex flex-wrap items-center gap-x-2 gap-y-2 px-px">
            <div className="min-w-[240px] flex-1">
              <h2 className="text-[13px] font-semibold text-ink">{t('wmMisheard')}</h2>
              <p className="text-[12px] leading-[1.45] text-ink-2">{t('wmMisheardNote')}</p>
            </div>
            <button type="button" onClick={() => onLeave(wrong)} className={btnGhost}>{t('wmLeaveAll')}</button>
            <button type="button" disabled={!all.length} onClick={() => onFix(all)} className={btnPrimary}>{t('wmYesAll').replace('{n}', String(all.length))}</button>
          </div>
          <div className="grid gap-2 [grid-template-columns:repeat(auto-fill,minmax(min(100%,345px),1fr))]">
            {wrong.map((w) => <Misheard key={w.heard} wrong={w} right={own[w.heard] ?? w.right} said={said} onChange={(v) => setOwn((o) => ({ ...o, [w.heard]: v }))} onFix={() => onFix([now(w)])} onLeave={() => onLeave([w])} />)}
          </div>
        </Section>
      )}
      {(same.length > 0 || dull.length > 0) && (
        <Section title={t('wmTidyMap')}>
          <Group>
            {same.map((g) => (
              <Line key={g.join()} words={g} note={t('wmSame').replace('{word}', g[0])} no={() => onApart(g)} yes={() => onJoin(g)} verb={t('wmJoin')} />
            ))}
            {dull.length > 0 && <Line words={dull} onDrop={(w) => onKeep([w])} note={t('wmDull')} no={() => onKeep(dull)} yes={() => onHide(dull)} verb={t('wmHide')} />}
          </Group>
        </Section>
      )}
      {often.length > 0 && (
        <Section title={t('wmOften')} footnote={t('wmOftenNote')}>
          <Group>{often.map((r) => <Often key={r.text} said={r} full={full} onSave={(p) => onQuick(r, p)} onLeave={() => onNoQuick(r)} />)}</Group>
        </Section>
      )}
    </div>
  );
}

/** The sentence from shortly before the word, with the word marked. */
function around(text: string, word: string): ReactNode {
  const i = text.toLowerCase().indexOf(word.toLowerCase());
  if (i < 0) return text;
  const from = i > 16 ? text.indexOf(' ', i - 16) + 1 : 0;
  return <>{from > 0 && '…'}{text.slice(from, i)}<mark className="rounded-[4px] bg-warn/20 px-0.5 text-ink">{text.slice(i, i + word.length)}</mark>{text.slice(i + word.length)}</>;
}

function Misheard({ wrong, right, said, onChange, onFix, onLeave }: { wrong: Wrong; right: string; said: Spoken[]; onChange: (v: string) => void; onFix: () => void; onLeave: () => void }) {
  const { t } = useI18n();
  const heard = wrong.heard.toLowerCase();
  const where = useMemo(() => { for (const s of said) if (s.text.toLowerCase().includes(heard)) return sentencesOf(s.text).find((x) => x.toLowerCase().includes(heard)); }, [said, heard]);
  return (
    <form className="flex items-center gap-2 rounded-group border border-line bg-group py-2 pl-3 pr-1.5" onSubmit={(e) => { e.preventDefault(); if (right.trim() && right.trim() !== wrong.heard) onFix(); }}>
      <div className="min-w-0 flex-1">
        <p className="truncate text-[13px] font-medium text-ink" title={wrong.heard}>{wrong.heard}</p>
        {where && <p className="truncate text-[11.5px] leading-[1.45] text-ink-2" title={where}>{around(where, wrong.heard)}</p>}
      </div>
      <ArrowRight size={13} className="shrink-0 text-ink-3" aria-hidden="true" />
      <div className="w-[106px] shrink-0"><input value={right} onChange={(e) => onChange(e.target.value)} maxLength={60} aria-label={`${wrong.heard}: ${t('wmMeant')}`} className={fieldClass} /></div>
      <button type="submit" disabled={!right.trim() || right.trim() === wrong.heard} className="vt-press h-7 shrink-0 rounded-control bg-accent-soft px-2.5 text-[13px] font-medium text-accent-ink hover:bg-accent hover:text-accent-on disabled:opacity-50">{t('wmYes')}</button>
      <button type="button" onClick={onLeave} aria-label={`${t('wmLeave')}: ${wrong.heard}`} title={t('wmLeave')} className={`${btnGhost} w-7 shrink-0 !px-0`}><X size={14} /></button>
    </form>
  );
}

function Line({ words, note, verb, yes, no, onDrop }: { words: string[]; note: string; verb: string; yes: () => void; no: () => void; onDrop?: (w: string) => void }) {
  const { t } = useI18n();
  const chip = 'inline-flex items-center gap-1 rounded-full bg-field px-2.5 py-0.5 text-[12.5px] text-ink';
  return (
    <div className="flex flex-wrap items-center gap-2 px-3.5 py-2.5">
      <div className="min-w-[240px] flex-1">
        <div className="flex flex-wrap gap-1.5">
          {words.map((w) => (onDrop ? <button key={w} type="button" onClick={() => onDrop(w)} title={t('wmKeepOne').replace('{word}', w)} className={`${chip} pr-1.5 hover:bg-selected`}>{w}<X size={11} className="text-ink-2" /></button> : <span key={w} className={chip}>{w}</span>))}
        </div>
        <p className="mt-1.5 text-[12px] leading-[1.45] text-ink-2">{note}</p>
      </div>
      <button type="button" onClick={no} className={btnSecondary}>{t('wmLeave')}</button>
      <button type="button" onClick={yes} className={btnPrimary}>{verb}</button>
    </div>
  );
}

function Often({ said, full, onSave, onLeave }: { said: Repeated; full: boolean; onSave: (phrase: string) => void; onLeave: () => void }) {
  const { t } = useI18n();
  const [phrase, setPhrase] = useState('');
  return (
    <form className="flex flex-wrap items-center gap-2 px-3.5 py-2.5" onSubmit={(e) => { e.preventDefault(); if (phrase.trim() && !full) onSave(phrase.trim()); }}>
      <div className="min-w-[220px] flex-1">
        <p className="line-clamp-2 text-[13px] leading-[1.45] text-ink">{said.text}</p>
        <p className="mt-0.5 text-[12px] tabular-nums text-ink-2">{t('wmTimes').replace('{n}', String(said.times))}</p>
      </div>
      <div className="w-[150px]"><input value={phrase} onChange={(e) => setPhrase(e.target.value)} maxLength={MAX_QUICK_PHRASE} placeholder={t('wmPhrase')} aria-label={t('wmPhrase')} className={fieldClass} /></div>
      <button type="button" onClick={onLeave} className={btnSecondary}>{t('wmLeave')}</button>
      <button type="submit" disabled={!phrase.trim() || full} className={btnPrimary}>{t('wmSave')}</button>
    </form>
  );
}
