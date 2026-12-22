// Speech-to-Text via a Whisper-compatible /audio/transcriptions endpoint.
// Reuses the user's existing per-provider API keys (Groq preferred, then OpenAI).

import { AIProvider } from '@/types';
import { getDeviceId } from '@/utils/deviceId';
import { STT_PROVIDERS } from '@/utils/constants';
import APP_CONFIG from '@/config';
import { diag } from '@/services/diag';

interface TranscribeOptions {
  blob: Blob;
  provider: AIProvider;
  apiKeys: Record<AIProvider, string | null>;
  preferProvider?: string; // 'groq' | 'openai' from the Settings engine picker ('auto' = old behavior)
  // Optional ISO-639-1 hint (e.g. 'id', 'en'). Omit or 'auto' = let Whisper detect.
  language?: string;
  // When auto-detecting (language omitted/'auto') and Whisper returns a wrong (non-Latin)
  // script, retry once forcing this language. Ignored when `language` is set explicitly.
  fallbackLanguage?: string;
  // Whisper context/vocabulary hint — biases recognition toward these words/phrases
  // (e.g. "typo, hapus, commit, deploy"). Fixes similar-sounding short words.
  prompt?: string;
  signal?: AbortSignal;
  // What the on-device live model heard for the same recording, when there is one. An
  // independent second opinion: a closing "terima kasih" that Whisper adds but the live model
  // never heard is Whisper's hallucination, not the user's words.
  witness?: string;
}

// What one transcription call returns: the text, and the language Whisper detected (ISO code
// when known). The language is what lets an auto-detect run be checked at all.
interface SttResult { text: string; language?: string }

// Whisper auto-detect mis-transcribes short/noisy audio specifically into CJK scripts
// (Chinese / Japanese kana / Korean hangul) — that's the hallucination we guard against.
// Flag a transcript that is MOSTLY CJK so a Latin-script speaker's clip can be retried with a
// forced language. Deliberately scoped to CJK only: "any non-Latin" would WRONGLY discard a
// correct Russian/Arabic/Greek/etc. transcript when the source is left on auto-detect.
const CJK_RE = /[぀-ヿ㐀-䶿一-鿿豈-﫿가-힯ｦ-ﾟ]/g;
function looksWrongScript(text: string): boolean {
  // Keep only letters (drop spaces, digits, punctuation, symbols, emoji).
  const letters = text.replace(/[\s\d\p{P}\p{S}]/gu, '');
  if (letters.length < 2) return false;
  const cjk = (letters.match(CJK_RE) || []).length;
  return cjk / letters.length > 0.5; // majority CJK/kana/hangul -> mis-detection
}

// Whisper reports the detected language as a name ("indonesian", "English") or, from some
// providers, as a code. Normalise to ISO-639-1 for the few that matter here; anything else
// is returned lowercased, which is enough to tell it is NOT one of the expected ones.
const LANG_NAMES: Record<string, string> = {
  english: 'en', indonesian: 'id', malay: 'ms', javanese: 'jw', sundanese: 'su',
  tagalog: 'tl', estonian: 'et', finnish: 'fi', hungarian: 'hu', welsh: 'cy', maori: 'mi',
  hawaiian: 'haw', nynorsk: 'nn', norwegian: 'no', afrikaans: 'af', swahili: 'sw', latin: 'la',
};
export function normalizeLang(l?: string): string | undefined {
  if (!l) return undefined;
  const n = l.trim().toLowerCase();
  if (!n) return undefined;
  return LANG_NAMES[n] ?? n;
}

// Whisper's guess on short or noisy Indonesian clips wanders off to languages that merely
// SOUND alike and returns confident gibberish in them. Only those guesses are worth a second
// pass as Indonesian. Any other language is believed: someone speaking Spanish or German with
// "From: Auto" must get Spanish or German back, not a transcript forced into Indonesian (which
// is what treating every non-English, non-Indonesian guess as wrong used to do).
const SOUNDS_LIKE_INDONESIAN = new Set(['ms', 'jw', 'jv', 'su', 'tl', 'et', 'fi', 'hu', 'cy', 'mi', 'haw', 'nn', 'no', 'af', 'sw', 'la']);
function looksWrongLanguage(detected: string | undefined, fallback: string): boolean {
  if (!detected) return false; // provider did not say: nothing to judge by
  if (detected === 'en' || detected === fallback) return false;
  return fallback === 'id' ? SOUNDS_LIKE_INDONESIAN.has(detected) : false;
}

