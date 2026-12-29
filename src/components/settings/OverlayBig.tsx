import { useEffect, useLayoutEffect, useRef, useState, type PointerEvent, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { X } from 'lucide-react';
import { useI18n } from '@/i18n';
import Select from '@/components/Select';
import Toggle from '@/components/Toggle';
import Caption, { type Word } from '@/overlay/Caption';
import { ANIMATIONS, FONTS, PALETTES, STYLES, type AnimationId, type FontChoice, type Label, type PaletteChoice } from '@/overlay/design';
import { wordsOf } from '@/overlay/lines';
import { RANGES, type Look } from '@/overlay/look';
import { Range } from './Range';
import { isMac } from '@/utils/helpers';
import { Segmented, besideLights, btnGhost } from './ui';

type Shape = 'wide' | 'tall';
const SIZE: Record<Shape, readonly [number, number]> = { wide: [1920, 1080], tall: [1080, 1920] };

/** The overlay as large as the window allows, exactly as it stands in a stream, wide or upright. The words can be
 *  pulled to any place in it, and everything about their look is chosen beside it. */
export default function OverlayBig({ look, mark, line, words, under, children, onLook, onClose }: { look: Look; /** Says that these words are only a sample. */ mark: ReactNode; line: string; words: Word[]; under: string; children: ReactNode; onLook: (l: Partial<Look>) => void; onClose: () => void }) {
  const { t } = useI18n();
  const [shape, setShape] = useState<Shape>('wide');
  const [room, setRoom] = useState({ w: 0, h: 0 });
  const area = useRef<HTMLDivElement>(null), box = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    if (!area.current) return;
    const see = new ResizeObserver(([e]) => setRoom({ w: e.contentRect.width, h: e.contentRect.height }));
    see.observe(area.current);
    return () => see.disconnect();
  }, []);
  useEffect(() => {
    box.current?.focus();
    const key = (e: KeyboardEvent) => { if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); onClose(); } };
    window.addEventListener('keydown', key);
    return () => window.removeEventListener('keydown', key);
  }, [onClose]);
  const [w, h] = SIZE[shape], z = Math.min(room.w / w, room.h / h);
  // ---- pulled: in hundredths of the room beside the words, as the page itself has it (base.css)
  const stage = useRef<HTMLDivElement>(null);
  const pull = useRef<{ x: number; y: number; from: Look['at']; room: [number, number] } | null>(null);
  const grab = (e: PointerEvent) => {
    if (e.button !== 0 || !stage.current) return;
    const all = stage.current.getBoundingClientRect(), text = [...stage.current.querySelectorAll('.cap-now')].pop()?.getBoundingClientRect();
    const there = text && text.width > 4 && text.height > 4 ? text : new DOMRect(all.x + all.width * 0.3, all.y + all.height * 0.82, all.width * 0.4, all.height * 0.1);
    const free: [number, number] = [Math.max(1, all.width * 0.97 - there.width), Math.max(1, all.height * 0.97 - there.height)];
    const from = look.position === 'free' ? look.at : { x: ((there.x - all.x - all.width * 0.015) / free[0]) * 100, y: ((there.y - all.y - all.height * 0.015) / free[1]) * 100 };
    pull.current = { x: e.clientX, y: e.clientY, from, room: free };
    e.currentTarget.setPointerCapture(e.pointerId);
  };
  const [middle, setMiddle] = useState({ x: false, y: false });
  const move = (e: PointerEvent) => {
    const p = pull.current;
    if (!p) return;
    const part = (d: number, room: number, from: number) => { const v = Math.min(100, Math.max(0, from + (d / room) * 100)); return Math.abs(v - 50) < 1.6 ? 50 : Math.round(v * 10) / 10; };
    const at = { x: part(e.clientX - p.x, p.room[0], p.from.x), y: part(e.clientY - p.y, p.room[1], p.from.y) };
    setMiddle({ x: at.x === 50, y: at.y === 50 });
    onLook({ position: 'free', at });
  };
  const drop = () => { pull.current = null; setMiddle({ x: false, y: false }); };
  return createPortal(
    <div className={`vt-fade fixed inset-0 z-[60] flex bg-black/45 backdrop-blur-[2px] ${isMac() ? '' : 'p-5'}`} onMouseDown={onClose}>
      <div ref={box} tabIndex={-1} role="dialog" aria-modal="true" aria-label={t('subLook')} className={`flex min-w-0 flex-1 flex-col overflow-hidden bg-window outline-none ${isMac() ? '' : 'vt-pop rounded-[14px] border border-line shadow-pop'}`} onMouseDown={(e) => e.stopPropagation()}>
        <div data-tauri-drag-region className={`flex items-center gap-2 border-b border-line py-2.5 pr-4 ${besideLights('pl-4')}`}>
          <span className="text-[14px] font-semibold text-ink">{t('subLook')}</span>
          <span className="mr-auto">{mark}</span>
          <Segmented<Shape> value={shape} onChange={setShape} options={[{ value: 'wide', label: t('ovWide') }, { value: 'tall', label: t('ovTall') }]} className="w-[210px]" />
          {children}
          <button type="button" onClick={onClose} className={`${btnGhost} w-7 !px-0`} aria-label={t('updateClose')}><X size={15} /></button>
        </div>
        <div className="flex min-h-0 flex-1">
        <div className="flex min-w-0 flex-1 flex-col">
        <div ref={area} className="relative m-4 min-h-0 flex-1">
          <div ref={stage} onPointerDown={grab} onPointerMove={move} onPointerUp={drop} onPointerCancel={drop} className="absolute left-1/2 top-1/2 origin-center cursor-grab touch-none select-none overflow-hidden active:cursor-grabbing rounded-[24px] bg-[#26282c] [background-image:linear-gradient(120deg,#3a3f48,#1f2125)]" style={{ width: w, height: h, transform: `translate(-50%, -50%) scale(${z})` }}>
            {middle.x && <span className="absolute inset-y-0 left-1/2 w-[3px] -translate-x-1/2 bg-accent" />}
            {middle.y && <span className="absolute inset-x-0 top-1/2 h-[3px] -translate-y-1/2 bg-accent" />}
            <Caption look={look} line={line} words={words} under={under} />
          </div>
        </div>
        <p className="px-4 pb-3 text-center text-[12.5px] text-ink-2">{t('ovPull')}</p>
        </div>
        <Choices look={look} onLook={onLook} />
        </div>
      </div>
    </div>,
    document.body,
  );
}

