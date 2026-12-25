/** Said on its own, `phrase` is written as `text`: an address, an account number, a greeting. */
export interface QuickText { phrase: string; text: string }

export const MAX_QUICK_TEXTS = 50;
export const MAX_QUICK_PHRASE = 60;
export const MAX_QUICK_TEXT = 2000;

export function sanitizeQuickTexts(value: unknown): QuickText[] {
  if (!Array.isArray(value)) return [];
  return value
    .filter((v): v is Record<string, unknown> => !!v && typeof v === 'object')
    .map((v) => ({ phrase: String(v.phrase ?? '').slice(0, MAX_QUICK_PHRASE), text: String(v.text ?? '').slice(0, MAX_QUICK_TEXT) }))
    .filter((q) => q.phrase.trim() && q.text.trim())
    .slice(0, MAX_QUICK_TEXTS);
}

/** Only its letters and digits: "E-mail saya." is what "email saya" sounds like. */
const heardAs = (s: string) => s.normalize('NFKD').replace(/\p{M}/gu, '').toLowerCase().replace(/[^\p{L}\p{N}]/gu, '');

/** The text for what was said, when that is a phrase of the list and nothing besides. */
export function quickTextFor(said: string, list: QuickText[]): string | null {
  const key = heardAs(said);
  if (!key) return null;
  return list.find((q) => heardAs(q.phrase) === key)?.text ?? null;
}
