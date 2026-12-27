/** What the overlay can look like: styles, the way words come in, letters and colours. Each style has its own
 *  file in ./styles. Moved here from VibeCaption. */
/** What the user reads it as, in both languages of the app. */
export type Label = { id: string; en: string };

export type Colors = {
  /** The letters. */
  text: string;
  /** The newest word, and what stands out. */
  accent: string;
  /** Edge, shadow or glow; also the letters on the accent. */
  stroke: string;
  /** The box, ribbon, sticker or bubble. */
  box: string;
};

export const ANIMATIONS = [
  { id: 'pop', label: { id: 'Pop memantul', en: 'Pop' } },
  { id: 'rise', label: { id: 'Naik dari bawah', en: 'Rise' } },
  { id: 'unblur', label: { id: 'Muncul dari blur', en: 'Out of a blur' } },
  { id: 'drop', label: { id: 'Jatuh memantul', en: 'Drop' } },
  { id: 'slam', label: { id: 'Hentak', en: 'Slam' } },
  { id: 'jelly', label: { id: 'Kenyal', en: 'Jelly' } },
  { id: 'flip', label: { id: 'Balik 3D', en: '3D flip' } },
  { id: 'swing', label: { id: 'Ayun', en: 'Swing' } },
  { id: 'slide', label: { id: 'Geser dari kiri', en: 'Slide in' } },
  { id: 'wipe', label: { id: 'Sapuan', en: 'Wipe' } },
  { id: 'glitch', label: { id: 'Glitch', en: 'Glitch' } },
  { id: 'none', label: { id: 'Tanpa animasi', en: 'None' } },
] as const;

export type AnimationId = (typeof ANIMATIONS)[number]['id'];

// `scale`: one letter is narrow, another wide; with it they look equally large.
// `weight`: heavy, to be read on a moving picture.
export const FONTS = [
  { id: 'archivo', label: 'Archivo Black', family: "'Archivo Black', 'Arial Black', sans-serif", scale: 1, weight: 400 },
  { id: 'jakarta', label: 'Plus Jakarta Sans', family: "'Plus Jakarta Sans Variable', system-ui, sans-serif", scale: 1.04, weight: 800 },
  { id: 'montserrat', label: 'Montserrat', family: "'Montserrat Variable', sans-serif", scale: 1, weight: 800 },
  { id: 'anton', label: 'Anton', family: "'Anton', Impact, sans-serif", scale: 1.12, weight: 400 },
  { id: 'bebas', label: 'Bebas Neue', family: "'Bebas Neue', Impact, sans-serif", scale: 1.3, weight: 400 },
  { id: 'bangers', label: 'Bangers', family: "'Bangers', 'Comic Sans MS', cursive", scale: 1.18, weight: 400 },
  { id: 'lilita', label: 'Lilita One', family: "'Lilita One', sans-serif", scale: 1.06, weight: 400 },
  { id: 'baloo', label: 'Baloo 2', family: "'Baloo 2 Variable', sans-serif", scale: 1.08, weight: 800 },
  { id: 'righteous', label: 'Righteous', family: "'Righteous', sans-serif", scale: 1.06, weight: 400 },
  { id: 'marker', label: 'Permanent Marker', family: "'Permanent Marker', cursive", scale: 1, weight: 400 },
  { id: 'playfair', label: 'Playfair Display', family: "'Playfair Display Variable', Georgia, serif", scale: 1.08, weight: 700 },
  { id: 'pixel', label: 'Press Start 2P', family: "'Press Start 2P', monospace", scale: 0.62, weight: 400 },
] as const;

export type FontId = (typeof FONTS)[number]['id'];

type StyleDef = {
  id: string;
  label: Label;
  font: FontId;
  colors: Colors;
  /** How dense the box is, 0 to 1. */
  boxAlpha: number;
};

