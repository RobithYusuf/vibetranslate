/** Shaken: to and fro several times, quickly and not just a little. `at` in points, `now` in ms. */
const TURNS = 5, WITHIN_MS = 1500, WIDE = 26;

export class Shaken {
  private from = 0;
  private far = 0;
  private way = 0;
  private turns: number[] = [];

  begin(at: number): void { this.from = this.far = at; this.way = 0; this.turns = []; }

  /** The mouse is here now. True once, when it has been enough. */
  moved(at: number, now: number): boolean {
    if (this.way >= 0 ? at > this.far : at < this.far) this.far = at;
    if (!this.way) { if (Math.abs(at - this.from) > WIDE) { this.way = Math.sign(at - this.from); this.far = at; } return false; }
    // Back by a good piece: it has turned.
    if ((this.far - at) * this.way < WIDE) return false;
    this.way = -this.way;
    this.far = at;
    this.turns = [...this.turns.filter((t) => now - t < WITHIN_MS), now];
    if (this.turns.length < TURNS) return false;
    this.turns = [];
    return true;
  }
}

/** Clicked again and again: the first click counts, the next ones only tickle it, and from the fourth on it is dizzy. */
export class Tapped {
  private last = -Infinity;
  private many = 0;
  click(now: number): 'opens' | 'tickles' | 'dizzy' {
    this.many = now - this.last < 700 ? this.many + 1 : 1;
    this.last = now;
    return this.many === 1 ? 'opens' : this.many < 4 ? 'tickles' : 'dizzy';
  }
}
