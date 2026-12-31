import type { CellValue } from "./choices.ts";
import { type FormulaUses, formulaUses, type NameLookup } from "./formulas.ts";
import { shiftFormula } from "./lines.ts";
import { workbookNames } from "./names.ts";
import { openPackage, type WorkbookPackage } from "./package.ts";
import { type CellBox, type CellPoint, columnName, inBox, parseBox, parseCell } from "./refs.ts";
import type { Written } from "./session.ts";
import { canonical, children, childrenOf, rootElement, textOf, type XmlElement } from "./xml.ts";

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
  /** Formulas left without a result, for Excel to work out. */
  waiting: ReadonlyMap<number, ReadonlySet<string>> = new Map(),
  /** Cells that get a result because the file has none for them, as Sheet!A1. */
  fresh: ReadonlySet<string> = new Set(),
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

  if (JSON.stringify(before.sheets) !== JSON.stringify(after.sheets)) {
    report("workbook", "The sheets are not the same");
    return problems;
  }
  if (
    waiting.size > 0 &&
    !/<(?:\w+:)?calcPr[^>]*\sfullCalcOnLoad="1"/.test(after.text(after.workbookPart))
  )
    report("workbook", "Excel is not asked to work out the formulas left without a result");
  const names = workbookNames(before);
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
          { written: cells ?? new Map(), waiting: waiting.get(index) ?? new Set() },
          name,
          names(index),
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
    if (!fresh.has(`${sheet}!${at}`))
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
    uses.unknown ||
    uses.timed ||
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
  edited: {
    readonly written: ReadonlyMap<string, Written>;
    readonly waiting: ReadonlySet<string>;
  },
  name: string,
  names: NameLookup,
  tell: Report,
): ChangedResult[] {
  const { written, waiting } = edited;
  let told = false;
  const report: Report = (part, what) => {
    told = true;
    tell(part, what);
  };
  const results: ChangedResult[] = [];
  const [old, now] = [
    readSheet(sources[0], strings[0], names),
    readSheet(sources[1], strings[1], names),
  ];
  // Two cells in one place would hide each other here, as they would in Excel.
  if (now.twice.length > old.twice.length) report(name, `${now.twice[0]} is there twice`);
  for (const [row, attributes] of old.rows)
    if ((now.rows.get(row) ?? "") !== attributes) report(name, `Row ${row} lost its settings`);
  for (const [at, cell] of old.cells) {
    const own = written.get(at);
    // With only another look, it must hold what it did, just like a cell nobody touched.
    if (own && !(own.styleOnly && own.dressed)) continue;
    const same = now.cells.get(at);
    if (!same) {
      if (cell.value !== undefined || cell.formula !== undefined || cell.style !== "0")
        report(name, `${at} is missing`);
      continue;
    }
    if (own ? Number(same.style) !== (own.style ?? 0) : same.style !== cell.style)
      report(name, `${at} has another format`);
    if (same.formula !== cell.formula && !ownText(old, at, cell, same))
      report(name, `${at} has another formula`);
    if (same.rest !== cell.rest) report(name, `${at} lost its settings`);
    const array = cell.formula === undefined ? old.arrays(at) : undefined;
    if (cell.formula === undefined && !array) {
      if (!sameContent(cell, same)) report(name, `${at} has another value`);
    } else if (sameContent(cell, same)) continue;
    else if (waiting.has(at)) {
      if (same.value !== undefined) report(name, `${at} has a result Scient cannot vouch for`);
    } else if (same.value === undefined && !array) report(name, `${at} lost its result`);
    // Filled in so that it is not taken for one left to Excel, which is written the same way.
    else if (cell.formula !== undefined && cell.type === "text" && cell.value === undefined)
      continue;
    else results.push({ sheet: name, at, uses: array ? array.uses : old.uses(at, cell) });
  }
  for (const [at, cell] of now.cells)
    if (!old.cells.has(at) && !written.has(at) && (cell.value ?? cell.formula) !== undefined)
      report(name, `${at} was empty`);
  for (const [at, { value, style, styleOnly, dressed }] of written) {
    const cell = now.cells.get(at);
    const before = old.cells.get(at);
    if (dressed && styleOnly && before) continue;
    // Keep the existing check for a column marked as text, including its shared and array formulas.
    const kept =
      styleOnly &&
      (before === undefined || cell === undefined
        ? !filled(before) && !filled(cell)
        : before.formula === cell.formula &&
          (sameContent(before, cell) || cell.formula !== undefined));
    if (styleOnly ? !kept : !holds(cell, value))
      report(name, `${at} does not hold what was entered`);
    else if (cell && Number(cell.style) !== (style ?? 0)) report(name, `${at} has another format`);
  }
  // Counting needs no idea of where a cell is, so a mistake in working that out cannot hide a lost one.
  let expected = filledCells(sources[0]);
  for (const at of new Set([...old.cells.keys(), ...now.cells.keys()]))
    if ((written.has(at) && !written.get(at)?.styleOnly) || old.arrays(at))
      expected += Number(now.cells.get(at)?.holds ?? 0) - Number(old.cells.get(at)?.holds ?? 0);
  const count = filledCells(sources[1]);
  if (count !== expected && !told)
    report(name, `${expected} cells should hold something, and ${count} do`);
  return results;
}

