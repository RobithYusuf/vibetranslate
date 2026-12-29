import { useEffect, useRef, useState } from 'react';
import { ArrowRight, ExternalLink } from 'lucide-react';
import { invoke } from '@tauri-apps/api/core';
import { useI18n, type TranslationKey } from '@/i18n';
import Select from '@/components/Select';
import { count } from '@/services/counts';
import { diag, errorKind } from '@/services/diag';
import { documentNeeds, lookInto, translateFile, type OpenDocument } from '@/services/documentTranslation';
import type { DocumentInfo, TranslatedDocument } from '@/services/documents/types';
import { engineInUse } from '@/services/engine';
import { downloadModels, missingModels, type ModelNeed } from '@/services/models';
import { useAppStore } from '@/stores/appStore';
import { AI_PROVIDERS, LANGUAGES } from '@/utils/constants';
import { languageName } from '@/utils/helpers';
import { guessLanguage } from '@/utils/language';
import FilePreview from './FilePreview';
import { Work, useSaving, type Doing } from './FilesTab';
import { Row, Segmented, btnPrimary, btnSecondary } from './ui';

type Stage =
  | { is: 'reading' } | { is: 'ready' } | { is: 'downloading'; part: number } | { is: 'translating'; part: number }
  | { is: 'done'; made: TranslatedDocument } | { is: 'failed'; note: TranslationKey; again: boolean };

/** Codes of the document engine (services/documents/types.ts), in words. */
const FAILURES: Record<string, TranslationKey> = {
  'doc-type': 'filesUnreadable', 'doc-too-big': 'filesTooBig', 'doc-damaged': 'filesDamaged', 'doc-password': 'filesPassword', 'doc-no-text': 'filesNoText',
  'doc-font': 'filesNoDownload', 'doc-translate': 'filesNotTranslated',
};
const NOTES: Record<string, TranslationKey> = {
  'text-small': 'filesNoteSmall', 'text-unreadable': 'filesNoteUnreadable', 'pages-scanned': 'filesNoteScan',
  'letters-missing': 'filesNoteLetters', 'text-kept': 'filesNoteKept', 'form-kept': 'filesNoteForm',
};
const codeOf = (e: unknown): string => (e && typeof e === 'object' && 'code' in e ? String(e.code) : '');

/** A whole document in another language, with its layout kept (services/documents). `into`: the
 *  language that was chosen before the file was. */
