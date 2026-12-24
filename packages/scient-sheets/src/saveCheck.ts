import type { CellValue } from "./choices.ts";
import { openPackage, type WorkbookPackage } from "./package.ts";
import { columnName } from "./refs.ts";
import type { Written } from "./session.ts";
import { children, rootElement, textOf, type XmlElement } from "./xml.ts";

/** Something the saved file lost or changed although nobody edited it. */
export interface SaveProblem {
  /** The sheet or part it is in. */
  readonly part: string;
  readonly what: string;
}

const enough = 50;

/**
 * Compares a saved workbook with the file it came from. Every part, every cell nobody wrote to and everything around
 * the cells must be there unchanged, and every written cell must hold exactly what was written.
 */
export function checkSaved(
  original: Uint8Array,
  saved: Uint8Array,
  written: ReadonlyMap<number, ReadonlyMap<string, Written>>,
): SaveProblem[] {
  const problems: SaveProblem[] = [];
  const report = (part: string, what: string) => {
    if (problems.length < enough) problems.push({ part, what });
  };
  let before: WorkbookPackage;
  let after: WorkbookPackage;
  try {
    before = openPackage(original);
    after = openPackage(saved);
  } catch (error) {
    return [{ part: "workbook", what: `The saved file cannot be read: ${String(error)}` }];
  }

  const sheetParts = new Map(before.sheets.map(({ part }, index) => [part, index]));
  for (const [name, bytes] of before.parts) {
    const now = after.parts.get(name);
    if (!now) {
      // Excel's list of formulas to work out, which it makes again by itself.
      if (!name.endsWith("/calcChain.xml")) report(name, "The part is missing");
      continue;
    }
    if (sameBytes(bytes, now)) continue;
    if (sheetParts.has(name) || /\/(sharedStrings|calcChain)\.xml$/.test(name)) continue;
    try {
      if (name.endsWith("/styles.xml"))
        compareStyles(before.text(name), after.text(name), name, report);
      else if (name.endsWith(".rels") || name === "[Content_Types].xml")
        compareEntries(before.text(name), after.text(name), name, report);
      else if (name === before.workbookPart)
        compareOutside(before.text(name), after.text(name), name, new Set(["calcPr"]), report);
      else report(name, "The part changed");
    } catch (error) {
      report(name, String(error));
    }
  }
  for (const name of after.parts.keys())
    if (!before.parts.has(name) && !name.endsWith("/sharedStrings.xml"))
      report(name, "The part is new");

  const names = (from: WorkbookPackage) => JSON.stringify(from.sheets);
  if (names(before) !== names(after)) {
    report("workbook", "The sheets are not the same");
    return problems;
  }
  const strings = [before, after].map(sharedStrings);
  for (const [part, index] of sheetParts) {
    const cells = written.get(index);
    const old = before.parts.get(part);
    const now = after.parts.get(part);
    if (!old || !now || (!cells && sameBytes(old, now) && sameStrings(before, after))) continue;
    const name = before.sheets[index]?.name ?? part;
    try {
      const sources = [before.text(part), after.text(part)] as const;
      compareOutside(...sources, name, new Set(["dimension", "sheetData"]), report);
      compareCells(sources, [strings[0] ?? [], strings[1] ?? []], cells ?? new Map(), name, report);
    } catch (error) {
      report(name, String(error));
    }
  }
  return problems;
}

type Report = (part: string, what: string) => void;

