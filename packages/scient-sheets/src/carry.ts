import { general, type NumberFormat, sameFormat } from "./formats.ts";
import { formulaUses } from "./formulas.ts";
import { type CellPoint, cellName } from "./refs.ts";
import { replay, standing } from "./replay.ts";
import { pointKey } from "./results.ts";
import {
  type Captured,
  type CellState,
  type Look,
  type PutCell,
  type Refusal,
  sameContent,
  type SheetCommand,
  type SheetContents,
  type SheetSession,
} from "./session.ts";

export type Carried = {
  /** Typed when the workbook was left, and never taken by it. These are not edits, so they hold nothing up. */
  readonly refused: readonly Refusal[];
} & (
  | {
      readonly ok: true;
      /** What was carried out in the changed file. */
      readonly commands: readonly SheetCommand[];
      /** Cells changed in the file as well, which hold what was entered here now. */
      readonly clashes: readonly string[];
    }
  /** Nothing was written: these cells have no sure place in the changed file, or it does not take them. */
  | { readonly ok: false; readonly cells: readonly string[] }
);

interface Edit {
  readonly at: CellPoint;
  readonly was: CellState;
  readonly is: CellState;
  readonly look: Look | undefined;
}

/** One sheet of one of the workbooks. */
interface Place {
  readonly book: SheetSession;
  readonly sheet: number;
}

/**
 * Takes edits that are not in the file yet to a newer version of that file. Nothing is read again: each cell gets the
 * very value it had, and only where its sheet, row and column are still the same ones. If any cell has no such place,
 * none is written. `before` and `after` are fresh sessions of the version the edits were made on.
 */
export function carry(
  commands: readonly SheetCommand[],
  saved: number,
  books: {
    readonly before: SheetSession;
    readonly after: SheetSession;
    readonly now: SheetSession;
  },
): Carried {
  const { before, after, now } = books;
  replay(before, commands.slice(0, saved));
  const { refused } = replay(after, commands);
  // The same day is another number in a workbook that counts its days from 1904.
  if (before.date1904 !== now.date1904)
    return { ok: false, refused, cells: [before.sheets[0]?.name ?? ""] };

  const compare = new Comparison(before, now);
  const marks = columnsMarked(commands, saved);
  const lost: string[] = [];
  const clashes: string[] = [];
  const planned: { readonly from: number; readonly command: SheetCommand }[] = [];
  const sheets = new Set([...before.touched.keys(), ...after.touched.keys(), ...marks.keys()]);
  for (const from of sheets) {
    const title = before.sheets[from]?.name ?? "";
    const lose = (cells: readonly CellPoint[]) =>
      lost.push(...cells.map((at) => `${title}!${cellName(at)}`));
    const columns = marks.get(from) ?? new Set<number>();
    const { edits, stuck } = editsOf(before, after, from, columns);
    if (edits.length === 0 && stuck.length === 0 && columns.size === 0) continue;
    const headings = [...columns].map((col) => ({ row: 0, col }));
    const all = [...edits.map((edit) => edit.at), ...stuck, ...headings];
    const to = compare.sheet(from, edits);
    if (to === undefined || compare.moved(from, to)) {
      lose(all);
      continue;
    }
    const { misplaced, changed } = compare.places({ book: now, sheet: to }, from, edits);
    lose([
      ...stuck,
      ...misplaced,
      ...headings.filter(({ col }) => !compare.sameHeading(from, to, col)),
      ...edits.flatMap(({ at, is }) => (compare.formulaHolds(is, from, to) ? [] : [at])),
    ]);
    clashes.push(...changed.map((at) => `${now.sheets[to]?.name ?? ""}!${cellName(at)}`));
    const there = now.states(
      to,
      edits.map((edit) => edit.at),
    );
    const cells = edits.flatMap(({ at, is, look }): PutCell[] => {
      const has = there.get(cellName(at));
      if (has && sameContent(has.value, is.value) && sameLook(has.look, is.look, look)) return [];
      return [{ at, value: is.value, look }];
    });
    for (const col of columns)
      planned.push({ from, command: { kind: "markText", sheet: to, col } });
    if (cells.length > 0) planned.push({ from, command: { kind: "put", sheet: to, cells } });
  }
  if (lost.length > 0) return { ok: false, refused, cells: [...new Set(lost)] };

  const ran: SheetCommand[] = [];
  for (const { from, command } of planned) {
    const result = now.run(command);
    if (!result.ok) {
      for (const _ of ran) now.run({ kind: "undo" });
      const title = before.sheets[from]?.name ?? "";
      return { ok: false, refused, cells: result.refused.map((one) => `${title}!${one.cell}`) };
    }
    if (result.box) ran.push(command);
  }
  return { ok: true, refused, commands: ran, clashes };
}

