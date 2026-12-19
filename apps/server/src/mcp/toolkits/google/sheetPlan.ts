import * as Schema from "effect/Schema";

import {
  cellRef,
  columnName,
  numberRuns,
  parseCell,
  rangeRef,
  toR1C1,
  type CellAddress,
  type RangeAddress,
} from "./a1.ts";
import {
  cellAt,
  serialToIso,
  type Cell,
  type CellValue,
  type Workbook,
  type Worksheet,
} from "./xlsx.ts";

/** Text stays exact text; numbers and booleans keep their type; null clears the cell. */
export type WriteValue = string | number | boolean | null | { readonly formula: string };

export interface WriteRow {
  readonly key: string;
  readonly values: Readonly<Record<string, WriteValue>>;
}

export interface WriteRequest {
  readonly keyColumn: string;
  readonly headerRow?: number | undefined;
  readonly rows: ReadonlyArray<WriteRow>;
  readonly addMissing?: boolean | undefined;
}

export type ShownValue = CellValue | { readonly formula: string };

export interface PlannedCell {
  readonly row: number;
  readonly col: number;
  readonly cell: string;
  readonly key: string;
  readonly column: string;
  readonly before: ShownValue;
  readonly after: WriteValue;
}

export interface SheetPlan {
  readonly headerRow: number;
  readonly changes: ReadonlyArray<PlannedCell>;
  readonly unchanged: number;
  /** New rows below the table, each with every cell the request gives, key included. */
  readonly added: ReadonlyArray<{
    readonly row: number;
    readonly key: string;
    readonly cells: ReadonlyArray<PlannedCell>;
  }>;
  /** The table's last keyed row, whose formatting, validation and formulas new rows copy. */
  readonly templateRow?: number;
  /** Table columns, for copying a whole template row. */
  readonly tableColumns: { readonly left: number; readonly right: number };
}

export class SheetPlanError extends Schema.TaggedError<SheetPlanError>()("SheetPlanError", {
  message: Schema.String,
}) {}

const isFormula = (value: WriteValue): value is { readonly formula: string } =>
  typeof value === "object" && value !== null;

/** A cell's text as a person reads it in a key column. */
export function cellText(cell: Cell | undefined): string {
  if (!cell || cell.value === null) return "";
  if (typeof cell.value === "boolean") return cell.value ? "TRUE" : "FALSE";
  if (typeof cell.value === "number")
    return cell.date ? serialToIso(cell.value) : String(cell.value);
  return cell.value;
}

export function shownValue(cell: Cell | undefined): ShownValue {
  if (!cell) return null;
  if (cell.formula !== undefined) return { formula: cell.formula };
  return typeof cell.value === "number" && cell.date ? serialToIso(cell.value) : cell.value;
}

/** Sheets rewrites formulas as it stores them: case and spacing outside strings don't count. */
const normalizeFormula = (formula: string) =>
  formula
    .replace(/^=/, "")
    .replace(/"(?:[^"]|"")*"|[^"]+/g, (part) =>
      part.startsWith('"') ? part : part.replaceAll(/\s+/g, "").toUpperCase(),
    );

export function holds(cell: Cell | undefined, value: WriteValue): boolean {
  if (value === null)
    return !cell || (cell.formula === undefined && (cell.value === null || cell.value === ""));
  if (isFormula(value))
    return (
      cell?.formula !== undefined &&
      normalizeFormula(cell.formula) === normalizeFormula(value.formula)
    );
  return cell !== undefined && cell.formula === undefined && cell.value === value;
}

function findHeaderRow(sheet: Worksheet, keyColumn: string): number {
  const wanted = keyColumn.trim();
  for (const exact of [true, false])
    for (let row = 1; row <= Math.min(sheet.lastRow, 50); row++)
      for (const cell of sheet.cells.get(row)?.values() ?? []) {
        const text = cellText(cell).trim();
        if (exact ? text === wanted : text.toLowerCase() === wanted.toLowerCase()) return row;
      }
  throw new SheetPlanError({
    message: `No header cell reads "${keyColumn}" in the first 50 rows of ${sheet.name}. Pass headerRow, or check the tab with google_sheet_read.`,
  });
}

