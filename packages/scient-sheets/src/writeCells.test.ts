// oxlint-disable effecttsgo/node-builtin-import -- The engine's WASM file is read straight from its package.
import * as NodeFS from "node:fs";
import * as NodeModule from "node:module";
import * as NodePath from "node:path";

import { initWasm, openWorkbook } from "@betteroffice/xlsx";
import { strFromU8, strToU8, unzipSync, zipSync } from "fflate";
import { beforeAll, describe, expect, it } from "vite-plus/test";

import { parseCell, regionFromLocale, type SetValue, SheetSession } from "./index.ts";
import { makeWorkbook, numberCell, textCell } from "./testWorkbook.ts";

beforeAll(async () => {
  const entry = NodeModule.createRequire(import.meta.url).resolve("@betteroffice/xlsx");
  await initWasm(
    NodeFS.readFileSync(NodePath.join(NodePath.dirname(entry), "generated/xlsx_wasm_bg.wasm")),
  );
});

function open(file: Uint8Array) {
  const session = new SheetSession(openWorkbook, file, {
    region: regionFromLocale("en-GB"),
    year: 2026,
  });
  const point = (name: string) => parseCell(name) ?? { row: 0, col: 0 };
  const read = (name: string) => {
    const at = point(name);
    const result = session.workbook.readCells({
      ranges: [
        {
          sheetId: session.workbook.sheetInfo().sheetIds[0] ?? "",
          range: { kind: "rowCol", start: at, end: at },
        },
      ],
    });
    return result.ok ? result.ranges[0]?.cells[0]?.[0] : undefined;
  };
  const bytes = () => {
    const outcome = session.save();
    if (!outcome.ok) throw new Error(JSON.stringify(outcome.problems));
    return outcome.bytes;
  };
  const sheet = () => strFromU8(unzipSync(bytes())["xl/worksheets/sheet1.xml"] ?? new Uint8Array());
  return {
    session,
    bytes,
    sheet,
    type: (at: string, text: string) =>
      session.run({ kind: "enter", sheet: 0, at: point(at), text }),
    set: (at: string, value: SetValue) =>
      session.run({ kind: "set", sheet: 0, at: point(at), rows: [[value]] }),
    undo: () => session.run({ kind: "undo" }),
    shown: (name: string) => read(name)?.displayText,
    values: (...names: string[]) =>
      names.map((name) => {
        const value = read(name)?.value;
        return value && "value" in value ? value.value : null;
      }),
    saved: (name: string) => new RegExp(`<c r="${name}"[^>]*?(?:/>|>.*?</c>)`).exec(sheet())?.[0],
  };
}

const formula = (at: string, text: string, value: number) =>
  `<c r="${at}"><f>${text}</f><v>${value}</v></c>`;

describe("cells whose place the file leaves out", () => {
  it.each([
    [true, true],
    [true, false],
    [false, true],
    [false, false],
  ])("are all kept (rows numbered: %s, cells named: %s)", (rows, cells) => {
    const cell = (col: string, row: number, value: number) =>
      `<c${cells ? ` r="${col}${row}"` : ""}><v>${value}</v></c>`;
    const lines = [1, 2, 3, 4].map(
      (row) =>
        `<row${rows ? ` r="${row}"` : ""}>${cell("A", row, row * 10 + 1)}${cell("B", row, row * 10 + 2)}</row>`,
    );
    const file = makeWorkbook({ Numbers: `<sheetData>${lines.join("")}</sheetData>` });
    const book = open(file);
    expect(book.values("A1", "A2", "A3", "A4")).toEqual([11, 21, 31, 41]);
    book.type("BP513", "QZ91x");
    const numbers = () => [...book.sheet().matchAll(/<v>(\d+)<\/v>/g)].map(([, value]) => value);
    expect(numbers()).toEqual(["11", "12", "21", "22", "31", "32", "41", "42"]);
    book.type("B2", "7");
    book.type("C3", "8");
    expect(numbers()).toEqual(["11", "12", "21", "7", "31", "32", "8", "41", "42"]);
    const again = open(book.bytes());
    expect(again.values("A1", "B2", "C3", "A4", "B4", "BP513")).toEqual([
      11,
      7,
      8,
      41,
      42,
      "QZ91x",
    ]);
  });
});

