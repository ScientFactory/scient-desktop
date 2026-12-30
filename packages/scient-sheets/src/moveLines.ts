import { rebuild, readNodes } from "./engineCopy.ts";
import { Dependents, nodeKey } from "./dependents.ts";
import { formulaUses } from "./formulas.ts";
import {
  asksPlace,
  CannotMove,
  type FormulaPlace,
  type LineChange,
  movedBox,
  movedFormula,
  staysWhole,
} from "./lines.ts";
import {
  checkEnd,
  lineMoves,
  type MovedCell,
  movedColumns,
  movedFormulas,
  movedPoint,
  movedRows,
  stays,
  withFormulas,
} from "./moveCells.ts";
import {
  movedAnchor,
  movedBreak,
  movedFilter,
  movedNotes,
  movedPane,
  movedPlace,
  movedSort,
  rewrittenPart,
} from "./moveObjects.ts";
import {
  boxNames,
  movedExtra,
  movedFormats,
  movedValidation,
  ordered,
  readBoxes,
} from "./moveRules.ts";
import { lostColumns, movedTable, type NewCell, usesLost } from "./moveTables.ts";
import { definitionsIn, workbookNames } from "./names.ts";
import type { WorkbookPackage } from "./package.ts";
import {
  boxOf,
  type CellBox,
  cellName,
  type CellPoint,
  inBox,
  lastCol,
  lastRow,
  parseBox,
  parseCell,
} from "./refs.ts";
import { fileSheet, type FileSheet, holdsFormulas, pointKey } from "./results.ts";
import { remade, rewritten, type Visit } from "./rewrite.ts";
import { placedRows, splice } from "./sheetCells.ts";
import { recalculated, withoutChain } from "./writeCells.ts";
import { child, children, encodeXml, rootElement, textOf, type XmlElement } from "./xml.ts";

export interface MovedLines {
  readonly bytes: Uint8Array;
  /** The formulas whose result may be another now, as `nodeKey` names them. The file has none for them. */
  readonly stale: ReadonlySet<string>;
}

/** What a sheet can hold that is moved along here, or that no row or column matters to. */
const known = new Set(
  "sheetPr dimension sheetViews sheetFormatPr cols sheetData sheetCalcPr sheetProtection protectedRanges autoFilter sortState mergeCells phoneticPr conditionalFormatting dataValidations hyperlinks printOptions pageMargins pageSetup headerFooter rowBreaks colBreaks customProperties cellWatches ignoredErrors drawing legacyDrawing legacyDrawingHF picture tableParts extLst".split(
    " ",
  ),
);
const extras = new Set(
  "conditionalFormattings dataValidations sparklineGroups slicerList timelineRefs protectedRanges ignoredErrors id PLV".split(
    " ",
  ),
);
const linked = new Set(
  "hyperlink drawing vmlDrawing comments threadedComment table printerSettings image customProperty slicer timeline".split(
    " ",
  ),
);
const named: Readonly<Record<string, ConstructorParameters<typeof CannotMove>[0]>> = {
  scenarios: "scenarios",
  customSheetViews: "views",
  oleObjects: "controls",
  controls: "controls",
  AlternateContent: "controls",
  oleObject: "controls",
  ctrlProp: "controls",
  control: "controls",
  package: "controls",
  pivotTable: "pivotTable",
  queryTable: "queryTable",
  tableSingleCells: "xml",
};

const kindOf = (type: string) => type.slice(type.lastIndexOf("/") + 1);

/**
 * Adds or deletes rows or columns in a workbook file, and moves everything along that Excel moves. When the workbook has
 * something it cannot move, it throws `CannotMove` and nothing is changed.
 */