/** Plans a write by header and key. Row numbers come from the live sheet, never the caller. */
export function planWrite(sheet: Worksheet, request: WriteRequest): SheetPlan {
  const headerRow = request.headerRow ?? findHeaderRow(sheet, request.keyColumn);
  const headers = new Map<string, number[]>();
  for (const [col, cell] of sheet.cells.get(headerRow) ?? []) {
    const text = cellText(cell).trim();
    if (text !== "") headers.set(text, [...(headers.get(text) ?? []), col]);
  }
  if (headers.size === 0)
    throw new SheetPlanError({ message: `Row ${headerRow} of ${sheet.name} is empty.` });
  const column = (name: string) => {
    const found =
      headers.get(name.trim()) ??
      [...headers].find(([text]) => text.toLowerCase() === name.trim().toLowerCase())?.[1];
    if (!found)
      throw new SheetPlanError({
        message: `No column "${name}" in row ${headerRow} of ${sheet.name}. Headers: ${[...headers.keys()].map((text) => `"${text}"`).join(", ")}.`,
      });
    if (found.length > 1)
      throw new SheetPlanError({
        message: `Column "${name}" appears ${found.length} times in row ${headerRow} (${found.map(columnName).join(", ")}).`,
      });
    return found[0]!;
  };
  const keyCol = column(request.keyColumn);
  const allColumns = [...headers.values()].flat();
  const left = Math.min(...allColumns);
  const right = Math.max(...allColumns);

  const rowsByKey = new Map<string, number[]>();
  let lastTableRow = headerRow;
  let lastKeyedRow = headerRow;
  for (let row = headerRow + 1; row <= sheet.lastRow; row++) {
    const line = sheet.cells.get(row);
    if (!line) continue;
    if ([...line.keys()].some((col) => col >= left && col <= right)) lastTableRow = row;
    const key = cellText(line.get(keyCol)).trim();
    if (key === "") continue;
    rowsByKey.set(key, [...(rowsByKey.get(key) ?? []), row]);
    lastKeyedRow = row;
  }

  const seen = new Set<string>();
  const changes: PlannedCell[] = [];
  const added: Array<{ row: number; key: string; cells: PlannedCell[] }> = [];
  const missing: string[] = [];
  let unchanged = 0;
  for (const request_ of request.rows) {
    const key = request_.key.trim();
    if (seen.has(key)) throw new SheetPlanError({ message: `Key "${key}" is listed twice.` });
    seen.add(key);
    const targets = Object.entries(request_.values).map(([name, value]) => ({
      name,
      col: column(name),
      value,
    }));
    const matches = rowsByKey.get(key) ?? [];
    if (matches.length > 1)
      throw new SheetPlanError({
        message: `Key "${key}" is in rows ${numberRuns(matches)} of ${sheet.name}; make the key column unique or use another key column.`,
      });
    if (matches.length === 0) {
      if (!request.addMissing) {
        missing.push(key);
        continue;
      }
      const row = lastTableRow + 1 + added.length;
      const cells = [{ name: request.keyColumn, col: keyCol, value: key as WriteValue }, ...targets]
        .filter(
          (target, index, all) => all.findIndex((other) => other.col === target.col) === index,
        )
        .map((target) => ({
          row,
          col: target.col,
          cell: cellRef(row, target.col),
          key,
          column: target.name,
          before: null,
          after: target.value,
        }));
      added.push({ row, key, cells });
      continue;
    }
    const row = matches[0]!;
    for (const target of targets) {
      const current = cellAt(sheet, row, target.col);
      if (holds(current, target.value)) {
        unchanged++;
        continue;
      }
      changes.push({
        row,
        col: target.col,
        cell: cellRef(row, target.col),
        key,
        column: target.name,
        before: shownValue(current),
        after: target.value,
      });
    }
  }
  if (missing.length > 0)
    throw new SheetPlanError({
      message: `No row in ${sheet.name} has ${request.keyColumn} = ${missing.map((key) => `"${key}"`).join(", ")}. Pass addMissing to add them as rows.`,
    });
  return {
    headerRow,
    changes,
    unchanged,
    added,
    // The last row with a key is a real record; a stray checkbox below it is not.
    ...(lastKeyedRow > headerRow ? { templateRow: lastKeyedRow } : {}),
    tableColumns: { left, right },
  };
}

export interface Block extends RangeAddress {
  readonly values: ReadonlyArray<ReadonlyArray<WriteValue>>;
}

/** Joins adjacent cells into rectangles, so one paste covers each rectangle. */
export function groupBlocks(
  cells: ReadonlyArray<{ readonly row: number; readonly col: number; readonly value: WriteValue }>,
): Block[] {
  const sorted = cells.toSorted((a, b) => a.row - b.row || a.col - b.col);
  const runs: Array<{ row: number; left: number; right: number; values: WriteValue[] }> = [];
  for (const cell of sorted) {
    const last = runs.at(-1);
    if (last && last.row === cell.row && last.right + 1 === cell.col) {
      last.right = cell.col;
      last.values.push(cell.value);
    } else runs.push({ row: cell.row, left: cell.col, right: cell.col, values: [cell.value] });
  }
  const blocks: Array<{
    top: number;
    bottom: number;
    left: number;
    right: number;
    values: WriteValue[][];
  }> = [];
  const open = new Map<string, (typeof blocks)[number]>();
  for (const run of runs) {
    const span = `${run.left}:${run.right}`;
    const block = open.get(span);
    if (block && block.bottom + 1 === run.row) {
      block.bottom = run.row;
      block.values.push(run.values);
    } else {
      const created = {
        top: run.row,
        bottom: run.row,
        left: run.left,
        right: run.right,
        values: [run.values],
      };
      blocks.push(created);
      open.set(span, created);
    }
  }
  return blocks;
}

