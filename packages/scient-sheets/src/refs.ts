export interface CellPoint {
  readonly row: number;
  readonly col: number;
}

export interface CellBox {
  readonly top: number;
  readonly left: number;
  readonly bottom: number;
  readonly right: number;
}

export const lastRow = 1_048_575;
export const lastCol = 16_383;

export function columnName(col: number): string {
  let name = "";
  for (let left = col + 1; left > 0; left = Math.floor((left - 1) / 26))
    name = String.fromCharCode(65 + ((left - 1) % 26)) + name;
  return name;
}

export function cellName({ row, col }: CellPoint): string {
  return `${columnName(col)}${row + 1}`;
}

export function boxName(box: CellBox): string {
  const start = cellName({ row: box.top, col: box.left });
  const end = cellName({ row: box.bottom, col: box.right });
  return start === end ? start : `${start}:${end}`;
}

/** Reads A1, $A$1, A1:B2, A:A or 1:3. */
export function parseBox(reference: string): CellBox | undefined {
  const [start = "", end = start] = reference.replaceAll("$", "").split(":");
  const a = parsePoint(start);
  const b = parsePoint(end);
  if (!a || !b) return undefined;
  if ((a.row === undefined) !== (b.row === undefined)) return undefined;
  if ((a.col === undefined) !== (b.col === undefined)) return undefined;
  // A or 5 alone is no reference, though A:A and 5:5 are.
  if (!reference.includes(":") && (a.row === undefined || a.col === undefined)) return undefined;
  return {
    top: Math.min(a.row ?? 0, b.row ?? 0),
    left: Math.min(a.col ?? 0, b.col ?? 0),
    bottom: Math.max(a.row ?? lastRow, b.row ?? lastRow),
    right: Math.max(a.col ?? lastCol, b.col ?? lastCol),
  };
}

export function parseCell(reference: string): CellPoint | undefined {
  const point = parsePoint(reference.replaceAll("$", ""));
  return point?.row === undefined || point.col === undefined
    ? undefined
    : { row: point.row, col: point.col };
}

function parsePoint(name: string): { readonly row?: number; readonly col?: number } | undefined {
  const match = /^([A-Za-z]{1,3})?(\d{1,7})?$/.exec(name);
  if (!match || name === "") return undefined;
  const [, letters, digits] = match;
  let col = -1;
  for (const letter of letters?.toUpperCase() ?? "")
    col = (col + 1) * 26 + letter.charCodeAt(0) - 65;
  const row = digits === undefined ? undefined : Number(digits) - 1;
  if (col > lastCol || (row !== undefined && (row < 0 || row > lastRow))) return undefined;
  return { ...(row === undefined ? {} : { row }), ...(letters === undefined ? {} : { col }) };
}

export function inBox({ row, col }: CellPoint, box: CellBox): boolean {
  return row >= box.top && row <= box.bottom && col >= box.left && col <= box.right;
}

export function boxOf({ row, col }: CellPoint): CellBox {
  return { top: row, left: col, bottom: row, right: col };
}

export function boxCells(box: CellBox): number {
  return (box.bottom - box.top + 1) * (box.right - box.left + 1);
}

/** Cells one under another as one range, so that a pasted column is formatted at once. */
export function columnRuns(cells: readonly CellPoint[]): CellBox[] {
  const runs: CellBox[] = [];
  const sorted = cells.toSorted((a, b) => a.col - b.col || a.row - b.row);
  for (const at of sorted) {
    const last = runs.at(-1);
    if (last && last.left === at.col && last.bottom === at.row - 1)
      runs[runs.length - 1] = { ...last, bottom: at.row };
    else runs.push(boxOf(at));
  }
  return runs;
}

/** Boxes that hold exactly these cells, as few as columns next to each other allow. */
export function boxesOf(cells: readonly CellPoint[]): CellBox[] {
  const boxes: CellBox[] = [];
  const open = new Map<string, number>();
  for (const run of columnRuns(cells)) {
    const rows = `${run.top} ${run.bottom}`;
    const index = open.get(rows);
    const last = index === undefined ? undefined : boxes[index];
    if (index !== undefined && last?.right === run.left - 1)
      boxes[index] = { ...last, right: run.right };
    else open.set(rows, boxes.push(run) - 1);
  }
  return boxes;
}
