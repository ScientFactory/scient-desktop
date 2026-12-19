import * as Schema from "effect/Schema";

import {
  cellRef,
  columnName,
  numberRuns,
  parseRange,
  rangeRef,
  shiftFormula,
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
  readonly keyColumn: number;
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
    .replace(/"(?:[^"]|"")*"|'(?:[^']|'')*'|[^"']+/g, (part) =>
      part.startsWith('"') || part.startsWith("'")
        ? part
        : part.replaceAll(/\s+/g, "").toUpperCase(),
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
    const wanted = name.trim();
    const loose = [...headers].filter(([text]) => text.toLowerCase() === wanted.toLowerCase());
    if (!headers.has(wanted) && loose.length > 1)
      throw new SheetPlanError({
        message: `Column "${name}" matches ${loose.map(([text, cols]) => `"${text}" (${cols.map(columnName).join(", ")})`).join(" and ")} in row ${headerRow}; use the exact header.`,
      });
    const found = headers.get(wanted) ?? loose[0]?.[1];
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
    for (const [index, target] of targets.entries()) {
      const same = targets.findIndex((other) => other.col === target.col);
      if (same !== index)
        throw new SheetPlanError({
          message: `"${targets[same]!.name}" and "${target.name}" for key "${key}" are both column ${columnName(target.col)}.`,
        });
    }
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
    keyColumn: keyCol,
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
  /** Cells outside the target that changed. */
  readonly outside: ReadonlyArray<CellChange>;
  /** Tabs, hidden rows or columns, or filters that changed. */
  readonly structure: ReadonlyArray<string>;
}

/**
 * Compares two reads of the same file: every cell outside the target, and every row, column and
 * filter, against how it was before. The target itself is checked by key with `verifyByKey`.
 */
