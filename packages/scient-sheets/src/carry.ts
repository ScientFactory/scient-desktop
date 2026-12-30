import { changesFile } from "./blocks.ts";
import type { SheetBook } from "./book.ts";
import { changeBetween, hasLook, sameTrait, traitsOf } from "./cellLook.ts";
import { general, type NumberFormat, sameFormat, textFormat } from "./formats.ts";
import { formulaUses } from "./formulas.ts";
import { Headings, lastBefore, type Placed } from "./headings.ts";
import { change, MergedNames, sameName } from "./merged.ts";
import {
  boxCells,
  boxesOf,
  boxName,
  type CellBox,
  type CellPoint,
  cellName,
  inBox,
} from "./refs.ts";
import { type KeptCommand, placeOf, replay, sinceSaved, standing } from "./replay.ts";
import { pointKey, pointOf } from "./results.ts";
import {
  type Captured,
  type CellCommand,
  type CellState,
  type Look,
  type PutCell,
  type Refusal,
  sameContent,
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
      readonly commands: readonly KeptCommand[];
      /** Cells changed in the file as well, which hold what was entered here now. */
      readonly clashes: readonly string[];
      /** Titles near these edits that changed in the file and stay as they are there. They may be about the edits. */
      readonly titles: readonly string[];
    }
  /** Nothing was written: these cells have no sure place in the changed file, or it does not take them. */
  | {
      readonly ok: false;
      readonly cells: readonly string[];
      /** Cells of the changed file that are in the way, as far as it comes down to single ones. */
      readonly changed: readonly string[];
    }
);

interface Edit {
  readonly at: CellPoint;
  readonly was: CellState;
  readonly is: CellState;
  readonly look: Look | undefined;
  /** What else of its look changed, to be changed there without touching the rest. */
  readonly change?: Change;
  /** Whether it got a value. Otherwise only its look changed, and its value is the file's. */
  readonly entered: boolean;
  /** Its column was marked as text, and it is not. */
  readonly unmarked: boolean;
}
type Change = NonNullable<ReturnType<typeof changeBetween>>;

/** One sheet of one of the workbooks. */
interface Place {
  readonly book: SheetSession;
  readonly sheet: number;
}

/**
 * Takes edits that are not in the file yet to a newer version of that file. Nothing is read again: each cell gets the
 * very value it had, and only where its sheet, row and column are still the same ones. If any cell has no such place,
 * none is written. `before` and `after` are freshly opened from the version the edits were made on.
 */
