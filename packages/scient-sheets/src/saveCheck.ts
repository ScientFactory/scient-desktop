import type { CellValue } from "./choices.ts";
import { type FormulaUses, formulaUses } from "./formulas.ts";
import { openPackage, type WorkbookPackage } from "./package.ts";
import { type CellPoint, columnName, inBox, parseBox, parseCell } from "./refs.ts";
import type { Written } from "./session.ts";
import { canonical, children, rootElement, textOf, type XmlElement } from "./xml.ts";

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
      // Excel makes its list of formulas again by itself, and strings may move into the cells, which are all compared.
      if (!/\/(calcChain|sharedStrings)\.xml$/.test(name)) report(name, "The part is missing");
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
      else if (!/\.(xml|vml)$/.test(name) || !sameMeaning(before.text(name), after.text(name)))
        report(name, "The part changed");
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
  const results: ChangedResult[] = [];
  for (const [part, index] of sheetParts) {
    const cells = written.get(index);
    const old = before.parts.get(part);
    const now = after.parts.get(part);
    if (!old || !now || (!cells && sameBytes(old, now) && sameStrings(before, after))) continue;
    const name = before.sheets[index]?.name ?? part;
    try {
      const sources = [before.text(part), after.text(part)] as const;
      compareOutside(...sources, name, new Set(["dimension", "sheetData"]), report);
      results.push(
        ...compareCells(
          sources,
          [strings[0] ?? [], strings[1] ?? []],
          cells ?? new Map(),
          name,
          report,
        ),
      );
    } catch (error) {
      report(name, String(error));
    }
  }
  const sheets = new Map(
    [...written].map(([index, cells]) => [before.sheets[index]?.name ?? "", [...cells.keys()]]),
  );
  for (const { sheet, at } of unexplained(results, sheets))
    report(sheet, `${at} has another result, though nothing it uses was edited`);
  return problems;
}

/** A formula nobody edited whose saved result is not the one it had. */
interface ChangedResult {
  readonly sheet: string;
  readonly at: string;
  readonly uses: FormulaUses;
}

/** Leaves the results that no edit accounts for, following formulas that use other formulas. */
function unexplained(
  results: readonly ChangedResult[],
  written: ReadonlyMap<string, readonly string[]>,
): readonly ChangedResult[] {
  if (results.length === 0) return [];
  // The rows changed so far in each column of each sheet, from the first to the last.
  const changed = new Map<string, Map<number, { top: number; bottom: number }>>();
  const add = (sheet: string, { row, col }: CellPoint) => {
    const key = sheet.toLowerCase();
    const columns = changed.get(key) ?? new Map<number, { top: number; bottom: number }>();
    const rows = columns.get(col);
    columns.set(col, {
      top: Math.min(rows?.top ?? row, row),
      bottom: Math.max(rows?.bottom ?? row, row),
    });
    changed.set(key, columns);
  };
  for (const [sheet, cells] of written)
    for (const cell of cells) {
      const at = parseCell(cell);
      if (at) add(sheet, at);
    }
  const touched = ({ sheet, uses }: ChangedResult) =>
    uses.more ||
    uses.cells.some((use) =>
      [...(changed.get((use.sheet ?? sheet).toLowerCase()) ?? [])].some(
        ([col, rows]) =>
          col >= use.box.left &&
          col <= use.box.right &&
          rows.top <= use.box.bottom &&
          rows.bottom >= use.box.top,
      ),
    );
  let left = results;
  while (true) {
    const next = left.filter((result) => {
      if (!touched(result)) return true;
      const at = parseCell(result.at);
      if (at) add(result.sheet, at);
      return false;
    });
    if (next.length === left.length || next.length === 0) return next;
    left = next;
  }
}

type Report = (part: string, what: string) => void;

function compareCells(
  sources: readonly [string, string],
  strings: readonly [readonly string[], readonly string[]],
  written: ReadonlyMap<string, Written>,
  name: string,
  report: Report,
): ChangedResult[] {
  const results: ChangedResult[] = [];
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
    const array = cell.formula === undefined && old.arrays.find((one) => one.holds(at));
    if (cell.formula === undefined && !array) {
      if (!sameContent(cell, same)) report(name, `${at} has another value`);
    } else if (cell.value === undefined || sameContent(cell, same)) continue;
    else if (cell.type !== "e" && (same.value === undefined || same.type === "e"))
      report(name, `${at} lost its result`);
    else results.push({ sheet: name, at, uses: array ? array.uses : old.uses(at, cell) });
  }
  for (const [at, cell] of now.cells)
    if (!old.cells.has(at) && !written.has(at) && (cell.value ?? cell.formula) !== undefined)
      report(name, `${at} was empty`);
  for (const [at, { value, style }] of written) {
    const cell = now.cells.get(at);
    if (!holds(cell, value)) report(name, `${at} does not hold what was entered`);
    else if (cell && Number(cell.style) !== (style ?? 0)) report(name, `${at} has another format`);
  }
  return results;
}

