import type { WordPackage } from "../word/tree.ts";
import { type Change, type Entry, isChange, isRefused, OPENING, type Refused } from "./change.ts";
import { breaks } from "./check.ts";
import { personOf, seriesOf, windowId } from "./names.ts";
import { isAboutOther } from "./suggestions.ts";
import { WordTree } from "./tree.ts";
import { Turns, type TurnWord } from "./turns.ts";

/**
 * The one place that decides what goes in, and in what order. A change goes in from the window
 * that has the turn, on the very document it was made on, if nothing whole is broken by it.
 */
export class WordRoom {
  readonly tree: WordTree;
  readonly turns: Turns;
  readonly #opening: WordPackage;
  /** Everything it answered, in its order. Nobody may hear an answer before it is kept. */
  readonly log: Entry[] = [];
  readonly #answers = new Map<string, { readonly change?: string; readonly no: Refused | null }>();
  /** Which window has which series of numbers. */
  readonly #series = new Map<number, string>();
  #last = OPENING;
  get lastChange() {
    return this.#last;
  }

  /** `tell`: says something to one window. It has to come after the answers before it. */
  constructor(
    opening: WordPackage,
    log: ReadonlyArray<Entry> = [],
    tell: (window: string, word: TurnWord) => void = () => {},
    now?: () => number,
  ) {
    this.tree = new WordTree(opening);
    this.#opening = opening;
    this.turns = new Turns(tell, now);
    this.replay(log);
  }
  /**
   * Takes what was answered before. Returns how many could not go in: each change was made on the
   * one before it, so none goes in after one that is lost or does not fit.
   */
  replay(log: ReadonlyArray<Entry>): number {
    let lost = 0;
    for (const entry of log) {
      if (isRefused(entry)) this.#refuse(entry);
      else if (!isChange(entry)) {
        this.#series.set(seriesOf(entry.opened), entry.opened);
        this.log.push(entry);
      } else {
        this.turns.past(entry.turn);
        if (entry.seen === this.#last && this.#take(entry) === null) this.#took(entry);
        else lost += 1;
      }
    }
    this.tree.settle();
    return lost;
  }
  /** Whoever sends something that is no change gets an answer too. */
  #take(change: Change, check?: (pkg: WordPackage) => string | null): string | null {
    try {
      return this.tree.take(change, check);
    } catch {
      return "it cannot be read";
    }
  }
  #refuse(no: Refused): Refused {
    this.#answers.set(no.refused, { no });
    this.log.push(no);
    return no;
  }
  #took(change: Change) {
    this.log.push(change);
    this.#answers.set(change.id, { change: sameAs(change), no: null });
    this.#last = change.id;
  }

  /** Names a window that opens the document. */
  name(person: string, isAgent = false): string {
    const opened = windowId(person, this.#series);
    this.#series.set(seriesOf(opened), opened);
    this.log.push({ opened, ...(isAgent && { agent: true }) });
    return opened;
  }

  /** Answers a change, the same however often it is asked. `by`: the window that sends it. */
  submit(change: Change, by = change.by): Refused | null {
    const { id, turn, seen, back } = change;
    const known = this.#answers.get(id);
    if (known !== undefined)
      return known.no !== null || known.change === sameAs(change)
        ? known.no
        : { refused: id, why: `${id} is another change` };
    const no = (why: string) => this.#refuse({ refused: id, why });
    // Two windows with one series of numbers would give the same ones.
    if (this.#series.get(seriesOf(change.by)) !== change.by)
      return no(`${change.by} was not named here`);
    // A window also sends what an earlier one of the same person left.
    if (personOf(change.by) !== personOf(by) || !this.turns.has(by, turn))
      return no("it was not their turn");
    if (seen !== this.#last) return no("the document changed");
    const { pkg } = this.tree;
    const why = this.#take(change, (made) => {
      const broken = breaks(pkg, made, back && this.#opening);
      if (broken !== null || back === true || !isAboutOther(pkg, made)) return broken;
      return "it is about someone else's suggestion";
    });
    if (why !== null) return no(why);
    this.#took(change);
    this.tree.settle();
    return null;
  }
}
/** A change that is sent again names the turn it is sent in. */
const sameAs = (change: Change) => JSON.stringify({ ...change, turn: 0 });