function compareCells(
  sources: readonly [string, string],
  strings: readonly [readonly string[], readonly string[]],
  written: ReadonlyMap<string, Written>,
  name: string,
  report: Report,
): void {
  const [old, now] = [readSheet(sources[0], strings[0]), readSheet(sources[1], strings[1])];
  for (const [row, attributes] of old.rows)
    if ((now.rows.get(row) ?? "") !== attributes) report(name, `Row ${row} lost its settings`);
  for (const [at, cell] of old.cells) {
    if (written.has(at)) continue;
    const same = now.cells.get(at);
    if (!same) {
      if (cell.value !== undefined || cell.formula !== undefined || cell.style !== "0")
        report(name, `${at} is missing`);
      continue;
    }
    if (same.style !== cell.style) report(name, `${at} has another format`);
    if (same.formula !== cell.formula) report(name, `${at} has another formula`);
    if (same.rest !== cell.rest) report(name, `${at} lost its settings`);
    if (cell.formula === undefined) {
      if (!sameContent(cell, same)) report(name, `${at} has another value`);
    } else if (
      cell.value !== undefined &&
      cell.type !== "e" &&
      (same.value === undefined || same.type === "e")
    )
      // Working a formula out again may change its result, but not lose it.
      report(name, `${at} lost its result`);
  }
  for (const [at, cell] of now.cells)
    if (!old.cells.has(at) && !written.has(at) && (cell.value ?? cell.formula) !== undefined)
      report(name, `${at} was empty`);
  for (const [at, { value, style }] of written) {
    const cell = now.cells.get(at);
    if (!holds(cell, value)) report(name, `${at} does not hold what was entered`);
    else if (cell && Number(cell.style) !== (style ?? 0)) report(name, `${at} has another format`);
  }
}

interface SheetCell {
  readonly type: string;
  readonly style: string;
  readonly value: string | undefined;
  readonly formula: string | undefined;
  /** Attributes such as cm and vm, which tie a cell to arrays and pictures. */
  readonly rest: string;
}

function readSheet(source: string, strings: readonly string[]) {
  const cells = new Map<string, SheetCell>();
  const rows = new Map<number, string>();
  const root = rootElement(source);
  for (const data of children(source, root.contentStart, root.contentEnd)) {
    if (data.name !== "sheetData") continue;
    let row = 0;
    for (const line of children(source, data.contentStart, data.contentEnd)) {
      row = Number(line.attributes.get("r") ?? row + 1);
      const settings = attributesBut(line, new Set(["r", "spans"]));
      if (settings !== "") rows.set(row, settings);
      let next = 1;
      for (const element of children(source, line.contentStart, line.contentEnd)) {
        const reference = element.attributes.get("r") ?? `${columnName(next - 1)}${row}`;
        next = columnNumber(reference) + 1;
        cells.set(reference, readCell(source, element, strings));
      }
    }
  }
  return { cells, rows };
}

function readCell(source: string, element: XmlElement, strings: readonly string[]): SheetCell {
  let type = element.attributes.get("t") ?? "n";
  let value: string | undefined;
  let formula: string | undefined;
  for (const part of children(source, element.contentStart, element.contentEnd))
    if (part.name === "v") value = textOf(source, part);
    else if (part.name === "is") value = stringContent(source, part);
    else if (part.name === "f")
      formula = `${attributesBut(part, new Set(["ca"]))}|${textOf(source, part).replace(/^=/, "")}`;
  if (type === "s" && value !== undefined)
    value = strings[Number(value)] ?? `missing string ${value}`;
  if (type === "s" || type === "inlineStr" || type === "str") type = "text";
  if (value === "" && type !== "text") value = undefined;
  return {
    type,
    style: element.attributes.get("s") ?? "0",
    value,
    formula,
    rest: attributesBut(element, new Set(["r", "s", "t"])),
  };
}

/** A string's text, with its runs when parts of it have their own font. */
function stringContent(source: string, element: XmlElement): string {
  const inside = [...children(source, element.contentStart, element.contentEnd)];
  if (inside.some((part) => part.name === "r"))
    return inside
      .map((part) => source.slice(part.start, part.end).replace(/ xml:space="preserve"/g, ""))
      .join("");
  return inside
    .filter((part) => part.name === "t")
    .map((part) => textOf(source, part))
    .join("");
}

function sharedStrings(from: WorkbookPackage): readonly string[] {
  const part = [...from.parts.keys()].find((name) => name.endsWith("/sharedStrings.xml"));
  if (part === undefined) return [];
  const source = from.text(part);
  const root = rootElement(source);
  return [...children(source, root.contentStart, root.contentEnd)]
    .filter((element) => element.name === "si")
    .map((element) => stringContent(source, element));
}

