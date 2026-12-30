import { strToU8, zipSync } from "fflate";
import { expect, it } from "vite-plus/test";

import { officeFactsOf } from "./officeFactsOf";

const zip = (files: Record<string, string>) =>
  zipSync(Object.fromEntries(Object.entries(files).map(([name, xml]) => [name, strToU8(xml)])));
const secret = "SECRET-NAME";

it("names what a file holds from closed words and never anything it says", () => {
  const word = officeFactsOf(
    "word",
    zip({
      "word/document.xml": `<w:p><w:pPr><w:bidi/></w:pPr><w:ins w:id="1" w:author="${secret}"><w:t>${secret}</w:t></w:ins></w:p><w:instrText> ADDIN ZOTERO_ITEM ${secret}</w:instrText>`,
      "word/comments.xml": `<w:t>${secret}</w:t>`,
      "docProps/app.xml": `<Company>${secret}</Company><Pages>14</Pages>`,
    }),
  );
  expect(word).toEqual({
    sizeBytes: expect.any(Number),
    itemCount: 14,
    contains: expect.arrayContaining([
      "comments",
      "right-to-left",
      "tracked-changes",
      "fields",
      "citations",
    ]),
  });
  expect(word.contains).toHaveLength(5);
  // Only the structure counts, not what someone wrote about it.
  const about = "<w:p><w:t>How to remove ADDIN ZOTERO and macros from a file</w:t></w:p>";
  expect(officeFactsOf("word", zip({ "word/document.xml": about })).contains).toEqual([]);
  const excel = officeFactsOf(
    "excel",
    zip({
      "xl/workbook.xml": `<sheet name="${secret}" state="hidden"/>`,
      "xl/worksheets/sheet1.xml": `<f t="shared">${secret}</f>`,
      "xl/worksheets/sheet2.xml": `<mergeCell ref="A1:B2"/>`,
      "xl/pivotTables/pivotTable1.xml": secret,
      "xl/vbaProject.bin": secret,
    }),
  );
  expect(excel.itemCount).toBe(2);
  expect(excel.contains?.toSorted()).toEqual([
    "hidden-sheets",
    "macros",
    "merged-cells",
    "pivot-tables",
  ]);
  expect(JSON.stringify([word, excel])).not.toContain(secret);
});

it("says nothing about the contents of a file it cannot read, and that it left a part out", () => {
  expect(officeFactsOf("word", strToU8("not a zip"))).toEqual({ sizeBytes: 9 });
  const large = officeFactsOf(
    "powerpoint",
    zip({
      "ppt/slides/slide1.xml": " ".repeat(9 * 1024 * 1024),
      "ppt/slides/slide2.xml": "<a:tbl>",
    }),
  );
  expect(large).toMatchObject({ itemCount: 2, contains: ["tables"], containsPartial: true });
});
