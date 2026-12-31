import type { WorkbookHandle } from "@betteroffice/xlsx";

import type { CellValue } from "./choices.ts";
import { formulaElement, ownTexts, rebuild } from "./engineCopy.ts";
import type { WorkbookPackage } from "./package.ts";
import { type CellPoint, cellName, parseBox, parseCell } from "./refs.ts";
import { fileSheet, type FileSheet, holdsFormulas, pointKey } from "./results.ts";
import type { Written } from "./session.ts";
import { type PlacedCell, type PlacedRow, placedRows, splice } from "./sheetCells.ts";
import { child, children, encodeXml, rootElement, type XmlElement } from "./xml.ts";

/** What to change in one sheet, by cell name. */
export interface SheetChanges {
  readonly written: ReadonlyMap<string, Written>;
  /** The last row in use before any trailing blanks given a look. */
  readonly usedTo?: number;
  /** The text of each written formula as Excel wants it in a file, _xlfn. and all. */
  readonly formulas: ReadonlyMap<string, string>;
  /** New results of formulas nobody wrote, and of written ones. */
  readonly results: ReadonlyMap<string, CellValue>;
  /** Formulas to leave without a result, for Excel to work out. */
  readonly waiting: ReadonlySet<string>;
}

// Excel counts even a newly styled blank in its used range. Keep the boundary for inferring
// text columns across a reopen, without changing any other cell or Excel's dimension.
const trailing = /<!--scient:formatted-after=(\d{1,7})-->$/;
export function formattedAfter(source: Uint8Array): number | undefined {
  const row = trailing.exec(new TextDecoder().decode(source.subarray(-64)))?.[1];
  return row === undefined ? undefined : Number(row) - 1;
}

interface Change {
  readonly start: number;
  readonly end: number;
  readonly text: string;
}

/**
 * Writes cells into the original file. Everything else in it, each cell nobody touched included, stays as it is
 * written there, so nothing the engine does not know or gets wrong can reach the file.
 */
export function writeCells(
  source: WorkbookPackage,
  workbook: WorkbookHandle,
  sheets: ReadonlyMap<number, SheetChanges>,
  styles: string | undefined,
): Uint8Array {
  const parts = new Map<string, string>();
  if (styles !== undefined) {
    const [part] = source.linked(source.workbookPart, "/styles");
    if (part === undefined) throw new Error("The workbook has no styles");
    parts.set(part, styles);
  }
  let listed = true;
  let formulas = source.sheets.some(({ part }) => holdsFormulas(source.text(part)));
  for (const [index, changes] of sheets) {
    const part = source.sheets[index]?.part;
    if (part === undefined) throw new Error(`The workbook has no sheet ${index}`);
    const file = fileSheet(source, part, []);
    const had = new Set(file.formulas.map(({ at }) => cellName(at)));
    formulas ||= changes.formulas.size > 0;
    for (const [cell, { value, styleOnly }] of changes.written)
      if (!styleOnly && had.has(cell) !== (value.kind === "formula")) listed = false;
    parts.set(part, writeSheet(workbook, file, changes));
  }
  if (formulas) parts.set(source.workbookPart, recalculated(source.text(source.workbookPart)));
  if (listed) return rebuild(source, parts);
  return rebuild(...withoutChain(source, parts));
}