/** Every style with a word or two in it, and what can be changed in it. */
function Choices({ look, onLook }: { look: Look; onLook: (l: Partial<Look>) => void }) {
  const { t, language } = useI18n();
  const name = (l: Label) => l[language === 'id' ? 'id' : 'en'];
  const words = wordsOf(t('ovWord')).map((text) => ({ text, delay: 0 }));
  const usual = { value: 'auto', label: t('ovUsual') };
  const line = 'flex items-center justify-between gap-3 text-[13px] text-ink';
  return (
    <aside className="flex w-[268px] shrink-0 flex-col border-l border-line">
      <div role="radiogroup" aria-label={t('ovStyle')} className="grid min-h-0 flex-1 grid-cols-2 content-start gap-2 overflow-y-auto p-3">
        {STYLES.map((s) => {
          const on = look.style === s.id;
          return (
            <button key={s.id} type="button" role="radio" aria-checked={on} onClick={() => onLook({ style: s.id })} className={`vt-press min-w-0 rounded-[9px] border p-1 ${on ? 'border-accent bg-accent-soft shadow-[inset_0_0_0_1px_rgb(var(--c-accent))]' : 'border-line-strong bg-field hover:bg-group-2'}`}>
              <span className="block h-[46px] overflow-hidden rounded-[6px] [background-image:linear-gradient(120deg,#5a6270,#343840)]">
                <Caption look={{ ...look, style: s.id, animation: 'none', fontSize: 15, position: 'middle', align: 'center' }} line={s.id} words={words} small />
              </span>
              <span className="mt-1 block truncate text-[12px] text-ink">{name(s.label)}</span>
            </button>
          );
        })}
      </div>
      <div className="space-y-2 border-t border-line p-3">
        <div className={line}>{t('subSize')}<span className="flex items-center gap-2 [&_input]:w-[104px]"><Range value={look.fontSize} of={RANGES.fontSize} step={4} label={t('subSize')} onChange={(fontSize) => onLook({ fontSize })} /></span></div>
        <div className={line}>{t('ovFont')}<Select ariaLabel={t('ovFont')} value={look.font} onChange={(v) => onLook({ font: v as FontChoice })} options={[usual, ...FONTS.map((f) => ({ value: f.id as string, label: f.label }))]} className="w-[142px]" maxHeight={240} minWidth={142} /></div>
        <div className={line}>{t('ovColors')}<Select ariaLabel={t('ovColors')} value={look.palette} onChange={(v) => onLook({ palette: v as PaletteChoice })} options={[usual, ...PALETTES.map((p) => ({ value: p.id as string, label: name(p.label) }))]} className="w-[142px]" maxHeight={240} minWidth={142} /></div>
        <div className={line}>{t('ovMoves')}<Select ariaLabel={t('ovMoves')} value={look.animation} onChange={(v) => onLook({ animation: v as AnimationId })} options={ANIMATIONS.map((a) => ({ value: a.id as string, label: name(a.label) }))} className="w-[142px]" maxHeight={240} minWidth={142} /></div>
        <div className={line}>{t('ovMarks')}<Toggle size="sm" enabled={look.marks} onChange={(marks) => onLook({ marks })} label={t('ovMarks')} /></div>
        <div className={line}>{t('ovUpper')}<Toggle size="sm" enabled={look.uppercase} onChange={(uppercase) => onLook({ uppercase })} label={t('ovUpper')} /></div>
      </div>
    </aside>
  );
}
