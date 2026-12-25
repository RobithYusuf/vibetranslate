import { Inflate, Unzlib } from 'fflate';
import { DocumentError } from './types.ts';

/**
 * Unpacks, but never more than `max` bytes: a tiny file can hold a stream that unpacks to
 * gigabytes. Small portions go in, so that the size is seen before the memory is gone. A damaged
 * end is forgiven, as every PDF reader does: what came before it is given back.
 */
export function inflate(packed: Uint8Array, max: number, zlib = true): Uint8Array {
  const parts: Uint8Array[] = [];
  let size = 0;
  const onData = (part: Uint8Array) => {
    size += part.length;
    if (size > max) throw new DocumentError('doc-too-big', 'unpacked');
    parts.push(part);
  };
  const stream = zlib ? new Unzlib(onData) : new Inflate(onData);
  const step = 16 * 1024;
  try {
    // The unpacker keeps whatever follows the end of the packed part, and copies it with every new
    // portion. Its own state tells when the last block is over; without it this is only slower.
    const { s } = stream as unknown as { s?: { f?: number; l?: unknown } };
    for (let i = 0; (i < packed.length || i === 0) && !(s?.f && !s.l); i += step) stream.push(packed.subarray(i, i + step), i + step >= packed.length);
  } catch (e) {
    if (e instanceof DocumentError) throw e;
    if (size === 0) throw new DocumentError('doc-damaged', 'inflate');
  }
  return join(parts, size);
}

export function join(parts: Uint8Array[], size = parts.reduce((n, p) => n + p.length, 0)): Uint8Array {
  if (parts.length === 1) return parts[0];
  const out = new Uint8Array(size);
  let at = 0;
  for (const p of parts) {
    out.set(p, at);
    at += p.length;
  }
  return out;
}

export const latin1 = (bytes: Uint8Array): string => {
  let out = '';
  for (let i = 0; i < bytes.length; i += 8192) out += String.fromCharCode(...bytes.subarray(i, i + 8192));
  return out;
};

export const fromLatin1 = (text: string): Uint8Array => {
  const out = new Uint8Array(text.length);
  for (let i = 0; i < text.length; i++) out[i] = text.charCodeAt(i);
  return out;
};

/** Text of a file that does not say how it is written: a byte order mark, UTF-8, or Windows. */
export function decodeText(bytes: Uint8Array): string {
  if (bytes[0] === 0xff && bytes[1] === 0xfe) return new TextDecoder('utf-16le').decode(bytes);
  if (bytes[0] === 0xfe && bytes[1] === 0xff) return new TextDecoder('utf-16be').decode(bytes);
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch {
    return new TextDecoder('windows-1252').decode(bytes);
  }
}
