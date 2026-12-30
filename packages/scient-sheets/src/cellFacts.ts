import type { XlsxCellRead } from "@betteroffice/xlsx";

import type { FormulaPart } from "./calls.ts";
import type { CellValue } from "./choices.ts";
import type { SheetBox } from "./dependents.ts";
import type { ArgumentCells, FoundKind } from "./doubts.ts";
import type { FormulaUses } from "./formulas.ts";
import type { CellBox, CellPoint } from "./refs.ts";

interface SheetCells {
  used(sheet: number): CellBox | undefined;
  /** The cells of the box that are in the used ones. */
  read(sheet: number, box: CellBox): readonly (readonly XlsxCellRead[])[];
  hidden(sheet: number, box: CellBox): "filter" | "hand" | undefined;
  /** Whether any row of the workbook is hidden. */
  anyHidden(): boolean;
  readonly date1904: boolean;
}

interface Column {
  readonly top: number;
  readonly values: readonly CellValue[];
  /** The rows that hold each kind, from the top. */
  readonly rows: Readonly<Record<FoundKind, readonly number[]>>;
}

const mostValues = 100;
/** So many cells of a column are read one by one before it is read as a whole. */
const mostSingles = 20;
const order = new Intl.Collator("en", { sensitivity: "accent" });

/** Finds out about cells for as long as they do not change, reading each column once however many formulas use it. */
export class CellFacts {
  private readonly columns = new Map<string, Column>();
  private readonly singles = new Map<string, Map<number, CellValue>>();
  private readonly orders = new Map<string, boolean>();
  private readonly cells: SheetCells;

  constructor(cells: SheetCells) {
    this.cells = cells;
  }

  of(
    find: (text: string) => { readonly boxes: readonly SheetBox[]; readonly uses: FormulaUses },
    result: ArgumentCells["result"],
  ): ArgumentCells {
    const boxes = ({ text }: FormulaPart) => find(text).boxes;
    return {
      result,
      date1904: this.cells.date1904,
      unsure: ({ text }) => {
        const { unknown, definitions } = find(text).uses;
        return unknown || definitions.length > 0;
      },
      exact: ({ text, operator, calls }) => {
        const { boxes, uses } = find(text);
        return (
          boxes.length === 1 &&
          !(operator || uses.unknown || uses.loose || uses.definitions.length > 0) &&
          calls.every(({ name }) => name === "INDIRECT")
        );
      },
      count: (arg) =>
        boxes(arg).reduce(
          (sum, { box }) => sum + (box.bottom - box.top + 1) * (box.right - box.left + 1),
          0,
        ),
      single: (arg) =>
        boxes(arg).every(({ box }) => box.top === box.bottom && box.left === box.right),
      size: ({ text }) => {
        const { boxes, uses } = find(text);
        const sizes = new Set(
          boxes.map(({ box }) => `${box.bottom - box.top + 1} ${box.right - box.left + 1}`),
        );
        sizes.delete("1 1");
        return sizes.size === 1 && !uses.loose ? [...sizes][0] : undefined;
      },
      has: (arg, kind) => boxes(arg).some((one) => this.has(one, kind)),
      hidden: (arg) => {
        const { boxes, uses } = find(arg.text);
        // OFFSET and INDIRECT tell only while calculating which cells they mean.
        if (uses.unknown || uses.loose || uses.definitions.length > 0)
          return this.cells.anyHidden() ? "filter" : undefined;
        const found = boxes.map(({ sheet, box }) => this.cells.hidden(sheet, box));
        return found.includes("filter") ? "filter" : found.find((one) => one !== undefined);
      },
      errors: (arg, like) => {
        const [size] = like ? boxes(like) : [];
        return boxes(arg).flatMap(({ sheet, box }) => this.errors(sheet, sized(box, size?.box)));
      },
      at: (arg, { row, col }) => {
        const [first] = boxes(arg);
        if (!first) return { kind: "bool", value: false };
        const { top, left } = first.box;
        return this.value(first.sheet, { row: top + row, col: left + col });
      },
      values: (arg) =>
        boxes(arg).flatMap(({ sheet, box }) => {
          const cells = (box.bottom - box.top + 1) * (box.right - box.left + 1);
          return cells > mostValues ? [] : this.valuesIn(sheet, box);
        }),
      sorted: (arg, along, down) => boxes(arg).every((one) => this.sorted(one, along, down)),
    };
  }

  value(sheet: number, { row, col }: CellPoint): CellValue {
    const key = `${sheet} ${col}`;
    const singles = this.singles.get(key) ?? new Map<number, CellValue>();
    if (this.columns.has(key) || singles.size >= mostSingles) {
      const { top, values } = this.column(sheet, col);
      return values[row - top] ?? { kind: "empty" };
    }
    const known = singles.get(row);
    if (known) return known;
    const [[cell] = []] = this.cells.read(sheet, { top: row, left: col, bottom: row, right: col });
    const value = cell?.value ?? { kind: "empty" };
    this.singles.set(key, singles.set(row, value));
    return value;
  }

