import { useEffect, useState, useCallback, useRef } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';
import { Copy, Check, ArrowRight, Loader2, ChevronDown, ChevronRight, Languages, Maximize2, ScanText, X } from 'lucide-react';
import { writeText } from '@tauri-apps/plugin-clipboard-manager';
import { LANGUAGES } from '@/utils/constants';
import { diag } from '@/services/diag';
import { translateText } from '@/services/openai';
import ReadableText from '@/components/ReadableText';
import { useAppStore } from '@/stores/appStore';
import { loadSettings } from '@/services/storage';
import { loadAllApiKeys } from '@/services/secrets';
import type { AIProvider } from '@/types';
import { useI18n } from '@/i18n';
import { isMac, languageName } from '@/utils/helpers';

interface TranslationData {
  original: string;
  translated: string;
  sourceLang: string;
  targetLang: string;
  /** Not a translation: the text was improved, in its own language. */
  improved?: boolean;
  /** Set when the text was read from a screenshot (useScreenshotTranslate). */
  shot?: {
    id: number;
    /** The app the region was taken over. */
    app?: string;
    at: number;
    /** Whether the capture can be fetched with `screenshot_preview`. */
    preview: boolean;
  };
}

/** Large for a phrase, calmer for a page of text, so neither feels wrong in the same window. */
function translationSize(text: string): string {
  const len = text.length;
  if (len <= 140 && !text.includes('\n')) return 'text-[18px] leading-[1.45] font-medium';
  if (len <= 480) return 'text-[16px] leading-[1.6]';
  return 'text-[15.5px] leading-[1.65]';
}