/** The columns marked as text since the save, by sheet. */
function columnsMarked(
  commands: readonly SheetCommand[],
  saved: number,
): ReadonlyMap<number, ReadonlySet<number>> {
  const old = new Set(standing(commands.slice(0, saved)));
  const marks = new Map<number, Set<number>>();
  for (const command of standing(commands)) {
    if (command.kind !== "markText" || old.has(command)) continue;
    marks.set(command.sheet, (marks.get(command.sheet) ?? new Set()).add(command.col));
  }
  return marks;
}

/** The cells that are other than they were at the save, whichever commands made them so. */
function editsOf(
  before: SheetSession,
  after: SheetSession,
  sheet: number,
  marked: ReadonlySet<number>,
): { readonly edits: readonly Edit[]; readonly stuck: readonly CellPoint[] } {
  const cells = new Map(
    [before, after].flatMap((book) =>
      (book.touched.get(sheet) ?? []).map((at) => [cellName(at), at] as const),
    ),
  );
  const [old, next] = [before, after].map((book) => book.states(sheet, [...cells.values()]));
  const edits: Edit[] = [];
  const stuck: CellPoint[] = [];
  for (const [cell, at] of cells) {
    const [was, is] = [old?.get(cell), next?.get(cell)];
    if (!was || !is) continue;
    const look = lookSince(was.look, is.look);
    const same = sameContent(was.value, is.value);
    if (same && !look) continue;
    const origin = after.origin(sheet, at);
    if (origin === "entered") edits.push({ at, was, is, look });
    // The mark on its column gives it this look.
    else if (same && marked.has(at.col)) continue;
    // Taking back a mark or bringing back words in several fonts takes more than a value.
    else if (same || origin === "rich") stuck.push(at);
    else edits.push({ at, was, is, look });
  }
  return { edits, stuck };
}

const formatOf = (look: Captured) => (look.numberFormat as NumberFormat | null) ?? general;
const quoteOf = (look: Captured) => look.quotePrefix ?? false;
const restOf = (look: Captured) =>
  JSON.stringify({ ...look, numberFormat: null, quotePrefix: false });

function lookSince(was: Captured, is: Captured): Look | undefined {
  if (restOf(was) !== restOf(is)) return { whole: is };
  const [format, quote] = [formatOf(is), quoteOf(is)];
  return sameFormat(formatOf(was), format) && quoteOf(was) === quote
    ? undefined
    : { format, quote };
}

/** Whether two cells look the same, as far as an edit that brings `look` is about it. */
function sameLook(a: Captured, b: Captured, look: Look | undefined): boolean {
  return (
    sameFormat(formatOf(a), formatOf(b)) &&
    quoteOf(a) === quoteOf(b) &&
    (!look || !("whole" in look) || restOf(a) === restOf(b))
  );
}

/** Finds out which sheets, rows and columns of the changed file are still those of the version before. */
class Comparison {
  private readonly known = new Map<SheetSession, Map<number, SheetContents>>();
  private readonly shifts = new Map<string, boolean>();

  private readonly before: SheetSession;
  private readonly now: SheetSession;

  constructor(before: SheetSession, now: SheetSession) {
    this.before = before;
    this.now = now;
  }

  private contents({ book, sheet }: Place): SheetContents {
    const sheets = this.known.get(book) ?? new Map<number, SheetContents>();
    this.known.set(book, sheets);
    const found = sheets.get(sheet) ?? book.contents(sheet);
    sheets.set(sheet, found);
    return found;
  }

  private find(book: SheetSession, name: string): number | undefined {
    const at = book.sheets.findIndex((one) => one.name.toLowerCase() === name.toLowerCase());
    return at < 0 ? undefined : at;
  }

