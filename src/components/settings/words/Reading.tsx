import { useEffect, useState } from 'react';
import { useI18n } from '@/i18n';
import Bird from '@/skins/Bird';
import { useSkin } from '@/skins/useSkin';
import { btnPrimary, btnSecondary } from '../ui';

const EACH_MS = 1600, LINE = 30;

/** Over the map while the AI reads: the very sentences it was given go by, and the bird reads along. How far it is
 *  nobody can tell, so there are only the seconds. */
export default function Reading({ sentences, since, onStop }: { sentences: string[]; since: number; onStop: () => void }) {
  const { t } = useI18n();
  const [ms, setMs] = useState(() => Date.now() - since);
  useEffect(() => { const timer = setInterval(() => setMs(Date.now() - since), 250); return () => clearInterval(timer); }, [since]);
  const calm = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  const at = calm ? 0 : Math.floor(ms / EACH_MS), show = Array.from({ length: 5 }, (_, i) => at + i - 2);
  return (
    <Card>
      <p role="status" className="text-[14px] font-semibold text-ink">{t('wmReading')}</p>
      <div className="relative -mx-2 my-1.5 h-[90px] overflow-hidden [mask-image:linear-gradient(transparent,#000_28%,#000_72%,transparent)]" aria-hidden="true">
        {show.map((n) => {
          const text = sentences[((n % sentences.length) + sentences.length) % sentences.length];
          return (
            <p key={n} className={`absolute inset-x-0 flex h-[30px] items-center text-[13px] transition-[transform,opacity] duration-500 ease-[cubic-bezier(0.2,0,0,1)] ${n === at ? 'text-ink' : 'text-ink-2 opacity-60'}`} style={{ transform: `translateY(${(n - at + 1) * LINE}px)` }}>
              <span className={`truncate rounded-[5px] px-2 py-0.5 ${n === at && !calm ? 'vt-read-line' : ''}`}>{text}</span>
            </p>
          );
        })}
      </div>
      <div className="flex items-center gap-2.5 text-[12px] text-ink-2">
        <span className="flex-1">{t('wmReadingNote')}</span>
        <span className="tabular-nums">{t('wmSeconds').replace('{n}', String(Math.max(0, Math.floor(ms / 1000))))}</span>
        <button type="button" onClick={onStop} className={btnSecondary}>{t('cancel')}</button>
      </div>
      <span className="vt-read-run absolute inset-x-0 bottom-0 h-[3px] overflow-hidden" aria-hidden="true"><i /></span>
    </Card>
  );
}

/** Before the first time: what is sent, and where to. */
export function AskFirst({ n, onYes, onNo }: { n: number; onYes: () => void; onNo: () => void }) {
  const { t } = useI18n();
  return (
    <Card>
      <p className="text-[14px] font-semibold text-ink">{t('wmAsk')}</p>
      <p className="mt-1 text-[12.5px] leading-[1.5] text-ink-2 text-pretty">{t('wmTidyNote').replace('{n}', String(n))}</p>
      <div className="mt-3 flex justify-end gap-2">
        <button type="button" onClick={onNo} className={btnSecondary}>{t('cancel')}</button>
        <button type="button" onClick={onYes} className={btnPrimary}>{t('wmTidy')}</button>
      </div>
    </Card>
  );
}

function Card({ children }: { children: React.ReactNode }) {
  const [skin] = useSkin();
  return (
    <div className="vt-fade absolute inset-0 z-20 grid place-items-center rounded-group bg-window/70 p-3">
      <div className="relative flex w-full max-w-[520px] items-center gap-4 overflow-hidden rounded-[14px] border border-line-strong bg-window py-3.5 pl-3.5 pr-4 shadow-pop">
        <span className="vt-reads h-[88px] w-[88px] shrink-0 max-[620px]:hidden" aria-hidden="true"><Bird skin={skin} className="h-full w-full" /></span>
        <div className="min-w-0 flex-1">{children}</div>
      </div>
    </div>
  );
}
