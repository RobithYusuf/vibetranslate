import { useCallback, useEffect, useRef, useState, type CSSProperties } from 'react';
import { createPortal } from 'react-dom';
import { CheckCircle2, ChevronRight, Circle, X } from 'lucide-react';
import { useI18n, type TranslationKey } from '@/i18n';
import Select from '@/components/Select';
import Toggle from '@/components/Toggle';
import { Row, btnGhost, btnPrimary, btnSecondary } from '@/components/settings/ui';
import Bird from './Bird';
import SkinScene from './SkinScene';
import { SKINS, type PopupSkin, type Skin } from './skins';
import { usePopupChoice, useSkin } from './useSkin';

export const SKIN_NAMES: Record<Skin, TranslationKey> = {
  emerald: 'skinEmerald', ocean: 'skinOcean', sunset: 'skinSunset', rose: 'skinRose', gold: 'skinGold', christmas: 'skinChristmas', newyear: 'skinNewYear', ramadan: 'skinRamadan',
};
const SHELVES: [TranslationKey, Skin[]][] = [
  ['skinShelfColours', ['emerald', 'ocean', 'sunset', 'rose', 'gold']],
  ['skinShelfFeasts', ['christmas', 'newyear', 'ramadan']],
];

/** Settings › Appearance: how the whole app is dressed. One line; the choice opens over the page. */
export default function SkinPicker() {
  const { t } = useI18n();
  const [skin] = useSkin();
  const [open, setOpen] = useState(false);
  const button = useRef<HTMLButtonElement>(null);
  const close = useCallback(() => { setOpen(false); button.current?.focus(); }, []);
  return (
    <Row
      title={t('skinTitle')}
      desc={t('skinDesc')}
      aside={
        <button ref={button} type="button" aria-haspopup="dialog" onClick={() => setOpen(true)} className={`${btnSecondary} !h-auto !py-1 !pl-1`}>
          <span className="relative block h-[30px] w-[92px] shrink-0 overflow-hidden rounded-[5px]" aria-hidden="true">
            <SkinScene skin={skin} className="h-full w-full" />
            <Bird key={skin} skin={skin} className="absolute right-[3px] top-[3px] w-[38px]" />
          </span>
          {t(SKIN_NAMES[skin])}<ChevronRight size={13} className="-mr-1 text-ink-3" />
        </button>
      }
    >
      {open && createPortal(<Shop onClose={close} />, document.body)}
    </Row>
  );
}

/** What the popups wear: with the app, plain, or something of their own. */
export function PopupSkinRow() {
  const { t } = useI18n();
  const [own, setOwn] = usePopupChoice();
  return (
    <Row
      title={t('popupSkin')}
      desc={t('popupSkinDesc')}
      aside={
        <Select
          value={own}
          onChange={(v) => setOwn(v as PopupSkin)}
          options={[
            { value: 'same', label: t('popupSkinSame') },
            ...SKINS.map((id) => ({ value: id, label: id === 'emerald' ? t('popupSkinPlain') : t(SKIN_NAMES[id]) })),
          ]}
          className="w-[220px]"
        />
      }
    />
  );
}

