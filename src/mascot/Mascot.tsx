import { useEffect, useRef, useState, type CSSProperties, type PointerEvent } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { listen, type UnlistenFn } from '@tauri-apps/api/event';
import { Captions, Mic, ScanText } from 'lucide-react';
import { useHandCursor } from '@/hooks/useHandCursor';
import { BIRD } from '@/skins/Bird';
import { isSkinKey, type Skin } from '@/skins/skins';
import type { Mood } from '@/skins/bird3d/relief';
import type { Stage } from '@/skins/bird3d/stage';
import { DOCKED, Effects, FREE, LASTS, pose, tintOf, type Act } from './acts';
import { bulge, isSide, nearestEdge, onEdge, type Edge, type Room } from './edge';
import { Shaken, Tapped } from './shaken';
import { costumeOf, LOOK_KEY, OFTEN, readLook, SIZES, TALL } from './look';

/** Where its window stands (src-tauri/src/mascot.rs). */
interface Spot extends Room { at: [number, number]; grab: [number, number] | null; scale: number }

/** In widths of the bird: how large its window is, from where an edge reaches out for it, and from where it is caught. */
const WINDOW = 3.05, REACH = 1.16, CATCH = 0.66;
/** In an edge it is smaller. */
const IN_EDGE = 0.6;
/** How much longer the edge is with the buttons in it, and how far from the bird they begin. */
const QUICK = 116, GAP = 14;
const REST_AFTER_MS = 4500;
/** In the middle of the screen it is there to be seen: it stays awake for longer, then sleeps in the air. */
const REST_IN_AIR_MS = 45_000;
/** Fast asleep after this long: then it only breathes, and costs next to nothing. */
const DEEP_AFTER_MS = 16_000;
/** At an edge it is out of the way: it plays less often there. */
const LESS_AT_EDGE = 3.5;
/** … and asleep in the air it wakes for one now and then. */
const LESS_ASLEEP = 6;
const PLACE_KEY = 'vt-mascot-place';

interface Kept { at: [number, number]; edge: Edge | null; along: number; home: [number, number] }
const readPlace = (): Kept | null => {
  try {
    const v = JSON.parse(localStorage.getItem(PLACE_KEY) ?? 'null') as Kept | null;
    return v && Array.isArray(v.at) && Array.isArray(v.home) && v.at.every(Number.isFinite) && v.home.every(Number.isFinite) && Number.isFinite(v.along) ? v : null;
  } catch { return null; }
};

const clamp = (v: number, a: number, b: number) => Math.max(a, Math.min(Math.max(a, b), v));
const WORDS = {
  en: { voiceOriginal: 'Voice to text', subtitles: 'Live subtitles', screenText: 'Copy text from the screen' },
  id: { voiceOriginal: 'Suara ke teks', subtitles: 'Subtitle langsung', screenText: 'Salin teks dari layar' },
};

