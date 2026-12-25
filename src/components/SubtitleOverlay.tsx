import { useCallback, useEffect, useLayoutEffect, useRef, useState, type PointerEvent } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';
import { getCurrentWebviewWindow } from '@tauri-apps/api/webviewWindow';
import { getCurrentWindow } from '@tauri-apps/api/window';
import { ArrowRight, Captions, ChevronDown, ChevronLeft, Download, SlidersHorizontal, Volume2, VolumeX, X } from 'lucide-react';
import { useI18n, type TranslationKey } from '@/i18n';
import { useHandCursor } from '@/hooks/useHandCursor';
import { useAppStore } from '@/stores/appStore';
import { diag, errorKind } from '@/services/diag';
import { FilmFollower } from '@/services/filmFollower';
import { startTranslator } from '@/services/localTranslator';
import { RestingTranslator } from '@/services/restingTranslator';
import { downloadModels, missingModels, type ModelNeed } from '@/services/models';
import { BESIDE, SIZES, dots, dragged, intoLanguage, lettersIn, readSubtitlePrefs, saveSubtitlePrefs, subtitleModels, type SubtitlePrefs } from '@/services/subtitlePrefs';
import { SpeechCutter } from '@/utils/speechCutter';
import { OneYou } from '@/utils/oneYou';
import { OtherLanguage } from '@/utils/otherLanguage';
import { together } from '@/utils/script';
import { HEARD, SPOKEN, canSay, isSpoken, type Spoken } from '@/utils/spokenLanguages';
import { SubtitleFlow, type SubtitleView } from '@/utils/subtitleFlow';
import { isMac, languageName } from '@/utils/helpers';

type Stage =
  | { is: 'checking' | 'loading' | 'listening' | 'nothing' }
  | { is: 'missing'; need: ModelNeed[] }
  | { is: 'downloading'; done: number; need: ModelNeed[] }
  | { is: 'failed'; note: TranslationKey; need?: ModelNeed[] };

/** The options need this much, and the messages beside their buttons, also over a small subtitle. */
const OPTIONS_WIDTH = 640;
const MESSAGE_WIDTH = 800;
/** The edges that can be dragged. By the corners the letters grow along. */
const EDGES = [
  { side: -1, corner: false, at: 'inset-y-3 left-0 w-2.5 cursor-ew-resize' },
  { side: 1, corner: false, at: 'inset-y-3 right-0 w-2.5 cursor-ew-resize' },
  { side: -1, corner: true, at: 'left-0 top-0 h-3.5 w-3.5 cursor-nwse-resize' },
  { side: 1, corner: true, at: 'right-0 top-0 h-3.5 w-3.5 cursor-nesw-resize' },
  { side: -1, corner: true, at: 'bottom-0 left-0 h-3.5 w-3.5 cursor-nesw-resize' },
  { side: 1, corner: true, at: 'bottom-0 right-0 h-3.5 w-3.5 cursor-nwse-resize' },
] as const;
/** An app that has to do with sound (src-tauri/src/computer_sound.rs). */
interface Player { id: string; name: string; playing: boolean }

/** Choices beside each other in a list. */
const COLUMNS = 3;
const LINE = 1.36;
const LINES = 2;
/** Above and below the text. */
const EDGE = 26;
const BUTTON = 26;
/** The messages with a button need this much. */
const LEAST_HEIGHT = 88;
/** Nothing said for this long: the text goes, and with it the box over the picture. */
const CLEAR_MS = 5000;

const EMPTY: SubtitleView = { blocks: [], open: { said: '', out: '', joins: false } };

/**
 * Subtitles over whatever the computer plays (src-tauri/src/subtitles.rs listens). The window only
 * exists while they are on, and everything they need lives and ends with it.
 */