export function moveLines(
  source: WorkbookPackage,
  change: LineChange,
  /** Formulas only Excel can work out, as `nodeKey` names them. */
  excels: ReadonlySet<string> = new Set(),
): MovedLines {
  const target = source.sheets[change.sheet];
  if (!target) throw new Error(`The workbook has no sheet ${change.sheet}`);
  checkMovable(source, target.part, target.name);
  const parts = new Map<string, string>();
  const tables = source.linked(target.part, "/table");
  // A table fills its new rows, which takes long when there is no end to them.
  if (tables.length > 0) checkEnd(source.text(target.part), change);
  const lost = tables.flatMap((part) => lostColumns(source.text(part), change) ?? []);
  if (change.axis === "column")
    for (const part of tables)
      if (source.linked(part, "/queryTable").length > 0) throw new CannotMove("queryTable");
  const moveText = (text: string, place: FormulaPlace) => {
    if (usesLost(text, lost)) throw new CannotMove("tableColumn", text);
    return movedFormula(text, change, place);
  };
  const move = (text: string, place: FormulaPlace) => moveText(text, place).text;
  const changed: ChangedCell[] = [];

  for (const [index, { part }] of source.sheets.entries()) {
    const own = index === change.sheet;
    const place = { sheet: target.name, own };
    const text = source.text(part);
    const file: FileSheet = fileSheet(source, part, []);
    const { texts, cells } = movedFormulas(file, own ? lineMoves(change) : stays, (formula) =>
      moveText(formula, place),
    );
    for (const cell of cells) changed.push({ sheet: index, to: index, cell });
    const added: (readonly NewCell[])[] = [];
    for (const table of source.linked(part, "/table"))
      if (own) {
        const moved = movedTable(source.text(table), change, move, { ...place, own });
        parts.set(table, moved.text);
        added.push(moved.cells);
      } else
        parts.set(
          table,
          rewrittenPart(source.text(table), (one) =>
            one.name === "calculatedColumnFormula" || one.name === "totalsRowFormula"
              ? remade(
                  source.text(table),
                  one,
                  {},
                  encodeXml(move(textOf(source.text(table), one), place)),
                )
              : undefined,
          ),
        );
    const fresh = added.flat();
    for (const { at, content } of fresh)
      if (content.kind === "formula") {
        const formula = moveText("", place);
        const before = { at, text: "", box: boxOf(at) };
        changed.push({
          sheet: index,
          to: index,
          cell: { ...formula, text: content.text, before, at, other: true },
        });
      }
    const base = own ? text : withFormulas(file, texts);
    const visit = sheetVisit(base, change, place, moveText, () =>
      movedRows(text, change, texts, new Map(fresh.map((one) => [pointKey(one.at), one]))),
    );
    const next = ordered(rewrittenPart(base, visit));
    if (next !== text) parts.set(part, next);
  }
  moveDrawings(
    source,
    parts,
    (text) => move(text, { sheet: target.name, own: false }),
    new Set(source.linked(target.part, "/drawing")),
    (text, anchor) => movedAnchor(text, anchor, change),
  );
  moveNotes(source, target.part, parts, (cell) => movedPoint(change, cell));
  parts.set(
    source.workbookPart,
    recalculated(
      movedNames(source, change, target.name, move, !holdsFilter(parts.get(target.part) ?? "")),
    ),
  );

  return written(source, parts, changed, excels, (first, last, box) => {
    if (change.sheet < first || change.sheet > last) return { sheet: first, box };
    const moved = first === last && staysWhole(change, box) ? movedBox(change, box) : undefined;
    return moved && { sheet: first, box: moved };
  });
}

/** Where a formula was and is, and what is known about its result. */
export interface ChangedCell {
  readonly sheet: number;
  readonly to: number;
  readonly cell: MovedCell;
}
/** Where the same cells of these sheets are now, or nothing when some are others. */
type Follow = (
  first: number,
  last: number,
  box: CellBox,
) => { readonly sheet: number; readonly box: CellBox } | undefined;

/** The file with these parts, without the results that may be others now. */
export function written(
  source: WorkbookPackage,
  parts: Map<string, string>,
  changed: readonly ChangedCell[],
  excels: ReadonlySet<string>,
  follow: Follow,
): MovedLines {
  const [rest, all] = withoutChain(source, parts);
  const files = new Map([...all].filter(([part, text]) => text !== textIn(source, part)));
  const next: WorkbookPackage = { ...rest, text: (part) => files.get(part) ?? rest.text(part) };
  const stale = withoutResults(source, next, follow, changed, excels, files);
  // With results to put in, it is written once more.
  return { bytes: rebuild(rest, files, stale.size > 0), stale };
}

const holdsFilter = (sheet: string) => /<(?:\w+:)?autoFilter[\s>]/.test(sheet);

const textIn = (source: WorkbookPackage, part: string) =>
  source.parts.has(part) ? source.text(part) : undefined;

