import Bird from './Bird';
import SkinScene from './SkinScene';
import { useSkin } from './useSkin';

/** Behind the window of the first page's picture. Nothing with the usual colours. */
export function SkinBackdrop() {
  const [skin] = useSkin();
  return skin === 'emerald' ? null : <SkinScene skin={skin} className="absolute inset-0 -z-10 h-full w-full" />;
}

/** In the empty corner of the sidebar, where the window is high enough to have one. */
export function SkinCorner() {
  const [skin] = useSkin();
  if (skin === 'emerald') return null;
  return (
    <div className="relative mx-2 mb-1 hidden [@media(min-height:740px)]:block">
      <div className="overflow-hidden rounded-[10px] border border-line"><SkinScene skin={skin} className="h-[118px] w-full" /></div>
      <Bird key={skin} skin={skin} alive className="absolute -top-[26px] right-[2px] w-[104px]" />
    </div>
  );
}

/** A hat for the logo at Christmas. */
export function SkinHat() {
  const [skin] = useSkin();
  if (skin !== 'christmas') return null;
  return (
    <svg viewBox="0 0 32 26" aria-hidden="true" className="pointer-events-none absolute -left-[9px] -top-[13px] w-[27px] -rotate-[20deg] drop-shadow-[0_1px_2px_rgb(0_0_0/0.4)]">
      <path d="M5 19C6 8 14 2 24 5c4 1.300 6 5 5.600 9-2-2.500-3.600-3.400-5.200-3.400 1.600 2.700 2.300 5.400 2.300 8.400Z" fill="#D62F36" />
      <path d="M14 5.200c-3.700 2.400-6 6.500-6.700 12.600" fill="none" stroke="#fff" strokeOpacity=".22" strokeWidth="1.600" strokeLinecap="round" />
      <rect x="2.500" y="17.500" width="26" height="6.500" rx="3.250" fill="#fff" />
      <circle cx="29" cy="15" r="3" fill="#fff" />
    </svg>
  );
}
