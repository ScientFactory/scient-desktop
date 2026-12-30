import type { FileSheet } from "./results.ts";
import {
  CannotMove,
  isDeleted,
  type LineChange,
  movedBox,
  type MovedFormula,
  movedLine,
  movedSpan,
  shiftFormula,
  spanOf,
  staysWhole,
} from "./lines.ts";
import {
  boxName,
  boxOf,
  type CellBox,
  type CellPoint,
  cellName,
  lastCol,
  lastRow,
  parseBox,
} from "./refs.ts";
import { pointKey } from "./results.ts";
import { remade, retagged } from "./rewrite.ts";
import { type PlacedCell, type PlacedRow, placedRows, splice } from "./sheetCells.ts";
import { encodeXml, type XmlElement } from "./xml.ts";

/** A formula of the changed file, and what is known about its result. */
export interface MovedCell extends MovedFormula {
  readonly before: { readonly at: CellPoint; readonly text: string; readonly box: CellBox };
  readonly at: CellPoint;
}

/** Where the cells of a sheet go. */
export interface CellMoves {
  /** Nothing for a cell that is deleted or overwritten. */
  readonly at: (cell: CellPoint) => CellPoint | undefined;
  readonly box: (box: CellBox) => CellBox | undefined;
  /** Whether cells that one formula fills are parted or changed. */
  readonly parts: (box: CellBox) => boolean;
  /** Whether what lies here can be moved at all along with a what-if table. */
  readonly near: (box: CellBox) => boolean;
  /** It does not stay with the others that share its formula, which are in these cells. */
  readonly apart: (cell: CellPoint, group: CellBox) => boolean;
}

export const stays: CellMoves = {
  at: (cell) => cell,
  box: (box) => box,
  parts: () => false,
  near: () => false,
  apart: () => false,
};
export const lineMoves = (change: LineChange): CellMoves => ({
  at: (cell) => movedPoint(change, cell),
  box: (box) => movedBox(change, box),
  parts: (box) => cuts(change, box),
  near: () => true,
  apart: () => false,
});

/** Where a cell goes, or nothing when it is deleted or falls off the sheet. */
export function movedPoint(change: LineChange, at: CellPoint): CellPoint | undefined {
  const line = change.axis === "row" ? at.row : at.col;
  if (isDeleted(change, line)) return undefined;
  const next = movedLine(change, line);
  if (next > (change.axis === "row" ? lastRow : lastCol)) return undefined;
  return change.axis === "row" ? { ...at, row: next } : { ...at, col: next };
}

/** The new text of each formula on a sheet, by where its element starts. */
export function movedFormulas(
  { source, formulas, firsts }: FileSheet,
  moves: CellMoves,
  move: (text: string, at: CellPoint) => MovedFormula,
): { readonly texts: ReadonlyMap<number, string>; readonly cells: readonly MovedCell[] } {
  const texts = new Map<number, string>();
  const cells: MovedCell[] = [];
  /** The cell that holds the text of a shared formula from now on. */
  const leaders = new Map<string, { at: CellPoint; text: string }>();
  const kept = formulas.flatMap((one) => {
    const at = moves.at(one.at);
    if (one.fills === "dataTable" && [one.box, ...inputs(one.element)].some(moves.near))
      throw new CannotMove("whatIf", cellName(one.at));
    if (one.fills === "array" && moves.parts(one.box))
      throw new CannotMove("arrayFormula", boxName(one.box));
    if (!at || one.fills === "dataTable") return [];
    const first = one.shared === undefined ? undefined : firsts.get(one.shared);
    const from = one.text === "" && first ? first : one;
    const text = shiftFormula(from.text, {
      rows: one.at.row - from.at.row,
      columns: one.at.col - from.at.col,
    });
    const box = moves.box(one.box);
    if (!box) return [];
    const moved = move(text, one.at);
    cells.push({ ...moved, before: { at: one.at, text, box: one.box }, at });
    const group = parseBox(first?.element.attributes.get("ref") ?? "") ?? one.box;
    const shared = moves.apart(one.at, group) ? undefined : one.shared;
    return [{ one, at, box, shared, text: moved.text, leads: first === one }];
  });
  /** All cells that share it. */
  const groups = new Map<string, CellBox>();
  for (const { shared, at, text, leads } of kept) {
    if (shared === undefined) continue;
    if (leads || !leaders.has(shared)) leaders.set(shared, { at, text });
    const { top, left, bottom, right } = groups.get(shared) ?? boxOf(at);
    groups.set(shared, {
      top: Math.min(top, at.row),
      left: Math.min(left, at.col),
      bottom: Math.max(bottom, at.row),
      right: Math.max(right, at.col),
    });
  }
  const alone = { t: undefined, si: undefined, ref: undefined };
  for (const { one, at, box, shared, text } of kept) {
    const { element } = one;
    let next: string;
    const leader = shared === undefined ? undefined : leaders.get(shared);
    if (shared !== undefined && leader) {
      if (leader.at === at) {
        const ref = boxName(groups.get(shared) ?? box);
        next = remade(source, element, { ref }, encodeXml(text));
      } else {
        const by = { rows: at.row - leader.at.row, columns: at.col - leader.at.col };
        if (shiftFormula(leader.text, by) === text) {
          if (one.text === "") continue;
          next = remade(source, element, {}, encodeXml(text));
        } else next = remade(source, element, alone, encodeXml(text));
      }
    } else if (one.shared !== undefined) next = remade(source, element, alone, encodeXml(text));
    else {
      const ref = one.fills === "array" ? { ref: boxName(box) } : {};
      next = remade(source, element, ref, encodeXml(text));
      if (text === one.text && boxName(box) === boxName(one.box)) continue;
    }
    if (next !== source.slice(element.start, element.end)) texts.set(element.start, next);
  }
  return { texts, cells };
}