// Pick the first STT provider the user actually has a key for.
function pickProvider(apiKeys: Record<AIProvider, string | null>, prefer?: string) {
  // Explicit engine choice from Settings ('groq' | 'openai') wins when its key exists.
  if (prefer === 'groq' || prefer === 'openai') {
    const cfg = STT_PROVIDERS.find((c) => c.provider === prefer);
    const key = apiKeys[prefer as AIProvider];
    if (cfg && key && key.trim()) return { cfg, key: key.trim() };
    return null; // chosen engine has no key -> caller falls back to the server
  }
  for (const cfg of STT_PROVIDERS) {
    const key = apiKeys[cfg.provider];
    if (key && key.trim()) {
      return { cfg, key: key.trim() };
    }
  }
  return null;
}

function fileExtensionFor(mime: string): string {
  if (mime.includes('webm')) return 'webm';
  if (mime.includes('ogg')) return 'ogg';
  if (mime.includes('mp4') || mime.includes('m4a')) return 'mp4';
  if (mime.includes('wav')) return 'wav';
  if (mime.includes('flac')) return 'flac';
  if (mime.includes('mpeg') || mime.includes('mp3')) return 'mp3';
  return 'webm';
}

// Send the same request again on a FRESH connection when the first is slow, and take whichever
// answers first. Measured from a real user's Mac (2026-09-27): the server answers an 18s clip
// in ~0.6s, yet 2-3 in 10 requests took 5-22s, and static pages on the same network showed the
// same stalls, so it is a connection that hangs (slow TLS, lost packets), not the server. A
// second connection rarely stalls at the same moment. `make` builds a new request each time
// (a body is single-use); an early network failure retries at once instead of waiting.
async function hedgedFetch(
  make: (signal: AbortSignal) => Promise<Response>,
  hedgeAfterMs: number,
  outer?: AbortSignal,
): Promise<Response> {
  return new Promise<Response>((resolve, reject) => {
    const ctrls: AbortController[] = [];
    let settled = false;
    let running = 0;
    let hedged = false;
    let lastErr: unknown = null;
    const finish = (winner: AbortController | null, fn: () => void) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      outer?.removeEventListener('abort', onOuterAbort);
      for (const c of ctrls) if (c !== winner) c.abort(); // the winner's body is still unread
      fn();
    };
    const attempt = () => {
      const ctrl = new AbortController();
      ctrls.push(ctrl);
      running++;
      make(ctrl.signal).then(
        (res) => finish(ctrl, () => resolve(res)),
        (err) => {
          running--;
          lastErr = err;
          if (settled) return;
          if (!hedged) hedge();
          else if (running === 0) finish(null, () => reject(lastErr));
        },
      );
    };
    const hedge = () => {
      if (hedged || settled) return;
      hedged = true;
      diag('stt', 'slow or failed connection, retrying on a fresh one');
      attempt();
    };
    const onOuterAbort = () => finish(null, () => reject(new DOMException('Aborted', 'AbortError')));
    if (outer?.aborted) { onOuterAbort(); return; }
    outer?.addEventListener('abort', onOuterAbort, { once: true });
    const timer = setTimeout(hedge, hedgeAfterMs);
    attempt();
  });
}

// ~6KB per second of 48kbps Opus. The server answers ~1s per minute of audio, plus its own
// hedge against a slow model; this waits a little past that before opening a second connection.
// A silence-trimmed recording is 16 kHz 16-bit WAV, ~32KB per second rather than Opus's ~6KB,
// and the native engine's FLAC of the same audio ~20KB.
function clientHedgeDelay(blob: Blob): number {
  const bytesPerSecond = blob.type.includes('wav') ? 32000 : blob.type.includes('flac') ? 20000 : 6000;
  return Math.round(3500 + (blob.size / bytesPerSecond) * 60); // 18s clip ≈ 4.6s, 60s clip ≈ 7.1s
}

