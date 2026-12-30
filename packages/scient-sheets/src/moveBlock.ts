import {
  type Block,
  blockFormula,
  type BlockMove,
  type BlockPlace,
  contains,
  shifted,
  touches,
} from "./blocks.ts";
import { CannotMove, shiftFormula, token } from "./lines.ts";
import { readLocks } from "./locks.ts";
import { filled, movedCell, movedFormulas, withFormulas } from "./moveCells.ts";
import {
  type ChangedCell,
  checkMovable,
  type MovedLines,
  moveDrawings,
  moveNotes,
  written,
} from "./moveLines.ts";
import { rewrittenPart } from "./moveObjects.ts";
import { boxNames, ordered, readBoxes, within, withTexts } from "./moveRules.ts";
import { shapeOf } from "./moveTables.ts";
import type { WorkbookPackage } from "./package.ts";
import { boxName, type CellBox, type CellPoint, cellName, inBox, parseBox } from "./refs.ts";
import { fileSheet, type FileSheet } from "./results.ts";
import { type Attributes, remade, retagged, rewritten, type Visit } from "./rewrite.ts";
import { placedRows, splice } from "./sheetCells.ts";
import { recalculated } from "./writeCells.ts";
import { child, children, encodeXml, rootElement, textOf, type XmlElement } from "./xml.ts";

/** What is written on the other sheet, by the element that holds it. */
type Added = Map<
  "mergeCells" | "conditionalFormatting" | "dataValidations" | "hyperlinks",
  string[]
>;

/**
 * Moves cells that were cut to another place in the workbook file, over what is there, with all that points at them.
 * When there is something it cannot move, it throws `CannotMove` and nothing is changed.
 */
export function moveBlock(
  source: WorkbookPackage,
  { sheet: first, box, to: target }: BlockMove,
  /** Formulas only Excel can work out, as `nodeKey` names them. */
  excels: ReadonlySet<string> = new Set(),
): MovedLines {
  const by = { rows: target.at.row - box.top, columns: target.at.col - box.left };
  const block: Block = {
    from: { sheet: first, box },
    to: { sheet: target.sheet, box: shifted(box, by) },
    by,
    sheets: source.sheets.map(({ name }) => name),
    names: ownNames(source, [first, target.sheet]),
  };
  const { from, to } = block;
  const [start, end] = [source.sheets[from.sheet], source.sheets[to.sheet]];
  if (!start || !end) throw new Error("The workbook has no such sheet");
  for (const { part, name } of new Set([start, end])) checkMovable(source, part, name);
  const elsewhere = start !== end;
  const parts = new Map<string, string>();
  const tables = movingTables(source, block);
  const leaves = (sheet: number, cell: CellPoint) => sheet === from.sheet && inBox(cell, from.box);
  const lost = (sheet: number, cell: CellPoint) =>
    !leaves(sheet, cell) && sheet === to.sheet && inBox(cell, to.box);
  const goes = (sheet: number) => (cell: CellPoint) =>
    leaves(sheet, cell) ? moved(cell, by) : lost(sheet, cell) ? undefined : cell;

  const files = source.sheets.map(({ part }) => fileSheet(source, part, []));
  const fills = files[from.sheet]?.formulas.some(
    ({ fills, box: cells }) => fills !== "cell" && touches(from.box, cells),
  );
  const changed: ChangedCell[] = [];
  const texts = files.map((file, sheet) => {
    const whole = (cells: CellBox) => sheet === from.sheet && contains(from.box, cells);
    const taken = (cells: CellBox) => sheet === from.sheet && touches(from.box, cells);
    const covered = (cells: CellBox) => sheet === to.sheet && touches(to.box, cells);
    const result = movedFormulas(
      file,
      {
        at: goes(sheet),
        box: (cells) => (whole(cells) ? shifted(cells, by) : cells),
        parts: (cells) =>
          !whole(cells) && (taken(cells) || (covered(cells) && !contains(to.box, cells))),
        near: (cells) => taken(cells) || covered(cells),
        // Cells that share a formula cannot have one between them that fills several.
        apart: (cell, group) => leaves(sheet, cell) || (fills === true && covered(group)),
      },
      (text, cell) =>
        blockFormula(text, block, {
          sheet,
          moves: leaves(sheet, cell),
          tabled: tables.some((table) => inBox(cell, table)),
        }),
    );
    for (const cell of result.cells)
      changed.push({ sheet, to: leaves(sheet, cell.before.at) ? to.sheet : sheet, cell });
    return result.texts;
  });

  const added: Added = new Map();
  const placed = new Map<number, Placed>();
  const rowsOf = (sheet: number): Placed => {
    const known = placed.get(sheet) ?? placedRows(files[sheet]?.source ?? "");
    placed.set(sheet, known);
    return known;
  };
  const cells = incoming(files[from.sheet], rowsOf(from.sheet), texts[from.sheet], block);
  checkHidden(source, block, rowsOf, leaves);
  // What goes to another sheet is found on its own first.
  const order = [...source.sheets.keys()].toSorted(
    (a, b) => Number(b === from.sheet) - Number(a === from.sheet),
  );
  for (const sheet of order) {
    const [file, formulas, part] = [files[sheet], texts[sheet], source.sheets[sheet]?.part];
    if (!file || !formulas || part === undefined) continue;
    for (const table of source.linked(part, "/table"))
      parts.set(table, movedTable(source.text(table), block, sheet));
    const near = sheet === from.sheet || sheet === to.sheet;
    const rows = near
      ? movedRows(file.source, formulas, goes(sheet), leaves.bind(undefined, sheet), {
          placed: rowsOf(sheet),
          come: sheet === to.sheet ? cells : new Map(),
        })
      : undefined;
    const base = near ? file.source : withFormulas(file, formulas);
    let next = rewrittenPart(base, sheetVisit(base, block, sheet, rows, added));
    if (elsewhere && sheet === to.sheet) next = withAdded(next, added);
    next = ordered(next);
    if (next !== file.source) parts.set(part, next);
    if (near) moveNotes(source, part, parts, notes(sheet));
  }
  function notes(sheet: number) {
    return (cell: CellPoint) => {
      if (elsewhere && leaves(sheet, cell)) throw new CannotMove("note");
      return goes(sheet)(cell);
    };
  }
  const outside = (text: string) => blockFormula(text, block, { sheet: undefined }).text;
  moveDrawings(source, parts, outside);
  parts.set(source.workbookPart, recalculated(movedNames(source, block)));

  return written(source, parts, changed, excels, (one, last, cells) => {
    const hit = [from, to].some(
      ({ sheet, box: area }) => sheet >= one && sheet <= last && touches(area, cells),
    );
    if (!hit) return { sheet: one, box: cells };
    const whole = one === last && one === from.sheet && contains(from.box, cells);
    return whole ? { sheet: to.sheet, box: shifted(cells, by) } : undefined;
  });
}

