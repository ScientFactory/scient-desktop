// oxlint-disable effecttsgo/global-timers, effecttsgo/global-date -- runs in the page, outside any Effect.
import type { TurnAnswer, TurnWord } from "./turns.ts";

/** Someone who has not typed for this long has paused, for another person and for an agent. */
export const PAUSE_MS = 2000;
export const SHORT_PAUSE_MS = 1000;
/** What has waited long can go into a shorter one. */
export const LONG_WAIT_MS = 10_000;
export const SHORTEST_PAUSE_MS = 500;
/** Letters that wait longer than this for the turn go beside the paragraph. */
export const HOLD_MS = 2000;

/** Something that waits for the turn. */
export interface Waiting {
  /** `isLate`: it waited for a pause, and the person has gone on. */
  readonly run: (isLate: boolean) => void;
  /** It can wait for a pause. Without this it is what someone does right now. */
  readonly patient?: boolean;
  /** It asks for the turn and does nothing of its own: nothing is left undone while it waits. */
  readonly isRequest?: boolean;
  /** The turn does not come now. Without this it then waits for a pause. */
  readonly beside?: () => void;
  /** The editor closes before the turn comes. */
  readonly drop?: () => void;
}

/**
 * One window's side of the turn. While it has the turn nobody can take it: it gives it away
 * itself, and from that moment holds what the person does. So nothing is ever done on a document
 * that is an older one, and nothing has to be done again.
 */
export class Turn {
  /** The number of the turn this window has. */
  number: number | null = null;
  readonly #say: (answer: TurnAnswer) => void;
  /** Everything done so far goes out now. */
  readonly #flush: () => void;
  /** Whether the person is in the middle of something, such as composing a word. */
  readonly #isBusy: () => boolean;
  readonly #isAgent: boolean;
  readonly #whenFree: (run: () => void) => void;
  readonly #onWaiting: () => void;
  #waiting: Waiting[] = [];
  #saidWaiting = false;
  #asked: "patient" | "now" | null = null;
  #wanted: { readonly patient: boolean; readonly since: number } | null = null;
  #last = -Infinity;
  #running = false;
  /** What runs now is more than a request. */
  #isDoing = false;
  #timer: ReturnType<typeof setTimeout> | null = null;
  #holding: ReturnType<typeof setTimeout> | null = null;

