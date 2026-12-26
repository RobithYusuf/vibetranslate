import { Cloud, KeyRound, Laptop } from 'lucide-react';
import { useI18n, type TranslationKey } from '@/i18n';
import { FROM_CAPTIONS, FROM_FILM } from '@/services/subtitleKeeper';
import { minutes, modelName, seconds, type Step } from '@/utils/made';

const DID: Record<Step['did'], TranslationKey> = { heard: 'madeHeard', read: 'madeRead', translated: 'madeTranslated', improved: 'madeImproved', tidied: 'madeTidied', edited: 'madeEdited' };
/** Where it was done. */
export const PLACE: Record<Step['at'], { icon: typeof Cloud; name: TranslationKey }> = { here: { icon: Laptop, name: 'madeHere' }, free: { icon: Cloud, name: 'madeFree' }, own: { icon: KeyRound, name: 'madeOwn' } };

/** The model, or what a film brought along itself. */
export const doerName = (by: string, t: (key: TranslationKey) => string): string => (by === FROM_CAPTIONS ? t('madeCaptions') : by === FROM_FILM ? t('madeFilm') : modelName(by));

/** How a result came about, a line for each step: what was done, by which model, where, and how long one waited. */
export default function Made({ steps }: { steps: Step[] }) {
  const { t, language } = useI18n();
  const known = steps.filter((s) => DID[s.did]);
  if (!known.length) return null;
  return (
    <div>
      <div className="mb-1 text-[11.5px] font-semibold uppercase tracking-[0.05em] text-ink-3">{t('madeTitle')}</div>
      <dl className="divide-y divide-line rounded-[10px] bg-group-2/70 px-3 text-[12.5px]">
        {known.map((s, i) => {
          const at = PLACE[s.at] ?? PLACE.free, Icon = at.icon, took = seconds(s.ms, language), long = minutes(s.ms);
          const by = doerName(s.by, t);
          return (
            <div key={i} className="flex items-center gap-3 py-[7px]">
              <dt className="w-[92px] shrink-0 text-ink-3">{t(DID[s.did])}</dt>
              <dd className="flex min-w-0 flex-1 items-center gap-3">
                <span className="min-w-0 flex-1 truncate text-ink">{by || t(at.name)}</span>
                {s.by && <span className="flex shrink-0 items-center gap-1.5 text-ink-2"><Icon size={13} className="text-ink-3" />{t(at.name)}</span>}
                <span className="w-[46px] shrink-0 text-right tabular-nums text-ink-3">{long ? t('madeMinutes').replace('{n}', String(long)) : took && t('madeSeconds').replace('{n}', took)}</span>
              </dd>
            </div>
          );
        })}
      </dl>
    </div>
  );
}
