import type { DownloadEvent, Update } from '@tauri-apps/plugin-updater';
import type { Beside } from './companion';

/** How far it is: 0..1, or 0 as long as nobody said how large it is. */
type Told = { part: (part: number) => void; installing: () => void };
/**
 * Fetches the new app and what belongs to it, as one download, and puts both in their places together. Without what belongs to it the
 * app is updated all the same: it fetches that itself later (services/companion.ts). Throws only when the app itself was not updated.
 */
export async function installUpdate(upd: Pick<Update, 'download' | 'install' | 'downloadAndInstall'>, beside: Beside | null, told: Told): Promise<void> {
  let size = 0, has = 0;
  const say = (more = 0) => { if (size > 0) told.part(Math.min(1, (has + more) / (size + (beside?.size ?? 0)))); };
  const heard = (ev: DownloadEvent) => {
    if (ev.event === 'Started') size = ev.data.contentLength ?? 0;
    else if (ev.event === 'Progress') has += ev.data.chunkLength;
    say();
  };
  // Nothing comes with it, as for most people and on every other system: the plain way, in one step.
  if (!beside) return upd.downloadAndInstall((ev) => { heard(ev); if (ev.event === 'Finished') told.installing(); });
  await upd.download(heard);
  const came = await beside.get((p) => say(p * beside.size)).then(() => true, () => false);
  told.installing();
  try { await upd.install(); } catch (e) { await beside.settle(false).catch(() => {}); throw e; }
  await beside.settle(came).catch(() => { /* the new app fetches it */ });
}
