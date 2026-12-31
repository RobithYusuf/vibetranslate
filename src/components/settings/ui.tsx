import type { ReactNode } from 'react';
import { Check, type LucideIcon } from 'lucide-react';
import { isMac } from '@/utils/helpers';
import { formatModifierTap } from '@/utils/mouseShortcut';

// Shared building blocks of the macOS grouped-form Settings window (design: vibetranslate-claude.pen).
// Plain markup, no state: each tab's JSX says WHAT it shows; these say how it looks.

/** Colours of the icons in the sidebar. */
export type Tint = 'green' | 'indigo' | 'orange' | 'red' | 'gray' | 'purple' | 'blue' | 'pink';

/* ------------------------------------------------------------------ layout */

/** A titled section: "Mesin terjemahan", "Bahasa" … with an optional caption underneath. */
export function Section({ title, children, footnote, className = '' }: {
  title?: ReactNode;
  children: ReactNode;
  footnote?: ReactNode;
  className?: string;
}) {
  return (
    <section className={`vt-section ${className}`}>
      {title && <h2 className="text-[13px] font-semibold text-ink mb-2 px-px">{title}</h2>}
      {children}
      {footnote && <p className="text-[11.5px] leading-[1.45] text-ink-2 mt-2 px-px">{footnote}</p>}
    </section>
  );
}

/** The white rounded group of rows, hairline between rows. */
export function Group({ children, className = '' }: { children: ReactNode; className?: string }) {
  return (
    <div className={`bg-group rounded-group border border-line divide-y divide-line ${className}`}>
      {children}
    </div>
  );
}

/** One row: title + description on the left, a control on the right. */
export function Row({ title, desc, badge, aside, children, className = '', align = 'center' }: {
  title: ReactNode;
  desc?: ReactNode;
  badge?: ReactNode;
  aside?: ReactNode;
  children?: ReactNode;
  className?: string;
  align?: 'center' | 'start';
}) {
  return (
    <div className={`px-3.5 py-2.5 min-h-[44px] ${className}`}>
      {/* What does not fit beside the title (large text, a small window) goes under it. */}
      <div className={`flex flex-wrap ${align === 'start' ? 'items-start' : 'items-center'} gap-x-4 gap-y-2`}>
        <div className="flex-1 min-w-[min(100%,120px)]">
          <div className="flex items-center gap-2 text-[13px] leading-[1.35] text-ink">
            <span className="min-w-0">{title}</span>
            {badge}
          </div>
          {desc && <div className="text-[11.5px] leading-[1.45] text-ink-2 mt-0.5">{desc}</div>}
        </div>
        {aside && <div className="shrink-0 max-w-full flex items-center gap-2">{aside}</div>}
      </div>
      {children}
    </div>
  );
}

/** Page header: the tab title, with an optional status pill on the right. */
export function PageHeader({ title, status }: { title: ReactNode; status?: ReactNode }) {
  return (
    // On macOS the window has no title bar of its own: this row is where it is dragged from,
    // level with the window buttons in the sidebar.
    <div data-tauri-drag-region className="flex items-center justify-between gap-3 h-[52px] shrink-0">
      <h1 data-tauri-drag-region className="text-[20px] font-semibold tracking-[-0.01em] text-ink">{title}</h1>
      {status}
    </div>
  );
}

/* ------------------------------------------------------------------ small parts */

export type Tone = 'neutral' | 'accent' | 'warn' | 'danger';

const BADGE: Record<Tone, string> = {
  neutral: 'bg-group-2 text-ink-2',
  // Good news is green in every theme: in the colour of some of them "allowed" read as "refused".
  accent: 'bg-ok-soft text-ok-ink',
  warn: 'bg-warn-soft text-warn',
  danger: 'bg-danger-soft text-danger',
};
const DOT: Record<Tone, string> = {
  neutral: 'bg-ink-3',
  accent: 'bg-ok',
  warn: 'bg-warn',
  danger: 'bg-danger',
};

/** Soft pill: "Beta", "Diizinkan", "Perlu izin", "Diblokir", the header status. */
export function Badge({ tone = 'neutral', dot = false, size = 'sm', children, title }: {
  tone?: Tone;
  dot?: boolean;
  size?: 'sm' | 'md';
  children: ReactNode;
  title?: string;
}) {
  return (
    <span
      title={title}
      className={`inline-flex items-center gap-1.5 shrink-0 rounded-full font-semibold whitespace-nowrap ${BADGE[tone]} ${
        size === 'md' ? 'h-[22px] px-2.5 text-[11.5px]' : 'h-[18px] px-2 text-[10.5px]'
      }`}
    >
      {dot && <span className={`w-1.5 h-1.5 rounded-full ${DOT[tone]}`} />}
      {children}
    </span>
  );
}

