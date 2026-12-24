import type { CellPoint } from "./refs.ts";
import { pointKey } from "./results.ts";
import type { SheetContents } from "./session.ts";

/** What stands for a number that is not there, or not known exactly. */
const missing =
  /^text\s+(?:n\/?a|n\.\s?[ad]\.?|nan|nd|null|none|missing|[-–—.?*]+|[<>≤≥~]=?\s*[\d.,]+)\s*$/i;
type Kind = "words" | "number" | "missing";

function kindOf(contents: SheetContents, at: CellPoint): Kind | undefined {
  let content = contents.rows.get(at.row)?.get(at.col);
  if (content?.startsWith("=")) content = contents.results.get(pointKey(at)) ?? "";
  if (content === undefined) return undefined;
  if (missing.test(content)) return "missing";
  return content.startsWith("text ") ? "words" : "number";
}

/** A formula can name something too, by looking the name up. One that calculates may come to something new. */
export function sameName(old: SheetContents, next: SheetContents, at: CellPoint): boolean {
  const content = old.rows.get(at.row)?.get(at.col);
  if (content !== next.rows.get(at.row)?.get(at.col)) return false;
  if (!content?.startsWith("=")) return true;
  const [was = "", is = ""] = [old, next].map(({ results }) => results.get(pointKey(at)));
  const looks =
    /^=\s*(?:(?:'(?:[^']|'')+'|[\p{L}\p{N}_.]+)!)?\$?[A-Z]{1,3}\$?\d+\s*$/iu.test(content) ||
    /\b(?:[VHX]?LOOKUP|INDEX|OFFSET|INDIRECT|CHOOSE)\s*\(/i.test(content);
  return was === is || !(looks || was.startsWith("text ") || is.startsWith("text "));
}

/** An edited cell, and whether it holds or held a number. */
export interface Placed {
  readonly at: CellPoint;
  readonly number: boolean;
}

/** Cells of one row side by side. Runs that touch, corners included, are one table. */
interface Run {
  readonly left: number;
  readonly right: number;
  table: Table;
}

interface Table {
  /** The table this one turned out to be part of. */
  into: Table | undefined;
  top: number;
  left: number;
  /** Whether it has headings and numbers of its own. */
  complete: boolean;
  readonly columns: Map<number, TableColumn>;
}

interface TableColumn {
  readonly first: number;
  last: number;
  words: number | undefined;
  /** The first changed cell that heads what is below, by the row from which it does. */
  heads?: { readonly at: CellPoint; readonly from: number };
  /** The first changed cell with words, which head any number below them. */
  changedWords?: CellPoint;
}

/**
 * Which changed cells of a sheet head others. No row of a workbook says that it is one of headings, so what counts is
 * where a cell stands in its table: on top of it or of its column, in a row with words that stand over numbers, or in
 * the same style as the top. Any words over a number head it. Tables above that are complete themselves are left out.
 */
export class Headings {
  private readonly runs = new Map<number, readonly Run[]>();
  private readonly filled = new Map<number, number[]>();
  private readonly numbers = new Map<number, number[]>();

  private readonly changed = new Set<string>();
  private readonly old: SheetContents;
  private readonly next: SheetContents;

  constructor(
    old: SheetContents,
    next: SheetContents,
    edits: readonly Placed[],
    /** The style of cells in the old version, as something to compare. */
    looks: (cells: readonly CellPoint[]) => ReadonlyMap<string, string>,
  ) {
    this.old = old;
    this.next = next;
    const own = new Map<number, Map<number, boolean>>();
    for (const { at, number } of edits)
      own.set(at.row, (own.get(at.row) ?? new Map<number, boolean>()).set(at.col, number));
    const rows = new Set([...old.rows.keys(), ...next.rows.keys(), ...own.keys()]);
    const changed: CellPoint[] = [];
    let above: { readonly row: number; readonly runs: readonly Run[] } | undefined;
    for (const row of [...rows].toSorted((a, b) => a - b)) {
      const cells = [old.rows.get(row), next.rows.get(row), own.get(row)];
      const columns = [...new Set(cells.flatMap((line) => [...(line?.keys() ?? [])]))].toSorted(
        (a, b) => a - b,
      );
      const runs = this.joined(row, columns, above?.row === row - 1 ? above.runs : []);
      this.runs.set(row, runs);
      above = { row, runs };
      for (const col of columns) {
        const at = { row, col };
        add(this.filled, col, row);
        if (own.get(row)?.get(col) || this.is(at, "number")) add(this.numbers, col, row);
        if (!sameName(old, next, at)) changed.push(at);
      }
    }
    for (const [row, runs] of this.runs)
      for (const run of runs)
        for (let col = run.left; col <= run.right; col++) {
          const table = tableOf(run);
          const at = { row, col };
          const column = table.columns.get(col) ?? { first: row, last: row, words: undefined };
          table.columns.set(col, column);
          column.last = row;
          if (this.is(at, "words")) column.words ??= row;
          if (this.is(at, "number") && (column.words ?? row) < row) table.complete = true;
        }
    for (const at of changed) this.changed.add(pointKey(at));
    this.mark(changed);
    this.markStyled(changed, new Set(edits.map(({ at }) => at.col)), looks);
  }

  /** The changed cell that heads this one, if any. */
  changedOver({ at: { row, col }, number }: Placed): CellPoint | undefined {
    const own = this.table({ row, col });
    let table = own;
    let named = false;
    while (table) {
      const column = table.columns.get(col);
      if (!column) return undefined;
      if (column.heads && column.heads.from <= row) return column.heads.at;
      if (number && column.changedWords && column.changedWords.row < row)
        return column.changedWords;
      named ||= (column.words ?? row) < row;
      const place = lastBefore(this.filled.get(col), column.first);
      if (place === undefined) return undefined;
      const nearest = { row: place, col };
      const over = this.table(nearest);
      // Headings can stand apart from their numbers, but not above a whole other table.
      if (named)
        return !over?.complete && this.changed.has(pointKey(nearest)) ? nearest : undefined;
      if (table !== own && table.complete) return undefined;
      table = over;
    }
    return undefined;
  }

  /** The nearest cell above in the same table. */
  above({ row, col }: CellPoint): CellPoint | undefined {
    const place = lastBefore(this.filled.get(col), row);
    if (place === undefined) return undefined;
    const at = { row: place, col };
    return this.runs.get(row)?.some((run) => tableOf(run) === this.table(at)) ? at : undefined;
  }

  /** The first column of the table a cell is in. */
  left(at: CellPoint): number {
    return this.table(at)?.left ?? at.col;
  }

  private is(at: CellPoint, kind: Kind): boolean {
    return kindOf(this.old, at) === kind || kindOf(this.next, at) === kind;
  }

  private table({ row, col }: CellPoint): Table | undefined {
    const run = this.runs.get(row)?.find(({ left, right }) => col >= left && col <= right);
    return run && tableOf(run);
  }

  private joined(row: number, columns: readonly number[], above: readonly Run[]): readonly Run[] {
    const runs: Run[] = [];
    for (let index = 0; index < columns.length; index++) {
      const left = columns[index] ?? 0;
      while (columns[index + 1] === (columns[index] ?? 0) + 1) index++;
      const right = columns[index] ?? left;
      const table = { into: undefined, top: row, left, complete: false, columns: new Map() };
      const run: Run = { left, right, table };
      for (const other of above)
        if (other.left <= right + 1 && other.right >= left - 1) {
          const [into, from] = [tableOf(other), tableOf(run)];
          if (into === from) continue;
          into.top = Math.min(into.top, from.top);
          into.left = Math.min(into.left, from.left);
          from.into = into;
        }
      runs.push(run);
    }
    return runs;
  }

  private mark(changed: readonly CellPoint[]) {
    for (const at of changed) {
      const table = this.table(at);
      const column = table?.columns.get(at.col);
      if (!table || !column) continue;
      const words = this.is(at, "words");
      if (words) column.changedWords ??= at;
      const from =
        at.row === table.top || at.row === column.first || this.onTop(table, at)
          ? at.row + 1
          : this.headsFrom(table, at.row);
      head(column, at, from);
      if (!words || from === Infinity) continue;
      // Words over several columns stand in the first. A title is alone in its row and heads no column.
      const beside = [...table.columns.keys()].filter((col) => this.at(table, at.row, col));
      if (beside.length === 1 && at.col === table.left) continue;
      const end = Math.min(...beside.filter((col) => col > at.col));
      for (const [col, spanned] of table.columns)
        if (col > at.col && col < end) head(spanned, at, from);
    }
  }

  /** The row from which on the words of a row stand over numbers. */
  private headsFrom(table: Table, row: number): number {
    let from = Infinity;
    for (const col of table.columns.keys())
      if (this.at(table, row, col) && this.is({ row, col }, "words"))
        from = Math.min(from, firstAfter(this.numbers.get(col), row) ?? Infinity);
    return from;
  }

  private at(table: Table, row: number, col: number): boolean {
    return this.table({ row, col }) === table;
  }

  private readonly ends = new Map<Table, number>();
  /**
   * Whether a row is one of the first ones that head the rest: right over numbers, or with nothing where the rows below
   * have their name, as with years or doses in a second row.
   */
  private onTop(table: Table, { row }: CellPoint): boolean {
    let end = this.ends.get(table);
    if (end === undefined) {
      const last = table.columns.get(table.left)?.last ?? 0;
      const overNumbers = (place: number) =>
        [...table.columns.keys()].some((col) => {
          const below = firstAfter(this.filled.get(col), place);
          return (
            below !== undefined &&
            below === firstAfter(this.numbers.get(col), place) &&
            this.at(table, place, col) &&
            this.is({ row: place, col }, "words")
          );
        });
      end = table.top + 1;
      while (end < last && (!this.at(table, end, table.left) || overNumbers(end))) end++;
      this.ends.set(table, end);
    }
    return row < end;
  }

  /** Cells on from the top in its style head the rest, unless most of the column looks like that. */
  private markStyled(
    changed: readonly CellPoint[],
    edited: ReadonlySet<number>,
    looks: (cells: readonly CellPoint[]) => ReadonlyMap<string, string>,
  ) {
    const doubtful = new Map<TableColumn, CellPoint[]>();
    for (const at of changed) {
      const column = this.table(at)?.columns.get(at.col);
      if (!column || !edited.has(at.col) || (column.heads?.from ?? Infinity) <= at.row + 1)
        continue;
      const known = doubtful.get(column);
      if (known) known.push(at);
      else doubtful.set(column, [at]);
    }
    for (const [column, cells] of doubtful) {
      const col = cells[0]?.col ?? 0;
      const rows = this.filled.get(col) ?? [];
      const inside = rows.slice(indexFrom(rows, column.first), indexFrom(rows, column.last + 1));
      const all = looks(inside.map((row) => ({ row, col })));
      const top = all.get(pointKey({ row: column.first, col }));
      const styled = inside.map((row) => all.get(pointKey({ row, col })) === top);
      if (styled.filter(Boolean).length * 2 > inside.length) continue;
      const end = inside[styled.indexOf(false)] ?? 0;
      const at = cells.find(({ row }) => row < end);
      if (at) head(column, at, at.row + 1);
    }
  }
}

function head(column: TableColumn, at: CellPoint, from: number) {
  if (from < (column.heads?.from ?? Infinity)) column.heads = { at, from };
}

function tableOf(run: Run): Table {
  while (run.table.into) run.table = run.table.into;
  return run.table;
}

function add(lines: Map<number, number[]>, line: number, place: number) {
  const known = lines.get(line);
  if (known) known.push(place);
  else lines.set(line, [place]);
}

/** Where in ascending places the first one is that is not below `place`. */
function indexFrom(places: readonly number[], place: number): number {
  let [low, high] = [0, places.length];
  while (low < high) {
    const middle = (low + high) >> 1;
    if ((places[middle] ?? Infinity) < place) low = middle + 1;
    else high = middle;
  }
  return low;
}
const lastBefore = (places: readonly number[] = [], place: number) =>
  places[indexFrom(places, place) - 1];
const firstAfter = (places: readonly number[] = [], place: number) =>
  places[indexFrom(places, place + 1)];
