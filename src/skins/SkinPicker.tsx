import { useCallback, useEffect, useRef, useState, type CSSProperties } from 'react';
import { createPortal } from 'react-dom';
import { invoke } from '@tauri-apps/api/core';
import { Bell, Bird as BirdIcon, CheckCircle2, ChevronRight, Circle, Languages, Mic, X, type LucideIcon } from 'lucide-react';
import toast from 'react-hot-toast';
import { useI18n, type TranslationKey } from '@/i18n';
import Select from '@/components/Select';
import Toggle from '@/components/Toggle';
import { Group, Row, btnGhost, btnPrimary, btnSecondary, underLights } from '@/components/settings/ui';
import Bird from './Bird';
import SkinScene from './SkinScene';
import { readLook, saveLook } from '@/mascot/look';
import { SKINS, type PopupSkin, type Skin } from './skins';
import { useNoticeDressed, usePopupChoice, useSkin } from './useSkin';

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

/** What the popups wear, those of the voice and those of a translation: with the app, plain, or something of their own. */
export function PopupSkinRow() {
  const { t } = useI18n();
  const [voice, setVoice] = usePopupChoice('voice');
  const [text, setText] = usePopupChoice('text');
  const options = [
    { value: 'same', label: t('popupSkinSame') },
    ...SKINS.map((id) => ({ value: id, label: id === 'emerald' ? t('popupSkinPlain') : t(SKIN_NAMES[id]) })),
  ];
  return (
    <Row
      title={t('popupSkins')}
      aside={([['alongVoice', voice, setVoice], ['alongText', text, setText]] as const).map(([label, own, setOwn]) => (
        <span key={label} className="flex min-w-0 flex-col gap-1">
          <span className="text-[11px] leading-none text-ink-2">{t(label)}</span>
          <Select value={own} ariaLabel={`${t('popupSkins')}, ${t(label)}`} onChange={(v) => setOwn(v as PopupSkin)} options={options} className="w-[165px]" />
        </span>
      ))}
    />
  );
}

/** Each is shown as it is: its picture, and a little window in its colours. Choosing dresses the app at once. */
function Shop({ onClose }: { onClose: () => void }) {
  const { t } = useI18n();
  const [skin, setSkin] = useSkin();
  // First the theme, then what goes along with it.
  const [step, setStep] = useState<'theme' | 'along'>('theme');
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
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
  useEffect(() => { box.current?.querySelector<HTMLElement>(step === 'theme' ? '[role="radio"][aria-checked="true"]' : '[data-done]')?.focus(); }, [step]);
  const done = () => { toast.success(`${t('skinTitle')}: ${t(SKIN_NAMES[skin])}\n${t('saved')}`, { id: 'saved' }); onClose(); };
  return (
    <div className={`vt-fade fixed inset-0 z-[60] flex items-center justify-center bg-black/45 p-6 backdrop-blur-[3px] ${underLights()}`} onMouseDown={onClose}>
      <div ref={box} role="dialog" aria-modal="true" aria-label={t('skinTitle')} onMouseDown={(e) => e.stopPropagation()}
        className="vt-pop flex max-h-full w-full max-w-[820px] flex-col overflow-hidden rounded-[14px] border border-line bg-window shadow-pop">
        <div className="flex items-center justify-between border-b border-line px-4 py-3">
          <span className="text-[14px] font-semibold text-ink">{t('skinTitle')}</span>
          <button type="button" onClick={onClose} className={`${btnGhost} w-7 !px-0`} aria-label={t('updateClose')}><X size={15} /></button>
        </div>
        {step === 'theme' ? (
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
        ) : <Along skin={skin} />}
        <div className="flex items-center justify-end gap-2 border-t border-line px-4 py-3">
          {step === 'theme'
            ? <button type="button" onClick={() => setStep('along')} className={btnPrimary}>{t('skinNext')}<ChevronRight size={14} className="-mr-1" /></button>
            : <>
              <button type="button" onClick={() => setStep('theme')} className={`${btnSecondary} mr-auto`}>{t('skinBack')}</button>
              <button type="button" data-done onClick={done} className={btnPrimary}>{t('lookDone')}</button>
            </>}
        </div>
      </div>
    </div>
  );
}