const moved = ({ row, col }: CellPoint, by: Block["by"]): CellPoint => ({
  row: row + by.rows,
  col: col + by.columns,
});

/** The names that only one of these sheets knows. */
function ownNames(source: WorkbookPackage, sheets: readonly number[]): ReadonlySet<string> {
  const names = new Set<string>();
  rewrittenPart(source.text(source.workbookPart), (one) => {
    const name = one.attributes.get("name");
    if (one.name === "definedName" && sheets.includes(Number(one.attributes.get("localSheetId"))))
      if (name !== undefined) names.add(name.toLowerCase());
    return undefined;
  });
  return names;
}

/** The tables that lie in the cells that move. Refuses to take one apart. */
function movingTables(source: WorkbookPackage, { from, to }: Block): CellBox[] {
  const on = (sheet: number) =>
    source
      .linked(source.sheets[sheet]?.part ?? "", "/table")
      .map((part) => shapeOf(source.text(part)));
  const heads = ({ box, body }: ReturnType<typeof shapeOf>) =>
    [
      { ...box, bottom: body.top - 1 },
      { ...box, top: body.bottom + 1 },
    ].filter((one) => one.top <= one.bottom);
  const moving: CellBox[] = [];
  for (const table of on(from.sheet))
    if (contains(from.box, table.box)) {
      if (from.sheet !== to.sheet) throw new CannotMove("table");
      moving.push(table.box);
    } else if (heads(table).some((one) => touches(from.box, one))) throw new CannotMove("table");
  for (const table of on(to.sheet)) {
    if (from.sheet === to.sheet && contains(from.box, table.box)) continue;
    const other = moving.length > 0 ? [table.box] : heads(table);
    if (other.some((one) => touches(to.box, one))) throw new CannotMove("table");
  }
  return moving;
}

