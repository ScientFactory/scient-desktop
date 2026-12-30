import { boundNames } from "./calls.ts";
import { type Shift, shiftRange } from "./formulas.ts";
import {
  asks,
  CannotMove,
  isEnd,
  type LineChange,
  type MovedFormula,
  spanOf,
  token,
  type Lines,
  type Span,
  withSpan,
} from "./lines.ts";
import { sheetPrefix } from "./pointing.ts";
import { type CellBox, type CellPoint, columnName, lastCol, lastRow, parseBox } from "./refs.ts";

/** Cells that were cut, and the first cell of where they go. */
export interface BlockMove {
  readonly kind: "move";
  readonly sheet: number;
  readonly box: CellBox;
  readonly to: { readonly sheet: number; readonly at: CellPoint };
}

/** A change that writes the file anew: cells go to other places, and all that points at them follows. */
export type FileChange = LineChange | BlockMove;
export const changesFile = (command: { readonly kind: string }): command is FileChange =>
  command.kind === "insert" || command.kind === "remove" || command.kind === "move";

interface Cells {
  readonly sheet: number;
  readonly box: CellBox;
}

/** The same, with what is needed to read formulas by it. */
export interface Block {
  readonly from: Cells;
  readonly to: Cells;
  readonly by: Shift;
  /** The names of the workbook's sheets. */
  readonly sheets: readonly string[];
  /** Names that mean something else on another sheet, in small letters. */
  readonly names: ReadonlySet<string>;
}

export const contains = (box: CellBox, inside: CellBox): boolean =>
  box.top <= inside.top &&
  box.left <= inside.left &&
  box.bottom >= inside.bottom &&
  box.right >= inside.right;
export const touches = (a: CellBox, b: CellBox): boolean =>
  a.top <= b.bottom && b.top <= a.bottom && a.left <= b.right && b.left <= a.right;
export const shifted = (box: CellBox, { rows, columns }: Shift): CellBox => ({
  top: box.top + rows,
  left: box.left + columns,
  bottom: box.bottom + rows,
  right: box.right + columns,
});

/** Whether a range has other cells in it than before, wherever they are now. */
function changes({ from, to }: Block, sheet: number, box: CellBox): boolean {
  if (sheet === from.sheet && contains(from.box, box)) return false;
  return (
    (sheet === from.sheet && touches(from.box, box)) || (sheet === to.sheet && touches(to.box, box))
  );
}

/** Which cells a reference is about from now on. Nothing when others were put in their place. */
function followed(block: Block, sheet: number, box: CellBox): Cells | undefined {
  const { from, to, by } = block;
  if (sheet === from.sheet && contains(from.box, box))
    return { sheet: to.sheet, box: shifted(box, by) };
  let next = box;
  for (const [axis, across] of [
    ["row", "column"],
    ["column", "row"],
  ] as const) {
    // Only what takes a range in its whole breadth changes where it begins and ends.
    const covers = (cells: Cells) => {
      const [first, last] = spanOf(across, cells.box);
      const [start, end] = spanOf(across, box);
      return cells.sheet === sheet && first <= start && end <= last;
    };
    const aside = axis === "row" ? by.columns : by.rows;
    const taken = covers(from) && from.sheet === to.sheet && aside === 0;
    if (!taken && !covers(to)) continue;
    const span = spanOf(axis, next);
    // A whole column stays one, whatever is moved in it.
    if (span[0] === 0 && span[1] === (axis === "row" ? lastRow : lastCol)) continue;
    const after = movedEnds(
      span,
      taken ? spanOf(axis, from.box) : undefined,
      spanOf(axis, to.box),
      axis === "row" ? by.rows : by.columns,
    );
    if (!after) return undefined;
    next = withSpan(axis, next, after);
  }
  return { sheet, box: next };
}

/**
 * Where a range begins and ends once some of its lines were moved, or others put over them. These are Excel's rules:
 * an end that is moved takes the range along, unless it goes out at the other side, and one that is overwritten is lost.
 */
function movedEnds(
  [first, last]: Span,
  from: Span | undefined,
  to: Span,
  by: number,
): Span | undefined {
  const start = from !== undefined && from[0] <= first && first <= from[1];
  const end = from !== undefined && from[0] <= last && last <= from[1];
  if (start && from) {
    if (by < 0) return [first + by, last];
    if (to[0] > last) return [first, last];
    if (to[1] < last) return [first + by, last];
    const left = from[1] + 1;
    return [to[0] > left ? left : first + by, Math.max(last, to[1])];
  }
  if (end && from) {
    if (by > 0) return [first, last + by];
    if (to[1] < first) return [first, last];
    if (to[0] > first) return [first, last + by];
    const left = from[0] - 1;
    return [Math.min(first, to[0]), to[1] < left ? left : last + by];
  }
  if (to[0] <= first && last <= to[1]) return undefined;
  if (to[0] <= first && first <= to[1]) return [to[1] + 1, last];
  if (to[0] <= last && last <= to[1]) return [first, to[0] - 1];
  return [first, last];
}

