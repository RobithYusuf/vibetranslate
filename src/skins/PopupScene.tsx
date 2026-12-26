import SkinScene from './SkinScene';
import type { Skin } from './skins';
import { useSkin } from './useSkin';

/** With a theme a popup is a window into its picture, and that is one of the night: light words on it in
 *  both modes. Nothing for the usual one. */
export const night = (skin: Skin) => (skin === 'emerald' ? {} : { 'data-theme': 'dark', 'data-skin': skin });

const FADES = {
  /** The words stand below: the picture is gone before it gets there. */
  words: 'linear-gradient(to bottom, #000 0%, #000 42%, rgb(0 0 0 / 0.16) 78%, rgb(0 0 0 / 0.08) 100%)',
  /** Under the camera housing, which stays black. */
  notch: 'linear-gradient(to bottom, transparent 0%, #000 34%, #000 52%, rgb(0 0 0 / 0.1) 84%)',
  /** Beside the words. */
  side: 'linear-gradient(to left, #000 0%, #000 18%, rgb(0 0 0 / 0.2) 62%, rgb(0 0 0 / 0.12) 100%)',
  bar: 'linear-gradient(#000, #000)',
};

/** The moving picture of the theme behind what a popup shows. */
export default function PopupScene({ fade, sky = false, className = '' }: { fade: keyof typeof FADES; /** A low one: more of the sky, and the bright ground below its edge. */ sky?: boolean; className?: string }) {
  const [skin] = useSkin();
  if (skin === 'emerald') return null;
  return (
    <span aria-hidden="true" className={`pointer-events-none absolute inset-0 block overflow-hidden ${className}`} style={{ maskImage: FADES[fade], WebkitMaskImage: FADES[fade] }}>
      <SkinScene skin={skin} lively className={`w-full ${sky ? 'h-[165%]' : 'h-full'}`} />
    </span>
  );
}
