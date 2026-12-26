import { useEffect, useMemo, useState } from 'react';
import { Check, FileText, Mic, Volume2 } from 'lucide-react';
import { useI18n } from '@/i18n';
import { useAppStore } from '@/stores/appStore';
import { isMac } from '@/utils/helpers';
import { shortcutKeys } from './ui';
import { SkinBackdrop } from '@/skins/SkinParts';

export type Feature = 'dictate' | 'speak' | 'translate' | 'popup' | 'improve' | 'edit' | 'screenshot' | 'again' | 'subtitles' | 'screenText' | 'readAloud' | 'files';

/** What is to be seen at one moment. */
interface Moment {
  ms: number;
  /** Which of the three steps beside the picture this is. */
  step: 1 | 2 | 3;
  /** What one does: the keys go down, or something is said. */
  keys?: boolean;
  say?: string;
  text: string;
  /** The text is selected / has just been put there. */
  mark?: 'selected' | 'new';
  /** The recording popup. */
  voice?: 'hears' | 'works';
  /** The window with the result. */
  result?: string;
  /** The region dragged over a picture. */
  region?: boolean;
  /** The window is a terminal. */
  terminal?: boolean;
  /** What is heard in the film, and the line under it. */
  heard?: string;
  line?: string;
  /** It was copied; it is being read aloud. */
  copied?: boolean;
  reads?: boolean;
}

/** It plays this often, then rests on its last moment: a page that never stops moving tires. */
const ROUNDS = 2;

const ASKED = { id: 'Jadi rapat jam berapa?', en: 'What time are we meeting?' };
const SAID = { id: 'Besok kita rapat jam sembilan, ya.', en: "Let's meet at nine tomorrow." };
const WRITTEN = { id: 'Terima kasih, barangnya sudah sampai.', en: 'Thank you, the package has arrived.' };
const PICTURE = { id: 'Toko tutup setiap hari Minggu', en: 'We are closed on Sundays' };
const ROUGH = { id: ['bsk jd rapat jam brp ya', 'Besok jadi rapat jam berapa, ya?'], en: ['can u send file today its urgent', 'Could you send the file today? It’s urgent.'] };
const FILM = { id: 'Hari ini kita memasak sup.', en: 'Today we are making soup.' };
const PAPER = { id: 'Undangan pernikahan', en: 'Wedding invitation' };
const TYPED = { id: 'ubah tombol login jadi hijau', en: 'make the login button green' };
const BLUNT = { id: ['Kirim filenya sekarang.', 'Buat lebih sopan', 'Boleh tolong kirim filenya sekarang?'], en: ['Send me the file now.', 'Make it more polite', 'Could you please send me the file now?'] };

type Ours = 'id' | 'en';
/** Into the user's language when that is one of our two examples, else out of the page's. */
const pairOf = (ui: Ours, target: string): { from: Ours; to: Ours } => {
  const to = target === 'id' || target === 'en' ? target : ui === 'id' ? 'en' : 'id';
  return { from: to === 'id' ? 'en' : 'id', to };
};

/** What stands there when the feature is tried (TryIt): nothing where something is to be said. */
export function sampleOf(feature: Feature, ui: Ours, target: string): string {
  // Never in the language it is about to be translated into.
  const { from } = pairOf(ui, target);
  switch (feature) {
    case 'translate': case 'popup': return WRITTEN[from];
    case 'improve': return ROUGH[ui][0];
    case 'edit': return BLUNT[ui][0];
    case 'readAloud': return WRITTEN[ui];
    case 'screenshot': case 'screenText': return PICTURE[from];
    default: return '';
  }
}

/** How a recording is ended: the keys again, letting them go, or by itself after a silence. */
export type Ending = 'again' | 'release' | 'pause';