function sameStrings(before: WorkbookPackage, after: WorkbookPackage): boolean {
  const [a, b] = [before, after].map((from) =>
    [...from.parts].find(([name]) => name.endsWith("/sharedStrings.xml")),
  );
  return a === undefined ? b === undefined : b !== undefined && sameBytes(a[1], b[1]);
}

function sameContent(a: SheetCell, b: SheetCell): boolean {
  if (a.value === undefined || b.value === undefined) return a.value === b.value;
  if (a.type !== b.type) return false;
  return a.value === b.value || (a.type === "n" && Number(a.value) === Number(b.value));
}

function holds(cell: SheetCell | undefined, value: CellValue): boolean {
  if (value.kind === "empty")
    return !cell || (cell.value === undefined && cell.formula === undefined);
  if (!cell) return false;
  if (value.kind === "formula") return cell.formula === `|${value.formula}`;
  if (cell.formula !== undefined || cell.value === undefined) return false;
  switch (value.kind) {
    case "text":
      return cell.type === "text" && cell.value === value.value;
    case "number":
      return cell.type === "n" && Number(cell.value) === value.value;
    case "bool":
      return cell.type === "b" && cell.value === (value.value ? "1" : "0");
    case "error":
      return cell.type === "e" && cell.value === value.value;
  }
}

/** Saving may add styles at the end of each list. A changed or moved one would restyle cells nobody touched. */
function compareStyles(old: string, now: string, name: string, report: Report): void {
  const lists = new Set([
    "numFmts",
    "fonts",
    "fills",
    "borders",
    "cellStyleXfs",
    "cellXfs",
    "dxfs",
  ]);
  compareOutside(old, now, name, lists, report);
  const read = (source: string) => {
    const root = rootElement(source);
    return new Map(
      [...children(source, root.contentStart, root.contentEnd)].map((list) => [
        list.name,
        [...children(source, list.contentStart, list.contentEnd)].map((one) =>
          source.slice(one.start, one.end),
        ),
      ]),
    );
  };
  const saved = read(now);
  for (const [list, entries] of read(old))
    if (lists.has(list) && entries.some((entry, index) => saved.get(list)?.[index] !== entry))
      report(name, `${list} changed`);
}

/** Relationships and content types: each one there before must still be there. */
function compareEntries(old: string, now: string, name: string, report: Report): void {
  const read = (source: string) => {
    const root = rootElement(source);
    return [...children(source, root.contentStart, root.contentEnd)].map(
      (element) => `${element.name} ${attributesBut(element, new Set())}`,
    );
  };
  const saved = new Set(read(now));
  for (const entry of read(old))
    if (!saved.has(entry) && !/calcChain/.test(entry)) report(name, `${entry} is missing`);
}

/** Everything directly inside the outermost element, but for the parts named, must be there as it was written. */
function compareOutside(
  old: string,
  now: string,
  name: string,
  but: ReadonlySet<string>,
  report: Report,
): void {
  const read = (source: string) => {
    const root = rootElement(source);
    return [...children(source, root.contentStart, root.contentEnd)]
      .filter((element) => !but.has(element.name))
      .map((element) => ({
        name: element.name,
        source: source.slice(element.start, element.end),
      }));
  };
  const saved = read(now);
  const kept = read(old);
  for (const [index, element] of kept.entries())
    if (saved[index]?.source !== element.source) {
      report(name, `${element.name} changed`);
      return;
    }
  if (saved.length > kept.length) report(name, `${saved[kept.length]?.name} is new`);
}

function attributesBut(element: XmlElement, but: ReadonlySet<string>): string {
  return [...element.attributes]
    .filter(([name]) => !but.has(name))
    .map(([name, value]) => `${name}=${value}`)
    .toSorted()
    .join(" ");
}

function sameBytes(a: Uint8Array, b: Uint8Array): boolean {
  return a.length === b.length && a.every((byte, index) => byte === b[index]);
}

function columnNumber(reference: string): number {
  let column = 0;
  for (const letter of reference) {
    const code = letter.charCodeAt(0) - 64;
    if (code < 1 || code > 26) break;
    column = column * 26 + code;
  }
  return column;
}
