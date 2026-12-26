import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { getCurrentWebviewWindow } from '@tauri-apps/api/webviewWindow';
import { Mic, Play, RotateCcw, Square } from 'lucide-react';
import { useI18n, type TranslationKey } from '@/i18n';
import { diag, errorKind } from '@/services/diag';
import { knownBoost, rememberMic, usualVoice } from '@/services/micMemory';
import { hearRecording, isHearing } from '@/services/recordings';
import { FITS, boostFor, loudness, micScore, shareOf, softer, wordsRead, type Heard, type MicGrade, type MicVerdict, type ReadWord } from '@/utils/micScore';
import { isVirtualInput } from '@/utils/micNames';
import { Badge, Row, btnGhost, btnSecondary, type Tone } from './ui';

type Step =
  | { at: 'idle' }
  | { at: 'opening' | 'listening' | 'reading' }
  | { at: 'done'; heard: Heard; device: string; words: ReadWord[] | null; share: number | null; less: number | null }
  | { at: 'failed'; why: TranslationKey };

const GRADE: Record<MicGrade, [TranslationKey, Tone]> = {
  great: ['micGreat', 'accent'],
  good: ['micGood', 'accent'],
  fair: ['micFair', 'warn'],
  poor: ['micPoor', 'danger'],
};
const ADVICE: Record<MicVerdict, TranslationKey> = {
  dead: 'micSayDead',
  unheard: 'micSayUnheard',
  cut: 'micSayCut',
  noisy: 'micSayNoisy',
  faint: 'micSayFaint',
  good: 'micSayGood',
};

/** The scale of the meter, in dB: a whisper across the room to as loud as it goes. */
const LOW = -70;
const place = (db: number) => `${Math.min(100, Math.max(0, ((db - LOW) / -LOW) * 100))}%`;
const WORD = { faint: 'micFaint', fits: 'micFits', loud: 'micLoud' } as const;
/** As it is recorded: the boost holds back by itself what gets too loud with it. */
const recorded = (db: number, boost: number) => Math.max(db, Math.min(db + boost, -15));

/** How loud it is, and the two lines it should be between. */
function Meter({ db, cut, live }: { db: number; cut?: boolean; live?: boolean }) {
  const { t } = useI18n();
  const how = cut ? 'loud' : loudness(db);
  return (
    <div className="min-w-0 flex-1">
      <div className="relative h-5" role="meter" aria-label={t('micYourVoice')} aria-valuemin={LOW} aria-valuemax={0} aria-valuenow={Math.round(db)} aria-valuetext={t(WORD[how])}>
        <div className="absolute inset-x-0 top-[5px] h-2.5 overflow-hidden rounded-full bg-line-strong/60">
          <div className="absolute inset-y-0 bg-accent/20" style={{ left: place(FITS[0]), right: `calc(100% - ${place(FITS[1])})` }} />
          <div className={`absolute inset-y-0 left-0 rounded-full ${live ? 'transition-[width] duration-75' : ''} ${how === 'loud' ? 'bg-danger' : how === 'faint' ? 'bg-ink-3' : 'bg-accent'}`} style={{ width: place(db) }} />
        </div>
        {FITS.map((at) => <span key={at} aria-hidden="true" className="absolute inset-y-0 w-[2px] -translate-x-1/2 rounded-full bg-ink" style={{ left: place(at) }} />)}
      </div>
      <div aria-hidden="true" className="relative mt-1 h-4 text-[11px] text-ink-2">
        <span className="absolute left-0">{t('micFaint')}</span>
        <span className="absolute -translate-x-1/2 font-medium text-ink" style={{ left: place((FITS[0] + FITS[1]) / 2) }}>{t('micFits')}</span>
        <span className="absolute right-0">{t('micLoud')}</span>
      </div>
    </div>
  );
}

