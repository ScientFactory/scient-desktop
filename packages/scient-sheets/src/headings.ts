import { anchorOf, type MergedNames, sameName } from "./merged.ts";
import type { CellBox, CellPoint } from "./refs.ts";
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

interface Head {
  readonly at: CellPoint;
  readonly from: number;
}

interface TableColumn {
  readonly first: number;
  last: number;
  /** The first row that says something here, be it in a cell merged over this column. */
  top: number;
  words: number | undefined;
  /** The first changed cell that heads what is below, by the row from which it does. */
  heads?: Head;
  /** The first merged one that heads this column. It is known to, even from above the table. */
  spanned?: Head;
  /** The first changed cell with words, which head any number below them. */
  changedWords?: CellPoint;
}

/**
 * Which changed cells of a sheet head others. No row of a workbook says that it is one of headings, so what counts is
 * where a cell stands in its table: on top of it or of its column, in a row with words that stand over numbers, or in
 * the same style as the top. Any words over a number head it, and so do those in a cell merged over its column. Tables
 * above that are complete themselves are left out.
 */
export class Headings {
  private readonly runs = new Map<number, readonly Run[]>();
  private readonly filled = new Map<number, number[]>();
  private readonly numbers = new Map<number, number[]>();

  /** The cells merged over several columns, by their first one, and where they stand over each edited column. */
  private readonly wide = new Map<string, CellBox[]>();
  private readonly covers = new Map<number, CellBox[]>();
  private readonly changed = new Set<string>();
  /** The rows that are not empty, and the changed titles of each table: words alone at its left, above all the rest. */
  private readonly places: readonly number[];
  private readonly titled = new Map<Table, CellPoint[]>();
  private readonly old: SheetContents;
  private readonly next: SheetContents;

  constructor(
    old: SheetContents,
    next: SheetContents,
    edits: readonly Placed[],
    names: MergedNames,
    /** The style of cells in the old version, as something to compare. */
    looks: (cells: readonly CellPoint[]) => ReadonlyMap<string, string>,
  ) {
    this.old = old;
    this.next = next;
    const own = new Map<number, Map<number, boolean>>();
    for (const { at, number } of edits)
      own.set(at.row, (own.get(at.row) ?? new Map<number, boolean>()).set(at.col, number));
    const rows = new Set([...old.rows.keys(), ...next.rows.keys(), ...own.keys()]);
    const tall = this.tall(rows);
    for (const row of tall.keys()) rows.add(row);
    const changed: CellPoint[] = [];
    let above: { readonly row: number; readonly runs: readonly Run[] } | undefined;
    this.places = [...rows].toSorted((a, b) => a - b);
    for (const row of this.places) {
      const cells = [old.rows.get(row), next.rows.get(row), own.get(row)];
      const columns = [...new Set(cells.flatMap((line) => [...(line?.keys() ?? [])]))].toSorted(
        (a, b) => a - b,
      );
      const all = new Set([...columns, ...(tall.get(row) ?? [])]);
      const taken = [...all].toSorted((a, b) => a - b);
      const runs = this.joined(row, taken, above?.row === row - 1 ? above.runs : []);
      this.runs.set(row, runs);
      above = { row, runs };
      for (const col of columns) {
        const at = { row, col };
        push(this.filled, col, row);
        if (own.get(row)?.get(col) || this.is(at, "number")) push(this.numbers, col, row);
        if (!sameName(old, next, at)) changed.push(at);
      }
    }
    for (const [row, runs] of this.runs)
      for (const run of runs)
        for (let col = run.left; col <= run.right; col++) {
          const table = tableOf(run);
          const at = { row, col };
          const column = columnOf(table, col, row);
          column.last = row;
          if (this.is(at, "words")) column.words ??= row;
          if (this.is(at, "number") && (column.words ?? row) < row) table.complete = true;
        }
    for (const at of changed) this.changed.add(pointKey(at));
    const edited = new Set(edits.map(({ at }) => at.col));
    this.span(edited);
    this.mark(changed);
    this.markSpanned(names, edited);
    this.markStyled(changed, edited, looks);
  }