/**
 * Open the connection to the transcription server while the user is still speaking, so the
 * request at the end reuses a warm connection instead of paying a TLS handshake, which is the
 * step measured stalling for seconds on a flaky network. Best-effort and cheap: a GET of the
 * status route, no audio, no quota.
 */
export function prewarmTranscription(): void {
  void fetch(`${APP_CONFIG.API_URL}/api/transcribe/status`, { cache: 'no-store' }).catch(() => {});
}

// --- Whisper hallucination defenses (mirror of server/src/routes/transcribe.ts) ---
interface WhisperSegment { text?: string; no_speech_prob?: number; avg_logprob?: number; compression_ratio?: number }

function keepSegment(s: WhisperSegment): boolean {
  const noSpeech = s.no_speech_prob ?? 0;
  const logprob = s.avg_logprob ?? 0;
  const compression = s.compression_ratio ?? 0;
  if (noSpeech > 0.6 && logprob < -1.0) return false; // Whisper's silence rule (needs BOTH)
  if (compression > 2.4) return false;                // repetition / gibberish loop
  return true;
}

const HALLUCINATION_PHRASES = new Set([
  'thank you', 'thank you.', 'thanks for watching', 'thanks for watching!',
  'thank you for watching', 'please subscribe', 'you', '.', 'bye', 'bye.',
  'subtitles by the amara.org community', 'terima kasih', 'terima kasih.',
  'terima kasih telah menonton', 'terima kasih sudah menonton',
]);

function isHallucinationPhrase(t: string): boolean {
  const n = t.toLowerCase().replace(/\s+/g, ' ').trim();
  return HALLUCINATION_PHRASES.has(n) || HALLUCINATION_PHRASES.has(n.replace(/[.!?,]+$/g, '').trim());
}

// Video-outro lines Whisper learned from YouTube subtitles. Nobody dictates these, so they are
// removed wherever they END the transcript, even glued to real speech ("...besok. Terima kasih
// telah menonton."). The whole-text blocklist above only caught them when they were alone.
// What comes before the phrase is captured, for cutTail to keep a sentence's end mark. (A
// lookbehind would do that by itself, but throws at start-up in WebKit before Safari 16.4.)
const OUTRO_TAIL_RE = /(^|[\s,]+|[.!?])(?:terima\s*kasih\s+(?:telah|sudah|banyak\s+telah)\s+menonton|jangan\s+lupa\s+(?:like|subscribe)[^.!?]*|thanks?\s+(?:you\s+)?(?:so\s+much\s+)?for\s+watching|please\s+subscribe[^.!?]*|subtitles\s+by\s+the\s+amara\.org\s+community)[\s.!?]*$/i;
// A plain closing "terima kasih" / "thank you" is something people DO say, so it is only
// dropped when a second opinion (the live model's text) shows it was never said.
const THANKS_TAIL_RE = /(^|[\s,]+|[.!?])(?:terima\s*kasih(?:\s+banyak)?|makasih|thank\s+you(?:\s+very\s+much)?|thanks)[\s.!?]*$/i;
const THANKS_SAID_RE = /terima\s*kasih|makasih|thank/i;

// "Hai" / "halo" / "hi" that Whisper writes over the breath or click at either end of a
// recording (seen in the transcript log: "Hai coba kamu..." and "...gitu hai hai" where the live
// model, listening to the same audio, heard nothing there). People do open with a greeting, so
// it is only dropped when the witness shows none at that end. The live model hears an
// Indonesian "hai" as "high", so that counts as said.
const GREET = String.raw`(?:hai|hay|hi|high|halo|hallo|helo|hello|hey)`;
const GREET_HEAD_RE = new RegExp(String.raw`^(?:${GREET}[\s,.!?]+)+`, 'i');
const GREET_TAIL_RE = new RegExp(String.raw`(^|[\s,]+|[.!?])(?:${GREET}[\s,.!?]*)+$`, 'i');
const WITNESS_HEAD_RE = new RegExp(String.raw`^\W*(?:\S+\s+){0,2}?${GREET}\b`, 'i');
const WITNESS_TAIL_RE = new RegExp(String.raw`\b${GREET}(?:\s+\S+){0,2}\W*$`, 'i');

