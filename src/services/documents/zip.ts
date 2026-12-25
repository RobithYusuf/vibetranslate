import { deflateSync } from 'fflate';
import { fromLatin1, inflate, join, latin1 } from './bytes.ts';
import { DocumentError, LIMITS } from './types.ts';

interface Entry {
  name: string;
  nameBytes: Uint8Array;
  method: number;
  flags: number;
  time: number;
  crc: number;
  size: number;
  packed: Uint8Array;
}

/**
 * The files of a zip (a DOCX is one). Only what is asked for is unpacked, with a limit; everything
 * else is copied as it is, still packed, so pictures cost nothing and nothing in them can hurt.
 */
export class Zip {
  private readonly entries: Entry[] = [];

  constructor(bytes: Uint8Array) {
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.length);
    let end = bytes.length - 22;
    const last = Math.max(0, end - 65535);
    while (end >= last && view.getUint32(end, true) !== 0x06054b50) end--;
    if (end < last || end < 0) throw new DocumentError('doc-damaged', 'zip');
    const count = view.getUint16(end + 10, true);
    let at = view.getUint32(end + 16, true);
    if (count === 0xffff || count > LIMITS.zipFiles) throw new DocumentError('doc-too-big', 'files');
    let total = 0;
    try {
      for (let i = 0; i < count; i++) {
        if (view.getUint32(at, true) !== 0x02014b50) throw new RangeError('entry');
        const [flags, method] = [view.getUint16(at + 8, true), view.getUint16(at + 10, true)];
        const [packedSize, size] = [view.getUint32(at + 20, true), view.getUint32(at + 24, true)];
        const nameLength = view.getUint16(at + 28, true);
        const start = view.getUint32(at + 42, true);
        if (view.getUint32(start, true) !== 0x04034b50) throw new RangeError('file');
        const from = start + 30 + view.getUint16(start + 26, true) + view.getUint16(start + 28, true);
        if (from + packedSize > bytes.length) throw new RangeError('size');
        total += size;
        if (total > LIMITS.zipBytes) throw new DocumentError('doc-too-big', 'unpacked');
        if (flags & 1) throw new DocumentError('doc-password');
        const nameBytes = bytes.slice(at + 46, at + 46 + nameLength);
        this.entries.push({
          name: flags & 0x800 ? new TextDecoder().decode(nameBytes) : latin1(nameBytes), nameBytes, method, flags: flags & 0x800,
          time: view.getUint32(at + 12, true), crc: view.getUint32(at + 16, true), size, packed: bytes.subarray(from, from + packedSize),
        });
        at += 46 + nameLength + view.getUint16(at + 30, true) + view.getUint16(at + 32, true);
      }
    } catch (e) {
      if (e instanceof DocumentError) throw e;
      throw new DocumentError('doc-damaged', 'zip');
    }
  }

  get names(): string[] {
    return this.entries.map((e) => e.name);
  }

  read(name: string): string | null {
    const e = this.entries.find((x) => x.name === name);
    if (!e) return null;
    if (e.method !== 0 && e.method !== 8) throw new DocumentError('doc-damaged', 'method');
    // The size that the zip tells may be a lie: the limit is on what really comes out.
    const data = e.method === 0 ? e.packed : inflate(e.packed, LIMITS.partBytes, false);
    if (data.length > LIMITS.partBytes) throw new DocumentError('doc-too-big', 'part');
    if (data[0] === 0xff && data[1] === 0xfe) return new TextDecoder('utf-16le').decode(data);
    if (data[0] === 0xfe && data[1] === 0xff) return new TextDecoder('utf-16be').decode(data);
    return new TextDecoder().decode(data);
  }

  write(name: string, text: string): void {
    const e = this.entries.find((x) => x.name === name);
    if (!e) return;
    const data = new TextEncoder().encode(text);
    Object.assign(e, { method: 8, crc: crc32(data), size: data.length, packed: deflateSync(data) });
  }

  save(): Uint8Array {
    const parts: Uint8Array[] = [];
    const list: Uint8Array[] = [];
    let at = 0;
    for (const e of this.entries) {
      const shared = [u16(20), u16(e.flags), u16(e.method), u32(e.time), u32(e.crc), u32(e.packed.length), u32(e.size), u16(e.nameBytes.length), u16(0)].join('');
      const head = fromLatin1(`PK\u0003\u0004${shared}`);
      parts.push(head, e.nameBytes, e.packed);
      list.push(fromLatin1(`PK\u0001\u0002${u16(20)}${shared}${u16(0)}${u16(0)}${u16(0)}${u32(0)}${u32(at)}`), e.nameBytes);
      at += head.length + e.nameBytes.length + e.packed.length;
    }
    const size = list.reduce((n, p) => n + p.length, 0);
    const count = u16(this.entries.length);
    return join([...parts, ...list, fromLatin1(`PK\u0005\u0006${u16(0)}${u16(0)}${count}${count}${u32(size)}${u32(at)}${u16(0)}`)]);
  }
}

const u16 = (n: number): string => String.fromCharCode(n & 255, (n >> 8) & 255);
const u32 = (n: number): string => u16(n & 0xffff) + u16(n >>> 16);

let table: Uint32Array | null = null;
function crc32(data: Uint8Array): number {
  if (!table) {
    table = new Uint32Array(256);
    for (let i = 0; i < 256; i++) {
      let c = i;
      for (let k = 0; k < 8; k++) c = c & 1 ? (c >>> 1) ^ 0xedb88320 : c >>> 1;
      table[i] = c >>> 0;
    }
  }
  let c = 0xffffffff;
  for (const b of data) c = (c >>> 8) ^ table[(c ^ b) & 255];
  return (c ^ 0xffffffff) >>> 0;
}
