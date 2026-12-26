// Convert a recorded Blob (WebM/Opus from MediaRecorder) into 16 kHz mono PCM16,
// base64-encoded — the input format of the local sherpa-onnx engine (transcribe_local).
// Decoding + resampling happen with WebAudio, so no native codecs are involved.
/** Decode any recorded Blob to 16 kHz mono float samples (WebAudio decode + resample). */
export async function blobToPcm16k(blob: Blob): Promise<Float32Array> {
  const TARGET_RATE = 16000;
  const buf = await blob.arrayBuffer();
  const probe = new AudioContext();
  let decoded: AudioBuffer;
  try {
    decoded = await probe.decodeAudioData(buf);
  } finally {
    void probe.close();
  }
  const frames = Math.max(1, Math.ceil(decoded.duration * TARGET_RATE));
  const off = new OfflineAudioContext(1, frames, TARGET_RATE);
  const src = off.createBufferSource();
  src.buffer = decoded;
  src.connect(off.destination);
  src.start();
  const rendered = await off.startRendering();
  return rendered.getChannelData(0);
}

export async function blobToPcm16kBase64(blob: Blob): Promise<string> {
  return pcm16Base64(toPcm16(await blobToPcm16k(blob)));
}

export function toPcm16(samples: Float32Array): Int16Array {
  const i16 = new Int16Array(samples.length);
  for (let i = 0; i < samples.length; i++) {
    const s = Math.max(-1, Math.min(1, samples[i]));
    i16[i] = s < 0 ? s * 32768 : s * 32767;
  }
  return i16;
}

export function pcm16Base64(pcm: Int16Array): string {
  const bytes = new Uint8Array(pcm.buffer, pcm.byteOffset, pcm.byteLength);
  let bin = '';
  const CHUNK = 0x8000; // keep String.fromCharCode within arg limits
  for (let i = 0; i < bytes.length; i += CHUNK) {
    bin += String.fromCharCode(...bytes.subarray(i, i + CHUNK));
  }
  return btoa(bin);
}

/** 16-bit PCM mono WAV. Every Whisper endpoint (Groq, OpenAI, the local engine) reads it. */
export const encodeWav16 = (samples: Float32Array, sampleRate = 16000): Blob => wavOf(toPcm16(samples), sampleRate);

export function wavOf(pcm: Int16Array, sampleRate = 16000): Blob {
  const buf = new ArrayBuffer(44 + pcm.length * 2);
  const v = new DataView(buf);
  const str = (o: number, t: string) => { for (let i = 0; i < t.length; i++) v.setUint8(o + i, t.charCodeAt(i)); };
  str(0, 'RIFF'); v.setUint32(4, 36 + pcm.length * 2, true); str(8, 'WAVE');
  str(12, 'fmt '); v.setUint32(16, 16, true); v.setUint16(20, 1, true); v.setUint16(22, 1, true);
  v.setUint32(24, sampleRate, true); v.setUint32(28, sampleRate * 2, true); v.setUint16(32, 2, true); v.setUint16(34, 16, true);
  str(36, 'data'); v.setUint32(40, pcm.length * 2, true);
  for (let i = 0; i < pcm.length; i++) v.setInt16(44 + i * 2, pcm[i], true);
  return new Blob([buf], { type: 'audio/wav' });
}
