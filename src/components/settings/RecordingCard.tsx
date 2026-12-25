import { useEffect, useRef, useState } from 'react';
import { Check, Copy } from 'lucide-react';
import { useI18n, type TranslationKey } from '@/i18n';
import ReadableText from '@/components/ReadableText';
import Select from '@/components/Select';
import { setClipboardText } from '@/services/clipboard';
import { diag, errorKind } from '@/services/diag';
import { startTranslator, translationModels } from '@/services/localTranslator';
import { downloadModels, missingModels, type ModelNeed } from '@/services/models';
import { hearRecording, hearWithOther, otherEngine, paragraphs, readRecording } from '@/services/recordings';
import { useAppStore } from '@/stores/appStore';
import { LANGUAGES } from '@/utils/constants';
import { languageName } from '@/utils/helpers';
import { guessLanguage } from '@/utils/language';
import { HEARD, SPOKEN, type Spoken } from '@/utils/spokenLanguages';
import { Work, useSaving, type Doing } from './FilesTab';
import { Row, Segmented, btnPrimary, btnSecondary } from './ui';

type Stage =
  | { is: 'reading' } | { is: 'ready' } | { is: 'downloading'; part: number } | { is: 'hearing'; part: number | null }
  | { is: 'done' } | { is: 'failed'; note: TranslationKey; again: boolean };

const listener = (l: Spoken): ModelNeed => ({ id: HEARD[l][0], mb: HEARD[l][1] });
const FAILURES: Record<string, TranslationKey> = { 'rec-too-big': 'filesTooBig', 'rec-too-long': 'filesTooLong', 'rec-unreadable': 'filesUnreadable', 'rec-silent': 'filesSilent' };

