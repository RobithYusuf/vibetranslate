// The letter before is matched, not looked back at: an older macOS cannot read that.
const FAMILIAR = /(?:^|[^\p{L}])(?:engkau|kau|kamu)(?:lah|kah)?(?!\p{L})/iu;
const POLITE = /(?:^|[^\p{L}])anda(?:lah|kah)?(?!\p{L})/iu;
/** So many sentences are looked back on, and from this share on the familiar word is the right one. */
const BACK = 8;
const ENOUGH = 0.25;

/**
 * The translator says "Anda" in one sentence and "kau" in the next, to the same person: nobody
 * speaks like that. In a film it becomes "kamu" everywhere, in a lecture, where the familiar word is
 * the exception, "Anda". Only for what is translated into Indonesian.
 */
export class OneYou {
  private recent: boolean[] = [];
  private last = '';

  /** `said`: what this is the translation of. A sentence that is still growing counts once. */
  put(said: string, text: string): string {
    const familiar = FAMILIAR.test(text);
    if (!familiar && !POLITE.test(text)) return text;
    const begin = said.slice(0, 12);
    if (begin === this.last) this.recent.pop();
    this.last = begin;
    this.recent = [...this.recent, familiar].slice(-BACK);
    const kamu = this.recent.filter(Boolean).length >= this.recent.length * ENOUGH;
    return text.replace(/(^|[^\p{L}])(?:anda|engkau|kau|kamu)(lah|kah)?(?!\p{L})/giu, (_, before: string, end: string | undefined, at: number) => {
      const word = kamu ? (begins(text, at + before.length) ? 'Kamu' : 'kamu') : 'Anda';
      return before + word + (end ?? '');
    });
  }
}

/** Does a sentence begin here? */
const begins = (text: string, at: number) => /(?:^|[.?!…]["”’)]*\s+)["“‘(]*$/.test(text.slice(0, at));
