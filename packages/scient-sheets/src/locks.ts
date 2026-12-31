import { firstFrom } from "./cellFacts.ts";
import type { WorkbookPackage } from "./package.ts";
import { type CellBox, type CellPoint, inBox, lastRow, parseBox } from "./refs.ts";
import type { Refusal } from "./session.ts";
import { placedRows } from "./sheetCells.ts";
import { children, rootElement, type XmlElement } from "./xml.ts";

/** The cells of a sheet the file does not let anyone write to. */
export interface SheetLocks {
  readonly worksheet: boolean;
  /** Only cells whose style is unlocked take input. */
  readonly guarded: boolean;
  readonly merges: readonly CellBox[];
  readonly arrays: readonly CellBox[];
  readonly headings: readonly CellBox[];
  /** The cells of each filter that is in use, with their headings. */
  readonly filters: readonly CellBox[];
  /** Whether the file hides the cell's row or column. */
  readonly hidden: (at: CellPoint) => boolean;
  /** What hides rows of the box, when any is hidden. On a sheet with a filter it can be that. */
  readonly hiddenRows: (box: CellBox) => "filter" | "hand" | undefined;
}

/** `arrays` are the cells of each formula that fills several. One that fills its own can be replaced like any other. */
export function readLocks(
  source: WorkbookPackage,
  part: string,
  arrays: readonly CellBox[],
): SheetLocks {
  const sheet = source.text(part);
  const root = rootElement(sheet);
  const merges: CellBox[] = [];
  const columns: CellBox[] = [];
  let guarded = false;
  let shownRows = true;
  const add = (to: CellBox[], reference: string | undefined) => {
    const box = reference === undefined ? undefined : parseBox(reference);
    if (box) to.push(box);
  };
  for (const element of children(sheet, root.contentStart, root.contentEnd))
    if (element.name === "sheetProtection") guarded = on(element, "sheet");
    else if (element.name === "mergeCells")
      for (const merge of children(sheet, element.contentStart, element.contentEnd))
        add(merges, merge.attributes.get("ref"));
    else if (element.name === "sheetFormatPr") shownRows = !on(element, "zeroHeight");
    else if (element.name === "cols")
      for (const col of children(sheet, element.contentStart, element.contentEnd)) {
        const [min, max] = ["min", "max"].map((name) => Number(col.attributes.get(name)) - 1);
        if (on(col, "hidden") || Number(col.attributes.get("width") ?? 1) === 0)
          columns.push({ top: 0, bottom: lastRow, left: min ?? 0, right: max ?? 0 });
      }
  const rows = rowsUnlike(sheet, shownRows);
  const inOrder = [...rows].toSorted((a, b) => a - b);
  const filtered = [
    sheet,
    ...source.linked(part, "/table").map((table) => source.text(table)),
  ].some((text) => /<(?:\w+:)?filterColumn\b/.test(text));
  return {
    worksheet: root.name === "worksheet",
    guarded,
    merges,
    arrays,
    headings: tableHeadings(source, part),
    filters: [sheet, ...source.linked(part, "/table").map((table) => source.text(table))].flatMap(
      filterIn,
    ),
    hidden: (at) => rows.has(at.row) === shownRows || columns.some((box) => inBox(at, box)),
    hiddenRows: ({ top, bottom }) => {
      const unlike = firstFrom(inOrder, bottom + 1) - firstFrom(inOrder, top);
      if (shownRows ? unlike === 0 : unlike > bottom - top) return undefined;
      return filtered ? "filter" : "hand";
    },
  };
}

function filterIn(text: string): CellBox[] {
  const root = rootElement(text);
  return [...children(text, root.contentStart, root.contentEnd)].flatMap((element) => {
    if (element.name !== "autoFilter") return [];
    const used = [...children(text, element.contentStart, element.contentEnd)].some(
      (one) => one.name === "filterColumn",
    );
    const box = used ? parseBox(element.attributes.get("ref") ?? "") : undefined;
    return box ? [box] : [];
  });
}

const on = ({ attributes }: XmlElement, name: string) =>
  ["1", "true"].includes(attributes.get(name) ?? "");

/** The hidden rows of a sheet, or the shown ones where rows are hidden unless the file says otherwise. */
function rowsUnlike(sheet: string, shown: boolean): ReadonlySet<number> {
  if (shown && !/<(?:\w+:)?row\s[^>]*\b(?:hidden|ht)\s*=\s*["'](?:1|true|0|0\.0+)["']/.test(sheet))
    return new Set();
  const hides = (row: XmlElement) =>
    on(row, "hidden") || Number(row.attributes.get("ht") ?? 1) === 0;
  return new Set(
    placedRows(sheet).rows.flatMap(({ row, element }) => (hides(element) === shown ? [row] : [])),
  );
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
): Omit<Refusal, "cell"> | undefined {
  if (locks.guarded && !unlocked) return { reason: "The file protects this cell", why: "locked" };
  const follows = locks.merges.some(
    (box) => inBox(at, box) && (at.row !== box.top || at.col !== box.left),
  );
  if (follows) return { reason: "Part of a merged cell", why: "merged-cells" };
  if (locks.arrays.some((box) => inBox(at, box)))
    return { reason: "Part of a formula that fills several cells", why: "array-formula" };
  // Excel calls a file damaged when a heading and its table disagree, and the engine does not rename the table's.
  if (locks.headings.some((box) => inBox(at, box)))
    return { reason: "Table headings cannot be changed yet", why: "table" };
  return undefined;
}
