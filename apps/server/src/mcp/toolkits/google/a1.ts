/** A1 addresses: rows are 1-based, columns 0-based (A = 0). */

export interface CellAddress {
  readonly row: number;
  readonly col: number;
}

export interface RangeAddress {
  readonly top: number;
  readonly left: number;
  readonly bottom: number;
  readonly right: number;
}

export function columnName(col: number): string {
  let name = "";
  for (let n = col + 1; n > 0; n = Math.floor((n - 1) / 26))
    name = String.fromCharCode(65 + ((n - 1) % 26)) + name;
  return name;
}

export function columnIndex(name: string): number {
  let col = 0;
  for (const char of name.toUpperCase()) col = col * 26 + char.charCodeAt(0) - 64;
  return col - 1;
}

export const cellRef = (row: number, col: number) => `${columnName(col)}${row}`;

export const rangeRef = (range: RangeAddress) =>
  range.top === range.bottom && range.left === range.right
    ? cellRef(range.top, range.left)
    : `${cellRef(range.top, range.left)}:${cellRef(range.bottom, range.right)}`;

const CELL = /^\$?([A-Za-z]{1,3})\$?(\d+)$/;

export function parseCell(ref: string): CellAddress | undefined {
  const match = CELL.exec(ref.trim());
  if (!match) return undefined;
  return { row: Number(match[2]), col: columnIndex(match[1]!) };
}

/** `A1`, `A1:F31` or `$A$1:$F$31`, optionally after a sheet name, which is ignored. */
export function parseRange(ref: string): RangeAddress | undefined {
  const bare = ref.slice(ref.lastIndexOf("!") + 1);
  const [first, second = first] = bare.split(":");
  const start = parseCell(first ?? "");
  const end = parseCell(second ?? "");
  if (!start || !end) return undefined;
  return {
    top: Math.min(start.row, end.row),
    left: Math.min(start.col, end.col),
    bottom: Math.max(start.row, end.row),
    right: Math.max(start.col, end.col),
  };
}

/** How the Name box expects a sheet-qualified address. */
export const sheetQualified = (sheet: string, ref: string) =>
  `'${sheet.replaceAll("'", "''")}'!${ref}`;

/** Compact list of row numbers, such as `2, 4-9, 12`. */
export function numberRuns(values: Iterable<number>): string {
  const sorted = [...new Set(values)].toSorted((a, b) => a - b);
  const runs: string[] = [];
  for (let index = 0; index < sorted.length;) {
    let end = index;
    while (end + 1 < sorted.length && sorted[end + 1] === sorted[end]! + 1) end++;
    runs.push(index === end ? `${sorted[index]}` : `${sorted[index]}-${sorted[end]}`);
    index = end + 1;
  }
  return runs.join(", ");
}

// A cell, a whole column (`A:C`) or a whole row (`2:5`) reference, outside strings and quoted
// sheet names. A letter-digit run followed by `(` is a function name such as LOG10.
const REFERENCE =
  /"(?:[^"]|"")*"|'(?:[^']|'')*'|(?<![A-Za-z0-9_.])(\$?)([A-Z]{1,3})(\$?)(\d+)(?![A-Za-z0-9_(])|(?<![A-Za-z0-9_.$])(\$?)([A-Z]{1,3}):(\$?)([A-Z]{1,3})(?![A-Za-z0-9_(])|(?<![A-Za-z0-9_.$:])(\$?)(\d+):(\$?)(\d+)(?![A-Za-z0-9_(:])/g;

type ReferencePart =
  | {
      readonly kind: "cell";
      readonly row: number;
      readonly col: number;
      readonly rowAbsolute: boolean;
      readonly colAbsolute: boolean;
    }
  | { readonly kind: "column"; readonly col: number; readonly absolute: boolean }
  | { readonly kind: "row"; readonly row: number; readonly absolute: boolean };

function mapReferences(formula: string, map: (part: ReferencePart) => string): string {
  return formula.replace(REFERENCE, (whole, ...groups: Array<string | undefined>) => {
    if (whole.startsWith('"') || whole.startsWith("'")) return whole;
    const [cAbs, cCol, rAbs, rRow, aAbs, aCol, bAbs, bCol, xAbs, xRow, yAbs, yRow] = groups;
    if (cCol !== undefined)
      return map({
        kind: "cell",
        row: Number(rRow),
        col: columnIndex(cCol),
        rowAbsolute: rAbs === "$",
        colAbsolute: cAbs === "$",
      });
    if (aCol !== undefined)
      return `${map({ kind: "column", col: columnIndex(aCol), absolute: aAbs === "$" })}:${map({
        kind: "column",
        col: columnIndex(bCol!),
        absolute: bAbs === "$",
      })}`;
    return `${map({ kind: "row", row: Number(xRow), absolute: xAbs === "$" })}:${map({
      kind: "row",
      row: Number(yRow),
      absolute: yAbs === "$",
    })}`;
  });
}

/** Moves a formula's relative references, as Sheets does when it fills a formula elsewhere. */
export function shiftFormula(formula: string, rows: number, cols: number): string {
  const column = (col: number, absolute: boolean) =>
    (absolute ? "$" : "") + columnName(absolute ? col : col + cols);
  const row = (value: number, absolute: boolean) =>
    (absolute ? "$" : "") + (absolute ? value : value + rows);
  return mapReferences(formula, (part) =>
    part.kind === "cell"
      ? column(part.col, part.colAbsolute) + row(part.row, part.rowAbsolute)
      : part.kind === "column"
        ? column(part.col, part.absolute)
        : row(part.row, part.absolute),
  );
}

/** Sheets' clipboard carries formulas in R1C1 notation, relative to the cell they land in. */
export function toR1C1(formula: string, at: CellAddress): string {
  const column = (col: number, absolute: boolean) =>
    absolute ? `C${col + 1}` : `C[${col - at.col}]`;
  const row = (value: number, absolute: boolean) =>
    absolute ? `R${value}` : `R[${value - at.row}]`;
  return mapReferences(formula, (part) =>
    part.kind === "cell"
      ? row(part.row, part.rowAbsolute) + column(part.col, part.colAbsolute)
      : part.kind === "column"
        ? column(part.col, part.absolute)
        : row(part.row, part.absolute),
  );
}
