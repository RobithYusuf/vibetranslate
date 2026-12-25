import type { LocalTranslator } from './localTranslator';

/**
 * A translator that is in memory only while there is something to translate: it holds about 250 MB
 * for as long as it runs. Of a film with captions every line is translated in its first seconds;
 * after that it rests, and starts again (one to two seconds) with a sentence that has no captions.
 */
export class RestingTranslator {
  private start: () => Promise<LocalTranslator>;
  private running: Promise<LocalTranslator> | null = null;
  private busy = 0;
  private over = false;

  constructor(start: () => Promise<LocalTranslator>) {
    this.start = start;
  }

  wake(): Promise<LocalTranslator> {
    if (this.over) return Promise.reject(new Error('closed'));
    if (!this.running) {
      const mine = this.running = this.start();
      // One that could not start is not kept: the next sentence tries again.
      mine.catch(() => { if (this.running === mine) this.running = null; });
    }
    return this.running;
  }

  translate = async (text: string): Promise<string> => {
    this.busy++;
    try {
      return await (await this.wake()).translate(text);
    } finally {
      this.busy--;
    }
  };

  /** Nothing more to translate for now. True when it was running, and ends. */
  rest(): boolean {
    if (this.busy || !this.running) return false;
    this.stop();
    return true;
  }

  end(): void {
    this.over = true;
    this.stop();
  }

  private stop(): void {
    void this.running?.then((t) => t.end(), () => {});
    this.running = null;
  }
}