export const STYLES = [
  {
    id: 'tegas',
    label: { id: 'Tegas', en: 'Bold' },
    font: 'archivo',
    colors: { text: '#FFFFFF', accent: '#FFD84D', stroke: '#0B0B0B', box: '#0B0B0B' },
    boxAlpha: 0.7,
  },
  {
    id: 'bersih',
    label: { id: 'Bersih', en: 'Clean' },
    font: 'jakarta',
    colors: { text: '#FFFFFF', accent: '#FFE27A', stroke: '#000000', box: '#000000' },
    boxAlpha: 0.6,
  },
  {
    id: 'kotak',
    label: { id: 'Kotak Gelap', en: 'Dark box' },
    font: 'jakarta',
    colors: { text: '#FFFFFF', accent: '#FFD84D', stroke: '#000000', box: '#0E1116' },
    boxAlpha: 0.74,
  },
  {
    id: 'sorot',
    label: { id: 'Sorot Kata', en: 'Marked word' },
    font: 'montserrat',
    colors: { text: '#FFFFFF', accent: '#3BE38A', stroke: '#0B0B0B', box: '#0B0B0B' },
    boxAlpha: 1,
  },
  {
    id: 'stiker',
    label: { id: 'Stiker', en: 'Sticker' },
    font: 'lilita',
    colors: { text: '#1A1A1A', accent: '#FFD84D', stroke: '#1A1A1A', box: '#FFFFFF' },
    boxAlpha: 1,
  },
  {
    id: 'komik',
    label: { id: 'Komik', en: 'Comic' },
    font: 'bangers',
    colors: { text: '#FFE14D', accent: '#FF5A36', stroke: '#111111', box: '#111111' },
    boxAlpha: 1,
  },
  {
    id: 'spidol',
    label: { id: 'Spidol', en: 'Marker' },
    font: 'marker',
    colors: { text: '#161616', accent: '#FF8FB8', stroke: '#161616', box: '#FFE94D' },
    boxAlpha: 0.95,
  },
  {
    id: 'kaca',
    label: { id: 'Kaca', en: 'Glass' },
    font: 'jakarta',
    colors: { text: '#FFFFFF', accent: '#A5F3FC', stroke: '#0F172A', box: '#1E293B' },
    boxAlpha: 0.42,
  },
  {
    id: 'garis',
    label: { id: 'Garis Tepi', en: 'Outline' },
    font: 'archivo',
    colors: { text: '#FFFFFF', accent: '#FFD84D', stroke: '#000000', box: '#000000' },
    boxAlpha: 1,
  },
  {
    id: 'neon',
    label: { id: 'Neon', en: 'Neon' },
    font: 'righteous',
    colors: { text: '#F2FEFF', accent: '#FF3DD8', stroke: '#00D9FF', box: '#05060F' },
    boxAlpha: 1,
  },
  {
    id: 'berita',
    label: { id: 'Pita Berita', en: 'News ribbon' },
    font: 'bebas',
    colors: { text: '#FFFFFF', accent: '#FFC20E', stroke: '#000000', box: '#C8102E' },
    boxAlpha: 1,
  },
  {
    id: 'gelembung',
    label: { id: 'Gelembung', en: 'Bubble' },
    font: 'baloo',
    colors: { text: '#1F2937', accent: '#2563EB', stroke: '#111827', box: '#FFFFFF' },
    boxAlpha: 0.97,
  },
  {
    id: 'gradasi',
    label: { id: 'Gradasi', en: 'Gradient' },
    font: 'montserrat',
    colors: { text: '#FFF27A', accent: '#FF4E8A', stroke: '#2A0A3D', box: '#2A0A3D' },
    boxAlpha: 1,
  },
  {
    id: 'elegan',
    label: { id: 'Elegan', en: 'Elegant' },
    font: 'playfair',
    colors: { text: '#FFFFFF', accent: '#F5D48A', stroke: '#000000', box: '#000000' },
    boxAlpha: 0.5,
  },
] as const satisfies readonly StyleDef[];

