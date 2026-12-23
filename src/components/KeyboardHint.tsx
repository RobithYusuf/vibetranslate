import { useEffect, useMemo, useState } from 'react';
import { RotateCcw } from 'lucide-react';
import { useI18n } from '@/i18n';
import { isMac } from '@/utils/helpers';
import { UNIT, hintFor, keyboard, type Hint } from '@/utils/keyboardHint';
import { Group, Keys } from './settings/ui';

/** How often the keys go down by themselves before they rest, lit: a page that never stops moving tires. */
const ROUNDS = 3;
const MOUSE_W = 110;
const isButton = (id: string) => /^m\d+$/.test(id);

/** A shortcut's keys, and how to press them in words: "Hold ⌘ Command and ⌥ Option, then press T." */
export function useShortcutHint(shortcut: string): Hint & { caption: string } {
  const { t } = useI18n();
  const hint = hintFor(shortcut, isMac(), (key, side) => t(side === 'Left' ? 'kbLeft' : 'kbRight').replace('{key}', key));
  const names = hint.steps.map(({ id, name }) => {
    if (!isButton(id)) return name;
    const n = Number(id.slice(1));
    return [t('kbMouseLeft'), t('kbMouseWheel'), t('kbMouseRight'), t('kbMouseBack'), t('kbMouseForward')][n] ?? `Mouse ${n}`;
  });
  const last = names[names.length - 1] ?? '';
  const held = names.slice(0, -1);
  const caption = held.length
    ? t('kbHoldPress')
      .replace('{hold}', held.length > 1 ? `${held.slice(0, -1).join(', ')} ${t('kbAnd')} ${held[held.length - 1]}` : held[0])
      .replace('{key}', last)
    : t(hint.times === 2 ? 'kbPressTwice' : 'kbPress').replace('{key}', last);
  return { ...hint, caption };
}

/**
 * A small keyboard (and mouse) on which these keys light up and go down in order. `held` are keys
 * the user has down for real: they show instead. `play` off leaves the keys lit and still.
 */
export function KeyPicture({ ids, drawn = ids, times = 1, held, play = true, again = 0, ripple, className = '' }: {
  ids: string[];
  /** What the picture must have room for, when that is more than the keys it shows now. */
  drawn?: string[];
  times?: number;
  held?: string[];
  play?: boolean;
  /** Another value plays it once more. */
  again?: unknown;
  /** A ripple runs through the keyboard from this key. */
  ripple?: string;
  className?: string;
}) {
  const mac = isMac();
  // By their text: the list is a new one on every render, and the keys would start over each time.
  const order = ids.join(' ');
  const keys = useMemo(() => order.split(' '), [order]);
  const all = drawn.join(' ');
  const board = useMemo(() => keyboard(mac, all.split(' ')), [mac, all]);
  const [down, setDown] = useState(0); // how many of the keys are down

  useEffect(() => {
    setDown(0);
    if (!play || window.matchMedia('(prefers-reduced-motion: reduce)').matches) return;
    const n = keys.length;
    // [how many are down, for how long]
    const round: [number, number][] = [
      ...keys.slice(0, -1).map((_, i): [number, number] => [i + 1, 380]),
      ...Array.from({ length: times }, (_, i): [number, number][] => {
        const more = i + 1 < times;
        return [[n, more ? 130 : n > 1 ? 620 : 260], [n - 1, more ? 130 : 0]];
      }).flat(),
      [0, 1100],
    ];
    const plan = Array.from({ length: ROUNDS }, () => round).flat();
    let i = 0;
    let timer = setTimeout(function next() {
      if (i >= plan.length) return;
      setDown(plan[i][0]);
      timer = setTimeout(next, plan[i++][1]);
    }, 500);
    return () => clearTimeout(timer);
  }, [keys, times, play, again]);

  const pressed = held?.length ? held : keys.slice(0, down);
  const stateOf = (id: string) => (!keys.includes(id) ? '' : pressed.includes(id) ? 'is-used is-down' : 'is-used');
  const withMouse = drawn.some(isButton);
  const withKeys = !drawn.every(isButton);
  const height = board.rows * UNIT;
  const origin = ripple ? board.keys.find((k) => k.id === ripple) ?? (isButton(ripple) ? { x: 15 * UNIT, y: height / 2, w: 0 } : undefined) : undefined;
  const middle = (k: { x: number; y: number; w: number }) => [k.x + k.w / 2, k.y] as const;
  return (
    <svg
      viewBox={`${withKeys ? 0 : 15 * UNIT} -2 ${(withKeys ? 15 * UNIT : 0) + (withMouse ? MOUSE_W : 0)} ${height + 4}`}
      aria-hidden="true"
      className={`vt-kb block w-full ${className}`}
    >
      {withKeys && board.keys.map((k) => (
        <g
          key={k.id}
          data-key={k.id}
          className={`vt-kb-key ${stateOf(k.id)} ${origin && k.id !== ripple ? 'is-rippling' : ''}`}
          style={origin ? { animationDelay: `${Math.round(Math.hypot(middle(k)[0] - middle(origin)[0], middle(k)[1] - middle(origin)[1]) * 0.75)}ms` } : undefined}
        >
          <rect className="vt-kb-side" x={k.x + 2} y={k.y + 5} width={k.w - 4} height={UNIT - 6} rx={6} />
          <g className="vt-kb-top">
            <rect x={k.x + 2} y={k.y + 2} width={k.w - 4} height={UNIT - 6} rx={6} />
            <text x={k.x + k.w / 2} y={k.y + UNIT / 2 + (k.label.length > 1 ? 4 : 5)} fontSize={k.label.length > 1 ? 12.5 : 16}>{k.label}</text>
          </g>
        </g>
      ))}
      {withMouse && <Mouse x={15 * UNIT + 8} y={(height - 176) / 2} stateOf={stateOf} />}
    </svg>
  );
}