export function compareReads(
  before: Workbook,
  after: Workbook,
  target: {
    readonly sheet: string;
    readonly cells: ReadonlySet<string>;
    readonly filter?: RangeAddress | null;
  },
): ReadComparison {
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
  if (!after.sheets.some((sheet) => sheet.name === target.sheet))
    structure.push(`Tab ${target.sheet} is gone.`);
  return { outside, structure };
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

export interface AppendedRow {
  readonly row: number;
  readonly key: string;
  /** Every table cell of the new row: given values, else the template's formula, else empty. */
  readonly cells: ReadonlyArray<{
    readonly row: number;
    readonly col: number;
    readonly cell: string;
    readonly column: string | null;
    readonly value: WriteValue;
    readonly given: boolean;
  }>;
}

/** The full content of each new row. An explicit null clears even where the template has a formula. */
export function appendedRows(sheet: Worksheet, plan: SheetPlan): AppendedRow[] {
  const headerText = new Map<number, string>();
  for (const [col, cell] of sheet.cells.get(plan.headerRow) ?? []) {
    const text = cellText(cell).trim();
    if (text !== "") headerText.set(col, text);
  }
  return plan.added.map((row) => {
    const given = new Map(row.cells.map((cell) => [cell.col, cell.after]));
    const cells = [];
    for (let col = plan.tableColumns.left; col <= plan.tableColumns.right; col++) {
      const template =
        plan.templateRow === undefined ? undefined : cellAt(sheet, plan.templateRow, col);
      const value: WriteValue = given.has(col)
        ? given.get(col)!
        : template?.formula !== undefined
          ? { formula: shiftFormula(template.formula, row.row - plan.templateRow!, 0) }
          : null;
      cells.push({
        row: row.row,
        col,
        cell: cellRef(row.row, col),
        column: headerText.get(col) ?? null,
        value,
        given: given.has(col),
      });
    }
    return { row: row.row, key: row.key, cells };
  });
}

export interface PageBlock {
  readonly target: string;
  readonly html: string;
  readonly text: string;
  readonly scratch?: string;
  /** What must still read as planned just before this block pastes. */
  readonly checks: ReadonlyArray<KeyGuard>;
}

const pageBlock = (
  block: Block,
  scratch?: RangeAddress,
  checks: ReadonlyArray<KeyGuard> = [],
): PageBlock => {
  const clip = sheetClipboard(block);
  return {
    target: rangeRef(block),
    html: clip.html,
    text: clip.text,
    ...(scratch ? { scratch: rangeRef(scratch) } : {}),
    checks,
  };
};

/** Each block's page arguments as sent, checks aside, so splits can be judged by real size. */
const sentSize = (block: Block) => JSON.stringify(pageBlock(block, block)).length;

/** Splits a rectangle by rows, then by columns, until each part fits one call. */
export function splitBlock(
  block: Block,
  limit: number,
  size: (part: Block) => number = sentSize,
): Block[] {
  if (size(block) <= limit) return [block];
  const height = block.bottom - block.top + 1;
  const width = block.right - block.left + 1;
  if (height > 1) {
    const half = Math.floor(height / 2);
    return [
      ...splitBlock(
        { ...block, bottom: block.top + half - 1, values: block.values.slice(0, half) },
        limit,
        size,
      ),
      ...splitBlock(
        { ...block, top: block.top + half, values: block.values.slice(half) },
        limit,
        size,
      ),
    ];
  }
  if (width > 1) {
    const half = Math.floor(width / 2);
    return [
      ...splitBlock(
        { ...block, right: block.left + half - 1, values: [block.values[0]!.slice(0, half)] },
        limit,
        size,
      ),
      ...splitBlock(
        { ...block, left: block.left + half, values: [block.values[0]!.slice(half)] },
        limit,
        size,
      ),
    ];
  }
  throw new SheetPlanError({
    message: `The value for ${rangeRef(block)} is too long to paste in one step (${sentSize(block)} characters sent, ${limit} allowed).`,
  });
}

export interface PageCall {
  readonly blocks: ReadonlyArray<PageBlock>;
}

export interface PageWrite {
  /** Calls to make in order; each fits one page script, checks included. */
  readonly calls: ReadonlyArray<PageCall>;
  /** Where values are staged; the page clears only what it pasted there and still finds. */
  readonly scratch?: RangeAddress;
  /** Every column the write pastes into. */
  readonly columns: ReadonlyArray<number>;
}

/**
 * Everything the write will paste, split and packed so each call fits `limit` characters of
 * arguments. Built before the sheet is touched: a value too large fails here, not halfway.
 */
export function pageWrites(
  sheet: Worksheet,
  plan: SheetPlan,
  appended: ReadonlyArray<AppendedRow>,
  limit: number,
  maxBlocksPerCall = 30,
): PageWrite {
  const newRows = new Set(plan.added.map((row) => row.row));
  // A block's share of its call: its paste and the key and header checks for its rows, sized
  // as if every new key were written already (the longer expectation).
  const cost = (block: Block) =>
    sentSize(block) +
    JSON.stringify(keyGuards(sheet, plan, plan.keyColumn, [{ target: rangeRef(block) }], newRows))
      .length;
  const split = (blocks: ReadonlyArray<Block>) =>
    blocks.flatMap((block) => splitBlock(block, limit, cost));
  const changes = (formulas: boolean) =>
    plan.changes
      .filter((change) => isFormula(change.after) === formulas)
      .map((change) => ({ row: change.row, col: change.col, value: change.after }));
  // Exact values go through a scratch area and "Paste values only", which keeps each cell's
  // formatting; formulas are pasted in place. New rows are pasted whole.
  const valueBlocks = split(groupBlocks(changes(false)));
  const formulaBlocks = split(groupBlocks(changes(true)));
  const newBlocks = split(groupBlocks(appended.flatMap((row) => row.cells)));
  const { areas, bounds } = scratchAreas(sheet, valueBlocks);
  // A new row's key reads empty until the block that writes it has pasted, then reads the key:
  // a row split across blocks or calls checks its own key, never an empty cell it filled.
  const keyed = new Set<number>();
  const blocks = [
    ...valueBlocks.map((block, index) => ({ block, scratch: areas[index] })),
    ...formulaBlocks.map((block) => ({ block, scratch: undefined })),
    ...newBlocks.map((block) => ({ block, scratch: undefined })),
  ].map(({ block, scratch }) => {
    const checks = keyGuards(sheet, plan, plan.keyColumn, [{ target: rangeRef(block) }], keyed);
    if (block.left <= plan.keyColumn && plan.keyColumn <= block.right)
      for (let row = block.top; row <= block.bottom; row++) if (newRows.has(row)) keyed.add(row);
    return { block, sent: pageBlock(block, scratch, checks) };
  });
  const groups: PageBlock[][] = [];
  let current: PageBlock[] = [];
  let used = 0;
  for (const { block, sent } of blocks) {
    const share = cost(block) + 1;
    if (current.length > 0 && (used + share > limit || current.length >= maxBlocksPerCall)) {
      groups.push(current);
      current = [];
      used = 0;
    }
    current.push(sent);
    used += share;
  }
  if (current.length > 0) groups.push(current);
  const calls = groups.map((group) => ({ blocks: group }));
  const columns = new Set<number>();
  for (const block of [...valueBlocks, ...formulaBlocks, ...newBlocks])
    for (let col = block.left; col <= block.right; col++) columns.add(col);
  return {
    calls,
    ...(bounds ? { scratch: bounds } : {}),
    columns: [...columns].toSorted((a, b) => a - b),
  };
}

/** Where each planned cell goes, to tell whether the sheet moved between two reads. */
export const planAddresses = (plan: SheetPlan) =>
  [
    `table ${plan.tableColumns.left}-${plan.tableColumns.right} header ${plan.headerRow}`,
    ...plan.changes.map((change) => `${change.key}@${change.cell}`),
    ...plan.added.map((row) => `${row.key}@${row.cells.map((cell) => cell.cell).join("+")}`),
  ].join(",");

export interface KeyGuard {
  readonly range: string;
  readonly expect: ReadonlyArray<string>;
  /** Cells of a row, compared tab by tab; otherwise cells of a column, line by line. */
  readonly across?: boolean;
}

/**
 * What a paste must find just before it happens: the header row over its columns, and the key
 * of every row it writes, so a sort or insert in between stops it. A row it adds reads empty
 * until its key is written (`keyed`), then reads that key.
 */
export function keyGuards(
  sheet: Worksheet,
  plan: SheetPlan,
  keyColumn: number,
  blocks: ReadonlyArray<{ readonly target: string }>,
  keyed: ReadonlySet<number> = new Set(),
): KeyGuard[] {
  const keyAt = new Map<number, string>();
  for (const change of plan.changes) keyAt.set(change.row, change.key);
  for (const row of plan.added) keyAt.set(row.row, keyed.has(row.row) ? row.key : "");
  const rows = new Set<number>();
  let left = Infinity;
  let right = -Infinity;
  for (const block of blocks) {
    const range = parseRange(block.target)!;
    left = Math.min(left, range.left);
    right = Math.max(right, range.right);
    for (let row = range.top; row <= range.bottom; row++) if (keyAt.has(row)) rows.add(row);
  }
  const guards: KeyGuard[] = [];
  if (left <= right)
    guards.push({
      range: rangeRef({ top: plan.headerRow, bottom: plan.headerRow, left, right }),
      expect: Array.from({ length: right - left + 1 }, (_, index) =>
        cellText(cellAt(sheet, plan.headerRow, left + index)),
      ),
      across: true,
    });
  const sorted = [...rows].toSorted((a, b) => a - b);
  for (let index = 0; index < sorted.length;) {
    let end = index;
    while (end + 1 < sorted.length && sorted[end + 1] === sorted[end]! + 1) end++;
    guards.push({
      range: rangeRef({
        top: sorted[index]!,
        bottom: sorted[end]!,
        left: keyColumn,
        right: keyColumn,
      }),
      expect: sorted.slice(index, end + 1).map((row) => keyAt.get(row)!),
    });
    index = end + 1;
  }
  return guards;
}

export interface KeyMismatch {
  readonly key: string;
  readonly column: string;
  readonly cell: string;
  readonly expected: WriteValue;
  readonly actual: ShownValue;
}

export interface KeyCheck {
  readonly mismatches: ReadonlyArray<KeyMismatch>;
  readonly problems: ReadonlyArray<string>;
}

/**
 * Checks a write by meaning: in a fresh read, each key's row holds what was written under each
 * header, wherever the row is now. A missing tab, header or key is a problem, never a pass.
 */
export function verifyByKey(
  after: Workbook,
  sheetName: string,
  request: WriteRequest,
  headerRow: number,
  appended: ReadonlyArray<AppendedRow>,
): KeyCheck {
  const sheet = after.sheets.find((candidate) => candidate.name === sheetName);
  if (!sheet)
    return { mismatches: [], problems: [`Tab ${sheetName} is not in the sheet any more.`] };
  const extra = new Map(
    appended.map((row) => [
      row.key,
      Object.fromEntries(
        row.cells
          .filter((cell) => !cell.given && cell.column !== null)
          .map((cell) => [cell.column!, cell.value]),
      ),
    ]),
  );
  let plan: SheetPlan;
  try {
    plan = planWrite(sheet, {
      keyColumn: request.keyColumn,
      headerRow,
      rows: request.rows.map((row) => ({
        key: row.key,
        values: { ...extra.get(row.key.trim()), ...row.values },
      })),
    });
  } catch (error) {
    return { mismatches: [], problems: [error instanceof Error ? error.message : String(error)] };
  }
  return {
    mismatches: plan.changes.map(({ key, column, cell, after: expected, before: actual }) => ({
      key,
      column,
      cell,
      expected,
      actual,
    })),
    problems: [],
  };
}