function momentsOf(feature: Feature, ui: Ours, { from, to }: { from: Ours; to: Ours }, ending: Ending): Moment[] {
  const speak = (said: string, before: string, after: string, mark?: 'selected'): Moment[] => [
    { step: 1, ms: 900, text: before, mark },
    { step: mark ? 2 : 1, ms: 700, text: before, mark, keys: true },
    { step: mark ? 3 : 2, ms: 2300, text: before, mark, voice: 'hears', say: said },
    ...(ending === 'again' ? [{ step: 3 as const, ms: 600, text: before, mark, voice: 'hears' as const, keys: true }] : []),
    { step: 3, ms: 700, text: before, mark, voice: 'works' },
    { step: 3, ms: 2800, text: after, mark: 'new' },
  ];
  const press = (before: string, after: Omit<Moment, 'ms' | 'step'>): Moment[] => [
    { step: 1, ms: 700, text: before },
    { step: 1, ms: 900, text: before, mark: 'selected' },
    { step: 2, ms: 800, text: before, mark: 'selected', keys: true },
    { step: 2, ms: 500, text: before, mark: 'selected' },
    { step: 3, ms: 2800, ...after },
  ];
  switch (feature) {
    case 'dictate': return speak(SAID[ui], '', SAID[ui]);
    case 'speak': return speak(SAID[from], '', SAID[to]);
    case 'translate': {
      // Once in a letter, once in a terminal: it is the same feature, with the same keys. What one
      // types there oneself is in one's own language.
      const mine = TYPED[ui], theirs = TYPED[ui === 'id' ? 'en' : 'id'];
      return [
        ...press(WRITTEN[from], { text: WRITTEN[to], mark: 'new' }),
        ...press(mine, { text: theirs, mark: 'new' }).map((m) => ({ ...m, terminal: true })),
      ];
    }
    case 'popup': return press(WRITTEN[from], { text: WRITTEN[from], mark: 'selected', result: WRITTEN[to] });
    case 'screenshot': return [
      { step: 1, ms: 900, text: PICTURE[from] },
      { step: 1, ms: 800, text: PICTURE[from], keys: true },
      { step: 2, ms: 1400, text: PICTURE[from], region: true },
      { step: 3, ms: 2800, text: PICTURE[from], region: true, result: PICTURE[to] },
    ];
    case 'screenText': return [
      { step: 1, ms: 900, text: PICTURE[from] },
      { step: 1, ms: 800, text: PICTURE[from], keys: true },
      { step: 2, ms: 1400, text: PICTURE[from], region: true },
      { step: 3, ms: 2800, text: PICTURE[from], copied: true },
    ];
    case 'subtitles': return [
      { step: 1, ms: 800, text: '' },
      { step: 1, ms: 800, text: '', keys: true },
      { step: 2, ms: 1300, text: '', heard: FILM[from] },
      { step: 3, ms: 3000, text: '', heard: FILM[from], line: FILM[to] },
    ];
    case 'readAloud': return press(WRITTEN[from], { text: WRITTEN[from], mark: 'selected', reads: true });
    case 'files': return [
      { step: 1, ms: 1300, text: PAPER[from] },
      { step: 2, ms: 1300, text: PAPER[from] },
      { step: 3, ms: 2800, text: PAPER[to], mark: 'new' },
    ];
    case 'improve': return press(ROUGH[ui][0], { text: ROUGH[ui][1], mark: 'new' });
    case 'edit': return speak(BLUNT[ui][1], BLUNT[ui][0], BLUNT[ui][2], 'selected');
    case 'again': return [
      { step: 1, ms: 1200, text: '' },
      { step: 2, ms: 800, text: '', keys: true },
      { step: 3, ms: 2800, text: SAID[ui], mark: 'new' },
    ];
  }
}

/**
 * A small screen on which a feature is shown: below, what one does (the user's own keys, or what
 * is said); in the window, what comes of it. It starts over for every feature that is picked.
 */
