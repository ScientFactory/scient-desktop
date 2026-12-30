import type { CellValue } from "./choices.ts";
import { dateSerial } from "./dates.ts";
import type { WorkbookPackage } from "./package.ts";
import { type CellBox, type CellPoint, parseBox } from "./refs.ts";
import { type PlacedCell, placedRows } from "./sheetCells.ts";
import { children, detached, rootElement, textOf, type XmlElement } from "./xml.ts";

/** A formula as the file holds it. */
export interface FileFormula {
  readonly at: CellPoint;
  readonly cell: PlacedCell;
  readonly element: XmlElement;
  /** Its text, which every cell but the first of a shared formula leaves out. */
  readonly text: string;
  readonly shared: string | undefined;
  /** The cells it fills. */
  readonly box: CellBox;
  readonly fills: "cell" | "array" | "dataTable";
}

export interface FileSheet {
  readonly source: string;
  readonly formulas: readonly FileFormula[];
  /** The first cell of each shared formula, which holds its text. */
  readonly firsts: ReadonlyMap<string, FileFormula>;
  /** Each cell a formula fills, with the result the file holds for it, if any. */
  readonly results: ReadonlyMap<string, FileResult>;
}

export interface FileResult {
  readonly at: CellPoint;
  readonly value: CellValue | undefined;
}

/** Whether the cell is written as a formula left to Excel is: with a kind of result, but no result. */
export function isLeft(
  source: string,
  { attributes, contentStart, contentEnd }: XmlElement,
): boolean {
  if (attributes.get("t") !== "str") return false;
  for (const one of children(source, contentStart, contentEnd))
    if (one.name === "v" || one.name === "is") return false;
  return true;
}

export function pointKey({ row, col }: CellPoint): string {
  return `${row},${col}`;
}
export function pointOf(key: string): CellPoint {
  const [row = 0, col = 0] = key.split(",").map(Number);
  return { row, col };
}

export function fileSheet(
  from: WorkbookPackage,
  part: string,
  strings: readonly string[],
): FileSheet {
  const source = from.text(part);
  const formulas: FileFormula[] = [];
  const firsts = new Map<string, FileFormula>();
  const results = new Map<string, FileResult>();
  // Most sheets of data hold no formula at all.
  if (!holdsFormulas(source)) return { source, formulas, firsts, results };
  const { rows } = placedRows(source);
  for (const { cells } of rows)
    for (const cell of cells) {
      const element = formulaIn(source, cell.element);
      if (!element) continue;
      const own = { top: cell.at.row, left: cell.at.col, bottom: cell.at.row, right: cell.at.col };
      const type = element.attributes.get("t");
      const fills = type === "array" || type === "dataTable" ? type : "cell";
      const formula: FileFormula = {
        at: cell.at,
        cell: { at: cell.at, element: detached(cell.element) },
        element: detached(element),
        text: copied(textOf(source, element).replace(/^=/, "")),
        shared: type === "shared" ? element.attributes.get("si") : undefined,
        box: (fills === "cell" ? undefined : parseBox(element.attributes.get("ref") ?? "")) ?? own,
        fills,
      };
      formulas.push(formula);
      if (formula.shared !== undefined && formula.text !== "" && !firsts.has(formula.shared))
        firsts.set(formula.shared, formula);
    }
  const arrays = formulas.filter((one) => one.fills !== "cell").map((one) => one.box);
  const filled = new Set(formulas.map((one) => pointKey(one.at)));
  for (const { row, cells } of rows) {
    const here = arrays.filter((box) => row >= box.top && row <= box.bottom);
    for (const { at, element } of cells) {
      if (
        !filled.has(pointKey(at)) &&
        !here.some((box) => at.col >= box.left && at.col <= box.right)
      )
        continue;
      results.set(pointKey(at), { at, value: fileValue(source, element, strings, from.date1904) });
    }
  }
  return { source, formulas, firsts, results };
}

const [encoder, decoder] = [new TextEncoder(), new TextDecoder("utf-8", { ignoreBOM: true })];
/** The same text on its own. A piece of a longer one keeps all of that in memory. */
const copied = (text: string) => decoder.decode(encoder.encode(text));

export function holdsFormulas(sheet: string): boolean {
  return /<(?:\w+:)?f[\s/>]/.test(sheet);
}

function formulaIn(source: string, cell: XmlElement): XmlElement | undefined {
  for (const one of children(source, cell.contentStart, cell.contentEnd))
    if (one.name === "f") return one;
  return undefined;
}