/** A voice message, a recording or the sound of a video, as text, and that text in another language. */
export default function RecordingCard({ file, into, onDoing }: { file: File; into: string | null; onDoing: (what: Doing) => void }) {
  const { t, language } = useI18n();
  const targetLang = useAppStore((s) => s.targetLang);
  const [stage, setStage] = useState<Stage>({ is: 'reading' });
  const [seconds, setSeconds] = useState(0);
  const [spoken, setSpoken] = useState<Spoken | 'other'>(language === 'id' ? 'id' : 'en');
  const [need, setNeed] = useState<ModelNeed[]>([]);
  const [text, setText] = useState('');
  const pcm = useRef<Int16Array | null>(null);
  const work = useRef<AbortController | null>(null);

  useEffect(() => {
    let over = false;
    readRecording(file).then((sound) => {
      if (over) return;
      pcm.current = sound;
      setSeconds(Math.round(sound.length / 16_000));
      setStage({ is: 'ready' });
    }).catch((e: Error) => {
      if (over) return;
      diag('files', `recording not read: ${e.message.slice(0, 40)}`);
      setStage({ is: 'failed', note: FAILURES[e.message] ?? 'filesUnreadable', again: false });
    });
    return () => { over = true; work.current?.abort(); };
  }, [file]);

  useEffect(() => {
    let over = false;
    if (spoken === 'other') setNeed([]);
    else void missingModels([listener(spoken)]).then((m) => { if (!over) setNeed(m); }).catch(() => {});
    return () => { over = true; };
  }, [spoken]);

  const [withText, setWithText] = useState<Doing>('idle');
  const doing: Doing = stage.is === 'downloading' || stage.is === 'hearing' ? 'working' : stage.is === 'done' ? withText : 'idle';
  useEffect(() => { onDoing(doing); }, [doing, onDoing]);
  useEffect(() => () => onDoing('idle'), [onDoing]);

  const start = async () => {
    const sound = pcm.current;
    if (!sound) return;
    const control = new AbortController();
    work.current = control;
    const t0 = performance.now();
    setText('');
    let step: 'download' | 'hear' = 'download';
    try {
      if (need.length) {
        setStage({ is: 'downloading', part: 0 });
        await downloadModels(need, (part) => { if (!control.signal.aborted) setStage({ is: 'downloading', part }); });
        if (control.signal.aborted) return;
        setNeed([]);
      }
      step = 'hear';
      setStage({ is: 'hearing', part: spoken === 'other' ? null : 0 });
      if (spoken === 'other') {
        setText(await hearWithOther(file, sound, (heard, part) => {
          setText(heard);
          setStage({ is: 'hearing', part });
        }, control.signal));
      } else {
        const said = await hearRecording(sound, spoken, (all, part) => {
          setText(paragraphs(all));
          setStage({ is: 'hearing', part });
        }, control.signal);
        setText(paragraphs(said));
      }
      if (control.signal.aborted) return;
      diag('files', `${Math.round(sound.length / 16_000)}s of sound to text in ${Math.round((performance.now() - t0) / 1000)}s`);
      setStage({ is: 'done' });
    } catch (e) {
      if (control.signal.aborted) return;
      const why = e instanceof Error ? e.message : String(e);
      diag('files', `recording ${step} failed: ${errorKind(why)}`);
      setStage({ is: 'failed', again: true, note: FAILURES[why] ?? (step === 'download' ? 'filesNoDownload' : /no speech/i.test(why) ? 'filesSilent' : 'filesFailed') });
    }
  };
  const cancel = () => {
    work.current?.abort();
    setText('');
    setStage({ is: 'ready' });
  };

  // The own language first, then English.
  const first = [...SPOKEN].sort((a, b) => Number(b === language) - Number(a === language));
  const other = otherEngine();
  const tooLong = spoken === 'other' && seconds > other.minutes * 60;
  const mb = need.reduce((n, m) => n + m.mb, 0);
  return (
    <>
      {stage.is === 'reading' && <Work words={t('filesReading')} part={null} />}
      {(stage.is === 'ready' || (stage.is === 'failed' && stage.again)) && (
        <>
          <Row
            title={t('filesSpoken')}
            desc={spoken === 'other' ? t(other.local ? 'filesOtherLocal' : 'filesOtherOnline').replace('{n}', String(other.minutes)) : t('filesSpokenHere')}
            aside={<Select ariaLabel={t('filesSpoken')} value={spoken} onChange={(v) => setSpoken(v as Spoken | 'other')} options={[...first, 'other' as const].map((l) => ({ value: l, label: l === 'other' ? t('filesSpokenOther') : languageName(l, language) }))} className="w-[170px]" maxHeight={260} />}
          />
          <div className="flex flex-wrap items-center gap-x-3.5 gap-y-2 border-t border-line px-3.5 py-3">
            <button type="button" disabled={tooLong} onClick={() => void start()} className={btnPrimary}>{t('filesListen')}</button>
            <span className={`min-w-0 flex-1 text-[12px] leading-[1.45] ${stage.is === 'failed' ? 'text-warn' : 'text-ink-2'}`}>
              {stage.is === 'failed' ? t(stage.note) : tooLong ? t('filesOtherLong').replace('{n}', String(other.minutes)) : mb ? t('filesNeeds').replace('{mb}', String(mb)) : lengthOf(seconds)}
            </span>
          </div>
        </>
      )}
      {stage.is === 'failed' && !stage.again && <p className="px-3.5 py-3.5 text-[13px] leading-[1.5] text-ink">{t(stage.note)}</p>}
      {stage.is === 'downloading' && <Work key="d" words={t('filesDownloading')} part={stage.part} onCancel={cancel} />}
      {stage.is === 'hearing' && <Work key="h" words={t('filesHearing')} part={stage.part} onCancel={cancel} />}
      {text && (stage.is === 'hearing' || stage.is === 'done') && (
        <Result text={text} name={file.name} from={spoken === 'other' ? null : spoken} to={into ?? targetLang} done={stage.is === 'done'} onDoing={setWithText} />
      )}
    </>
  );
}

