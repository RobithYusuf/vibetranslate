import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { isLinux, isMac } from '@/utils/helpers';
import { hintFor } from '@/utils/keyboardHint';
import { sideModifierFromCode } from '@/utils/mouseShortcut';
import { KeyPicture } from './KeyboardHint';

/** How long the finished shortcut is held down before its keys leave the keyboard. */
const HOLD = 300;
const FLIGHT = 520;
const APART = 60;
const OPEN = 300;
const CLOSE = 260;

const still = () => window.matchMedia('(prefers-reduced-motion: reduce)').matches;
const lerp = (a: number, b: number, k: number) => a + (b - a) * k;

const SIGNS: Record<string, string> = {
  Backquote: '`', Minus: '-', Equal: '=', BracketLeft: '[', BracketRight: ']', Backslash: '\\', Semicolon: ';', Quote: "'",
  Comma: ',', Period: '.', Slash: '/',
};
const idOf = (code: string) => sideModifierFromCode(code) ?? SIGNS[code] ?? code.replace(/^(Key|Digit)/, '');

/** The keys and mouse buttons that are down right now, as ids of the picture. */
function useDown(on: boolean): string[] {
  const [down, setDown] = useState<string[]>([]);
  useEffect(() => {
    if (!on) return;
    setDown([]);
    const add = (id: string) => setDown((d) => (d.includes(id) ? d : [...d, id]));
    const drop = (id: string) => setDown((d) => d.filter((k) => k !== id));
    const keyDown = (e: KeyboardEvent) => add(idOf(e.code));
    const keyUp = (e: KeyboardEvent) => {
      // macOS never reports the release of a letter while Command is down: with it they all go.
      if (e.key === 'Meta') setDown([]); else drop(idOf(e.code));
    };
    const mouseDown = (e: MouseEvent) => { if (e.button) add(`m${e.button}`); };
    const mouseUp = (e: MouseEvent) => drop(`m${e.button}`);
    const none = () => setDown([]);
    window.addEventListener('keydown', keyDown, true);
    window.addEventListener('keyup', keyUp, true);
    window.addEventListener('mousedown', mouseDown, true);
    window.addEventListener('mouseup', mouseUp, true);
    window.addEventListener('blur', none);
    return () => {
      window.removeEventListener('keydown', keyDown, true);
      window.removeEventListener('keyup', keyUp, true);
      window.removeEventListener('mousedown', mouseDown, true);
      window.removeEventListener('mouseup', mouseUp, true);
      window.removeEventListener('blur', none);
    };
  }, [on]);
  return down;
}

/** Let the key caps in `caps` fly in from where their keys are on the picture. */
function flyHome(caps: HTMLElement[], keys: (Element | null)[]): number {
  caps.forEach((cap, i) => {
    const key = keys[Math.min(i, keys.length - 1)];
    if (!key) return;
    const [a, b] = [key.getBoundingClientRect(), cap.getBoundingClientRect()];
    const zoom = b.width / Math.max(1, cap.offsetWidth);
    const dx = (a.left + a.width / 2 - b.left - b.width / 2) / zoom;
    const dy = (a.top + a.height / 2 - b.top - b.height / 2) / zoom;
    const size = Math.max(0.6, Math.min(3, a.height / b.height));
    const frames = Array.from({ length: 25 }, (_, f): Keyframe => {
      const t = f / 24;
      const k = 1 - (1 - t ** 1.5) ** 3.4;
      // Up and over in an arc, then the cap is pressed into its place and comes back up.
      const arc = Math.sin(Math.PI * k) * (18 + 10 * i);
      const press = t > 0.72 ? Math.sin(((t - 0.72) / 0.28) * Math.PI) * 2.5 : 0;
      return { transform: `translate(${dx * (1 - k) + arc}px, ${dy * (1 - k) + press}px) scale(${lerp(size, 1, k)})` };
    });
    cap.animate(frames, { duration: FLIGHT, delay: i * APART, fill: 'backwards' });
  });
  return FLIGHT + (caps.length - 1) * APART;
}

/**
 * Under a shortcut that is being changed: a keyboard that opens out of the row, on which the keys
 * go down as they are pressed. The picture moves in on them; when the shortcut is complete a ripple
 * runs through the keyboard and the pressed keys fly up to become the row's key caps.
 * `saved`: the new shortcut, once there is one. `caps`: where its key caps are.
 */
