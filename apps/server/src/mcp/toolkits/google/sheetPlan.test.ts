import { describe, expect, it } from "@effect/vitest";
import * as Yazl from "yazl";

import { columnIndex, columnName, numberRuns, parseRange, shiftFormula, toR1C1 } from "./a1.ts";
import {
  appendedRows,
  compareReads,
  groupBlocks,
  pageWrites,
  planAddresses,
  planWrite,
  splitBlock,
  verifyByKey,
  scratchAreas,
  sheetClipboard,
  SheetPlanError,
} from "./sheetPlan.ts";
import { readXlsx, serialToIso, type Cell, type Worksheet } from "./xlsx.ts";

const sheet = (
  rows: ReadonlyArray<ReadonlyArray<Cell["value"] | Cell>>,
  extra: Partial<Worksheet> = {},
): Worksheet => {
  const cells = new Map<number, Map<number, Cell>>();
  rows.forEach((line, index) => {
    const row = new Map<number, Cell>();
    line.forEach((value, col) => {
      if (value === null) return;
      row.set(col, typeof value === "object" ? value : { value });
    });
    if (row.size > 0) cells.set(index + 1, row);
  });
  return {
    name: "Sheet1",
    hidden: false,
    cells,
    hiddenRows: new Set(),
    hiddenColumns: new Set(),
    lastRow: rows.length,
    lastColumn: Math.max(...rows.map((line) => line.length - 1)),
    styledBottom: rows.length,
    styledRight: Math.max(...rows.map((line) => line.length - 1)),
    ...extra,
  };
};

describe("A1 addresses", () => {
  it("round-trips column names past Z", () => {
    for (const col of [0, 25, 26, 701, 702]) expect(columnIndex(columnName(col))).toBe(col);
    expect(columnName(26)).toBe("AA");
    expect(parseRange("'My tab'!$A$1:$F$31")).toEqual({ top: 1, left: 0, bottom: 31, right: 5 });
    expect(numberRuns([5, 2, 3, 4, 9])).toBe("2-5, 9");
    expect([serialToIso(45658), serialToIso(45658.5), serialToIso(0.25), serialToIso(60)]).toEqual([
      "2025-01-01",
      "2025-01-01 12:00:00",
      "06:00:00",
      "1900-02-28",
    ]);
  });

  it("shifts relative references only, outside strings and function names", () => {
    expect(shiftFormula('LEN(B2)&"B2"+$C$1+LOG10(A1)+Other!D4+SUM(E:E)', 2, 1)).toBe(
      'LEN(C4)&"B2"+$C$1+LOG10(B3)+Other!E6+SUM(F:F)',
    );
  });

  it("writes formulas in R1C1 relative to the cell they land in", () => {
    expect(toR1C1("=LEN(B5)+$A$1", { row: 5, col: 5 })).toBe("=LEN(R[0]C[-4])+R1C1");
  });
});

describe("planWrite", () => {
  const table = sheet([
    ["Title", null, null],
    ["Key", "Status", "Note"],
    ["R1", "open", "a"],
    ["R2", "done", "b"],
    [null, null, false],
  ]);

  it("finds rows by key and columns by header, never by row number", () => {
    const plan = planWrite(table, {
      keyColumn: "Key",
      rows: [
        { key: "R2", values: { Status: "open", Note: "b" } },
        { key: "R1", values: { note: "  spaced  " } },
      ],
    });
    expect(plan.headerRow).toBe(2);
    expect(plan.unchanged).toBe(1);
    expect(plan.changes.map(({ cell, before, after }) => [cell, before, after])).toEqual([
      ["B4", "done", "open"],
      ["C3", "a", "  spaced  "],
    ]);
  });

  it("refuses unknown headers, duplicate keys and missing keys unless adding", () => {
    expect(() =>
      planWrite(table, { keyColumn: "Key", rows: [{ key: "R1", values: { Nope: 1 } }] }),
    ).toThrow(/No column "Nope".*"Key", "Status", "Note"/);
    const duplicated = sheet([["Key"], ["R1"], ["R1"]]);
    expect(() =>
      planWrite(duplicated, { keyColumn: "Key", rows: [{ key: "R1", values: {} }] }),
    ).toThrow(SheetPlanError);
    expect(() => planWrite(table, { keyColumn: "Key", rows: [{ key: "R9", values: {} }] })).toThrow(
      /addMissing/,
    );
  });

  it("adds missing keys below the table, formatted like the last keyed row", () => {
    const plan = planWrite(table, {
      keyColumn: "Key",
      addMissing: true,
      rows: [{ key: "R3", values: { Status: "new" } }],
    });
    // Row 5 holds only a stray checkbox: new rows go below it, but copy row 4.
    expect(plan.added).toMatchObject([{ row: 6, key: "R3" }]);
    expect(plan.added[0]!.cells.map((cell) => [cell.cell, cell.after])).toEqual([
      ["A6", "R3"],
      ["B6", "new"],
    ]);
    expect(plan.templateRow).toBe(4);
  });

  it("compares formulas ignoring case and spacing", () => {
    const withFormula = sheet([
      ["Key", "Len"],
      ["R1", { value: 2, formula: "=LEN(A2)" }],
    ]);
    const plan = planWrite(withFormula, {
      keyColumn: "Key",
      rows: [{ key: "R1", values: { Len: { formula: "=len( A2 )" } } }],
    });
    expect(plan.changes).toEqual([]);
  });
});

