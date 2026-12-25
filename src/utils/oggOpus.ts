/**
 * The packets of an Ogg file with Opus sound: what WhatsApp and Telegram save voice messages as.
 * Not every web view reads those (Safari's does not before 18.4), so the app takes the file apart
 * itself (RFC 3533, RFC 7845) and gives the packets to a decoder.
 */
export interface OpusSound {
  channels: number;
  preSkip: number;
  streams: number;
  coupled: number;
  mapping: number[];
  packets: Uint8Array[];
}

const text = (b: Uint8Array, at: number, n: number) => String.fromCharCode(...b.subarray(at, at + n));

export const isOgg = (b: Uint8Array): boolean => b.length > 27 && text(b, 0, 4) === 'OggS';

/** Null when it is not Opus (an older Ogg file holds Vorbis). */
export function opusPackets(b: Uint8Array): OpusSound | null {
  const view = new DataView(b.buffer, b.byteOffset, b.byteLength);
  let sound: OpusSound | null = null;
  let stream = 0; // the one with Opus in it; a file may hold others
  let seen = 0; // packets of it so far: the first two are its header and its tags
  let begun: Uint8Array[] = []; // a packet that goes on over the page
  let at = 0;
  while (at + 27 <= b.length) {
    if (text(b, at, 4) !== 'OggS') {
      at += 1; // damaged: look for the next page
      continue;
    }
    const goesOn = (b[at + 5] & 1) === 1;
    const serial = view.getUint32(at + 14, true);
    const count = b[at + 26];
    let from = at + 27 + count;
    if (from > b.length) break;
    if (!sound && text(b, from, 8) === 'OpusHead' && from + 19 <= b.length) {
      const channels = b[from + 9];
      const plain = b[from + 18] === 0;
      if (channels < 1 || (plain && channels > 2)) return null;
      stream = serial;
      sound = {
        channels,
        preSkip: view.getUint16(from + 10, true),
        streams: plain ? 1 : b[from + 19],
        coupled: plain ? channels - 1 : b[from + 20],
        mapping: plain ? (channels === 1 ? [0] : [0, 1]) : [...b.subarray(from + 21, from + 21 + channels)],
        packets: [],
      };
    }
    const ours = sound !== null && serial === stream;
    if (ours && !goesOn) begun = [];
    for (let i = 0; i < count; i++) {
      // A packet is cut into pieces of 255 bytes; a shorter one is its last.
      const n = b[at + 27 + i];
      const piece = b.subarray(from, Math.min(from + n, b.length));
      from += n;
      if (!ours || !sound) continue;
      if (n) begun.push(piece);
      if (n === 255) continue;
      if (++seen > 2 && begun.length) sound.packets.push(begun.length === 1 ? begun[0] : joined(begun));
      begun = [];
    }
    at = from;
  }
  return sound;
}

function joined(parts: Uint8Array[]): Uint8Array {
  const all = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let at = 0;
  for (const p of parts) {
    all.set(p, at);
    at += p.length;
  }
  return all;
}
