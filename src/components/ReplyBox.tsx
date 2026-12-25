import { useCallback, useEffect, useRef, useState } from 'react';
import { writeText } from '@tauri-apps/plugin-clipboard-manager';
import { Check, Copy, Reply } from 'lucide-react';
import ReadableText from '@/components/ReadableText';
import { useI18n, type TranslationKey } from '@/i18n';
import { currentEngine } from '@/services/currentEngine';
import { diag, errorKind } from '@/services/diag';
import { translateText } from '@/services/openai';
import { MAX_TRANSLATE_CHARS } from '@/utils/constants';
import { failureNote } from '@/utils/failure';
import { isMac, languageName } from '@/utils/helpers';

/**
 * An answer to the text above it, in the language that is written in: typed in one's own, and
 * translated onto the clipboard. Where it belongs is another app's text field, so pasting it is
 * left to the user.
 */
export default function ReplyBox({ lang }: { lang: string }) {
  const { t, language } = useI18n();
  const [open, setOpen] = useState(false);
  const [mine, setMine] = useState('');
  const [theirs, setTheirs] = useState('');
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<TranslationKey | null>(null);
  const [pressed, setPressed] = useState(false);
  const field = useRef<HTMLTextAreaElement>(null);
  const run = useRef<AbortController | null>(null);
  useEffect(() => () => run.current?.abort(), []);
  useEffect(() => { if (open) field.current?.focus(); }, [open]);
  // As tall as what is typed, up to six lines.
  useEffect(() => {
    const el = field.current;
    if (!el) return;
    el.style.height = 'auto';
    el.style.height = `${Math.min(el.scrollHeight + 2, 146)}px`;
  }, [mine, open]);

  const name = languageName(lang, language);
  const send = useCallback(async () => {
    const text = mine.trim();
    if (!text || busy) return;
    const now = run.current = new AbortController();
    setBusy(true);
    setProblem(null);
    try {
      const { translatedText } = await translateText({ text, sourceLang: 'auto', targetLang: lang, ...(await currentEngine()), signal: now.signal });
      if (now.signal.aborted) return;
      setTheirs(translatedText);
      await writeText(translatedText);
      diag('translate', `reply chars=${text.length}->${translatedText.length} into ${lang}`);
    } catch (e) {
      if (now.signal.aborted) return;
      const msg = e instanceof Error ? e.message : String(e);
      diag('translate', `reply failed: ${errorKind(msg)}`);
      setProblem(failureNote(msg));
    } finally {
      if (run.current === now) setBusy(false);
    }
  }, [mine, busy, lang]);

  if (!open) {
    return (
      <button type="button" onClick={() => setOpen(true)} className="vt-press mt-4 flex h-8 items-center gap-1.5 rounded-[7px] border border-line-strong bg-field px-3 text-[13px] text-ink shadow-control hover:bg-group-2">
        <Reply size={14} className="text-ink-2" /> {t('replyOpen').replace('{lang}', name)}
      </button>
    );
  }
  return (
    <div className="vt-fade mt-4 border-t border-line pt-3.5">
      <label htmlFor="vt-reply" className="text-[12px] font-semibold text-ink-2">{t('replyOpen').replace('{lang}', name)}</label>
      <textarea
        id="vt-reply"
        ref={field}
        value={mine}
        maxLength={MAX_TRANSLATE_CHARS}
        onChange={(e) => setMine(e.target.value)}
        onKeyDown={(e) => {
          // Enter also ends a word that is being composed (Japanese, Chinese): that is not sending.
          // Safari's engine has already ended the composing by then, and only the number tells.
          if (e.key !== 'Enter' || e.shiftKey || e.nativeEvent.isComposing || e.keyCode === 229) return;
          e.preventDefault();
          void send();
        }}
        rows={2}
        placeholder={t('replyPlaceholder')}
        className="mt-1.5 block w-full resize-none rounded-[8px] border border-line-strong bg-field px-3 py-2 text-[14px] leading-[1.5] text-ink outline-none placeholder:text-ink-3 focus:border-accent focus:ring-[3px] focus:ring-accent/20"
      />
      {problem && <p role="alert" className="vt-fade mt-2 rounded-[8px] bg-danger/10 px-3 py-2 text-[12px] leading-[1.45] text-danger">{t(problem)}</p>}
      {theirs ? (
        <div aria-live="polite" className={`mt-2.5 rounded-[8px] bg-accent-soft px-3 py-2.5 ${busy ? 'vt-shimmer opacity-60' : ''}`}>
          <ReadableText text={theirs} className="text-[15px] leading-[1.55] text-ink" />
          <p className="mt-1.5 text-[12px] leading-[1.45] text-ink-2">{isMac() ? t('replyCopied') : t('replyCopied').replace('⌘V', 'Ctrl+V')}</p>
        </div>
      ) : null}
      <div className="mt-2.5 flex items-center justify-end gap-2">
        {theirs && (
          <button
            type="button"
            onClick={() => {
              void writeText(theirs);
              setPressed(true);
              setTimeout(() => setPressed(false), 1200);
            }}
            className="vt-press flex h-8 items-center gap-1.5 rounded-[7px] border border-line-strong bg-field px-3 text-[13px] text-ink shadow-control hover:bg-group-2"
          >
            {pressed ? <Check size={14} /> : <Copy size={14} className="text-ink-2" />} {t('replyCopy')}
          </button>
        )}
        <button type="button" onClick={() => void send()} disabled={busy || !mine.trim()} className="vt-press h-8 rounded-[7px] bg-accent px-3.5 text-[13px] font-medium text-accent-on hover:bg-accent-hover disabled:opacity-50">
          {t(busy ? 'loadingTranslating' : 'replyTranslate')}
        </button>
      </div>
    </div>
  );
}
