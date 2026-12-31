import type { Change, Entry } from "./change.ts";
import type { TurnAnswer } from "./turns.ts";

/** Answers of the server, in its order. `seq`: how many it gave, with these. */
export interface Answers {
  readonly entries: ReadonlyArray<Entry>;
  readonly seq: number;
}

/** What a window's document is told. The server reads this file too, and has no page. */
interface Told {
  receive(entries: ReadonlyArray<Entry>): void;
  back(): void;
  lost(): void;
}

/** What a window sends, in this order. */
export type Said = { readonly change: Change } | { readonly turn: TurnAnswer };

/**
 * The way between one window and the server, over a connection that can break. Each answer reaches
 * the window once and in order, also one that comes before the editor is there. What was never
 * answered is sent again.
 */
export class WordLine {
  #have = 0;
  #early: Entry[] = [];
  #session: Told | null = null;
  #put: ((said: Said) => void) | null = null;

  /** How many answers this window has. A new connection asks for those after it. */
  get have() {
    return this.#have;
  }

  /** What came before the editor is there. */
  get early(): ReadonlyArray<Entry> {
    return this.#early;
  }
  /** The editor opens now, with all that came so far. */
  start<Session extends Told>(make: (log: ReadonlyArray<Entry>) => Session): Session {
    const session = make(this.#early);
    this.#early = [];
    this.#session = session;
    return session;
  }

  /** False when something before these never came. Then only a new connection helps. */
  hear({ entries, seq }: Answers): boolean {
    const first = seq - entries.length;
    if (first > this.#have) return false;
    const fresh = entries.slice(this.#have - first);
    if (fresh.length === 0) return true;
    if (this.#session === null) this.#early.push(...fresh);
    else this.#session.receive(fresh);
    // Only now: what the window did not get has to come again.
    this.#have = seq;
    return true;
  }

  /** The connection is there, and what was missed has come. */
  open(put: (said: Said) => void) {
    this.#put = put;
    this.#session?.back();
  }
  close() {
    this.#put = null;
    this.#session?.lost();
  }
  /** For the session. Without a connection it stays among what waits. */
  readonly send = (change: Change) => this.#put?.({ change });
  /** Without a connection nobody hears it, and the window asks again after that. */
  readonly say = (turn: TurnAnswer) => this.#put?.({ turn });
}
