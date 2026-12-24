import type { NameLookup } from "./formulas.ts";
import type { WorkbookPackage } from "./package.ts";
import { child, children, rootElement, textOf } from "./xml.ts";

/** What the names and tables of a workbook stand for, seen from one of its sheets. */
export function workbookNames(source: WorkbookPackage): (sheet: number) => NameLookup {
  const shared = new Map<string, string>();
  const own = new Map<string, string>();
  for (const { name, part } of source.sheets) {
    const sheet = `'${name.replaceAll("'", "''")}'`;
    for (const table of source.linked(part, "/table")) {
      const { attributes } = rootElement(source.text(table));
      const range = attributes.get("ref");
      const called = attributes.get("displayName") ?? attributes.get("name");
      if (range !== undefined && called !== undefined)
        shared.set(called.toLowerCase(), `${sheet}!${range}`);
    }
  }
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
  return (sheet) => (name) =>
    own.get(`${sheet}!${name.toLowerCase()}`) ?? shared.get(name.toLowerCase());
}