/** Inline notice: permission warnings, the server warning, the mouse-shortcut tip. */
export function Banner({ tone = 'warn', icon: Icon, children, action }: {
  tone?: Exclude<Tone, 'neutral'>;
  icon?: LucideIcon;
  children: ReactNode;
  action?: ReactNode;
}) {
  const c = {
    warn: 'bg-warn-soft border-warn-line text-ink',
    danger: 'bg-danger-soft border-danger/25 text-ink',
    accent: 'bg-ok-soft border-transparent text-ink',
  }[tone];
  const ic = { warn: 'text-warn', danger: 'text-danger', accent: 'text-ok' }[tone];
  return (
    <div role={tone === 'accent' ? undefined : 'alert'} className={`vt-drop flex items-center gap-3 rounded-group border px-3.5 py-2.5 ${c}`}>
      {Icon && <Icon size={17} className={`shrink-0 ${ic}`} />}
      <div className="flex-1 min-w-0 text-[12.5px] leading-[1.45]">{children}</div>
      {action && <div className="shrink-0">{action}</div>}
    </div>
  );
}

/** Buttons, so actions match across tabs. 28px control height. */
/** The three round buttons of a Mac lie over the page, in its corner at the top left. A box over the whole page begins under
 *  them; what fills the page leaves the beginning of its first row to them. */
export const underLights = () => (isMac() ? 'pt-12' : '');
export const besideLights = (else_: string) => (isMac() ? 'pl-[92px]' : else_);

export const btnPrimary =
  'inline-flex items-center justify-center gap-1.5 h-7 px-3 rounded-control text-[13px] font-medium bg-accent text-accent-on hover:bg-accent-hover active:brightness-95 vt-press disabled:opacity-50 disabled:pointer-events-none whitespace-nowrap';
export const btnSecondary =
  'inline-flex items-center justify-center gap-1.5 h-7 px-3 rounded-control text-[13px] font-normal bg-field text-ink border border-line-strong shadow-control hover:bg-group-2 active:bg-selected vt-press disabled:opacity-50 disabled:pointer-events-none whitespace-nowrap';
export const btnLink =
  'inline-flex items-center gap-1 text-[13px] font-medium text-accent-ink hover:underline underline-offset-2 disabled:opacity-50 whitespace-nowrap';
export const btnGhost =
  'inline-flex items-center justify-center gap-1.5 h-7 px-2.5 rounded-control text-[13px] text-ink-2 hover:text-ink hover:bg-group-2 vt-press disabled:opacity-50 whitespace-nowrap';
export const btnDanger =
  'inline-flex items-center justify-center gap-1.5 h-7 px-3 rounded-control text-[13px] font-medium bg-danger text-white hover:brightness-110 transition-colors disabled:opacity-50 whitespace-nowrap';

/** Text input / textarea surface. */
export const fieldClass =
  'w-full h-7 px-2.5 rounded-control bg-field border border-line-strong text-[13px] text-ink placeholder:text-ink-3 shadow-control focus:outline-none focus:border-accent focus:ring-[3px] focus:ring-accent/20 transition-shadow';

/* ------------------------------------------------------------------ segmented control */

/** macOS segmented control (shortcut mode, stop mode, theme, text size). */
export function Segmented<T extends string>({ value, onChange, options, className = '', tall = false }: {
  value: T;
  onChange: (v: T) => void;
  options: { value: T; label: ReactNode; icon?: ReactNode; title?: string }[];
  className?: string;
  tall?: boolean;
}) {
  const n = options.length;
  const idx = Math.max(0, options.findIndex((o) => o.value === value));
  return (
    <div
      role="radiogroup"
      className={`relative grid max-w-full gap-0.5 p-[2px] rounded-[7px] bg-group-2 border border-line ${className}`}
      style={{ gridTemplateColumns: `repeat(${n}, minmax(0, 1fr))` }}
    >
      {/* The selection slides between segments instead of jumping (2px padding, 2px gaps). */}
      <span
        aria-hidden="true"
        className="absolute top-[2px] bottom-[2px] left-[2px] rounded-[5px] bg-field shadow-seg transition-transform duration-200 ease-[cubic-bezier(0.2,0,0,1)] motion-reduce:transition-none"
        style={{ width: `calc((100% - 4px - ${2 * (n - 1)}px) / ${n})`, transform: `translateX(calc(${idx} * (100% + 2px)))` }}
      />
      {options.map((o) => {
        const on = value === o.value;
        return (
          <button
            key={o.value}
            type="button"
            role="radio"
            aria-checked={on}
            title={o.title}
            onClick={() => onChange(o.value)}
            className={`relative flex items-center justify-center gap-1.5 px-2.5 rounded-[5px] text-[12.5px] whitespace-nowrap transition-colors duration-200 ${
              tall ? 'py-1' : 'h-6'
            } ${on ? 'text-ink font-medium' : 'text-ink-2 hover:text-ink'}`}
          >
            {o.icon}
            {o.label}
          </button>
        );
      })}
    </div>
  );
}

