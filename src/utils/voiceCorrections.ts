// User-defined voice correction dictionary: deterministic find-and-replace applied to the
// TRANSCRIPT (after Whisper, before translate/paste). This exists because prompt-biasing the
// STT model proved too weak to fix habitual mis-hearings ("podman" -> "kuotman"); a plain
// post-processing replace is reliable. Applies to voice input only — never to normal translate.

export interface VoiceCorrection {
  from: string; // what the STT typically (mis)hears; '' = just a term the AI tidy should know
  to: string;   // what it should become
}

export const MAX_CORRECTIONS = 100;
export const MAX_CORRECTION_LEN = 60;

// Validate + normalize an arbitrary loaded value into a safe corrections list.
export function sanitizeCorrections(value: unknown): VoiceCorrection[] {
  if (!Array.isArray(value)) return [];
  const out: VoiceCorrection[] = [];
  for (const item of value) {
    if (out.length >= MAX_CORRECTIONS) break;
    if (!item || typeof item !== 'object') continue;
    // One line, as in the field they are typed into: only a file from somebody else has more.
    // eslint-disable-next-line no-control-regex
    const line = (v: unknown) => String(v ?? '').replace(/[\x00-\x1F\x7F-\x9F\u2028\u2029]+/g, ' ').trim().slice(0, MAX_CORRECTION_LEN);
    const from = line((item as VoiceCorrection).from);
    const to = line((item as VoiceCorrection).to);
    if (from || to) out.push({ from, to });
  }
  return out;
}

// Replaces whole words only. No lookbehind: WebKit learned it in Safari 16.4, and on an older
// macOS a pattern that has one throws while the page loads, which leaves the window empty.
function replaceWords(text: string, pattern: string, by: (match: string) => string): string {
  const re = new RegExp(`${pattern}(?![\\p{L}\\p{N}])`, 'giu');
  let out = '';
  let done = 0;
  for (let m = re.exec(text); m; m = re.exec(text)) {
    const before = [...text.slice(Math.max(0, m.index - 2), m.index)].pop() ?? '';
    if (/^[\p{L}\p{N}]/u.test(before)) {
      // Inside a word: look again from the next character (which can be two units long).
      re.lastIndex = m.index + ((m[0].codePointAt(0) ?? 0) > 0xffff ? 2 : 1);
      continue;
    }
    out += text.slice(done, m.index) + by(m[0]);
    done = re.lastIndex;
  }
  return out + text.slice(done);
}

const escapeRegex = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

// Apply the dictionary to a transcript. Case-insensitive, whole-word ("word boundary" defined
// as not-adjacent-to-a-letter/digit so it works for non-Latin scripts too). When the matched
// text starts with an uppercase letter, the replacement's first letter is uppercased as well,
// so sentence-initial words stay capitalized.
export function applyVoiceCorrections(text: string, corrections: VoiceCorrection[]): string {
  let result = text;
  for (const { from, to } of corrections) {
    if (!from) continue;
    result = replaceWords(result, escapeRegex(from), (match) => {
      const upper = match.charAt(0) === match.charAt(0).toUpperCase() && match.charAt(0) !== match.charAt(0).toLowerCase();
      return upper && to ? to.charAt(0).toUpperCase() + to.slice(1) : to;
    });
  }
  return result;
}

/** Whether these words are in the text, as whole words (what applyVoiceCorrections would replace). */
export function hasWords(text: string, words: string): boolean {
  let found = false;
  replaceWords(text, escapeRegex(words), (match) => { found = true; return match; });
  return found;
}

/**
 * The dictionary with one more entry, newest first. An older one for the same mishearing goes, and
 * one that wrote what is now called wrong writes the right word instead: it runs after the new one,
 * and would bring the mistake back.
 */
export function rememberCorrection(list: VoiceCorrection[], from: string, to: string): VoiceCorrection[] {
  const same = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();
  const rest = list.filter((c) => !same(c.from, from)).map((c) => (c.from && same(c.to, from) ? { ...c, to } : c));
  return [{ from, to }, ...rest.filter((c) => c.from !== c.to)].slice(0, MAX_CORRECTIONS);
}

// The app's own name, which Whisper never knows: "Vapetranslate", "Vibe translate", "Vaib
// translate". A prompt naming it changed nothing (tested on the user's recording, 2026-12-17),
// so it is fixed here like a correction every user has. Narrow on purpose: one short v/b/f/w
// syllable directly before "translate", nothing else.
const BRAND = String.raw`[vbfw][aeiy]{1,3}[pbvf]e?[\s\-]*translate`;
export function fixBrandName(text: string): string {
  return replaceWords(text, BRAND, () => 'VibeTranslate');
}

/**
 * The full stop at the very end of a dictation, as chosen in Settings. Only the final
 * character is touched: '?' and '!' stay, an ellipsis is never cut down to "..", and "add"
 * only adds after a letter or digit (a closing quote or bracket is left alone).
 */
export function applyEndPeriod(text: string, mode: 'asis' | 'add' | 'remove'): string {
  if (mode === 'asis') return text;
  const trail = text.match(/\s*$/)?.[0] ?? '';
  const body = text.slice(0, text.length - trail.length);
  if (!body) return text;
  if (mode === 'remove') {
    if (/[^.]\.$/u.test(body) || body === '.') return body.slice(0, -1) + trail;
    if (body.endsWith('\u3002')) return body.slice(0, -1) + trail; // 。
    return text;
  }
  const last = body.slice(-1);
  if (!/[\p{L}\p{N}]/u.test(last)) return text;
  const cjk = /[\u3040-\u30ff\u3400-\u9fff]/u.test(last);
  return body + (cjk ? '\u3002' : '.') + trail;
}
