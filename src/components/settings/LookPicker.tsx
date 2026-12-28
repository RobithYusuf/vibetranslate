import { useCallback, useEffect, useRef, useState, type RefObject } from 'react';
import { everyPicture } from '@/utils/clock';
import { createPortal } from 'react-dom';
import { CheckCircle2, ChevronRight, Circle, X } from 'lucide-react';
import { useI18n, type TranslationKey } from '@/i18n';
import PopupLook from '@/components/PopupLook';
import PopupWeather from '@/components/PopupWeather';
import PopupScene from '@/skins/PopupScene';
import { usePopupSkin, Worn } from '@/skins/useSkin';
import VoiceWave from '@/components/VoiceWave';
import { LOOKS, type Act, type Look } from '@/looks/look';
import { Row, btnGhost, btnPrimary, btnSecondary, underLights } from './ui';

const NAMES: Record<Look, TranslationKey> = {
  wave: 'lookWave', light: 'lookLight', glide: 'lookGlide', surf: 'lookSurf', skate: 'lookSkate', motor: 'lookMotor',
  dragon: 'lookDragon', rocket: 'lookRocket', coaster: 'lookCoaster',
};
/** What a dictation goes through, over and over, with somebody speaking who is not there. */
const ACTS: [act: Act, ms: number][] = [['hears', 5200], ['works', 1700], ['turns', 2300], ['done', 1700], ['waits', 350]];

/** The acts one after another and a made-up voice: syllables, words, and a breath now and then. */
function usePretended(): { act: Act; level: RefObject<number> } {
  const [act, setAct] = useState(0);
  const level = useRef(0);
  useEffect(() => {
    let said = { at: performance.now(), long: 180, loud: 0.7 };
    let [words, at, left, last] = [0, 0, ACTS[0][1], 0];
    // By the clock that draws it: it rests when nobody looks.
    return everyPicture((now) => {
      left -= last ? Math.min(100, now - last) : 0;
      last = now;
      if (left <= 0) { at = (at + 1) % ACTS.length; left = ACTS[at][1]; setAct(at); }
      if (now > said.at + said.long) {
        words++;
        said = { at: now + (words % 9 === 0 ? 560 : words % 3 === 0 ? 120 : 25), long: 120 + Math.random() * 130, loud: 0.4 + Math.random() * 0.6 };
      }
      const k = (now - said.at) / said.long;
      level.current = 0.16 + (k < 0 || k > 1 ? 0 : Math.sin(Math.PI * k ** 0.7) * said.loud * 0.8);
    });
  }, []);
  return { act: ACTS[act][0], level };
}

/** Settings › Appearance: what moves in the recording popup. One line; the choice opens over the page. */
export default function LookPicker({ value, onChange }: { value: Look; onChange: (look: Look) => void }) {
  const { t } = useI18n();
  const [open, setOpen] = useState(false);
  const button = useRef<HTMLButtonElement>(null);
  const close = useCallback(() => {
    setOpen(false);
    button.current?.focus();
  }, []);
  return (
    <Row
      title={t('lookTitle')}
      desc={t('lookDesc')}
      aside={
        <button ref={button} type="button" aria-haspopup="dialog" onClick={() => setOpen(true)} className={`${btnSecondary} !h-auto !py-1 !pl-1`}>
          <Sample look={value} />{t(NAMES[value])}<ChevronRight size={13} className="-mr-1 text-ink-3" />
        </button>
      }
    >
      {open && createPortal(<Looks value={value} onChange={onChange} onClose={close} />, document.body)}
    </Row>
  );
}

/** The chosen one at work, small, on the button that opens the choice. Drawn in its usual size and made
 *  smaller as a picture: in so little room it would leave its riders out. */
function Sample({ look }: { look: Look }) {
  const { act, level } = usePretended();
  const skin = usePopupSkin();
  return (
    <Worn.Provider value={skin}>
    <span aria-hidden="true" className="relative block h-[30px] w-[92px] shrink-0 overflow-hidden rounded-[5px] bg-[#1c1c1e] text-[#F5F5F7]" data-theme="dark" data-skin={skin}>
      <PopupScene fade="bar" sky className="opacity-60" />
      <PopupWeather level={level} />
      <span className="absolute left-[4px] top-0 block h-[50px] w-[140px] origin-top-left scale-[0.6]">
        {look === 'wave'
          ? <VoiceWave level={level} mode={act === 'turns' ? 'works' : act === 'falls' ? 'waits' : act} className="h-full w-full" />
          : <PopupLook sample look={look} level={level} act={act} className="h-full w-full" />}
      </span>
    </span>
    </Worn.Provider>
  );
}

