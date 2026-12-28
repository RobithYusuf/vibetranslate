import { useEffect, useMemo, useState, type ReactNode } from 'react';
import { Maximize2, Minimize2 } from 'lucide-react';
import { useI18n } from '@/i18n';
import type { DocumentKind } from '@/services/documents/types';
import type { Block, Run } from '@/services/documents/docxText';
import { isLinux } from '@/utils/helpers';
import { Segmented, besideLights, btnGhost } from './ui';

export interface Shown { name: string; bytes: Uint8Array }

/** So much of a text file is shown. */
const MOST = 200_000;

const asBlob = (bytes: Uint8Array, type: string) => new Blob([bytes.slice()], { type });

/** The translated file as it is, with the original one click away. The page can show a PDF by itself (not on
 *  Linux); of a Word file it shows the words, and how it looks on paper is for Word. */
export default function FilePreview({ kind, made, original }: { kind: DocumentKind; made: Shown; original: Shown }) {
  const { t } = useI18n();
  const [which, setWhich] = useState<'made' | 'original'>('made');
  const [large, setLarge] = useState(false);
  const file = which === 'made' ? made : original;

  useEffect(() => {
    if (!large) return;
    const key = (e: KeyboardEvent) => { if (e.key === 'Escape') { e.stopPropagation(); setLarge(false); } };
    window.addEventListener('keydown', key, true);
    return () => window.removeEventListener('keydown', key, true);
  }, [large]);

  return (
    // One and the same box, small or large: another one would begin at the first page again.
    <section aria-label={t('filesPreview')} className={large ? 'vt-fade fixed inset-0 z-[60] flex flex-col bg-window p-4' : 'flex h-[min(66vh,640px)] flex-col'}>
      <div data-tauri-drag-region={large || undefined} className={`mb-2 flex shrink-0 items-center justify-between gap-3 ${large ? besideLights('') : ''}`}>
        <Segmented<'made' | 'original'>
          value={which}
          onChange={setWhich}
          className="w-[210px]"
          options={[{ value: 'made', label: t('filesTranslated') }, { value: 'original', label: t('filesOriginal') }]}
        />
        <button type="button" onClick={() => setLarge((v) => !v)} className={btnGhost}>
          {large ? <Minimize2 size={14} /> : <Maximize2 size={14} />}{t(large ? 'filesSmaller' : 'filesLarger')}
        </button>
      </div>
      <div className="min-h-0 flex-1 overflow-hidden rounded-[9px] border border-line bg-group-2">
        {kind === 'pdf' ? <Pdf key={which} file={file} /> : kind === 'html' ? <Page key={which} file={file} /> : kind === 'docx' ? <Word key={which} file={file} /> : <Words file={file} />}
      </div>
    </section>
  );
}

function Pdf({ file }: { file: Shown }) {
  const { t } = useI18n();
  const [url, setUrl] = useState('');
  useEffect(() => {
    if (isLinux()) return;
    const made = URL.createObjectURL(asBlob(file.bytes, 'application/pdf'));
    setUrl(made);
    return () => URL.revokeObjectURL(made);
  }, [file]);
  if (isLinux()) return <Note>{t('filesNoPreview')}</Note>;
  // On Windows the reader shows its small pages beside the large one, unless it is told not to.
  return url ? <iframe src={`${url}#navpanes=0&view=FitH`} title={file.name} className="h-full w-full border-0" /> : null;
}

/** A web page from a file, with nothing in it allowed to run or to be fetched. */
function Page({ file }: { file: Shown }) {
  const source = useMemo(() => new TextDecoder().decode(file.bytes.subarray(0, 4_000_000)), [file]);
  return <iframe srcDoc={source} sandbox="" title={file.name} className="h-full w-full border-0 bg-white" />;
}

function Words({ file }: { file: Shown }) {
  const text = useMemo(() => {
    const [a, b] = file.bytes;
    return new TextDecoder(a === 0xff && b === 0xfe ? 'utf-16le' : a === 0xfe && b === 0xff ? 'utf-16be' : 'utf-8').decode(file.bytes.subarray(0, MOST));
  }, [file]);
  return <pre tabIndex={0} className="h-full overflow-auto whitespace-pre-wrap break-words px-5 py-4 font-sans text-[13px] leading-[1.6] text-ink">{text}{file.bytes.length > MOST ? '\n…' : ''}</pre>;
}

const inked = (runs: Run[]): ReactNode => runs.map((r, i) => <span key={i} className={`${r.bold ? 'font-semibold' : ''} ${r.italic ? 'italic' : ''}`}>{r.text}</span>);

function Word({ file }: { file: Shown }) {
  const { t } = useI18n();
  const [blocks, setBlocks] = useState<Block[] | null>(null);
  useEffect(() => {
    let over = false;
    void import('@/services/documents/docxText').then((m) => m.docxBlocks(file.bytes)).catch(() => []).then((b) => { if (!over) setBlocks(b); });
    return () => { over = true; };
  }, [file]);
  if (!blocks) return null;
  if (!blocks.length) return <Note>{t('filesNoPreview')}</Note>;
  return (
    <div tabIndex={0} className="h-full overflow-auto px-6 py-5 text-[13px] leading-[1.6] text-ink">
      <p className="mb-3 text-[11.5px] text-ink-3">{t('filesWordPreview')}</p>
      {blocks.map((b, i) => (b.is === 'table' ? (
        <table key={i} className="my-3 w-full border-collapse text-[12.5px]">
          <tbody>{b.rows.map((row, y) => <tr key={y}>{row.map((cell, x) => <td key={x} className="whitespace-pre-wrap border border-line px-2 py-1 align-top">{cell}</td>)}</tr>)}</tbody>
        </table>
      ) : b.is === 'heading' ? (
        <p key={i} className={`mb-1.5 mt-4 font-semibold ${['text-[18px]', 'text-[15.5px]', 'text-[14px]'][b.level - 1]}`}>{inked(b.runs)}</p>
      ) : (
        <p key={i} className={`mb-2 whitespace-pre-wrap ${b.is === 'item' ? 'relative pl-5 before:absolute before:left-1.5 before:content-["•"]' : ''}`}>{inked(b.runs)}</p>
      )))}
    </div>
  );
}

const Note = ({ children }: { children: ReactNode }) => <p className="grid h-full place-items-center px-8 text-center text-[13px] leading-[1.5] text-ink-2">{children}</p>;