  /**
   * The same sheet in the changed file. Its name and its number both tell; when they tell of different sheets, only
   * the cells around the edits can, and only if they are not alike in both.
   */
  sheet(from: number, edits: readonly Edit[] | undefined): number | undefined {
    const sheet = this.before.sheets[from];
    if (!sheet) return undefined;
    const named = this.find(this.now, sheet.name);
    const at = this.now.sheets.findIndex((one) => one.id !== "" && one.id === sheet.id);
    const numbered = at < 0 ? undefined : at;
    if (numbered === undefined || named === numbered) return named;
    const other = this.find(this.before, this.now.sheets[numbered]?.name ?? "");
    // Another name, unless it is the name of a sheet that was there already.
    if (named === undefined) return other === undefined ? numbered : undefined;
    const alike = (place: Place) =>
      edits
        ? this.places(place, from, edits).misplaced.length === 0
        : this.identical({ book: this.before, sheet: from }, place);
    const doubtful =
      alike({ book: this.now, sheet: numbered }) ||
      (other !== undefined && alike({ book: this.before, sheet: other }));
    return !doubtful && alike({ book: this.now, sheet: named }) ? named : undefined;
  }

  private identical(a: Place, b: Place): boolean {
    const [one, two] = [this.contents(a).rows, this.contents(b).rows];
    return one.size === two.size && [...one].every(([row, cells]) => sameLine(cells, two.get(row)));
  }

  /** Whether rows or columns went to other places: something that left one of them turns up in another. */
  moved(from: number, to: number): boolean {
    const key = `${from} ${to}`;
    const known = this.shifts.get(key);
    if (known !== undefined) return known;
    const old = this.contents({ book: this.before, sheet: from });
    const next = this.contents({ book: this.now, sheet: to });
    const moved = shifted(old, next, "rows") || shifted(old, next, "columns");
    this.shifts.set(key, moved);
    return moved;
  }

  /** What stands over a column is what its values are about. */
  sameHeading(from: number, to: number, col: number, above = Infinity): boolean {
    const old = this.contents({ book: this.before, sheet: from });
    const next = this.contents({ book: this.now, sheet: to });
    return sameHeading(old, next, col, above);
  }

  /**
   * Holds every edited cell against a sheet that may be the same one. A cell is in its place when what stands over its
   * column is as it was, and so is the rest of its row. Nothing tells which cell of a row names it, so one that changed
   * is never outvoted by those that did not. `changed` are the cells in their place that hold something new.
   */
  places(
    place: Place,
    from: number,
    edits: readonly Edit[],
  ): { readonly misplaced: readonly CellPoint[]; readonly changed: readonly CellPoint[] } {
    const old = this.contents({ book: this.before, sheet: from });
    const next = this.contents(place);
    const mine = new Map<number, Set<number>>();
    for (const { at } of edits) mine.set(at.row, (mine.get(at.row) ?? new Set()).add(at.col));
    const rows = new Map([...mine].map(([row, own]) => [row, sameRow(old, next, row, own)]));
    const states = place.book.states(
      place.sheet,
      edits.map((edit) => edit.at),
    );
    const misplaced: CellPoint[] = [];
    const changed: CellPoint[] = [];
    for (const { at, was, look } of edits) {
      const row = rows.get(at.row);
      const has = states.get(cellName(at));
      const same = has && sameContent(has.value, was.value) && sameLook(has.look, was.look, look);
      const went = [old, next].some(({ columns }) => {
        const content = columns.get(at.col)?.get(at.row);
        return content !== undefined && wandered(old, next, at.col).has(content);
      });
      if (!row?.same || !sameHeading(old, next, at.col, at.row)) misplaced.push(at);
      // Another value may be this row's new one, or another row's.
      else if (!same && (!row.named || went)) misplaced.push(at);
      else if (!same) changed.push(at);
    }
    return { misplaced, changed };
  }

  /** Whether a formula still speaks of the same cells. */
  formulaHolds({ value }: CellState, from: number, to: number): boolean {
    if (value.kind !== "formula") return true;
    const code = value.formula.replace(/"(?:[^"]|"")*"/g, '""');
    // Other files, and a run of sheets, which depends on the order of the tabs.
    if (/\[\d+\]|:(?:'[^']*'|[\p{L}\p{N}_.]+)!/u.test(code)) return false;
    const names = new Set<string>();
    const uses = formulaUses(value.formula, undefined, (name) => {
      names.add(name);
      return undefined;
    });
    for (const name of names) {
      const known = [this.before.named(from, name), this.now.named(to, name)];
      if ((known[0] === undefined) !== (known[1] === undefined)) return false;
    }
    const others = new Set(uses.cells.flatMap(({ sheet }) => (sheet === undefined ? [] : [sheet])));
    for (const name of others) {
      const [source, target] = [this.find(this.before, name), this.find(this.now, name)];
      if (source === undefined && target === undefined) continue;
      if (source === undefined || target === undefined) return false;
      if (this.sheet(source, undefined) !== target || this.moved(source, target)) return false;
    }
    return true;
  }
}

