import { type NameLookup, oneColumn } from "./formulas.ts";
import type { WorkbookPackage } from "./package.ts";
import { boxName, type CellBox, parseBox } from "./refs.ts";
import { child, children, rootElement, textOf } from "./xml.ts";

/** The tables of a workbook by their name in small letters. */
export function workbookTables(source: WorkbookPackage): ReadonlyMap<string, Table> {
  const tables = new Map<string, Table>();
  for (const { name, part } of source.sheets) {
    const sheet = `'${name.replaceAll("'", "''")}'`;
    for (const table of source.linked(part, "/table")) {
      const text = source.text(table);
      const root = rootElement(text);
      const { attributes } = root;
      const box = parseBox(attributes.get("ref") ?? "");
      const called = attributes.get("displayName") ?? attributes.get("name");
      if (!box || called === undefined) continue;
      const list = child(text, root, "tableColumns");
      const columns = list ? [...children(text, list.contentStart, list.contentEnd)] : [];
      tables.set(called.toLowerCase(), {
        sheet,
        box,
        body: {
          ...box,
          top: box.top + Number(attributes.get("headerRowCount") ?? 1),
          bottom: box.bottom - Number(attributes.get("totalsRowCount") ?? 0),
        },
        columns: columns.map((one) => headingOf(one.attributes.get("name") ?? "")),
      });
    }
  }
  return tables;
}

/** What the workbook's own names stand for, without those Excel makes for printing and filters. */
export function definitionsIn(source: WorkbookPackage): string[] {
  const workbook = source.text(source.workbookPart);
  const list = child(workbook, rootElement(workbook), "definedNames");
  if (!list) return [];
  return [...children(workbook, list.contentStart, list.contentEnd)].flatMap((one) =>
    one.attributes.get("name")?.startsWith("_xlnm.") ? [] : [textOf(workbook, one)],
  );
}

/** What the names and tables of a workbook stand for, seen from one of its sheets. */
export function workbookNames(
  source: WorkbookPackage,
  tables = workbookTables(source),
): (sheet: number) => NameLookup {
  const shared = new Map<string, string>();
  const own = new Map<string, string>();
  const workbook = source.text(source.workbookPart);
  const list = child(workbook, rootElement(workbook), "definedNames");
  if (list)
    for (const one of children(workbook, list.contentStart, list.contentEnd)) {
      const name = one.attributes.get("name")?.toLowerCase();
      const scope = one.attributes.get("localSheetId");
      if (name === undefined) continue;
      if (scope === undefined) shared.set(name, textOf(workbook, one));
      else own.set(`${Number(scope)}!${name}`, textOf(workbook, one));
    }
  return (sheet) => (name, part) => {
    const key = name.toLowerCase();
    const table = tables.get(key);
    return own.get(`${sheet}!${key}`) ?? shared.get(key) ?? (table && partOf(table, part));
  };
}

export interface Table {
  /** As a formula spells it. */
  readonly sheet: string;
  readonly box: CellBox;
  /** Without headings and totals. */
  readonly body: CellBox;
  readonly columns: readonly string[];
}

/** The list of columns writes a line break as _x000a_. */
const headingOf = (name: string) =>
  name
    .replace(/_x([\da-f]{4})_/gi, (_, code: string) => String.fromCharCode(parseInt(code, 16)))
    .toLowerCase();

/** Which column of a table a formula means, or -1. Spaces count in a heading, but may also stand around it. */
function columnAt({ columns }: Table, name: string): number {
  const exact = columns.indexOf(name.toLowerCase());
  return exact < 0 ? columns.indexOf(name.trim().toLowerCase()) : exact;
}

const fixedName = (box: CellBox) => boxName(box).replace(/([A-Z]+)(\d+)/g, "$$$1$$$2");

/** The cells of a table that this stands for, or all of them if it is not simply a column. */
function partOf(table: Table, part: string | undefined) {
  const { box, body } = table;
  const cells = (one: CellBox) => `${table.sheet}!${fixedName(one)}`;
  if (part === undefined || part === "") return cells(body);
  const name = /^(?:@|\[#This Row\]\s*,\s*)\[?([^[\]#@',:]+)\]?$/i.exec(part)?.[1] ?? part;
  if (!oneColumn.test(name)) return cells(box);
  const index = columnAt(table, name);
  const col = body.left + index;
  return index < 0 ? undefined : cells({ ...body, left: col, right: col });
}
