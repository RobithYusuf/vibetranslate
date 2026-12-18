import { useEffect, useState, useCallback, useRef } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';
import { Copy, Check, ArrowRight, Loader2, ChevronDown } from 'lucide-react';
import { writeText } from '@tauri-apps/plugin-clipboard-manager';
import { LANGUAGES, LANGUAGE_MAP } from '@/utils/constants';
import { translateText } from '@/services/openai';
import { useAppStore } from '@/stores/appStore';
import { loadSettings } from '@/services/storage';
import { loadAllApiKeys } from '@/services/secrets';
import type { AIProvider } from '@/types';
import { useI18n } from '@/i18n';
import { isMac } from '@/utils/helpers';

interface TranslationData {
  original: string;
  translated: string;
  sourceLang: string;
  targetLang: string;
}

// Cache for translations: key = `${original}_${targetLang}`. This window lives as long as the
// app, so the cache is capped: it only needs to cover switching languages on recent popups.
const translationCache = new Map<string, string>();
const TRANSLATION_CACHE_MAX = 50;
function cacheTranslation(key: string, value: string) {
  translationCache.delete(key); // re-insert so the newest entry is last
  translationCache.set(key, value);
  while (translationCache.size > TRANSLATION_CACHE_MAX) {
    const oldest = translationCache.keys().next().value;
    if (oldest === undefined) break;
    translationCache.delete(oldest);
  }
}