function Mouse({ x, y, stateOf }: { x: number; y: number; stateOf: (id: string) => string }) {
  return (
    <g transform={`translate(${x} ${y})`}>
      <rect className="vt-kb-body" x={8} y={2} width={80} height={172} rx={40} />
      <path data-key="m0" className={`vt-kb-btn ${stateOf('m0')}`} d="M46 4 V72 H10 V42 A36 38 0 0 1 46 4 Z" />
      <path data-key="m2" className={`vt-kb-btn ${stateOf('m2')}`} d="M50 4 V72 H86 V42 A36 38 0 0 0 50 4 Z" />
      <rect data-key="m1" className={`vt-kb-btn ${stateOf('m1')}`} x={41} y={24} width={14} height={30} rx={7} />
      <rect data-key="m4" className={`vt-kb-btn ${stateOf('m4')}`} x={2} y={84} width={13} height={26} rx={5} />
      <rect data-key="m3" className={`vt-kb-btn ${stateOf('m3')}`} x={2} y={114} width={13} height={26} rx={5} />
    </g>
  );
}

/** The user's shortcuts as a list, and above it the keys of the one that is picked. */
export default function ShortcutGuide({ items, small }: { items: { title: string; desc: string; keys: string }[]; small?: boolean }) {
  const { t } = useI18n();
  const [picked, setPicked] = useState('');
  const [again, setAgain] = useState(0);
  const shown = items.find((i) => i.title === picked && i.keys) ?? items.find((i) => i.keys);
  const hint = useShortcutHint(shown?.keys ?? '');
  const ids = hint.steps.map((s) => s.id);
  return (
    <>
      {shown && (
        <button
          type="button"
          onClick={() => setAgain((n) => n + 1)}
          title={t('kbReplay')}
          className="group block w-full cursor-pointer rounded-group border border-line bg-group p-3 text-left transition-colors hover:border-line-strong"
        >
          {!hint.unknown && <KeyPicture ids={ids} times={hint.times} again={again} className={`mx-auto mb-2.5 ${small ? 'max-w-[380px]' : 'max-w-[470px]'} ${ids.every(isButton) ? 'max-h-[130px]' : ''}`} />}
          <span className="flex items-start gap-2 text-[13px] leading-[1.45] text-ink" aria-live="polite">
            <span className="min-w-0 flex-1">{hint.caption}</span>
            <RotateCcw size={13} aria-hidden="true" className="mt-[3px] shrink-0 text-ink-3 transition-colors group-hover:text-ink" />
          </span>
        </button>
      )}
      <p className="mb-2 mt-3 px-px text-[11.5px] leading-[1.45] text-ink-2">{t('tutShortcutsHint')}</p>
      <Group className="overflow-hidden">
        {items.map((i) => (
          <button
            key={i.title}
            type="button"
            aria-pressed={i === shown}
            onClick={() => setPicked(i.title)}
            className={`flex min-h-[44px] w-full items-center gap-4 px-3.5 py-2.5 text-left transition-colors ${i === shown ? 'bg-accent-soft' : 'hover:bg-group-2'}`}
          >
            <span className="min-w-0 flex-1">
              <span className="block text-[13px] font-medium leading-[1.35] text-ink">{i.title}</span>
              <span className="mt-0.5 block text-[11.5px] leading-[1.45] text-ink-2">{i.desc}</span>
            </span>
            <Keys shortcut={i.keys} className="shrink-0" />
          </button>
        ))}
      </Group>
    </>
  );
}