const escapeHtml = (text: string) =>
  text
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");

/**
 * Sheets' own clipboard format: each cell carries its exact value and type, so `007` stays
 * text and edge spaces survive. Formulas travel in R1C1, relative to the cell they land in.
 */
export function sheetClipboard(
  block: Block,
  at: CellAddress = { row: block.top, col: block.left },
) {
  const cell = (value: WriteValue, row: number, col: number) => {
    if (value === null) return "<td></td>";
    if (isFormula(value))
      return `<td data-sheets-formula="${escapeHtml(toR1C1(value.formula.startsWith("=") ? value.formula : `=${value.formula}`, { row, col }))}"></td>`;
    const typed =
      typeof value === "string"
        ? { 1: 2, 2: value }
        : typeof value === "number"
          ? { 1: 3, 3: value }
          : { 1: 4, 4: value ? 1 : 0 };
    const text = typeof value === "boolean" ? (value ? "TRUE" : "FALSE") : String(value);
    return `<td data-sheets-value="${escapeHtml(JSON.stringify(typed))}">${escapeHtml(text).replaceAll("\n", "<br/>")}</td>`;
  };
  const rows = block.values
    .map(
      (line, r) =>
        `<tr>${line.map((value, c) => cell(value, at.row + r, at.col + c)).join("")}</tr>`,
    )
    .join("");
  const plain = (value: WriteValue) => {
    const text =
      value === null
        ? ""
        : isFormula(value)
          ? value.formula
          : typeof value === "boolean"
            ? value
              ? "TRUE"
              : "FALSE"
            : String(value);
    return /[\t\n"]/.test(text) ? `"${text.replaceAll('"', '""')}"` : text;
  };
  return {
    html: `<google-sheets-html-origin><table xmlns="http://www.w3.org/1999/xhtml" data-sheets-root="1"><tbody>${rows}</tbody></table>`,
    text: block.values.map((line) => line.map(plain).join("\t")).join("\n"),
  };
}

/**
 * Where to stage exact values before "Paste values only": beyond every used or formatted column
 * with one column gap, each block on rows a filter or a person has not hidden.
 */
export function scratchAreas(sheet: Worksheet, blocks: ReadonlyArray<RangeAddress>) {
  const col = sheet.styledRight + 2;
  let row = 1;
  const areas = blocks.map((block) => {
    const height = block.bottom - block.top + 1;
    for (;;) {
      let clear = true;
      for (let offset = 0; offset < height; offset++)
        if (sheet.hiddenRows.has(row + offset)) {
          row += offset + 1;
          clear = false;
          break;
        }
      if (clear) break;
    }
    const area = {
      top: row,
      bottom: row + height - 1,
      left: col,
      right: col + block.right - block.left,
    };
    row = area.bottom + 2;
    return area;
  });
  const bounds =
    areas.length === 0
      ? undefined
      : {
          top: 1,
          bottom: Math.max(...areas.map((area) => area.bottom)),
          left: col,
          right: Math.max(...areas.map((area) => area.right)),
        };
  return { areas, bounds };
}

export interface CellChange {
  readonly sheet: string;
  readonly cell: string;
  readonly before: ShownValue;
  readonly after: ShownValue;
}

const sameCell = (left: Cell | undefined, right: Cell | undefined) =>
  (left?.value ?? null) === (right?.value ?? null) && left?.formula === right?.formula;

export interface ReadComparison {
  /** Target cells that don't hold what was written. */
  readonly mismatches: ReadonlyArray<{
    readonly cell: string;
    readonly expected: WriteValue;
    readonly actual: ShownValue;
  }>;
  /** Cells outside the target that changed. */
  readonly outside: ReadonlyArray<CellChange>;
  /** Tabs, hidden rows or columns, or filters that changed. */
  readonly structure: ReadonlyArray<string>;
}

/**
 * Compares two reads of the same file: the target cells against what was written, and every
 * other cell, row, column and filter against how it was before.
 */
export function compareReads(
  before: Workbook,
  after: Workbook,
  target: {
    readonly sheet: string;
    readonly cells: ReadonlyMap<string, WriteValue>;
    readonly filter?: RangeAddress | null;
  },
): ReadComparison {
  const mismatches: Array<{ cell: string; expected: WriteValue; actual: ShownValue }> = [];
  const outside: CellChange[] = [];
  const structure: string[] = [];
  const names = (workbook: Workbook) => workbook.sheets.map((sheet) => sheet.name);
  if (names(before).join("\u0000") !== names(after).join("\u0000"))
    structure.push(`Tabs changed from ${names(before).join(", ")} to ${names(after).join(", ")}.`);
  for (const sheet of after.sheets) {
    const previous = before.sheets.find((candidate) => candidate.name === sheet.name);
    if (!previous) continue;
    const isTarget = sheet.name === target.sheet;
    const rows = new Set([...previous.cells.keys(), ...sheet.cells.keys()]);
    for (const row of [...rows].toSorted((a, b) => a - b)) {
      const cols = new Set([
        ...(previous.cells.get(row)?.keys() ?? []),
        ...(sheet.cells.get(row)?.keys() ?? []),
      ]);
      for (const col of [...cols].toSorted((a, b) => a - b)) {
        const ref = cellRef(row, col);
        if (isTarget && target.cells.has(ref)) continue;
        const was = cellAt(previous, row, col);
        const now = cellAt(sheet, row, col);
        if (!sameCell(was, now))
          outside.push({
            sheet: sheet.name,
            cell: ref,
            before: shownValue(was),
            after: shownValue(now),
          });
      }
    }
    if (isTarget)
      for (const [ref, value] of target.cells) {
        const at = parseCell(ref)!;
        const cell = cellAt(sheet, at.row, at.col);
        if (!holds(cell, value))
          mismatches.push({ cell: ref, expected: value, actual: shownValue(cell) });
      }
    const hiddenColumns = (worksheet: Worksheet) =>
      [...worksheet.hiddenColumns]
        .toSorted((a, b) => a - b)
        .map(columnName)
        .join(", ");
    if (hiddenColumns(previous) !== hiddenColumns(sheet))
      structure.push(
        `${sheet.name}: hidden columns changed from [${hiddenColumns(previous)}] to [${hiddenColumns(sheet)}].`,
      );
    const expectedFilter =
      isTarget && target.filter !== undefined ? target.filter : previous.filter;
    const filterText = (range: RangeAddress | null | undefined) =>
      range ? rangeRef(range) : "none";
    if (filterText(expectedFilter) !== filterText(sheet.filter))
      structure.push(
        `${sheet.name}: filter is on ${filterText(sheet.filter)}, expected ${filterText(expectedFilter)}.`,
      );
    // Filter-hidden rows follow the values; only rows a person hid are fixed facts.
    if (
      !previous.filter &&
      !sheet.filter &&
      numberRuns(previous.hiddenRows) !== numberRuns(sheet.hiddenRows)
    )
      structure.push(
        `${sheet.name}: hidden rows changed from [${numberRuns(previous.hiddenRows)}] to [${numberRuns(sheet.hiddenRows)}].`,
      );
  }
  return { mismatches, outside, structure };
}

/** What a read returns for one tab. Dates read as ISO text. */
export function describeSheet(sheet: Worksheet, withCells: boolean) {
  const values: ShownValue[][] = [];
  const formulas: Record<string, string> = {};
  if (withCells)
    for (let row = 1; row <= sheet.lastRow; row++) {
      const line = sheet.cells.get(row);
      const out: ShownValue[] = [];
      if (line)
        for (let col = 0; col <= Math.max(-1, ...line.keys()); col++) {
          const cell = line.get(col);
          if (cell?.formula !== undefined) formulas[cellRef(row, col)] = cell.formula;
          out.push(
            cell === undefined
              ? null
              : typeof cell.value === "number" && cell.date
                ? serialToIso(cell.value)
                : cell.value,
          );
        }
      values.push(out);
    }
  return {
    name: sheet.name,
    ...(sheet.hidden ? { hidden: true } : {}),
    range:
      sheet.lastRow === 0
        ? null
        : rangeRef({ top: 1, left: 0, bottom: sheet.lastRow, right: sheet.lastColumn }),
    ...(sheet.filter ? { filter: rangeRef(sheet.filter) } : {}),
    ...(sheet.hiddenRows.size > 0 ? { hiddenRows: numberRuns(sheet.hiddenRows) } : {}),
    ...(sheet.hiddenColumns.size > 0
      ? {
          hiddenColumns: [...sheet.hiddenColumns]
            .toSorted((a, b) => a - b)
            .map(columnName)
            .join(", "),
        }
      : {}),
    ...(withCells ? { values, ...(Object.keys(formulas).length > 0 ? { formulas } : {}) } : {}),
  };
}