function cutTail(text: string, tail: RegExp): string {
  return text.replace(tail, (_match: string, lead: string) => (/[.!?]/.test(lead) ? lead : ''));
}

function stripGhostGreetings(text: string, witness: string): string {
  let t = text;
  if (!WITNESS_HEAD_RE.test(witness)) {
    const cut = t.replace(GREET_HEAD_RE, '');
    // Keep the sentence capitalised after the cut ("Hai coba..." -> "Coba...").
    if (cut !== t && cut.trim()) t = cut.charAt(0).toUpperCase() + cut.slice(1);
  }
  if (!WITNESS_TAIL_RE.test(witness)) {
    const cut = cutTail(t, GREET_TAIL_RE);
    if (cut.trim()) t = cut;
  }
  return t;
}

export function stripHallucinatedTail(text: string, witness?: string): string {
  let t = text;
  for (let i = 0; i < 3; i++) {
    const next = cutTail(t, OUTRO_TAIL_RE);
    if (next === t) break;
    t = next;
  }
  if (witness !== undefined && witness.trim() && !THANKS_SAID_RE.test(witness)) {
    t = cutTail(t, THANKS_TAIL_RE);
  }
  if (witness !== undefined && witness.trim()) t = stripGhostGreetings(t, witness);
  t = t.trim();
  // Keep the sentence's own full stop when the cut left the text ending mid-air on a comma.
  return t.replace(/[,;:]+$/, '').trim();
}

// Clean transcript from a verbose_json (segments) or plain ({text}) response.
function cleanTranscript(data: { text?: string; segments?: WhisperSegment[] }): string {
  let text: string;
  if (Array.isArray(data.segments) && data.segments.length > 0) {
    text = data.segments.filter(keepSegment).map((s) => s.text || '').join('').trim();
  } else {
    text = (data.text || '').trim();
  }
  // Music-note tokens are what Whisper writes for background music, never speech.
  text = text.replace(/[\u2669-\u266F\u{1F3B5}\u{1F3B6}\u{1F3BC}]/gu, ' ').replace(/\s{2,}/g, ' ').trim();
  if (!text || isHallucinationPhrase(text)) return '';
  return stripHallucinatedTail(text);
}

export interface DictationQuota {
  used: number;
  /** 0 = no limit. */
  limit: number;
  /** When it starts again, in unix seconds. */
  resetAt: number;
}

/** The built-in server's daily allowance is used up. Not an outage, and waiting a moment does not help. */
export class QuotaExceededError extends Error {
  constructor(readonly quota: DictationQuota) {
    super(`Daily free quota reached (${quota.limit} dictations). Add your own free Groq API key in Settings, or wait until it resets.`);
    this.name = 'QuotaExceededError';
  }
}

/** How much of today's free dictations this install has used. Null when the server does not say. */
export async function fetchDictationQuota(signal?: AbortSignal): Promise<DictationQuota | null> {
  try {
    const res = await fetch(`${APP_CONFIG.API_URL}/api/transcribe/status`, {
      cache: 'no-store',
      headers: { 'X-Device-Id': getDeviceId() },
      signal,
    });
    const quota = (await res.json())?.quota as DictationQuota | undefined;
    return quota && typeof quota.used === 'number' && quota.limit > 0 ? quota : null;
  } catch {
    return null;
  }
}