export function carry(
  commands: readonly KeptCommand[],
  saved: number,
  books: {
    readonly before: SheetBook;
    readonly after: SheetBook;
    readonly now: SheetBook;
  },
): Carried {
  const known = replay(books.before, commands.slice(0, saved), saved).left.length === 0;
  const before = books.before.session;
  const since = sinceSaved(commands, saved);
  // What the file had when these were made is not known, so nothing tells what they changed. Or they moved rows or
  // columns, and which lines of the changed file these are is not sure.
  if (!known || since.some(changesFile)) {
    const cells = since.map((command) => {
      const title = "sheet" in command ? before.sheets[command.sheet]?.name : undefined;
      return `${title ?? ""}!${placeOf(command)}`;
    });
    return { ok: false, refused: [], cells: [...new Set(cells)], changed: [] };
  }
  const { refused, left } = replay(books.after, commands);
  const [after, now] = [books.after.session, books.now.session];
  const missing = new Set(left);
  // The same day is another number in a workbook that counts its days from 1904.
  if (before.date1904 !== now.date1904)
    return { ok: false, refused, cells: [before.sheets[0]?.name ?? ""], changed: [] };

  const compare = new Comparison(before, now);
  const marks = columnsMarked(
    commands.filter((_, index) => !missing.has(index)),
    saved,
  );
  const lost: string[] = [];
  const causes = new Set<string>();
  const clashes: string[] = [];
  const titles: string[] = [];
  const dressed: {
    readonly from: number;
    readonly to: number;
    readonly looked: readonly { readonly at: CellPoint; readonly change: Change }[];
    readonly cells: readonly PutCell[];
  }[] = [];
  const planned: { readonly from: number; readonly command: CellCommand }[] = [];
  const sheets = new Set([...before.touched.keys(), ...after.touched.keys(), ...marks.keys()]);
  for (const from of sheets) {
    const title = before.sheets[from]?.name ?? "";
    const lose = (cells: readonly CellPoint[]) => {
      for (const at of cells) lost.push(`${title}!${cellName(at)}`);
    };
    const columns = marks.get(from) ?? new Set<number>();
    const { edits, stuck } = editsOf(before, after, from, columns);
    if (edits.length === 0 && stuck.length === 0 && columns.size === 0) continue;
    const headings = [...columns].map((col) => ({ row: 0, col }));
    const all = [...edits.map((edit) => edit.at), ...stuck, ...headings];
    const to = compare.sheet(from, edits);
    const blame = (cells: readonly CellPoint[]) => {
      for (const at of cells) causes.add(`${now.sheets[to ?? -1]?.name ?? title}!${cellName(at)}`);
    };
    const moved = to === undefined ? [] : compare.moved(from, to);
    if (to === undefined || moved.length > 0) {
      lose(all);
      blame(moved);
      continue;
    }
    const {
      misplaced,
      changed,
      headings: heads,
    } = compare.places({ book: now, sheet: to }, from, edits);
    blame(misplaced.map(({ because }) => because));
    lose([
      ...stuck,
      ...misplaced.map(({ at }) => at),
      ...headings.filter(({ col }) => !compare.sameHeading(from, to, col)),
      ...compare.strayed(edits, from, to),
    ]);
    for (const at of changed) clashes.push(`${now.sheets[to]?.name ?? ""}!${cellName(at)}`);
    const there = now.states(
      to,
      edits.map((edit) => edit.at),
    );
    const has = (at: CellPoint) => there.get(cellName(at));
    const cells: PutCell[] = [];
    const looked: { readonly at: CellPoint; readonly change: Change }[] = [];
    for (const { at, is, look, entered, change = {}, unmarked } of edits) {
      const now = has(at);
      const there = now && sameContent(now.value, is.value) && sameLook(now.look, is.look, look);
      const written = entered && !there;
      if (written) {
        const own = { format: formatOf(is.look), quote: quoteOf(is.look) };
        cells.push({ at, value: is.value, look: look ?? (unmarked ? own : undefined) });
      }
      // The mark on its column must not reach it there either.
      const spared =
        unmarked &&
        !written &&
        !change.numberFormat &&
        now &&
        sameFormat(formatOf(now.look), general);
      const all = spared ? { ...change, numberFormat: general } : change;
      if (Object.keys(all).length > 0) looked.push({ at, change: all });
    }
    for (const at of heads.titles(cells.map((cell) => cell.at)))
      titles.push(`${now.sheets[to]?.name ?? ""}!${cellName(at)}`);
    for (const col of columns)
      planned.push({ from, command: { kind: "markText", sheet: to, col } });
    if (cells.length > 0) planned.push({ from, command: { kind: "put", sheet: to, cells } });
    // Last, for a mark or a value can bring a number format of its own.
    const looks = new Map<string, { change: Change; cells: CellPoint[] }>();
    for (const { at, change } of looked) {
      const key = JSON.stringify(change);
      const known = looks.get(key);
      if (known) known.cells.push(at);
      else looks.set(key, { change, cells: [at] });
    }
    if (looks.size > 0)
      planned.push({
        from,
        command: {
          kind: "dress",
          sheet: to,
          looks: [...looks.values()].map((one) => ({
            boxes: boxesOf(one.cells),
            change: one.change,
          })),
        },
      });
    dressed.push({ from, to, looked, cells });
  }
  if (lost.length > 0) {
    const cells = new Set(lost);
    // Those that someone else changed as well come first.
    const both = [...causes].filter((cell) => cells.has(cell));
    return { ok: false, refused, cells: [...new Set([...both, ...lost])], changed: [...causes] };
  }

  const ran: KeptCommand[] = [];
  const takeBack = () => {
    for (const _ of ran) books.now.run({ kind: "undo" });
  };
  for (const { from, command } of planned) {
    const result = books.now.run(command);
    if (!result.ok) {
      takeBack();
      const title = before.sheets[from]?.name ?? "";
      const cells = result.refused.map((one) => `${title}!${one.cell}`);
      return { ok: false, refused, cells, changed: [] };
    }
    if (result.box) ran.push({ ...command, outcome: books.now.outcome });
  }
  // It must have come out as it was here.
  const other = dressed.flatMap(({ from, to, looked, cells }) => {
    const states = now.states(
      to,
      [...looked, ...cells].map(({ at }) => at),
    );
    const has = (at: CellPoint) => states.get(cellName(at))?.look;
    const wrong = [
      ...looked.filter(({ at, change }) => {
        const look = has(at);
        return !look || !hasLook(look, change);
      }),
      ...cells.filter(({ at, look }) => {
        const now = has(at);
        const format = look && ("whole" in look ? formatOf(look.whole) : look.format);
        return format && !(now && sameFormat(formatOf(now), format));
      }),
    ];
    return wrong.map(({ at }) => `${before.sheets[from]?.name ?? ""}!${cellName(at)}`);
  });
  if (other.length > 0) {
    takeBack();
    return { ok: false, refused, cells: other, changed: [] };
  }
  return { ok: true, refused, commands: ran, clashes, titles };
}

