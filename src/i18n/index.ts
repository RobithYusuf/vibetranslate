import { useCallback } from 'react';
import { useAppStore } from '@/stores/appStore';
import { translations, Language, TranslationKey } from './translations';

export type { Language, TranslationKey };
export { translations };

export function useI18n() {
  const uiLanguage = useAppStore((state) => state.uiLanguage);
  
  // The same function until the language changes: a new one for each picture made whoever depends on it start over,
  // and Settings saved itself again and again.
  const t = useCallback((key: TranslationKey): string => translations[uiLanguage][key] || translations.en[key] || key, [uiLanguage]);
  
  return { t, language: uiLanguage };
}

export const UI_LANGUAGES = [
  { code: 'en' as Language, name: 'English', nativeName: 'English' },
  { code: 'id' as Language, name: 'Indonesian', nativeName: 'Bahasa Indonesia' },
];