describe("results the engine does not get", () => {
  // The file says 99 where the engine gets 10, as when it does not know a function's finer points.
  const file = makeWorkbook({
    Data: `<sheetData><row r="1">${numberCell("A1", 5)}${formula("B1", "A1*2", 99)}${formula("C1", "B1+1", 100)}${formula("D1", "A2*2", 12)}</row><row r="2">${numberCell("A2", 6)}<c r="B2" cm="1"><f t="array" ref="B2:B4">A1:A3</f><v>1</v></c></row><row r="3"><c r="B3"><v>2</v></c></row><row r="4"><c r="B4"><v>3</v></c></row></sheetData>`,
  });

  it("are shown and saved as the file has them", () => {
    const book = open(file);
    expect(book.values("B1", "C1", "B2", "B3", "B4")).toEqual([99, 100, 1, 2, 3]);
    expect(book.session.editText(0, { row: 0, col: 1 })).toBe("=A1*2");
    book.type("BP513", "note");
    for (const cell of [formula("B1", "A1*2", 99), formula("C1", "B1+1", 100)])
      expect(book.sheet()).toContain(cell);
    expect(book.saved("B2")).toBe(
      '<c r="B2" cm="1"><f t="array" ref="B2:B4">A1:A3</f><v>1</v></c>',
    );
    expect(book.saved("B4")).toBe('<c r="B4"><v>3</v></c>');
  });

  it("wait for Excel once what they use is edited, with all that follows", () => {
    const book = open(file);
    const other = book.type("A2", "7");
    expect(book.values("B1", "D1", "B3")).toEqual([99, 14, null]);
    expect(other.ok && other.notes).toMatchObject([
      { kind: "waiting", label: "Data!B2", cells: 1 },
    ]);
    const result = book.type("A1", "6");
    expect(result.ok && result.notes).toMatchObject([{ kind: "waiting", cells: 2 }]);
    book.type("E1", "=C1*2");
    expect(book.values("B1", "C1", "D1", "E1")).toEqual([null, null, 14, null]);
    expect(book.session.editText(0, { row: 0, col: 2 })).toBe("=B1+1");
    expect(book.saved("B1")).toBe('<c r="B1" t="str"><f>A1*2</f></c>');
    expect(book.saved("C1")).toBe('<c r="C1" t="str"><f>B1+1</f></c>');
    expect(book.saved("D1")).toBe(formula("D1", "A2*2", 14));
    expect(book.saved("E1")).toBe('<c r="E1" t="str"><f>C1*2</f></c>');
    expect(book.saved("B2")).toBe(
      '<c r="B2" cm="1" t="str"><f t="array" ref="B2:B4">A1:A3</f></c>',
    );
    expect(book.saved("B3")).toBe('<c r="B3"/>');
    for (let step = 0; step < 3; step++) book.undo();
    expect(book.values("B1", "C1", "D1", "B3")).toEqual([99, 100, 12, 2]);
    expect(book.bytes()).toEqual(file);
  });
});