/** The columns marked as text since the save, by sheet. */
function columnsMarked(
  commands: readonly KeptCommand[],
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
    const same = sameContent(was.value, is.value);
    const entry = after.entry(sheet, at);
    // Only what someone entered is theirs to bring. A result that came out otherwise follows from the rest, and what
    // was there before, entered again, changes nothing. What was entered before the save is in the file, and may have
    // been changed there since.
    const anew = entry !== before.entry(sheet, at);
    const entered = anew && (!same || numberLook(was.look, is.look) !== undefined);
    const change = changeBetween(was.look, is.look);
    // The mark on its column did not reach it, or was taken from it again.
    const unmarked = marked.has(at.col) && !sameFormat(formatOf(is.look), textFormat);
    if (!entered) {
      if (change && Object.keys(change).length === 0 && !unmarked) continue;
      // The mark on its column gives it this look.
      if (marked.has(at.col) && onlyMarked(was.look, is.look)) continue;
      if (change) edits.push({ at, was, is, look: undefined, change, entered, unmarked });
      else stuck.push(at);
      continue;
    }
    // Bringing back words in several fonts takes more than a value.
    if (after.origin(sheet, at) === "rich") {
      stuck.push(at);
      continue;
    }
    const { numberFormat: _, ...rest } = change ?? {};
    edits.push({
      at,
      was,
      is,
      entered,
      unmarked,
      look: change ? numberLook(was.look, is.look) : lookSince(was.look, is.look),
      ...(Object.keys(rest).length > 0 ? { change: rest } : {}),
    });
  }
  return { edits, stuck };
}

const formatOf = (look: Captured) => (look.numberFormat as NumberFormat | null) ?? general;
const quoteOf = (look: Captured) => look.quotePrefix ?? false;
const restOf = (look: Captured) =>
  JSON.stringify({ ...look, numberFormat: null, quotePrefix: false });

const onlyMarked = (was: Captured, is: Captured) =>
  restOf(was) === restOf(is) &&
  sameFormat(formatOf(was), general) &&
  sameFormat(formatOf(is), textFormat);

