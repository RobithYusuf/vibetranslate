/** What every part of the document engine shares: the interface, the limits and the errors. */

export interface DocumentFile {
  name: string;
  bytes: Uint8Array;
}

export type DocumentKind = 'pdf' | 'docx' | 'html' | 'markdown' | 'subtitles' | 'text';

export interface TranslateOptions {
  /** Language codes of the app ('en', 'id', …); `from` may be 'auto'. */
  from: string;
  to: string;
  /**
   * Has to answer with as many texts as it got, in the same order. The texts are small pieces of
   * HTML: `&amp; &lt; &gt;` are escaped and the only tags are `<b>`, `<i>` and `<span id="1">`,
   * never one inside another. They have to come back around the same words. When a tag is lost,
   * the engine notices and repairs what it can. See `markup` for a translator that cannot do this.
   */
  translate: (texts: string[]) => Promise<string[]>;
  /** Only the relation of the two numbers means something (they are not pages or characters). */
  onProgress?: (done: number, total: number) => void;
  signal?: AbortSignal;
  /** 'none': the texts are plain (no tags, nothing escaped); bold words in a sentence are lost. */
  markup?: 'html' | 'none';
  /** The longest single text, and the most of one call of `translate`, in characters. */
  maxTextChars?: number;
  maxBatchChars?: number;
  maxBatchTexts?: number;
  /** Where the letters for the new PDF text come from; the app's own files when left out. */
  fonts?: FontLoader;
  /** For a PDF that needs one to be opened. */
  password?: string;
}

/** Gives the bytes of a font file by its name (see pdf/fontFiles.ts); null when there is none. */
export type FontLoader = (file: string) => Promise<Uint8Array | null>;

export interface TranslatedDocument {
  name: string;
  bytes: Uint8Array;
  mime: string;
  /** Short codes, each at most once: see WARNINGS. */
  warnings: string[];
}

export interface DocumentInfo {
  kind: DocumentKind;
  pages: number;
  /** Characters that can be translated. For a long PDF worked out from its first pages. */
  characters: number;
  /** False for a scan: there are only pictures of text. */
  textFound: boolean;
  /** About the first 2000 characters of the running text, to tell the language; '' for a scan. */
  sample: string;
}

/** Codes of `warnings`. The page that shows them has the words. */
export const WARNINGS = {
  /** Some text got much smaller than it was, because the translation is longer. */
  small: 'text-small',
  /** Some text could not be read (its font says nothing about its letters) and stayed as it was. */
  unreadable: 'text-unreadable',
  /** Some pages are scans: pictures of text stay as they are. */
  scan: 'pages-scanned',
  /** Some letters are in none of the fonts we have. */
  letters: 'letters-missing',
  /** Some sentences came back empty or damaged and stayed as they were. */
  kept: 'text-kept',
  /** The text of form fields, notes and buttons stays as it was. */
  form: 'form-kept',
} as const;

export type DocumentErrorCode =
  | 'doc-type' // not a kind of file we can read
  | 'doc-too-big' // over one of the limits below
  | 'doc-damaged'
  | 'doc-password' // needs a password to be opened
  | 'doc-no-text' // nothing to translate: empty, or a scan
  | 'doc-font' // the font for this language could not be loaded
  | 'doc-translate' // the translator failed or gave a wrong number of texts
  | 'doc-cancelled';

export class DocumentError extends Error {
  readonly code: DocumentErrorCode;
  constructor(code: DocumentErrorCode, detail = '') {
    super(detail ? `${code}: ${detail}` : code);
    this.name = 'DocumentError';
    this.code = code;
  }
}

const MB = 1024 * 1024;
export const LIMITS = {
  /** The file itself. */
  fileBytes: 100 * MB,
  textFileBytes: 20 * MB,
  pages: 2000,
  /** One unpacked part (a page's drawing commands, one XML of a DOCX). */
  partBytes: 64 * MB,
  /** Everything a zip holds, unpacked, and how many files. */
  zipBytes: 400 * MB,
  zipFiles: 10_000,
  /** Forms inside forms inside a page. */
  nesting: 12,
} as const;

export const SAMPLE_CHARS = 2000;
export const MAX_TEXT_CHARS = 1800;
export const MAX_BATCH_CHARS = 4500;
export const MAX_BATCH_TEXTS = 40;

export function checkCancelled(signal?: AbortSignal): void {
  if (signal?.aborted) throw new DocumentError('doc-cancelled');
}

/** Lets the window draw and react between two pieces of work. */
export const breathe = (): Promise<void> => new Promise((r) => setTimeout(r, 0));

export const isRtl = (language: string): boolean => /^(ar|fa|he|ur)\b/.test(language);
export const isCjk = (language: string): boolean => /^(zh|ja|ko)\b/.test(language);
/** Chinese and Japanese are written without spaces between words; Korean has them. */
export const joinsWithoutSpace = (language: string): boolean => /^(zh|ja)\b/.test(language);

export const CJK_CHAR = /[\u2e80-\u2fdf\u3005-\u30ff\u3400-\u9fff\uf900-\ufaff\uff01-\uff60\u{20000}-\u{3ffff}]/u;
const LETTER = /\p{L}/u;

/** Is there anything to translate: at least one word, not only numbers, signs or an address. */
export function worthTranslating(text: string): boolean {
  if (!LETTER.test(text)) return false;
  if (CJK_CHAR.test(text) || /[\uac00-\ud7af]/.test(text)) return true;
  const words = text
    .split(/\s+/)
    .filter((w) => !/^(https?:|www\.|mailto:|doi:)|^\S+@\S+\.\S+$|^[\w-]+(\.[\w-]+)+(\/\S*)?[.,;]?$/i.test(w));
  return words.some((w) => /\p{L}{2,}/u.test(w) && !/\d.*\p{Lu}|\p{Lu}.*\d/u.test(w));
}