// Server-side transcription via the built-in free server (uses the server's Groq key).
// `requestId` is the same for every upload of one dictation (a second connection, a second pass
// with the language forced), so the daily allowance counts it once.
async function transcribeViaServer(
  blob: Blob,
  requestId: string,
  language?: string,
  prompt?: string,
  signal?: AbortSignal
): Promise<SttResult> {
  const ext = fileExtensionFor(blob.type);
  const form = new FormData();
  form.append('file', blob, `recording.${ext}`);
  if (language && language !== 'auto') form.append('language', language);
  if (prompt && prompt.trim()) form.append('prompt', prompt.trim());

  const t0 = performance.now();
  let response: Response;
  try {
    response = await hedgedFetch(
      (s) => fetch(`${APP_CONFIG.API_URL}/api/transcribe`, {
        method: 'POST',
        // Same per-install quota id as the translate calls (see utils/deviceId.ts).
        headers: { 'X-Device-Id': getDeviceId(), 'X-Request-Id': requestId },
        body: form,
        signal: s,
      }),
      clientHedgeDelay(blob),
      signal,
    );
  } catch (err) {
    if (err instanceof Error && err.name === 'AbortError') throw new Error('Transcription cancelled');
    diag('stt', `server unreachable after ${Math.round(performance.now() - t0)}ms`);
    throw new Error(`Could not reach transcription server: ${err instanceof Error ? err.message : String(err)}`);
  }
  // Server-Timing carries the server's own stages and which model answered: together with the
  // round-trip it says whether a slow result was the network, the quota lookup or the model.
  diag('stt', `server ${response.status} ${Math.round(performance.now() - t0)}ms ${(response.headers.get('server-timing') || '').replace(/\s+/g, ' ')}`);

  if (!response.ok) {
    let detail = '';
    let dayUsedUp = false;
    try {
      const body = await response.json();
      dayUsedUp = body?.dayUsedUp === true;
      if (body?.quotaExceeded) {
        throw new QuotaExceededError({ used: Number(body.used) || 0, limit: Number(body.limit) || 0, resetAt: Number(body.resetAt) || 0 });
      }
      detail = body?.error || JSON.stringify(body);
    } catch (err) {
      if (err instanceof QuotaExceededError) throw err;
      detail = await response.text().catch(() => '');
    }
    // Clear, to-the-point messages per status (the overlay shows these directly).
    if (response.status === 422) throw new Error('No speech detected — speak a bit louder/closer to the mic.');
    if (dayUsedUp) throw new Error(detail);
    if (response.status === 429) throw new Error('Too many requests — wait a moment and try again.');
    if (response.status === 413) throw new Error('Recording too long — try a shorter clip.');
    if (response.status === 503) throw new Error('Voice server unavailable — add your own Groq/OpenAI key in Settings.');
    throw new Error(`Transcription failed: ${detail || `server error ${response.status}`}`);
  }

  const data = await response.json();
  // Server already filters; apply the phrase blocklist as a final client-side net.
  const text = stripHallucinatedTail((data?.text ?? '').trim());
  if (!text || isHallucinationPhrase(text)) throw new Error('No speech detected. Please try again.');
  // `language` is sent by servers from this release on; older ones simply leave it out.
  return { text, language: normalizeLang(typeof data?.language === 'string' ? data.language : undefined) };
}