/** Each is shown as it is: its picture, and a little window in its colours. Choosing dresses the app at once. */
function Shop({ onClose }: { onClose: () => void }) {
  const { t } = useI18n();
  const [skin, setSkin] = useSkin();
  const [popup, setPopup] = usePopupChoice();
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    box.current?.querySelector<HTMLElement>('[aria-checked="true"]')?.focus();
    const key = (e: KeyboardEvent) => {
      if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); onClose(); }
      if (e.key !== 'Tab') return;
      const all = [...(box.current?.querySelectorAll<HTMLElement>('button') ?? [])];
      const [from, to] = e.shiftKey ? [all[0], all[all.length - 1]] : [all[all.length - 1], all[0]];
      if (document.activeElement === from) { e.preventDefault(); to?.focus(); }
    };
    window.addEventListener('keydown', key, true);
    return () => window.removeEventListener('keydown', key, true);
  }, [onClose]);
  return (
    <div className="vt-fade fixed inset-0 z-[60] flex items-center justify-center bg-black/45 p-6 backdrop-blur-[3px]" onMouseDown={onClose}>
      <div ref={box} role="dialog" aria-modal="true" aria-label={t('skinTitle')} onMouseDown={(e) => e.stopPropagation()}
        className="vt-pop flex max-h-full w-full max-w-[820px] flex-col overflow-hidden rounded-[14px] border border-line bg-window shadow-pop">
        <div className="flex items-center justify-between border-b border-line px-4 py-3">
          <span className="text-[14px] font-semibold text-ink">{t('skinTitle')}</span>
          <button type="button" onClick={onClose} className={`${btnGhost} w-7 !px-0`} aria-label={t('updateClose')}><X size={15} /></button>
        </div>
        <div role="radiogroup" aria-label={t('skinTitle')} className="space-y-4 overflow-y-auto p-4">
          {SHELVES.map(([shelf, skins]) => (
            <div key={shelf}>
              <p className="mb-2 text-[12px] font-medium text-ink-2">{t(shelf)}</p>
              <div className="grid grid-cols-2 gap-2.5 min-[720px]:grid-cols-3">
                {skins.map((id) => <Card key={id} id={id} on={skin === id} onPick={() => setSkin(id)} />)}
              </div>
            </div>
          ))}
        </div>
        <div className="flex items-center gap-4 border-t border-line px-4 py-3">
          <span className="flex min-w-0 flex-1 items-center gap-2.5 text-[12.5px] text-ink">
            <Toggle size="sm" enabled={popup === 'same'} onChange={(on) => setPopup(on ? 'same' : 'emerald')} label={t('skinPopupToo')} />
            {t('skinPopupToo')}
          </span>
          <button type="button" onClick={onClose} className={btnPrimary}>{t('lookDone')}</button>
        </div>
      </div>
    </div>
  );
}

function Card({ id, on, onPick }: { id: Skin; on: boolean; onPick: () => void }) {
  const { t } = useI18n();
  const c = (name: string, alpha = 1): CSSProperties['background'] => `rgb(var(--c-${name}) / ${alpha})`;
  return (
    <button type="button" role="radio" aria-checked={on} onClick={onPick}
      className={`vt-press group min-w-0 rounded-[11px] border p-1.5 text-left ${on ? 'border-accent bg-accent-soft shadow-[inset_0_0_0_1px_rgb(var(--c-accent))]' : 'border-line-strong bg-group hover:border-ink-3/60'}`}>
      {/* The dark colours of that skin, whatever the app wears now. */}
      <div data-theme="dark" data-skin={id} className="vt-stage relative isolate h-[146px] overflow-hidden rounded-[7px]">
        <SkinScene skin={id} lively className="absolute inset-0 -z-10 h-full w-full transition-transform duration-500 ease-out group-hover:scale-[1.05]" />
        <div className="vt-stage-window absolute bottom-[-12px] left-[14px] flex h-[92px] w-[60%] overflow-hidden rounded-[7px]" style={{ background: c('content') }}>
          <div className="flex w-[29%] flex-col gap-[5px] p-[7px]" style={{ background: c('sidebar') }}>
            {[1, 0.4, 0.4, 0.4].map((a, n) => <i key={n} className="h-[4px] rounded-full" style={{ background: n ? c('text-3', a) : c('accent'), width: `${88 - n * 12}%` }} />)}
          </div>
          <div className="flex-1 space-y-[6px] p-[8px]">
            <i className="block h-[4px] w-[52%] rounded-full" style={{ background: c('text', 0.85) }} />
            {[0, 1].map((n) => (
              <div key={n} className="flex h-[17px] items-center justify-between rounded-[4px] px-[6px]" style={{ background: c('group') }}>
                <i className="h-[3px] w-[42%] rounded-full" style={{ background: c('text-2', 0.8) }} />
                <i className="h-[8px] w-[14px] rounded-full" style={{ background: n ? c('line-strong') : c('accent') }} />
              </div>
            ))}
            <i className="block h-[10px] w-[38%] rounded-[3px]" style={{ background: c('accent') }} />
          </div>
        </div>
        <Bird skin={id} body className="absolute bottom-[14px] right-[2px] w-[128px]" />
      </div>
      <div className="flex items-center gap-1.5 px-1 pb-0.5 pt-2 text-[12.5px] text-ink">
        {on ? <CheckCircle2 size={14} className="text-accent" /> : <Circle size={14} className="text-line-strong" />}
        <span className={on ? 'font-medium' : ''}>{t(SKIN_NAMES[id])}</span>
      </div>
    </button>
  );
}