/** What wears the theme along with the app. All of it, until somebody says otherwise. */
function Along({ skin }: { skin: Skin }) {
  const { t } = useI18n();
  const [voice, setVoice] = usePopupChoice('voice');
  const [text, setText] = usePopupChoice('text');
  const [notices, setNotices] = useNoticeDressed();
  const [mascot, setMascot] = useState(() => readLook().costume === 'same');
  const [hasMascot, setHasMascot] = useState(false);
  useEffect(() => { void invoke<{ supported: boolean }>('mascot_state').then((m) => setHasMascot(m.supported)).catch(() => {}); }, []);
  const rows: [LucideIcon, TranslationKey, TranslationKey, boolean, (on: boolean) => void][] = [
    [Mic, 'alongVoice', 'alongVoiceDesc', voice === 'same', (on) => setVoice(on ? 'same' : 'emerald')],
    [Languages, 'alongText', 'alongTextDesc', text === 'same', (on) => setText(on ? 'same' : 'emerald')],
    ...(hasMascot ? [[BirdIcon, 'mascotTitle', 'alongMascotDesc', mascot, (on: boolean) => { setMascot(on); saveLook({ ...readLook(), costume: on ? 'same' : 'emerald' }); }] as [LucideIcon, TranslationKey, TranslationKey, boolean, (on: boolean) => void]] : []),
    [Bell, 'alongNotices', 'alongNoticesDesc', notices, setNotices],
  ];
  return (
    <div className="overflow-y-auto p-4">
      <div className="relative isolate mb-4 h-[132px] overflow-hidden rounded-[10px]" data-theme="dark" data-skin={skin}>
        <SkinScene skin={skin} className="absolute inset-0 -z-10 h-full w-full" />
        <Bird skin={skin} body alive className="absolute bottom-[10px] right-[24px] w-[150px]" />
        <div className="flex h-full max-w-[58%] flex-col justify-center pl-5 text-white [text-shadow:0_1px_6px_rgb(0_0_0/0.55)]">
          <span className="text-[17px] font-semibold">{t('alongTitle').replace('{skin}', t(SKIN_NAMES[skin]))}</span>
          <span className="mt-1 text-[12.5px] text-white/85">{t('alongSays')}</span>
        </div>
      </div>
      <Group>
        {rows.map(([Icon, title, desc, on, set]) => (
          <Row key={title} title={<span className="flex items-center gap-2"><Icon size={15} className="text-ink-2" />{t(title)}</span>} desc={t(desc)} aside={<Toggle enabled={on} label={t(title)} onChange={set} />} />
        ))}
      </Group>
    </div>
  );
}

function Card({ id, on, onPick }: { id: Skin; on: boolean; onPick: () => void }) {
  const { t } = useI18n();
  // A bird with a body takes some 10 MB: only the one that is chosen or pointed at has one.
  const [near, setNear] = useState(false);
  const c = (name: string, alpha = 1): CSSProperties['background'] => `rgb(var(--c-${name}) / ${alpha})`;
  return (
    <button type="button" role="radio" aria-checked={on} onClick={onPick} onPointerEnter={() => setNear(true)} onPointerLeave={() => setNear(false)}
      className={`vt-press group min-w-0 rounded-[11px] border p-1.5 text-left ${on ? 'border-accent bg-accent-soft shadow-[inset_0_0_0_1px_rgb(var(--c-accent))]' : 'border-line-strong bg-group hover:border-ink-3/60'}`}>
      {/* The dark colours of that skin, whatever the app wears now. */}
      <div data-theme="dark" data-skin={id} className="vt-stage relative isolate h-[146px] overflow-hidden rounded-[7px]">
        <SkinScene skin={id} className="absolute inset-0 -z-10 h-full w-full transition-transform duration-500 ease-out group-hover:scale-[1.05]" />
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
        <Bird skin={id} body={on || near} className="absolute bottom-[14px] right-[2px] w-[128px]" />
      </div>
      <div className="flex items-center gap-1.5 px-1 pb-0.5 pt-2 text-[12.5px] text-ink">
        {on ? <CheckCircle2 size={14} className="text-accent" /> : <Circle size={14} className="text-line-strong" />}
        <span className={on ? 'font-medium' : ''}>{t(SKIN_NAMES[id])}</span>
      </div>
    </button>
  );
}
