import { useEffect, useState, useCallback, useRef } from 'react';
import { setBusy } from '@/services/busy';
import { diag, errorKind } from '@/services/diag';
import { check, type Update } from '@tauri-apps/plugin-updater';
import { relaunch } from '@tauri-apps/plugin-process';
import { invoke } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';
import { besideUpdate } from '@/services/companion';
import { installUpdate } from '@/services/installUpdate';
import { isPackaged } from '@/services/packaged';
import { useAppStore } from '@/stores/appStore';

// In-app auto-update (Tauri updater). Runs ONLY in the main window. Auto-checks shortly
// after startup and then every few hours (the app lives in the menu bar for days); when an update exists it surfaces a confirm modal (see
// UpdateModal) so the user sees the new version + notes and chooses to install — we
// never install silently. Install = download (with progress) → install → relaunch.
export type UpdatePhase = 'idle' | 'checking' | 'available' | 'downloading' | 'installing' | 'error';

export interface UpdateInfo {
  version: string;        // new version
  currentVersion: string; // installed version
  notes: string;          // release notes (manifest `notes`, or `notes_id` for an Indonesian app)
}

/** Between automatic checks while the app keeps running. */
const RECHECK_MS = 3 * 60 * 60 * 1000;
/** A long timer stands still while the computer sleeps, so the clock is looked at instead, this often. */
const LOOK_MS = 5 * 60 * 1000;

/** When it last got an answer, for the About page: Settings is closed and built again many times. */
const CHECKED = 'vt-update-checked';
const readChecked = (): number | null => {
  try {
    return Number(localStorage.getItem(CHECKED)) || null;
  } catch {
    return null;
  }
};

/** Tell the menu-bar menu which version to offer ("Update to X…"), or none. */
const reportToTray = (version: string | null) => {
  invoke('set_tray_update', { version }).catch(() => { /* not in Tauri, or an older shell */ });
};

