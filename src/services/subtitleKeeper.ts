import { invoke } from '@tauri-apps/api/core';
import { foregroundContext, type ForegroundContext } from '@/services/history';
import type { Step } from '@/utils/made';

/** Where the words of a line came from: the model that listened, the captions of the video, or the film's own subtitle. */
export type Heard = string;
export const FROM_CAPTIONS = '#captions', FROM_FILM = '#film';

/** Written down this often, so that hardly anything is lost when the window goes away all at once. */
const EVERY_MS = 20_000;
/** Fewer lines than this were a try, not something to look up later. */
const LEAST = 3;

/**
 * The words of one film or meeting, for the history: one entry, however long it goes on. Nothing is kept
 * unless the user switched that on (Settings, History); the native side has the last word on it.
 */
export class SubtitleKeeper {
  private readonly began = performance.now();
  private readonly timer: ReturnType<typeof setInterval>;
  private readonly wanted: Promise<boolean>;
  private lines: { at: number; out: string; said: string }[] = [];
  private id: string | null = null;
  private where: Promise<ForegroundContext> | null = null;
  private heardBy: Heard[] = [];
  private last = '';
  private writing: Promise<void> = Promise.resolve();
  private off = false;
  private over = false;

  constructor(private readonly about: { sourceLang: string; targetLang: string; translator: string | null }) {
    this.wanted = invoke<boolean>('history_keeps_subtitles').catch(() => false).then((yes) => { this.off = !yes; return yes; });
    this.timer = setInterval(() => this.write(false), EVERY_MS);
  }

  /** A line that is final. The same one again (a jump back, a line that stays) is not written twice. */
  add(by: Heard, said: string, out: string): void {
    const text = out || said;
    if (this.off || !text.trim() || text === this.last) return;
    this.last = text;
    // The app that plays, as long as it is in front.
    this.where ??= foregroundContext();
    if (!this.heardBy.includes(by)) this.heardBy.push(by);
    this.lines.push({ at: Math.round((performance.now() - this.began) / 1000), out: text, said: said === text ? '' : said });
  }

  end(): void {
    if (this.over) return;
    this.over = this.off = true;
    clearInterval(this.timer);
    this.write(true);
  }

  private made(): Step[] {
    const ms = Math.round(performance.now() - this.began);
    const heard = this.heardBy.map((by, i): Step => ({ did: by.startsWith('#') ? 'read' : 'heard', by, at: 'here', ms: i ? 0 : ms }));
    return this.about.translator ? [...heard, { did: 'translated', by: this.about.translator, at: 'here', ms: 0 }] : heard;
  }

  private write(last: boolean): void {
    this.writing = this.writing.then(async () => {
      if (!(await this.wanted) || (!this.id && this.lines.length < LEAST) || (!this.lines.length && !last)) return;
      const lines = this.lines.splice(0), { app, window } = (await this.where) ?? { app: '', window: '' };
      const { sourceLang, targetLang } = this.about;
      const id = await invoke<string | null>('history_film', { id: this.id, entry: { kind: 'subtitle', source: '', result: '', sourceLang, targetLang, app, window, made: this.made() }, lines });
      // Switched off, or deleted from the history while it went on.
      if (!id) this.off = true;
      this.id = id;
    }).catch(() => { /* the history never gets in the way of the subtitles */ });
  }
}
