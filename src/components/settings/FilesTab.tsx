import { useEffect, useRef, useState, type DragEvent, type ReactNode } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { AudioLines, FileText, FileUp, ShieldCheck, X } from 'lucide-react';
import { useI18n } from '@/i18n';
import Select from '@/components/Select';
import { setBusy } from '@/services/busy';
import { useAppStore } from '@/stores/appStore';
import { LANGUAGES } from '@/utils/constants';
import { languageName } from '@/utils/helpers';
import DocumentCard from './DocumentCard';
import RecordingCard from './RecordingCard';
import { Row, Section, btnGhost, btnPrimary } from './ui';

const SOUND = /\.(mp3|m4a|m4b|aac|wav|ogg|oga|opus|flac|webm|weba|mp4|m4v|mov|3gp|3gpp|amr|aif|aiff|caf|wma)$/i;
const ACCEPT = '.pdf,.docx,.txt,.md,.srt,.vtt,.html,.htm,audio/*,video/*,.ogg,.oga,.opus,.m4a,.flac,.amr';

/** What is read on every system (tried with one file of each). Others may work too, and are taken. */
const KINDS = [
  { icon: FileText, title: 'filesDocs', desc: 'filesDocsDesc', not: 'filesDocsNot', kinds: ['PDF', 'Word .docx', '.txt', '.md', '.html', '.srt', '.vtt'] },
  { icon: AudioLines, title: 'filesSounds', desc: 'filesSoundsDesc', not: 'filesSoundsNot', kinds: ['MP3', 'M4A', 'WAV', 'AAC', 'FLAC', 'OGG', 'OPUS', 'MP4', 'WebM'] },
] as const;

/** The language files were last translated into, once somebody chose one here. */
const INTO = 'vt-files-into';
const languages = LANGUAGES.filter((l) => l.code !== 'auto').map((l) => l.code as string);
function lastInto(): string | null {
  try {
    const code = localStorage.getItem(INTO);
    return code && languages.includes(code) ? code : null;
  } catch {
    return null;
  }
}

/** Nothing to lose, at work, or done with something that was not saved or copied yet. */
export type Doing = 'idle' | 'working' | 'holding';

const hasFile = (e: DragEvent) => Array.from(e.dataTransfer.types).includes('Files');

/** A file dropped here comes back in another language, or, when it is a recording, as text. */
export default function FilesTab() {
  const { t, language } = useI18n();
  const targetLang = useAppStore((s) => s.targetLang);
  const [into, setInto] = useState(lastInto);
  const [file, setFile] = useState<{ file: File; key: number } | null>(null);
  const [over, setOver] = useState(false);
  const [doing, setDoing] = useState<Doing>('idle');
  const working = doing === 'working';
  const choose = useRef<HTMLInputElement>(null);

  // Settings closes for good a while after it was put away: not with a result nobody has yet.
  useEffect(() => { setBusy('files', doing !== 'idle'); }, [doing]);
  useEffect(() => () => setBusy('files', false), []);

  const chooseInto = (code: string) => {
    setInto(code);
    try { localStorage.setItem(INTO, code); } catch { /* it is asked again next time */ }
  };
  const take = (list: FileList | null) => {
    const f = list?.[0];
    if (f && !working) setFile({ file: f, key: Date.now() });
  };
  const drag = {
    onDragEnter: (e: DragEvent) => { if (hasFile(e)) { e.preventDefault(); setOver(!working); } },
    onDragOver: (e: DragEvent) => { if (hasFile(e)) e.preventDefault(); },
    onDrop: (e: DragEvent) => { if (hasFile(e)) { e.preventDefault(); setOver(false); take(e.dataTransfer.files); } },
  };
  // The pointer only moves again when nothing is dragged any more, wherever it was let go.
  useEffect(() => {
    if (!over) return;
    const end = () => setOver(false);
    window.addEventListener('pointermove', end);
    return () => window.removeEventListener('pointermove', end);
  }, [over]);
  const sound = file ? SOUND.test(file.file.name) || /^(audio|video)\//.test(file.file.type) : false;
  const Icon = sound ? AudioLines : FileText;

  return (
    <div {...drag} className="relative">
      <input ref={choose} type="file" accept={ACCEPT} className="hidden" onChange={(e) => { take(e.target.files); e.target.value = ''; }} />
      {over && (
        // Over what is there, which stays as it is, and the only thing the pointer meets.
        <div onDragLeave={() => setOver(false)} className="absolute inset-0 z-10 rounded-group bg-group">
          <div className="vt-fade pointer-events-none grid h-full place-items-center rounded-group border-[1.5px] border-dashed border-accent bg-accent-soft">
            <p className="flex items-center gap-2.5 text-[17px] font-semibold tracking-[-0.01em] text-ink"><FileUp size={22} className="text-tile-purple" />{t('filesRelease')}</p>
          </div>
        </div>
      )}
      {!file ? (
        <div className="space-y-5">
          <div className="grid min-h-[230px] place-items-center rounded-group border-[1.5px] border-dashed border-line-strong bg-group px-8 py-8 text-center">
            <div className="max-w-[420px]">
              <span className="mx-auto grid h-11 w-11 place-items-center rounded-[11px] bg-tile-purple/[0.14] text-tile-purple"><FileUp size={22} /></span>
              <h2 className="mt-3.5 text-[17px] font-semibold leading-[1.25] tracking-[-0.01em] text-ink">{t('filesLabel')}</h2>
              <p className="mt-1.5 text-[13px] leading-[1.5] text-ink-2 text-pretty">{t('filesDrop')}</p>
              <button type="button" onClick={() => choose.current?.click()} className={`${btnPrimary} mt-4`}>{t('filesChoose')}</button>
            </div>
          </div>
          <Section footnote={<span className="flex items-center gap-1.5"><ShieldCheck size={14} className="shrink-0 text-accent-ink" />{t('filesHere')}</span>}>
            <div className="divide-y divide-line rounded-group border border-line bg-group">
              <Row
                title={t('filesInto')}
                desc={t('filesIntoDesc')}
                aside={<Select ariaLabel={t('filesInto')} value={into ?? targetLang} onChange={chooseInto} options={languages.map((code) => ({ value: code, label: languageName(code, language) }))} className="w-[170px]" maxHeight={260} minWidth={150} searchable />}
              />
              {KINDS.map(({ icon: Kind, title, desc, not, kinds }) => (
                <Row key={title} title={<span className="flex items-center gap-2"><Kind size={15} className="shrink-0 text-tile-purple" />{t(title)}</span>} desc={t(desc)}>
                  <ul aria-label={t('filesKinds')} className="mt-2 flex flex-wrap gap-1.5">
                    {kinds.map((k) => <li key={k} className="rounded-[5px] bg-group-2 px-1.5 py-[3px] text-[11.5px] font-medium leading-none text-ink">{k}</li>)}
                  </ul>
                  <p className="mt-2 text-[11.5px] leading-[1.45] text-ink-2">{t(not)}</p>
                </Row>
              ))}
            </div>
          </Section>
        </div>
      ) : (
        <Section>
          <div className="rounded-group border border-line bg-group">
            <div className="flex items-center gap-3 border-b border-line px-3.5 py-3">
              <span className="grid h-9 w-9 shrink-0 place-items-center rounded-[9px] bg-tile-purple/[0.14] text-tile-purple"><Icon size={18} /></span>
              <div className="min-w-0 flex-1">
                <div className="truncate text-[13px] font-medium text-ink" title={file.file.name}>{file.file.name}</div>
                <div className="mt-0.5 text-[11.5px] text-ink-2 tabular-nums">{sizeOf(file.file.size)}</div>
              </div>
              {!working && <button type="button" onClick={() => setFile(null)} title={t('filesAnother')} aria-label={t('filesAnother')} className={`${btnGhost} w-7 !px-0`}><X size={15} /></button>}
            </div>
            {sound
              ? <RecordingCard key={file.key} file={file.file} into={into} onDoing={setDoing} />
              : <DocumentCard key={file.key} file={file.file} into={into} onDoing={setDoing} />}
          </div>
        </Section>
      )}
    </div>
  );
}

