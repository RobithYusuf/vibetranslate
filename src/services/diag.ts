import { invoke } from '@tauri-apps/api/core';

/**
 * Record one diagnostics event (see src-tauri/src/diag.rs).
 *
 * Rules for callers: short facts only (engine, duration, status, reason, counts). Never pass
 * dictated or translated text, clipboard contents, API keys or window titles; the Rust side
 * redacts key- and e-mail-shaped tokens as a backstop, not as permission. Fire-and-forget: a
 * failing log must never break the flow it describes.
 */
export function diag(area: string, msg: string): void {
  void invoke('diag_log', { area, msg }).catch(() => { /* logging is best-effort */ });
}

/** The report users copy or send: system header + recent events. */
export async function diagReport(header: string): Promise<string> {
  return await invoke<string>('diag_report', { header });
}

export async function diagClear(): Promise<void> {
  await invoke('diag_clear');
}

export async function diagOpenFolder(): Promise<void> {
  await invoke('diag_open_folder');
}

/** Coarse error class for logs: status codes and known failure kinds, not raw server text. */
export function errorKind(msg: string): string {
  const m = msg.toLowerCase();
  const code = msg.match(/\b(4\d\d|5\d\d)\b/)?.[1];
  if (/abort|cancel/.test(m)) return 'cancelled';
  if (/timed? ?out|timeout/.test(m)) return 'timeout';
  if (/no speech/.test(m)) return 'no-speech';
  if (/permission|denied|not allowed/.test(m)) return 'permission';
  if (/daily free quota/.test(m)) return 'daily-quota';
  // The allowance all users share. Its message also speaks of an API key, and was logged as a bad one.
  if (/used up for today/.test(m)) return 'server-used-up';
  if (/quota|rate limit|too many|429/.test(m)) return 'rate-limit';
  // Before 'auth': "server unavailable … or use your own API key" was logged as a bad key.
  if (/network|fetch|unreachable|server unavailable|load failed|could not reach/.test(m)) return 'network';
  if (/api key|401|unauthor/.test(m)) return 'auth';
  if (code) return `http-${code}`;
  return msg.slice(0, 80);
}

/**
 * Dictated text, for accuracy testing only. Written to a separate local file and only while
 * `transcripts-debug.on` exists in the log folder (see src-tauri/src/diag.rs); a no-op otherwise.
 * Never use diag() for text: that log is the one users send.
 */
export function transcriptDebug(stage: string, text: string): void {
  void invoke('transcript_debug', { stage, text }).catch(() => { /* testing aid only */ });
}

/** Save the recording (original and, when trimmed, the trimmed copy) under the same opt-in. */
export async function transcriptDebugAudio(name: string, blob: Blob): Promise<void> {
  try {
    if (!(await invoke<boolean>('transcript_debug_enabled'))) return;
    const bytes = new Uint8Array(await blob.arrayBuffer());
    let bin = '';
    for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
    const ext = blob.type.includes('wav') ? 'wav' : blob.type.includes('flac') ? 'flac' : blob.type.includes('mp4') ? 'm4a' : blob.type.includes('ogg') ? 'ogg' : 'webm';
    await invoke('transcript_debug_audio', { name, ext, dataB64: btoa(bin) });
  } catch { /* testing aid only */ }
}
