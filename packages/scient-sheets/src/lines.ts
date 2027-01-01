import { boundNames } from "./calls.ts";
import { type Shift, shiftRange } from "./formulas.ts";
import { type CellBox, columnName, lastCol, lastRow, parseBox } from "./refs.ts";

/** Rows or columns added or deleted. Counted from 0, and `at` is the first new or deleted one. */
export interface LineChange {
  readonly kind: "insert" | "remove";
  readonly sheet: number;
  readonly axis: "row" | "column";
  readonly at: number;
  readonly count: number;
}

export type Lines = Pick<LineChange, "kind" | "axis" | "at" | "count">;
export type Span = readonly [first: number, last: number];

/** Where a line that is not deleted goes. */
export const movedLine = ({ kind, at, count }: Lines, line: number): number =>
  line < at ? line : kind === "insert" ? line + count : line - count;

export const isDeleted = ({ kind, at, count }: Lines, line: number): boolean =>
  kind === "remove" && line >= at && line < at + count;

/** Where the lines of a range go, or nothing when all are deleted or pushed off the sheet. */
export function movedSpan(change: Lines, [first, last]: Span): Span | undefined {
  const { kind, at, count, axis } = change;
  const end = axis === "row" ? lastRow : lastCol;
  // A whole column stays one, whatever is added to it.
  if (first === 0 && last === end) return [first, last];
  if (kind === "insert") {
    const moved: Span = [
      first >= at ? first + count : first,
      Math.min(end, last >= at ? last + count : last),
    ];
    return moved[0] > end ? undefined : moved;
  }
  if (first >= at && last < at + count) return undefined;
  return [
    first < at ? first : Math.max(at, first - count),
    last < at ? last : last < at + count ? at - 1 : last - count,
  ];
}

export const spanOf = (axis: Lines["axis"], box: CellBox): Span =>
  axis === "row" ? [box.top, box.bottom] : [box.left, box.right];

export const withSpan = (axis: Lines["axis"], box: CellBox, [first, last]: Span): CellBox =>
  axis === "row" ? { ...box, top: first, bottom: last } : { ...box, left: first, right: last };

export function movedBox(change: Lines, box: CellBox): CellBox | undefined {
  const span = movedSpan(change, spanOf(change.axis, box));
  return span && withSpan(change.axis, box, span);
}

/** Whether the cells are the same ones as before, wherever they are now. */
export function staysWhole(change: Lines, box: CellBox): boolean {
  const before = spanOf(change.axis, box);
  const after = movedSpan(change, before);
  if (!after || after[1] - after[0] !== before[1] - before[0]) return false;
  // A whole column has other cells than before in its rows.
  return before[0] !== 0 || before[1] < (change.axis === "row" ? lastRow : lastCol);
}

const point = String.raw`\$?[A-Z]{1,3}\$?\d+`;
const range = `${point}:${point}|${point}|\\$?[A-Z]{1,3}:\\$?[A-Z]{1,3}|\\$?\\d+:\\$?\\d+`;
const after = String.raw`(?![\p{L}\p{N}_(.!\\[])`;
const word = String.raw`[\p{L}_\\][\p{L}\p{N}_.\\]*`;
const bareSheet = String.raw`(?:\[\d+\])?[\p{L}\p{N}_.]+`;
/** A text, a reference on a named sheet, a table's brackets, a reference on this sheet, a function or another name. */
export const token = new RegExp(
  String.raw`"(?:[^"]|"")*"|(?<named>(?:'(?<quoted>(?:[^']|'')+)'|(?<bare>${bareSheet}(?::[\p{L}\p{N}_.]+)?))!)(?:(?<there>${range})${after})?|(?<brackets>\[(?:[^[\]']|'.|\[(?:[^[\]']|'.)*\])*\])|(?<![\p{L}\p{N}_.$\\])(?<here>${range})${after}|(?<call>${word})\s*\(|#[A-Z/0]+[!?]|(?<name>${word})`,
  "giu",
);

/** Whose references these are. */
export interface FormulaPlace {
  /** The sheet the lines are added to or deleted from, as its tab says. */
  readonly sheet: string;
  /** The formula is on that sheet too, so a reference without a sheet's name is about it. */
  readonly own: boolean;
  /** It is the text of a defined name: only what has a $ stays with its cells. */
  readonly defined?: boolean;
}