type Line = ReadonlyMap<number, string>;

function sameLine(a: Line | undefined, b: Line | undefined, but?: ReadonlySet<number>): boolean {
  for (const [one, two] of [
    [a, b],
    [b, a],
  ])
    for (const [place, content] of one ?? [])
      if (!but?.has(place) && two?.get(place) !== content) return false;
  return true;
}

/**
 * Whether a row still is about the same thing, leaving out the cells edited here. All it held has to be there. A cell
 * that was empty may be filled in, as long as another one, like no other in its column, still names the row.
 */
function sameRow(
  old: SheetContents,
  next: SheetContents,
  row: number,
  own: ReadonlySet<number>,
): { readonly same: boolean; readonly named: boolean } {
  const [was, is] = [old, next].map(({ rows }) =>
    [...(rows.get(row) ?? [])].filter(([col]) => !own.has(col)),
  ) as [[number, string][], [number, string][]];
  const named = was.some(
    ([col, content]) =>
      !content.startsWith("=") &&
      onlyOne(old.columns.get(col), content) &&
      onlyOne(next.columns.get(col), content),
  );
  const kept = was.every(
    ([col, content]) =>
      next.rows.get(row)?.get(col) === content && sameName(old, next, { row, col }, content),
  );
  const added = is.filter(([col]) => old.rows.get(row)?.get(col) === undefined);
  const filled = added.every(([col, content]) => named && !wandered(old, next, col).has(content));
  return { same: kept && filled && sameGroup(old, next, row, own), named };
}