/** The bird on the screen. In the middle it flies; near an edge the edge reaches out for it, and it sits there as in a notch. */
export default function Mascot() {
  useHandCursor();
  const [look, setLook] = useState(readLook);
  const [skin, setSkin] = useState<Skin>(() => costumeOf(readLook()));
  const [lang, setLang] = useState<'en' | 'id'>('en');
  const [quick, setQuick] = useState<Edge | null>(null);
  const [body, setBody] = useState<CSSProperties | null>(null);
  const [still] = useState(() => window.matchMedia('(prefers-reduced-motion: reduce)').matches);
  const w = SIZES[look.size], h = Math.round(w * TALL[skin]);
  // The small one needs a larger window than its own size says: the buttons are as large as ever.
  const side = Math.round(Math.max(w * WINDOW, w * IN_EDGE + 2 * (13 + QUICK + 26))), mid = side / 2;

  const bird = useRef<HTMLDivElement>(null), skinned = useRef<HTMLCanvasElement>(null), fx = useRef<HTMLCanvasElement>(null);
  const edgePath = useRef<SVGPathElement>(null), tools = useRef<HTMLDivElement>(null);
  const stage = useRef<{ it: Stage; key: string } | null>(null);
  const now = useRef({ w, h, mid, look, skin, still });
  now.current = { w, h, mid, look, skin, still };

  // Everything below is counted from the middle of the window.
  const s = useRef({
    room: null as Spot | null, asked: 0, at: [0, 0] as [number, number],
    x: 0, y: 0, vx: 0, vy: 0, tx: 0, ty: 0, turn: 0, size: 1,
    edge: null as Edge | null, along: 0, home: [0, 0] as [number, number],
    held: false, down: null as [number, number] | null, grabbed: [0, 0] as [number, number], off: [0, 0] as [number, number], speed: [0, 0] as [number, number], moved: 0,
    calm: 1, over: false, mouse: { x: 0, y: 0 }, touched: 0, last: 0, drawn: 0, time: 0, away: false, quiet: false, played: false, playedAt: 0, painted: 0,
    notch: { edge: 'right' as Edge, u: 0, a: 24, d: 0, vu: 0, va: 0, vd: 0 }, quick: null as Edge | null,
    shaken: [new Shaken(), new Shaken()], tapped: new Tapped(), fx: new Effects(), act: null as Act | null, k: 0, was: 0, next: 4, lately: [] as Act[], touch: '',
  }).current;
  const wakeUp = useRef<() => void>(() => {});

  const begin = (act: Act | null) => {
    s.act = act; s.k = s.was = 0;
    if (act) s.lately = [act, ...s.lately].slice(0, 3);
    wakeUp.current();
  };
  const touched = () => { s.touched = performance.now(); wakeUp.current(); };

  // What was chosen in Settings, and the costume of the app.
  useEffect(() => {
    const changed = (e: StorageEvent) => {
      if (e.key !== LOOK_KEY && !isSkinKey(e.key)) return;
      const next = readLook();
      setLook(next); setSkin(costumeOf(next)); touched();
    };
    window.addEventListener('storage', changed);
    void invoke<{ lang: string }>('mascot_state').then((v) => setLang(v.lang === 'id' ? 'id' : 'en')).catch(() => {});
    return () => window.removeEventListener('storage', changed);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  /** Its window has moved under it: the bird, and the place it goes back to, stay where they are on the screen. */
  const slid = (spot: Spot) => {
    const dx = (spot.at[0] - s.at[0]) / spot.scale, dy = (spot.at[1] - s.at[1]) / spot.scale, { notch: n } = s;
    s.x -= dx; s.y -= dy; s.tx -= dx; s.ty -= dy;
    s.home = [s.home[0] - dx, s.home[1] - dy];
    if (s.edge) s.along -= isSide(s.edge) ? dy : dx;
    n.u -= isSide(n.edge) ? dy : dx;
    s.room = spot; s.at = spot.at;
  };
  const keep = () => {
    try { localStorage.setItem(PLACE_KEY, JSON.stringify({ at: s.at, edge: s.edge, along: s.along, home: s.home } satisfies Kept)); } catch { /* then it begins at the edge again */ }
  };

  // Its window, where it was the last time.
  useEffect(() => {
    void (async () => {
      // Called, it does not go back to where nobody saw it.
      const called = !s.room && await invoke<boolean>('mascot_called').catch(() => false);
      const was = s.room || called ? null : readPlace();
      // Around the bird, not around the window it had: a smaller one would not reach to the edge it sits in.
      const at = s.room ? [s.at[0] + s.x * s.room.scale, s.at[1] + s.y * s.room.scale] : was?.at ?? null;
      const [spot, known] = await invoke<[Spot, boolean]>('mascot_place', { side, at, here: called });
      if (s.room) slid(spot);
      else {
        if (known && was) { s.edge = was.edge; s.along = was.along; s.home = was.home; s.at = was.at; slid(spot); } else { s.edge = 'right'; s.along = 0; }
        s.room = spot; s.at = spot.at;
        s.touched = performance.now();
        if (called) begin('cheer');
      }
      keep();
      wakeUp.current();
    })().catch(() => {});
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [side, s]);

  // The bird with a body. Until it is there, and where it cannot be, the picture.
  useEffect(() => {
    if (still) return;
    let gone = false;
    const key = `mascot-${skin}`;
    void (async () => {
      const [{ theStage, placeOf }, { bookOf, fileOf }] = await Promise.all([import('@/skins/bird3d/stage'), import('@/skins/bird3d/files')]);
      const it = theStage(), book = bookOf(skin);
      if (!it || gone) return;
      await it.enter(key, skin, book, fileOf);
      if (gone) { it.leave(key); return; }
      stage.current = { it, key };
      setBody(placeOf(book));
      wakeUp.current();
    })().catch(() => { /* the picture stays */ });
    return () => { gone = true; if (stage.current?.key === key) stage.current = null; void import('@/skins/bird3d/stage').then((m) => m.theStage()?.leave(key)).catch(() => {}); setBody(null); };
  }, [skin, still]);

  /** Let go: caught by an edge that is near, or flying where it is. */
  const land = (spot: Spot | null) => {
    if (!s.held) return;
    s.held = false;
    if (spot) { s.room = spot; s.at = spot.at; }
    touched();
    if (!s.room) return;
    const { w: wide } = now.current, x = s.tx + s.speed[0] * 0.08, y = s.ty + s.speed[1] * 0.08;
    const [edge, far] = nearestEdge(s.room, x, y);
    if (Math.hypot(...s.speed) > 1500 && !now.current.still && s.act !== 'dizzy') begin('dizzy');
    s.edge = far < wide * CATCH ? edge : null;
    s.along = isSide(edge) ? s.ty : s.tx;
    s.home = [s.tx, s.ty];
    keep();
    void invoke('mascot_settle').catch(() => {});
  };

  useEffect(() => {
    const offs: Promise<UnlistenFn>[] = [];
    let movedAt = 0, leaving: ReturnType<typeof setTimeout> | undefined;
    offs.push(listen<[number, number, boolean]>('mascot-mouse', ({ payload: [x, y, on] }) => {
      const m = now.current.mid;
      s.mouse = now.current.look.follows ? { x: clamp((x - m - s.x) / 420, -1, 1), y: clamp((y - m - s.y) / 420, -1, 1) } : { x: 0, y: 0 };
      if (on === s.over && !leaving) return;
      clearTimeout(leaving); leaving = undefined;
      if (on) { if (!s.over) { s.over = true; touched(); } } else if (s.over) leaving = setTimeout(() => { leaving = undefined; s.over = false; touched(); }, 260);
    }));
    offs.push(listen<Spot | null>('mascot-moved', ({ payload: spot }) => {
      if (!spot || !s.held) return;
      const t = performance.now(), dt = Math.max(0.008, (t - movedAt) / 1000);
      if (s.room && movedAt && dt < 0.2) s.speed = [s.speed[0] * 0.6 + ((spot.left - s.room.left) / dt) * 0.4, s.speed[1] * 0.6 + ((spot.top - s.room.top) / dt) * 0.4];
      movedAt = t; s.room = spot; s.at = spot.at;
      if (spot.grab) s.off = [spot.grab[0], spot.grab[1]];
      // Where the mouse is on the screen: the window goes with it.
      const shaken = s.shaken.map((one, i) => one.moved(spot.at[i] / spot.scale + s.off[i], t));
      if (shaken.some(Boolean) && !now.current.still && s.act !== 'dizzy') begin('dizzy');
    }));
    // The button's own "up" may still come, late on a busy computer: it belongs to this, and is no click.
    offs.push(listen<Spot | null>('mascot-dropped', ({ payload }) => { if (s.held) s.down = null; land(payload); }));
    let keeps: ReturnType<typeof setTimeout> | undefined;
    offs.push(listen<Spot>('mascot-slid', ({ payload }) => {
      if (s.held || !s.room) return;
      slid(payload);
      clearTimeout(keeps); keeps = setTimeout(keep, 300);
      wakeUp.current();
    }));
    // Somebody calls it: to the screen they are at.
    offs.push(listen('mascot-home', () => {
      void invoke<[Spot, boolean]>('mascot_place', { side: now.current.mid * 2, at: null, here: true }).then(([spot]) => {
        Object.assign(s, { room: spot, at: spot.at, held: false, down: null, edge: 'right', along: 0, home: [0, 0], speed: [0, 0], x: 0, y: 0, vx: 0, vy: 0 });
        touched(); keep();
        begin(now.current.still ? null : 'cheer');
      }).catch(() => {});
    }));
    offs.push(listen<boolean>('mascot-away', ({ payload }) => { s.away = payload; if (!payload) touched(); }));
    // Somebody speaks: that has a popup of its own, and two that move with the voice are one too many. It keeps still.
    offs.push(listen('voice-start', () => { s.quiet = true; begin(null); }));
    offs.push(listen('voice-finished', () => { s.quiet = false; }));
    return () => { clearTimeout(leaving); clearTimeout(keeps); offs.forEach((o) => void o.then((f) => f())); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    let frame = 0, timer: ReturnType<typeof setTimeout> | undefined;
    const run = (inMs: number) => {
      cancelAnimationFrame(frame); clearTimeout(timer);
      if (inMs > 10) timer = setTimeout(() => { frame = requestAnimationFrame(step); }, inMs - 7); else frame = requestAnimationFrame(step);
    };
    wakeUp.current = () => { if (!s.away) run(0); };
    let sentAt = 0;

    const step = (t: number) => {
      const c = now.current, room = s.room;
      if (s.away) return;
      if (!room) { run(120); return; }
      const dt = s.last ? Math.min(0.25, (t - s.last) / 1000) : 0.016;
      s.last = t;
      const n = s.notch, bw = c.w * IN_EDGE, bh = c.h * IN_EDGE, idle = t - s.touched > (s.edge ? REST_AFTER_MS : REST_IN_AIR_MS) && !s.over && !s.held;

      // What it is up to. Nothing while it is held; under the mouse it wakes with a start.
      const sleeps = c.look.rests && idle && !s.act, deep_ = sleeps && t - s.touched > (s.edge ? 0 : REST_IN_AIR_MS) + DEEP_AFTER_MS && t - s.playedAt > DEEP_AFTER_MS / 2;
      if (s.act && s.act !== 'dizzy' && (s.held || (s.over && s.act === 'nap'))) begin(s.held ? null : 'startle');
      if (!s.act && !s.held && !s.over && !s.quiet && !c.still) {
        s.next -= dt;
        if (s.next <= 0) {
          const all = s.edge ? DOCKED : FREE, fresh = all.filter((a) => !s.lately.includes(a));
          begin(fresh[Math.floor(Math.random() * fresh.length)]);
        }
      }
      let dx = 0, dy = 0, tilt = 0, out = 0;
      let mood: Partial<Mood> = sleeps ? { calm: 1, lid: 1, x: 0.2, y: 0.45, squash: 0.97 + Math.sin(t / 620) * 0.022 } : {};
      const doing = s.act;
      if (doing) {
        s.k = Math.min(1, s.k + dt / LASTS[doing]);
        const p = pose(doing, s.k), big = c.w * s.size;
        [dx, dy, tilt, out, mood] = [p.x * big, p.y * big, p.turn, p.out * big, p.mood];
      }

      let edge = n.edge, u = n.u, a = 24, d = 0, full = 1, want = 0, shows: Edge | null = null;
      if (s.held) {
        s.tx = s.off[0] - s.grabbed[0] - c.mid - clamp(s.speed[0] * 0.016, -14, 14);
        s.ty = s.off[1] - s.grabbed[1] - c.mid - clamp(s.speed[1] * 0.016, -14, 14);
        s.speed = [s.speed[0] * Math.exp(-dt * 7), s.speed[1] * Math.exp(-dt * 7)];
        want = clamp(s.speed[0] * 0.02, -22, 22);
        // The edge feels it coming and reaches out for it.
        const [e, far] = nearestEdge(room, s.x, s.y), from = c.w * REACH;
        if (far < from) {
          const pull = 1 - clamp((far - 20) / (from - 20), 0, 1);
          edge = e; u = isSide(e) ? s.y : s.x; d = 6 + pull * 26; a = 24 + pull * (isSide(e) ? bh : bw) * 0.45; full = 1 - pull * (1 - IN_EDGE) * 0.7;
        }
      } else if (s.edge) {
        edge = s.edge; full = IN_EDGE;
        const side_ = isSide(edge), deep = (side_ ? bw : bh) + 14, half = (side_ ? bh : bw) / 2 + 13;
        const [lo, hi] = side_ ? [-room.top, room.bottom] : [-room.left, room.right];
        const wide = s.over && c.look.quick, mine = clamp(s.along, lo + half + 20, hi - half - 20);
        // The buttons go to the side where there is room for them, on the screen and in the window.
        const fits = (way: number) => { const end = mine + way * (half + QUICK + 12); return end > lo && end < hi && Math.abs(end) < c.mid; };
        const way = fits(1) || !fits(-1) ? 1 : -1;
        d = sleeps ? deep * 0.6 : Math.max(8, deep + (doing === 'peek' ? Math.min(0, out) * 0.85 : doing === 'bounce' ? -Math.max(0, 0.16 - out / bw) * 34 : 0));
        a = half + (wide ? QUICK / 2 : 0); u = mine + (wide ? (way * QUICK) / 2 : 0);
        [s.tx, s.ty] = onEdge(edge, room, mine, deep / 2 - (sleeps ? deep * 0.4 : 0));
        if (sleeps) want = edge === 'left' ? 10 : edge === 'right' ? -10 : 0;
        if (wide) {
          shows = edge;
          const [qx, qy] = onEdge(edge, room, mine + way * (half - 13 + GAP + 50), deep / 2);
          if (tools.current) tools.current.style.transform = `translate(${(qx + c.mid).toFixed(1)}px,${(qy + c.mid).toFixed(1)}px) translate(-50%,-50%)`;
        }
      } else {
        // Free: it flies on the spot, a little to and fro.
        // Asleep it hangs almost still, and at last wholly: then hardly any pictures are needed.
        s.calm += ((c.still || deep_ ? 0 : sleeps ? 0.2 : s.over ? 0.25 : 1) - s.calm) * Math.min(1, dt * 1.5);
        const calm = s.calm;
        s.tx = clamp(s.home[0], c.w / 2 + 8 - room.left, room.right - c.w / 2 - 8) + (Math.sin(t / 1500) * 13 + Math.sin(t / 3700) * 9) * calm;
        s.ty = clamp(s.home[1], c.h / 2 + 8 - room.top, room.bottom - c.h / 2 - 8) + Math.sin(t / 940) * 8 * calm;
        want = Math.cos(t / 1500) * 5 * calm;
      }
      if (shows !== s.quick) { s.quick = shows; setQuick(shows); }
      // In an edge its window has to reach that edge, and wherever it belongs has to be in its window: when it was made
      // smaller, or the screen has changed, the window follows. Without that it was cut off, or not to be seen at all.
      const reach = c.mid - bw * 0.2, short = !!s.edge && room[s.edge] > c.mid + 1.5;
      if (!s.held && (short || Math.abs(s.tx) > reach || Math.abs(s.ty) > reach) && t - s.asked > 700) {
        s.asked = t;
        void invoke<[Spot, boolean]>('mascot_place', { side: c.mid * 2, at: [s.at[0] + s.tx * room.scale, s.at[1] + s.ty * room.scale], here: false }).then(([spot]) => { if (!s.held) { slid(spot); keep(); } }).catch(() => {});
      }

      // Everything hangs on springs. In small steps, so that it is as fast on a computer that draws only a few pictures.
      if (edge !== n.edge) { d = 0; if (n.d < 1) Object.assign(n, { edge, u, a: 20, d: 0, vd: 0, vu: 0 }); }
      const steps = Math.max(1, Math.ceil(dt / 0.008)), q = dt / steps, [k, f] = s.held ? [700, 46] : [130, 17];
      for (let i = 0; i < steps; i++) {
        s.vx += (k * (s.tx - s.x) - f * s.vx) * q; s.vy += (k * (s.ty - s.y) - f * s.vy) * q; s.x += s.vx * q; s.y += s.vy * q;
        n.vd += (260 * (d - n.d) - 24 * n.vd) * q; n.d = Math.max(0, n.d + n.vd * q);
        n.va += (260 * (a - n.a) - 26 * n.va) * q; n.a += n.va * q;
        if (edge === n.edge) { n.vu += (420 * (u - n.u) - 36 * n.vu) * q; n.u += n.vu * q; }
      }
      s.size += (full - s.size) * Math.min(1, dt * 12);
      s.turn += (want - s.turn) * Math.min(1, dt * 10);
      if (s.edge && out) { const [ax, ay] = onEdge(s.edge, room, 0, 0), [bx, by] = onEdge(s.edge, room, 0, 1); dx += (bx - ax) * out; dy += (by - ay) * out; }

      const X = s.x + dx + c.mid, Y = s.y + dy + c.mid, turn = s.turn + tilt, big = c.w * s.size, dpr = Math.min(2, window.devicePixelRatio || 1);
      if (bird.current) bird.current.style.transform = `translate3d(${(X - c.w / 2).toFixed(1)}px,${(Y - c.h / 2).toFixed(1)}px,0) rotate(${turn.toFixed(2)}deg) scale(${s.size.toFixed(3)})`;
      edgePath.current?.setAttribute('d', bulge(n.edge, room, c.mid, n.u, n.a, n.d));

      // The body, 30 pictures a second at most.
      const cv = skinned.current, st = stage.current, bg = cv?.getContext('2d');
      if (cv && bg && st && t - s.drawn > (deep_ ? 380 : sleeps ? 150 : 28)) {
        const seconds = Math.min(0.1, (t - s.drawn) / 1000), size = Math.round(cv.clientWidth * dpr);
        s.drawn = t; s.time += seconds;
        if (size) {
          if (cv.width !== size) cv.width = cv.height = size;
          if (!st.it.draw(st.key, bg, size, s.time, seconds, { ...s.mouse, ...mood })) { stage.current = null; setBody(null); }
          cv.style.transform = st.it.lift(st.key);
        }
      }
      // What flies about it, and what it plays with.
      const g = fx.current?.getContext('2d'), busy = !!doing || s.fx.busy || (sleeps && !deep_);
      if (g && fx.current && busy && t - s.painted < 30) { /* Thirty times a second is enough for these. */ } else if (g && fx.current && busy) {
        const passed = s.painted && t - s.painted < 300 ? (t - s.painted) / 1000 : dt;
        s.painted = t;
        const px = Math.round(c.mid * 2 * dpr);
        if (fx.current.width !== px) fx.current.width = fx.current.height = px;
        g.setTransform(1, 0, 0, 1, 0, 0); g.clearRect(0, 0, px, px); g.setTransform(dpr, 0, 0, dpr, 0, 0);
        if (doing) { s.fx.during(doing, s.k, s.was, c.skin, X, Y, big, passed); s.was = s.k; s.playedAt = t; } else if (sleeps) s.fx.during('nap', 0.5, 0.5, c.skin, X, Y, big, passed);
        s.fx.draw(g, passed);
        if (doing) s.fx.props(g, doing, s.k, c.skin, X, Y, big, turn, s.y + c.mid);
        s.played = true;
      } else if (g && s.played) {
        // Nothing of its last game stays behind.
        s.played = false;
        g.setTransform(1, 0, 0, 1, 0, 0); g.clearRect(0, 0, g.canvas.width, g.canvas.height);
      }
      if (doing && s.k >= 1) { s.act = null; s.next = OFTEN[c.look.often] * (s.edge ? LESS_AT_EDGE : idle && c.look.rests ? LESS_ASLEEP : 1) * (0.7 + Math.random() * 0.6); } else if (s.next > OFTEN[c.look.often] * (s.edge ? LESS_AT_EDGE : idle && c.look.rests ? LESS_ASLEEP : 1) * 1.4) s.next = OFTEN[c.look.often];

      // Where it takes the mouse: the bird, and the edge with its buttons.
      if (t - sentAt > 110 || s.over) {
        const more = s.edge ? 3 : 7, hw = big * 0.46 + more, hh = c.h * s.size * 0.5 + more, parts = [[X - hw, Y - hh, hw * 2, hh * 2]];
        if (shows) {
          const [x1, y1] = onEdge(n.edge, room, n.u - n.a, 0), [x2, y2] = onEdge(n.edge, room, n.u + n.a, n.d);
          parts.push([Math.min(x1, x2) + c.mid, Math.min(y1, y2) + c.mid, Math.abs(x2 - x1), Math.abs(y2 - y1)]);
        }
        const rough = parts.flat().map((v) => Math.round(v / (s.edge ? 3 : 9))).join();
        if (rough !== s.touch) { s.touch = rough; sentAt = t; void invoke('mascot_touch', { parts }).catch(() => {}); }
      }

      const moves = Math.abs(s.vx) + Math.abs(s.vy) + Math.abs(n.vd) + Math.abs(n.va) + Math.abs(n.vu) > 6;
      // As few pictures as will do: it is there all day.
      run(s.held || s.over ? 0 : doing === 'nap' ? 70 : doing || (moves && s.edge) ? 16 : (s.fx.busy && !sleeps) ? 30 : deep_ ? 400 : sleeps ? 110 : c.still ? 400 : 40);
    };
    run(0);
    return () => { cancelAnimationFrame(frame); clearTimeout(timer); wakeUp.current = () => {}; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const down = (e: PointerEvent) => {
    if (e.button !== 0) return;
    (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
    s.down = [e.clientX, e.clientY]; s.moved = 0;
    touched();
  };
  const move = (e: PointerEvent) => {
    if (!s.down || s.held) return;
    if (Math.hypot(e.clientX - s.down[0], e.clientY - s.down[1]) < 5) return;
    // It keeps its place under the mouse, while the window slides until the bird is in the middle of it.
    s.grabbed = [s.down[0] - mid - s.x, s.down[1] - mid - s.y];
    s.off = [e.clientX, e.clientY]; s.speed = [0, 0]; s.held = true;
    s.shaken.forEach((one, i) => one.begin(s.at[i] / (s.room?.scale ?? 1) + s.off[i]));
    begin(null);
    void invoke('mascot_grab', { at: s.off, to: [mid + s.grabbed[0], mid + s.grabbed[1]] }).catch(() => {});
  };
  const up = () => {
    if (!s.down) return;
    s.down = null;
    if (s.held) { void invoke<Spot | null>('mascot_drop').then(land, () => land(null)); return; }
    touched();
    const tap = s.tapped.click(performance.now());
    if (tap === 'dizzy' && !still) { if (s.act !== 'dizzy') begin('dizzy'); return; }
    if (s.act !== 'dizzy') begin(null);
    stage.current?.it.tumble(stage.current.key);
    if (tap === 'opens') void invoke('mascot_do', { what: 'open' }).catch(() => {});
  };
  const act = (what: string) => { touched(); void invoke('mascot_do', { what }).catch(() => {}); };
  const words = WORDS[lang], tint = { '--tint': tintOf(skin) } as CSSProperties;

  return (
    <div className="m-all" style={tint}>
      <svg className="m-edge" width={side} height={side}><path ref={edgePath} fill={look.panel === 'none' ? 'none' : look.panel === 'glass' ? 'rgb(12 18 17 / 0.42)' : '#000'} /></svg>
      <div ref={tools} className={`m-tools ${quick ? 'in' : ''} ${quick && !isSide(quick) ? 'flat' : ''} ${look.panel}`}>
        {([['voiceOriginal', Mic], ['subtitles', Captions], ['screenText', ScanText]] as const).map(([what, Icon]) => (
          <button key={what} type="button" aria-label={words[what]} title={words[what]} onClick={() => act(what)}><Icon size={16} /></button>
        ))}
      </div>
      <div
        ref={bird}
        className={`m-bird ${body ? 'has-body' : ''}`}
        style={{ width: w, height: h }}
        onPointerDown={down}
        onPointerMove={move}
        onPointerUp={up}
        onPointerCancel={up}
        onContextMenu={() => act('menu')}
      >
        <img src={BIRD[skin]} alt="" draggable={false} />
        {body && <canvas ref={skinned} width={1} height={1} style={body} />}
      </div>
      <canvas ref={fx} className="m-fx" style={{ width: side, height: side }} />
    </div>
  );
}
