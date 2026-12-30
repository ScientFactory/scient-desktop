import { boxName, type CellBox, columnName, lastCol, lastRow } from "./refs.ts";

/** A stretch of a formula's text. */
export interface Span {
  readonly start: number;
  readonly end: number;
}

/**
 * Where in a formula that is being written a cell can be put by pointing at it, with the cursor or selected text there:
 * after an opening bracket, a separator or an operator, and nowhere in a text or before more of a name.
 */
export function referenceSpot(text: string, { start, end }: Span): Span | undefined {
  if (!text.startsWith("=") || start === 0) return undefined;
  // What is quoted, a text or a sheet's name, counts as a letter.
  const before = text.slice(0, start).replace(/"(?:[^"]|"")*"|'(?:[^']|'')*'/g, "x");
  // Between these brackets stands a table's column, whatever its name looks like.
  if (before.lastIndexOf("[") > before.lastIndexOf("]")) return undefined;
  if (/["']/.test(before) || !/[=(,;{+\-*/^&<>:]\s*$/.test(before)) return undefined;
  return /^[\p{L}\p{N}_.$("'[!]/u.test(text.slice(end)) ? undefined : { start, end };
}

/** How a formula names these cells. With `sheet` they are on another sheet than the formula. */
export function referenceTo(box: CellBox, sheet?: string): string {
  const cells =
    box.top === 0 && box.bottom === lastRow
      ? `${columnName(box.left)}:${columnName(box.right)}`
      : box.left === 0 && box.right === lastCol
        ? `${box.top + 1}:${box.bottom + 1}`
        : boxName(box);
  return sheet === undefined ? cells : sheetPrefix(sheet) + cells;
}

/** How a formula names a sheet before its cells. */
export function sheetPrefix(sheet: string): string {
  // Without quotes, a sheet called Q1 or R2C2 would be read as a cell.
  const bare =
    /^[A-Z_][A-Z\d_]*$/i.test(sheet) && !/^(?:[A-Z]{1,3}\d+|R\d*C?\d*|C\d*)$/i.test(sheet);
  return `${bare ? sheet : `'${sheet.replaceAll("'", "''")}'`}!`;
}