// Direct transcription using the user's own Groq/OpenAI key.
async function transcribeDirect(
  blob: Blob,
  apiKeys: Record<AIProvider, string | null>,
  language?: string,
  prompt?: string,
  signal?: AbortSignal,
  prefer?: string
): Promise<SttResult> {
  const picked = pickProvider(apiKeys, prefer);
  if (!picked) {
    throw new Error(
      'Voice input needs a Groq or OpenAI API key, or switch provider to Built-in (Free).'
    );
  }

  const { cfg, key } = picked;
  const ext = fileExtensionFor(blob.type);

  const form = new FormData();
  form.append('file', blob, `recording.${ext}`);
  form.append('model', cfg.model);
  form.append('response_format', 'verbose_json'); // per-segment quality signals
  form.append('temperature', '0');                // deterministic; less gibberish
  if (language && language !== 'auto') form.append('language', language);
  if (prompt && prompt.trim()) form.append('prompt', prompt.trim());

  let response: Response;
  try {
    response = await hedgedFetch(
      (s) => fetch(`${cfg.baseURL}/audio/transcriptions`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${key}` },
        body: form,
        signal: s,
      }),
      clientHedgeDelay(blob),
      signal,
    );
  } catch (err) {
    if (err instanceof Error && err.name === 'AbortError') throw new Error('Transcription cancelled');
    throw new Error(`Network error contacting ${cfg.provider}: ${err instanceof Error ? err.message : String(err)}`);
  }

  if (!response.ok) {
    let detail = '';
    try {
      const body = await response.json();
      detail = body?.error?.message || JSON.stringify(body);
    } catch {
      detail = await response.text().catch(() => '');
    }
    if (response.status === 401) throw new Error(`Invalid ${cfg.provider} API key.`);
    if (response.status === 429) throw new Error(`${cfg.provider} rate limit — try again shortly.`);
    if (response.status === 413) throw new Error('Recording too long — try a shorter clip.');
    throw new Error(`Transcription failed: ${detail || `${cfg.provider} error ${response.status}`}`);
  }

  const data = await response.json();
  const text = cleanTranscript(data); // drop hallucinated/silence segments + phrase blocklist
  if (!text) throw new Error('No speech detected — speak a bit louder/closer to the mic.');
  return { text, language: normalizeLang(typeof data?.language === 'string' ? data.language : undefined) };
}

/**
 * Transcribe an audio Blob to text.
 *
 * Routing (prefer the user's own key so it works without depending on the server):
 * - A Groq/OpenAI key is set → transcribe directly with that key.
 * - Otherwise (incl. Built-in/Free provider with no key) → use the free server endpoint.
 */
export async function transcribe(options: TranscribeOptions): Promise<string> {
  const { blob, apiKeys, language, fallbackLanguage, prompt, signal, preferProvider, witness } = options;

  if (!blob || blob.size === 0) {
    throw new Error('No audio was recorded. Try again and speak after the indicator appears.');
  }

  const explicit = preferProvider === 'groq' || preferProvider === 'openai';
  const hasOwnKey = explicit
    ? !!(apiKeys[preferProvider as AIProvider] || '').trim()
    : !!(apiKeys.groq || apiKeys.openai);
  const requestId = crypto.randomUUID();
  const runOnce = (lang?: string) =>
    hasOwnKey ? transcribeDirect(blob, apiKeys, lang, prompt, signal, preferProvider) : transcribeViaServer(blob, requestId, lang, prompt, signal);
  const finish = (r: SttResult) => {
    const t = stripHallucinatedTail(r.text, witness);
    if (!t) throw new Error('No speech detected. Please try again.');
    return t;
  };

  const first = await runOnce(language);

  // Auto-detect safety net: Whisper guessed a non-Latin script (the JP/CN failure mode) or a
  // language the user is not speaking (Malay, Estonian...). Retry once with the language
  // forced. Only when we actually auto-detected; an explicit "From" is never second-guessed.
  const autoDetected = !language || language === 'auto';
  if (autoDetected && fallbackLanguage && fallbackLanguage !== 'auto') {
    // A person whose computer runs in Japanese, Chinese or Korean is probably speaking it:
    // CJK text is then the right answer, not the misfire this check exists for.
    const cjkUser = /^(ja|zh|ko)\b/i.test(globalThis.navigator?.language ?? '');
    const wrongScript = !cjkUser && looksWrongScript(first.text);
    const wrongLang = looksWrongLanguage(first.language, fallbackLanguage);
    if (wrongScript || wrongLang) {
      diag('stt', `auto-detect gave ${wrongScript ? 'non-Latin script' : `'${first.language}'`}, retrying as '${fallbackLanguage}'`);
      try {
        return finish(await runOnce(fallbackLanguage));
      } catch (e) {
        if (signal?.aborted) throw e;
        // Retry failed (e.g. network): the first text is still better than nothing.
      }
    }
  }
  return finish(first);
}