describe("blocks, clipboard and scratch", () => {
  it("groups adjacent cells into rectangles", () => {
    const blocks = groupBlocks([
      { row: 3, col: 1, value: "a" },
      { row: 3, col: 2, value: "b" },
      { row: 4, col: 1, value: "c" },
      { row: 4, col: 2, value: "d" },
      { row: 9, col: 1, value: "e" },
    ]);
    expect(blocks.map(({ top, left, bottom, right }) => [top, left, bottom, right])).toEqual([
      [3, 1, 4, 2],
      [9, 1, 9, 1],
    ]);
    expect(blocks[0]!.values).toEqual([
      ["a", "b"],
      ["c", "d"],
    ]);
  });

  it("carries exact types in Sheets' clipboard HTML", () => {
    const { html, text } = sheetClipboard({
      top: 2,
      left: 1,
      bottom: 2,
      right: 5,
      values: [["007", 42, true, null, { formula: "=A2*2" }, "<a>\nb"].slice(0, 5)],
    });
    expect(html).toContain(
      'data-sheets-value="{&quot;1&quot;:2,&quot;2&quot;:&quot;007&quot;}">007</td>',
    );
    expect(html).toContain("{&quot;1&quot;:3,&quot;3&quot;:42}");
    expect(html).toContain('{&quot;1&quot;:4,&quot;4&quot;:1}">TRUE');
    expect(html).toContain("<td></td>");
    expect(html).toContain('data-sheets-formula="=R[0]C[-5]*2"');
    expect(text).toBe("007\t42\tTRUE\t\t=A2*2");
    const escaped = sheetClipboard({ top: 1, left: 0, bottom: 1, right: 0, values: [["<a>\nb"]] });
    expect(escaped.html).toContain("&lt;a&gt;<br/>b</td>");
    expect(escaped.text).toBe('"<a>\nb"');
  });

  it("stages blocks past every formatted column, on rows nobody hid", () => {
    const { areas, bounds } = scratchAreas(
      sheet([["a", "b", "c"]], { styledRight: 4, hiddenRows: new Set([2]) }),
      [
        { top: 10, left: 0, bottom: 10, right: 1 },
        { top: 20, left: 2, bottom: 21, right: 2 },
      ],
    );
    expect(areas).toEqual([
      { top: 1, bottom: 1, left: 6, right: 7 },
      { top: 3, bottom: 4, left: 6, right: 6 },
    ]);
    expect(bounds).toEqual({ top: 1, bottom: 4, left: 6, right: 7 });
  });
});

describe("compareReads", () => {
  it("reports outside changes, a filter left off and a vanished tab", () => {
    const before = {
      sheets: [
        sheet(
          [
            ["Key", "V"],
            ["R1", "a"],
            ["R2", "b"],
          ],
          { filter: parseRange("A1:B3")! },
        ),
      ],
    };
    const after = {
      sheets: [
        sheet([
          ["Key", "V"],
          ["R1", "x"],
          ["R2", "c"],
        ]),
      ],
    };
    const result = compareReads(before, after, { sheet: "Sheet1", cells: new Set(["B2"]) });
    expect(result.outside).toEqual([{ sheet: "Sheet1", cell: "B3", before: "b", after: "c" }]);
    expect(result.structure).toEqual(["Sheet1: filter is on none, expected A1:B3."]);
    const gone = compareReads(
      before,
      { sheets: [{ ...after.sheets[0]!, name: "Other" }] },
      {
        sheet: "Sheet1",
        cells: new Set(["B2"]),
      },
    );
    expect(gone.structure).toContain("Tab Sheet1 is gone.");
  });
});