/** The same box for things that are each on or off: any number of them may be ticked. */
export function Picks<T extends string>({ value, onChange, options, label }: {
  value: Record<T, boolean>;
  onChange: (key: T, on: boolean) => void;
  options: { value: T; label: ReactNode; title?: string }[];
  label: string;
}) {
  return (
    <div role="group" aria-label={label} className="flex max-w-full flex-wrap gap-0.5 rounded-[7px] border border-line bg-group-2 p-[2px]">
      {options.map((o) => {
        const on = value[o.value];
        return (
          <button
            key={o.value}
            type="button"
            role="checkbox"
            aria-checked={on}
            title={o.title}
            onClick={() => onChange(o.value, !on)}
            className={`flex h-6 items-center gap-1.5 whitespace-nowrap rounded-[5px] px-2.5 text-[12.5px] transition-colors duration-200 ${on ? 'bg-field font-medium text-ink shadow-seg' : 'text-ink-2 hover:text-ink'}`}
          >
            <span aria-hidden="true" className={`grid h-3.5 w-3.5 shrink-0 place-items-center rounded-full border transition-colors duration-200 ${on ? 'border-accent bg-accent text-white' : 'border-ink-2/50'}`}>
              {on && <Check size={9} strokeWidth={3.5} />}
            </span>
            {o.label}
          </button>
        );
      })}
    </div>
  );
}

/* ------------------------------------------------------------------ keyboard chips */

const MOUSE_NAMES: Record<string, string> = { '0': 'Left', '1': 'Middle', '2': 'Right', '3': 'Back', '4': 'Forward', '5': 'Side' };

/** Split a stored shortcut ("CommandOrControl+Alt+T", "Hold3+Mouse0") into display key caps. */
export function shortcutKeys(shortcut: string): string[] {
  const mac = isMac();
  if (!shortcut) return [];
  const tap = formatModifierTap(shortcut, mac);
  if (tap) return [tap];
  return shortcut.split('+').filter(Boolean).map((k) => {
    let m: RegExpExecArray | null;
    if ((m = /^Hold(\d+)$/.exec(k))) return `Hold ${MOUSE_NAMES[m[1]] ?? m[1]}`;
    if ((m = /^Mouse(\d+)$/.exec(k))) return `🖱 ${MOUSE_NAMES[m[1]] ?? m[1]}`;
    switch (k) {
      case 'CommandOrControl': return mac ? '⌘' : 'Ctrl';
      case 'Command': case 'Cmd': case 'Super': case 'Meta': return mac ? '⌘' : 'Win';
      case 'Control': case 'Ctrl': return mac ? '⌃' : 'Ctrl';
      case 'Alt': case 'Option': return mac ? '⌥' : 'Alt';
      case 'Shift': return '⇧';
      case 'Enter': case 'Return': return '↵';
      case 'Backspace': return '⌫';
      case 'Escape': return 'esc';
      case 'ArrowUp': return '↑';
      case 'ArrowDown': return '↓';
      case 'ArrowLeft': return '←';
      case 'ArrowRight': return '→';
      default: return k;
    }
  });
}

/** One key cap. */
export function Key({ children, className = '' }: { children: ReactNode; className?: string }) {
  return (
    <kbd
      className={`inline-flex items-center justify-center h-[22px] min-w-[22px] px-1.5 rounded-[5px] bg-key border border-key-line text-[12px] leading-none font-sans font-medium text-ink whitespace-nowrap shadow-[0_1px_0_rgb(var(--c-key-line))] ${className}`}
    >
      {children}
    </kbd>
  );
}

/** A whole shortcut as key caps. */
export function Keys({ shortcut, keys, className = '' }: { shortcut?: string; keys?: string[]; className?: string }) {
  const list = keys ?? shortcutKeys(shortcut || '');
  return (
    <span className={`inline-flex items-center gap-1 ${className}`}>
      {list.map((k, i) => <Key key={i}>{k}</Key>)}
    </span>
  );
}
