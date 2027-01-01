// oxlint-disable effecttsgo/global-date -- plain code; whoever runs it can pass another clock.

/** A window that does not answer for this long has lost the turn. */
export const ANSWER_MS = 5000;
/**
 * One whose line broke loses it sooner than letters that wait for the turn go beside (`HOLD_MS`),
 * with half a second for the way there and back. A line comes back after one second.
 */
export const LOST_MS = 1500;
/** A window that was writing is asked again after this, should it have forgotten. */
export const AGAIN_MS = 20_000;

/** What the server says to one window about the turn. */
export type TurnWord =
  /** It has the turn. Its changes name this number. */
  | { readonly turn: number }
  /** Someone else wants it. `patient`: they wait for a pause, this long already. */
  | { readonly give: { readonly patient: boolean; readonly waited: number } }
  /** Whoever has it is writing. */
  | { readonly busy: true };
/** What a window says about it. `ask`: `patient` when it can wait for a pause. */
export type TurnAnswer =
  | { readonly ask: { readonly patient: boolean } }
  | { readonly gave: number }
  | { readonly busy: true };

interface Ask {
  readonly by: string;
  readonly patient: boolean;
  readonly since: number;
}

/**
 * Who may change the document. It stays with the last window until another one wants it, and that
 * window gives it away itself: only it knows when its person has paused and everything is sent.
 * People who type go before what can wait, and what could wait gives it back.
 */
export class Turns {
  #number = 0;
  #by: string | null = null;
  /** Who had it before a patient one, and gets it back. */
  #before: string | null = null;
  #isPatient = false;
  #asks: Ask[] = [];
  /** What the window that has it was asked for, and whether it answered. */
  #asked: { readonly ask: Ask; answered: boolean; readonly at: number } | null = null;
  /** The line of the window that has it broke then. */
  #lost: number | null = null;
  readonly #tell: (window: string, word: TurnWord) => void;
  readonly #now: () => number;

  constructor(
    tell: (window: string, word: TurnWord) => void,
    now: () => number = () => Date.now(),
  ) {
    this.#tell = tell;
    this.#now = now;
  }
  /** Turns up to this one were given before. */
  past(number: number) {
    this.#number = Math.max(this.#number, number);
  }
  has = (by: string, number: number) => this.#by === by && this.#number === number;

  hear(by: string, answer: TurnAnswer) {
    this.tick();
    this.#hear(by, answer);
    // Whoever has it may be gone for long already.
    this.tick();
  }
  #hear(by: string, answer: TurnAnswer) {
    if ("ask" in answer) this.#ask(by, answer.ask.patient);
    else if ("gave" in answer) {
      if (this.has(by, answer.gave)) this.#end(true);
    } else if (this.#by === by && this.#asked !== null) {
      this.#asked.answered = true;
      const hasty = this.#asks.filter(({ patient }) => !patient);
      this.#asks = this.#asks.filter(({ patient }) => patient);
      for (const each of hasty) this.#tell(each.by, { busy: true });
      this.#request();
    }
  }
  #ask(by: string, patient: boolean) {
    if (this.#by === by) {
      this.#lost = null;
      this.#tell(by, { turn: this.#number });
      // With its line it lost what it was asked for.
      return this.#requestAgain();
    }
    const had = this.#asks.find((each) => each.by === by);
    if (had !== undefined && (patient || !had.patient)) return;
    this.#asks = this.#asks.filter((each) => each !== had);
    this.#asks.push({ by, patient, since: this.#now() });
    if (this.#by === null) this.#next();
    else this.#request();
  }
  #first = () => this.#asks.find(({ patient }) => !patient) ?? this.#asks[0];
  #request() {
    const ask = this.#first();
    // Whoever types goes first, also when the window waits for a pause for something else.
    if (ask === undefined || this.#by === null || this.#asked?.ask === ask) return;
    if (this.#asked?.ask.patient === ask.patient && ask.patient) return;
    const now = this.#now();
    this.#asked = { ask, answered: false, at: now };
    if (this.#lost !== null) return;
    this.#tell(this.#by, { give: { patient: ask.patient, waited: now - ask.since } });
  }
  #requestAgain() {
    this.#asked = null;
    this.#request();
  }
  #end(isGiven: boolean) {
    const [by, wasPatient] = [this.#by, this.#isPatient];
    this.#by = null;
    this.#asked = null;
    this.#lost = null;
    if (!wasPatient) this.#before = isGiven ? by : null;
    this.#next();
  }
  #next() {
    const ask = this.#first();
    if (ask !== undefined) this.#asks = this.#asks.filter((each) => each !== ask);
    const by = ask?.by ?? this.#before;
    if (by === null) return;
    if (!ask?.patient) this.#before = null;
    this.#isPatient = ask?.patient ?? false;
    this.#by = by;
    this.#number += 1;
    this.#tell(by, { turn: this.#number });
    this.#request();
  }

  /** Its line broke, or it closed. It keeps the turn for a moment, for it may come back. */
  leave(by: string) {
    this.#asks = this.#asks.filter((each) => each.by !== by);
    if (this.#before === by) this.#before = null;
    if (this.#by === by) this.#lost ??= this.#now();
    this.tick();
  }
  /** When there is something to decide without anyone saying a word. For a timer. */
  get until(): number | null {
    if (this.#by === null || this.#asks.length === 0) return null;
    if (this.#lost !== null) {
      // Whoever types may wait for it since before the line broke.
      const ask = this.#first()!;
      return (ask.patient ? this.#lost : Math.min(this.#lost, ask.since)) + LOST_MS;
    }
    const asked = this.#asked;
    return asked === null ? null : asked.at + (asked.answered ? AGAIN_MS : ANSWER_MS);
  }
  tick() {
    const until = this.until;
    if (until === null || until > this.#now()) return;
    if (this.#lost === null && this.#asked?.answered) this.#requestAgain();
    else this.#end(false);
  }
}
