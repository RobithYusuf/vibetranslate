import { useEffect, useRef, useState, type RefObject } from 'react';
import { CheckCircle2, Circle } from 'lucide-react';
import { useI18n, type TranslationKey } from '@/i18n';
import PopupLook from '@/components/PopupLook';
import VoiceWave from '@/components/VoiceWave';
import { LOOKS, type Act, type Look } from '@/looks/look';

const NAMES: Record<Look, [name: TranslationKey, says: TranslationKey]> = {
  wave: ['lookWave', 'lookWaveSays'],
  light: ['lookLight', 'lookLightSays'],
  glide: ['lookGlide', 'lookGlideSays'],
  surf: ['lookSurf', 'lookSurfSays'],
  skate: ['lookSkate', 'lookSkateSays'],
  motor: ['lookMotor', 'lookMotorSays'],
};
/** What a dictation goes through, over and over, with somebody speaking who is not there. */
const ACTS: [act: Act, ms: number][] = [['hears', 5200], ['works', 1700], ['turns', 2300], ['done', 1700], ['waits', 350]];

/** The acts one after another and a made-up voice: syllables, words, and a breath now and then. */
function usePretended(on: boolean): { act: Act; level: RefObject<number> } {
  const [act, setAct] = useState(0);
  const level = useRef(0);
  useEffect(() => {
    if (!on) return;
    const timer = setTimeout(() => setAct((a) => (a + 1) % ACTS.length), ACTS[act][1]);
    return () => clearTimeout(timer);
  }, [act, on]);
  useEffect(() => {
    if (!on) return;
    let said = { at: performance.now(), long: 180, loud: 0.7 };
    let words = 0;
    const timer = setInterval(() => {
      const now = performance.now();
      if (now > said.at + said.long) {
        words++;
        said = { at: now + (words % 9 === 0 ? 560 : words % 3 === 0 ? 120 : 25), long: 120 + Math.random() * 130, loud: 0.4 + Math.random() * 0.6 };
      }
      const k = (now - said.at) / said.long;
      level.current = 0.16 + (k < 0 || k > 1 ? 0 : Math.sin(Math.PI * k ** 0.7) * said.loud * 0.8);
    }, 22);
    return () => clearInterval(timer);
  }, [on]);
  return { act: ACTS[act][0], level };
}

/** Settings › Appearance: what moves in the recording popup. Each shows itself, from the voice to the end. */
export default function LookPicker({ value, onChange }: { value: Look; onChange: (look: Look) => void }) {
  const { t } = useI18n();
  const box = useRef<HTMLDivElement>(null);
  const [seen, setSeen] = useState(false);
  // Six of them move only while somebody can see them.
  useEffect(() => {
    const el = box.current;
    if (!el) return;
    let near = false;
    const look = () => setSeen(near && !document.hidden);
    const watch = new IntersectionObserver(([e]) => { near = e.isIntersecting; look(); }, { rootMargin: '40px' });
    watch.observe(el);
    document.addEventListener('visibilitychange', look);
    return () => { watch.disconnect(); document.removeEventListener('visibilitychange', look); };
  }, []);
  const { act, level } = usePretended(seen);

  return (
    <div ref={box} role="radiogroup" aria-label={t('lookTitle')} className="grid grid-cols-2 gap-2 p-2.5">
      {LOOKS.map((look) => {
        const on = value === look;
        const [name, says] = NAMES[look];
        return (
          <button
            key={look}
            type="button"
            role="radio"
            aria-checked={on}
            onClick={() => onChange(look)}
            className={`vt-press flex min-w-0 flex-col items-stretch justify-start rounded-[9px] border p-1.5 text-left ${on ? 'border-accent bg-accent-soft shadow-[inset_0_0_0_1px_rgb(var(--c-accent))]' : 'border-line-strong bg-field hover:border-ink-3/60'}`}
          >
            <div className="h-[64px] shrink-0 overflow-hidden rounded-[6px] bg-[#1c1c1e] px-2.5 text-[#F5F5F7]">
              {!seen ? null
                : look === 'wave' ? <VoiceWave level={level} mode={act === 'turns' ? 'works' : act} className="mt-[7px] h-[50px] w-full" />
                : <PopupLook look={look} level={level} act={act} className="h-full w-full" />}
            </div>
            <div className="flex items-start gap-1.5 px-0.5 pb-0.5 pt-2">
              {on ? <CheckCircle2 size={14} className="mt-px shrink-0 text-accent" /> : <Circle size={14} className="mt-px shrink-0 text-line-strong" />}
              <span className="min-w-0">
                <span className={`block text-[12.5px] leading-[1.3] text-ink ${on ? 'font-medium' : ''}`}>{t(name)}</span>
                <span className="mt-0.5 block text-pretty text-[11.5px] leading-[1.4] text-ink-2">{t(says)}</span>
              </span>
            </div>
          </button>
        );
      })}
    </div>
  );
}