/** Settings › Voice: say one sentence, and see how well this microphone hears it. */
export default function MicCheck({ device, boost, desc, picker, onChecked, onAuto }: {
  /** Where the microphone is chosen: the check stands beside it, and what comes of it below. */
  picker: ReactNode;
  desc: string;
  /** The chosen microphone; '' = the system's. */
  device: string;
  /** 'auto', or as set by hand in dB (0 = off). */
  boost: 'auto' | number;
  onChecked: (device: string) => void;
  /** Let the boost follow the microphone. */
  onAuto: () => void;
}) {
  const { t, language } = useI18n();
  const [step, setStep] = useState<Step>({ at: 'idle' });
  const [level, setLevel] = useState<{ db: number; cut: boolean }>({ db: LOW, cut: false });
  const [playing, setPlaying] = useState<'plain' | 'boosted' | null>(null);
  const run = useRef(0);
  const stopSound = useRef<() => void>(() => {});
  const named = useRef('');
  const added = boost === 'auto' ? knownBoost(device || named.current) ?? 0 : boost;
  const listening = step.at === 'listening' || step.at === 'opening';
  const sentence = t('micCheckSentence');

  const finish = useCallback(async (reason: string) => {
    const mine = ++run.current;
    const info = await invoke<(Heard & { noSignal: boolean }) | null>('mic_check_stop', { keep: true }).catch(() => null);
    if (run.current !== mine) return;
    if (reason === 'taken' || !info) return setStep({ at: 'idle' });
    const heard: Heard = { voiceDb: info.voiceDb, noiseDb: info.noSignal ? -100 : info.noiseDb, clipped: info.clipped, spokenMs: info.spokenMs };
    // The best judge of a microphone is what is understood through it. All of it on this computer.
    let text: string | null = null;
    if (heard.voiceDb !== null && !isHearing()) {
      setStep({ at: 'reading' });
      text = await understood(language).catch((e) => (String(e).includes('rec-silent') ? '' : null));
      if (run.current !== mine) return;
    }
    const words = text === null ? null : wordsRead(sentence, text);
    const share = shareOf(heard, words, text);
    const less = softer(heard, usualVoice(named.current));
    const { score, verdict } = micScore(heard, share);
    diag('audio', `microphone check (${reason}): ${score} ${verdict}, voice ${heard.voiceDb?.toFixed(0) ?? '-'} room ${heard.noiseDb?.toFixed(0) ?? '-'} dB, cut ${heard.clipped.toFixed(2)}, words ${words ? `${words.filter((w) => w.ok).length}/${words.length}` : text === null ? '-' : 'lost'}, softer by ${less ?? 0}`);
    rememberMic(named.current, heard);
    onChecked(named.current);
    setStep({ at: 'done', heard, device: named.current, words, share, less });
  }, [onChecked, language, sentence]);

  const start = async () => {
    stopSound.current();
    const mine = ++run.current;
    setLevel({ db: LOW, cut: false });
    setStep({ at: 'opening' });
    try {
      const info = await invoke<{ device: string }>('mic_check_start', { device: device || null });
      if (run.current !== mine) return;
      named.current = info.device;
      setStep({ at: 'listening' });
    } catch (e) {
      if (run.current !== mine) return;
      const said = String(e);
      diag('audio', `microphone check failed: ${errorKind(said)}`);
      setStep({ at: 'failed', why: said === 'busy' ? 'micSayBusy' : /permission/i.test(said) ? 'veMicBlockedSettings' : /no microphone/i.test(said) ? 'veNoMic' : 'micSayFailed' });
    }
  };

  useEffect(() => {
    if (!listening) return;
    const here = getCurrentWebviewWindow();
    const subs = [
      here.listen<[number, boolean]>('mic-check-level', ({ payload: [db, cut] }) => {
        // Up at once, down slowly: the eye can follow it.
        setLevel((l) => ({ db: db > l.db ? db : l.db + (db - l.db) * 0.25, cut }));
      }),
      here.listen<string>('mic-check-stop', (e) => void finish(e.payload)),
    ];
    return () => subs.forEach((s) => void s.then((off) => off()));
  }, [listening, finish]);

  // Another microphone was chosen, or the page is left: what was found is about the old one.
  useEffect(() => {
    setStep({ at: 'idle' });
    return () => {
      run.current++;
      stopSound.current();
      void invoke('mic_check_stop', { keep: false }).catch(() => {});
    };
  }, [device]);

  const listen = async (how: 'plain' | 'boosted', gainDb: number) => {
    const again = playing === how;
    stopSound.current();
    if (again) return;
    const ctx = new AudioContext();
    let over = false;
    stopSound.current = () => {
      if (over) return;
      over = true;
      setPlaying(null);
      void ctx.close();
    };
    setPlaying(how);
    try {
      const raw = await invoke<ArrayBuffer | number[]>('mic_check_sound');
      const sound = await ctx.decodeAudioData(new Uint8Array(raw).buffer);
      if (over) return;
      const from = ctx.createBufferSource();
      const gain = ctx.createGain();
      const peak = sound.getChannelData(0).reduce((m, v) => Math.max(m, Math.abs(v)), 0.001);
      gain.gain.value = Math.min(10 ** (gainDb / 20), 0.98 / peak);
      from.buffer = sound;
      from.connect(gain).connect(ctx.destination);
      from.onended = () => stopSound.current();
      await ctx.resume();
      from.start();
    } catch (e) {
      diag('audio', `microphone check: could not play (${errorKind(String(e))})`);
      stopSound.current();
    }
  };

  const now = recorded(level.db, added);

  return (
    <Row
      title={t('micDeviceLabel')}
      desc={desc}
      aside={<>{picker}{listening
        ? <button type="button" onClick={() => void finish('by hand')} disabled={step.at === 'opening'} className={btnSecondary}><Square size={11} fill="currentColor" />{t('micCheckStop')}</button>
        : step.at === 'done' || step.at === 'reading'
          ? <button type="button" onClick={() => void start()} disabled={step.at === 'reading'} className={btnSecondary}><RotateCcw size={13} />{t('micCheckAgain')}</button>
          : <button type="button" onClick={() => void start()} title={t('micCheckDesc')} className={btnSecondary}><Mic size={13} />{t('micCheck')}</button>}</>}
    >
      {(listening || step.at === 'reading') && (
        <div className="vt-swap mt-3 rounded-[10px] border border-line bg-group-2 px-4 py-3.5">
          <p className="text-[11.5px] text-ink-2">{t(step.at === 'reading' ? 'micCheckCounting' : 'micCheckRead')}</p>
          <p className="mt-1 text-balance text-[16px] font-medium leading-[1.4] text-ink">{sentence}</p>
          <div className="mt-3 flex items-start gap-4">
            <Meter db={step.at === 'reading' ? LOW : now} cut={level.cut} live />
            <span className="w-[52px] text-right text-[12.5px] leading-5 tabular-nums text-ink">{step.at === 'reading' ? '' : `${Math.round(now).toLocaleString(language)} dB`}</span>
          </div>
        </div>
      )}
      {step.at === 'failed' && <p role="alert" className="mt-2 text-[12.5px] text-danger">{t(step.why)}</p>}
      {step.at === 'done' && (() => {
        const { heard, words, share, less } = step;
        const right = words?.filter((w) => w.ok).length ?? 0;
        const { score, grade, verdict } = micScore(heard, share);
        const nobody = heard.voiceDb === null;
        const wants = boostFor(heard);
        const gain = boost === 'auto' ? wants : boost;
        const over = heard.voiceDb !== null && heard.noiseDb !== null ? Math.round(heard.voiceDb - heard.noiseDb) : null;
        // Softer than usual is the cause, a room that seems loud only what comes of it.
        const said = isVirtualInput(step.device) ? t('micSayLoopback')
          : share !== null && !words ? t('micSayLost')
          : less !== null && verdict !== 'cut' ? `${verdict === 'good' ? `${t('micSayFine')} ` : ''}${t('micSaySofter').replace('{db}', String(less))}`
          : verdict === 'good' && over !== null && over < 8 ? t('micSayNarrow')
          : t(ADVICE[verdict]);
        const facts: [name: string, value: string, more?: string][] = [
          ...(words ? [[t('micWordsRight'), t('micWordsOf').replace('{n}', String(right)).replace('{all}', String(words.length))] as [string, string]] : []),
          [t('micTheRoom'), over === null ? '–' : t(over >= 10 ? 'micCalm' : 'micBusy'), over === null ? undefined : t('micUnderVoice').replace('{db}', String(Math.max(0, over)))],
          [t('micBoostShort'), boost === 0 ? t('micBoostOff') : gain > 0 ? `+${gain} dB` : t('micBoostNotNeeded')],
          ...(heard.clipped > 0.05 ? [[t('micCutOff'), `${Math.round(heard.clipped * 100)}%`] as [string, string]] : []),
        ];
        const play = (how: 'plain' | 'boosted', name: TranslationKey, by: number) => (
          <button type="button" onClick={() => void listen(how, by)} className={btnGhost}>
            {playing === how ? <Square size={11} fill="currentColor" /> : <Play size={13} />}{t(playing === how ? 'micCheckStop' : name)}
          </button>
        );
        return (
          <div className="vt-swap mt-3 rounded-[10px] border border-line bg-group-2 px-4 py-3.5" role="status">
            <div className="flex items-center gap-5">
              {!nobody && (
                <div className="shrink-0">
                  <span className="text-[34px] font-semibold leading-none tracking-[-0.02em] tabular-nums text-ink">{score}</span>
                  <span className="text-[13px] text-ink-2"> / 100</span>
                </div>
              )}
              <div className="min-w-0 flex-1">
                {!nobody && <Badge tone={GRADE[grade][1]}>{t(GRADE[grade][0])}</Badge>}
                <p className={`text-pretty text-[13px] leading-[1.45] text-ink ${nobody ? '' : 'mt-1.5'}`}>{said}</p>
              </div>
            </div>
            {!nobody && (
              <>
                {words && right < words.length && (
                  <p className="mt-3 text-[13px] leading-[1.5] text-ink-2">
                    {words.map((w, i) => <span key={i}>{i > 0 && ' '}<span className={w.ok ? '' : 'rounded-[4px] bg-danger/15 px-1 text-danger'}>{w.word}</span></span>)}
                  </p>
                )}
                <div className="mt-3.5"><Meter db={recorded(heard.voiceDb!, gain)} cut={verdict === 'cut'} /></div>
                <dl className="mt-2.5 grid auto-cols-fr grid-flow-col gap-4 border-t border-line pt-3">
                  {facts.map(([name, value, more]) => (
                    <div key={name} className="min-w-0">
                      <dt className="text-[11.5px] text-ink-2">{name}</dt>
                      <dd className="mt-0.5 text-[13px] tabular-nums text-ink">{value}{more && <span className="ml-2 text-[12px] text-ink-2">{more}</span>}</dd>
                    </div>
                  ))}
                </dl>
                <div className="mt-3 flex items-center gap-1 border-t border-line pt-2.5 [&>button:first-child]:-ml-2.5">
                  {play('plain', gain >= 3 ? 'micListenPlain' : 'micCheckListen', 0)}
                  {gain >= 3 && play('boosted', 'micListenBoosted', gain)}
                  <span className="flex-1" />
                  {boost === 0 && wants >= 6 && <button type="button" onClick={onAuto} className={btnSecondary}>{t('micBoostTurnOn').replace('{db}', String(wants))}</button>}
                </div>
              </>
            )}
          </div>
        );
      })()}
    </Row>
  );
}

/** The recording of the check as text, by the small model of the app's language when it is there. */
async function understood(lang: 'en' | 'id'): Promise<string> {
  const raw = await invoke<ArrayBuffer | number[]>('mic_check_sound');
  const enough = new AbortController();
  const timer = setTimeout(() => enough.abort(), 10_000);
  const slow = new Promise<never>((_, no) => enough.signal.addEventListener('abort', () => no(new Error('slow'))));
  try {
    const said = await Promise.race([hearRecording(new Int16Array(new Uint8Array(raw).slice(44).buffer), lang, () => {}, enough.signal), slow]);
    return said.map((s) => s[0]).join(' ');
  } finally {
    clearTimeout(timer);
  }
}