describe("saving into the original file", () => {
  it("gives a shared formula's other cells their own text when its first is replaced", () => {
    const line = (row: number, inside: string) =>
      `<row r="${row}">${numberCell(`A${row}`, row)}<c r="B${row}">${inside}<v>${row * 2 + 1}</v></c></row>`;
    const book = open(
      makeWorkbook({
        Data: `<sheetData>${line(1, '<f t="shared" ref="B1:B3" si="0">A1*2+$A$1</f>')}${line(2, '<f t="shared" si="0"/>')}${line(3, '<f t="shared" si="0"/>')}</sheetData>`,
      }),
    );
    book.type("B1", "4");
    expect(book.saved("B1")).toBe('<c r="B1"><v>4</v></c>');
    expect(book.saved("B2")).toBe(formula("B2", "A2*2+$A$1", 5));
    expect(book.saved("B3")).toBe(formula("B3", "A3*2+$A$1", 7));
  });

  it("refuses to write on a chart sheet", () => {
    const parts = unzipSync(makeWorkbook({ Chart: "<sheetData/>", Data: "<sheetData/>" }));
    const links = "xl/_rels/workbook.xml.rels";
    const types = "[Content_Types].xml";
    const swap = (part: string, from: string, to: string) =>
      strToU8(strFromU8(parts[part] ?? new Uint8Array()).replace(from, to));
    const main = "http://schemas.openxmlformats.org/spreadsheetml/2006/main";
    const book = open(
      zipSync({
        ...parts,
        [links]: swap(links, '/worksheet"', '/chartsheet"'),
        [types]: swap(types, "worksheet+xml", "chartsheet+xml"),
        "xl/worksheets/sheet1.xml": strToU8(`<chartsheet xmlns="${main}"/>`),
      }),
    );
    expect(book.type("A1", "1")).toMatchObject({
      ok: false,
      refused: [{ reason: "This sheet has no cells" }],
    });
  });

  it("lets a result become an error when an edit makes it one", () => {
    const row = `<row r="1">${numberCell("A1", 5)}${formula("B1", "10/A1", 2)}</row>`;
    const book = open(makeWorkbook({ Data: `<sheetData>${row}</sheetData>` }));
    book.type("A1", "0");
    expect(book.saved("B1")).toBe('<c r="B1" t="e"><f>10/A1</f><v>#DIV/0!</v></c>');
  });

  it("reads dates written as dates and leaves them so", () => {
    const date = '<c r="A1" s="2" t="d"><v>1990-01-01</v></c>';
    const book = open(makeWorkbook({ Data: `<sheetData><row r="1">${date}</row></sheetData>` }));
    book.type("A2", "25/12/2026");
    expect([book.shown("A1"), book.shown("A2")]).toEqual(["01/01/1990", "25/12/2026"]);
    expect(book.saved("A1")).toBe(date);
  });

  it("marks a column as text without touching the fonts inside its cells", () => {
    const words = '<is><r><t>H</t></r><r><rPr><vertAlign val="subscript"/></rPr><t>2</t></r></is>';
    const row = `<row r="1"><c r="A1" t="inlineStr">${words}</c></row>`;
    const book = open(makeWorkbook({ Data: `<sheetData>${row}</sheetData>` }));
    book.session.run({ kind: "markText", sheet: 0, col: 0 });
    expect(book.saved("A1")).toContain(words);
    expect(book.saved("A1")).toContain(' s="7"');
  });

  it("writes newer functions, outer spaces and odd characters as Excel does", () => {
    const book = open(makeWorkbook({ Data: "<sheetData/>" }));
    book.type("A1", "=XLOOKUP(1,D2:D3,E2:E3)");
    book.set("A2", { text: " a\u000bb _x0041_ " });
    expect(book.saved("A1")).toContain("<f>_xlfn.XLOOKUP(1,D2:D3,E2:E3)</f>");
    expect(book.saved("A2")).toContain('<t xml:space="preserve"> a_x000B_b _x005F_x0041_ </t>');
  });

  it("drops Excel's list of formulas once it is wrong, and widens the used area", () => {
    const links = "http://schemas.openxmlformats.org/officeDocument/2006/relationships";
    const row = `<row r="1" spans="1:2">${numberCell("A1", 5)}${formula("B1", "A1*2", 10)}</row>`;
    const parts = unzipSync(
      makeWorkbook({ Data: `<dimension ref="A1:B1"/><sheetData>${row}</sheetData>` }),
    );
    const add = (part: string, end: string, text: string) =>
      strToU8(strFromU8(parts[part] ?? new Uint8Array()).replace(end, text + end));
    const chained = zipSync({
      ...parts,
      "xl/calcChain.xml": strToU8('<calcChain><c r="B1" i="1"/></calcChain>'),
      "xl/_rels/workbook.xml.rels": add(
        "xl/_rels/workbook.xml.rels",
        "</Relationships>",
        `<Relationship Id="rId99" Type="${links}/calcChain" Target="calcChain.xml"/>`,
      ),
      "[Content_Types].xml": add(
        "[Content_Types].xml",
        "</Types>",
        '<Override PartName="/xl/calcChain.xml" ContentType="application/xml"/>',
      ),
    });
    const values = open(chained);
    values.type("A1", "6");
    expect(Object.keys(unzipSync(values.bytes()))).toContain("xl/calcChain.xml");
    const book = open(chained);
    book.type("B1", "3");
    book.type("D9", "x");
    const saved = Object.entries(unzipSync(book.bytes()));
    expect(saved.filter(([name, part]) => /calcChain/.test(name + strFromU8(part)))).toEqual([]);
    expect(book.sheet()).toContain('<dimension ref="A1:D9"/>');
    expect(book.saved("D9")).toBe(textCell("D9", "x").replace(' s="0"', ""));
  });
});