  private valuesIn(sheet: number, box: CellBox): CellValue[] {
    const values: CellValue[] = [];
    const last = this.cells.used(sheet);
    // One cell is told even when it is empty, a long column only as far as it is filled.
    const bottom = Math.max(box.top, Math.min(box.bottom, last?.bottom ?? 0));
    const right = Math.max(box.left, Math.min(box.right, last?.right ?? 0));
    for (let row = box.top; row <= bottom; row++)
      for (let col = box.left; col <= right; col++) values.push(this.value(sheet, { row, col }));
    return values;
  }

  private has({ sheet, box }: SheetBox, kind: FoundKind): boolean {
    const right = Math.min(box.right, this.cells.used(sheet)?.right ?? -1);
    for (let col = box.left; col <= right; col++) {
      const rows = this.column(sheet, col).rows[kind];
      if ((rows[firstFrom(rows, box.top)] ?? Infinity) <= box.bottom) return true;
    }
    return false;
  }

  private errors(sheet: number, box: CellBox): CellPoint[] {
    const right = Math.min(box.right, this.cells.used(sheet)?.right ?? -1);
    const found: CellPoint[] = [];
    for (let col = box.left; col <= right; col++) {
      const rows = this.column(sheet, col).rows.error;
      for (let index = firstFrom(rows, box.top); index < rows.length; index++) {
        const row = rows[index] ?? Infinity;
        if (row > box.bottom) break;
        found.push({ row: row - box.top, col: col - box.left });
      }
    }
    return found;
  }

  private column(sheet: number, col: number): Column {
    const key = `${sheet} ${col}`;
    const known = this.columns.get(key);
    if (known) return known;
    const rows: Record<FoundKind, number[]> = {
      error: [],
      "number as text": [],
      wildcard: [],
      logical: [],
      "logical as text": [],
      "empty text": [],
    };
    const used = this.cells.used(sheet);
    const top = used?.top ?? 0;
    const read = used && col >= used.left && col <= used.right;
    const values = !read
      ? []
      : this.cells
          .read(sheet, { ...used, left: col, right: col })
          .map(([cell]): CellValue => cell?.value ?? { kind: "empty" });
    for (const [index, value] of values.entries()) {
      if (value.kind === "error") rows.error.push(top + index);
      if (value.kind === "bool") rows.logical.push(top + index);
      if (value.kind !== "text") continue;
      if (value.value === "") rows["empty text"].push(top + index);
      const text = value.value.trim();
      if (/^(?:TRUE|FALSE)$/i.test(text)) rows["logical as text"].push(top + index);
      if (text !== "" && Number.isFinite(Number(text))) rows["number as text"].push(top + index);
      if (/[*?~]/.test(text)) rows.wildcard.push(top + index);
    }
    const column = { top, values, rows };
    this.columns.set(key, column);
    return column;
  }

  /** Downwards without equal values: of those Excel finds the first, the engine the last. */
  private sorted({ sheet, box }: SheetBox, along: string, down: boolean): boolean {
    const byRow =
      along === "row" || (along === "longest" && box.right - box.left > box.bottom - box.top);
    const line = byRow ? { ...box, bottom: box.top } : { ...box, right: box.left };
    const key = `${sheet} ${line.top} ${line.left} ${line.bottom} ${line.right} ${down}`;
    const known = this.orders.get(key);
    if (known !== undefined) return known;
    const values = this.valuesIn(sheet, line);
    let sorted = true;
    let number: number | undefined;
    let text: string | undefined;
    for (const value of values) {
      if (value.kind === "number") {
        const by = number === undefined ? 0 : value.value - number;
        if (number !== undefined && (down ? by >= 0 : by < 0)) sorted = false;
        number = value.value;
      } else if (value.kind === "text") {
        const by = text === undefined ? 0 : order.compare(value.value, text);
        if (text !== undefined && (down ? by >= 0 : by < 0)) sorted = false;
        text = value.value;
      } else if (value.kind !== "empty") sorted = false;
    }
    this.orders.set(key, sorted);
    return sorted;
  }
}

/** The place in a list of rows from which on they are at or below this one. */
export function firstFrom(rows: readonly number[], row: number): number {
  let [from, to] = [0, rows.length];
  while (from < to) {
    const middle = (from + to) >> 1;
    if ((rows[middle] ?? 0) < row) from = middle + 1;
    else to = middle;
  }
  return from;
}

function sized({ top, left, bottom, right }: CellBox, like: CellBox | undefined): CellBox {
  if (!like) return { top, left, bottom, right };
  return { top, left, bottom: top + like.bottom - like.top, right: left + like.right - like.left };
}