export type StyleId = (typeof STYLES)[number]['id'];

export const PALETTES = [
  { id: 'klasik', label: { id: 'Klasik', en: 'Classic' }, colors: { text: '#FFFFFF', accent: '#FFD84D', stroke: '#0B0B0B', box: '#0B0B0B' } },
  { id: 'merah-putih', label: { id: 'Merah Putih', en: 'Red and white' }, colors: { text: '#FFFFFF', accent: '#FF4D4D', stroke: '#4A0808', box: '#B3121F' } },
  { id: 'malam', label: { id: 'Malam', en: 'Night' }, colors: { text: '#F1F5FF', accent: '#7DD3FC', stroke: '#0B1530', box: '#0F1B3D' } },
  { id: 'senja', label: { id: 'Senja', en: 'Dusk' }, colors: { text: '#FFF3E4', accent: '#FF9A3D', stroke: '#3A1405', box: '#4A1A08' } },
  { id: 'permen', label: { id: 'Permen', en: 'Candy' }, colors: { text: '#FFFFFF', accent: '#FF5FB0', stroke: '#3D0A2C', box: '#5B1043' } },
  { id: 'hutan', label: { id: 'Hutan', en: 'Forest' }, colors: { text: '#F0FFF4', accent: '#4ADE80', stroke: '#06281A', box: '#0B3B26' } },
  { id: 'laut', label: { id: 'Laut', en: 'Sea' }, colors: { text: '#FFFFFF', accent: '#22D3EE', stroke: '#062A3D', box: '#0C4A6E' } },
  { id: 'emas', label: { id: 'Emas', en: 'Gold' }, colors: { text: '#FFF8E1', accent: '#F5B700', stroke: '#1F1600', box: '#2B1F00' } },
  { id: 'lavender', label: { id: 'Lavender', en: 'Lavender' }, colors: { text: '#FFFFFF', accent: '#C4B5FD', stroke: '#1E1038', box: '#2E1A57' } },
  { id: 'cyber', label: { id: 'Cyber', en: 'Cyber' }, colors: { text: '#E6FFFF', accent: '#FF2BD6', stroke: '#00E5FF', box: '#090A1A' } },
  { id: 'kertas', label: { id: 'Kertas', en: 'Paper' }, colors: { text: '#151515', accent: '#E11D48', stroke: '#FFFFFF', box: '#FFFFFF' } },
  { id: 'mono', label: { id: 'Monokrom', en: 'Monochrome' }, colors: { text: '#FFFFFF', accent: '#BDBDBD', stroke: '#000000', box: '#000000' } },
] as const satisfies readonly { id: string; label: Label; colors: Colors }[];

export type PaletteId = (typeof PALETTES)[number]['id'];

export type Align = 'left' | 'center' | 'right';
/** free: where the user put it, see Look.at. */
export type Position = 'top' | 'middle' | 'bottom' | 'free';

/** 'auto': the one of the style. */
export type FontChoice = FontId | 'auto';
/** 'auto': those of the style. */
export type PaletteChoice = PaletteId | 'auto';

const has = <T extends { id: string }>(list: readonly T[], value: unknown): value is T['id'] =>
  list.some((item) => item.id === value);

export const isAnimationId = (v: unknown): v is AnimationId => has(ANIMATIONS, v);
export const isStyleId = (v: unknown): v is StyleId => has(STYLES, v);
export const isFontId = (v: unknown): v is FontId => has(FONTS, v);
export const isPaletteId = (v: unknown): v is PaletteId => has(PALETTES, v);

export function getStyle(id: StyleId) {
  return STYLES.find((s) => s.id === id) ?? STYLES[0];
}

export function getFont(id: FontId) {
  return FONTS.find((f) => f.id === id) ?? FONTS[0];
}

export function getPalette(id: PaletteId) {
  return PALETTES.find((p) => p.id === id) ?? PALETTES[0];
}