/** Refuses what cannot be moved along yet, before anything is. */
export function checkMovable(source: WorkbookPackage, part: string, name: string): void {
  const text = source.text(part);
  const root = rootElement(text);
  if (root.name !== "worksheet") throw new CannotMove("unknown", root.name);
  for (const element of children(text, root.contentStart, root.contentEnd)) {
    const { name: kind } = element;
    if (!known.has(kind)) throw new CannotMove(named[kind] ?? "unknown", kind);
    if (kind === "sheetProtection" && /^(?:1|true)$/.test(element.attributes.get("sheet") ?? ""))
      throw new CannotMove("protected");
    if (kind === "extLst")
      for (const extension of children(text, element.contentStart, element.contentEnd))
        for (const one of children(text, extension.contentStart, extension.contentEnd))
          if (!extras.has(one.name)) throw new CannotMove("unknown", one.name);
  }
  for (const { type } of source.links(part))
    if (!linked.has(kindOf(type)))
      throw new CannotMove(named[kindOf(type)] ?? "unknown", kindOf(type));
  for (const { type, target } of source.links(source.workbookPart)) {
    const kind = kindOf(type);
    if (/^revision/i.test(kind)) throw new CannotMove("tracked");
    if (kind === "volatileDependencies") throw new CannotMove("unknown", kind);
    if (kind === "pivotCacheDefinition" && source.parts.has(target)) {
      const cache = source.text(target);
      const from = child(cache, rootElement(cache), "cacheSource");
      const cells = from && child(cache, from, "worksheetSource");
      if (
        cells?.attributes.has("ref") &&
        cells.attributes.get("sheet")?.toLowerCase() === name.toLowerCase()
      )
        throw new CannotMove("pivotTable");
    }
    if (
      kind === "connections" &&
      source.parts.has(target) &&
      /\scell\s*=/.test(source.text(target))
    )
      throw new CannotMove("queryTable");
  }
  // Buttons and lists on other sheets can keep what is chosen in a cell of this one.
  for (const other of source.sheets)
    for (const control of source.linked(other.part, "/ctrlProp"))
      if ([...rootElement(source.text(control)).attributes].some(([key]) => key.startsWith("fmla")))
        throw new CannotMove("controls");
}

/** What to write in place of a sheet's elements. */
function sheetVisit(
  source: string,
  change: LineChange,
  place: FormulaPlace,
  move: (text: string, place: FormulaPlace) => { readonly text: string },
  rows: () => string,
): Visit {
  const breaks = new Set<number>();
  // Refuses a formula that names a column that goes.
  const checked = (element: XmlElement) => {
    for (const one of children(source, element.contentStart, element.contentEnd))
      if (/^f(?:ormula[12]?)?$/.test(one.name)) move(textOf(source, one), place);
      else checked(one);
  };
  const visit: Visit = (one) => {
    const { name, attributes } = one;
    if (name === "sheetData") return place.own ? rows() : source.slice(one.start, one.end);
    if (name === "conditionalFormatting" || name === "dataValidation") {
      checked(one);
      if (!attributes.has("sqref")) return movedExtra(source, one, change, place);
      return name === "dataValidation"
        ? movedValidation(source, one, change, place)
        : movedFormats(source, one, change, place);
    }
    if (name === "sparkline") return movedExtra(source, one, change, place);
    if (name === "sparklineGroup") {
      const text = rewritten(source, one, (inside) =>
        inside.start === one.start ? undefined : visit(inside),
      );
      return /<(?:\w+:)?sparkline[\s>]/.test(text) ? text : "";
    }
    if (name === "f")
      return remade(source, one, {}, encodeXml(move(textOf(source, one), place).text));
    if (!place.own) return undefined;
    switch (name) {
      case "dimension":
        return movedPlace(source, one, change) || remade(source, one, { ref: "A1" });
      case "sheetView":
        return rewritten(source, one, (pane) =>
          pane.name === "pane" ? movedPane(source, one, pane, change) : undefined,
        );
      case "col":
        return change.axis === "column" ? movedColumns(source, one, change) : undefined;
      case "protectedRange":
      case "ignoredError": {
        if (!attributes.has("sqref")) return movedExtra(source, one, change, place);
        const boxes = readBoxes(attributes.get("sqref") ?? "").flatMap(
          (box) => movedBox(change, box) ?? [],
        );
        return boxes.length === 0 ? "" : remade(source, one, { sqref: boxNames(boxes) });
      }
      case "autoFilter": {
        const box = parseBox(attributes.get("ref") ?? "");
        // Without its headings there is no filter.
        const head = box && movedBox(change, { ...box, bottom: box.top });
        return movedFilter(source, one, change, head && box && movedBox(change, box));
      }
      case "sortState":
        return movedSort(source, one, change);
      case "mergeCell": {
        const box = parseBox(attributes.get("ref") ?? "");
        const next = box && movedBox(change, box);
        if (!next || (next.top === next.bottom && next.left === next.right)) return "";
        return movedPlace(source, one, change);
      }
      case "hyperlink":
        return movedPlace(source, one, change);
      case "cellWatch":
        return movedPlace(source, one, change, "r");
      case "rowBreaks":
      case "colBreaks": {
        if ((name === "rowBreaks") !== (change.axis === "row"))
          return source.slice(one.start, one.end);
        return undefined;
      }
      case "brk":
        return movedBreak(source, one, change, breaks);
      default:
        return undefined;
    }
  };
  return visit;
}