function writeSheet(workbook: WorkbookHandle, file: FileSheet, changes: SheetChanges): string {
  const { source } = file;
  const { data, rows } = placedRows(source);
  if (!data) throw new Error("The sheet has no cells");
  const prefix = /^<((?:[^\s/>:]+:)?)/.exec(source.slice(data.start, data.start + 100))?.[1] ?? "";
  const edits: Change[] = [];
  const known = new Map<string, PlacedCell>();
  const byRow = new Map<number, PlacedRow>();
  for (const row of rows) {
    if (!byRow.has(row.row)) byRow.set(row.row, row);
    for (const cell of row.cells) known.set(pointKey(cell.at), cell);
  }

  const own = sharedTexts(workbook, file, changes.written);
  const touched = new Set([
    ...changes.written.keys(),
    ...changes.results.keys(),
    ...changes.waiting,
    ...own.keys(),
  ]);
  const fresh = new Map<number, { at: CellPoint; text: string }[]>();
  for (const name of touched) {
    const at = parseCell(name);
    if (!at) throw new Error(`There is no cell ${name}`);
    const cell = known.get(pointKey(at));
    const written = changes.written.get(name);
    const result = changes.waiting.has(name) ? ("none" as const) : changes.results.get(name);
    if (cell && (!written || written.styleOnly)) {
      const style = written ? { style: written.style } : {};
      const text = changed(source, prefix, cell, { ...style, result, formula: own.get(name) });
      edits.push({ start: cell.element.start, end: cell.element.end, text });
    } else if (written) {
      const text = newCell(prefix, name, written, {
        result,
        formula: changes.formulas.get(name),
        existed: cell !== undefined,
      });
      if (cell) edits.push({ start: cell.element.start, end: cell.element.end, text });
      else if (text !== "") {
        const line = fresh.get(at.row);
        if (line) line.push({ at, text });
        else fresh.set(at.row, [{ at, text }]);
      }
    }
  }
  const lines: { row: number; text: string }[] = [];
  for (const [row, cells] of fresh) {
    cells.sort((a, b) => a.at.col - b.at.col);
    const line = byRow.get(row);
    if (line) edits.push(...into(source, line, cells));
    else
      lines.push({
        row,
        text: `<${prefix}row r="${row + 1}">${cells.map((one) => one.text).join("")}</${prefix}row>`,
      });
  }
  edits.push(...newLines(source, data, rows, lines));
  if (changes.usedTo !== undefined) {
    const old = trailing.exec(source);
    const start = old?.index ?? source.length;
    const text = `<!--scient:formatted-after=${changes.usedTo + 1}-->`;
    edits.push({ start, end: source.length, text });
  }
  const replaced = edits.filter(({ start, end }) => end > start).map(({ start }) => start);
  edits.push(...places(source, rows, new Set(replaced)));
  const next = widened(source, [...fresh.values()].flat());
  if (next) edits.push(next);
  return splice(source, edits);
}

/** A shared formula lives in its first cell. When that is written over, the others get their own text. */
function sharedTexts(
  workbook: WorkbookHandle,
  file: FileSheet,
  written: ReadonlyMap<string, Written>,
): Map<string, string> {
  const replaced = (at: CellPoint) => {
    const one = written.get(cellName(at));
    return one !== undefined && !one.styleOnly;
  };
  const lost = new Map([...file.firsts].filter(([, first]) => replaced(first.at)));
  if (lost.size === 0) return new Map();
  const cells = file.formulas.flatMap((one) => {
    const from = one.shared === undefined ? undefined : lost.get(one.shared);
    return from && one.text === "" && !replaced(one.at) ? [{ from, to: one.at }] : [];
  });
  const texts = ownTexts(workbook, cells);
  return new Map(cells.map(({ to }, index) => [cellName(to), texts[index] ?? ""]));
}

/** A cell with another style, result or formula text, and all the rest as it was. */
function changed(
  source: string,
  prefix: string,
  { at, element }: PlacedCell,
  change: {
    readonly style?: number | null;
    readonly result: CellValue | "none" | undefined;
    readonly formula: string | undefined;
  },
): string {
  const { result } = change;
  const attributes = new Map(rawAttributes(source, element));
  attributes.set("r", `"${cellName(at)}"`);
  if (change.style !== undefined) attributes.set("s", `"${change.style ?? 0}"`);
  let formula = "";
  let rest = "";
  for (const one of children(source, element.contentStart, element.contentEnd))
    if (one.name === "f")
      formula =
        change.formula === undefined
          ? source.slice(one.start, one.end)
          : formulaElement(source, one, change.formula);
    else if (result === undefined || (one.name !== "v" && one.name !== "is"))
      rest += source.slice(one.start, one.end);
  let shown = "";
  if (result !== undefined) {
    attributes.delete("t");
    const { type, value } = content(
      prefix,
      result === "none" && formula === "" ? { kind: "empty" } : result,
      true,
    );
    if (type !== undefined) attributes.set("t", `"${type}"`);
    shown = value;
  }
  const inside = formula + shown + rest;
  const names = [...attributes].map(([name, value]) => ` ${name}=${value}`).join("");
  return inside === "" ? `<${prefix}c${names}/>` : `<${prefix}c${names}>${inside}</${prefix}c>`;
}

