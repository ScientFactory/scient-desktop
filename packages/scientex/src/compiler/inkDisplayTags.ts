import type { InkNode } from "../display";
import { latexOwnedSourcePatch } from "../latexSourceEditPlan";

/** Where a display stands in the text it was read from. */
export interface DisplayOrigin {
  readonly at: number;
  /** Its place among the displays that one call of the author's own command prints there. */
  readonly index?: number;
  readonly of?: number;
}
/** Set by the prose reader, which knows the place but not the block around it. */
export const displayOrigins = new WeakMap<InkNode, DisplayOrigin>();

/**
 * What the displays of one block print beside them. The counters and the page read the source
 * separately, and either can meet a display the other does not know. They share only the place
 * where each display opens, so a tag can go missing but never move to another display.
 */
export class DisplayTags {
  readonly source: string;
  /** The rows of every display that opens, or is called, at an offset. */
  private readonly opened = new Map<number, (readonly string[])[]>();
  constructor(source: string) {
    this.source = source;
  }

  add(at: number, rows: readonly string[]) {
    const here = this.opened.get(at);
    if (here) here.push(rows);
    else this.opened.set(at, [rows]);
  }

  /** An edit is drawn before the document is counted again. Move each place with its text. */
  after(source: string): DisplayTags {
    const before = this.source;
    const change = latexOwnedSourcePatch(before, 0, before.length, source);
    if (!change) return this;
    const shift = source.length - before.length;
    const moved = new DisplayTags(source);
    for (const [at, rows] of this.opened)
      if (at >= change.end) moved.opened.set(at + shift, rows);
      else if (at < change.start) moved.opened.set(at, rows);
    return moved;
  }

  at({ at, index = 0, of = 1 }: DisplayOrigin): readonly string[] | undefined {
    const here = this.opened.get(at);
    return here?.length === of ? here[index] : undefined;
  }

  /** The rows of a source that is a single display, whatever wraps it. */
  only(from: number, to: number): readonly string[] | undefined {
    let found: readonly string[] | undefined;
    for (const [at, here] of this.opened) {
      if (at < from || at >= to) continue;
      if (found || here.length !== 1) return;
      found = here[0];
    }
    return found;
  }

  equals(other: DisplayTags): boolean {
    return (
      this.opened.size === other.opened.size &&
      [...this.opened].every(([at, here]) => {
        const there = other.opened.get(at);
        return (
          here.length === there?.length &&
          here.every(
            (rows, index) =>
              rows.length === there[index]!.length &&
              rows.every((tag, row) => tag === there[index]![row]),
          )
        );
      })
    );
  }
}

/** Whether a block drawn with the earlier tags already shows the later ones. */
export const sameDisplayTags = (before?: DisplayTags, after?: DisplayTags) =>
  before && after ? before.after(after.source).equals(after) : before === after;

/** Puts each tag beside its row. Without the rows, the display shows every tag it has. */
export function tagDisplay(display: InkNode, rows: readonly string[] | undefined) {
  const printed = rows?.filter(Boolean);
  if (display.kind !== "row" || display.equationNumber || !rows || !printed?.length) return;
  const [math] = display.items;
  const perRow =
    rows.length > 1 &&
    math?.kind === "grid" &&
    math.env === "aligned" &&
    math.rows.length === rows.length;
  if (perRow) display.equationRows = rows;
  display.equationNumber = perRow ? printed[0]! : printed.join(", ");
}
