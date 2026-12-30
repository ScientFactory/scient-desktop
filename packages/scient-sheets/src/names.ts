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
        columns: columns.map((one) => columnKey(one.attributes.get("name") ?? "")),
      });
    }
  }
  return tables;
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

/** A line break in a heading is written _x000a_ in the list of columns. */
export const columnKey = (name: string) =>
  name
    .replace(/_x000[ad]_/gi, "\n")
    .replace(/\s+/g, " ")
    .trim()
    .toLowerCase();

/** The cells of a table that this stands for, or all of them if it is not simply a column. */
function partOf({ sheet, box, body, columns }: Table, part: string | undefined) {
  if (part === undefined || part === "") return `${sheet}!${boxName(body)}`;
  const name = /^(?:@|\[#This Row\]\s*,\s*)\[?([^[\]#@',:]+)\]?$/i.exec(part)?.[1] ?? part;
  if (!oneColumn.test(name)) return `${sheet}!${boxName(box)}`;
  const index = columns.indexOf(columnKey(name));
  const col = body.left + index;
  return index < 0 ? undefined : `${sheet}!${boxName({ ...body, left: col, right: col })}`;
}
