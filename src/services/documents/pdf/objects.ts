import {
  PDFArray, PDFDict, PDFHexString, PDFName, PDFNumber, PDFRawStream, PDFStream, PDFString, decodePDFRawStream,
  type PDFObject,
} from '@cantoo/pdf-lib';
import { inflate } from '../bytes.ts';
import { DocumentError, LIMITS } from '../types.ts';

/** Small, forgiving readers for the objects of a PDF: a wrong type is "not there", never an error. */

const look = (from: PDFDict | PDFArray | undefined, key: string | number): PDFObject | undefined => {
  try {
    if (from instanceof PDFDict) return from.lookup(PDFName.of(String(key)));
    if (from instanceof PDFArray && Number(key) < from.size()) return from.lookup(Number(key));
  } catch {
    // points to nothing
  }
  return undefined;
};

export const num = (from: PDFDict | PDFArray | undefined, key: string | number, otherwise = 0): number => {
  const v = look(from, key);
  return v instanceof PDFNumber && Number.isFinite(v.asNumber()) ? v.asNumber() : otherwise;
};
export const nameOf = (from: PDFDict | PDFArray | undefined, key: string | number): string => {
  const v = look(from, key);
  return v instanceof PDFName ? v.decodeText() : '';
};
export const dictOf = (from: PDFDict | PDFArray | undefined, key: string | number): PDFDict | undefined => {
  const v = look(from, key);
  return v instanceof PDFDict ? v : v instanceof PDFStream ? v.dict : undefined;
};
export const arrayOf = (from: PDFDict | PDFArray | undefined, key: string | number): PDFArray | undefined => {
  const v = look(from, key);
  return v instanceof PDFArray ? v : undefined;
};
export const streamOf = (from: PDFDict | PDFArray | undefined, key: string | number): PDFRawStream | undefined => {
  const v = look(from, key);
  return v instanceof PDFRawStream ? v : undefined;
};
export const textOf = (from: PDFDict | undefined, key: string): string => {
  const v = look(from, key);
  return v instanceof PDFString || v instanceof PDFHexString ? v.decodeText() : '';
};
export const numbers = (array: PDFArray | undefined): number[] =>
  array ? Array.from({ length: array.size() }, (_, i) => num(array, i)) : [];

/** The unpacked bytes of a stream, never more than one part may have. */
export function unpack(stream: PDFRawStream): Uint8Array {
  const filter = look(stream.dict, 'Filter');
  const parms = look(stream.dict, 'DecodeParms');
  const only = filter instanceof PDFArray && filter.size() === 1 ? nameOf(filter, 0) : nameOf(stream.dict, 'Filter');
  if ((only === 'FlateDecode' || only === 'Fl') && !stream.transform && !parms) {
    return inflate(stream.getContents(), LIMITS.partBytes);
  }
  // Older kinds of packing; they grow far less, and are read piece by piece.
  const bytes = decodePDFRawStream(stream).getBytes(LIMITS.partBytes + 1) as Uint8Array;
  if (bytes.length > LIMITS.partBytes) throw new DocumentError('doc-too-big', 'unpacked');
  return bytes;
}