export default function ShortcutStage({ open, saved, caps }: {
  open: boolean;
  saved: { shortcut: string } | null;
  caps: () => HTMLElement | null;
}) {
  const [phase, setPhase] = useState<'off' | 'open' | 'held' | 'closing'>('off');
  const stage = useRef<HTMLDivElement>(null);
  const down = useDown(open);
  const pressed = useRef<string[]>([]);
  if (open) pressed.current = down;

  useLayoutEffect(() => {
    if (open) { setPhase('open'); return; }
    setPhase((p) => (p === 'off' ? p : saved ? 'held' : 'closing'));
  }, [open, saved]);

  const done = useMemo(() => {
    if (!saved) return [];
    const ids = hintFor(saved.shortcut, isMac(), (key) => key).steps.map((s) => s.id);
    // The one that was really pressed, when it was the right-hand twin.
    return ids.map((id) => (pressed.current.includes(id.replace(/^Left/, 'Right')) ? id.replace(/^Left/, 'Right') : id));
  }, [saved]);
  const lit = phase === 'held' || phase === 'closing' ? done : down;

  useLayoutEffect(() => {
    if (phase !== 'held') return;
    const list = [...(caps()?.querySelectorAll<HTMLElement>('kbd') ?? [])];
    const quiet = still();
    if (!quiet) list.forEach((c) => { c.style.visibility = 'hidden'; });
    const show = () => list.forEach((c) => { c.style.visibility = ''; });
    const go = setTimeout(() => {
      show();
      const own = caps();
      if (own && !quiet) {
        const lasts = flyHome(list, done.map((id) => stage.current?.querySelector(`[data-key="${CSS.escape(id)}"]`) ?? null));
        own.style.zIndex = '30'; // above the rows it flies over
        setTimeout(() => { own.style.zIndex = ''; }, lasts);
      }
      list.forEach((c, i) => c.animate(
        [
          { background: 'rgb(var(--c-accent))', borderColor: 'rgb(var(--c-accent))', color: 'rgb(var(--c-on-accent))' },
          { background: 'rgb(var(--c-accent))', borderColor: 'rgb(var(--c-accent))', color: 'rgb(var(--c-on-accent))', offset: 0.55 },
          {},
        ],
        { duration: 1300, delay: quiet ? 0 : i * APART, fill: 'backwards', easing: 'ease-out' },
      ));
      setPhase('closing');
    }, quiet ? 0 : HOLD);
    return () => { clearTimeout(go); show(); };
  }, [phase, done, caps]);

  useEffect(() => {
    if (phase !== 'closing') return;
    const end = setTimeout(() => setPhase('off'), CLOSE);
    return () => clearTimeout(end);
  }, [phase]);

  // In the last rows it opens below the edge of the window: bring it into view.
  const all = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (phase !== 'open') return;
    const look = setTimeout(() => all.current?.scrollIntoView({ block: 'nearest', behavior: still() ? 'auto' : 'smooth' }), OPEN);
    return () => clearTimeout(look);
  }, [phase]);

  // Move in on the keys that are down, further once the shortcut is complete.
  const [view, setView] = useState('none');
  const at = lit.join(' ');
  useLayoutEffect(() => {
    const board = stage.current?.querySelector('svg');
    if (!board || !at || phase === 'closing') { if (phase !== 'held' && !at) setView('none'); return; }
    const box = board.viewBox.baseVal;
    const spots = at.split(' ').flatMap((id) => {
      const el = board.querySelector<SVGGraphicsElement>(`[data-key="${CSS.escape(id)}"]`);
      if (!el) return [];
      const b = el.getBBox();
      const [ox, oy] = id.startsWith('m') && id.length === 2 ? [board.viewBox.baseVal.width - 102, 0] : [0, 0];
      const [x, y] = [(b.x + ox - box.x) / box.width, (b.y + oy - box.y) / box.height];
      return [[x, x + b.width / box.width, y, y + b.height / box.height]];
    });
    if (!spots.length) return;
    const [left, right, top, bottom] = [0, 1, 2, 3].map((n) => Math[n % 2 ? 'max' : 'min'](...spots.map((s) => s[n])));
    // As near as it can be with every one of them in the picture.
    const zoom = Math.max(1, Math.min(phase === 'held' ? 1.3 : 1.12, 0.96 / (right - left), 0.96 / (bottom - top)));
    // Towards the keys, but never past the edge of the board.
    const shift = (c: number) => Math.max(-(zoom - 1) / 2, Math.min((zoom - 1) / 2, (0.5 - c) * zoom)) * 100;
    setView(`translate(${shift((left + right) / 2).toFixed(2)}%, ${shift((top + bottom) / 2).toFixed(2)}%) scale(${zoom})`);
  }, [at, phase]);

  if (phase === 'off') return null;
  return (
    <div ref={all} className={`vt-stage ${phase === 'closing' ? 'is-closing' : ''}`} aria-hidden="true">
      <div className="min-h-0 overflow-hidden">
        <div className="mt-2.5 overflow-hidden rounded-control border border-line bg-window">
          <div className="vt-stage-frame p-3 [perspective:900px]">
          <div ref={stage} className="vt-stage-board mx-auto max-w-[540px]">
            <div className="vt-stage-view" style={{ transform: view }}>
              <KeyPicture
                ids={lit.length ? lit : NONE}
                drawn={[...lit, ...(isLinux() ? [] : ['m0']), 'Space']}
                held={lit.length ? lit : NONE}
                play={false}
                ripple={phase === 'held' ? done[done.length - 1] : undefined}
              />
            </div>
          </div>
          </div>
        </div>
      </div>
    </div>
  );
}
const NONE = ['-none-'];