export interface MovedFormula {
  readonly text: string;
  /** It may come to something else now: a range has other cells than before, or it asks where cells are. */
  readonly other: boolean;
  /** It has names or tables, or takes cells its text does not say. What they stand for has to be compared. */
  readonly names: boolean;
}

/** These tell where cells are, and those below take cells that the text does not name. */
const placed = /^(?:ROW|COLUMN|CELL)$/i;
const computed = /^(?:INDIRECT|OFFSET|FORMULATEXT)$/i;
const sized = /^(?:SUMIF|AVERAGEIF)$/i;
/** What a function needs besides the cells its arguments name: where they are, their size, or cells it works out. */
export function asks(call: string): "computed" | "placed" | "sized" | undefined {
  const known = call.replace(/^_xl(?:fn|ws|udf)\.(?:_xlws\.)?/i, "");
  if (computed.test(known)) return "computed";
  if (placed.test(known)) return "placed";
  return sized.test(known) ? "sized" : undefined;
}

/** What in a workbook keeps rows and columns from being added or deleted. */
export type Obstacle =
  | "arrayFormula"
  | "controls"
  | "end"
  | "filter"
  | "hidden"
  | "name"
  | "overlap"
  | "picture"
  | "pivotTable"
  | "link"
  | "merged"
  | "note"
  | "protected"
  | "queryTable"
  | "range"
  | "rule"
  | "scenarios"
  | "table"
  | "tableColumn"
  | "tableRow"
  | "tableRows"
  | "tracked"
  | "unknown"
  | "views"
  | "whatIf"
  | "xml";

// oxlint-disable-next-line effecttsgo/extends-native-error -- Plain validation, caught in one place with instanceof.
export class CannotMove extends Error {
  readonly obstacle: Obstacle;
  /** The cells it is about, or else what it is called in the file. */
  readonly detail: string;
  constructor(obstacle: Obstacle, detail = "") {
    super(`${obstacle} ${detail}`);
    this.obstacle = obstacle;
    this.detail = detail;
  }
}

