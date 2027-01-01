import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { emit, listen } from '@tauri-apps/api/event';
import { invoke } from '@tauri-apps/api/core';
import { ArrowRight, Check, ChevronDown, ChevronRight, CircleAlert, Copy, Crop, Languages, Maximize2, RotateCcw, ScanText, Square, TextCursorInput, Volume2, X } from 'lucide-react';
import { writeText } from '@tauri-apps/plugin-clipboard-manager';
import { LANGUAGES, LANGUAGE_MAP } from '@/utils/constants';
import { diag, errorKind } from '@/services/diag';
import { enhanceText, translateText } from '@/services/openai';
import ReadableText from '@/components/ReadableText';
import { VoiceBloom } from '@/components/VoiceBloom';
import { awake } from '@/utils/clock';
import ReplyBox from '@/components/ReplyBox';
import { currentEngine } from '@/services/currentEngine';
import { readAloud, stopReading } from '@/services/readAloud';
import { recordHistory } from '@/services/history';
import { openPopup, type PopupData } from '@/services/popup';
import type { Landed } from '@/services/keyboard';
import { useI18n, type TranslationKey } from '@/i18n';
import { failureNote } from '@/utils/failure';
import { isMac, languageName, readsAloud } from '@/utils/helpers';
import Bird from '@/skins/Bird';
import PopupScene, { night } from '@/skins/PopupScene';
import { useSkin } from '@/skins/useSkin';
import { step } from '@/utils/made';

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

/** The bar with the languages and the one with the buttons. */
const BARS = 46 + 57;