export function useUpdater(enabled: boolean) {
  const autoUpdateCheck = useAppStore((s) => s.autoUpdateCheck);
  const skippedVersion = useAppStore((s) => s.skippedUpdateVersion);
  const setSkippedUpdateVersion = useAppStore((s) => s.setSkippedUpdateVersion);
  const [checkedAt, setCheckedAt] = useState(readChecked);
  const [phase, setPhase] = useState<UpdatePhase>('idle');
  const [info, setInfo] = useState<UpdateInfo | null>(null);
  const [progress, setProgress] = useState(0); // 0..1 (0 when total unknown)
  // No bytes for a while: the download host is stalling (seen with GitHub's asset CDN from
  // some networks). The download keeps going; the dialog just stops pretending it is starting.
  const [stalled, setStalled] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const updateRef = useRef<Update | null>(null);
  const checkedRef = useRef(false);
  const progressRef = useRef(0);
  const installingRef = useRef(false); // re-entrancy guard: block a second install() (double-click)
  const phaseRef = useRef<UpdatePhase>('idle'); // for the timer and the tray, which outlive renders
  useEffect(() => { phaseRef.current = phase; }, [phase]);
  // Closing Settings hides it and a minute later destroys it; not while an update downloads.
  useEffect(() => {
    if (!enabled) return;
    setBusy('update', phase === 'downloading' || phase === 'installing');
  }, [enabled, phase]);

  const runCheck = useCallback(async (manual: boolean) => {
    if (await isPackaged()) return false; // the Store brings the new versions
    try {
      setError(null);
      setPhase('checking');
      const res = await check();
      const now = Date.now();
      setCheckedAt(now);
      try { localStorage.setItem(CHECKED, String(now)); } catch { /* only the time is lost */ }
      diag('update', res?.available ? `available ${res.currentVersion} -> ${res.version}${manual ? ' (manual)' : ''}` : `up to date${manual ? ' (manual)' : ''}`);
      if (res?.available) {
        // Honor "skip this version" on the AUTOMATIC check only; a manual "Check for
        // updates" always shows the result (read fresh so it's never a stale closure).
        const skipped = useAppStore.getState().skippedUpdateVersion;
        if (!manual && res.version === skipped) { setPhase('idle'); return false; }
        updateRef.current = res;
        reportToTray(res.version);
        const inIndonesian = useAppStore.getState().uiLanguage === 'id' && res.rawJson?.notes_id;
        setInfo({ version: res.version, currentVersion: res.currentVersion, notes: typeof inIndonesian === 'string' ? inIndonesian : res.body || '' });
        setPhase('available');
        return true;
      }
      setPhase('idle'); // up to date
      setInfo(null);
      reportToTray(null);
      return false;
    } catch (e) {
      // Network hiccup / dev build / endpoint down: stay quiet on the automatic check,
      // surface only when the user asked explicitly.
      console.warn('[Updater] check failed:', e);
      diag('update', `check failed: ${errorKind(e instanceof Error ? e.message : String(e))}`);
      setError(e instanceof Error ? e.message : String(e));
      setPhase(manual ? 'error' : 'idle');
      return false;
    }
  }, []);

  // Auto-check once, a few seconds after the main window settles — unless the user
  // turned auto-check off in Settings.
  useEffect(() => {
    if (!enabled || !autoUpdateCheck || checkedRef.current) return;
    checkedRef.current = true;
    const t = setTimeout(() => { void runCheck(false); }, 4000);
    return () => clearTimeout(t);
  }, [enabled, autoUpdateCheck, runCheck]);

  // Then again every few hours. Skipped while the dialog is up or an install is running, so a
  // check never pulls the rug from under the user.
  useEffect(() => {
    if (!enabled || !autoUpdateCheck) return;
    let last = Date.now();
    const id = setInterval(() => {
      if (Date.now() - last < RECHECK_MS) return;
      last = Date.now();
      if (phaseRef.current === 'idle' || phaseRef.current === 'error') void runCheck(false);
    }, LOOK_MS);
    return () => clearInterval(id);
  }, [enabled, autoUpdateCheck, runCheck]);

  // The menu-bar menu's "Check for Updates…" / "Update to X…": Rust has already brought
  // Settings forward; run a manual check so the dialog (or "up to date") shows there.
  useEffect(() => {
    if (!enabled) return;
    const un = listen('check-updates', () => {
      const p = phaseRef.current;
      if (p === 'downloading' || p === 'installing' || p === 'checking') return;
      window.dispatchEvent(new Event('vt-check-updates'));
    });
    return () => { un.then((f) => f()); };
  }, [enabled]);

  const install = useCallback(async () => {
    const upd = updateRef.current;
    if (!upd || installingRef.current) return; // guard against a double-click starting two downloads
    installingRef.current = true;
    let watchdog: ReturnType<typeof setInterval> | undefined;
    try {
      setError(null);
      setPhase('downloading');
      setProgress(0);
      progressRef.current = 0;
      setStalled(false);
      let lastByteAt = Date.now();
      watchdog = setInterval(() => {
        if (Date.now() - lastByteAt > 30_000) {
          setStalled((was) => {
            if (!was) diag('update', `download stalled at ${Math.round(progressRef.current * 100)}%`);
            return true;
          });
        }
      }, 5_000);
      // What belongs to the app comes in the same download. Asked for only for a moment: the update does not wait for it.
      const beside = await Promise.race([besideUpdate(upd.version), new Promise<null>((r) => { setTimeout(r, 5_000, null); })]);
      await installUpdate(upd, beside, {
        part: (p) => { lastByteAt = Date.now(); setStalled(false); progressRef.current = p; setProgress(p); },
        installing: () => { clearInterval(watchdog); setPhase('installing'); },
      });
      clearInterval(watchdog);
      // New version staged — relaunch into it.
      await relaunch();
    } catch (e) {
      clearInterval(watchdog);
      setStalled(false);
      console.error('[Updater] install failed:', e);
      diag('update', `install failed: ${errorKind(e instanceof Error ? e.message : String(e))}`);
      setError(e instanceof Error ? e.message : String(e));
      setPhase('error');
      installingRef.current = false; // allow a retry after a failed download/install
    }
  }, []);

  const dismiss = useCallback(() => { setPhase('idle'); }, []);
  const checkNow = useCallback(() => runCheck(true), [runCheck]);
  /** Offered once and put off with "Later": Settings keeps a button for it. */
  const waiting = phase === 'idle' && info && info.version !== skippedVersion ? info.version : null;
  const show = useCallback(() => { if (updateRef.current) setPhase('available'); }, []);
  // Skip this version: remember it so the automatic check won't prompt again until a
  // newer version appears. (A manual "Check for updates" still shows it.)
  const skip = useCallback(() => {
    const v = updateRef.current?.version;
    if (v) setSkippedUpdateVersion(v);
    reportToTray(null); // skipped: stop offering it in the menu too
    setPhase('idle');
  }, [setSkippedUpdateVersion]);

  return { phase, info, progress, stalled, error, waiting, checkedAt, show, install, dismiss, checkNow, skip };
}