describe("review fixes", () => {
  it("refuses a header that matches several columns only by case, and two names for one column", () => {
    const cased = sheet([
      ["Key", "Status", "STATUS"],
      ["R1", "a", "b"],
    ]);
    expect(() =>
      planWrite(cased, { keyColumn: "Key", rows: [{ key: "R1", values: { status: "x" } }] }),
    ).toThrow(/matches "Status" \(B\) and "STATUS" \(C\)/);
    expect(
      planWrite(cased, { keyColumn: "Key", rows: [{ key: "R1", values: { STATUS: "x" } }] })
        .changes[0]!.cell,
    ).toBe("C2");
    const single = sheet([
      ["Key", "Status"],
      ["R1", "a"],
    ]);
    expect(() =>
      planWrite(single, {
        keyColumn: "Key",
        rows: [{ key: "R1", values: { Status: "x", status: "y" } }],
      }),
    ).toThrow(/both column B/);
  });

  it("keeps an explicit null in a new row where the template has a formula", () => {
    const table = sheet([
      ["Key", "V", "W"],
      ["R1", { value: 2, formula: "=LEN(A2)" }, { value: 3, formula: "=LEN(A2)+1" }],
    ]);
    const plan = planWrite(table, {
      keyColumn: "Key",
      addMissing: true,
      rows: [{ key: "R2", values: { V: null } }],
    });
    expect(appendedRows(table, plan)[0]!.cells.map((cell) => [cell.cell, cell.value])).toEqual([
      ["A3", "R2"],
      ["B3", null],
      ["C3", { formula: "=LEN(A3)+1" }],
    ]);
  });

  it("splits a block that is too large for one call, and packs calls under the limit", () => {
    const rows = [["Key", "Code"], ...Array.from({ length: 500 }, (_, i) => [`R${i}`, "x"])];
    const table = sheet(rows);
    const plan = planWrite(table, {
      keyColumn: "Key",
      rows: Array.from({ length: 500 }, (_, i) => ({ key: `R${i}`, values: { Code: "007" } })),
    });
    const limit = 20_000;
    const writes = pageWrites(table, plan, [], limit);
    expect(writes.calls.length).toBeGreaterThan(1);
    for (const call of writes.calls)
      expect(JSON.stringify(call).length).toBeLessThanOrEqual(limit + 2);
    const targets = writes.calls.flatMap((call) => call.blocks).map((block) => block.target);
    expect(targets[0]).toMatch(/^B2:B\d+$/);
    expect(targets.at(-1)).toMatch(/:B501$/);
    expect(() =>
      splitBlock({ top: 1, left: 0, bottom: 1, right: 0, values: [["x".repeat(30_000)]] }, limit),
    ).toThrow(/too long to paste/);
  });

  it("verifies by key: a sorted sheet or a vanished tab fails even if the address holds the value", () => {
    const request = { keyColumn: "Key", rows: [{ key: "R1", values: { V: "done" } }] };
    const sorted = {
      sheets: [
        sheet([
          ["Key", "V"],
          ["R2", "done"],
          ["R1", "open"],
        ]),
      ],
    };
    expect(verifyByKey(sorted, "Sheet1", request, 1, []).mismatches).toEqual([
      { key: "R1", column: "V", cell: "B3", expected: "done", actual: "open" },
    ]);
    const renamed = { sheets: [{ ...sorted.sheets[0]!, name: "Old" }] };
    expect(verifyByKey(renamed, "Sheet1", request, 1, []).problems).toEqual([
      "Tab Sheet1 is not in the sheet any more.",
    ]);
  });

  it("notices a header moving under a new row between two reads", () => {
    const request = {
      keyColumn: "Key",
      addMissing: true,
      rows: [{ key: "R2", values: { V: "x" } }],
    };
    const first = planWrite(
      sheet([
        ["Key", "V", "W"],
        ["R1", "a", "b"],
      ]),
      request,
    );
    const swapped = planWrite(
      sheet([
        ["Key", "W", "V"],
        ["R1", "b", "a"],
      ]),
      request,
    );
    expect(planAddresses(swapped)).not.toBe(planAddresses(first));
  });

  it("compares formulas without merging quoted sheet names", () => {
    const table = sheet([
      ["Key", "V"],
      ["R1", { value: 1, formula: "='AB'!C3" }],
    ]);
    const plan = planWrite(table, {
      keyColumn: "Key",
      rows: [{ key: "R1", values: { V: { formula: "='A B'!C3" } } }],
    });
    expect(plan.changes).toHaveLength(1);
  });
});

const zip = async (files: Record<string, string>) => {
  const file = new Yazl.ZipFile();
  for (const [name, text] of Object.entries(files)) file.addBuffer(Buffer.from(text), name);
  file.end();
  const chunks: Buffer[] = [];
  for await (const chunk of file.outputStream) chunks.push(chunk as Buffer);
  return new Uint8Array(Buffer.concat(chunks));
};