  constructor(options: {
    readonly say: (answer: TurnAnswer) => void;
    readonly flush: () => void;
    readonly isBusy?: () => boolean;
    /** It works by commands, and has nothing to go on with after one. */
    readonly isAgent?: boolean;
    /** Does this now, or after the word that is being composed. */
    readonly whenFree?: (run: () => void) => void;
    /** Something waits now, or nothing does any more. */
    readonly onWaiting?: () => void;
  }) {
    this.#say = options.say;
    this.#flush = options.flush;
    this.#isBusy = options.isBusy ?? (() => false);
    this.#isAgent = options.isAgent ?? false;
    this.#whenFree = options.whenFree ?? ((run) => run());
    this.#onWaiting = options.onWaiting ?? (() => {});
  }
  destroy() {
    for (const timer of [this.#timer, this.#holding]) if (timer !== null) clearTimeout(timer);
    this.#waiting = [];
  }

  get isMine() {
    return this.number !== null && !this.#running;
  }
  /** Whether something they just did waits, so that what comes next has to wait behind it. */
  get isHeld() {
    return this.#waiting.some(({ patient }) => !patient);
  }
  /** Whether anything they did is not done yet. */
  get isWaiting() {
    return this.#isDoing || this.#waiting.some(({ isRequest }) => !isRequest);
  }
  #tellWaiting() {
    if (this.isWaiting === this.#saidWaiting) return;
    this.#saidWaiting = this.isWaiting;
    this.#onWaiting();
  }
  /** The person did something. */
  touch = () => void (this.#last = Date.now());

  /** Does it now, or when the turn comes, in the order it was asked. */
  do(what: Waiting) {
    if (this.isMine && !this.isHeld) {
      if (!what.patient) this.touch();
      what.run(false);
      if (this.#isAgent) this.#give();
      return;
    }
    this.#waiting.push(what);
    this.#ask();
    this.#tellWaiting();
  }
  #ask() {
    if (this.number !== null) return;
    const isHasty = this.isHeld;
    const how = isHasty ? "now" : "patient";
    if (isHasty) this.#holding ??= setTimeout(() => this.#whenFree(() => this.#aside()), HOLD_MS);
    if (this.#asked === how || this.#asked === "now" || this.#waiting.length === 0) return;
    this.#asked = how;
    this.#say({ ask: { patient: !isHasty } });
  }
  /** What someone typed does not wait any longer. */
  setAside() {
    if (this.isHeld) this.#aside();
  }
  /** What someone typed goes beside the paragraph. What can wait goes on waiting. */
  #aside() {
    this.#stop();
    const isAside = ({ patient, beside }: Waiting) => !patient && beside !== undefined;
    const aside = this.#waiting.filter(isAside);
    this.#waiting = this.#waiting
      .filter((each) => !isAside(each))
      .map((each) => ({ ...each, patient: true }));
    this.#asked = null;
    for (const { beside } of aside) beside!();
    this.#ask();
    this.#tellWaiting();
  }
  /** Nothing that waits can be done any more. */
  drop() {
    this.#stop();
    for (const { drop } of this.#waiting.splice(0)) drop?.();
    this.#tellWaiting();
  }
  #stop() {
    if (this.#holding !== null) clearTimeout(this.#holding);
    this.#holding = null;
  }

  /** `prepare`: runs before anything that waited. */
  hear(word: TurnWord, prepare?: () => void) {
    if ("busy" in word) this.#aside();
    else if ("give" in word) {
      this.#wanted = { patient: word.give.patient, since: Date.now() - word.give.waited };
      this.#pass(true);
    } else {
      this.number = word.turn;
      this.#asked = null;
      this.#stop();
      prepare?.();
      this.#run();
    }
  }
  #run() {
    const hasTyped = this.isHeld;
    this.#isDoing = this.isWaiting;
    this.#running = true;
    try {
      // What one of them asks for goes behind the others.
      for (let next; (next = this.#waiting.shift()) !== undefined;) next.run(next.patient === true);
    } finally {
      this.#running = false;
      this.#isDoing = false;
    }
    this.#tellWaiting();
    if (hasTyped) this.touch();
    if (this.#isAgent) this.#give();
    else this.#pass();
  }
  /** Gives the turn away if the person has paused. `isNew`: whoever wants it is told if not. */
  #pass(isNew = false) {
    const wanted = this.#wanted;
    if (wanted === null || this.number === null) return;
    if (this.#timer !== null) clearTimeout(this.#timer);
    this.#timer = null;
    const waited = Date.now() - wanted.since;
    const pause = !wanted.patient
      ? PAUSE_MS
      : waited >= LONG_WAIT_MS
        ? SHORTEST_PAUSE_MS
        : SHORT_PAUSE_MS;
    const left = this.#last + pause - Date.now();
    if (left <= 0 && !this.#isBusy() && !this.#running && this.#waiting.length === 0)
      return this.#give();
    if (isNew) this.#say({ busy: true });
    // Whoever typed has put it beside, and asks for it as someone who can wait.
    if (!wanted.patient) this.#wanted = null;
    else this.#timer = setTimeout(() => this.#pass(), Math.max(20, left));
  }
  #give() {
    const { number } = this;
    if (number === null) return;
    this.#flush();
    this.#wanted = null;
    this.number = null;
    this.#say({ gave: number });
  }
  /**
   * The line broke. What was done in this turn is kept, and goes in if nobody changed the document
   * by then; but nobody knows that before the line is back.
   */
  lost() {
    this.#asked = null;
    this.#wanted = null;
  }
  /** The line is back, and what was missed has come. `hasWork`: something still has to go in. */
  back(hasWork: boolean) {
    const had = this.number !== null;
    this.number = null;
    this.#asked = null;
    // That work waits like anything else, until it is in or a draft.
    if (hasWork && this.#waiting.length === 0) this.do({ run: () => {}, isRequest: true });
    else if (this.#waiting.length > 0) this.#ask();
    else if (had) {
      this.#asked = "now";
      this.#say({ ask: { patient: false } });
    }
  }
}
