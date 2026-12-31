import { useEffect, useRef, type RefObject } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { emit, listen } from '@tauri-apps/api/event';
import { getName, getVersion } from '@tauri-apps/api/app';
import { getCurrentWindow } from '@tauri-apps/api/window';
import { readText, writeText } from '@tauri-apps/plugin-clipboard-manager';
import { fetch as appFetch } from '@tauri-apps/plugin-http';
import { useAppStore } from '@/stores/appStore';
import { openShell } from '@/utils/openShell';

/**
 * What the page of a companion program may have of the app (CompanionFrame.tsx). It has no commands of its own; it asks for one by its name,
 * and only what stands here is done: the microphone and the live text, the popup it lies in, sounds and the clipboard. Not the settings file,
 * the history, the account, or anything that installs or removes.
 */
export const COMMANDS = new Set(`audio_still_muted capture_foreground_hwnd foreground_context computer_plays computer_strain count download_stt_model fall_open fall_over film_text
get_captured_target_pid get_captured_target_pos get_target_app hide_popup hide_recording hide_transcript mic_check_sound mic_check_start mic_check_stop mic_mode mic_mode_choose
move_with_mouse native_audio_border native_audio_cancel native_audio_devices native_audio_hold native_audio_start native_audio_stop native_audio_take
notch_available open_accessibility_settings open_apps prepare_recording_window open_microphone_settings open_screen_recording_settings permission_status play_sound pointer_shape popup_displays
prewarm_stt recording_begin recording_end recording_hear recording_layout recording_leave_notch recording_moved request_screen_recording restore_focus_to_app say_aloud screen_recording_status
set_audio_muted set_reading_aloud set_recording_expanded set_recording_small show_recording show_settings_window show_transcript spoken_language
stop_reading_aloud stream_stt_cancel stream_stt_commit stream_stt_finish stream_stt_other stream_stt_peek stream_stt_push stream_stt_release
stream_stt_start stream_stt_warm stt_model_status text_language transcribe_local try_feature diag_log transcript_debug_enabled`.split(/\s+/));
/** Its own secrets have names of their own; those of the app are not given. */
const SECRET = /^companion[a-z-]*$/;
export const HEARD = new Set(['live-transcript', 'mic-check-level', 'mic-check-stop', 'native-audio-close', 'native-audio-level', 'native-audio-pcm', 'native-audio-perhaps', 'native-audio-said', 'native-audio-stop', 'pointer-at', 'read-aloud-stop',
  'recording-layout', 'recording-pointed-at', 'stt-download-progress', 'voice-cancel', 'voice-edit', 'voice-key', 'voice-keys', 'voice-left', 'voice-stop', 'window-let-go', 'fall-on', 'fall-ready']);
/** Only for the page that has the microphone just now: in the others the same key would be heard twice. */
const WORKS = /^(?:voice-|native-audio-(?!level)|live-|recording-)/;
export const SAID = new Set(['voice-finished', 'voice-mic-used', 'voice-recording-state', 'transcript-view', 'fall-go', 'recording-ready', 'read-aloud-stop']);

