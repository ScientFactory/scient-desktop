import { boxName, type CellBox, type CellPoint, inBox } from "./refs.ts";
import { pointKey } from "./results.ts";
import type { SheetContents } from "./session.ts";

/**
 * How a cell says something else in a changed file. A formula can name something too: `name` when it looks that up,
 * `number` when it only takes single cells, so that it may be an ID, and `total` when it calculates over many.
 */
export function change(
  old: SheetContents,
  next: SheetContents,
  at: CellPoint,
): "name" | "number" | "total" | undefined {
  const content = old.rows.get(at.row)?.get(at.col);
  if (content !== next.rows.get(at.row)?.get(at.col)) return "name";
  const key = pointKey(at);
  if (old.units.get(key) !== next.units.get(key)) return "name";
  if (!content?.startsWith("=")) return undefined;
  const [was = "", is = ""] = [old, next].map(({ results }) => results.get(key));
  if (was === is) return undefined;
  const looks =
    /^=\s*(?:(?:'(?:[^']|'')+'|[\p{L}\p{N}_.]+)!)?\$?[A-Z]{1,3}\$?\d+\s*$/iu.test(content) ||
    /\b(?:[VHX]?LOOKUP|INDEX|OFFSET|INDIRECT|CHOOSE)\s*\(/i.test(content);
  if (looks || was.startsWith("text ") || is.startsWith("text ")) return "name";
  return /[A-Z\d]\s*:\s*\$?[A-Z\d]|\[/i.test(content) ? "total" : "number";
}

/** Whether a heading, or another cell that others go by, still says what it did. */
export function sameName(old: SheetContents, next: SheetContents, at: CellPoint): boolean {
  const how = change(old, next, at);
  return how === undefined || how === "total";
}

/** The first cell of a merged one holds what it says. */
export const anchorOf = ({ top, left }: CellBox): CellPoint => ({ row: top, col: left });

/** The merged cells that say something else in a changed file, or say it over other rows and columns. */
export class MergedNames {
  readonly changed: readonly CellBox[];

  private readonly old: SheetContents;
  private readonly next: SheetContents;

  constructor(old: SheetContents, next: SheetContents) {
    this.old = old;
    this.next = next;
    const [was, is] = [old, next].map(
      ({ merges }) => new Map(merges.map((box) => [boxName(box), box])),
    ) as [Map<string, CellBox>, Map<string, CellBox>];
    this.changed = [...new Map([...was, ...is])].flatMap(([name, box]) =>
      was.has(name) && is.has(name) && sameName(old, next, anchorOf(box)) ? [] : [box],
    );
  }

  /** The first changed name above, in a cell merged over this column too. */
  over({ row, col }: CellPoint): CellPoint | undefined {
    const box = this.changed.find(
      (one) => one.top < row && one.left < col && one.right >= col && !this.same(one.top, col),
    );
    return box && anchorOf(box);
  }

  /** The changed name this row has from a cell merged over it and rows above. `added` ones count if asked for. */
  beside(row: number, added: boolean): CellPoint | undefined {
    const box = this.changed.find(
      (one) =>
        one.top < row &&
        one.bottom >= row &&
        !this.same(row, one.left) &&
        (added || this.said(this.old, row, one.left).content !== undefined),
    );
    return box && anchorOf(box);
  }

  /** Whether a place says the same in both versions, be it in its own cell or in a merged one. */
  same(row: number, col: number): boolean {
    const [was, is] = [this.said(this.old, row, col), this.said(this.next, row, col)];
    if (was.at.row === is.at.row && was.at.col === is.at.col)
      return sameName(this.old, this.next, was.at);
    return was.content === is.content && !was.content?.startsWith("=");
  }

  private said(contents: SheetContents, row: number, col: number) {
    const box = contents.merges.find((one) => inBox({ row, col }, one));
    const at = box ? anchorOf(box) : { row, col };
    return { at, content: contents.rows.get(at.row)?.get(at.col) };
  }
}