function lookSince(was: Captured, is: Captured): Look | undefined {
  return restOf(was) === restOf(is) ? numberLook(was, is) : { whole: is };
}
function numberLook(was: Captured, is: Captured): Look | undefined {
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
  private readonly shifts = new Map<string, readonly CellPoint[]>();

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
  moved(from: number, to: number): readonly CellPoint[] {
    const key = `${from} ${to}`;
    const known = this.shifts.get(key);
    if (known !== undefined) return known;
    const old = this.contents({ book: this.before, sheet: from });
    const next = this.contents({ book: this.now, sheet: to });
    const moved = shifted(old, next);
    this.shifts.set(key, moved);
    return moved;
  }

  /** The first cell of a column that is not empty is what the column is about. */
  sameHeading(from: number, to: number, col: number): boolean {
    const old = this.contents({ book: this.before, sheet: from });
    const next = this.contents({ book: this.now, sheet: to });
    const [was, is] = [old, next].map(({ columns }) => [...(columns.get(col)?.keys() ?? [])][0]);
    if (was !== is || (was !== undefined && !sameName(old, next, { row: was, col }))) return false;
    return !new MergedNames(old, next).over({ row: was ?? Infinity, col });
  }

  /**
   * Holds every edited cell against a sheet that may be the same one. A cell is in its place when what heads it is as
   * it was, and so is the rest of its row. Nothing tells which cell of a row names it, so one that changed is never
   * outvoted by those that did not. `changed` are the cells in their place that hold something new.
   */
  places(
    place: Place,
    from: number,
    edits: readonly Edit[],
  ): {
    readonly misplaced: readonly { readonly at: CellPoint; readonly because: CellPoint }[];
    readonly changed: readonly CellPoint[];
    readonly headings: Headings;
  } {
    const old = this.contents({ book: this.before, sheet: from });
    const next = this.contents(place);
    const placed = edits.map(({ at, was, is }) => ({
      at,
      number: [was, is].some(({ value }) => value.kind === "number" || value.kind === "formula"),
    }));
    const names = new MergedNames(old, next);
    const headings = this.headings(old, next, from, placed, names);
    const mine = new Map<number, Set<number>>();
    for (const { at } of edits) mine.set(at.row, (mine.get(at.row) ?? new Set()).add(at.col));
    const rows = new Map(
      [...mine].map(([row, own]) => [row, comparedRow(old, next, headings, names, row, own)]),
    );
    const states = place.book.states(
      place.sheet,
      edits.map((edit) => edit.at),
    );
    const misplaced: { at: CellPoint; because: CellPoint }[] = [];
    const changed: CellPoint[] = [];
    for (const [index, { at, was, is, look, change = {}, entered }] of edits.entries()) {
      const row = rows.get(at.row);
      const has = states.get(cellName(at));
      const held = has && sameContent(has.value, was.value);
      const same = held && (!entered || sameLook(has.look, was.look, look));
      // Someone gave it another look of the kind it got here.
      const overlaps =
        has &&
        traitsOf(change).some(
          (trait) => !sameTrait(has.look, was.look, trait) && !sameTrait(has.look, is.look, trait),
        );
      const went = [old, next].some(({ columns }) => {
        const content = columns.get(at.col)?.get(at.row);
        return content !== undefined && wandered(old, next, at.col).has(content);
      });
      const above = headings.above(at);
      const unit = above && !sameUnit(old, next, above) ? above : undefined;
      const because =
        row?.changed ?? headings.changedOver(placed[index] ?? { at, number: true }) ?? unit;
      if (because) misplaced.push({ at, because });
      // Another value may be this row's new one, or another row's.
      else if (!same && (!row?.named || went)) misplaced.push({ at, because: at });
      else if (overlaps || (!same && entered)) changed.push(at);
    }
    return { misplaced, changed, headings };
  }

  /** The formulas among these edits that would take their result from something else than they did. */
  strayed(edits: readonly Edit[], from: number, to: number): readonly CellPoint[] {
    const used = new Map<string, { source: number; target: number; boxes: Map<string, CellBox> }>();
    const uses: { readonly at: CellPoint; readonly keys: readonly [string, string][] }[] = [];
    const strayed: CellPoint[] = [];
    for (const { at, is } of edits) {
      if (is.value.kind !== "formula") continue;
      const cells = this.cellsOf(is.value.formula, from, to);
      if (!cells) {
        strayed.push(at);
        continue;
      }
      const keys = cells.map(({ source, target, box }): [string, string] => {
        const [sheet, name] = [`${source} ${target}`, boxName(box)];
        const known = used.get(sheet) ?? { source, target, boxes: new Map<string, CellBox>() };
        used.set(sheet, known);
        known.boxes.set(name, box);
        return [sheet, name];
      });
      uses.push({ at, keys });
    }
    const other = new Map(
      [...used].map(([key, { source, target, boxes }]) => [
        key,
        this.otherData(source, target, boxes),
      ]),
    );
    for (const { at, keys } of uses)
      if (keys.some(([sheet, name]) => other.get(sheet)?.has(name))) strayed.push(at);
    return strayed;
  }

  /** The cells a formula takes, in both versions, or nothing when it is not sure that these are the same. */
  private cellsOf(formula: string, from: number, to: number) {
    // Another file.
    if (/\[\d+\]/.test(formula.replace(/"(?:[^"]|"")*"/g, '""'))) return undefined;
    let same = true;
    const uses = formulaUses(formula, undefined, (name, part) => {
      const stands = this.before.named(from, name, part);
      same &&= stands === this.now.named(to, name, part);
      return stands;
    });
    if (!same || uses.unknown) return undefined;
    const cells: { source: number; target: number; box: CellBox }[] = [];
    for (const { sheet, last, box } of uses.cells) {
      // A run of sheets depends on the order of the tabs.
      if (last !== undefined) return undefined;
      if (sheet === undefined) {
        cells.push({ source: from, target: to, box });
        continue;
      }
      const [source, target] = [this.find(this.before, sheet), this.find(this.now, sheet)];
      if (source === undefined && target === undefined) continue;
      if (source === undefined || target === undefined) return undefined;
      if (this.sheet(source, undefined) !== target || this.moved(source, target).length > 0)
        return undefined;
      cells.push({ source, target, box });
    }
    return cells;
  }

  /** Which of these cells are about something else in the changed file, going by their headings and rows. */
  private otherData(
    source: number,
    target: number,
    boxes: ReadonlyMap<string, CellBox>,
  ): ReadonlySet<string> {
    const old = this.contents({ book: this.before, sheet: source });
    const next = this.contents({ book: this.now, sheet: target });
    const units = [...new Set([...old.units.keys(), ...next.units.keys()])].flatMap((key) =>
      old.units.get(key) === next.units.get(key) ? [] : [pointOf(key)],
    );
    /** The lowest cells of each column in a box. All that heads the box heads these. */
    const lowest = new Map<string, readonly Placed[]>();
    for (const [name, box] of boxes) {
      const cells: Placed[] = [];
      for (const col of new Set([...old.columns.keys(), ...next.columns.keys()])) {
        if (col < box.left || col > box.right) continue;
        const row = Math.max(lastIn(old, col, box), lastIn(next, col, box));
        if (row >= 0) cells.push({ at: { row, col }, number: true });
      }
      const at = { row: box.top, col: box.left };
      lowest.set(name, cells.length === 0 && boxCells(box) === 1 ? [{ at, number: true }] : cells);
    }
    const names = new MergedNames(old, next);
    const headings = this.headings(old, next, source, [...lowest.values()].flat(), names);
    const renamed = [...old.rows].flatMap(([row, cells]) => {
      const first = [...cells.keys()].reduce((least, col) => Math.min(least, col), Infinity);
      return [...cells].flatMap(([col, content]) => {
        const words = col === first || content.startsWith("text ") || content.startsWith("=");
        return words && change(old, next, { row, col }) === "name" ? [{ row, col }] : [];
      });
    });
    const other = new Set<string>();
    for (const [name, box] of boxes) {
      const heads = lowest.get(name)?.some((cell) => {
        const over = headings.changedOver(cell);
        // A number in the box itself is what the formula is about, not a heading of it.
        const own = over && inBox(over, box) && !isWords(old, over) && !isWords(next, over);
        return over !== undefined && !own;
      });
      const beside = (at: CellPoint) =>
        at.row >= box.top && at.row <= box.bottom && (at.col < box.left || at.col > box.right);
      const { top: row, left, right } = box;
      const own = new Set<number>();
      if (row === box.bottom)
        for (const line of [old, next])
          for (const col of line.rows.get(row)?.keys() ?? [])
            if (col >= left && col <= right) own.add(col);
      const rows =
        row === box.bottom
          ? comparedRow(old, next, headings, names, row, own).changed !== undefined
          : renamed.some(beside);
      if (heads || rows || units.some((at) => inBox(at, box))) other.add(name);
    }
    return other;
  }

  private headings(
    old: SheetContents,
    next: SheetContents,
    from: number,
    cells: readonly Placed[],
    names: MergedNames,
  ): Headings {
    return new Headings(old, next, cells, names, (points) => {
      const looks = this.before.states(from, points);
      return new Map(
        points.map((at) => {
          const look = looks.get(cellName(at))?.look;
          return [pointKey(at), look ? restOf(look) : ""];
        }),
      );
    });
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
 * The first cell of a row that makes it doubtful that the row still is about the same thing, leaving out the cells
 * edited here. All it held has to be there. A cell that was empty may be filled in, as long as another one, like no
 * other in its column, still names the row.
 */
function comparedRow(
  old: SheetContents,
  next: SheetContents,
  headings: Headings,
  names: MergedNames,
  row: number,
  own: ReadonlySet<number>,
): { readonly changed: CellPoint | undefined; readonly named: boolean } {
  const [was, is] = [old, next].map(({ rows }) =>
    [...(rows.get(row) ?? [])].filter(([col]) => !own.has(col)),
  ) as [[number, string][], [number, string][]];
  const named = was.some(
    ([col, content]) =>
      !content.startsWith("=") &&
      onlyOne(old.columns.get(col), content) &&
      onlyOne(next.columns.get(col), content),
  );
  // What a formula calculates can change with other rows. Without another name for this one, it may be the name.
  const says = was.filter(
    ([col]) =>
      !change(old, next, { row, col }) && saysOnce(old, row, col) && saysOnce(next, row, col),
  );
  const words = says.some(([col]) => isWords(old, { row, col }));
  const other =
    was.find(([col]) => {
      const how = change(old, next, { row, col });
      if (how === undefined || how === "name") return how !== undefined;
      return !words && !(how === "total" && says.some(([place]) => place < col));
    }) ??
    is.find(
      ([col, content]) =>
        old.rows.get(row)?.get(col) === undefined &&
        !(named && !wandered(old, next, col).has(content)),
    );
  const changed = other
    ? { row, col: other[0] }
    : (names.beside(row, !named) ?? changedGroup(old, next, headings, row, own));
  return { changed, named };
}

/** A name can stand once above the rows it is for. Where a row starts empty, those above its empty cells count. */
function changedGroup(
  old: SheetContents,
  next: SheetContents,
  headings: Headings,
  row: number,
  own: ReadonlySet<number>,
): CellPoint | undefined {
  const right = Math.min(...own, ...(old.rows.get(row)?.keys() ?? []));
  for (let col = headings.left({ row, col: right }); col < right; col++) {
    const above = headings.above({ row, col });
    if (above && !sameName(old, next, above)) return above;
  }
  return undefined;
}

/** What a cell comes to: its content, or the result of its formula. */
const saysAt = (contents: SheetContents, { row, col }: CellPoint): string | undefined =>
  contents.results.get(pointKey({ row, col })) ?? contents.rows.get(row)?.get(col);
const isWords = (contents: SheetContents, at: CellPoint): boolean =>
  saysAt(contents, at)?.startsWith("text ") ?? false;
const sameUnit = (old: SheetContents, next: SheetContents, at: CellPoint): boolean =>
  old.units.get(pointKey(at)) === next.units.get(pointKey(at));

const said = new WeakMap<Line, Line>();
/** Whether no other cell of its column says the same. */
function saysOnce(contents: SheetContents, row: number, col: number): boolean {
  const column = contents.columns.get(col);
  if (!column) return false;
  let line = said.get(column);
  if (!line) {
    line = new Map([...column.keys()].map((at) => [at, saysAt(contents, { row: at, col }) ?? ""]));
    said.set(column, line);
  }
  return onlyOne(line, line.get(row) ?? "");
}

const filled = new WeakMap<Line, readonly number[]>();
/** The last row of a box in which a column holds something, or -1. */
function lastIn({ columns }: SheetContents, col: number, { top, bottom }: CellBox): number {
  const column = columns.get(col);
  if (!column) return -1;
  const rows = filled.get(column) ?? [...column.keys()].toSorted((a, b) => a - b);
  filled.set(column, rows);
  const last = lastBefore(rows, bottom + 1) ?? -1;
  return last < top ? -1 : last;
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

/**
 * Some of the cells that show that lines went to other places, or cells within the lines across them, as when some
 * columns are sorted. None when everything is where it was.
 */
function shifted(old: SheetContents, next: SheetContents): readonly CellPoint[] {
  const across = (points: readonly CellPoint[]) =>
    points.map(({ row, col }) => ({ row: col, col: row }));
  const tries = [
    () => linesMoved(old.rows, next.rows),
    () => across(linesMoved(old.columns, next.columns)),
    () => across(cellsMoved(old.columns, next.columns)),
    () => cellsMoved(old.rows, next.rows),
  ];
  for (const found of tries) {
    const moved = found();
    if (moved.length > 0) return moved;
  }
  return [];
}

type Lines = ReadonlyMap<number, Line>;

function linesMoved(old: Lines, next: Lines): readonly CellPoint[] {
  const left = new Set<string>();
  for (const [place, line] of old) {
    const key = lineKey(line);
    if (key !== undefined && key !== lineKey(next.get(place))) left.add(key);
  }
  if (left.size === 0) return [];
  for (const [place, line] of next) {
    const key = lineKey(line);
    if (key !== undefined && left.has(key) && key !== lineKey(old.get(place)))
      return [...line.keys()].slice(0, 1).map((at) => ({ row: place, col: at }));
  }
  return [];
}

/** The same number can turn up elsewhere by chance, but hardly where another one moved away. */
function cellsMoved(old: Lines, next: Lines): readonly CellPoint[] {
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
        return [{ row: place, col: at }];
    }
  }
  return [];
}

/** What tells a row or column from the others. A formula says something else wherever it goes, so it only counts. */
function lineKey(line: Line | undefined): string | undefined {
  if (!line) return undefined;
  const cells = [...line].map(([place, content]) =>
    content.startsWith("=") ? `${place}=` : `${place} ${JSON.stringify(content)}`,
  );
  return cells.some((cell) => !cell.endsWith("=")) ? cells.join() : undefined;
}
