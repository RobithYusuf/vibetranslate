// The history of the app, looked at from outside: an SQLite file since 1.0.129, a JSON file before.
import { existsSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';

/** Asks the history. Nothing while it is not there or being written. */
export const look = (data, sql) => {
  let db;
  try { db = new DatabaseSync(path.join(data, 'history.db'), { readOnly: true }); return db.prepare(sql).all(); } catch { return []; } finally { db?.close(); }
};

/** Leaves a history as 1.0.128 did, before the app starts for the first time. */
export const asBefore = (data) => {
  const now = Date.now(), entry = (id, ago, more) => ({ id, createdAt: now - ago, updatedAt: now - ago, kind: 'voice', source: '', result: '', ...more });
  rmSync(path.join(data, 'history.db'), { force: true });
  mkdirSync(path.join(data, 'history-texts'), { recursive: true });
  writeFileSync(path.join(data, 'history-texts', 'film-aa2.txt'), '3\tHalo.\tHello.\n9\tDadah.\tBye.\n');
  writeFileSync(path.join(data, 'history.json'), JSON.stringify({ version: 1, deviceId: 'smoke', entries: [
    entry('aa1', 60_000, { source: 'kucing', result: 'a cat from before', pinned: true }),
    entry('aa2', 50_000, { kind: 'subtitle', source: 'Hello.', result: 'Halo.', text: 'film-aa2.txt' }),
  ] }));
};

export const movedIn = async (data, until, check) => {
  const cat = await until(20_000, () => look(data, "SELECT result, pinned FROM entries WHERE id = 'aa1'")[0]);
  check('the history from before the update is there', cat?.result === 'a cat from before' && cat.pinned === 1, JSON.stringify(cat || null));
  check('with the words of a film', look(data, "SELECT said FROM lines WHERE entry = 'aa2'").length === 2);
  check('and the old file is kept for a while, under another name', existsSync(path.join(data, 'history.json.moved')) && !existsSync(path.join(data, 'history.json')));
};