function newCell(
  prefix: string,
  name: string,
  { value: held, style, styleOnly, dressed }: Written,
  now: {
    readonly result: CellValue | "none" | undefined;
    readonly formula: string | undefined;
    readonly existed: boolean;
  },
): string {
  // The file has nothing here. What shows in it comes from a formula elsewhere, which fills several cells.
  const value: CellValue = styleOnly && dressed ? { kind: "empty" } : held;
  // A cell without a style would take its column's once it is no longer in the file.
  if (value.kind === "empty" && !now.existed && !style) return "";
  const start = `<${prefix}c r="${name}"${style ? ` s="${style}"` : ""}`;
  if (value.kind === "formula") {
    if (now.formula === undefined) throw new Error(`The formula in ${name} cannot be saved`);
    const { type, value: shown } = content(prefix, now.result ?? { kind: "empty" }, true);
    const kind = type === undefined ? "" : ` t="${type}"`;
    return `${start}${kind}><${prefix}f>${encodeXml(now.formula)}</${prefix}f>${shown}</${prefix}c>`;
  }
  const { type, value: shown } = content(prefix, value, false);
  if (shown === "") return `${start}/>`;
  return `${start}${type === undefined ? "" : ` t="${type}"`}>${shown}</${prefix}c>`;
}

function content(
  prefix: string,
  value: CellValue | "none",
  formula: boolean,
): { readonly type: string | undefined; readonly value: string } {
  // A kind without a result tells later that it was left to Excel, and not that a program wrote none.
  if (value === "none") return { type: "str", value: "" };
  const plain = (text: string) => `<${prefix}v>${text}</${prefix}v>`;
  switch (value.kind) {
    case "number":
      return { type: undefined, value: plain(String(value.value === 0 ? 0 : value.value)) };
    case "bool":
      return { type: "b", value: plain(value.value ? "1" : "0") };
    case "error":
      return { type: "e", value: plain(encodeXml(value.value)) };
    case "text": {
      const text = escapeText(value.value);
      if (formula) return { type: "str", value: plain(text) };
      const space = /^\s|\s$|\n/.test(value.value) ? ' xml:space="preserve"' : "";
      return {
        type: "inlineStr",
        value: `<${prefix}is><${prefix}t${space}>${text}</${prefix}t></${prefix}is>`,
      };
    }
    default:
      return { type: undefined, value: "" };
  }
}

/** Characters XML cannot hold are written _x000B_, and text that already looks like that is told apart. */
function escapeText(text: string): string {
  return encodeXml(text.replace(/_(?=x[\da-f]{4}_)/gi, "_x005F_")).replace(
    /[\u0000-\u0008\u000b-\u001f\ufffe\uffff]/g,
    (char) => `_x${char.charCodeAt(0).toString(16).toUpperCase().padStart(4, "0")}_`,
  );
}

function rawAttributes(source: string, element: XmlElement): [string, string][] {
  const tag = source.slice(element.start, element.contentStart);
  return [...tag.matchAll(/\s([^\s=/>]+)\s*=\s*("[^"]*"|'[^']*')/g)].map(([, name, value]) => [
    name ?? "",
    value ?? "",
  ]);
}

/** Puts new cells in a row that is already there, in the order of their columns. */
function into(
  source: string,
  { element, cells }: PlacedRow,
  fresh: readonly { readonly at: CellPoint; readonly text: string }[],
): Change[] {
  const open = source.slice(element.start, element.contentStart);
  const edits: Change[] = [];
  // How far the row's cells reach, which only speeds up reading, no longer holds.
  const spans = /\sspans\s*=\s*(?:"[^"]*"|'[^']*')/.exec(open);
  if (spans) {
    const start = element.start + spans.index;
    edits.push({ start, end: start + spans[0].length, text: "" });
  }
  if (open.endsWith("/>")) {
    const tag = /^<([^\s/>]+)/.exec(open)?.[1] ?? "row";
    const text = `>${fresh.map((one) => one.text).join("")}</${tag}>`;
    return [...edits, { start: element.contentStart - 2, end: element.contentStart, text }];
  }
  const groups = new Map<number, string>();
  for (const { at, text } of fresh) {
    const next = cells.find((cell) => cell.at.col > at.col);
    const place = next?.element.start ?? cells.at(-1)?.element.end ?? element.contentStart;
    groups.set(place, (groups.get(place) ?? "") + text);
  }
  for (const [place, text] of groups) edits.push({ start: place, end: place, text });
  return edits;
}

function newLines(
  source: string,
  data: XmlElement,
  rows: readonly PlacedRow[],
  lines: readonly { readonly row: number; readonly text: string }[],
): Change[] {
  if (lines.length === 0) return [];
  const sorted = lines.toSorted((a, b) => a.row - b.row);
  if (source.slice(data.start, data.contentStart).endsWith("/>")) {
    const tag = /^<([^\s/>]+)/.exec(source.slice(data.start, data.contentStart))?.[1] ?? "";
    const text = `>${sorted.map((one) => one.text).join("")}</${tag}>`;
    return [{ start: data.contentStart - 2, end: data.contentStart, text }];
  }
  const groups = new Map<number, string>();
  let index = 0;
  for (const { row, text } of sorted) {
    while (index < rows.length && (rows[index]?.row ?? 0) < row) index++;
    const place = rows[index]?.element.start ?? rows.at(-1)?.element.end ?? data.contentStart;
    groups.set(place, (groups.get(place) ?? "") + text);
  }
  return [...groups].map(([place, text]) => ({ start: place, end: place, text }));
}

