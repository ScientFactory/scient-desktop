import type { WorkbookPackage } from "./package.ts";
import { type CellBox, type CellPoint, inBox, parseBox } from "./refs.ts";
import { children, rootElement } from "./xml.ts";

/** The cells of a sheet the file does not let anyone write to. */
export interface SheetLocks {
  readonly worksheet: boolean;
  /** Only cells whose style is unlocked take input. */
  readonly guarded: boolean;
  readonly merges: readonly CellBox[];
  readonly arrays: readonly CellBox[];
  readonly headings: readonly CellBox[];
}

export function readLocks(source: WorkbookPackage, part: string): SheetLocks {
  const sheet = source.text(part);
  const root = rootElement(sheet);
  const merges: CellBox[] = [];
  const arrays: CellBox[] = [];
  let guarded = false;
  const add = (to: CellBox[], reference: string | undefined) => {
    const box = reference === undefined ? undefined : parseBox(reference);
    if (box) to.push(box);
  };
  for (const element of children(sheet, root.contentStart, root.contentEnd))
    if (element.name === "sheetProtection")
      guarded = ["1", "true"].includes(element.attributes.get("sheet") ?? "");
    else if (element.name === "mergeCells")
      for (const merge of children(sheet, element.contentStart, element.contentEnd))
        add(merges, merge.attributes.get("ref"));
    else if (element.name === "sheetData")
      for (const [, formula = ""] of sheet
        .slice(element.contentStart, element.contentEnd)
        .matchAll(/<(?:\w+:)?f\s([^>]*\bt="(?:array|dataTable)"[^>]*)>/g))
        add(arrays, /\bref="([^"]+)"/.exec(formula)?.[1]);
  return {
    worksheet: root.name === "worksheet",
    guarded,
    merges,
    arrays,
    headings: tableHeadings(source, part),
  };
}

function tableHeadings(source: WorkbookPackage, part: string): CellBox[] {
  return source.linked(part, "/table").flatMap((table) => {
    const { attributes } = rootElement(source.text(table));
    const box = parseBox(attributes.get("ref") ?? "");
    const rows = Number(attributes.get("headerRowCount") ?? 1);
    return box && rows > 0 ? [{ ...box, bottom: box.top + rows - 1 }] : [];
  });
}

/** Why a cell takes no input, or nothing when it does. `unlocked` is what the cell's own style says. */
export function lockReason(
  locks: SheetLocks,
  at: CellPoint,
  unlocked: boolean,
): string | undefined {
  if (!locks.worksheet) return "This sheet has no cells";
  if (locks.guarded && !unlocked) return "The file protects this cell";
  const follows = locks.merges.some(
    (box) => inBox(at, box) && (at.row !== box.top || at.col !== box.left),
  );
  if (follows) return "Part of a merged cell";
  // A formula that fills only its own cell can be replaced like any other.
  const filled = locks.arrays.some(
    (box) => inBox(at, box) && (box.top !== box.bottom || box.left !== box.right),
  );
  if (filled) return "Part of a formula that fills several cells";
  // Excel calls a file damaged when a heading and its table disagree, and the engine does not rename the table's.
  if (locks.headings.some((box) => inBox(at, box))) return "Table headings cannot be changed yet";
  return undefined;
}