export default function TranslationPopup() {
  const { t } = useI18n();
  const [translation, setTranslation] = useState<TranslationData | null>(null);
  const [selectedTargetLang, setSelectedTargetLang] = useState<string>('en');
  const [isRetranslating, setIsRetranslating] = useState(false);
  const [copied, setCopied] = useState(false);
  const [isLoading, setIsLoading] = useState(true);
  const [showLangDropdown, setShowLangDropdown] = useState(false);
  const dropdownRef = useRef<HTMLDivElement>(null);
  const retranslateIdRef = useRef(0); // bumped per re-translate AND per incoming result

  // Get store values for API calls
  const { apiKeys, provider, model } = useAppStore();
  const apiKey = apiKeys[provider];

  // Target languages (exclude 'auto')
  const targetLanguages = LANGUAGES.filter(l => l.code !== 'auto');

  useEffect(() => {
    setIsLoading(true);

    const unlisten = listen<TranslationData>('translation-result', (event) => {
      console.log('[Popup] Received translation:', event.payload);
      retranslateIdRef.current++; // a re-translate still in flight must not overwrite this
      setIsRetranslating(false);
      setTranslation(event.payload);
      setSelectedTargetLang(event.payload.targetLang);
      setCopied(false);
      setIsLoading(false);
      
      // Cache the initial translation
      const cacheKey = `${event.payload.original}_${event.payload.targetLang}`;
      cacheTranslation(cacheKey, event.payload.translated);
    });

    const unlistenShow = listen('tauri://window-created', () => {
      console.log('[Popup] Window shown - waiting for data');
      setIsLoading(true);
    });

    const timeout = setTimeout(() => setIsLoading(false), 3000);

    return () => {
      unlisten.then(fn => fn());
      unlistenShow.then(fn => fn());
      clearTimeout(timeout);
    };
  }, []);

  // Close dropdown when clicking outside
  useEffect(() => {
    const handleClickOutside = (e: MouseEvent) => {
      if (dropdownRef.current && !dropdownRef.current.contains(e.target as Node)) {
        setShowLangDropdown(false);
      }
    };
    document.addEventListener('mousedown', handleClickOutside);
    return () => document.removeEventListener('mousedown', handleClickOutside);
  }, []);

  // Re-translate when target language changes
  const handleTargetLangChange = useCallback(async (newLang: string) => {
    if (!translation || newLang === selectedTargetLang) {
      setShowLangDropdown(false);
      return;
    }

    setSelectedTargetLang(newLang);
    setShowLangDropdown(false);
    setCopied(false);

    // Check cache first
    const cacheKey = `${translation.original}_${newLang}`;
    const cached = translationCache.get(cacheKey);
    
    if (cached) {
      console.log('[Popup] Using cached translation for', newLang);
      setTranslation({
        ...translation,
        translated: cached,
        targetLang: newLang,
      });
      return;
    }

    // Need to re-translate
    setIsRetranslating(true);
    console.log('[Popup] Re-translating to', newLang);
    const requestId = ++retranslateIdRef.current;

    try {
      // This window is created once and reused, so its store holds the settings from whenever
      // it was first opened. Read the CURRENT provider, key and model: a provider switched
      // since then was ignored. Also resolve 'auto' and pass the custom endpoint the way the
      // main flow does; the raw 'auto' model made every bring-your-own-key re-translate fail.
      const saved = (await loadSettings().catch(() => null)) as
        | { provider?: AIProvider; model?: string; customBaseURL?: string; customModel?: string }
        | null;
      const keys = await loadAllApiKeys().catch(() => ({} as Record<string, string | null>));
      const prov = saved?.provider ?? provider;
      const isCustom = prov === 'custom';
      const chosenModel = isCustom ? saved?.customModel : (saved?.model ?? model);
      const result = await translateText({
        text: translation.original,
        sourceLang: translation.sourceLang,
        targetLang: newLang,
        apiKey: keys[prov] || (prov === provider ? apiKey : '') || '',
        provider: prov,
        model: chosenModel && chosenModel !== 'auto' ? chosenModel : undefined,
        baseURL: isCustom ? saved?.customBaseURL : undefined,
      });
      // A newer translation (or another language pick) arrived while this one was in flight.
      if (requestId !== retranslateIdRef.current) return;

      // Cache the result
      cacheTranslation(cacheKey, result.translatedText);

      setTranslation({
        ...translation,
        translated: result.translatedText,
        targetLang: newLang,
      });
    } catch (err) {
      console.error('[Popup] Re-translate failed:', err);
      // Revert to previous language
      if (requestId === retranslateIdRef.current) setSelectedTargetLang(translation.targetLang);
    } finally {
      if (requestId === retranslateIdRef.current) setIsRetranslating(false);
    }
  }, [translation, selectedTargetLang, apiKey, provider, model]);

  const handleCopy = async () => {
    if (translation?.translated) {
      await writeText(translation.translated);
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    }
  };

  const handleClose = async () => {
    await invoke('hide_popup');
  };

  const sourceLangName = translation
    ? LANGUAGE_MAP[translation.sourceLang] || translation.sourceLang
    : 'Auto';
  const targetLangName = LANGUAGE_MAP[selectedTargetLang] || selectedTargetLang;

  // Result-led: the translation is the first thing you read; the original sits under it.
  return (
    <div className="h-screen w-screen bg-group text-ink flex flex-col overflow-hidden">
      {/* Language bar: source (static) → target (menu) */}
      <div data-tauri-drag-region className={`h-[46px] shrink-0 bg-window border-b border-line flex items-center justify-center gap-2.5 ${isMac() ? 'px-[76px]' : 'px-4'}`}>
        <span data-tauri-drag-region className="text-[13px] text-ink-2">{sourceLangName}</span>
        <ArrowRight size={14} className="text-ink-3" />
        <div className="relative" ref={dropdownRef}>
          <button
            onClick={() => setShowLangDropdown(!showLangDropdown)}
            disabled={isRetranslating || isLoading}
            aria-haspopup="listbox"
            aria-expanded={showLangDropdown}
            className={`flex items-center gap-1.5 h-7 pl-2.5 pr-2 rounded-control bg-field border text-[13px] font-semibold text-ink shadow-control transition-colors disabled:opacity-60 ${
              showLangDropdown || isRetranslating ? 'border-accent ring-[3px] ring-accent/20' : 'border-line-strong hover:border-ink-3/60'
            }`}
          >
            {isRetranslating && <Loader2 size={13} className="animate-spin text-accent" />}
            {targetLangName}
            <ChevronDown size={14} className="text-ink-2" />
          </button>

          {showLangDropdown && (
            <div role="listbox" className="vt-pop-down absolute top-full left-0 right-0 mx-auto mt-1.5 w-44 bg-field rounded-[8px] shadow-pop p-1 z-50 max-h-64 overflow-auto">
              {targetLanguages.map((lang) => {
                const on = lang.code === selectedTargetLang;
                return (
                  <button
                    key={lang.code}
                    role="option"
                    aria-selected={on}
                    onClick={() => handleTargetLangChange(lang.code)}
                    className={`w-full flex items-center justify-between px-2.5 py-1 rounded-[5px] text-left text-[13px] transition-colors ${
                      on ? 'bg-accent text-accent-on' : 'text-ink hover:bg-accent hover:text-accent-on'
                    }`}
                  >
                    {lang.name}
                    {on && <Check size={13} />}
                  </button>
                );
              })}
            </div>
          )}
        </div>
      </div>

      {/* Content */}
      <div className="flex-1 min-h-0 overflow-auto px-5 py-5">
        {isLoading ? (
          <div className="flex items-center justify-center h-full gap-2 text-ink-2 text-[13px]">
            <Loader2 size={15} className="animate-spin text-accent" />
            <span>{t('loadingTranslating')}…</span>
          </div>
        ) : translation ? (
          <>
            <p
              key={translation.translated}
              aria-live="polite"
              className={`vt-swap text-[18px] leading-[1.45] font-medium text-ink select-text transition-opacity ${isRetranslating ? 'opacity-45' : ''}`}
            >
              {translation.translated}
            </p>
            <div className="vt-fade mt-4 pt-3.5 border-t border-line flex gap-3" style={{ animationDelay: '60ms' }}>
              <span className="shrink-0 text-[12px] font-semibold text-ink-2 pt-[1px]">{t('popupOriginal')}</span>
              <p className="text-[13px] leading-[1.5] text-ink-2 select-text">{translation.original}</p>
            </div>
          </>
        ) : (
          <div className="flex items-center justify-center h-full text-ink-3 text-[13px]">
            {t('popupNoData')}
          </div>
        )}
      </div>

      {/* Footer */}
      <div className="shrink-0 px-4 py-3 bg-window border-t border-line flex items-center gap-2">
        <span className="mr-auto text-[12px] text-ink-2 tabular-nums">
          {translation && !isLoading
            ? `${translation.original.length} → ${translation.translated.length} ${t('popupChars')}`
            : ''}
        </span>
        <button
          onClick={handleClose}
          className="h-8 px-4 rounded-[7px] bg-field text-ink border border-line-strong shadow-control text-[13px] hover:bg-group-2 transition-colors"
        >
          {t('updateClose')}
        </button>
        <button
          onClick={handleCopy}
          disabled={!translation || isRetranslating}
          className="h-8 px-4 rounded-[7px] bg-accent text-accent-on text-[13px] font-medium flex items-center gap-1.5 hover:bg-accent-hover transition-colors disabled:opacity-50"
        >
          {copied ? <><Check size={14} /> {t('copied')}</> : <><Copy size={14} /> {t('popupCopy')}</>}
        </button>
      </div>
    </div>
  );
}