/** The cells that a what-if table puts its values in. */
const inputs = ({ attributes }: XmlElement): CellBox[] =>
  ["r1", "r2"].flatMap((name) => parseBox(attributes.get(name) ?? "") ?? []);

/** Whether the change goes through the middle of these cells. */
function cuts(change: LineChange, box: CellBox): boolean {
  const span = spanOf(change.axis, box);
  if (span[0] === span[1]) return false;
  return movedSpan(change, span) !== undefined && !staysWhole(change, box);
}

/** What stands in a cell of a new line. */
export type NewContent =
  | { readonly kind: "formula"; readonly text: string }
  | { readonly kind: "text"; readonly text: string };

/** What falls off the end of the sheet would be lost. */
function notLost({ element, at }: PlacedCell): void {
  if (element.contentStart !== element.contentEnd) throw new CannotMove("end", cellName(at));
}
export function checkEnd(source: string, change: LineChange): void {
  if (change.kind === "remove") return;
  for (const { cells } of placedRows(source).rows)
    for (const cell of cells) if (!movedPoint(change, cell.at)) notLost(cell);
}

/** A cell as it is written in another place, with the new text of its formula. */
export function movedCell(
  source: string,
  { element }: PlacedCell,
  to: CellPoint,
  formulas: ReadonlyMap<number, string>,
): string {
  const tag = source.slice(element.start, element.contentStart);
  const name = cellName(to);
  const next = element.attributes.get("r") === name ? tag : retagged(tag, { r: name });
  if (element.contentStart === element.end) return next;
  const inside = source.slice(element.contentStart, element.end);
  if (formulas.size === 0 || !inside.includes("<")) return next + inside;
  const start = source.indexOf("<", element.contentStart);
  for (let place = start; place >= 0 && place < element.contentEnd;) {
    const text = formulas.get(place);
    if (text !== undefined) {
      const end = endOf(source, place);
      return (
        next + source.slice(element.contentStart, place) + text + source.slice(end, element.end)
      );
    }
    place = source.indexOf("<", place + 1);
  }
  return next + inside;
}

