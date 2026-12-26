#!/usr/bin/env node
/**
 * Regression test for LiveSession's audio pump.
 *
 * Exists because of a defect that reached users: `drain()` reset its own in-flight promise
 * from INSIDE the async body. An async IIFE runs synchronously up to its first await, so on
 * every call made while the model was still loading — queue empty, nothing to drain — the
 * body set `drainPromise = null` BEFORE the outer assignment overwrote it with the resolved
 * promise. The guard at the top of `drain()` then returned that stale promise forever and
 * `pushLive` was never called again. Live dictation recorded normally, showed no live text,
 * and came back empty every single time.
 *
 * The shape of the trap matters more than the line, and TypeScript cannot see it, so this
 * asserts the observable contract rather than the implementation: every fed chunk must reach
 * the recogniser, including chunks fed before startLive() resolves.
 *
 * Runs the REAL module with its Rust bridge swapped for counting stubs. No test framework —
 * the project has none, and Node strips the types itself. Run: node scripts/test-live-session.mjs
 */
import { execFileSync } from 'node:child_process';
import { mkdtempSync, writeFileSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const dir = mkdtempSync(join(tmpdir(), 'livesession-'));

try {
  // Node's resolver wants explicit extensions; the app's bundler does not.
  const source = readFileSync(join(root, 'src/services/liveSession.ts'), 'utf8')
    .replace("from './sttStream'", "from './sttStream.ts'");
  writeFileSync(join(dir, 'liveSession.ts'), source);

  writeFileSync(join(dir, 'sttStream.ts'), `
let pushes = 0;
export const getPushes = (): number => pushes;
export const startLive = async (): Promise<void> => { await new Promise(r => setTimeout(r, 60)); };
export const pushLive = async (_pcm: Int16Array): Promise<void> => { pushes++; };
export const finishLive = async (): Promise<string> => 'ok';
export const cancelLive = async (): Promise<void> => {};
// commit() must drain the queue BEFORE freezing the segment, or the words said just before a
// Backspace would land in the next segment (or be lost). Record how many chunks had been
// pushed at the moment the recogniser was asked to commit.
let pushesAtCommit = -1;
export const getPushesAtCommit = (): number => pushesAtCommit;
export const commitLive = async (): Promise<{ text: string; seg: number }> => {
  pushesAtCommit = pushes;
  return { text: 'ok', seg: 1 };
};
`);

  writeFileSync(join(dir, 'run.ts'), `
import { LiveSession, listenAfterwards, liveRests, restLive, TooSlow } from './liveSession.ts';
import { getPushes, getPushesAtCommit } from './sttStream.ts';

const CHUNKS = 12;
const session = new LiveSession();
// Not awaited, exactly as the overlay does it: recording starts before the model is ready,
// which is precisely the window the original defect lived in.
session.begin(() => { console.log('FAIL: session reported itself unavailable'); process.exit(1); });

let fed = 0;
const timer = setInterval(() => {
  session.feed(new Int16Array(3200));
  if (++fed < CHUNKS) return;
  clearInterval(timer);
  void edit();
}, 20);

// On a busy computer the microphone comes first and the model later: nothing said meanwhile is lost.
// One that never catches up says so, once, and takes nothing more.
async function busy(): Promise<void> {
  const fail = (what: string): never => { console.log('FAIL: ' + what); process.exit(1); };
  const before = getPushes();
  const later = new LiveSession();
  for (let i = 0; i < 5; i++) later.feed(new Int16Array(1600));
  later.begin(() => fail('the later one is unavailable'));
  await new Promise((r) => setTimeout(r, 120));
  await later.finish();
  if (getPushes() - before !== 5) fail('sound from before the model was lost');

  const told: unknown[] = [];
  const slow = new LiveSession();
  slow.begin((e) => told.push(e));
  for (let i = 0; i < 14; i++) slow.feed(new Int16Array(16000));
  await new Promise((r) => setTimeout(r, 120));
  if (told.length !== 1 || !(told[0] instanceof TooSlow) || slow.isActive) fail('too far behind, and it goes on');

  const kept = new Map<string, string>();
  Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: { getItem: (k: string) => kept.get(k) ?? null, setItem: (k: string, v: string) => void kept.set(k, v) } });
  if (liveRests()) fail('it rests without a reason');
  restLive();
  if (!liveRests()) fail('it does not rest');
  kept.set('vt-live-rests', String(Date.now() + 86_400_000));
  if (liveRests()) fail('a clock that was wrong keeps it resting');

  const at = getPushes();
  if (await listenAfterwards('live-id' as never, new Int16Array(40_000)) !== 'ok' || getPushes() - at !== 3) fail('a recording afterwards');
}

// After the last chunk, not after some time: on a busy computer 600 ms were over before all were fed.
async function edit(): Promise<void> {
  // A live edit mid-dictation: everything fed so far must be pushed before the commit.
  await session.commit();
  if (getPushesAtCommit() !== CHUNKS) {
    console.log(\`FAIL: commit ran after \${getPushesAtCommit()} of \${CHUNKS} chunks; queued audio was not drained first\`);
    process.exit(1);
  }
  // The dictation goes on after the edit.
  for (let i = 0; i < 3; i++) session.feed(new Int16Array(3200));
  await session.finish();
  const pushed = getPushes();
  if (pushed !== CHUNKS + 3) {
    console.log(\`FAIL: fed \${CHUNKS + 3} chunks, only \${pushed} reached the recogniser\`);
    process.exit(1);
  }
  await busy();
  console.log(\`ok - all \${CHUNKS + 3} chunks reached the recogniser, including those fed during model load and after a live edit\`);
}
`);

  const out = execFileSync(process.execPath, [join(dir, 'run.ts')], { encoding: 'utf8' });
  process.stdout.write(out);
  if (!out.startsWith('ok')) process.exit(1);
} finally {
  rmSync(dir, { recursive: true, force: true });
}