export default function TranslationPopup() {
  const [skin] = useSkin();
  // Words on the picture of a theme stand on a dark ground of their own.
  const onPicture = skin === 'emerald' ? '' : 'rounded-[6px] bg-black/45 px-2 py-1 text-ink';
  const { t, language } = useI18n();
  const [data, setData] = useState<PopupData | null>(null); // null: nothing yet, or closed
  const [selectedTargetLang, setSelectedTargetLang] = useState<string>('en');
  const [isRetranslating, setIsRetranslating] = useState(false);
  const [failedLang, setFailedLang] = useState(''); // a language picked here that could not be translated to
  const [copied, setCopied] = useState(false); // what is shown is what is on the clipboard
  const [showLangDropdown, setShowLangDropdown] = useState(false);
  const dropdownRef = useRef<HTMLDivElement>(null);
  const retranslateIdRef = useRef(0); // bumped per re-translate AND per incoming result
  // The screenshot a translation came from: an object URL for its bytes, and which capture
  // it is (the result is sent more than once; the picture is fetched once).
  const [shotUrl, setShotUrl] = useState<string | null>(null);
  const shotIdRef = useRef(0);
  const [pictured, setPictured] = useState(false); // it is on the page, or will not come
  const pageRef = useRef<HTMLDivElement>(null);
  const innerRef = useRef<HTMLDivElement>(null);
  const [zoomed, setZoomed] = useState(false);
  const [showOriginal, setShowOriginal] = useState(false);

  // Target languages (exclude 'auto')
  const targetLanguages = LANGUAGES.filter(l => l.code !== 'auto');

  useEffect(() => {
    const receive = (result: PopupData) => {
      diag('ui', result.stage ? `popup ${result.stage}` : `popup filled chars=${result.translated.length}`);
      retranslateIdRef.current++; // a re-translate still in flight must not overwrite this
      setIsRetranslating(false);
      setData(result);
      setSelectedTargetLang(result.targetLang);
      setFailedLang('');
      setCopied(!!result.copied);
      setShowOriginal(false);
      const shot = result.shot?.preview ? result.shot : undefined;
      if ((shot?.id ?? 0) !== shotIdRef.current) {
        shotIdRef.current = shot?.id ?? 0;
        setZoomed(false);
        setShotUrl(null);
        setPictured(false);
        if (shot) {
          const id = shot.id;
          invoke<ArrayBuffer>('screenshot_preview')
            .then((buf) => {
              if (shotIdRef.current === id) setShotUrl(URL.createObjectURL(new Blob([buf], { type: 'image/png' })));
            })
            .catch(() => { if (shotIdRef.current === id) setPictured(true); /* a bonus: the translation stands without it */ });
        }
      }
      if (!result.improved && !result.stage) cacheTranslation(`${result.original}_${result.targetLang}`, result.translated);
    };

    let gone = false;
    const unlisten = listen<PopupData>('translation-result', (event) => receive(event.payload));
    // Closed: empty for the next text, which otherwise began with a glimpse of this one.
    const unClosed = listen('popup-closed', () => {
      retranslateIdRef.current++;
      shotIdRef.current = 0;
      setData(null);
      setShotUrl(null);
      setZoomed(false);
      setIsRetranslating(false);
      setShowLangDropdown(false);
    });
    // The result this window was opened for, which may be older than the listener above.
    void unlisten
      .then(() => invoke<PopupData | null>('popup_result'))
      .then((result) => { if (result && !gone) receive(result); })
      .catch(() => { /* the event brings it too */ });

    return () => {
      gone = true;
      unlisten.then(fn => fn());
      unClosed.then(fn => fn());
    };
  }, []);

  // As tall as the text: a sentence in a window made for a page left three quarters of it empty.
  // Once the user has changed the size it is theirs, for as long as this window lives.
  const theirs = useRef(false);
  const asked = useRef(0); // the height asked for last
  const fitted = useRef({ width: window.innerWidth, height: 0 });
  const fit = useCallback(() => {
    const inner = innerRef.current;
    const page = pageRef.current;
    if (!inner || !page || theirs.current) return;
    // The picture is on its way: the window was opened with room for it.
    if (data?.shot && !pictured && (data.shot.preview || data.stage === 'reading')) return;
    const pad = getComputedStyle(page);
    // Measured without a scroll bar: it takes room (Windows), the picture beside it gets smaller,
    // and the window made for that needed the bar for good.
    page.style.overflowY = 'hidden';
    const tall = inner.getBoundingClientRect().height;
    page.style.overflowY = '';
    const height = Math.ceil(BARS + tall + parseFloat(pad.paddingTop) + parseFloat(pad.paddingBottom));
    if (Math.abs(height - asked.current) < 2) return;
    asked.current = height;
    void invoke<number>('popup_fit', { height }).then((now) => { fitted.current.height = now; }).catch(() => { /* it scrolls */ });
  }, [data, pictured]);
  useLayoutEffect(fit);
  // Without a render too: the text gets taller when its font arrives a moment later.
  const shows = data !== null;
  useEffect(() => {
    if (!innerRef.current) return;
    const watch = new ResizeObserver(fit);
    watch.observe(innerRef.current);
    return () => watch.disconnect();
  }, [fit, shows]);
  useEffect(() => {
    const onResize = () => {
      const { width, height } = fitted.current;
      if (!height) return;
      const by = Math.max(Math.abs(window.innerWidth - width), Math.abs(window.innerHeight - height));
      // Our own change arrives a moment before or after its answer: only what is still so then is
      // the user's doing.
      if (by > 2) setTimeout(() => {
        const f = fitted.current;
        if (Math.abs(window.innerWidth - f.width) > 2 || Math.abs(window.innerHeight - f.height) > 2) theirs.current = true;
      }, 400);
    };
    window.addEventListener('resize', onResize);
    return () => window.removeEventListener('resize', onResize);
  }, []);

  // A new text is read from its beginning, not from where the last one was left.
  useEffect(() => { pageRef.current?.scrollTo(0, 0); }, [data?.translated, data?.original]);
  useEffect(awake, [data]);

  // Each picture's object URL is released when the next one (or none) replaces it.
  useEffect(() => () => { if (shotUrl) URL.revokeObjectURL(shotUrl); }, [shotUrl]);

  /** Closed while it was still at work: then that is not wanted any more either. */
  const working = data?.stage === 'reading' || data?.stage === 'translating';
  const handleClose = useCallback(async () => {
    if (working) await emit('translation-cancel');
    await invoke('hide_popup');
  }, [working]);

  // Esc, once the window has the keyboard: the menu first, then the enlarged picture, then the window.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      if (showLangDropdown) setShowLangDropdown(false);
      else if (zoomed) setZoomed(false);
      else void handleClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [zoomed, showLangDropdown, handleClose]);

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

  /** Translate the text again, here: another language was picked, or the first try failed. */
  const translateAgain = useCallback(async (newLang: string) => {
    if (!data?.original) return;
    const failed = data.stage === 'failed';
    const improve = failed && !!data.improved; // the first try was not a translation, nor is this
    setSelectedTargetLang(newLang);
    setShowLangDropdown(false);
    setCopied(false);
    setFailedLang('');

    const show = (translated: string) => setData({ ...data, translated, targetLang: newLang, improved: improve || undefined, stage: undefined, note: undefined });
    const cacheKey = `${data.original}_${newLang}`;
    const cached = translationCache.get(cacheKey);
    if (cached && !improve) return show(cached);

    setIsRetranslating(true);
    const requestId = ++retranslateIdRef.current;
    try {
      const asked = performance.now();
      const result = await (improve ? enhanceText : translateText)({
        text: data.original,
        sourceLang: data.sourceLang,
        targetLang: newLang,
        ...(await currentEngine()),
      });
      // A newer translation (or another language pick) arrived while this one was in flight.
      if (requestId !== retranslateIdRef.current) return;
      if (!improve) cacheTranslation(cacheKey, result.translatedText);
      show(result.translatedText);
      if (failed && data.from) {
        const last = step(improve ? 'improved' : 'translated', result.who, asked);
        recordHistory({ ...data.from, source: data.original, result: result.translatedText, sourceLang: data.sourceLang, targetLang: newLang, made: [...(data.from.made ?? []), last] }, [last]);
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      diag('translate', `in the popup failed: ${errorKind(msg)}`);
      if (requestId !== retranslateIdRef.current) return;
      setSelectedTargetLang(data.targetLang);
      if (failed) setData({ ...data, note: failureNote(msg) });
      else setFailedLang(newLang); // the menu jumping back by itself looked like the click was ignored
    } finally {
      if (requestId === retranslateIdRef.current) setIsRetranslating(false);
    }
  }, [data]);

  const pickLanguage = (lang: string) => {
    if (!data || (lang === selectedTargetLang && !data.improved && !data.stage)) setShowLangDropdown(false);
    else void translateAgain(lang);
  };

  const [pressed, setPressed] = useState(false); // the copy button, just now
  const handleCopy = async () => {
    if (!data?.translated) return;
    await writeText(data.translated);
    setCopied(true);
    setPressed(true);
    setTimeout(() => setPressed(false), 1200);
  };

  // Which way an answer goes: into the language this was written in, not the one it was set to.
  const [spoken, setSpoken] = useState({ text: '', lang: '' });
  const read = data?.original ?? '';
  useEffect(() => {
    if (!read) return;
    let gone = false;
    void invoke<string>('text_language', { text: read.slice(0, 2000) }).catch(() => '').then((lang) => { if (!gone) setSpoken({ text: read, lang }); });
    return () => { gone = true; };
  }, [read]);
  const writtenIn = spoken.text === read && LANGUAGE_MAP[spoken.lang] ? spoken.lang : data?.sourceLang ?? 'auto';
  const canReply = !!data?.translated && !data.stage && !data.improved && writtenIn !== 'auto' && writtenIn !== selectedTargetLang;

  // Reading aloud, with the computer's own voice; it ends with the window and with another text.
  const [reading, setReading] = useState(false);
  const readingRef = useRef(false);
  const [mute, setMute] = useState<TranslationKey | null>(null);
  const shown = data?.translated ?? '';
  useEffect(() => {
    setMute(null);
    return () => { if (readingRef.current) void stopReading(); };
  }, [shown]);
  const toggleReading = async () => {
    if (readingRef.current) return void stopReading();
    readingRef.current = true;
    setReading(true);
    const how = await readAloud(shown, selectedTargetLang);
    readingRef.current = false;
    setReading(false);
    setMute(how === 'novoice' ? 'leNoVoice' : how === 'failed' ? 'leVoiceFailed' : null);
  };

  const [replacing, setReplacing] = useState(false);
  const handleReplace = async () => {
    if (!data?.translated || replacing) return;
    setReplacing(true);
    // It is on the clipboard either way, so nothing is lost when there is no field to take it.
    const back = (note: PopupData['note']) => openPopup({ ...data, copied: true, replaceable: false, note });
    try {
      const landed = await invoke<Landed>('paste_from_popup', { text: data.translated });
      if (landed === 'untaken') await back('popupNotReplaced');
    } catch {
      await writeText(data.translated).catch(() => {});
      await back('lePaste');
    } finally {
      setReplacing(false);
    }
  };

  const retake = async () => {
    await handleClose(); // what it was doing is not wanted any more
    await invoke('retake_screenshot');
  };

  const targetLangName = languageName(selectedTargetLang, language);
  const failed = data?.stage === 'failed' && !isRetranslating;
  const busy = working || isRetranslating;
  const nothingRead = failed && !data?.original;
  // While it is being translated the text itself stands where its translation will come.
  const waiting = !!data && !data.translated;
  const lookingAt = data?.stage === 'reading' || (waiting && !data.original);
  const noteText = data?.note
    ? (isMac() ? t(data.note) : t(data.note).replace('⌘V', 'Ctrl+V')).replace('{lang}', targetLangName)
    : '';
  const original = data?.original ?? '';

  // Result-led: the translation is the first thing you read; the original sits under it.
  return (
    <div className="h-screen w-screen bg-group text-ink flex flex-col overflow-hidden">
      {/* Language bar: source (static) → target (menu) */}
      <div data-tauri-drag-region {...night(skin)} className={`relative isolate z-10 h-[46px] shrink-0 bg-window text-ink border-b border-line flex items-center justify-center gap-2.5 ${isMac() ? 'px-[76px]' : 'px-4'}`}>
        <PopupScene fade="bar" sky className="-z-10 opacity-75" />
        {skin !== 'emerald' && <Bird skin={skin} className="absolute right-[46px] top-[1px] w-[58px] max-[430px]:hidden" />}
        {data?.improved ? (
          <>
            <span data-tauri-drag-region className={`min-w-0 truncate text-[13px] ${onPicture || 'text-ink-2'}`}>{t('popupImproved')}</span>
            {data.translated && (
              <button
                onClick={() => pickLanguage(data.targetLang)}
                disabled={busy}
                className="vt-press flex h-7 shrink-0 items-center gap-1.5 rounded-control border border-line-strong bg-field px-2.5 text-[13px] font-semibold text-ink shadow-control hover:border-ink-3/60 disabled:opacity-60"
              >
                <Languages size={13} className="text-accent" />
                {t('popupTranslateTo').replace('{lang}', languageName(data.targetLang, language))}
              </button>
            )}
          </>
        ) : data && (
          <>
            <span data-tauri-drag-region className={`text-[13px] ${onPicture || 'text-ink-2'}`}>{data.sourceLang === 'auto' ? t('autoDetect') : languageName(data.sourceLang, language)}</span>
            <ArrowRight size={14} className={onPicture ? 'text-ink' : 'text-ink-3'} />
            <div className="relative" ref={dropdownRef}>
              <button
                onClick={() => setShowLangDropdown(!showLangDropdown)}
                disabled={busy || !original}
                aria-haspopup="listbox"
                aria-expanded={showLangDropdown}
                className={`flex items-center gap-1.5 h-7 pl-2.5 pr-2 rounded-control bg-field border text-[13px] font-semibold text-ink shadow-control transition-colors ${
                  showLangDropdown ? 'border-accent ring-[3px] ring-accent/20' : 'border-line-strong enabled:hover:border-ink-3/60'
                }`}
              >
                {targetLangName}
                <ChevronDown size={14} className="text-ink-2" />
              </button>

              {showLangDropdown && (
                <div role="listbox" className="vt-pop-down absolute top-full left-1/2 -ml-[88px] mt-1.5 w-44 bg-field rounded-[8px] shadow-pop p-1 z-50 overflow-auto" style={{ maxHeight: 'min(16rem, calc(100vh - 56px))' }}>
                  {targetLanguages.map((lang) => {
                    const on = lang.code === selectedTargetLang;
                    return (
                      <button
                        key={lang.code}
                        role="option"
                        aria-selected={on}
                        onClick={() => pickLanguage(lang.code)}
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
        {shown && !failed && readsAloud() && (
          <button
            type="button"
            onClick={() => void toggleReading()}
            disabled={busy}
            aria-pressed={reading}
            title={t(reading ? 'popupStopReading' : 'readAloudLabel')}
            aria-label={t(reading ? 'popupStopReading' : 'readAloudLabel')}
            className={`vt-press vt-fade absolute right-3 top-[9px] grid h-7 w-7 place-items-center rounded-control transition-colors disabled:opacity-50 ${reading ? 'bg-accent-soft text-accent-ink' : onPicture ? 'bg-black/45 text-ink hover:bg-black/60' : 'text-ink-2 hover:bg-ink/[0.06] hover:text-ink'}`}
          >
            {reading ? <Square size={12} fill="currentColor" /> : <Volume2 size={16} />}
          </button>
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
          {data && (
            // Lines no longer than the eye follows, however wide the window is made.
            <div ref={innerRef} className="mx-auto max-w-[660px]">
              {data.shot && (
                <div className="vt-fade mb-4">
                  {shotUrl && (
                    <button
                      onClick={() => setZoomed(true)}
                      title={t('popupZoomHint')}
                      className="group relative flex w-full justify-center rounded-[8px] border border-line bg-group-2 overflow-hidden p-2 cursor-zoom-in hover:border-accent transition-colors"
                    >
                      <img
                        src={shotUrl}
                        alt=""
                        onLoad={() => { diag('ui', 'popup picture shown'); setPictured(true); }}
                        onError={() => {
                          diag('ui', 'popup picture could not be shown');
                          setShotUrl(null); // no empty box
                          setPictured(true);
                        }}
                        className="max-h-[176px] max-w-full rounded-[4px]"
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
                      {[data.shot.app, new Date(data.shot.at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })]
                        .filter(Boolean)
                        .join(' · ')}
                    </span>
                    {data.shot.whole && !nothingRead && (
                      <button
                        onClick={() => void retake()}
                        title={t('popupPickAreaTip')}
                        className="vt-press ml-auto flex h-7 shrink-0 items-center gap-1.5 rounded-control border border-line-strong bg-field px-2.5 text-[12px] text-ink shadow-control hover:bg-group-2"
                      >
                        <Crop size={13} className="text-ink-2" /> {t('popupPickArea')}
                      </button>
                    )}
                  </div>
                </div>
              )}
              {failed ? (
                <div role="alert" className="vt-fade mb-4 last:mb-0 flex gap-2.5 rounded-[8px] bg-danger/10 px-3 py-2.5 text-[13px] leading-[1.45]">
                  <CircleAlert size={16} className="mt-[1px] shrink-0 text-danger" />
                  <span>
                    <span className="block font-semibold text-ink">{nothingRead ? noteText : t('popupFailed')}</span>
                    {nothingRead
                      ? data.note === 'leNoTextInPicture' && <span className="block text-ink-2">{t('popupNoTextHint')}</span>
                      : <span className="block text-ink-2">{noteText}</span>}
                  </span>
                </div>
              ) : failedLang ? (
                <p role="alert" className="vt-fade mb-3 rounded-[8px] bg-danger/10 px-3 py-2 text-[12px] leading-[1.45] text-danger">
                  {t('popupLangFailed').replace('{lang}', languageName(failedLang, language))}
                </p>
              ) : mute ? (
                <p role="alert" className="vt-fade mb-3 rounded-[8px] bg-group-2 px-3 py-2 text-[12px] leading-[1.45] text-ink-2">{t(mute)}</p>
              ) : noteText && (
                <p className="vt-fade mb-3 rounded-[8px] bg-group-2 px-3 py-2 text-[12px] leading-[1.45] text-ink-2">{noteText}</p>
              )}
              {lookingAt ? (
                !failed && (
                  <div aria-hidden="true" className="vt-shimmer space-y-3 py-1">
                    {['w-full', 'w-[92%]', 'w-[58%]'].map((w) => <div key={w} className={`h-3 rounded-full bg-line ${w}`} />)}
                  </div>
                )
              ) : waiting ? (
                <div key={original} className={failed ? 'text-ink-2' : 'vt-shimmer text-ink-3'}>
                  <ReadableText text={original} className={translationSize(original)} />
                </div>
              ) : (
                <>
                  <div
                    key={data.translated}
                    aria-live="polite"
                    className={`vt-swap text-ink ${isRetranslating ? 'vt-shimmer opacity-60' : ''}`}
                  >
                    <ReadableText text={data.translated} className={translationSize(data.translated)} />
                  </div>
                  {data.shot || isLong(original) ? (
                    <div className="vt-fade mt-4 pt-3 border-t border-line" style={{ animationDelay: '60ms' }}>
                      <button
                        onClick={() => setShowOriginal((v) => !v)}
                        aria-expanded={showOriginal}
                        className="flex items-center gap-1 text-[12px] font-semibold text-ink-2 hover:text-ink transition-colors"
                      >
                        <ChevronRight size={13} className={`transition-transform ${showOriginal ? 'rotate-90' : ''}`} />
                        {data.shot
                          ? t(showOriginal ? 'popupHideOriginal' : 'popupShowOriginal')
                          : t(showOriginal ? 'popupHideSource' : 'popupShowSource')}
                      </button>
                      {showOriginal && (
                        <div className="vt-fade mt-2.5">
                          <ReadableText text={original} className="text-[13.5px] leading-[1.6] text-ink-2" />
                        </div>
                      )}
                    </div>
                  ) : (
                    <div className="vt-fade mt-4 pt-3.5 border-t border-line flex gap-3" style={{ animationDelay: '60ms' }}>
                      <span className="shrink-0 text-[12px] font-semibold text-ink-2 pt-[1px]">{t('popupOriginal')}</span>
                      <ReadableText text={original} className="min-w-0 text-[13px] leading-[1.55] text-ink-2" />
                    </div>
                  )}
                  {canReply && <ReplyBox key={`${original}${writtenIn}`} lang={writtenIn} />}
                </>
              )}
            </div>
          )}
        </div>
      </div>

      {/* Footer: what it is doing, then what can be done with it */}
      <div className="h-[57px] shrink-0 px-4 bg-window border-t border-line flex items-center gap-2">
        <span role="status" className="mr-auto flex min-w-0 items-center gap-2 text-[13px] text-ink-2">
          {data && !failed && (
            <>
              <VoiceBloom done={!busy} size={20} checkClassName="text-accent" />
              <span key={`${busy}${copied}`} className={`truncate ${busy ? 'vt-shimmer' : 'vt-swap max-[430px]:hidden'}`}>
                {busy
                  ? t(lookingAt ? 'loadingReading' : data.improved && working ? 'loadingEnhancing' : 'loadingTranslating')
                  : t(copied ? 'popupCopied' : data.improved ? 'loadingDoneEnhance' : 'loadingDone')}
              </span>
            </>
          )}
        </span>
        <button
          onClick={() => void handleClose()}
          className="vt-press h-8 shrink-0 px-3.5 rounded-[7px] text-ink-2 text-[13px] hover:bg-ink/[0.06] hover:text-ink"
        >
          {t(working ? 'cancel' : 'updateClose')}
        </button>
        {failed ? (
          <button
            onClick={() => void (nothingRead ? retake() : translateAgain(selectedTargetLang))}
            className="vt-press h-8 shrink-0 px-4 rounded-[7px] bg-accent text-accent-on text-[13px] font-medium flex items-center gap-1.5 hover:bg-accent-hover"
          >
            {nothingRead ? <ScanText size={14} /> : <RotateCcw size={14} />} {t(nothingRead ? 'popupRetake' : 'popupRetry')}
          </button>
        ) : data?.translated && (
          <>
            {data.replaceable && (
              <button
                onClick={() => void handleReplace()}
                disabled={busy || replacing}
                title={t('popupReplaceTip')}
                className="vt-press vt-fade h-8 shrink-0 px-3.5 rounded-[7px] bg-field text-ink border border-line-strong shadow-control text-[13px] flex items-center gap-1.5 hover:bg-group-2 disabled:opacity-50"
              >
                <TextCursorInput size={14} className="text-ink-2" /> {t('popupReplace')}
              </button>
            )}
            <button
              onClick={() => void handleCopy()}
              disabled={busy}
              className="vt-press vt-fade h-8 shrink-0 px-4 rounded-[7px] bg-accent text-accent-on text-[13px] font-medium flex items-center gap-1.5 hover:bg-accent-hover disabled:opacity-50"
            >
              {pressed ? <Check size={14} /> : <Copy size={14} />} {t('popupCopy')}
            </button>
          </>
        )}
      </div>
    </div>
  );
}
