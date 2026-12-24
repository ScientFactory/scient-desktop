import { strFromU8, strToU8, unzipSync, zipSync } from "fflate";
import { describe, expect, it } from "vite-plus/test";

import { formulaUses } from "./formulas.ts";
import { checkSaved, type Written } from "./index.ts";
import { makeWorkbook, numberCell, textCell } from "./testWorkbook.ts";

const original = makeWorkbook(
  {
    Data: `<cols><col min="1" max="1" width="20" customWidth="1"/></cols><sheetData><row r="1" ht="30" customHeight="1">${textCell("A1", "ID", 3)}<c r="B1" t="s"><v>0</v></c></row><row r="2">${numberCell("A2", 5)}<c r="B2"><f>A2*2</f><v>10</v></c><c r="C2" cm="1"><f t="array" ref="C2:C3">A2:A3</f><v>5</v></c></row><row r="3">${numberCell("A3", 6)}<c r="B3" s="4"><f>B2+1</f><v>11</v></c><c r="C3"><v>6</v></c></row></sheetData><conditionalFormatting sqref="A2:A3"><cfRule type="cellIs" priority="1" operator="greaterThan"><formula>5</formula></cfRule></conditionalFormatting>`,
  },
  {
    strings:
      '<si><r><t>H</t></r><r><rPr><vertAlign val="subscript"/></rPr><t>2</t></r><r><t>O</t></r></si>',
  },
);

/** The workbook after someone changed its parts' XML. */
function changed(part: string, change: (source: string) => string): Uint8Array {
  const parts = unzipSync(original);
  const source = strFromU8(parts[part] ?? new Uint8Array());
  const next = change(source);
  if (next === source) throw new Error("The change did not apply");
  return zipSync({ ...parts, [part]: strToU8(next) });
}

function found(saved: Uint8Array, written: Record<string, Written> = {}): string[] {
  const cells = new Map(Object.entries(written));
  return checkSaved(original, saved, cells.size > 0 ? new Map([[0, cells]]) : new Map()).map(
    (one) => one.what,
  );
}

const sheet = "xl/worksheets/sheet1.xml";