/** The rows of the sheet the lines are added to or deleted from. */
export function movedRows(
  source: string,
  change: LineChange,
  formulas: ReadonlyMap<number, string>,
  /** By the place of the new cell. */
  fresh: ReadonlyMap<string, { readonly at: CellPoint; readonly content: NewContent }>,
): string {
  const { data, rows } = placedRows(source);
  if (!data) throw new CannotMove("unknown", "sheetData");
  const prefix = /^<((?:[^\s/>:]+:)?)/.exec(source.slice(data.start, data.start + 100))?.[1] ?? "";
  const { axis, at, count, kind } = change;
  const byRow = axis === "row";
  const cellText = (cell: PlacedCell, to: CellPoint) => movedCell(source, cell, to, formulas);
  /** Without a style of its own, a cell only matters where its row or column has one. */
  const styled = /<(?:\w+:)?(?:row\s[^>]*\bcustomFormat|col\s[^>]*\bstyle)\s*=/.test(source);
  const newCell = (to: CellPoint, like: PlacedCell | undefined) => {
    const style = like?.element.attributes.get("s");
    const added = fresh.get(pointKey(to))?.content;
    if (!added && (!like || (style === undefined && !styled))) return "";
    const start = `<${prefix}c r="${cellName(to)}"${style === undefined ? "" : ` s="${style}"`}`;
    if (!added) return `${start}/>`;
    if (added.kind === "formula")
      return `${start}><${prefix}f>${encodeXml(added.text)}</${prefix}f></${prefix}c>`;
    return `${start} t="inlineStr"><${prefix}is><${prefix}t>${encodeXml(added.text)}</${prefix}t></${prefix}is></${prefix}c>`;
  };
  const rowText = (row: PlacedRow, to: number, cells: string) => {
    const tag = source.slice(row.element.start, row.element.contentStart);
    const next = retagged(tag, {
      r: String(to + 1),
      ...(byRow ? {} : { spans: undefined }),
    });
    return filled(next, cells, prefix);
  };
  const newRows = () => {
    const before = rows.findLast(({ row }) => row === at - 1);
    if (!before && fresh.size === 0) return "";
    const added = new Map<number, number[]>();
    for (const { at } of fresh.values()) added.set(at.row, [...(added.get(at.row) ?? []), at.col]);
    let text = "";
    for (let row = at; row < at + count; row++) {
      const like = new Map(before?.cells.map((cell) => [cell.at.col, cell]));
      const cols = new Set([...like.keys(), ...(added.get(row) ?? [])]);
      const cells = [...cols]
        .toSorted((a, b) => a - b)
        .map((col) => newCell({ row, col }, like.get(col)))
        .join("");
      const tag = before
        ? retagged(source.slice(before.element.start, before.element.contentStart), {
            r: String(row + 1),
            hidden: undefined,
            collapsed: undefined,
            ...(Number(before.element.attributes.get("ht") ?? 1) === 0 ? { ht: undefined } : {}),
          })
        : `<${prefix}row r="${row + 1}">`;
      text += filled(tag, cells, prefix);
    }
    return text;
  };

  const pieces: string[] = [];
  let added = !byRow || kind === "remove";
  for (const row of rows) {
    if (byRow) {
      if (!added && row.row >= at) {
        pieces.push(newRows());
        added = true;
      }
      if (isDeleted(change, row.row)) continue;
      const to = movedLine(change, row.row);
      if (to > lastRow) {
        row.cells.forEach(notLost);
        continue;
      }
      pieces.push(
        rowText(
          row,
          to,
          row.cells.map((cell) => cellText(cell, { row: to, col: cell.at.col })).join(""),
        ),
      );
      continue;
    }
    const like = row.cells.find((cell) => cell.at.col === at - 1);
    const between = () => {
      let text = "";
      if (kind === "insert")
        for (let col = at; col < at + count; col++) text += newCell({ row: row.row, col }, like);
      return text;
    };
    let cells = "";
    let done = false;
    for (const cell of row.cells) {
      if (!done && cell.at.col >= at) {
        cells += between();
        done = true;
      }
      const to = movedPoint(change, cell.at);
      if (to) cells += cellText(cell, to);
      else if (kind === "insert") notLost(cell);
    }
    if (!done) cells += between();
    pieces.push(rowText(row, row.row, cells));
  }
  if (!added) pieces.push(newRows());
  return remade(source, data, {}, pieces.join(""));
}

export function filled(tag: string, content: string, prefix: string): string {
  const open = tag.replace(/\s*\/?>$/, "");
  return content === "" ? `${open}/>` : `${open}>${content}</${prefix}row>`;
}

function endOf(source: string, start: number): number {
  const open = source.indexOf(">", start) + 1;
  if (source[open - 2] === "/") return open;
  const name = /^<([^\s/>]+)/.exec(source.slice(start, start + 50))?.[1] ?? "f";
  return source.indexOf(">", source.indexOf(`</${name}`, open)) + 1;
}

/** Another sheet, where only what formulas say changes. */
export function withFormulas(
  { source, formulas }: FileSheet,
  texts: ReadonlyMap<number, string>,
): string {
  return splice(
    source,
    formulas.flatMap(({ element }) => {
      const text = texts.get(element.start);
      return text === undefined ? [] : [{ start: element.start, end: element.end, text }];
    }),
  );
}

/** The widths and styles of columns. */
export function movedColumns(source: string, element: XmlElement, change: LineChange): string {
  const { kind, at, count } = change;
  const [min, max] = ["min", "max"].map((name) => Number(element.attributes.get(name)) - 1);
  if (min === undefined || max === undefined) return "";
  const part = (first: number, last: number, more: Record<string, undefined> = {}) =>
    first > lastCol || last < first
      ? ""
      : remade(source, element, {
          ...more,
          min: String(first + 1),
          max: String(Math.min(last, lastCol) + 1),
        });
  if (kind === "remove") {
    const span = movedSpan(change, [min, max]);
    return span ? part(...span) : "";
  }
  if (min >= at) return part(min + count, max + count);
  if (max < at - 1) return part(min, max);
  // New columns are as the one before them, but not hidden.
  const hidden = element.attributes.has("hidden") || element.attributes.has("collapsed");
  if (!hidden) return part(min, max + count);
  return (
    part(min, at - 1) +
    part(at, at + count - 1, { hidden: undefined, collapsed: undefined }) +
    part(at + count, max + count)
  );
}