function movedTable(source: string, block: Block, sheet: number): string {
  const { box, body } = shapeOf(source);
  const moves = sheet === block.from.sheet && contains(block.from.box, box);
  const over = { rows: Math.max(0, body.bottom - body.top), columns: 0 };
  const visit: Visit = (one) => {
    const formula = (place: Partial<BlockPlace>) => {
      const text = textOf(source, one);
      const next = blockFormula(text, block, { sheet, moves, tabled: moves, ...place }).text;
      return remade(source, one, {}, encodeXml(next));
    };
    if (one.name === "calculatedColumnFormula") return formula({ over });
    if (one.name === "totalsRowFormula") return formula({});
    const cells = moves ? parseBox(one.attributes.get("ref") ?? "") : undefined;
    if (!cells) return undefined;
    const tag = source.slice(one.start, one.contentStart);
    const next = retagged(tag, { ref: boxName(shifted(cells, block.by)) });
    if (one.contentStart === one.end) return next;
    let content = "";
    let at = one.contentStart;
    for (const inside of children(source, one.contentStart, one.contentEnd)) {
      content += source.slice(at, inside.start) + rewritten(source, inside, visit);
      at = inside.end;
    }
    return next + content + source.slice(at, one.end);
  };
  return rewrittenPart(source, visit);
}

/** Nothing goes out of sight, and nothing that is there is lost without being seen. */
function checkHidden(
  source: WorkbookPackage,
  { from, to, by }: Block,
  rowsOf: (sheet: number) => Placed,
  leaves: (sheet: number, cell: CellPoint) => boolean,
): void {
  const [before, after] = [from, to].map(({ sheet }) => {
    const part = source.sheets[sheet]?.part ?? "";
    return { rows: rowsOf(sheet).rows, locks: readLocks(source, part, []) };
  });
  if (!before || !after) return;
  const filledIn = (rows: typeof before.rows, box: CellBox) =>
    rows
      .filter(({ row }) => row >= box.top && row <= box.bottom)
      .flatMap(({ cells }) => cells)
      .filter(({ at, element }) => inBox(at, box) && element.contentStart !== element.contentEnd)
      .map(({ at }) => at);
  const gone = filledIn(before.rows, from.box)
    .filter((at) => !before.locks.hidden(at))
    .map((at) => moved(at, by));
  const lost = filledIn(after.rows, to.box).filter((at) => !leaves(to.sheet, at));
  const [cell] = [...lost, ...gone].filter(after.locks.hidden);
  if (cell) throw new CannotMove("hidden", cellName(cell));
}

type Placed = ReturnType<typeof placedRows>;
type NewCells = Map<number, { readonly col: number; readonly text: string }[]>;

/** The cells that move, written for the rows they come to. */
function incoming(
  file: FileSheet | undefined,
  placed: Placed,
  formulas: ReadonlyMap<number, string> = new Map(),
  { from, by }: Block,
): NewCells {
  const rows: NewCells = new Map();
  if (!file) return rows;
  for (const { row, cells } of placed.rows) {
    const taken = cells.filter(({ at }) => inBox(at, from.box));
    if (taken.length === 0) continue;
    rows.set(
      row + by.rows,
      taken.map((cell) => {
        const at = moved(cell.at, by);
        return { col: at.col, text: movedCell(file.source, cell, at, formulas) };
      }),
    );
  }
  return rows;
}

interface MovedRows {
  readonly text: string;
  /** All cells the sheet has now. */
  readonly used: CellBox | undefined;
}

function movedRows(
  source: string,
  formulas: ReadonlyMap<number, string>,
  goes: (cell: CellPoint) => CellPoint | undefined,
  leaves: (cell: CellPoint) => boolean,
  { placed, come }: { readonly placed: Placed; readonly come: NewCells },
): MovedRows {
  const { data, rows } = placed;
  if (!data) throw new CannotMove("unknown", "sheetData");
  const prefix = /^<((?:[^\s/>:]+:)?)/.exec(source.slice(data.start, data.start + 100))?.[1] ?? "";
  if ([...come.values()].some(([one]) => one && !one.text.startsWith(`<${prefix}c`)))
    throw new CannotMove("unknown", "sheetData");
  let used: CellBox | undefined;
  const pieces: string[] = [];
  const next = [...come.keys()].toSorted((a, b) => a - b);
  const add = (row: number, tag: string, cells: { col: number; text: string }[]) => {
    const [first, last] = [cells[0]?.col, cells.at(-1)?.col];
    if (first !== undefined && last !== undefined)
      used = {
        top: used?.top ?? row,
        left: Math.min(used?.left ?? first, first),
        bottom: row,
        right: Math.max(used?.right ?? last, last),
      };
    pieces.push(filled(tag, cells.map(({ text }) => text).join(""), prefix));
  };
  const before = (row: number) => {
    while (next[0] !== undefined && next[0] < row) {
      const at = next.shift() ?? 0;
      add(at, `<${prefix}row r="${at + 1}">`, come.get(at) ?? []);
    }
  };
  for (const { row, element, cells } of rows) {
    before(row);
    if (next[0] === row) next.shift();
    const stay = cells.filter(({ at }) => !leaves(at) && goes(at));
    const tag = retagged(source.slice(element.start, element.contentStart), {
      r: String(row + 1),
      ...(stay.length < cells.length || come.has(row) ? { spans: undefined } : {}),
    });
    const kept = stay.map((cell) => ({
      col: cell.at.col,
      text: movedCell(source, cell, cell.at, formulas),
    }));
    add(
      row,
      tag,
      [...kept, ...(come.get(row) ?? [])].toSorted((a, b) => a.col - b.col),
    );
  }
  before(Infinity);
  return { text: remade(source, data, {}, pieces.join("")), used };
}