describe("third review", () => {
  it("expects a new row's key in later blocks once an earlier block has written it", () => {
    const table = sheet([
      ["Key", "A", "B", "C"],
      ["R0", "x", "y", "z"],
    ]);
    const long = "v".repeat(7_500);
    const plan = planWrite(table, {
      keyColumn: "Key",
      addMissing: true,
      rows: [{ key: "R1", values: { A: long, B: long, C: long } }],
    });
    const writes = pageWrites(table, plan, appendedRows(table, plan), 40_000);
    expect(writes.calls.length).toBeGreaterThan(1);
    const blocks = writes.calls.flatMap((call) => call.blocks);
    expect(blocks.map((block) => block.target)).toEqual(["A3:B3", "C3", "D3"]);
    expect(
      blocks.map((block) => block.checks.find((check) => check.range === "A3")?.expect),
    ).toEqual([[""], ["R1"], ["R1"]]);
  });

  it("gives every block its own header and key checks, checked right before its paste", () => {
    const table = sheet([
      ["Key", "Status"],
      ["R1", "open"],
      ["R2", "x"],
      ["R3", "open"],
    ]);
    const plan = planWrite(table, {
      keyColumn: "Key",
      rows: [
        { key: "R1", values: { Status: "done" } },
        { key: "R3", values: { Status: "done" } },
      ],
    });
    const writes = pageWrites(table, plan, [], 40_000);
    expect(writes.calls).toHaveLength(1);
    expect(writes.calls[0]!.blocks.map((block) => block.checks)).toEqual([
      [
        { range: "B1", expect: ["Status"], across: true },
        { range: "A2", expect: ["R1"] },
      ],
      [
        { range: "B1", expect: ["Status"], across: true },
        { range: "A4", expect: ["R3"] },
      ],
    ]);
  });
});

describe("readXlsx", () => {
  it("reads every tab with shared formulas, hidden rows and columns, filters and dates", async () => {
    const bytes = await zip({
      "xl/workbook.xml":
        '<workbook xmlns:r="r"><sheets><sheet name="Data" r:id="rId1"/><sheet name="Old" state="hidden" r:id="rId2"/></sheets></workbook>',
      "xl/_rels/workbook.xml.rels":
        '<Relationships><Relationship Id="rId1" Target="worksheets/sheet1.xml"/><Relationship Id="rId2" Target="worksheets/sheet2.xml"/></Relationships>',
      "xl/sharedStrings.xml":
        '<sst><si><t>Key</t></si><si><r><t>00</t></r><r><t>7</t></r></si><si><t xml:space="preserve">  sp  </t></si></sst>',
      "xl/styles.xml":
        '<styleSheet><cellXfs><xf numFmtId="0"/><xf numFmtId="14"/></cellXfs></styleSheet>',
      "xl/worksheets/sheet1.xml":
        '<worksheet><cols><col min="3" max="3" hidden="1"/></cols><sheetData>' +
        '<row r="1"><c r="A1" t="s"><v>0</v></c><c r="B1" t="s"><v>1</v></c></row>' +
        '<row r="2" hidden="1"><c r="A2" t="s"><v>2</v></c><c r="B2"><f t="shared" ref="B2:B3" si="0">LEN(A2)</f><v>6</v></c><c r="C2" s="1"><v>46374</v></c></row>' +
        '<row r="3"><c r="A3" t="b"><v>1</v></c><c r="B3"><f t="shared" si="0"/><v>4</v></c><c r="D3" t="inlineStr"><is><t>inline</t></is></c><c r="F3" s="1"/></row>' +
        '</sheetData><autoFilter ref="A1:D3"/></worksheet>',
      "xl/worksheets/sheet2.xml": "<worksheet><sheetData/></worksheet>",
    });
    const workbook = await readXlsx(bytes);
    const [data, old] = workbook.sheets;
    expect(old).toMatchObject({ name: "Old", hidden: true, lastRow: 0 });
    expect(data!.cells.get(1)?.get(1)).toEqual({ value: "007" });
    expect(data!.cells.get(2)?.get(0)).toEqual({ value: "  sp  " });
    expect(data!.cells.get(3)?.get(1)).toEqual({ value: 4, formula: "=LEN(A3)" });
    expect(data!.cells.get(2)?.get(2)).toEqual({ value: 46374, date: true });
    expect(data!.cells.get(3)?.get(0)).toEqual({ value: true });
    expect(data!.cells.get(3)?.get(3)).toEqual({ value: "inline" });
    expect([...data!.hiddenRows]).toEqual([2]);
    expect([...data!.hiddenColumns]).toEqual([2]);
    expect(data!.filter).toEqual({ top: 1, left: 0, bottom: 3, right: 3 });
    // The formatted empty F3 counts for staging, not for content.
    expect([data!.lastColumn, data!.styledRight]).toEqual([3, 5]);
  });
});