/** What a cell of the file holds, whether a formula put it there or not; nothing for an empty cell. */
function fileValue(
  source: string,
  cell: XmlElement,
  strings: readonly string[],
  date1904: boolean,
): CellValue | undefined {
  const type = cell.attributes.get("t") ?? "n";
  let value: string | undefined;
  for (const one of children(source, cell.contentStart, cell.contentEnd))
    if (one.name === "v" || one.name === "is") value = textOf(source, one);
  if (value === undefined || (value === "" && type !== "str")) return undefined;
  switch (type) {
    case "s":
      return { kind: "text", value: strings[Number(value)] ?? "" };
    case "str":
    case "inlineStr":
      return { kind: "text", value };
    case "b":
      return { kind: "bool", value: value === "1" || value === "true" };
    case "e":
      return { kind: "error", value };
    case "d": {
      const serial = isoSerial(value, date1904);
      return serial === undefined
        ? { kind: "text", value }
        : { kind: "number", value: Number(serial) };
    }
    default:
      return { kind: "number", value: Number(value) };
  }
}

/** The number for a date the file writes out, such as 1990-01-01T12:00:00. */
export function isoSerial(value: string, date1904: boolean): string | undefined {
  const match =
    /^(?:(\d{4})-(\d{2})-(\d{2}))?(?:(?:^|T)(\d{2}):(\d{2})(?::(\d{2}(?:\.\d+)?))?)?Z?$/.exec(
      value.trim(),
    );
  if (!match || value.trim() === "") return undefined;
  const [, year, month, day, hours = "0", minutes = "0", seconds = "0"] = match;
  const days =
    year === undefined
      ? 0
      : dateSerial({ year: Number(year), month: Number(month), day: Number(day) }, date1904);
  if (days === undefined) return undefined;
  const time = Number(hours) * 3600 + Number(minutes) * 60 + Number(seconds);
  return String(days + time / 86_400);
}

/** The same result, however many of its digits the file kept. */
export function sameResult(a: CellValue, b: CellValue): boolean {
  if (a.kind === "number" && b.kind === "number")
    return (
      a.value === b.value ||
      Math.abs(a.value - b.value) <= 1e-12 * Math.max(Math.abs(a.value), Math.abs(b.value))
    );
  const empty = (one: CellValue) =>
    one.kind === "empty" || (one.kind === "text" && one.value === "");
  if (empty(a) || empty(b)) return empty(a) && empty(b);
  return a.kind === b.kind && "value" in a && "value" in b && a.value === b.value;
}

/** Exactly the same result. Between two the engine worked out, the last digit is a difference too. */
export function equalResult(a: CellValue, b: CellValue): boolean {
  return a.kind === "number" && b.kind === "number" ? a.value === b.value : sameResult(a, b);
}

/** The workbook's shared strings as plain text. */
export function plainStrings(from: WorkbookPackage): readonly string[] {
  const [part] = from.linked(from.workbookPart, "/sharedStrings");
  if (part === undefined) return [];
  const source = from.text(part);
  const root = rootElement(source);
  const strings: string[] = [];
  for (const one of children(source, root.contentStart, root.contentEnd)) {
    if (one.name !== "si") continue;
    let text = "";
    // Hints for reading Japanese names are not part of the text.
    for (const piece of children(source, one.contentStart, one.contentEnd))
      if (piece.name !== "rPh" && piece.name !== "phoneticPr") text += textIn(source, piece);
    strings.push(text);
  }
  return strings;
}

/** The cells whose text is more than its characters, such as words in different fonts. */
export function richCells(from: WorkbookPackage, part: string): ReadonlySet<string> {
  const rich = (source: string, text: XmlElement) =>
    [...children(source, text.contentStart, text.contentEnd)].some((piece) => piece.name !== "t");
  const [list] = from.linked(from.workbookPart, "/sharedStrings");
  const shared = new Set<string>();
  if (list !== undefined) {
    const source = from.text(list);
    const root = rootElement(source);
    let index = 0;
    for (const one of children(source, root.contentStart, root.contentEnd))
      if (one.name === "si") {
        if (rich(source, one)) shared.add(String(index));
        index++;
      }
  }
  const source = from.text(part);
  const cells = new Set<string>();
  for (const { cells: row } of placedRows(source).rows)
    for (const { at, element } of row)
      for (const one of children(source, element.contentStart, element.contentEnd)) {
        const points = element.attributes.get("t") === "s" && one.name === "v";
        if (
          points ? shared.has(textOf(source, one).trim()) : one.name === "is" && rich(source, one)
        )
          cells.add(pointKey(at));
      }
  return cells;
}

function textIn(source: string, piece: XmlElement): string {
  if (piece.name === "t") return textOf(source, piece);
  let text = "";
  for (const one of children(source, piece.contentStart, piece.contentEnd))
    if (one.name === "t") text += textOf(source, one);
  return text;
}