/** What to write in place of a sheet's elements. */
function sheetVisit(
  source: string,
  block: Block,
  sheet: number,
  rows: MovedRows | undefined,
  added: Added,
): Visit {
  const { from, to, by } = block;
  const elsewhere = from.sheet !== to.sheet;
  const holes = [from, to].flatMap((one) => (one.sheet === sheet ? [one.box] : []));
  /** The cells that stay, and those that move as they were. */
  const parted = (boxes: readonly CellBox[]) => ({
    stay: boxes.flatMap((box) => holes.reduce((left, hole) => left.flatMap(without(hole)), [box])),
    gone: sheet === from.sheet ? boxes.flatMap((box) => shared(box, from.box)) : [],
  });
  const formulasFor = (
    texts: readonly string[],
    all: readonly CellBox[],
    boxes: readonly CellBox[],
    moves: boolean,
  ) => {
    const [base, own] = [around(all), around(boxes)];
    const away = { rows: own.top - base.top, columns: own.left - base.left };
    const over = { rows: own.bottom - own.top, columns: own.right - own.left };
    return texts.map(
      (text) => blockFormula(shiftFormula(text, away), block, { sheet, moves, over }).text,
    );
  };
  /** The element once for the cells that stay and once for those that move, here or on the other sheet. */
  const both = (
    boxes: readonly CellBox[],
    holder: "conditionalFormatting" | "dataValidations" | "hyperlinks",
    make: (cells: readonly CellBox[], moves: boolean, alone: boolean) => string,
  ) => {
    const { stay, gone } = parted(boxes);
    const alone = stay.length === 0 || gone.length === 0;
    const left = stay.length > 0 ? make(stay, false, alone) : "";
    if (gone.length === 0) return left;
    const text = make(gone, true, alone && !elsewhere);
    if (!elsewhere) return left + text;
    added.set(holder, [...(added.get(holder) ?? []), text]);
    return left;
  };
  const placed = (cells: readonly CellBox[], moves: boolean) =>
    moves ? cells.map((box) => shifted(box, by)) : cells;

  const formats = (one: XmlElement) => {
    const boxes = readBoxes(one.attributes.get("sqref") ?? "");
    return both(boxes, "conditionalFormatting", (cells, moves, alone) => {
      const read = (texts: readonly string[]) => {
        const next = formulasFor(texts, boxes, cells, moves);
        // Written like this, a rule cannot take values from another sheet.
        if (next.some((text, index) => sheetsIn(text) > sheetsIn(texts[index] ?? "")))
          throw new CannotMove("rule");
        return next;
      };
      let content = "";
      for (const rule of children(source, one.contentStart, one.contentEnd)) {
        if (rule.name !== "cfRule") {
          content += source.slice(rule.start, rule.end);
          continue;
        }
        if (!alone && child(source, rule, "extLst")) throw new CannotMove("rule");
        const inside = [...within(source, rule, new Set(["formula"]))];
        const priority = rule.attributes.get("priority") ?? "1";
        content += withTexts(source, rule, inside, read(inside.map((f) => textOf(source, f))), {
          priority: moves && !alone && !elsewhere ? `${priority}.1` : priority,
        }).replace(
          /(<(?:\w+:)?cfvo\s[^>]*?\sval=")([^"]*)"/g,
          (_, tag: string, value: string) => `${tag}${read([value])[0] ?? value}"`,
        );
      }
      return remade(source, one, { sqref: boxNames(placed(cells, moves)) }, content);
    });
  };
  const validation = (one: XmlElement) => {
    const boxes = readBoxes(one.attributes.get("sqref") ?? "");
    const inside = [...within(source, one, new Set(["formula1", "formula2"]))];
    const texts = inside.map((formula) => textOf(source, formula));
    return both(boxes, "dataValidations", (cells, moves) =>
      withTexts(source, one, inside, formulasFor(texts, boxes, cells, moves), {
        sqref: boxNames(placed(cells, moves)),
      }),
    );
  };
  /** What newer versions of Excel keep apart: its cells and formulas are written as elements. */
  const extra = (one: XmlElement) => {
    const inside = [...within(source, one, new Set(["f", "sqref"]))];
    const names = inside.find(({ name }) => name === "sqref");
    if (!names) throw new CannotMove("unknown", one.name);
    const boxes = readBoxes(textOf(source, names));
    const { stay, gone } = parted(boxes);
    if (gone.length > 0 && (elsewhere || stay.length > 0)) throw new CannotMove("rule");
    const [cells, moves] = gone.length > 0 ? [gone, true] : [stay, false];
    if (cells.length === 0) return "";
    const texts = inside.map((part) => {
      if (part === names) return boxNames(placed(cells, moves));
      return formulasFor([textOf(source, part)], boxes, cells, moves)[0] ?? "";
    });
    return withTexts(source, one, inside, texts);
  };
  const link = (one: XmlElement) => {
    const box = parseBox(one.attributes.get("ref") ?? "");
    if (!box) throw new CannotMove("unknown", one.name);
    return both([box], "hyperlinks", (cells, moves) => {
      if (moves && elsewhere && [...one.attributes.keys()].some((name) => /(?:^|:)id$/.test(name)))
        throw new CannotMove("link");
      return placed(cells, moves)
        .map((cell) => remade(source, one, { ref: boxName(cell) }))
        .join("");
    });
  };
  const merge = (one: XmlElement) => {
    const box = parseBox(one.attributes.get("ref") ?? "");
    if (!box) throw new CannotMove("unknown", one.name);
    const text = (attributes: Attributes) => remade(source, one, attributes);
    if (sheet === from.sheet && contains(from.box, box)) {
      const next = text({ ref: boxName(shifted(box, by)) });
      if (!elsewhere) return next;
      added.set("mergeCells", [...(added.get("mergeCells") ?? []), next]);
      return "";
    }
    if (sheet === to.sheet && contains(to.box, box)) return "";
    if (holes.some((hole) => touches(hole, box))) throw new CannotMove("merged");
    return text({});
  };

  const visit: Visit = (one) => {
    const { name, attributes } = one;
    switch (name) {
      case "sheetData":
        return rows?.text ?? source.slice(one.start, one.end);
      case "dimension":
        return rows
          ? remade(source, one, { ref: rows.used ? boxName(rows.used) : "A1" })
          : undefined;
      case "conditionalFormatting":
        return attributes.has("sqref") ? formats(one) : extra(one);
      case "dataValidation":
        return attributes.has("sqref") ? validation(one) : extra(one);
      case "sparkline":
        return extra(one);
      case "sparklineGroup": {
        const text = rewritten(source, one, (inside) =>
          inside.start === one.start ? undefined : visit(inside),
        );
        return /<(?:\w+:)?sparkline[\s>]/.test(text) ? text : "";
      }
      case "f":
        return remade(
          source,
          one,
          {},
          encodeXml(blockFormula(textOf(source, one), block, { sheet }).text),
        );
      case "autoFilter": {
        const box = parseBox(attributes.get("ref") ?? "");
        if (sheet === from.sheet && box && contains(from.box, { ...box, bottom: box.top }))
          throw new CannotMove("filter");
        return undefined;
      }
      case "mergeCell":
        return merge(one);
      case "hyperlink":
        return link(one);
      default:
        return undefined;
    }
  };
  return visit;
}