export default function FeatureDemo({ feature, shortcut, position, big, ending, onStep }: {
  feature: Feature;
  shortcut: string;
  ending: Ending;
  /** The step it is at (1 to 3); 0 once it rests. */
  onStep: (step: number) => void;
  /** Where the user has the recording popup, and whether it is the big one. */
  position: string;
  big: boolean;
}) {
  const { language, t } = useI18n();
  const target = useAppStore((s) => s.targetLang);
  // What one says oneself is in one's own language; what is translated to be read, not.
  const { from, to } = feature === 'speak' ? { from: language, to: language === 'id' ? 'en' as const : 'id' as const } : pairOf(language, target);
  const moments = useMemo(() => momentsOf(feature, language, { from, to }, ending), [feature, language, from, to, ending]);
  const [at, setAt] = useState(0);
  useEffect(() => {
    const last = moments.length - 1;
    if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) { setAt(last); onStep(0); return; }
    const show = (i: number) => { setAt(i); onStep(moments[i].step); };
    show(0);
    let [i, round] = [0, 1];
    let timer = setTimeout(function next() {
      if (i === last && round++ >= ROUNDS) { onStep(0); return; }
      i = i === last ? 0 : i + 1;
      show(i);
      timer = setTimeout(next, moments[i].ms);
    }, moments[0].ms);
    return () => clearTimeout(timer);
  }, [moments, onStep]);

  const now = moments[Math.min(at, moments.length - 1)];
  const picture = feature === 'screenshot' || feature === 'screenText';
  const terminal = !!now.terminal;
  // Something to answer: the text goes into a chat.
  const asked = feature === 'speak' ? ASKED[to] : feature === 'dictate' || feature === 'again' ? ASKED[language] : '';
  const keys = shortcutKeys(shortcut);
  return (
    <div className="vt-demo relative isolate h-full overflow-hidden select-none" aria-hidden="true">
      <SkinBackdrop />
      {isMac() && <div className="absolute inset-x-0 top-0 h-[13px] bg-black/15" />}
      {position === 'notch' && <div className="absolute left-1/2 top-0 h-[13px] w-[74px] -translate-x-1/2 rounded-b-[6px] bg-black" />}

      <div className={`vt-demo-window absolute left-1/2 top-[52px] w-[80%] -translate-x-1/2 overflow-hidden rounded-[9px] ${terminal ? 'is-terminal' : 'bg-field'}`}>
        <div className="vt-demo-title flex h-[19px] items-center gap-[4px] border-b border-line bg-group-2 px-2">
          {[0, 1, 2].map((n) => <span key={n} className="h-[6px] w-[6px] rounded-full bg-line-strong" />)}
        </div>
        <div className="vt-demo-page relative h-[88px] px-3.5 py-3 text-[14px] leading-[1.5] text-ink">
          {asked && <div className="mb-2.5 w-fit rounded-[9px] rounded-bl-[3px] bg-group-2 px-2.5 py-1 text-[13px] leading-[1.45] text-ink-2">{asked}</div>}
          {terminal && <span className="vt-demo-prompt">❯ </span>}
          {feature === 'subtitles' ? (
            <div className="vt-demo-film absolute inset-0"><i /><b />{now.line && <span key={now.line} className="vt-swap">{now.line}</span>}</div>
          ) : feature === 'files' ? (
            <div className="vt-demo-paper"><strong key={now.text} className={now.mark ? 'vt-demo-new' : ''}>{now.text}</strong><i /><i /><i /></div>
          ) : picture ? (
            <div className="vt-demo-sign grid h-full place-items-center rounded-[6px] px-3 text-center text-[15px] font-semibold leading-tight">{now.text}</div>
          ) : (
            <>
              <span key={now.mark === 'new' ? 'new' : 'old'} className={now.mark === 'selected' ? 'vt-demo-selected' : now.mark === 'new' ? 'vt-demo-new' : ''}>{now.text}</span>
              {now.mark !== 'selected' && <span className="vt-demo-caret" />}
            </>
          )}
          {picture && <span className={`vt-demo-region ${now.region ? 'is-drawn' : ''}`} />}
        </div>
      </div>

      <div className={`vt-demo-voice is-${position} ${big ? 'is-big' : ''} ${now.voice ? 'is-on' : ''}`}>
        <span className="h-[5px] w-[5px] shrink-0 rounded-full bg-rec" />
        <span className={`vt-demo-bars ${now.voice === 'hears' && now.say ? 'is-moving' : ''}`}>
          {Array.from({ length: big ? 30 : 10 }, (_, n) => <i key={n} />)}
        </span>
      </div>

      <div className={`vt-demo-voice is-top ${now.copied ? 'is-on' : ''}`}>
        <Check size={11} strokeWidth={3} className="text-white" /><span className="text-[11px] font-medium text-white">{t('vsCopied')}</span>
      </div>

      <div className={`vt-demo-result ${now.result ? 'is-on' : ''}`}>{now.result ?? moments[moments.length - 1].result}</div>

      {/* What one does. */}
      <div className="absolute inset-x-0 bottom-[14px] flex h-[30px] items-center justify-center">
        {now.say ? (
          <span key="say" className="vt-swap flex max-w-[88%] items-center gap-1.5 rounded-full bg-black/45 px-3 py-1.5 text-[12px] leading-none text-white">
            <Mic size={12} className="shrink-0" /><span className="truncate">“{now.say}”</span>
          </span>
        ) : now.heard || now.reads ? (
          <span key="heard" className="vt-swap flex max-w-[88%] items-center gap-2 rounded-full bg-black/45 px-3 py-1.5 text-[12px] leading-none text-white">
            <Volume2 size={13} className="shrink-0" />
            {now.heard ? <span className="truncate">“{now.heard}”</span> : <span className="vt-demo-bars is-moving is-white">{Array.from({ length: 14 }, (_, n) => <i key={n} />)}</span>}
          </span>
        ) : feature === 'files' ? (
          <span className="flex items-center gap-1.5 rounded-full bg-black/45 px-3 py-1.5 text-[12px] leading-none text-white"><FileText size={13} className="shrink-0" />{language === 'id' ? 'undangan.pdf' : 'invitation.pdf'}</span>
        ) : keys.length ? (
          <span key="keys" className="flex items-center gap-1.5">
            {keys.map((k, i) => <kbd key={i} className={`vt-demo-key ${now.keys ? 'is-down' : ''}`} style={{ transitionDelay: now.keys ? `${i * 90}ms` : '0ms' }}>{k}</kbd>)}
          </span>
        ) : <span className="text-[12px] text-white">{t('homeNoKeys')}</span>}
      </div>
    </div>
  );
}