  /** The changed cell that heads this one, if any. */
  changedOver({ at: { row, col }, number }: Placed): CellPoint | undefined {
    const own = this.table({ row, col });
    let table = own;
    let named = false;
    while (table) {
      const column = table.columns.get(col);
      if (!column) return undefined;
      const { heads, spanned, changedWords } = column;
      if (!named) {
        if (heads && heads.from <= row) return heads.at;
        if (number && changedWords && changedWords.row < row) return changedWords;
      }
      if (spanned && spanned.from <= row && !this.alike(spanned.at, { row, col }))
        return spanned.at;
      const nearest = this.nearest(col, column.top);
      const over = nearest && this.table(nearest);
      if (!named && (column.words ?? row) < row) {
        named = true;
        // Headings can stand apart from their numbers, but not above a whole other table.
        if (nearest && !over?.complete && this.changed.has(pointKey(nearest))) return nearest;
      }
      if (named ? over?.complete : table !== own && table.complete) return undefined;
      table = over;
    }
    return undefined;
  }

  /**
   * The changed titles over these cells. Nothing in a file tells which columns a title that is not merged is about, so
   * it stands in no edit's way.
   */
  titles(cells: readonly CellPoint[]): readonly CellPoint[] {
    const over = new Set<Table>();
    if (this.titled.size === 0) return [];
    for (const at of cells) {
      let table = this.table(at);
      while (table && !over.has(table)) {
        over.add(table);
        // A title can stand apart from its table, with nothing else in its row.
        const [run, ...others] = this.runs.get(lastBefore(this.places, table.top) ?? -1) ?? [];
        const above = run && others.length === 0 ? tableOf(run) : undefined;
        table = above && this.start(above) === Infinity ? above : undefined;
      }
    }
    return [...over].flatMap((table) => this.titled.get(table) ?? []);
  }

  private readonly starts = new Map<Table, number>();
  /** The first row of a table with more than its first column. */
  private start(table: Table): number {
    let start = this.starts.get(table);
    if (start === undefined) {
      start = Infinity;
      for (const [col, { first }] of table.columns)
        if (col !== table.left && this.at(table, first, col)) start = Math.min(start, first);
      this.starts.set(table, start);
    }
    return start;
  }

  /** The cell that says something closest above a place in a column, which may be one merged over it. */
  private nearest(col: number, row: number): CellPoint | undefined {
    const place = lastBefore(this.filled.get(col), row) ?? -1;
    const above = (this.covers.get(col) ?? []).filter(({ top }) => top < row);
    const box = above.toSorted((a, b) => b.top - a.top)[0];
    if (box && box.top > place) return anchorOf(box);
    return place < 0 ? undefined : { row: place, col };
  }