const sheetsIn = (formula: string): number =>
  [...formula.matchAll(token)].filter(({ groups }) => groups?.named !== undefined).length;

const around = (boxes: readonly CellBox[]): CellBox => ({
  top: Math.min(...boxes.map((box) => box.top)),
  left: Math.min(...boxes.map((box) => box.left)),
  bottom: Math.max(...boxes.map((box) => box.bottom)),
  right: Math.max(...boxes.map((box) => box.right)),
});

const shared = (a: CellBox, b: CellBox): CellBox[] =>
  touches(a, b)
    ? [
        {
          top: Math.max(a.top, b.top),
          left: Math.max(a.left, b.left),
          bottom: Math.min(a.bottom, b.bottom),
          right: Math.min(a.right, b.right),
        },
      ]
    : [];

/** The cells around the hole. */
const without =
  (hole: CellBox) =>
  (box: CellBox): CellBox[] => {
    const [cut] = shared(box, hole);
    if (!cut) return [box];
    return [
      { ...box, bottom: cut.top - 1 },
      { ...cut, left: box.left, right: cut.left - 1 },
      { ...cut, left: cut.right + 1, right: box.right },
      { ...box, top: cut.bottom + 1 },
    ].filter((one) => one.top <= one.bottom && one.left <= one.right);
  };

