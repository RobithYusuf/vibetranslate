import { useState } from 'react';
import { ChevronRight, X } from 'lucide-react';
import { useI18n } from '@/i18n';
import { useAppStore } from '@/stores/appStore';
import { MAX_QUICK_PHRASE, MAX_QUICK_TEXT, MAX_QUICK_TEXTS, type QuickText } from '@/utils/quickTexts';
import { btnPrimary, fieldClass } from './ui';

const small = 'min-w-0 rounded-[5px] border border-transparent bg-group-2 px-2 text-[12px] text-ink outline-none focus:border-accent';

/** "My email" said, the address written: phrases of the user's own (utils/quickTexts.ts). */
export default function QuickTexts() {
  const { t } = useI18n();
  const list = useAppStore((s) => s.prefs.quickTexts);
  const setPref = useAppStore((s) => s.setPref);
  const [open, setOpen] = useState(false);
  const [phrase, setPhrase] = useState('');
  const [text, setText] = useState('');
  const change = (i: number, part: Partial<QuickText>) => setPref('quickTexts', list.map((q, j) => (j === i ? { ...q, ...part } : q)));
  const ready = phrase.trim() && text.trim() && list.length < MAX_QUICK_TEXTS;
  const add = () => {
    if (!ready) return;
    setPref('quickTexts', [{ phrase: phrase.trim(), text: text.trim() }, ...list]);
    setPhrase('');
    setText('');
  };
  return (
    <div>
      <button type="button" onClick={() => setOpen((v) => !v)} aria-expanded={open} className="flex min-h-[44px] w-full items-center gap-3 px-3.5 py-2.5 text-left">
        <span className="min-w-0 flex-1">
          <span className="block text-[13px] leading-[1.35] text-ink">{t('quickTexts')}{list.length > 0 && <span className="text-ink-2"> ({list.length})</span>}</span>
          {!open && <span className="mt-0.5 block text-[11.5px] leading-[1.45] text-ink-2">{t('quickTextsShort')}</span>}
        </span>
        <ChevronRight size={14} className={`text-ink-3 transition-transform ${open ? 'rotate-90' : ''}`} />
      </button>
      {open && (
        <div className="space-y-2 px-3.5 pb-3">
          <p className="text-[11.5px] text-ink-2 text-pretty">{t('quickTextsDesc')}</p>
          <div className="flex items-start gap-2">
            <input value={phrase} onChange={(e) => setPhrase(e.target.value)} maxLength={MAX_QUICK_PHRASE} placeholder={t('quickTextsPhrase')} aria-label={t('quickTextsPhrase')} className={`${fieldClass} min-w-0 flex-[2]`} />
            <span className="pt-1 text-ink-3">→</span>
            <textarea
              value={text}
              onChange={(e) => setText(e.target.value)}
              onKeyDown={(e) => { if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) add(); }}
              maxLength={MAX_QUICK_TEXT}
              rows={text.includes('\n') ? 3 : 1}
              placeholder={t('quickTextsText')}
              aria-label={t('quickTextsText')}
              className={`${fieldClass} !h-auto min-h-[28px] min-w-0 flex-[3] resize-none py-[4px] leading-[1.4]`}
            />
            <button type="button" disabled={!ready} onClick={add} aria-label={t('quickTextsAdd')} title={t('quickTextsAdd')} className={`${btnPrimary} w-7 !px-0`}>+</button>
          </div>
          {list.length > 0 && (
            <div className="max-h-56 space-y-1 overflow-y-auto pr-1">
              {list.map((q, i) => (
                <div key={i} className="flex items-start gap-2 text-[12px]">
                  <input value={q.phrase} onChange={(e) => change(i, { phrase: e.target.value })} maxLength={MAX_QUICK_PHRASE} aria-label={t('quickTextsPhrase')} className={`${small} h-6 flex-[2]`} />
                  <span className="pt-0.5 text-ink-3">→</span>
                  <textarea value={q.text} onChange={(e) => change(i, { text: e.target.value })} maxLength={MAX_QUICK_TEXT} rows={Math.min(4, q.text.split('\n').length)} aria-label={t('quickTextsText')} className={`${small} flex-[3] resize-none py-[4px] leading-[16px]`} />
                  <button type="button" onClick={() => setPref('quickTexts', list.filter((_, j) => j !== i))} title={t('voiceDictRemove')} aria-label={t('voiceDictRemove')} className="p-1 text-ink-3 transition-colors hover:text-danger"><X size={13} /></button>
                </div>
              ))}
            </div>
          )}
        </div>
      )}
    </div>
  );
}