/** A formula can name a row too, by looking the name up elsewhere. One that calculates may come to something new. */
function sameName(old: SheetContents, next: SheetContents, at: CellPoint, content: string) {
  if (!content.startsWith("=")) return true;
  const [was = "", is = ""] = [old, next].map(({ results }) => results.get(pointKey(at)));
  const looks =
    /^=\s*(?:(?:'(?:[^']|'')+'|[\p{L}\p{N}_.]+)!)?\$?[A-Z]{1,3}\$?\d+\s*$/iu.test(content) ||
    /\b(?:[VHX]?LOOKUP|INDEX|OFFSET|INDIRECT|CHOOSE)\s*\(/i.test(content);
  return was === is || !(looks || was.startsWith("text ") || is.startsWith("text "));
}

/** A name can stand once above the rows it is for. Where a row is empty to the left of an edit, that one counts. */
function sameGroup(
  old: SheetContents,
  next: SheetContents,
  row: number,
  own: ReadonlySet<number>,
): boolean {
  const right = Math.max(...own);
  for (const [col, line] of old.columns) {
    if (col >= right || own.has(col) || line.has(row)) continue;
    const [was, is] = [line, next.columns.get(col)].map((one) => lastAbove(one, row));
    if (was?.[0] !== is?.[0] || was?.[1] !== is?.[1]) return false;
    if (was && !sameName(old, next, { row: was[0], col }, was[1])) return false;
  }
  return true;
}

const placesOf = new WeakMap<Line, readonly number[]>();

function lastAbove(line: Line | undefined, row: number): readonly [number, string] | undefined {
  if (!line) return undefined;
  let places = placesOf.get(line);
  if (!places) placesOf.set(line, (places = [...line.keys()]));
  let [low, high] = [0, places.length];
  while (low < high) {
    const middle = (low + high) >> 1;
    if ((places[middle] ?? Infinity) < row) low = middle + 1;
    else high = middle;
  }
  const place = places[low - 1];
  return place === undefined ? undefined : [place, line.get(place) ?? ""];
}

/** Rows of headings go on until the first number. Further down than this, they are data. */
const mostHeadings = 5;

function sameHeading(old: SheetContents, next: SheetContents, col: number, above: number) {
  const numbered = [...old.rows].find(([, line]) =>
    [...line.values()].some((content) => content.startsWith("number ")),
  );
  const depth = numbered && numbered[0] <= mostHeadings ? numbered[0] : 0;
  const [was, is] = [old, next].map(({ columns }) => {
    const over: (readonly [number, string])[] = [];
    for (const one of columns.get(col) ?? []) {
      if (one[0] >= above || (over.length > 0 && one[0] >= depth)) break;
      over.push(one);
    }
    return over;
  }) as [(readonly [number, string])[], (readonly [number, string])[]];
  return (
    was.length === is.length &&
    was.every(
      ([row, content], index) =>
        is[index]?.[0] === row &&
        is[index]?.[1] === content &&
        old.results.get(pointKey({ row, col })) === next.results.get(pointKey({ row, col })),
    )
  );
}

const counts = new WeakMap<Line, ReadonlyMap<string, number>>();

/** Whether this content is in the row or column once. */
function onlyOne(line: Line | undefined, content: string): boolean {
  if (!line) return false;
  let known = counts.get(line);
  if (!known) {
    const counted = new Map<string, number>();
    for (const one of line.values()) counted.set(one, (counted.get(one) ?? 0) + 1);
    counts.set(line, (known = counted));
  }
  return known.get(content) === 1;
}

const wanderers = new WeakMap<SheetContents, Map<number, ReadonlySet<string>>>();

/** What is gone from one place in a column and new in another: a sign that its cells were sorted. */
function wandered(old: SheetContents, next: SheetContents, col: number): ReadonlySet<string> {
  const known = wanderers.get(next) ?? new Map<number, ReadonlySet<string>>();
  wanderers.set(next, known);
  let found = known.get(col);
  if (!found) {
    const [was, is] = [old.columns.get(col), next.columns.get(col)];
    const gone = (a: Line | undefined, b: Line | undefined) =>
      new Set(
        [...(a ?? [])].flatMap(([place, content]) =>
          content.startsWith("=") || b?.get(place) === content ? [] : [content],
        ),
      );
    const left = gone(was, is);
    known.set(col, (found = new Set([...gone(is, was)].filter((content) => left.has(content)))));
  }
  return found;
}

/** Whether whole lines went to other places, or cells within the lines across them, as when some columns are sorted. */
function shifted(old: SheetContents, next: SheetContents, along: "rows" | "columns"): boolean {
  return (
    linesMoved(old[along], next[along]) ||
    cellsMoved(
      old[along === "rows" ? "columns" : "rows"],
      next[along === "rows" ? "columns" : "rows"],
    )
  );
}

function linesMoved(old: ReadonlyMap<number, Line>, next: ReadonlyMap<number, Line>): boolean {
  const left = new Set<string>();
  for (const [place, line] of old) {
    const key = lineKey(line);
    if (key !== undefined && key !== lineKey(next.get(place))) left.add(key);
  }
  if (left.size === 0) return false;
  for (const [place, line] of next) {
    const key = lineKey(line);
    if (key !== undefined && left.has(key) && key !== lineKey(old.get(place))) return true;
  }
  return false;
}

/** The same number can turn up elsewhere by chance, but hardly where another one moved away. */
function cellsMoved(old: ReadonlyMap<number, Line>, next: ReadonlyMap<number, Line>): boolean {
  for (const [place, was] of old) {
    const is = next.get(place);
    if (!is) continue;
    const from = new Map<string, number>();
    for (const [at, content] of was)
      if (is.get(at) !== content && !content.startsWith("=") && onlyOne(was, content))
        from.set(content, at);
    if (from.size === 0) continue;
    for (const [at, content] of is) {
      if (was.get(at) === content || !from.has(content) || !onlyOne(is, content)) continue;
      if (content.startsWith("text ") || from.has(is.get(from.get(content) ?? -1) ?? ""))
        return true;
    }
  }
  return false;
}

/** What tells a row or column from the others. A formula says something else wherever it goes, so it only counts. */
function lineKey(line: Line | undefined): string | undefined {
  if (!line) return undefined;
  const cells = [...line].map(([place, content]) =>
    content.startsWith("=") ? `${place}=` : `${place} ${JSON.stringify(content)}`,
  );
  return cells.some((cell) => !cell.endsWith("=")) ? cells.join() : undefined;
}
