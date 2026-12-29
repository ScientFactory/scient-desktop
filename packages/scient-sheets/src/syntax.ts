import { openWorkbook, type WorkbookHandle } from "@betteroffice/xlsx";
import { strToU8, zipSync } from "fflate";

import { refusedByExcel } from "./excelFunctions.ts";
import { openPackage } from "./package.ts";
import { fileSheet } from "./results.ts";

let blank: WorkbookHandle | undefined;

/**
 * Why the engine cannot read a formula, or nothing when it can. It is tried in a blank workbook of its own: in the
 * open one the engine works everything out again just to answer, which takes a second in a large file.
 */
export function formulaProblem(formula: string): string | undefined {
  blank ??= openWorkbook(blankWorkbook());
  const sheetId = blank.sheetInfo().sheetIds[0] ?? "";
  const result = blank.validateEdits({
    expectVersion: blank.version(),
    steps: [
      {
        op: "setFormulas",
        target: { sheetId, range: { kind: "a1", a1: "A1" } },
        formulas: [[formula]],
      },
    ],
  });
  return result.ok ? refusedByExcel(formula) : "This formula cannot be read";
}

/** How a file spells these formulas: newer functions and the names inside LET get a prefix there. */
export function spelledFormulas(formulas: readonly string[]): string[] {
  if (formulas.length === 0) return [];
  const workbook = openWorkbook(blankWorkbook());
  try {
    workbook.applyOps(
      formulas.map((formula, row) => ({
        type: "setCell",
        sheet: 0,
        at: { row, col: 0 },
        cell: { value: { kind: "empty" }, formula },
      })),
    );
    const { formulas: saved } = fileSheet(
      openPackage(workbook.save()),
      "xl/worksheets/sheet1.xml",
      [],
    );
    const spelled = new Map(saved.map((one) => [one.at.row, one.text]));
    return formulas.map((formula, row) => {
      const text = spelled.get(row);
      if (text === undefined || text.replace(/_xl(?:fn|pm|udf|ws)\./g, "") !== formula)
        throw new Error(`The formula ${formula} cannot be saved`);
      return text;
    });
  } finally {
    workbook.dispose();
  }
}

function blankWorkbook(): Uint8Array {
  const main = "http://schemas.openxmlformats.org/spreadsheetml/2006/main";
  const office = "http://schemas.openxmlformats.org/officeDocument/2006/relationships";
  const packaged = "http://schemas.openxmlformats.org/package/2006";
  const type = "application/vnd.openxmlformats-officedocument.spreadsheetml";
  const link = (kind: string, target: string) =>
    `<Relationships xmlns="${packaged}/relationships"><Relationship Id="r1" Type="${office}/${kind}" Target="${target}"/></Relationships>`;
  const parts = {
    "[Content_Types].xml": `<Types xmlns="${packaged}/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Override PartName="/xl/workbook.xml" ContentType="${type}.sheet.main+xml"/><Override PartName="/xl/worksheets/sheet1.xml" ContentType="${type}.worksheet+xml"/></Types>`,
    "_rels/.rels": link("officeDocument", "xl/workbook.xml"),
    "xl/workbook.xml": `<workbook xmlns="${main}" xmlns:r="${office}"><sheets><sheet name="Sheet1" sheetId="1" r:id="r1"/></sheets></workbook>`,
    "xl/_rels/workbook.xml.rels": link("worksheet", "worksheets/sheet1.xml"),
    "xl/worksheets/sheet1.xml": `<worksheet xmlns="${main}"><sheetData/></worksheet>`,
  };
  return zipSync(
    Object.fromEntries(Object.entries(parts).map(([name, source]) => [name, strToU8(source)])),
  );
}