describe("the check on a saved workbook", () => {
  it("accepts the same file, however its XML is spelled", () => {
    expect(found(original)).toEqual([]);
    expect(found(changed(sheet, (xml) => xml.replace("<cols>", "<cols>\n  ")))).toEqual([]);
  });

  it.each<[string, string, (source: string) => string, string]>([
    [
      "a value",
      sheet,
      (xml) => xml.replace('<v>5</v></c><c r="B2"', '<v>5.0000001</v></c><c r="B2"'),
      "A2 has another value",
    ],
    ["a cell", sheet, (xml) => xml.replace(numberCell("A3", 6), ""), "A3 is missing"],
    [
      "a number made text",
      sheet,
      (xml) => xml.replace(numberCell("A3", 6), textCell("A3", "6")),
      "A3 has another value",
    ],
    [
      "part of a word's font",
      "xl/sharedStrings.xml",
      (xml) => xml.replace('<rPr><vertAlign val="subscript"/></rPr>', ""),
      "B1 has another value",
    ],
    [
      "a format",
      sheet,
      (xml) => xml.replace('r="B3" s="4"', 'r="B3" s="1"'),
      "B3 has another format",
    ],
    ["a formula", sheet, (xml) => xml.replace("A2*2", "A2*3"), "B2 has another formula"],
    [
      "a formula turned into its result",
      sheet,
      (xml) => xml.replace("<f>A2*2</f>", ""),
      "B2 has another formula",
    ],
    ["the array mark", sheet, (xml) => xml.replace(' cm="1"', ""), "C2 lost its settings"],
    ["a result", sheet, (xml) => xml.replace("<v>10</v>", ""), "B2 lost its result"],
    [
      "a row's height",
      sheet,
      (xml) => xml.replace(' ht="30" customHeight="1"', ""),
      "Row 1 lost its settings",
    ],
    ["a column's width", sheet, (xml) => xml.replace('width="20"', 'width="9"'), "cols changed"],
    [
      "a highlighting rule",
      sheet,
      (xml) => xml.replace(/<conditionalFormatting.*<\/conditionalFormatting>/, ""),
      "conditionalFormatting changed",
    ],
    [
      "a style others use",
      "xl/styles.xml",
      (xml) => xml.replace('<xf numFmtId="49"', '<xf numFmtId="0"'),
      "cellXfs changed",
    ],
    [
      "a new cell nobody typed",
      sheet,
      (xml) => xml.replace(numberCell("A3", 6), `${numberCell("A3", 6)}${numberCell("D3", 1)}`),
      "D3 was empty",
    ],
  ])("notices %s", (_, part, change, what) => {
    expect(found(changed(part, change))).toEqual([what]);
  });

  it("notices a missing part and an unreadable file", () => {
    const { "xl/styles.xml": _, ...rest } = unzipSync(original);
    expect(found(zipSync(rest))).toContain("The part is missing");
    expect(found(new Uint8Array([1, 2, 3]))[0]).toContain("cannot be read");
  });

  it("a formula's result may follow an edit, and only then", () => {
    const now = (xml: string) => xml.replace("<v>11</v>", "<v>13</v>");
    expect(found(changed(sheet, now))).toEqual([
      "B3 has another result, though nothing it uses was edited",
    ]);
    const edited = (xml: string) =>
      now(xml).replace("<v>10</v>", "<v>12</v>").replace(numberCell("A2", 5), numberCell("A2", 6));
    const written = { A2: { value: { kind: "number", value: 6 }, style: 0 } } as const;
    expect(found(changed(sheet, edited), written)).toEqual([]);
  });

  it("a written cell must hold what was written, with its format", () => {
    const text = { value: { kind: "text", value: "00123" }, style: 1 } as const;
    const save = (cell: string) => changed(sheet, (xml) => xml.replace(numberCell("A3", 6), cell));
    expect(found(save(textCell("A3", "00123", 1)), { A3: text })).toEqual([]);
    expect(found(save(numberCell("A3", 123, 1)), { A3: text })).toEqual([
      "A3 does not hold what was entered",
    ]);
    expect(found(save(textCell("A3", "00123")), { A3: text })).toEqual(["A3 has another format"]);
  });
});

describe("what a formula uses", () => {
  const uses = (formula: string, rows = 0, columns = 0) => {
    const { cells, unknown, timed } = formulaUses(formula, { rows, columns });
    return [
      cells.map(({ sheet: name, box }) => [name, box.top, box.left, box.bottom, box.right]),
      unknown || timed,
    ];
  };

  it("finds cells, ranges and other sheets", () => {
    expect(uses("A1+$B$2")).toEqual([
      [
        [undefined, 0, 0, 0, 0],
        [undefined, 1, 1, 1, 1],
      ],
      false,
    ]);
    expect(uses("SUM('My data'!A1:B3)*1E5")).toEqual([[["My data", 0, 0, 2, 1]], false]);
    expect(uses("SUM(B:B)+SUM($3:3)")).toEqual([
      [
        [undefined, 0, 1, 1_048_575, 1],
        [undefined, 2, 0, 2, 16_383],
      ],
      false,
    ]);
    expect(uses('IF(A1="B2",TRUE,LOG10(5))')).toEqual([[[undefined, 0, 0, 0, 0]], false]);
    expect(uses("A1+$B$2+C$3", 2, 1)).toEqual([
      [
        [undefined, 2, 1, 2, 1],
        [undefined, 1, 1, 1, 1],
        [undefined, 2, 3, 2, 3],
      ],
      false,
    ]);
  });

  it("knows when the text does not say everything", () => {
    for (const formula of ["NOW()", "Rate*2", "SUM(Table1[Age])", "OFFSET(A1,1,1)"])
      expect(uses(formula)[1], formula).toBe(true);
  });
});