/** Cells that leave out their place would move when others come before them, so each gets its own. */
function places(source: string, rows: readonly PlacedRow[], done: ReadonlySet<number>): Change[] {
  const edits: Change[] = [];
  const add = (element: XmlElement, place: string) => {
    if (element.attributes.has("r")) return;
    const tag = /^<[^\s/>]+/.exec(source.slice(element.start, element.start + 200))?.[0] ?? "";
    const start = element.start + tag.length;
    edits.push({ start, end: start, text: ` r="${place}"` });
  };
  for (const { row, element, cells } of rows) {
    add(element, String(row + 1));
    for (const { at, element: cell } of cells) if (!done.has(cell.start)) add(cell, cellName(at));
  }
  return edits;
}

/** The part of the sheet said to be in use has to reach the new cells: some programs read no further. */
function widened(source: string, fresh: readonly { readonly at: CellPoint }[]): Change | undefined {
  const dimension = child(source, rootElement(source), "dimension");
  const used = parseBox(dimension?.attributes.get("ref") ?? "");
  if (!dimension || !used || fresh.length === 0) return undefined;
  let { top, left, bottom, right } = used;
  for (const { at } of fresh) {
    top = Math.min(top, at.row);
    left = Math.min(left, at.col);
    bottom = Math.max(bottom, at.row);
    right = Math.max(right, at.col);
  }
  const start = source.indexOf("ref", dimension.start);
  const value = /ref\s*=\s*(?:"[^"]*"|'[^']*')/.exec(source.slice(start, dimension.contentStart));
  if (!value) return undefined;
  const reference = `${cellName({ row: top, col: left })}:${cellName({ row: bottom, col: right })}`;
  return { start, end: start + value[0].length, text: `ref="${reference}"` };
}

/** Asks Excel to work out every formula when it opens the file. */
export function recalculated(book: string): string {
  const root = rootElement(book);
  const settings = child(book, root, "calcPr");
  const prefix = /^<((?:[^\s/>:]+:)?)/.exec(book.slice(root.start, root.start + 100))?.[1] ?? "";
  if (settings) {
    const tag = book.slice(settings.start, settings.contentStart);
    const next = tag
      .replace(/\sfullCalcOnLoad\s*=\s*(?:"[^"]*"|'[^']*')/, "")
      .replace(/\s*(\/?>)$/, ' fullCalcOnLoad="1"$1');
    return splice(book, [{ start: settings.start, end: settings.contentStart, text: next }]);
  }
  // The order of a workbook's settings is fixed: these come before calcPr.
  const before = new Set(["sheets", "functionGroups", "externalReferences", "definedNames"]);
  let place = root.contentStart;
  for (const one of children(book, root.contentStart, root.contentEnd))
    if (before.has(one.name)) place = one.end;
  const text = `<${prefix}calcPr fullCalcOnLoad="1"/>`;
  return splice(book, [{ start: place, end: place, text }]);
}

/** Excel's list of the cells with formulas. It calls the file damaged when the list is wrong and makes a missing one. */
export function withoutChain(
  source: WorkbookPackage,
  parts: Map<string, string>,
): [WorkbookPackage, Map<string, string>] {
  const chain = source.linked(source.workbookPart, "/calcChain")[0];
  if (chain === undefined) return [source, parts];
  const slash = source.workbookPart.lastIndexOf("/");
  const links = `${source.workbookPart.slice(0, slash + 1)}_rels/${source.workbookPart.slice(slash + 1)}.rels`;
  for (const [part, mentions] of [
    [links, (one: XmlElement) => (one.attributes.get("Type") ?? "").endsWith("/calcChain")],
    [
      "[Content_Types].xml",
      (one: XmlElement) =>
        one.attributes.get("PartName")?.toLowerCase() === `/${chain}`.toLowerCase(),
    ],
  ] as const) {
    const text = source.text(part);
    const root = rootElement(text);
    parts.set(
      part,
      splice(
        text,
        [...children(text, root.contentStart, root.contentEnd)]
          .filter(mentions)
          .map(({ start, end }) => ({ start, end, text: "" })),
      ),
    );
  }
  const kept = new Map([...source.parts].filter(([name]) => name !== chain));
  return [{ ...source, parts: kept }, parts];
}