/** A longer original is folded away: the translation is what was asked for. */
const isLong = (original: string) => original.length > 240 || original.split('\n').length > 4;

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
  const { t, language } = useI18n();
  const [translation, setTranslation] = useState<TranslationData | null>(null);
  const [selectedTargetLang, setSelectedTargetLang] = useState<string>('en');
  const [isRetranslating, setIsRetranslating] = useState(false);
  const [failedLang, setFailedLang] = useState(''); // a language picked here that could not be translated to
  const [copied, setCopied] = useState(false);
  const [isLoading, setIsLoading] = useState(true);
  const [showLangDropdown, setShowLangDropdown] = useState(false);
  const dropdownRef = useRef<HTMLDivElement>(null);
  const retranslateIdRef = useRef(0); // bumped per re-translate AND per incoming result
  // The screenshot a translation came from: an object URL for its bytes, and which capture
  // it is (the result is sent twice; the picture is fetched once).
  const [shotUrl, setShotUrl] = useState<string | null>(null);
  const shotIdRef = useRef(0);
  const pageRef = useRef<HTMLDivElement>(null);
  const [zoomed, setZoomed] = useState(false);
  const [showOriginal, setShowOriginal] = useState(false);

  // Get store values for API calls
  const { apiKeys, provider, model } = useAppStore();
  const apiKey = apiKeys[provider];

  // Target languages (exclude 'auto')
  const targetLanguages = LANGUAGES.filter(l => l.code !== 'auto');

  useEffect(() => {
    setIsLoading(true);

    const receive = (result: TranslationData) => {
      diag('ui', `popup filled chars=${result.translated.length}`);
      retranslateIdRef.current++; // a re-translate still in flight must not overwrite this
      setIsRetranslating(false);
      setTranslation(result);
      setSelectedTargetLang(result.targetLang);
      setFailedLang('');
      setCopied(false);
      setIsLoading(false);

      setShowOriginal(false);
      const shot = result.shot;
      if (shot?.id !== shotIdRef.current) {
        shotIdRef.current = shot?.id ?? 0;
        setZoomed(false);
        setShotUrl(null);
        if (shot?.preview) {
          const id = shot.id;
          invoke<ArrayBuffer>('screenshot_preview')
            .then((buf) => {
              if (shotIdRef.current === id) setShotUrl(URL.createObjectURL(new Blob([buf], { type: 'image/png' })));
            })
            .catch(() => { /* the picture is a bonus: the translation stands without it */ });
        }
      }
      
      // Cache the initial translation
      if (!result.improved) cacheTranslation(`${result.original}_${result.targetLang}`, result.translated);
    };

    let gone = false;
    const unlisten = listen<TranslationData>('translation-result', (event) => receive(event.payload));
    // The result this window was opened for, which may be older than the listener above.
    void unlisten
      .then(() => invoke<TranslationData | null>('popup_result'))
      .then((result) => { if (result && !gone) receive(result); })
      .catch(() => { /* the event brings it too */ });

    const unlistenShow = listen('tauri://window-created', () => {
      console.log('[Popup] Window shown - waiting for data');
      setIsLoading(true);
    });

    const timeout = setTimeout(() => setIsLoading(false), 3000);

    return () => {
      gone = true;
      unlisten.then(fn => fn());
      unlistenShow.then(fn => fn());
      clearTimeout(timeout);
    };
  }, []);

  // A new text is read from its beginning, not from where the last one was left.
  useEffect(() => { pageRef.current?.scrollTo(0, 0); }, [translation?.translated]);

  // Each picture's object URL is released when the next one (or none) replaces it.
  useEffect(() => () => { if (shotUrl) URL.revokeObjectURL(shotUrl); }, [shotUrl]);

  // Esc leaves the enlarged picture first, then (the app's usual) nothing else.
  useEffect(() => {
    if (!zoomed) return;
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') setZoomed(false); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [zoomed]);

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
    if (!translation || (newLang === selectedTargetLang && !translation.improved)) {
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
        improved: undefined,
      });
      return;
    }

    // Need to re-translate
    setIsRetranslating(true);
    setFailedLang('');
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
        improved: undefined,
      });
    } catch (err) {
      console.error('[Popup] Re-translate failed:', err);
      // Revert to previous language
      if (requestId === retranslateIdRef.current) {
        setSelectedTargetLang(translation.targetLang);
        setFailedLang(newLang); // the menu jumping back by itself looked like the click was ignored
      }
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
    ? languageName(translation.sourceLang, language)
    : 'Auto';
  const targetLangName = languageName(selectedTargetLang, language);

  // Result-led: the translation is the first thing you read; the original sits under it.
  return (
    <div className="h-screen w-screen bg-group text-ink flex flex-col overflow-hidden">
      {/* Language bar: source (static) → target (menu) */}
      <div data-tauri-drag-region className={`h-[46px] shrink-0 bg-window border-b border-line flex items-center justify-center gap-2.5 ${isMac() ? 'px-[76px]' : 'px-4'}`}>
        {translation?.improved ? (
          <>
            <span data-tauri-drag-region className="min-w-0 truncate text-[13px] text-ink-2">{t('popupImproved')}</span>
            <button
              onClick={() => void handleTargetLangChange(translation.targetLang)}
              disabled={isRetranslating}
              className="vt-press flex h-7 shrink-0 items-center gap-1.5 rounded-control bg-accent px-2.5 text-[13px] font-semibold text-accent-on transition-colors hover:bg-accent-hover disabled:opacity-60"
            >
              {isRetranslating ? <Loader2 size={13} className="animate-spin" /> : <Languages size={13} />}
              {t('popupTranslateTo').replace('{lang}', languageName(translation.targetLang, language))}
            </button>
          </>
        ) : (
        <>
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
                    {languageName(lang.code, language)}
                    {on && <Check size={13} />}
                  </button>
                );
              })}
            </div>
          )}
        </div>
        </>
        )}
      </div>

      {/* Content */}
      <div className="relative flex-1 min-h-0 flex flex-col">
      {zoomed && shotUrl && (
        <div className="vt-fade absolute inset-0 z-40 bg-group flex flex-col">
          <div className="shrink-0 h-9 px-3 flex items-center border-b border-line">
            <button
              onClick={() => setZoomed(false)}
              className="flex items-center gap-1 text-[12px] text-ink-2 hover:text-ink transition-colors"
            >
              <X size={13} /> {t('popupBackToTranslation')}
            </button>
          </div>
          <div className="flex-1 min-h-0 overflow-auto p-3">
            <img
              src={shotUrl}
              alt=""
              onClick={() => setZoomed(false)}
              className="w-full h-auto rounded-[6px] border border-line cursor-zoom-out"
            />
          </div>
        </div>
      )}
      <div ref={pageRef} className="flex-1 min-h-0 overflow-auto px-6 py-5">
        {isLoading ? (
          <div className="flex items-center justify-center h-full gap-2 text-ink-2 text-[13px]">
            <Loader2 size={15} className="animate-spin text-accent" />
            <span>{t('loadingTranslating')}…</span>
          </div>
        ) : translation ? (
          // Lines no longer than the eye follows, however wide the window is made.
          <div className="mx-auto max-w-[660px]">
            {failedLang && (
              <p role="alert" className="vt-fade mb-3 rounded-[8px] bg-danger/10 px-3 py-2 text-[12px] leading-[1.45] text-danger">
                {t('popupLangFailed').replace('{lang}', languageName(failedLang, language))}
              </p>
            )}
            {translation.shot && (
              <div className="vt-fade mb-4">
                {shotUrl && (
                  <button
                    onClick={() => setZoomed(true)}
                    title={t('popupZoomHint')}
                    className="group relative block w-full h-[176px] rounded-[8px] border border-line bg-field overflow-hidden cursor-zoom-in hover:border-accent transition-colors"
                  >
                    <img
                      src={shotUrl}
                      alt=""
                      onLoad={() => diag('ui', 'popup picture shown')}
                      onError={() => {
                        diag('ui', 'popup picture could not be shown');
                        setShotUrl(null); // no empty box
                      }}
                      className="h-full w-full object-contain p-1.5"
                    />
                    <span className="absolute right-2 bottom-2 flex items-center gap-1 rounded-[5px] bg-black/65 text-white text-[11px] px-1.5 py-0.5 opacity-0 group-hover:opacity-100 group-focus-visible:opacity-100 transition-opacity">
                      <Maximize2 size={11} /> {t('popupZoom')}
                    </span>
                  </button>
                )}
                <div className={`${shotUrl ? 'mt-2' : ''} flex items-center gap-1.5 text-[12px] min-w-0`}>
                  <ScanText size={13} className="shrink-0 text-accent" />
                  <span className="shrink-0 font-semibold text-accent">{t('popupFromScreenshot')}</span>
                  <span className="text-ink-3">·</span>
                  <span className="text-ink-2 truncate">
                    {[translation.shot.app, new Date(translation.shot.at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })]
                      .filter(Boolean)
                      .join(' · ')}
                  </span>
                </div>
              </div>
            )}
            <div
              key={translation.translated}
              aria-live="polite"
              className={`vt-swap text-ink transition-opacity ${isRetranslating ? 'opacity-45' : ''}`}
            >
              <ReadableText text={translation.translated} className={translationSize(translation.translated)} />
            </div>
            {translation.shot || isLong(translation.original) ? (
              <div className="vt-fade mt-4 pt-3 border-t border-line" style={{ animationDelay: '60ms' }}>
                <button
                  onClick={() => setShowOriginal((v) => !v)}
                  aria-expanded={showOriginal}
                  className="flex items-center gap-1 text-[12px] font-semibold text-ink-2 hover:text-ink transition-colors"
                >
                  <ChevronRight size={13} className={`transition-transform ${showOriginal ? 'rotate-90' : ''}`} />
                  {translation.shot
                    ? t(showOriginal ? 'popupHideOriginal' : 'popupShowOriginal')
                    : t(showOriginal ? 'popupHideSource' : 'popupShowSource')}
                </button>
                {showOriginal && (
                  <div className="vt-fade mt-2.5">
                    <ReadableText text={translation.original} className="text-[13.5px] leading-[1.6] text-ink-2" />
                  </div>
                )}
              </div>
            ) : (
              <div className="vt-fade mt-4 pt-3.5 border-t border-line flex gap-3" style={{ animationDelay: '60ms' }}>
                <span className="shrink-0 text-[12px] font-semibold text-ink-2 pt-[1px]">{t('popupOriginal')}</span>
                <ReadableText text={translation.original} className="min-w-0 text-[13px] leading-[1.55] text-ink-2" />
              </div>
            )}
          </div>
        ) : (
          <div className="flex items-center justify-center h-full text-ink-3 text-[13px]">
            {t('popupNoData')}
          </div>
        )}
      </div>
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
          {copied ? <><Check size={14} /> {t('copied')}</> : <><Copy size={14} /> {t(translation?.improved ? 'popupCopyText' : 'popupCopy')}</>}
        </button>
      </div>
    </div>
  );
}
