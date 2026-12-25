/**
 * The letters for the new text. Arimo, Tinos and Cousine are as wide as Arial, Times New Roman and
 * Courier New, which most documents are written in or close to; so a line stays about as long as it
 * was. All under the SIL Open Font License 1.1, from the packages @fontsource/…, folder `files`.
 * They are plain files in `public/`, and each is fetched only when a document needs it.
 */
const FOLDER = 'document-fonts/';

const ALL = ['400-normal', '400-italic', '700-normal', '700-italic'];
const UPRIGHT = ['400-normal', '700-normal'];
/** Slanted letters of rarer alphabets are made from the upright ones. */
const FILES: [name: string, styles: string[]][] = [
  ['arimo-latin', ALL], ['tinos-latin', ALL], ['cousine-latin', ALL],
  ['arimo-latin-ext', UPRIGHT], ['tinos-latin-ext', UPRIGHT],
  ['arimo-cyrillic', ALL], ['tinos-cyrillic', ALL], ['cousine-cyrillic', UPRIGHT],
  ['arimo-greek', UPRIGHT], ['tinos-greek', UPRIGHT],
  ['noto-naskh-arabic-arabic', UPRIGHT],
];
/** Everything that has to be in the folder. */
export const FONT_FILES: string[] = FILES.flatMap(([name, styles]) => styles.map((s) => `${name}-${s}.woff`));

/**
 * Chinese, Japanese and Korean are too large for the app (6 to 11 MB each) and are fetched once,
 * when somebody translates into one of them. These are the names that `fonts` is asked for.
 */
export const EAST_FILES: Record<string, string> = { zh: 'noto-sans-sc-regular.ttf', ja: 'noto-sans-jp-regular.ttf', ko: 'noto-sans-kr-regular.ttf' };

/** Null for a file that is not in the app. */
export async function bundledFont(file: string): Promise<Uint8Array | null> {
  if (!FONT_FILES.includes(file)) return null;
  const answer = await fetch(`${import.meta.env.BASE_URL}${FOLDER}${file}`);
  const bytes = new Uint8Array(await answer.arrayBuffer());
  // A missing file is answered with the page of the app, not with an error.
  return answer.ok && bytes[0] === 0x77 && bytes[1] === 0x4f && bytes[2] === 0x46 && bytes[3] === 0x46 ? bytes : null;
}