/** Whose references these are. */
export interface BlockPlace {
  /** The sheet of the formula, which a reference without a sheet's name is about. */
  readonly sheet: number | undefined;
  /** It is in one of the cells that move. */
  readonly moves?: boolean;
  /** Its table moves with it, so that its row is still one of the table's. */
  readonly tabled?: boolean;
  /** It is the text of a defined name: only cells written with a $ are always the same ones. */
  readonly defined?: boolean;
  /** It is written for the first of several cells, and the last of them is that far away. */
  readonly over?: Shift;
}

/** The formula as Excel writes it after the move. */
export function blockFormula(formula: string, block: Block, place: BlockPlace): MovedFormula {
  const { from, to, sheets } = block;
  const { sheet: here, moves = false, over } = place;
  const after = moves ? to.sheet : here;
  let [other, names, asking] = [false, false, false];
  const bound = boundNames(formula);
  const text = formula.replace(token, (all: string, ...rest: unknown[]) => {
    const groups = rest.at(-1) as Partial<Record<string, string>>;
    const { named, quoted, bare, there, here: plain, brackets, call, name } = groups;
    if (brackets !== undefined && moves && !place.tabled) {
      const away = after !== here || block.by.rows !== 0;
      // Without a table's name it is about the one the cell is in, which it may leave.
      const own = !/[\p{L}\p{N}_.\\]$/u.test(formula.slice(0, Number(rest.at(-3))));
      if (own || (away && /^\[@|#This Row/i.test(brackets)))
        throw new CannotMove("tableRow", formula);
    }
    const prefix = quoted?.replaceAll("''", "'") ?? bare;
    // Another workbook's.
    if (prefix?.startsWith("[")) return all;
    const range = prefix?.includes(":") ? undefined : (there ?? plain);
    const box = range === undefined ? undefined : parseBox(range);
    if (range === undefined || !box) {
      // P0 and XFE1 look like cells, but are names.
      const word = name ?? plain;
      if (named !== undefined) names = true;
      else if (call !== undefined) {
        const kind = asks(call);
        other ||= kind === "computed";
        asking ||= kind === "placed" || /^(?:_xlfn\.)?SHEET$/i.test(call);
        names ||= kind === "sized";
      } else if (word !== undefined && !/^(?:TRUE|FALSE)$/i.test(word)) {
        const known = word.toLowerCase();
        if (bound.has(known.replace(/^_xlpm\./, ""))) return all;
        if (after !== here && block.names.has(known)) throw new CannotMove("name", formula);
        names = true;
      }
      return all;
    }
    const sheet =
      prefix === undefined
        ? here
        : sheets.findIndex((one) => one.toLowerCase() === prefix.toLowerCase());
    if (sheet === undefined || sheet < 0) return all;
    other ||= changes(block, sheet, box);
    // It may take the one cell of the range that is beside it.
    asking ||= range.includes(":");
    const written = (next: Cells | undefined): string => {
      if (!next) return `${named ?? ""}#REF!`;
      const cells = renamed(range, box, next.box);
      if (next.sheet === (named === undefined ? after : sheet)) return (named ?? "") + cells;
      return sheetPrefix(sheets[next.sheet] ?? "") + cells;
    };
    const fixed = range.split(":").every((one) => /^(?:\$[A-Z]+)?(?:\$\d+)?$/i.test(one));
    if (place.defined && !fixed) return all;
    if (over) {
      const every = reach(range, box, over);
      if (sheet === from.sheet && contains(from.box, every))
        return written(followed(block, sheet, box));
      if (fixed) return written(followed(block, sheet, box) ?? { sheet, box });
      if (moves && sheet === from.sheet && touches(from.box, every)) throw new CannotMove("rule");
      return written({ sheet, box });
    }
    const next = followed(block, sheet, box);
    if (isEnd(formula, Number(rest.at(-3)), all.length)) {
      other = true;
      // The two ends have to stay on one sheet.
      if (after !== here || (next && next.sheet !== sheet)) throw new CannotMove("range", formula);
    }
    return written(next);
  });
  return { text, other: other || (asking && (moves || names || text !== formula)), names };
}

/** All cells that a rule's reference is about, seen from the first to the last of the rule's cells. */
function reach(range: string, box: CellBox, over: Shift): CellBox {
  const last = parseBox(shiftRange(range, over)) ?? box;
  // Going on at the other end of the sheet, it can be anywhere.
  const across = last.left < box.left || last.right < box.right;
  const down = last.top < box.top || last.bottom < box.bottom;
  return {
    top: down ? 0 : box.top,
    left: across ? 0 : box.left,
    bottom: down ? lastRow : last.bottom,
    right: across ? lastCol : last.right,
  };
}

/** The range with its $ and the order of its ends, for other cells. */
function renamed(range: string, was: CellBox, now: CellBox): string {
  return range
    .split(":")
    .map((one) =>
      one.replace(
        /^(\$?)([A-Z]*)(\$?)(\d*)$/i,
        (_, a: string, column: string, b: string, row: string) => {
          const line = (axis: Lines["axis"], at: number) => {
            const [first, last] = [spanOf(axis, was), spanOf(axis, now)];
            return at === first[0] ? last[0] : last[1];
          };
          const col = column === "" ? 0 : (parseBox(`${column}:${column}`)?.left ?? 0);
          const nextColumn = column === "" ? "" : columnName(line("column", col));
          const nextRow = row === "" ? "" : String(line("row", Number(row) - 1) + 1);
          return a + nextColumn + b + nextRow;
        },
      ),
    )
    .join(":");
}