  /** Whether two cells are merged over the same columns, as those that hold the values of a form are. */
  private alike(a: CellPoint, b: CellPoint): boolean {
    const [one, two] = [a, b].map((at) => this.wide.get(pointKey(at)) ?? []);
    return (
      a.col === b.col && !!one?.some(({ right }) => two?.some((other) => other.right === right))
    );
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

  /** The first column of each cell merged over several rows, by those rows. They hold a table together. */
  private tall(rows: ReadonlySet<number>): ReadonlyMap<number, ReadonlySet<number>> {
    const last = [...rows].reduce((most, row) => Math.max(most, row), 0);
    const tall = new Map<number, Set<number>>();
    for (const { rows: filled, merges } of [this.old, this.next])
      for (const { top, left, bottom } of merges)
        if (filled.get(top)?.has(left))
          for (let row = top + 1; row <= Math.min(bottom, last); row++)
            tall.set(row, (tall.get(row) ?? new Set()).add(left));
    return tall;
  }

  /** Tells the columns under cells merged over several what stands over them. */
  private span(edited: ReadonlySet<number>) {
    for (const { merges } of [this.old, this.next])
      for (const box of merges) {
        const at = anchorOf(box);
        const table = this.table(at);
        if (box.left === box.right || !table) continue;
        push(this.wide, pointKey(at), box);
        const over = (col: number) => col >= box.left && col <= box.right;
        const under = [...edited].filter(over);
        // Alone in its row, it is about all of these columns and names none, as with a part of a longer table.
        const names =
          (under.length > 0 || !table.complete) &&
          this.is(at, "words") &&
          [...table.columns.keys()].some((col) => !over(col) && this.at(table, box.top, col));
        if (names && !table.complete)
          table.complete = [...this.numbers].some(([col, rows]) => {
            const row = over(col) ? firstAfter(rows, box.bottom) : undefined;
            return row !== undefined && this.table({ row, col }) === table;
          });
        for (const col of under) {
          const column = columnOf(table, col, box.top);
          column.top = Math.min(column.top, box.top);
          if (names) column.words = Math.min(column.words ?? Infinity, box.top);
          push(this.covers, col, box);
        }
      }
  }

  private mark(changed: readonly CellPoint[]) {
    for (const at of changed) {
      const table = this.table(at);
      const column = table?.columns.get(at.col);
      if (!table || !column) continue;
      const words = this.is(at, "words");
      if (words) column.changedWords ??= at;
      const merged = this.wide.has(pointKey(at));
      if (words && !merged && at.col === table.left && at.row < this.start(table))
        push(this.titled, table, at);
      const from = this.from(table, column, at);
      head(column, at, from);
      if (!words || from === Infinity || merged) continue;
      // Without being merged, words over several columns stand in the first. A title is alone in its row at the left.
      const beside = [...table.columns.keys()].filter((col) => this.at(table, at.row, col));
      if (beside.length === 1 && at.col === table.left) continue;
      const end = Math.min(...beside.filter((col) => col > at.col));
      for (const [col, spanned] of table.columns)
        if (col > at.col && col < end) head(spanned, at, from);
    }
  }

  /** Cells merged over several columns say which these are. Words in them head all that is below. */
  private markSpanned(names: MergedNames, edited: ReadonlySet<number>) {
    for (const box of names.changed) {
      const at = anchorOf(box);
      const table = this.table(at);
      const first = table?.columns.get(at.col);
      if (box.left === box.right || !table || !first) continue;
      const from = Math.max(box.bottom + 1, this.is(at, "words") ? 0 : this.from(table, first, at));
      for (const col of edited) {
        const column = col >= box.left && col <= box.right ? table.columns.get(col) : undefined;
        if (!column || from >= (column.spanned?.from ?? Infinity)) continue;
        if (!names.same(box.top, col)) column.spanned = { at, from };
      }
    }
  }

  /** The row from which on a cell heads its column. */
  private from(table: Table, column: TableColumn, at: CellPoint): number {
    return at.row === table.top || at.row === column.first || this.onTop(table, at)
      ? at.row + 1
      : this.headsFrom(table, at.row);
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
    const rows = this.filled.get(col) ?? [];
    return rows[indexFrom(rows, row)] === row && this.table({ row, col }) === table;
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

function columnOf(table: Table, col: number, row: number): TableColumn {
  const column = table.columns.get(col) ?? { first: row, last: row, top: row, words: undefined };
  table.columns.set(col, column);
  return column;
}

function head(column: TableColumn, at: CellPoint, from: number) {
  if (from < (column.heads?.from ?? Infinity)) column.heads = { at, from };
}

function tableOf(run: Run): Table {
  while (run.table.into) run.table = run.table.into;
  return run.table;
}

function push<K, V>(lists: Map<K, V[]>, key: K, value: V) {
  const known = lists.get(key);
  if (known) known.push(value);
  else lists.set(key, [value]);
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
export const lastBefore = (places: readonly number[] = [], place: number) =>
  places[indexFrom(places, place) - 1];
const firstAfter = (places: readonly number[] = [], place: number) =>
  places[indexFrom(places, place + 1)];