export default function SubtitleOverlay() {
  useHandCursor();
  const { t, language } = useI18n();
  const settingsLoaded = useAppStore((s) => s.settingsLoaded);
  const [prefs, setPrefs] = useState<SubtitlePrefs>(readSubtitlePrefs);
  const [stage, setStage] = useState<Stage>({ is: 'checking' });
  const [view, setView] = useState<SubtitleView>(EMPTY);
  const [options, setOptions] = useState(false);
  /** A list is open: of the languages, for this side of the translation, or of the apps. */
  const [choosing, setChoosing] = useState<'from' | 'to' | 'app' | null>(null);
  const [players, setPlayers] = useState<Player[]>([]);
  /** Another language is spoken than the one that is listened to. */
  const [other, setOther] = useState<Spoken | null>(null);
  const otherRef = useRef<OtherLanguage | null>(null);
  const [round, setRound] = useState(0); // start again with the same choices
  const { from, translate, app } = prefs;
  const only = app?.id ?? null;
  const to = intoLanguage(from, prefs.to, language);
  // Only where the film can be made softer under the voice (a Mac, so far).
  const [canSpeak, setCanSpeak] = useState<boolean | null>(null);
  const [mute, setMute] = useState(false);
  useEffect(() => { void invoke<boolean>('subtitles_can_speak').then(setCanSpeak, () => setCanSpeak(false)); }, []);
  const speak = translate && prefs.voice !== 'off' && canSpeak === true && canSay(to);
  const voiceRef = useRef(prefs.voice);
  voiceRef.current = prefs.voice;
  const size = prefs.own ?? SIZES[prefs.size];
  // The buttons lie over the text on a Mac, and beside it where they are always there.
  const letters = lettersIn(isMac() ? size.width : size.width - 3 * BUTTON, size.px);
  const lettersRef = useRef(letters);
  lettersRef.current = letters;
  const followerRef = useRef<FilmFollower | null>(null);
  useEffect(() => followerRef.current?.fits(letters), [letters]);

  const change = (next: Partial<SubtitlePrefs>) => {
    setPrefs((p) => {
      const now = { ...p, ...next, at: readSubtitlePrefs().at }; // it may have been dragged since
      saveSubtitlePrefs(now);
      return now;
    });
  };

  const choice = `${from} ${translate && to} ${speak} ${only}`;
  const choiceRef = useRef(choice);
  choiceRef.current = choice;

  // Listen, for as long as these choices stand.
  useEffect(() => {
    if (canSpeak === null) return;
    let over = false;
    let translator: RestingTranslator | null = null;
    let flow: SubtitleFlow | null = null;
    let film: FilmFollower | null = null;
    let quiet: ReturnType<typeof setTimeout> | undefined;
    const took: number[] = []; // each translation, in ms
    const offs: Promise<() => void>[] = [];
    setView(EMPTY);
    setMute(false);
    setOther(null);
    const others = otherRef.current = new OtherLanguage((l) => { if (!over) setOther(l); });
    setStage({ is: 'checking' });
    // The reason and the way on have to be seen: not behind the last sentence or the options.
    const halt = (why: Stage) => {
      film?.end();
      flow?.end();
      translator?.end();
      setView(EMPTY);
      setOptions(false);
      setChoosing(null);
      setStage(why);
    };
    void (async () => {
      try {
        const need = await missingModels(subtitleModels({ from, to: translate ? to : null, speak }));
        if (over) return;
        if (need.length) return halt({ is: 'missing', need });
        setStage({ is: 'loading' });
        const t0 = performance.now();
        if (translate) {
          translator = new RestingTranslator(() => startTranslator(from, to));
          await translator.wake();
        }
        if (over) return translator?.end();
        const engine = translator?.translate, you = to === 'id' ? new OneYou() : null;
        const into = engine ? async (text: string) => {
          const t = performance.now();
          const out = await engine(text);
          took.push(performance.now() - t);
          return you ? you.put(text, out) : out;
        } : null;
        diag('subtitles', `translator ready in ${Math.round(performance.now() - t0)}ms`);
        // Of a video on YouTube every line is known beforehand; of anything else once it was said.
        let live = EMPTY, exact = false;
        // The text never waits for the voice: that has to say one sentence after the other, and was
        // up to ten seconds behind the film.
        flow = new SubtitleFlow(into, (v) => { live = v; if (!exact) setView(v); });
        film = followerRef.current = new FilmFollower({
          from,
          to: translate ? to : from,
          translate: into,
          app: only,
          translated: () => { if (translator?.rest()) diag('subtitles', 'every line is translated, the translator rests'); },
          voice: () => (speak ? voiceRef.current : null),
          show: (l) => {
            if (l && !exact) { exact = true; flow?.restart(); }
            exact = l !== null;
            setView(l ? { blocks: l.out ? [{ ...l, joins: false }] : [], open: EMPTY.open, whole: true } : live);
            if (l) others.fits();
          },
          speaks: (all) => others.names(all.find((l): l is Spoken => isSpoken(l)) ?? null),
        });
        film.fits(lettersRef.current);
        const cutter = speak ? new SpeechCutter(from) : null;
        let saying: Promise<unknown> = Promise.resolve(); // one after the other, in the order they were said
        const sayAll = (parts: string[]) => parts.forEach((part) => {
          saying = saying
            .then(() => into?.(part))
            .then((text) => {
              if (!text || over || film?.leads) return;
              return invoke('subtitles_say', { text, lang: to, voice: voiceRef.current });
            })
            .catch((e) => diag('subtitles', `not said: ${errorKind(String(e))}`));
        });
        offs.push(
          listen<{ said: string[]; open: string }>('subtitle', ({ payload }) => {
            film?.hear(payload.said, payload.open);
            if (!film?.leads) flow?.hear(payload.said, payload.open);
            const parts = cutter?.hear(payload.said, payload.open) ?? [];
            if (!film?.voiceWaits) sayAll(parts);
            clearTimeout(quiet);
            quiet = setTimeout(() => flow?.clear(), CLEAR_MS);
          }),
          listen<{ on: boolean; ago: number }>('subtitle-sound', ({ payload }) => film?.sound(payload.on, payload.ago)),
          listen<{ language: string | null }>('subtitle-other', ({ payload }) => {
            const l = payload.language;
            // While the captions of the film fit what is heard, it is the right language.
            others.hears(isSpoken(l) && !film?.leads ? l : null);
          }),
          listen<{ state: 'loading' | 'listening' | 'nothing' | 'mute' | 'failed'; why?: string }>('subtitle-state', ({ payload }) => {
            if (payload.state === 'failed') halt({ is: 'failed', note: 'subFailed' });
            else if (payload.state === 'mute') setMute(true);
            else setStage({ is: payload.state });
          }),
        );
        await Promise.all(offs);
        if (!over) await invoke('subtitles_listen', { model: HEARD[from][0], lang: from, speak, only });
      } catch (e) {
        diag('subtitles', `not started: ${errorKind(String(e))}`);
        if (!over) halt({ is: 'failed', note: 'subFailed' });
      }
    })();
    return () => {
      over = true;
      clearTimeout(quiet);
      took.sort((a, b) => a - b);
      if (took.length) diag('subtitles', `translated ${took.length} times, half in ${Math.round(took[took.length >> 1])}ms, nine in ten in ${Math.round(took[Math.floor(took.length * 0.9)])}ms, at most ${Math.round(took[took.length - 1])}ms`);
      film?.end();
      flow?.end();
      translator?.end();
      offs.forEach((off) => void off.then((f) => f()));
      void invoke('subtitles_stop').catch(() => {});
    };
  }, [from, to, translate, speak, only, canSpeak, round]);

  const download = async (needed: ModelNeed[]) => {
    // Something else may be chosen meanwhile, and already be running: then it is only downloaded.
    const wanted = () => choiceRef.current === choice;
    setStage({ is: 'downloading', done: 0, need: needed });
    try {
      await downloadModels(needed, (done) => { if (wanted()) setStage({ is: 'downloading', done, need: needed }); });
      if (wanted()) setRound((n) => n + 1);
    } catch (e) {
      diag('subtitles', `download failed: ${errorKind(String(e))}`);
      if (wanted()) setStage({ is: 'failed', note: 'subNoDownload', need: needed });
    }
  };

  // The sentence being said keeps its line when it is finished (the next id is its own).
  const lines: { id: number; text: string }[] = [];
  for (const l of [...view.blocks, { id: (view.blocks[view.blocks.length - 1]?.id ?? 0) + 1, ...view.open }]) {
    const before = lines[lines.length - 1];
    if (!l.out) continue;
    if (l.joins && before) before.text = together([before.text, l.out]);
    else lines.push({ id: l.id, text: l.out });
  }
  const said = [...view.blocks.slice(-1).map((b) => b.said), view.open.said].filter(Boolean).reduce((a, b) => (a ? together([a, b]) : b), '');
  // Heard with the ears for another language it is nonsense: better the way out of it.
  const wrong = other !== null && other !== from && stage.is === 'listening';
  const text = lines.length > 0 && !wrong;

  const resting = !text && !options && !wrong && stage.is === 'listening';
  const [greeted, setGreeted] = useState(false);
  useEffect(() => {
    if (stage.is !== 'listening') return setGreeted(false);
    const timer = setTimeout(() => setGreeted(true), CLEAR_MS);
    return () => clearTimeout(timer);
  }, [stage.is]);
  // Between two scenes only the two buttons stay, faint.
  const bare = resting && greeted;
  const original = prefs.original && prefs.translate;
  const usual = Math.max(LEAST_HEIGHT, Math.ceil(size.px * LINE * LINES + EDGE + (original ? size.px * 0.62 * 1.4 + 6 : 0)));
  const voices = canSpeak && translate && canSay(to);
  const rows = 3 + (voices ? 1 : 0) + (isMac() ? 2 : 0);
  const listed = SPOKEN.filter((l) => choosing !== 'to' || l !== from);
  // The chosen one stays in the list, also while it is closed.
  const apps = app && !players.some((p) => p.id === app.id) ? [...players, { ...app, playing: false }] : players;
  const choices = choosing === 'app' ? apps.length + 1 : listed.length;
  const height = !options ? usual : Math.max(usual, choosing ? EDGE + 34 + Math.ceil(choices / COLUMNS) * 34 + 22 : EDGE + rows * 34 - 6 + (speak ? 24 : 0));
  const width = Math.max(options ? OPTIONS_WIDTH : text || bare ? 0 : MESSAGE_WIDTH, size.width);
  // Where the user drags it, it opens next time. Kept is the place it has with words in it; the box of
  // the messages, with which it opens, is wider and lies around that place. Without this it stood a
  // little farther to the right every time it was opened.
  const usualRef = useRef([size.width, usual]);
  usualRef.current = [size.width, usual];
  useLayoutEffect(() => {
    if (!settingsLoaded) return;
    const at = readSubtitlePrefs().at, [w, h] = usualRef.current;
    void invoke('subtitles_show', { width, height, at: at ? [at[0] - ((width - w) / 2) * dots(), at[1] - (height - h) * dots()] : null }).catch(() => {});
  }, [settingsLoaded, width, height]);

  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const off = getCurrentWindow().onMoved(() => {
      clearTimeout(timer);
      timer = setTimeout(() => {
        void invoke<[number, number] | null>('subtitles_place').then((at) => {
          // While the options are open the window is larger: it grew upwards and to both sides.
          const [w, h] = usualRef.current;
          if (at) saveSubtitlePrefs({ ...readSubtitlePrefs(), at: [at[0] + ((window.innerWidth - w) / 2) * dots(), at[1] + (window.innerHeight - h) * dots()] });
        }).catch(() => {});
      }, 400);
    });
    return () => { clearTimeout(timer); void off.then((f) => f()); };
  }, []);

  // The newest line is always the lowest one. A new line pushes the others up, in one short move.
  const textRef = useRef<HTMLDivElement>(null);
  // The box is as high as its text. Once that took two lines it stays so until the text goes: a box
  // that goes up and down with every sentence is no rest for the eyes.
  const [both, setBoth] = useState(false);
  const tallRef = useRef(0);
  useLayoutEffect(() => {
    const el = textRef.current;
    if (!el) { tallRef.current = 0; setBoth(false); return; }
    const line = size.px * LINE;
    if (el.scrollHeight > line * 1.5) setBoth(true);
    const more = Math.round((el.scrollHeight - Math.max(tallRef.current, el.clientHeight)) / line);
    if (tallRef.current && more > 0 && !matchMedia('(prefers-reduced-motion: reduce)').matches) {
      el.firstElementChild?.animate([{ transform: `translateY(${Math.min(more, LINES) * line}px)` }, { transform: 'none' }], { duration: 180, easing: 'cubic-bezier(0.2, 0, 0, 1)' });
    }
    tallRef.current = el.scrollHeight;
    // The strip under a line is a little higher than the line: of the one that went, no edge stays.
    el.style.clipPath = el.scrollHeight - el.clientHeight > line / 2 ? 'inset(0.11em 0 0 0)' : '';
    el.scrollTop = el.scrollHeight;
  }, [view, size.px, height, options]);

  // What each language would still have to download, while they are listed.
  const [sizes, setSizes] = useState<Partial<Record<Spoken, number>>>({});
  useEffect(() => {
    if (!choosing || choosing === 'app') return;
    let over = false;
    setSizes({});
    for (const l of SPOKEN) {
      const [a, b] = choosing === 'from' ? [l, intoLanguage(l, prefs.to, language)] : [from, l];
      if (a === b) continue;
      void missingModels(subtitleModels({ from: a, to: translate ? b : null, speak: false })).then((all) => {
        if (!over) setSizes((s) => ({ ...s, [l]: all.reduce((n, m) => n + m.mb, 0) }));
      }).catch(() => {});
    }
    return () => { over = true; };
  }, [choosing, from, prefs.to, translate, language]);
  // Which apps there are, and which of them play, while they are listed.
  useEffect(() => {
    if (choosing !== 'app') return;
    let over = false;
    const look = () => void invoke<Player[]>('subtitles_apps').then((all) => { if (!over) setPlayers(all); }).catch(() => {});
    look();
    const timer = setInterval(look, 1500);
    return () => { over = true; clearInterval(timer); };
  }, [choosing]);
  const choose = (l: Spoken) => {
    change(choosing === 'to' ? { to: l } : { from: l });
    setChoosing(null);
  };

  const close = useCallback(() => void invoke('subtitles_close'), []);
  // Only the words: what has to be read or pressed keeps its box.
  const plain = isMac() && prefs.look === 'lines' && text && !options;
  const boxless = isMac() && (bare || plain);

  // Over the film there is nothing but the words. The buttons, and the edges that can be dragged, come
  // when the mouse does.
  const over = isMac() && (text || bare) && !options;
  const [near, setNear] = useState(false);
  useEffect(() => {
    if (!isMac()) return;
    const off = getCurrentWebviewWindow().listen<[number, number] | null>('pointer-at', ({ payload }) => setNear(payload !== null));
    return () => void off.then((f) => f());
  }, []);
  const pulled = useRef<{ x: number; from: { width: number; px: number } } | null>(null);
  const [pulling, setPulling] = useState(false);
  const letGo = () => { pulled.current = null; setPulling(false); };
  const here = near || pulling;

  const button = 'grid h-[26px] w-[26px] place-items-center rounded-[7px] text-white/75 hover:bg-white/15 hover:text-white transition-colors';
  const chip = (on: boolean) => `h-7 rounded-[7px] px-2.5 text-[12.5px] transition-colors ${on ? 'bg-white text-black font-medium' : 'bg-white/10 text-white/80 hover:bg-white/20'}`;
  const action = 'vt-press flex h-8 shrink-0 items-center gap-1.5 rounded-[8px] bg-white px-3.5 text-[13px] font-medium text-black hover:bg-white/90';
  const need = 'need' in stage ? stage.need ?? [] : [];
  const mb = need.reduce((n, m) => n + m.mb, 0);
  // The subtitles are there already, only the voice is not.
  const voiceOnly = need.length > 0 && need.every((m) => m.id === 'voice');
  // The two everybody begins with are not named.
  const added = [from, to].find((l) => l !== 'en' && l !== 'id' && need.some((m) => m.id === HEARD[l][0] || m.id.split('-').includes(l)));
  const done = stage.is === 'downloading' ? stage.done : 0;
  const pair = `${languageName(from, language)}${translate ? ` → ${languageName(to, language)}` : ''}`;

  // Taken anywhere but at a button or an edge, the window is moved: on the words, beside them, and
  // where nothing is drawn (dress_subtitles).
  const move = (e: PointerEvent<HTMLDivElement>) => {
    if (e.button !== 0 || (e.target as HTMLElement).closest('button, [data-edge]')) return;
    void invoke('move_with_mouse', { grab: [e.clientX / window.innerWidth, e.clientY / window.innerHeight] }).catch(() => {});
  };
  return (
    <div onPointerDown={move} className="vt-subtitles relative isolate flex h-screen w-screen cursor-grab select-none items-end justify-center">
      {over && <div className={`pointer-events-none absolute inset-0 -z-10 rounded-[14px] bg-black/25 shadow-[inset_0_0_0_1px_rgb(255_255_255/0.4)] transition-opacity duration-150 ${here ? '' : 'opacity-0'}`}><span className="absolute left-1/2 top-[5px] h-[3px] w-8 -translate-x-1/2 rounded-full bg-white/60" /></div>}
      <div
        className={`flex items-end overflow-hidden text-white ${over && text && view.whole ? 'w-fit max-w-full' : 'w-full'} transition-colors duration-200 ${isMac() ? 'rounded-[14px]' : 'h-full'} ${boxless ? 'bg-transparent' : 'bg-[rgb(18_18_20/0.86)]'}`}
      >
        <div className="min-w-0 flex-1 py-[13px]" style={over ? { paddingInline: BESIDE } : { paddingLeft: 20 }}>
          {options && choosing === 'app' ? (
            <div className="text-[12.5px]">
              <div className="flex h-7 items-center gap-1.5">
                <button type="button" onClick={() => setChoosing(null)} aria-label={t('subBack')} title={t('subBack')} className="-ml-1.5 grid h-7 w-7 place-items-center rounded-[7px] text-white/75 transition-colors hover:bg-white/15 hover:text-white"><ChevronLeft size={16} /></button>
                <span className="font-semibold">{t('subFrom')}</span>
              </div>
              <div className="mt-1.5 grid gap-1.5" style={{ gridTemplateColumns: `repeat(${COLUMNS}, minmax(0, 1fr))` }}>
                {[null, ...apps].map((p) => {
                  const on = (p?.id ?? null) === only;
                  return (
                    <button key={p?.id ?? ''} type="button" aria-pressed={on} onClick={() => { change({ app: p ? { id: p.id, name: p.name } : undefined }); setChoosing(null); }} className={`${chip(on)} flex items-center justify-between gap-2`}>
                      <span className="truncate">{p ? p.name : t('subFromAll')}</span>
                      {p?.playing && <Volume2 size={13} aria-label={t('subFromPlaying')} className={`shrink-0 ${on ? 'text-black/60' : 'text-white/70'}`} />}
                    </button>
                  );
                })}
              </div>
              <p className="mt-1.5 truncate text-[11.5px] leading-[16px] text-white/60">{t('subFromNote')}</p>
            </div>
          ) : options && choosing ? (
            <div className="text-[12.5px]">
              <div className="flex h-7 items-center gap-1.5">
                <button type="button" onClick={() => setChoosing(null)} aria-label={t('subBack')} title={t('subBack')} className="-ml-1.5 grid h-7 w-7 place-items-center rounded-[7px] text-white/75 transition-colors hover:bg-white/15 hover:text-white"><ChevronLeft size={16} /></button>
                <span className="font-semibold">{t(choosing === 'from' ? 'subHeard' : 'subInto')}</span>
              </div>
              <div className="mt-1.5 grid gap-1.5" style={{ gridTemplateColumns: `repeat(${COLUMNS}, minmax(0, 1fr))` }}>
                {listed.map((l) => {
                  const on = l === (choosing === 'from' ? from : to);
                  return (
                    <button key={l} type="button" aria-pressed={on} onClick={() => choose(l)} className={`${chip(on)} flex items-center justify-between gap-2`}>
                      <span className="truncate">{languageName(l, language)}</span>
                      {sizes[l] ? <span className={`shrink-0 text-[11px] tabular-nums ${on ? 'text-black/60' : 'text-white/60'}`}>{sizes[l]} MB</span> : null}
                    </button>
                  );
                })}
              </div>
              <p className="mt-1.5 truncate text-[11.5px] leading-[16px] text-white/60">{choosing === 'from' && `${t('subLanguagesLight')} `}{t('subLanguagesNote')}</p>
            </div>
          ) : options ? (
            <div className="grid grid-cols-[auto_1fr] items-center gap-x-3 gap-y-1.5 text-[12.5px] text-white/70">
              <span>{t('subLanguages')}</span>
              <span className="flex items-center gap-1.5">
                <button type="button" onClick={() => setChoosing('from')} aria-label={`${t('subHeard')}: ${languageName(from, language)}`} className={`${chip(false)} flex items-center gap-1`}>{languageName(from, language)}<ChevronDown size={13} className="text-white/60" /></button>
                {translate && (
                  <>
                    <ArrowRight size={13} className="shrink-0 text-white/60" />
                    <button type="button" onClick={() => setChoosing('to')} aria-label={`${t('subInto')}: ${languageName(to, language)}`} className={`${chip(false)} flex items-center gap-1`}>{languageName(to, language)}<ChevronDown size={13} className="text-white/60" /></button>
                  </>
                )}
              </span>
              {isMac() && (
                <>
                  <span>{t('subFrom')}</span>
                  <span className="flex"><button type="button" onClick={() => setChoosing('app')} aria-label={`${t('subFrom')}: ${app?.name ?? t('subFromAll')}`} className={`${chip(false)} flex max-w-[260px] items-center gap-1`}><span className="truncate">{app?.name ?? t('subFromAll')}</span><ChevronDown size={13} className="shrink-0 text-white/60" /></button></span>
                </>
              )}
              <span>{t('subShown')}</span>
              <span className="flex gap-1.5">
                {([['subShowTranslation', true, false], ['subShowBoth', true, true], ['subShowSaid', false, false]] as const).map(([k, tr, or]) => {
                  const on = translate === tr && (!tr || prefs.original === or);
                  return <button key={k} type="button" aria-pressed={on} onClick={() => change({ translate: tr, original: or })} className={chip(on)}>{t(k)}</button>;
                })}
              </span>
              {voices && (
                <>
                  <span>{t('subVoice')}</span>
                  <span className="flex gap-1.5">
                    {([['off', 'subVoiceOff'], ['auto', 'subVoiceAuto'], ['high', 'subVoiceHigh'], ['low', 'subVoiceLow']] as const).map(([v, k]) => (
                      <button key={v} type="button" aria-pressed={prefs.voice === v} onClick={() => change({ voice: v })} className={chip(prefs.voice === v)}>{t(k)}</button>
                    ))}
                  </span>
                  {speak && <span className="col-start-2 -mt-0.5 text-[11.5px] leading-[18px] text-white/60">{t(mute ? 'subVoiceMute' : 'subVoiceNote')}</span>}
                </>
              )}
              <span>{t('subSize')}</span>
              <span className="flex gap-1.5">
                {(['s', 'm', 'l'] as const).map((s) => <button key={s} type="button" aria-pressed={!prefs.own && prefs.size === s} onClick={() => change({ size: s, own: undefined })} className={chip(!prefs.own && prefs.size === s)}>{t(s === 's' ? 'subSmall' : s === 'm' ? 'subMedium' : 'subLarge')}</button>)}
                <span className="self-center pl-1.5 text-[11.5px] text-white/60">{t('subSizeDrag')}</span>
              </span>
              {isMac() && (
                <>
                  <span>{t('subLook')}</span>
                  <span className="flex gap-1.5">
                    {(['lines', 'box'] as const).map((l) => <button key={l} type="button" aria-pressed={prefs.look === l} onClick={() => change({ look: l })} className={chip(prefs.look === l)}>{t(l === 'lines' ? 'subLookPlain' : 'subLookBox')}</button>)}
                  </span>
                </>
              )}
            </div>
          ) : text ? (
            <>
              <div ref={textRef} className={`overflow-hidden font-medium ${view.whole ? 'text-center' : ''}`} style={{ fontSize: size.px, lineHeight: LINE, minHeight: both ? Math.ceil(size.px * LINE * LINES) : undefined, maxHeight: Math.ceil(size.px * LINE * LINES) }}>
                <div>
                  {lines.map((l) => <p key={l.id} dir="auto"><span className={plain ? 'vt-over-film' : ''}>{l.text}</span></p>)}
                </div>
              </div>
              {original && said && (
                // Its end is what is being said now.
                <p dir={from === 'ar' ? 'ltr' : 'rtl'} className={`mt-1.5 truncate ${view.whole ? 'text-center' : from === 'ar' ? 'text-right' : 'text-left'} ${plain ? 'text-white/85' : 'text-white/60'}`} style={{ fontSize: size.px * 0.62, lineHeight: 1.4 }}><bdi dir="auto" className={plain ? 'vt-over-film' : ''}>{said}</bdi></p>
              )}
            </>
          ) : !bare && (
            <div role="status" className="vt-fade flex min-h-[40px] items-center gap-3.5 text-[13.5px] leading-[1.45]">
              <Captions size={20} className="pointer-events-none shrink-0 text-white/70" />
              <span className="min-w-0 flex-1">
                {wrong ? (
                  <>
                    <span className="block font-semibold">{t('subOther').replace('{language}', languageName(other, language))}</span>
                    <span className="block text-white/70">{t('subOtherNote').replace('{language}', languageName(from, language))}</span>
                  </>
                ) : stage.is === 'missing' || stage.is === 'downloading' ? (
                  <>
                    <span className="block font-semibold tabular-nums">{stage.is === 'downloading' ? `${t('subGetting')} ${Math.floor(done * 100)}%` : t(voiceOnly ? 'subVoiceGet' : added ? 'subLanguageGet' : 'subGetTitle').replace('{mb}', String(mb)).replace('{language}', languageName(added ?? from, language))}</span>
                    {stage.is === 'missing'
                      ? <span className="block text-white/70">{t('subGetNote')}</span>
                      : <span className="mt-2 block h-1.5 max-w-[340px] overflow-hidden rounded-full bg-white/20"><span className="block h-full rounded-full bg-white transition-[width] duration-200" style={{ width: `${Math.round(done * 100)}%` }} /></span>}
                  </>
                ) : stage.is === 'nothing' ? (
                  <>
                    <span className="block font-semibold">{app ? t('subNothingFrom').replace('{app}', app.name) : t('subNothing')}</span>
                    <span className="block text-white/70">{t(isMac() ? 'subNothingMac' : 'subNothingNote')}</span>
                  </>
                ) : stage.is === 'failed' ? <span className="font-semibold">{t(stage.note)}</span> : (
                  <>
                    <span className={`block font-semibold ${stage.is === 'listening' ? '' : 'vt-shimmer'}`}>{t(stage.is === 'listening' ? 'subListening' : 'subPreparing')}</span>
                    <span className="block text-white/70">{pair}</span>
                  </>
                )}
              </span>
              {wrong && (
                <span className="flex shrink-0 gap-1.5">
                  <button type="button" onClick={() => otherRef.current?.refuse()} className="vt-press h-8 rounded-[8px] bg-white/10 px-3 text-[13px] text-white/85 hover:bg-white/20">{t('subOtherNo')}</button>
                  <button type="button" onClick={() => change({ from: other })} className={action}>{t('subOtherYes').replace('{language}', languageName(other, language))}</button>
                </span>
              )}
              {stage.is === 'missing' && <button type="button" onClick={() => void download(need)} className={action}><Download size={14} />{t('subGet')}</button>}
              {stage.is === 'failed' && <button type="button" onClick={() => (stage.note === 'subNoDownload' ? void download(need) : setRound((n) => n + 1))} className={action}>{t('popupRetry')}</button>}
              {stage.is === 'nothing' && app && <button type="button" onClick={() => change({ app: undefined })} className="vt-press h-8 shrink-0 rounded-[8px] bg-white/10 px-3 text-[13px] text-white/85 hover:bg-white/20">{t('subFromAll')}</button>}
              {stage.is === 'nothing' && isMac() && <button type="button" onClick={() => void invoke('subtitles_permission')} className={action}>{t('subAllow')}</button>}
            </div>
          )}
        </div>
        <div
          // Always at the same place, beside the lowest line: also when the text or the options grow above it.
          style={{ [over ? 'bottom' : 'marginBottom']: (size.px * LINE + EDGE - BUTTON) / 2 - 4 }}
          className={`flex shrink-0 gap-0.5 p-1 transition-opacity duration-150 ${over ? `absolute right-3 rounded-[11px] ${bare ? 'bg-black/70' : 'bg-[rgb(18_18_20/0.94)]'} ${here ? '' : bare ? 'opacity-40' : 'opacity-0'}` : `mx-2 self-end ${bare ? 'opacity-40 hover:opacity-100' : ''}`}`}
        >
          {voices && (
            <button type="button" onClick={() => change({ voice: speak ? 'off' : 'auto' })} aria-pressed={speak} aria-label={t(speak ? 'subVoiceStop' : 'subVoiceStart')} title={t(speak ? 'subVoiceStop' : 'subVoiceStart')} className={`${button} ${speak ? 'text-white' : ''}`}>{speak ? <Volume2 size={15} /> : <VolumeX size={15} />}</button>
          )}
          <button type="button" onClick={() => { setOptions((v) => !v); setChoosing(null); }} aria-expanded={options} aria-label={t('subOptions')} title={t('subOptions')} className={`${button} ${options ? 'bg-white/20 text-white' : ''}`}><SlidersHorizontal size={14} /></button>
          <button type="button" onClick={close} aria-label={t('subClose')} title={t('subClose')} className={button}><X size={15} /></button>
        </div>
      </div>
      {(text || bare) && !options && EDGES.map(({ side, corner, at }) => (
        <div
          key={at}
          data-edge
          className={`absolute ${at}`}
          onPointerDown={(e) => {
            if (e.button !== 0) return;
            e.currentTarget.setPointerCapture(e.pointerId);
            pulled.current = { x: e.screenX, from: { width: size.width, px: size.px } };
            setPulling(true);
          }}
          onPointerMove={(e) => { if (pulled.current) change({ own: dragged(pulled.current.from, side * (e.screenX - pulled.current.x), corner) }); }}
          onPointerUp={letGo}
          onPointerCancel={letGo}
        />
      ))}
    </div>
  );
}