export default function DocumentCard({ file, into, onDoing }: { file: File; into: string | null; onDoing: (what: Doing) => void }) {
  const { t, language } = useI18n();
  const { targetLang, provider, apiKeys } = useAppStore();
  const [stage, setStage] = useState<Stage>({ is: 'reading' });
  const [info, setInfo] = useState<DocumentInfo | null>(null);
  const [from, setFrom] = useState('');
  const [to, setTo] = useState(into ?? targetLang);
  const wanted = useRef(into);
  const [wantsOwn, setWantsOwn] = useState(false);
  const [need, setNeed] = useState<ModelNeed[]>([]);
  const doc = useRef<OpenDocument | null>(null);
  const work = useRef<AbortController | null>(null);
  const { save, note, saved } = useSaving();
  const using = engineInUse(provider, apiKeys[provider]);
  const ownName = using === 'server' ? null : AI_PROVIDERS[using].name.split(' ')[0];
  const own = wantsOwn && ownName !== null; // the key may be gone meanwhile

  useEffect(() => {
    let over = false;
    lookInto(file).then((r) => {
      if (over) return;
      if (!r.info.textFound) return setStage({ is: 'failed', note: 'filesNoText', again: false });
      doc.current = r.doc;
      setInfo(r.info);
      const guess = guessLanguage(r.info.sample) ?? 'en';
      setFrom(guess);
      // Into the language it is in already makes no sense: then the other of the two most used here.
      // Not when somebody chose it: then the page says that the two are the same.
      if (!wanted.current && guess === useAppStore.getState().targetLang) setTo(guess === 'en' ? 'id' : 'en');
      setStage({ is: 'ready' });
    }).catch((e) => {
      if (over) return;
      diag('files', `document not read: ${codeOf(e) || errorKind(String(e))}`);
      setStage({ is: 'failed', note: FAILURES[codeOf(e)] ?? 'filesDamaged', again: false });
    });
    return () => { over = true; work.current?.abort(); };
  }, [file]);

  useEffect(() => {
    let over = false;
    if (!from || !info) setNeed([]);
    else void missingModels(documentNeeds(info.kind, from, to, own)).then((m) => { if (!over) setNeed(m); }).catch(() => {});
    return () => { over = true; };
  }, [info, from, to, own]);

  const doing: Doing = stage.is === 'downloading' || stage.is === 'translating' ? 'working' : stage.is === 'done' && !saved ? 'holding' : 'idle';
  useEffect(() => { onDoing(doing); }, [doing, onDoing]);
  useEffect(() => () => onDoing('idle'), [onDoing]);

  const start = async () => {
    if (!doc.current) return;
    const control = new AbortController();
    work.current = control;
    const t0 = performance.now();
    let step: TranslationKey = 'filesNoDownload';
    try {
      if (need.length) {
        setStage({ is: 'downloading', part: 0 });
        await downloadModels(need, (part) => { if (!control.signal.aborted) setStage({ is: 'downloading', part }); });
        if (control.signal.aborted) return;
        setNeed([]);
      }
      step = 'filesFailed';
      count('filePdf');
      setStage({ is: 'translating', part: 0 });
      const made = await translateFile(doc.current, { from, to, own, signal: control.signal, onPart: (part) => { if (!control.signal.aborted) setStage({ is: 'translating', part }); } });
      if (control.signal.aborted) return;
      diag('files', `document of ${info?.pages} pages, ${info?.characters} characters (${info?.kind}, ${from}-${to}) in ${Math.round((performance.now() - t0) / 1000)}s ${made.warnings.join(' ')}`);
      setStage({ is: 'done', made });
    } catch (e) {
      if (control.signal.aborted) return;
      diag('files', `document failed: ${codeOf(e) || errorKind(String(e))}`);
      setStage({ is: 'failed', note: FAILURES[codeOf(e)] ?? step, again: true });
    }
  };
  const cancel = () => {
    work.current?.abort();
    setStage({ is: 'ready' });
  };
  // In the app that opens such files on this computer. A copy: the file is still to be saved.
  const [notOpened, setNotOpened] = useState(false);
  const open = (made: TranslatedDocument) => {
    setNotOpened(false);
    void invoke('open_made_file', made.bytes, { headers: { name: encodeURIComponent(made.name) } }).catch((e) => {
      diag('files', `not opened: ${errorKind(String(e))}`);
      setNotOpened(true);
    });
  };

  const mb = need.reduce((n, m) => n + m.mb, 0);
  const languages = LANGUAGES.filter((l) => l.code !== 'auto').map((l) => ({ value: l.code as string, label: languageName(l.code, language) }));
  const about = info && [
    info.kind === 'pdf' ? t(info.pages === 1 ? 'filesPage' : 'filesPages').replace('{n}', String(info.pages)) : '',
    t('filesCharacters').replace('{n}', info.characters.toLocaleString(language)),
  ].filter(Boolean).join(' · ');
  return (
    <>
      {stage.is === 'reading' && <Work words={t('filesReading')} part={null} />}
      {(stage.is === 'ready' || (stage.is === 'failed' && stage.again)) && (
        <div className="divide-y divide-line">
          <Row
            title={t('filesLanguages')}
            desc={about}
            aside={(
              <>
                <Select ariaLabel={t('fromLang')} value={from} onChange={setFrom} options={languages} className="w-[150px]" maxHeight={260} minWidth={140} searchable />
                <ArrowRight size={14} aria-hidden="true" className="text-ink-3" />
                <Select ariaLabel={t('toLang')} value={to} onChange={setTo} options={languages} className="w-[150px]" maxHeight={260} minWidth={140} searchable />
              </>
            )}
          />
          {ownName && (
            <Row
              title={t('filesBy')}
              desc={t(own ? 'filesByOwnDesc' : 'filesByHereDesc').replace('{name}', ownName)}
              aside={<Segmented<'here' | 'own'> value={own ? 'own' : 'here'} onChange={(v) => setWantsOwn(v === 'own')} options={[{ value: 'here', label: t('filesByHere') }, { value: 'own', label: ownName }]} className="w-[230px]" />}
            />
          )}
          <div className="flex flex-wrap items-center gap-x-3.5 gap-y-2 px-3.5 py-3">
            <button type="button" disabled={!from || from === to} onClick={() => void start()} className={btnPrimary}>{t('filesTranslate')}</button>
            <span className={`min-w-0 flex-1 text-[12px] leading-[1.45] ${stage.is === 'failed' || from === to ? 'text-warn' : 'text-ink-2'}`}>
              {from === to ? t('langSame') : stage.is === 'failed' ? t(stage.note) : mb ? t('filesNeeds').replace('{mb}', String(mb)) : ''}
            </span>
          </div>
        </div>
      )}
      {stage.is === 'failed' && !stage.again && <p className="px-3.5 py-3.5 text-[13px] leading-[1.5] text-ink">{t(stage.note)}</p>}
      {stage.is === 'downloading' && <Work key="d" words={t('filesDownloading')} part={stage.part} onCancel={cancel} />}
      {stage.is === 'translating' && <Work key="t" words={t('filesTranslating')} part={stage.part} onCancel={cancel} />}
      {stage.is === 'done' && (
        <div className="space-y-2.5 px-3.5 py-3.5">
          <div className="flex items-center gap-3">
            <div className="min-w-0 flex-1">
              <div className="text-[13px] font-medium text-ink">{t('filesReady')}</div>
              <div className="mt-0.5 truncate text-[12px] text-ink-2" title={stage.made.name}>{stage.made.name}</div>
            </div>
            <button type="button" onClick={() => open(stage.made)} className={btnSecondary}><ExternalLink size={13} />{t('filesOpenIn')}</button>
            <button type="button" onClick={() => void save(stage.made.name, stage.made.bytes)} className={btnPrimary}>{t('filesSave')}</button>
          </div>
          {notOpened && <p className="text-[12px] text-warn">{t('filesNotOpened')}</p>}
          {note}
          {stage.made.warnings.length > 0 && (
            <ul className="space-y-1 text-[12px] leading-[1.45] text-ink-2">
              {stage.made.warnings.filter((w) => w in NOTES).map((w) => <li key={w}>{t(NOTES[w])}</li>)}
            </ul>
          )}
          {info && doc.current && <FilePreview kind={info.kind} made={stage.made} original={doc.current} />}
        </div>
      )}
    </>
  );
}
