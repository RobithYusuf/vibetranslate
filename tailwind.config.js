/** @type {import('tailwindcss').Config} */
// Every colour is a themed CSS variable (see src/styles.css): light values on :root, dark on
// [data-theme="dark"]. Channels are stored as "r g b" so Tailwind's /<alpha> modifiers work.
const v = (name) => `rgb(var(--c-${name}) / <alpha-value>)`;

export default {
  content: ['./index.html', './src/**/*.{js,ts,jsx,tsx}'],
  theme: {
    extend: {
      fontFamily: {
        sans: ['var(--app-font)'],
        brand: ["'Plus Jakarta Sans Variable'", 'var(--app-font)'],
        mono: ["'SF Mono'", 'SFMono-Regular', "'Cascadia Mono'", 'Menlo', 'Consolas', 'ui-monospace', 'monospace'],
      },
      colors: {
        window: v('window'),
        sidebar: v('sidebar'),
        canvas: v('content'),
        group: { DEFAULT: v('group'), 2: v('group-2') },
        field: v('field'),
        line: { DEFAULT: v('line'), strong: v('line-strong') },
        ink: { DEFAULT: v('text'), 2: v('text-2'), 3: v('text-3') },
        accent: {
          DEFAULT: v('accent'),
          hover: v('accent-hover'),
          soft: v('accent-soft'),
          ink: v('accent-ink'),
          on: v('on-accent'),
        },
        ok: { DEFAULT: v('ok'), soft: v('ok-soft'), ink: v('ok-ink') },
        selected: v('selected'),
        warn: { DEFAULT: v('warn'), soft: v('warn-soft'), line: v('warn-line') },
        danger: { DEFAULT: v('danger'), soft: v('danger-soft') },
        rec: v('rec'),
        hud: {
          DEFAULT: 'var(--hud)',
          line: 'var(--hud-line)',
          solid: v('hud-solid'),
          ink: v('hud-text'),
          2: v('hud-2'),
        },
        key: { DEFAULT: v('key'), line: v('key-line') },
        // Icon-tile tints, one job each (mode-independent).
        tile: {
          green: '#10B981',
          indigo: '#5E5CE6',
          orange: '#FF9F0A',
          red: '#FF453A',
          gray: '#8E8E93',
          purple: '#BF5AF2',
          blue: '#0A84FF',
          pink: '#FF375F',
        },
        // Legacy alias kept for older components: now the brand emerald, not Tailwind blue.
        primary: {
          50: '#ecfdf5',
          100: '#d1fae5',
          200: '#a7f3d0',
          300: '#6ee7b7',
          400: '#34d399',
          500: '#10b981',
          600: '#047857',
          700: '#065f46',
          800: '#064e3b',
          900: '#022c22',
        },
      },
      borderRadius: {
        control: '7px',
        group: '12px',
        window: '12px',
        hud: '16px',
      },
      boxShadow: {
        control: '0 0.5px 1px rgba(0,0,0,0.08), 0 0 0 0.5px rgba(0,0,0,0.04)',
        seg: '0 1px 2px rgba(0,0,0,0.12), 0 0 0 0.5px rgba(0,0,0,0.06)',
        sheet: '0 18px 50px var(--shadow), 0 0 0 0.5px rgba(0,0,0,0.12)',
        pop: '0 10px 30px var(--shadow), 0 0 0 0.5px rgba(0,0,0,0.1)',
      },
    },
  },
  plugins: [
    // Room in the settings window, counted with the size of the text (src/utils/room.ts, the same list).
    ({ addVariant }) => { for (const n of [620, 700, 720, 760, 820, 880, 940, 980]) { addVariant(`w${n}`, `html.w${n} &`); addVariant(`u${n}`, `html:not(.w${n}) &`); } },
  ],
};