/** In the order the elements of a sheet have to stand in, those that can come before the ones that are added. */
const earlier =
  "sheetPr dimension sheetViews sheetFormatPr cols sheetData sheetCalcPr sheetProtection protectedRanges scenarios autoFilter sortState dataConsolidate customSheetViews mergeCells phoneticPr conditionalFormatting dataValidations hyperlinks".split(
    " ",
  );

/** The sheet with what came from the other one. */
function withAdded(sheet: string, added: Added): string {
  let text = sheet;
  for (const [name, all] of added) {
    const root = rootElement(text);
    const prefix = /^<((?:[^\s/>:]+:)?)/.exec(text.slice(root.start, root.start + 100))?.[1] ?? "";
    // Excel gives new ones a number like this itself.
    const pieces = all.map((one) => one.replace(/\s(?:\w+:)?uid="[^"]*"/g, ""));
    const fresh = pieces.join("");
    const known = new Set(["xml:", "xmlns:"]);
    for (const [, one] of `${[...root.attributes.keys()].join("=")}=${fresh}`.matchAll(
      /xmlns:([\w.-]+)=/g,
    ))
      known.add(`${one}:`);
    const elements = [...fresh.matchAll(/<([\w.-]+:)?\w/g)].map(([, one = ""]) => one);
    const attributes = [...fresh.matchAll(/\s([\w.-]+:)[\w.-]+="/g)].map(([, one = ""]) => one);
    if (
      elements.some((one) => one !== prefix && !known.has(one)) ||
      attributes.some((one) => !known.has(one))
    )
      throw new CannotMove("unknown", name);
    const holder = name === "conditionalFormatting" ? undefined : child(text, root, name);
    let content = fresh;
    if (name === "conditionalFormatting") {
      // They come after the rules that are there.
      const rules = /(<(?:\w+:)?cfRule\s[^>]*?priority=")(\d+)/g;
      const last = Math.max(0, ...[...text.matchAll(rules)].map((one) => Number(one[2])));
      content = content.replace(rules, (_, tag: string, own: string) => tag + (Number(own) + last));
    }
    if (holder) {
      const whole = text.slice(holder.contentStart, holder.contentEnd) + content;
      const count = holder.attributes.has("count")
        ? { count: String([...children(whole)].length) }
        : {};
      const next = remade(text, holder, count, whole);
      text = splice(text, [{ start: holder.start, end: holder.end, text: next }]);
      continue;
    }
    let place = root.contentStart;
    const before = new Set(earlier.slice(0, earlier.indexOf(name) + 1));
    for (const one of children(text, root.contentStart, root.contentEnd))
      if (before.has(one.name)) place = one.end;
    if (name !== "conditionalFormatting")
      content = `<${prefix}${name}${name === "hyperlinks" ? "" : ` count="${pieces.length}"`}>${content}</${prefix}${name}>`;
    text = splice(text, [{ start: place, end: place, text: content }]);
  }
  return text;
}

function movedNames(source: WorkbookPackage, block: Block): string {
  const text = source.text(source.workbookPart);
  return rewrittenPart(text, (one) => {
    if (one.name === "sheets") return text.slice(one.start, one.end);
    if (one.name !== "definedName") return undefined;
    const name = one.attributes.get("name") ?? "";
    const before = textOf(text, one);
    // What is printed or filtered on a sheet cannot be on another one.
    if (/^_xlnm\./.test(name) && block.from.sheet !== block.to.sheet) return undefined;
    if (name === "_xlnm._FilterDatabase") return undefined;
    const next = blockFormula(before, block, { sheet: undefined, defined: true }).text;
    return next === before ? undefined : remade(text, one, {}, encodeXml(next));
  });
}
