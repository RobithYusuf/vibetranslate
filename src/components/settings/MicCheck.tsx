import { useCallback, useEffect, useRef, useState } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { getCurrentWebviewWindow } from '@tauri-apps/api/webviewWindow';
import { Mic, Play, RotateCcw, Square } from 'lucide-react';
import { useI18n, type TranslationKey } from '@/i18n';
import { diag, errorKind } from '@/services/diag';
import { rememberMic } from '@/services/micMemory';
import { boostFor, micScore, type Heard, type MicGrade, type MicVerdict } from '@/utils/micScore';
import { isVirtualInput } from '@/utils/micNames';
import { Badge, Row, btnGhost, btnPrimary, btnSecondary, type Tone } from './ui';

type Step =
  | { at: 'idle' }
  | { at: 'opening' | 'listening' }
  | { at: 'done'; heard: Heard; device: string }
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
const FAINT = -50;
const LOUD = -10;

/** Settings › Voice: say one sentence, and see how well this microphone hears it. */
export default function MicCheck({ device, boost, onChecked }: {
  /** The chosen microphone; '' = the system's. */
  device: string;
  /** 'auto', or as set by hand in dB (0 = off): what "Listen" plays it with. */
  boost: 'auto' | number;
  onChecked: (device: string) => void;
}) {
  const { t, language } = useI18n();
  const [step, setStep] = useState<Step>({ at: 'idle' });
  const [level, setLevel] = useState<{ db: number; cut: boolean }>({ db: LOW, cut: false });
  const [playing, setPlaying] = useState(false);
  const run = useRef(0);
  const stopSound = useRef<() => void>(() => {});
  const named = useRef('');
  const listening = step.at === 'listening' || step.at === 'opening';

  const finish = useCallback(async (reason: string) => {
    const mine = ++run.current;
    const info = await invoke<(Heard & { noSignal: boolean }) | null>('mic_check_stop', { keep: true }).catch(() => null);
    if (run.current !== mine) return;
    if (reason === 'taken' || !info) return setStep({ at: 'idle' });
    const heard: Heard = { voiceDb: info.voiceDb, noiseDb: info.noSignal ? -100 : info.noiseDb, clipped: info.clipped, spokenMs: info.spokenMs };
    const { score, verdict } = micScore(heard);
    diag('audio', `microphone check (${reason}): ${score} ${verdict}, voice ${heard.voiceDb?.toFixed(0) ?? '-'} room ${heard.noiseDb?.toFixed(0) ?? '-'} dB, cut ${heard.clipped.toFixed(2)}`);
    rememberMic(named.current, heard);
    onChecked(named.current);
    setStep({ at: 'done', heard, device: named.current });
  }, [onChecked]);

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

  const listen = async (heard: Heard) => {
    if (playing) return stopSound.current();
    const ctx = new AudioContext();
    let over = false;
    stopSound.current = () => {
      if (over) return;
      over = true;
      setPlaying(false);
      void ctx.close();
    };
    setPlaying(true);
    try {
      const raw = await invoke<ArrayBuffer | number[]>('mic_check_sound');
      const sound = await ctx.decodeAudioData(new Uint8Array(raw).buffer);
      if (over) return;
      const from = ctx.createBufferSource();
      const gain = ctx.createGain();
      const peak = sound.getChannelData(0).reduce((m, v) => Math.max(m, Math.abs(v)), 0.001);
      gain.gain.value = Math.min(10 ** ((boost === 'auto' ? boostFor(heard) : boost) / 20), 0.98 / peak);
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

  const db = (v: number | null) => (v === null ? '–' : `${Math.round(v).toLocaleString(language)} dB`);

  return (
    <Row
      title={t('micCheck')}
      desc={t('micCheckDesc')}
      aside={listening
        ? <button type="button" onClick={() => void finish('by hand')} disabled={step.at === 'opening'} className={btnSecondary}><Square size={11} fill="currentColor" />{t('micCheckStop')}</button>
        : step.at === 'done'
          ? <button type="button" onClick={() => void start()} className={btnSecondary}><RotateCcw size={13} />{t('micCheckAgain')}</button>
          : <button type="button" onClick={() => void start()} className={btnPrimary}><Mic size={13} />{t('micCheckStart')}</button>}
    >
      {listening && (
        <div className="vt-swap mt-3 rounded-[10px] border border-line bg-group-2 px-4 py-3.5">
          <p className="text-[11.5px] text-ink-2">{t('micCheckRead')}</p>
          <p className="mt-1 text-balance text-[16px] font-medium leading-[1.4] text-ink">{t('micCheckSentence')}</p>
          <div className="mt-3.5 flex items-center gap-3">
            <div className="relative h-2.5 flex-1 overflow-hidden rounded-full bg-line-strong/60" role="meter" aria-label={t('micCheck')} aria-valuemin={LOW} aria-valuemax={0} aria-valuenow={Math.round(level.db)}>
              <div className={`absolute inset-y-0 left-0 rounded-full transition-[width] duration-75 ${level.cut || level.db > LOUD ? 'bg-danger' : level.db < FAINT ? 'bg-ink-3' : 'bg-accent'}`} style={{ width: place(level.db) }} />
            </div>
            <span className="w-[52px] text-right text-[12.5px] tabular-nums text-ink">{db(level.db)}</span>
          </div>
          <div aria-hidden="true" className="relative mr-[64px] mt-1.5 h-4 text-[11px] text-ink-2">
            <span className="absolute left-0">{t('micFaint')}</span>
            <span className="absolute -translate-x-1/2" style={{ left: place((FAINT + LOUD) / 2) }}>{t('micFits')}</span>
            <span className="absolute right-0">{t('micLoud')}</span>
          </div>
        </div>
      )}
      {step.at === 'failed' && <p role="alert" className="mt-2 text-[12.5px] text-danger">{t(step.why)}</p>}
      {step.at === 'done' && (() => {
        const { heard } = step;
        const { score, grade, verdict } = micScore(heard);
        const nobody = heard.voiceDb === null;
        const advice: TranslationKey = isVirtualInput(step.device) ? 'micSayLoopback' : ADVICE[verdict];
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
                <p className={`text-pretty text-[13px] leading-[1.45] text-ink ${nobody ? '' : 'mt-1.5'}`}>{t(advice)}</p>
              </div>
            </div>
            {!nobody && (
              <div className="mt-3.5 flex items-center gap-6 border-t border-line pt-3">
                <dl className="flex flex-1 gap-6">
                  {[
                    [t('micYourVoice'), db(heard.voiceDb), heard.voiceDb! < FAINT ? t('micFaint') : heard.voiceDb! > LOUD ? t('micLoud') : t('micFits')],
                    [t('micTheRoom'), db(heard.noiseDb), heard.noiseDb === null ? '' : heard.voiceDb! - heard.noiseDb >= 20 ? t('micCalm') : t('micBusy')],
                    [t('micCutOff'), heard.clipped > 0.05 ? `${Math.round(heard.clipped * 100)}%` : t('micNone'), ''],
                  ].map(([name, value, word]) => (
                    <div key={name}>
                      <dt className="text-[11.5px] text-ink-2">{name}</dt>
                      <dd className="mt-0.5 text-[13px] tabular-nums text-ink">{value}{word && <span className="text-ink-2"> · {word}</span>}</dd>
                    </div>
                  ))}
                </dl>
                <button type="button" onClick={() => void listen(heard)} className={btnGhost}>
                  {playing ? <Square size={11} fill="currentColor" /> : <Play size={13} />}{t(playing ? 'micCheckStop' : 'micCheckListen')}
                </button>
              </div>
            )}
          </div>
        );
      })()}
    </Row>
  );
}