const lengthOf = (s: number) => `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;

/** The text, and beside it, once asked for, its translation. */
function Result({ text, name, from, to, done, onDoing }: { text: string; name: string; from: string | null; to: string; done: boolean; onDoing: (what: Doing) => void }) {
  const { t, language } = useI18n();
  const source = from ?? (done ? guessLanguage(text) : null);
  const [target, setTarget] = useState(to);
  const [shown, setShown] = useState<'text' | 'translation'>('text');
  const [translated, setTranslated] = useState('');
  const [state, setState] = useState<'' | 'downloading' | 'translating' | 'filesNoDownload' | 'filesFailed'>('');
  const [part, setPart] = useState<number | null>(null);
  const [copied, setCopied] = useState(false);
  const { save, note } = useSaving();
  // Into the language it is in already makes no sense: then the other of the two most used here.
  const goal = target === source ? (source === 'en' ? 'id' : 'en') : target;
  const models = source ? translationModels(source, goal) : [];
  const inOther = shown === 'translation' && translated !== '';
  const now = inOther ? translated : text;
  const run = useRef<AbortController | null>(null);
  useEffect(() => () => run.current?.abort(), []);
  // What was copied or saved last: everything else would be lost with the window.
  const [taken, setTaken] = useState('');
  const busy = state === 'downloading' || state === 'translating';
  const doing: Doing = busy ? 'working' : taken === (translated || text) ? 'idle' : 'holding';
  useEffect(() => { onDoing(doing); }, [doing, onDoing]);

  const translate = async () => {
    if (!source) return;
    const { signal } = (run.current = new AbortController());
    let step: 'filesNoDownload' | 'filesFailed' = 'filesNoDownload';
    try {
      const need = await missingModels(models);
      if (need.length) {
        setState('downloading');
        setPart(0);
        await downloadModels(need, (p) => { if (!signal.aborted) setPart(p); });
      }
      if (signal.aborted) return;
      step = 'filesFailed';
      setState('translating');
      setPart(null);
      const translator = await startTranslator(source, goal);
      try {
        const pieces = text.split('\n\n');
        const out: string[] = [];
        for (const piece of pieces) {
          out.push(await translator.translate(piece));
          if (signal.aborted) return;
          setPart(out.length / pieces.length);
        }
        setTranslated(out.join('\n\n'));
        setShown('translation');
        setState('');
      } finally {
        translator.end();
      }
    } catch (e) {
      if (signal.aborted) return;
      diag('files', `text not translated: ${errorKind(String(e))}`);
      setState(step);
    }
  };
  const cancel = () => {
    run.current?.abort();
    setState('');
  };
  const copy = async () => {
    await setClipboardText(now);
    setTaken(now);
    setCopied(true);
    setTimeout(() => setCopied(false), 1600);
  };
  const base = name.replace(/\.[^.]+$/, '');
  return (
    <div className="border-t border-line">
      {translated && (
        <div className="px-3.5 pt-3">
          <Segmented value={shown} onChange={setShown} options={[{ value: 'text', label: t('filesOriginal') }, { value: 'translation', label: languageName(goal, language) }]} className="w-[240px]" />
        </div>
      )}
      <div dir="auto" className="max-h-[340px] select-text overflow-y-auto px-3.5 py-3 text-[13.5px] leading-[1.6] text-ink">
        <ReadableText text={now} />
      </div>
      {done && (
        <div className="space-y-2.5 border-t border-line px-3.5 py-3">
          <div className="flex flex-wrap items-center gap-2">
            <button type="button" onClick={() => void copy()} className={btnPrimary}>{copied ? <Check size={14} /> : <Copy size={14} />}{t(copied ? 'copied' : 'filesCopy')}</button>
            <button type="button" onClick={() => void save(`${base}${!inOther ? '' : ` (${languageName(goal, language)})`}.txt`, new TextEncoder().encode(now)).then((ok) => { if (ok) setTaken(now); })} className={btnSecondary}>{t('filesSave')}</button>
            {models.length > 0 && !busy && (
              <span className="ml-auto flex items-center gap-2">
                <Select ariaLabel={t('toLang')} value={goal} onChange={(v) => { setTarget(v); setTranslated(''); setShown('text'); }} options={LANGUAGES.filter((l) => l.code !== 'auto' && l.code !== source).map((l) => ({ value: l.code, label: languageName(l.code, language) }))} className="w-[150px]" maxHeight={240} minWidth={140} searchable />
                {!translated && <button type="button" onClick={() => void translate()} className={btnSecondary}>{t('filesTranslate')}</button>}
              </span>
            )}
          </div>
          {note}
          {(state === 'filesNoDownload' || state === 'filesFailed') && <p className="text-[12px] text-warn">{t(state)}</p>}
        </div>
      )}
      {busy && <div className="border-t border-line"><Work key={state} words={t(state === 'downloading' ? 'filesDownloading' : 'filesTranslating')} part={part} onCancel={cancel} /></div>}
    </div>
  );
}