function filled(cell: SheetCell | undefined): boolean {
  return cell !== undefined && (cell.value ?? cell.formula) !== undefined;
}

/** How many cells hold a value or a formula, straight from the text. */
function filledCells(source: string): number {
  return (
    source.match(/<(?:\w+:)?c(?:\s[^<>]*[^/<>]|)>(?=\s*<(?:\w+:)?(?:v|f|is)[\s/>])/g)?.length ?? 0
  );
}

/** Whether a cell of a shared formula now holds that formula in full, as it must once the first cell is replaced. */
function ownText(old: ReadSheet, at: string, before: SheetCell, after: SheetCell): boolean {
  if (before.shared === undefined || before.source !== "" || after.formula === undefined)
    return false;
  const text = old.text(at, before);
  const spaceless = (formula: string) => formula.replaceAll(" ", "");
  return after.formula.startsWith("|") && spaceless(after.source) === spaceless(text);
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
  /** Whether there is anything in it at all, even an empty result. */
  readonly holds: boolean;
  /** Attributes such as cm and vm, which tie a cell to arrays and pictures. */
  readonly rest: string;
}

interface ArrayFormula {
  readonly box: CellBox;
  readonly uses: FormulaUses;
}

type ReadSheet = ReturnType<typeof readSheet>;

function readSheet(source: string, strings: readonly string[], names: NameLookup) {
  const cells = new Map<string, SheetCell>();
  const twice: string[] = [];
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
      for (const element of childrenOf(source, line)) {
        const reference = element.attributes.get("r") ?? `${columnName(next - 1)}${row}`;
        next = columnNumber(reference) + 1;
        if (cells.has(reference)) twice.push(reference);
        cells.set(reference, readCell(source, element, strings));
      }
    }
  }
  const firsts = new Map<string, { readonly at: string; readonly source: string }>();
  const alone = new Map<string, ArrayFormula>();
  const wide: ArrayFormula[] = [];
  for (const [at, cell] of cells) {
    if (cell.shared !== undefined && cell.source !== "") firsts.set(cell.shared, { at, ...cell });
    const box = cell.array === undefined ? undefined : parseBox(cell.array);
    if (!box) continue;
    const array = { box, uses: formulaUses(cell.source, undefined, names) };
    if (box.top === box.bottom && box.left === box.right) alone.set(at, array);
    else wide.push(array);
  }
  /** The formula that fills this cell and maybe others. */
  const arrays = (at: string): ArrayFormula | undefined => {
    const point = wide.length > 0 ? parseCell(at) : undefined;
    return (point && wide.find(({ box }) => inBox(point, box))) ?? alone.get(at);
  };
  const moved = (at: string, cell: SheetCell) => {
    const first = cell.shared === undefined ? undefined : firsts.get(cell.shared);
    if (!first || cell.source !== "") return { source: cell.source, rows: 0, columns: 0 };
    const [from, to] = [parseCell(first.at), parseCell(at)];
    return {
      source: first.source,
      rows: (to?.row ?? 0) - (from?.row ?? 0),
      columns: (to?.col ?? 0) - (from?.col ?? 0),
    };
  };
  const uses = (at: string, cell: SheetCell): FormulaUses => {
    const one = moved(at, cell);
    return formulaUses(one.source, one, names);
  };
  const text = (at: string, cell: SheetCell): string => {
    const one = moved(at, cell);
    return shiftFormula(one.source, one);
  };
  return { cells, rows, arrays, uses, text, twice };
}

function readCell(source: string, element: XmlElement, strings: readonly string[]): SheetCell {
  let type = element.attributes.get("t") ?? "n";
  let value: string | undefined;
  let formula: string | undefined;
  let written = "";
  let holds = false;
  let kind: ReadonlyMap<string, string> = new Map();
  for (const part of childrenOf(source, element)) {
    holds ||= part.name === "v" || part.name === "is" || part.name === "f";
    if (part.name === "v") value = textOf(source, part);
    else if (part.name === "is") value = stringContent(source, part);
    else if (part.name === "f") {
      written = textOf(source, part).replace(/^=/, "");
      kind = part.attributes;
      formula = `${attributesBut(part, new Set(["ca"]))}|${written}`;
    }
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
    holds,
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
  // A file spells newer functions and the names inside LET with a prefix.
  if (value.kind === "formula")
    return cell.formula?.replace(/_xl(?:fn|pm|udf|ws)\./g, "") === `|${value.formula}`;
  if (cell.formula !== undefined || cell.value === undefined) return false;
  switch (value.kind) {
    case "text":
      return cell.type === "text" && unescaped(cell.value) === value.value;
    case "number":
      return cell.type === "n" && Number(cell.value) === value.value;
    case "bool":
      return cell.type === "b" && cell.value === (value.value ? "1" : "0");
    case "error":
      return cell.type === "e" && cell.value === value.value;
  }
}

/** Reads _x000B_ as the character it stands for. */
function unescaped(text: string): string {
  return text.replace(/_x([\da-f]{4})_/gi, (_, code: string) =>
    String.fromCharCode(Number.parseInt(code, 16)),
  );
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