/** What charts and shapes take from cells. `anchored` is for those that lie on the changed sheet. */
export function moveDrawings(
  source: WorkbookPackage,
  parts: Map<string, string>,
  move: (text: string) => string,
  here: ReadonlySet<string> = new Set(),
  anchored?: (text: string, anchor: XmlElement) => string,
): void {
  for (const part of source.parts.keys()) {
    if (!/\.xml$/i.test(part) || source.sheets.some((one) => one.part === part)) continue;
    if (!/\/(?:drawings|charts|chartsheets)\//i.test(`/${part}`) && !here.has(part)) continue;
    const text = source.text(part);
    const next = rewrittenPart(text, (one) => {
      if (
        anchored &&
        here.has(part) &&
        (one.name === "twoCellAnchor" || one.name === "oneCellAnchor")
      ) {
        const anchor = anchored(text, one);
        return rewrittenPart(anchor, linkedText(anchor, move));
      }
      if (one.name === "f" || one.name === "sqref")
        return remade(text, one, {}, encodeXml(move(textOf(text, one))));
      return linkedText(text, move)(one);
    });
    if (next !== text) parts.set(part, next);
  }
}

/** The notes of a sheet, which go with their cells. */
export function moveNotes(
  source: WorkbookPackage,
  sheet: string,
  parts: Map<string, string>,
  to: (cell: CellPoint) => CellPoint | undefined,
): void {
  for (const [type, name] of [
    ["/comments", "comment"],
    ["/threadedComment", "threadedComment"],
  ] as const)
    for (const part of source.linked(sheet, type)) {
      const text = source.text(part);
      parts.set(
        part,
        rewrittenPart(text, (one) => {
          if (one.name !== name) return undefined;
          const cell = parseCell(one.attributes.get("ref") ?? "");
          if (!cell) throw new CannotMove("unknown", name);
          const next = to(cell);
          return next ? remade(text, one, { ref: cellName(next) }) : "";
        }),
      );
    }
  for (const part of source.linked(sheet, "/vmlDrawing")) {
    let text: string;
    try {
      text = movedNotes(source.text(part), to);
    } catch (error) {
      if (error instanceof CannotMove) throw error;
      throw new CannotMove("unknown", part);
    }
    parts.set(part, text);
  }
}

/** A shape can show what a cell holds. */
const linkedText =
  (source: string, move: (text: string) => string): Visit =>
  (one) => {
    const link = one.attributes.get("textlink");
    if (one.name !== "sp" || !link) return undefined;
    return remade(source, one, { textlink: move(link) });
  };

function movedNames(
  source: WorkbookPackage,
  change: LineChange,
  sheet: string,
  move: (text: string, place: FormulaPlace) => string,
  unfiltered: boolean,
): string {
  const text = source.text(source.workbookPart);
  return rewrittenPart(text, (one) => {
    if (one.name === "sheets") return text.slice(one.start, one.end);
    if (one.name !== "definedName") return undefined;
    const before = textOf(text, one);
    const own = Number(one.attributes.get("localSheetId")) === change.sheet;
    // The cells of a filter, which goes with its headings.
    if (own && unfiltered && one.attributes.get("name") === "_xlnm._FilterDatabase") return "";
    const next = move(before, { sheet, own, defined: true });
    return next === before ? undefined : remade(text, one, {}, encodeXml(next));
  });
}

/** Takes the results out of `files` that may be others now, and tells which formulas these are. */
function withoutResults(
  source: WorkbookPackage,
  next: WorkbookPackage,
  follow: Follow,
  cells: readonly ChangedCell[],
  excels: ReadonlySet<string>,
  files: Map<string, string>,
): ReadonlySet<string> {
  const [before, after] = [workbookNames(source), workbookNames(next)];
  const sheets = source.sheets.map(({ name }) => name.toLowerCase());
  const asked = definitionsIn(source).some(asksPlace);
  const same = ({ sheet, to, cell }: ChangedCell) => {
    if (cell.other) return false;
    if (!cell.names) return true;
    if (asked) return false;
    const [was, is] = [
      formulaUses(cell.before.text, undefined, before(sheet)),
      formulaUses(cell.text, undefined, after(to)),
    ];
    if (was.unknown || is.unknown || was.cells.length !== is.cells.length) return false;
    const on = (name: string | undefined, own: number) =>
      name === undefined ? own : sheets.indexOf(name.toLowerCase());
    return was.cells.every((one, index) => {
      const now = is.cells[index];
      const ends = [on(one.sheet, sheet), on(one.last ?? one.sheet, sheet)];
      const went = follow(Math.min(...ends), Math.max(...ends), one.box);
      if (!now || !went || !equalBox(went.box, now.box)) return false;
      return one.last !== undefined || went.sheet === on(now.sheet, to);
    });
  };
  const wrong = new Set(
    cells.flatMap((one) =>
      same(one) ? [] : [nodeKey({ sheet: one.to, box: boxOf(one.cell.at) })],
    ),
  );
  if (wrong.size === 0) return wrong;
  const read = next.sheets.map(({ part }) => fileSheet(next, part, []));
  const nodes = readNodes(next, read);
  const starts = [...nodes.values()].filter((node) => wrong.has(node.key));
  const reached = new Dependents(
    nodes.values(),
    next.sheets.map((sheet) => sheet.name),
  ).reached(starts, () => false);
  const stale = new Set([...wrong, ...[...reached].map(nodeKey)]);
  const left = new Set(
    cells.flatMap(({ sheet, to, cell }) =>
      excels.has(nodeKey({ sheet, box: boxOf(cell.before.at) }))
        ? [nodeKey({ sheet: to, box: boxOf(cell.at) })]
        : [],
    ),
  );
  for (const [index, { part }] of next.sheets.entries()) {
    const here = [...nodes.values()].filter((node) => node.sheet === index && stale.has(node.key));
    const text = next.text(part);
    if (here.length === 0 || !holdsFormulas(text)) continue;
    const places = new Map(
      here.map((node) => [pointKey({ row: node.box.top, col: node.box.left }), node]),
    );
    const arrays = here.filter(({ box }) => box.top !== box.bottom || box.left !== box.right);
    const edits: { start: number; end: number; text: string }[] = [];
    for (const { cells: row } of placedRows(text).rows)
      for (const { at, element } of row) {
        const node = places.get(pointKey(at)) ?? arrays.find(({ box }) => inBox(at, box));
        if (node)
          edits.push({
            start: element.start,
            end: element.end,
            text: withoutResult(text, element, left.has(node.key)),
          });
      }
    files.set(part, splice(text, edits));
  }
  return stale;
}

const equalBox = (a: CellBox, b: CellBox) =>
  a.top === b.top && a.left === b.left && a.bottom === b.bottom && a.right === b.right;

function withoutResult(source: string, cell: XmlElement, left: boolean): string {
  let content = "";
  for (const one of children(source, cell.contentStart, cell.contentEnd))
    if (one.name !== "v" && one.name !== "is") content += source.slice(one.start, one.end);
  // Written so, it tells that the result was left to Excel.
  return remade(source, cell, { t: left && content !== "" ? "str" : undefined }, content);
}

/** Whether there is room for more lines in a sheet at all. */
export const fits = ({ axis, at, count }: LineChange): boolean =>
  count > 0 && at >= 0 && at + count - 1 <= (axis === "row" ? lastRow : lastCol);