interface SheetCell {
  readonly type: string;
  readonly style: string;
  readonly value: string | undefined;
  readonly formula: string | undefined;
  /** The formula's own text and, for one shared by several cells, which of them it is. */
  readonly source: string;
  readonly shared: string | undefined;
  readonly array: string | undefined;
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
  const firsts = new Map<string, { readonly at: string; readonly source: string }>();
  const arrays: { readonly holds: (at: string) => boolean; readonly uses: FormulaUses }[] = [];
  for (const [at, cell] of cells) {
    if (cell.shared !== undefined && cell.source !== "") firsts.set(cell.shared, { at, ...cell });
    const box = cell.array === undefined ? undefined : parseBox(cell.array);
    if (box)
      arrays.push({
        holds: (other) => {
          const point = parseCell(other);
          return point !== undefined && inBox(point, box);
        },
        uses: formulaUses(cell.source),
      });
  }
  const uses = (at: string, cell: SheetCell): FormulaUses => {
    const first = cell.shared === undefined ? undefined : firsts.get(cell.shared);
    if (!first || cell.source !== "") return formulaUses(cell.source);
    const [from, to] = [parseCell(first.at), parseCell(at)];
    return formulaUses(first.source, {
      rows: (to?.row ?? 0) - (from?.row ?? 0),
      columns: (to?.col ?? 0) - (from?.col ?? 0),
    });
  };
  return { cells, rows, arrays, uses };
}

function readCell(source: string, element: XmlElement, strings: readonly string[]): SheetCell {
  let type = element.attributes.get("t") ?? "n";
  let value: string | undefined;
  let formula: string | undefined;
  let written = "";
  let kind: ReadonlyMap<string, string> = new Map();
  for (const part of children(source, element.contentStart, element.contentEnd))
    if (part.name === "v") value = textOf(source, part);
    else if (part.name === "is") value = stringContent(source, part);
    else if (part.name === "f") {
      written = textOf(source, part).replace(/^=/, "");
      kind = part.attributes;
      formula = `${attributesBut(part, new Set(["ca"]))}|${written}`;
    }
  if (type === "s" && value === "") value = undefined;
  if (type === "s" && value !== undefined)
    value = strings[Number(value)] ?? `missing string ${value}`;
  if (type === "s" || type === "inlineStr" || type === "str") type = "text";
  if (value === "" && type !== "text") value = undefined;
  return {
    type,
    style: element.attributes.get("s") ?? "0",
    value,
    formula,
    source: written,
    shared: kind.get("t") === "shared" ? kind.get("si") : undefined,
    array: kind.get("t") === "array" ? kind.get("ref") : undefined,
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
  if (a.value === b.value) return true;
  // A result worked out again may differ in the last of its digits, which no cell shows.
  const [x, y] = [Number(a.value), Number(b.value)];
  return a.type === "n" && Math.abs(x - y) <= (a.formula === undefined ? 0 : 1e-12 * Math.abs(x));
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
    if (!saved.has(entry) && !/calcChain|sharedStrings/.test(entry))
      report(name, `${entry} is missing`);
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
      .map((element) => ({ name: element.name, source, element }));
  };
  const saved = read(now);
  const kept = read(old);
  for (const [index, element] of kept.entries())
    if (!sameElement(element, saved[index])) {
      report(name, `${element.name} changed`);
      return;
    }
  if (saved.length > kept.length) report(name, `${saved[kept.length]?.name} is new`);
}

interface Place {
  readonly source: string;
  readonly element: XmlElement;
}

function sameElement(a: Place, b: Place | undefined): boolean {
  if (!b) return false;
  const raw = ({ source, element }: Place) => source.slice(element.start, element.end);
  return raw(a) === raw(b) || canonical(a.source, a.element) === canonical(b.source, b.element);
}

/** Charts keep a copy of the numbers they draw, which follows the cells. Everything else must stay. */
function sameMeaning(old: string, now: string): boolean {
  const copies = new Set(["numCache", "strCache", "multiLvlStrCache"]);
  return canonical(old, rootElement(old), copies) === canonical(now, rootElement(now), copies);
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
