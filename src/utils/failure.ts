import type { TranslationKey } from '@/i18n';

/** What went wrong, in one short sentence that says what to do (the indicator, the result window). */
export function failureNote(message: string): TranslationKey {
  if (/accessibility permission|not allowed assistive/i.test(message)) return 'leAccess';
  if (/offline model: language/i.test(message)) return 'leOfflineLanguage';
  if (/offline model failed/i.test(message)) return 'leOffline';
  if (/quota/i.test(message)) return 'leQuota';
  if (/own key limit/i.test(message)) return 'leKeyLimit';
  if (/needs a base url|custom endpoint|api key is required/i.test(message)) return 'leNoEngine';
  if (/server busy|too many requests|rate limit/i.test(message)) return 'leBusy';
  if (/server unavailable|unreachable|failed to fetch|load failed|network error|connection error|timed? ?out/i.test(message)) return 'leUnreachable';
  if (/invalid api key/i.test(message)) return 'leBadKey';
  if (/text too long/i.test(message)) return 'leTooLong';
  if (/no text selected/i.test(message)) return 'leNoSelection';
  if (/terminal replace failed|paste failed/i.test(message)) return 'lePaste';
  if (/copy failed/i.test(message)) return 'leCopy';
  if (/no text reader/i.test(message)) return 'leNoReader';
  return 'leOther';
}
