import { decodeText } from './bytes.ts';
import { Translations, type Segment } from './segments.ts';
import {
  DocumentError, LIMITS, SAMPLE_CHARS, WARNINGS, breathe, checkCancelled,
  type DocumentFile, type DocumentInfo, type DocumentKind, type TranslateOptions, type TranslatedDocument,
} from './types.ts';

/**
 * Translates whole documents and keeps how they look. Everything happens on this computer; only
 * the sentences go to the `translate` that the caller gives. Each format is loaded when a file
 * needs it. Imports here end in ".ts" so that the test script can run the same files with Node.
 */
export { DocumentError, LIMITS, WARNINGS } from './types.ts';
export type { DocumentErrorCode, DocumentFile, DocumentInfo, DocumentKind, FontLoader, TranslateOptions, TranslatedDocument } from './types.ts';

export { EAST_FILES, FONT_FILES, bundledFont } from './pdf/fontFiles.ts';

/** For the file picker. */
export const DOCUMENT_EXTENSIONS = ['pdf', 'docx', 'html', 'htm', 'md', 'markdown', 'srt', 'vtt', 'txt'] as const;

const MIME: Record<DocumentKind, string> = {
  pdf: 'application/pdf',
  docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  html: 'text/html',
  markdown: 'text/markdown',
  subtitles: 'application/x-subrip',
  text: 'text/plain',
};

const starts = (bytes: Uint8Array, sign: number[]): boolean => sign.every((b, i) => bytes[i] === b);

/** By what is in the file; the name only decides between the kinds of text. */
export function documentKind({ name, bytes }: DocumentFile): DocumentKind {
  const head = String.fromCharCode(...bytes.subarray(0, 1024));
  if (head.includes('%PDF-')) return 'pdf';
  if (starts(bytes, [0x50, 0x4b, 3, 4])) return 'docx';
  if (starts(bytes, [0xd0, 0xcf, 0x11, 0xe0])) {
    // Word puts a file with a password into the container of the old .doc.
    const inside = String.fromCharCode(...bytes.subarray(0, 8192)) + String.fromCharCode(...bytes.subarray(-8192));
    throw new DocumentError(inside.includes('E\0n\0c\0r\0y\0p\0t\0e\0d\0P\0a\0c\0k\0a\0g\0e') || /\.docx$/i.test(name) ? 'doc-password' : 'doc-type');
  }
  const ending = /\.([a-z0-9]+)$/i.exec(name)?.[1].toLowerCase() ?? '';
  // Pictures, programs and the like have zeros; text in UTF-16 has them too, but says so.
  const wide = starts(bytes, [0xff, 0xfe]) || starts(bytes, [0xfe, 0xff]);
  if (!wide && bytes.subarray(0, 4096).includes(0)) throw new DocumentError('doc-type');
  if (/^(html?|xhtml)$/.test(ending)) return 'html';
  if (/^(md|markdown|mdown)$/.test(ending)) return 'markdown';
  if (/^(srt|vtt)$/.test(ending)) return 'subtitles';
  if (/^(txt|text|log)$/.test(ending)) return /^\s*<(!doctype html|html)\b/i.test(head) ? 'html' : 'text';
  throw new DocumentError('doc-type', ending);
}

/** Opens a text file into its sentences, and a way to write it again. */
async function openText({ bytes }: DocumentFile, kind: DocumentKind, to: string): Promise<{ segments: Segment[]; translate: (t: Translations, o: TranslateOptions) => Promise<string> }> {
  if (bytes.length > LIMITS.textFileBytes) throw new DocumentError('doc-too-big');
  let source = decodeText(bytes);
  if (kind === 'html') {
    const { Html, htmlCharset } = await import('./html.ts');
    const told = htmlCharset(bytes);
    if (told && !/^utf-?8$/i.test(told) && bytes[0] !== 0xff && bytes[0] !== 0xfe) {
      try {
        source = new TextDecoder(told).decode(bytes);
      } catch {
        // a name nobody knows: what decodeText found
      }
    }
    const html = new Html(source);
    return { segments: html.segments, translate: (t, o) => html.translate(t, o) };
  }
  const parts = kind === 'markdown' ? (await import('./markdown.ts')).readMarkdown(source)
    : kind === 'subtitles' ? (await import('./subtitles.ts')).readSubtitles(source, to)
      : (await import('./plainText.ts')).readText(source, to);
  const segments = parts.flatMap((p) => (typeof p === 'string' ? [] : [p.segment]));
  return {
    segments,
    translate: async (translations, options) => {
      const answers = await translations.run(segments, (share) => options.onProgress?.(share * 100, 100));
      let no = 0;
      return parts.map((p) => (typeof p === 'string' ? p : p.write(answers[no++] ?? p.segment.pieces))).join('');
    },
  };
}

/** What a file is, before anything is translated. A long PDF is only looked at in places. */
export async function inspectDocument(file: DocumentFile, options: { password?: string } = {}): Promise<DocumentInfo> {
  const kind = documentKind(file);
  if (file.bytes.length > LIMITS.fileBytes) throw new DocumentError('doc-too-big');
  if (kind === 'pdf') return (await import('./pdf/translatePdf.ts')).inspectPdf(file, options.password);
  if (kind === 'docx') return (await import('./docx.ts')).inspectDocx(file.bytes);
  const { segments } = await openText(file, kind, 'en');
  const texts = segments.map((s) => s.pieces.map((p) => (p.atom === undefined ? p.text : ' ')).join('').trim());
  const characters = texts.reduce((n, t) => n + t.length, 0);
  let sample = '';
  for (const t of texts) {
    if (sample.length >= SAMPLE_CHARS) break;
    sample += `${t}\n`;
  }
  return { kind, pages: Math.max(1, Math.round(characters / 2500)), characters, textFound: characters > 0, sample: sample.slice(0, SAMPLE_CHARS).trim() };
}

/** Translates a file. Fails with a `DocumentError`, whose `code` the page puts into words. */
export async function translateDocument(file: DocumentFile, options: TranslateOptions): Promise<TranslatedDocument> {
  const kind = documentKind(file);
  if (file.bytes.length > LIMITS.fileBytes) throw new DocumentError('doc-too-big');
  checkCancelled(options.signal);
  const dot = file.name.lastIndexOf('.');
  const name = `${dot > 0 ? file.name.slice(0, dot) : file.name}.${options.to}${dot > 0 ? file.name.slice(dot) : `.${kind}`}`;
  if (kind === 'pdf') return { ...(await (await import('./pdf/translatePdf.ts')).translatePdf(file, options)), name };
  if (kind === 'docx') return { name, mime: MIME.docx, ...(await (await import('./docx.ts')).translateDocx(file.bytes, options)) };
  const text = await openText(file, kind, options.to);
  if (!text.segments.length) throw new DocumentError('doc-no-text', 'empty');
  await breathe();
  const translations = new Translations(options);
  const out = await text.translate(translations, options);
  checkCancelled(options.signal);
  options.onProgress?.(100, 100);
  const mark = file.bytes[0] === 0xef && file.bytes[1] === 0xbb && file.bytes[2] === 0xbf ? '\ufeff' : '';
  return {
    name, mime: /\.vtt$/i.test(file.name) ? 'text/vtt' : MIME[kind], bytes: new TextEncoder().encode(mark + out.replace(/^\ufeff/, '')),
    warnings: translations.kept ? [WARNINGS.kept] : [],
  };
}