export function movedFormula(formula: string, change: Lines, place: FormulaPlace): MovedFormula {
  let other = false;
  let names = false;
  let asking = false;
  const bound = boundNames(formula);
  const move = (text: string) => {
    const moved = movedRange(text, change, place.defined === true);
    if (moved !== text || !place.defined) other ||= !wholeAfter(text, change);
    return moved;
  };
  const text = formula.replace(token, (all: string, ...rest: unknown[]) => {
    const groups = rest.at(-1) as Partial<Record<string, string>>;
    const { named, quoted, bare, there, here, call, name } = groups;
    if (!/^["[]/.test(all)) other ||= isEnd(formula, Number(rest.at(-3)), all.length);
    if (named !== undefined) {
      const sheet = quoted?.replaceAll("''", "'") ?? bare ?? "";
      // Another workbook's.
      if (sheet.startsWith("[")) return all;
      if (sheet.includes(":")) {
        // Excel leaves the same cells of several sheets where they are.
        names = true;
        return all;
      }
      if (there === undefined) names = true;
      return there !== undefined && sheet.toLowerCase() === place.sheet.toLowerCase()
        ? named + move(there)
        : all;
    }
    if (here !== undefined) {
      names ||= parseBox(here) === undefined;
      return place.own ? move(here) : all;
    }
    if (call !== undefined) {
      const kind = asks(call);
      other ||= kind === "computed";
      asking ||= kind === "placed";
      names ||= kind === "sized";
    } else if (name !== undefined && !/^(?:TRUE|FALSE)$/i.test(name))
      names ||= !bound.has(name.toLowerCase().replace(/^_xlpm\./, ""));
    return all;
  });
  return { text, other: other || (asking && (place.own || names || text !== formula)), names };
}

/** Whether the colon beside it makes it one end of a range, whose other cells are not looked up here. */
export const isEnd = (formula: string, start: number, length: number): boolean =>
  formula.includes(":") &&
  (/:[\s(]*$/.test(formula.slice(0, start)) || /^[\s)]*:/.test(formula.slice(start + length)));

/** Whether what the formula of a name gives can change without its cells doing so. */
export const asksPlace = (formula: string): boolean =>
  [...formula.matchAll(token)].some(
    ({ 0: all, index, groups }) =>
      placed.test(groups?.call ?? "") || isEnd(formula, index, all.length),
  );

function wholeAfter(text: string, change: Lines): boolean {
  const box = parseBox(text);
  return box === undefined || staysWhole(change, box);
}

interface End {
  readonly column: string;
  readonly row: string;
  /** With their $. */
  readonly fixed: boolean;
  readonly line: number | undefined;
}

function ends(text: string, axis: Lines["axis"]): End[] {
  return text.split(":").map((one) => {
    const [, column = "", row = ""] = /^(\$?[A-Z]+)?(\$?\d+)?$/i.exec(one) ?? [];
    const part = axis === "row" ? row : column;
    const bare = part.replace("$", "");
    const line =
      part === ""
        ? undefined
        : axis === "row"
          ? Number(bare) - 1
          : (parseBox(`${bare}:${bare}`)?.left ?? 0);
    return { column, row, fixed: part.startsWith("$"), line };
  });
}

function movedRange(text: string, change: Lines, defined: boolean): string {
  // P0 and XFE1 look like cells, but are names.
  if (parseBox(text) === undefined) return text;
  const parts = ends(text, change.axis);
  const [first, last = first] = parts;
  // Whole rows have no column to move.
  if (first?.line === undefined || last?.line === undefined) return text;
  if (defined && !first.fixed && !last.fixed) return text;
  let lines: [number, number];
  if (defined && first.fixed !== last.fixed) {
    // The end without a $ stays, and the other goes with its cell.
    if (parts.some(({ fixed, line = 0 }) => fixed && isDeleted(change, line)))
      throw new CannotMove("name", text);
    const to = ({ fixed, line = 0 }: End) => (fixed ? movedLine(change, line) : line);
    lines = [to(first), to(last)];
  } else {
    const turned = first.line > last.line;
    const span = movedSpan(change, turned ? [last.line, first.line] : [first.line, last.line]);
    if (!span) return "#REF!";
    lines = turned ? [span[1], span[0]] : [span[0], span[1]];
  }
  return parts
    .map(({ column, row, fixed }, index) => {
      const line = lines[index] ?? 0;
      const mark = fixed ? "$" : "";
      return change.axis === "row"
        ? `${column}${mark}${line + 1}`
        : `${mark}${columnName(line)}${row}`;
    })
    .join(":");
}

/**
 * The formula's text with each cell without a $ told by how far it is from this line, so that two formulas that say
 * the same from their own places are equal. `offsets` are these distances.
 */
export function seenFrom(
  formula: string,
  line: number,
  axis: Lines["axis"],
): { readonly key: string; readonly offsets: readonly number[] } {
  const offsets: number[] = [];
  const key = formula.replace(token, (all: string, ...rest: unknown[]) => {
    const { named = "", there, here } = rest.at(-1) as Partial<Record<string, string>>;
    const text = there ?? here;
    if (text === undefined || parseBox(text) === undefined) return all;
    const seen = ends(text, axis).map((end) => {
      if (end.line === undefined || end.fixed) return `${end.column}${end.row}`;
      offsets.push(end.line - line);
      const size = (axis === "row" ? lastRow : lastCol) + 1;
      const away = (end.line - line + size) % size;
      return axis === "row" ? `${end.column}[${away}]` : `[${away}]${end.row}`;
    });
    return named + seen.join(":");
  });
  return { key, offsets };
}

/** A shared formula's text as it reads in another of its cells. */
export function shiftFormula(formula: string, moved: Shift): string {
  if (moved.rows === 0 && moved.columns === 0) return formula;
  return formula.replace(token, (all: string, ...rest: unknown[]) => {
    const { named = "", there, here } = rest.at(-1) as Partial<Record<string, string>>;
    const text = there ?? here;
    return text === undefined || parseBox(text) === undefined
      ? all
      : named + shiftRange(text, moved);
  });
}