type Args = Record<string, unknown>;
async function other(name: string, a: Args): Promise<unknown> {
  switch (name) {
    case 'copy': return writeText(String(a.text ?? ''));
    case 'copied': return readText();
    case 'version': return getVersion();
    case 'name': return getName();
    case 'browse': if (!/^https:\/\//.test(String(a.url))) throw 'only the web'; return openShell(String(a.url));
    // The user's own key for the service they chose in the app, and only when this page asks because they chose to think with it.
    case 'own_key': { const s = useAppStore.getState(), key = s.apiKeys[s.provider]; return key ? { provider: s.provider, key, model: s.provider === 'custom' ? s.customModel : s.model, baseURL: s.customBaseURL } : null; }
    case 'secret_get': case 'secret_set': case 'secret_delete': if (!SECRET.test(String(a.key))) throw 'not that one'; return invoke(name, a);
    case 'http': {
      if (!/^https:\/\/|^http:\/\/(?:localhost|127\.0\.0\.1)[:/]/.test(String(a.url))) throw 'only safe addresses';
      const r = await appFetch(String(a.url), { method: String(a.method ?? 'GET'), headers: a.headers as Record<string, string>, body: a.body as string | undefined });
      return { status: r.status, headers: Object.fromEntries(r.headers.entries()), body: await r.text() };
    }
    default: throw `not given: ${name}`;
  }
}
/** What it is told of the app's choices, name by name: a field that is added to the app later is not given by accident. Never a key. */
export const GIVEN = new Set(`uiLanguage sourceLang targetLang voiceCorrections voiceAutoStop voiceSttEngine voiceSoundEnabled soundEnabled voicePopupPosition micDeviceId micAutoGain lastMicUsed`.split(' '));
export const GIVEN_PREFS = new Set(`voiceStartSound voiceDoneSound historyEnabled voiceEndPeriod voiceReturn micDeviceName micBoostDb popupSize popupLook voicePopupMovable voiceLiveModel quickTexts`.split(' '));
/** What it may change: the microphone, and how a word that was heard wrongly is written. */
export const CHANGES = new Set(['micDeviceId', 'micAutoGain', 'voiceCorrections']);
export const CHANGES_PREFS = new Set(['micDeviceName', 'micBoostDb']);
const only = (s: object, names: Set<string>) => Object.fromEntries(Object.entries(s).filter(([k]) => names.has(k)));
const given = () => { const s = useAppStore.getState(); return { ...only(s, GIVEN), prefs: only(s.prefs, GIVEN_PREFS) }; };
/** Of the same kind as what stands there; anything else is no choice. */
const alike = (new_: object, now: object, names: Set<string>) => Object.fromEntries(Object.entries(only(new_, names)).filter(([k, v]) => { const was = (now as Args)[k]; return typeof v === typeof was && Array.isArray(v) === Array.isArray(was); }));
const look = () => { const r = document.documentElement, out: Record<string, string> = {}; for (const a of r.attributes) if (a.name.startsWith('data-') || a.name === 'class') out[a.name] = a.value; return out; };

export interface Around { [more: string]: unknown }
/** Answers the page in this frame, and tells it how the app is, again whenever that changes. `says`: what the page wants of the window it lies in. */
export function useCompanionHost(frame: RefObject<HTMLIFrameElement | null>, home: string, around: Around, says: (what: string, data: unknown) => void, works = true): (event: string, data?: unknown) => void {
  const front = useRef(false), at = useRef(works), now = useRef(around), hears = useRef(says), ready = useRef(false), early = useRef<unknown[]>([]);
  at.current = works; now.current = around; hears.current = says;
  const post = useRef((m: unknown) => { frame.current?.contentWindow?.postMessage(m, home); });
  // Not lost while the page is still coming.
  const tell = useRef((event: string, data: unknown = null) => { const m = { event, data }; if (ready.current) post.current(m); else early.current.push(m); });
  const tellAround = useRef(() => { if (ready.current) post.current({ event: 'around', data: { look: look(), style: document.documentElement.getAttribute('style') ?? '', state: given(), front: front.current, ...now.current } }); });
  useEffect(() => { tellAround.current(); });
  useEffect(() => {
    const un = [listen('companion', ({ payload }) => post.current(payload)), ...[...HEARD].map((e) => listen(e, ({ payload }) => { if (at.current || !WORKS.test(e)) tell.current(e, payload); }))];
    un.push(getCurrentWindow().onMoved(({ payload }) => { if (at.current) tell.current('window-moved', { x: payload.x, y: payload.y }); }));
    un.push(getCurrentWindow().onFocusChanged(({ payload }) => { front.current = payload; tellAround.current(); }));
    void getCurrentWindow().isFocused().then((is) => { front.current = is; tellAround.current(); }).catch(() => {});
    const stop = useAppStore.subscribe(() => tellAround.current()), watch = new MutationObserver(() => tellAround.current());
    watch.observe(document.documentElement, { attributes: true });
    const heard = (e: MessageEvent) => {
      if (e.source !== frame.current?.contentWindow || e.origin !== home) return;
      const d = e.data as { says?: unknown; data?: unknown } | null;
      if (typeof d?.says !== 'string') return;
      if (d.says === 'call') {
        const { id, name, args } = d.data as { id: number; name: string; args?: Args };
        void (COMMANDS.has(name) ? invoke(name, args) : other(name, args ?? {})).then((answer) => post.current({ told: id, answer: answer ?? null }), (error: unknown) => post.current({ told: id, error: error instanceof Error ? error.message : error ?? 'failed' }));
      } else if (d.says === 'event') {
        const { event, data } = d.data as { event: string; data: unknown };
        if (SAID.has(event)) void emit(event, data).catch(() => {});
      } else if (d.says === 'ready') {
        ready.current = true;
        tellAround.current();
        early.current.splice(0).forEach((m) => post.current(m));
        hears.current('ready', null);
      } else if (d.says === 'prefs') {
        const { prefs = {}, ...rest } = (d.data ?? {}) as { prefs?: Args };
        useAppStore.setState((s) => ({ ...alike(rest, s, CHANGES), prefs: { ...s.prefs, ...alike(prefs, s.prefs, CHANGES_PREFS) } }));
      } else hears.current(d.says, d.data);
    };
    window.addEventListener('message', heard);
    return () => { window.removeEventListener('message', heard); stop(); watch.disconnect(); un.forEach((u) => void u.then((f) => f())); };
  }, [home, frame]);
  return tell.current;
}
