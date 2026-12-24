import { type CellPoint, parseCell } from "./refs.ts";
import { child, children, rootElement, type XmlElement } from "./xml.ts";

export interface PlacedCell {
  readonly at: CellPoint;
  readonly element: XmlElement;
}

export interface PlacedRow {
  readonly row: number;
  readonly element: XmlElement;
  readonly cells: readonly PlacedCell[];
}

/** A sheet's rows and cells with the place each has, also when the file leaves out row numbers or cell names. */
export function placedRows(source: string): {
  readonly data: XmlElement | undefined;
  readonly rows: readonly PlacedRow[];
} {
  const data = child(source, rootElement(source), "sheetData");
  const rows: PlacedRow[] = [];
  if (!data) return { data, rows };
  let next = 0;
  for (const element of children(source, data.contentStart, data.contentEnd)) {
    if (element.name !== "row") continue;
    const inside = [...children(source, element.contentStart, element.contentEnd)].filter(
      (one) => one.name === "c",
    );
    const named = inside.map((cell) => parseCell(cell.attributes.get("r") ?? ""));
    const number = Number(element.attributes.get("r") ?? Number.NaN);
    const row = Number.isInteger(number)
      ? number - 1
      : (named.find((one) => one !== undefined)?.row ?? next);
    let col = 0;
    const cells = inside.map((cell, index): PlacedCell => {
      const at = named[index] ?? { row, col };
      col = at.col + 1;
      return { at, element: cell };
    });
    rows.push({ row, element, cells });
    next = row + 1;
  }
  return { data, rows };
}

/** Puts new text in place of parts of a source. The parts may come in any order but must not overlap. */
export function splice(
  source: string,
  changes: readonly { readonly start: number; readonly end: number; readonly text: string }[],
): string {
  const pieces: string[] = [];
  let at = 0;
  for (const change of changes.toSorted((a, b) => a.start - b.start || a.end - b.end)) {
    pieces.push(source.slice(at, change.start), change.text);
    at = change.end;
  }
  pieces.push(source.slice(at));
  return pieces.join("");
}