/** Each shows itself, from the voice to the end. */
function Looks({ value, onChange, onClose }: { value: Look; onChange: (look: Look) => void; onClose: () => void }) {
  const { t } = useI18n();
  const box = useRef<HTMLDivElement>(null);
  const { act, level } = usePretended();
  const skin = usePopupSkin();

  useEffect(() => {
    box.current?.querySelector<HTMLElement>('[aria-checked="true"]')?.focus();
    const key = (e: KeyboardEvent) => {
      if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); onClose(); }
      if (e.key !== 'Tab') return;
      // What is under it is not to be reached while it is open.
      const all = [...(box.current?.querySelectorAll<HTMLElement>('button') ?? [])];
      const [from, to] = e.shiftKey ? [all[0], all[all.length - 1]] : [all[all.length - 1], all[0]];
      if (document.activeElement === from) { e.preventDefault(); to?.focus(); }
    };
    window.addEventListener('keydown', key, true);
    return () => window.removeEventListener('keydown', key, true);
  }, [onClose]);

  return (
    <div className={`vt-fade fixed inset-0 z-[60] flex items-center justify-center bg-black/35 p-6 backdrop-blur-[2px] ${underLights()}`} onMouseDown={onClose}>
      <div
        ref={box}
        role="dialog"
        aria-modal="true"
        aria-label={t('lookTitle')}
        className="vt-pop flex max-h-full w-full max-w-[660px] flex-col overflow-hidden rounded-[14px] border border-line bg-window shadow-pop"
        onMouseDown={(e) => e.stopPropagation()}
      >
        <div className="flex items-center justify-between border-b border-line px-4 py-3">
          <span className="text-[14px] font-semibold text-ink">{t('lookTitle')}</span>
          <button type="button" onClick={onClose} className={`${btnGhost} w-7 !px-0`} aria-label={t('updateClose')}><X size={15} /></button>
        </div>
        <div role="radiogroup" aria-label={t('lookTitle')} className="grid grid-cols-2 gap-2.5 overflow-y-auto p-4 min-[620px]:grid-cols-3">
          {LOOKS.map((look) => {
            const on = value === look;
            return (
              <button
                key={look}
                type="button"
                role="radio"
                aria-checked={on}
                onClick={() => onChange(look)}
                className={`vt-press min-w-0 rounded-[9px] border p-1.5 ${on ? 'border-accent bg-accent-soft shadow-[inset_0_0_0_1px_rgb(var(--c-accent))]' : 'border-line-strong bg-field hover:border-ink-3/60'}`}
              >
                <Worn.Provider value={skin}><div data-theme="dark" data-skin={skin} className="relative h-[64px] overflow-hidden rounded-[6px] bg-[#1c1c1e] px-2 text-[#F5F5F7]">
                  <PopupScene fade="bar" className="opacity-60" />
                  <PopupWeather level={level} />
                  {look === 'wave'
                    ? <VoiceWave level={level} mode={act === 'turns' ? 'works' : act === 'falls' ? 'waits' : act} className="relative mt-[7px] h-[50px] w-full" />
                    : <PopupLook sample look={look} level={level} act={act} className="relative h-full w-full" />}
                </div></Worn.Provider>
                <div className="flex items-center justify-center gap-1.5 pb-0.5 pt-2 text-[12.5px] text-ink">
                  {on ? <CheckCircle2 size={14} className="text-accent" /> : <Circle size={14} className="text-line-strong" />}
                  <span className={on ? 'font-medium' : ''}>{t(NAMES[look])}</span>
                </div>
              </button>
            );
          })}
        </div>
        <div className="flex items-center gap-4 border-t border-line px-4 py-3">
          <p className="min-w-0 flex-1 text-pretty text-[11.5px] leading-[1.4] text-ink-2">{t('lookNote')}</p>
          <button type="button" onClick={onClose} className={btnPrimary}>{t('lookDone')}</button>
        </div>
      </div>
    </div>
  );
}