const sizeOf = (bytes: number) => (bytes < 1024 * 1024 ? `${Math.max(1, Math.round(bytes / 1024))} KB` : `${(bytes / 1024 / 1024).toFixed(1)} MB`);

/** What is being done, how far it is, and how long it will take from here. */
export function Work({ words, part, onCancel }: { words: string; part: number | null; onCancel?: () => void }) {
  const { t } = useI18n();
  const begun = useRef(performance.now());
  const [left, setLeft] = useState<string | null>(null);
  useEffect(() => {
    const spent = performance.now() - begun.current;
    // Too early to say anything sensible.
    if (part === null || part < 0.04 || spent < 3000) return;
    const seconds = Math.round((spent / part) * (1 - part) / 1000);
    setLeft(seconds < 5 ? null : seconds < 60 ? t('filesSeconds').replace('{n}', String(Math.ceil(seconds / 5) * 5)) : t('filesMinutes').replace('{n}', String(Math.ceil(seconds / 60))));
  }, [part, t]);
  return (
    <div className="px-3.5 py-3.5" role="status">
      <div className="flex items-baseline justify-between gap-3 text-[13px] text-ink">
        <span>{words}</span>
        <span className="text-[12px] text-ink-2 tabular-nums">{part === null ? '' : `${Math.floor(part * 100)}%`}{left && part !== null && part < 1 ? ` · ${left}` : ''}</span>
      </div>
      <div className="mt-2 h-1.5 overflow-hidden rounded-full bg-group-2">
        <div className={`h-full rounded-full bg-accent transition-[width] duration-300 ${part === null ? 'w-1/4 animate-pulse' : ''}`} style={part === null ? undefined : { width: `${Math.max(2, part * 100)}%` }} />
      </div>
      {onCancel && <button type="button" onClick={onCancel} className={`${btnGhost} mt-2.5 -ml-2.5`}>{t('cancel')}</button>}
    </div>
  );
}

/** Saves what was made; it says where it went, and can show it there. */
export function useSaving() {
  const { t } = useI18n();
  const [saved, setSaved] = useState<{ name?: string; failed?: boolean } | null>(null);
  const save = async (name: string, bytes: Uint8Array) => {
    try {
      const as = await invoke<string | null>('save_file', bytes, { headers: { name: encodeURIComponent(name) } });
      if (as) setSaved({ name: as });
      return as !== null;
    } catch {
      setSaved({ failed: true });
      return false;
    }
  };
  const note: ReactNode = saved && (saved.failed
    ? <p className="text-[12px] text-warn">{t('filesNotSaved')}</p>
    : (
      <p className="flex min-w-0 items-baseline gap-2 text-[12px] text-ink-2">
        <span className="min-w-0 truncate">{t('filesSaved').replace('{name}', saved.name ?? '')}</span>
        <button type="button" onClick={() => void invoke('show_saved_file').catch(() => {})} className="shrink-0 font-medium text-accent-ink underline-offset-2 hover:underline">{t('filesShow')}</button>
      </p>
    ));
  return { save, note, saved: !!saved?.name };
}
