// oxlint-disable effecttsgo/node-builtin-import -- The engine's WASM file is read straight from its package.
import * as NodeFS from "node:fs";
import * as NodeModule from "node:module";
import * as NodePath from "node:path";

import { initWasm, openWorkbook } from "@betteroffice/xlsx";
import { strFromU8, strToU8, unzipSync, zipSync } from "fflate";
import { beforeAll, describe, expect, it } from "vite-plus/test";

import {
  carry,
  type LineChange,
  parseBox,
  parseCell,
  regionFromLocale,
  replay,
  SheetBook,
} from "./index.ts";
import { makeWorkbook, numberCell, textCell } from "./testWorkbook.ts";

beforeAll(async () => {
  const entry = NodeModule.createRequire(import.meta.url).resolve("@betteroffice/xlsx");
  await initWasm(
    NodeFS.readFileSync(NodePath.join(NodePath.dirname(entry), "generated/xlsx_wasm_bg.wasm")),
  );
});

const formula = (cell: string, text: string, value: number) =>
  `<c r="${cell}"><f>${text}</f><v>${value}</v></c>`;
const relations = (...targets: [type: string, target: string][]) =>
  `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${targets.map(([type, target], n) => `<Relationship Id="rId${n + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/${type}" Target="${target}"/>`).join("")}</Relationships>`;

/** A sheet of doses with all that points at its rows and columns, and another that uses it. */
function study(extra = ""): Uint8Array {
  const rows = [2, 3, 4, 5].map(
    (row) =>
      `<row r="${row}">${textCell(`A${row}`, `M${row - 1}`)}${numberCell(`B${row}`, row * 10)}${formula(`C${row}`, `B${row}*2`, row * 20)}</row>`,
  );
  const namespace = "http://schemas.openxmlformats.org";
  return makeWorkbook(
    {
      Doses: `<sheetViews><sheetView workbookViewId="0"><pane ySplit="1" topLeftCell="A2" activePane="bottomLeft" state="frozen"/></sheetView></sheetViews><sheetData><row r="1">${textCell("A1", "Animal")}${textCell("B1", "Dose")}${textCell("C1", "Twice")}</row>${rows.join("")}<row r="7">${formula("B7", "SUM(B2:B5)", 140)}</row></sheetData><mergeCells count="1"><mergeCell ref="A9:C10"/></mergeCells><conditionalFormatting sqref="B2:B5"><cfRule type="expression" priority="1"><formula>B2&gt;$B$7</formula></cfRule></conditionalFormatting><dataValidations count="1"><dataValidation type="list" sqref="A2:A5"><formula1>$C$2:$C$5</formula1></dataValidation></dataValidations>${extra}<drawing r:id="rId1"/><tableParts count="1"><tablePart r:id="rId2"/></tableParts>`,
      Summary: `<sheetData><row r="1">${formula("A1", "SUM(Doses!B2:B5)", 140)}${formula("B1", "SUM(Animals[Dose])", 140)}</row></sheetData>`,
    },
    {
      parts: {
        "xl/worksheets/_rels/sheet1.xml.rels": relations(
          ["drawing", "../drawings/drawing1.xml"],
          ["table", "../tables/table1.xml"],
        ),
        "xl/tables/table1.xml": `<table xmlns="${namespace}/spreadsheetml/2006/main" id="1" name="Animals" displayName="Animals" ref="A1:C5"><autoFilter ref="A1:C5"/><tableColumns count="3"><tableColumn id="1" name="Animal"/><tableColumn id="2" name="Dose"/><tableColumn id="3" name="Twice"><calculatedColumnFormula>B2*2</calculatedColumnFormula></tableColumn></tableColumns></table>`,
        "xl/drawings/drawing1.xml": `<xdr:wsDr xmlns:xdr="${namespace}/drawingml/2006/spreadsheetDrawing" xmlns:a="${namespace}/drawingml/2006/main"><xdr:twoCellAnchor><xdr:from><xdr:col>5</xdr:col><xdr:colOff>0</xdr:colOff><xdr:row>3</xdr:row><xdr:rowOff>0</xdr:rowOff></xdr:from><xdr:to><xdr:col>9</xdr:col><xdr:colOff>0</xdr:colOff><xdr:row>12</xdr:row><xdr:rowOff>0</xdr:rowOff></xdr:to><xdr:graphicFrame><a:graphic><a:graphicData uri="${namespace}/drawingml/2006/chart"><c:chart xmlns:c="${namespace}/drawingml/2006/chart" xmlns:r="${namespace}/officeDocument/2006/relationships" r:id="rId1"/></a:graphicData></a:graphic></xdr:graphicFrame><xdr:clientData/></xdr:twoCellAnchor></xdr:wsDr>`,
        "xl/drawings/_rels/drawing1.xml.rels": relations(["chart", "../charts/chart1.xml"]),
        "xl/charts/chart1.xml": `<c:chartSpace xmlns:c="${namespace}/drawingml/2006/chart"><c:chart><c:plotArea><c:lineChart><c:ser><c:val><c:numRef><c:f>Doses!$B$2:$B$5</c:f></c:numRef></c:val></c:ser></c:lineChart></c:plotArea></c:chart></c:chartSpace>`,
      },
    },
  );
}

const open = (bytes: Uint8Array) =>
  new SheetBook(openWorkbook, bytes, { region: regionFromLocale("en-US"), year: 2026 });
const at = (name: string) => parseCell(name) ?? { row: 0, col: 0 };
const enter = (cell: string, text: string) =>
  ({ kind: "enter", sheet: 0, at: at(cell), text }) as const;
const change = (kind: LineChange["kind"], axis: LineChange["axis"], line: number): LineChange => ({
  kind,
  axis,
  sheet: 0,
  at: line,
  count: 1,
});
const saved = (book: SheetBook) => {
  const outcome = book.save();
  if (!outcome.ok) throw new Error(outcome.problems[0]?.what);
  const parts = unzipSync(outcome.bytes);
  return (path: string) => strFromU8(parts[path] ?? new Uint8Array());
};
const text = (book: SheetBook, cell: string, sheet = 0) => book.session.editText(sheet, at(cell));

describe("adding and deleting rows and columns", () => {
  it("takes along all that points at the cells, as Excel does", () => {
    const book = open(study());
    expect(book.run(change("insert", "row", 3)).ok).toBe(true);
    book.run(enter("B4", "100"));
    expect(["B8", "C4", "C5"].map((cell) => text(book, cell))).toEqual([
      "=SUM(B2:B6)",
      "=B4*2",
      "=B5*2",
    ]);
    expect(text(book, "A1", 1)).toBe("=SUM(Doses!B2:B6)");
    const part = saved(book);
    const sheet = part("xl/worksheets/sheet1.xml");
    for (const kept of [
      'mergeCell ref="A10:C11"',
      'conditionalFormatting sqref="B2:B6"',
      "B2&gt;$B$8",
      'sqref="A2:A6"',
      "$C$2:$C$6",
      '<pane ySplit="1"',
      "<f>SUM(B2:B6)</f><v>240</v>",
    ])
      expect(sheet).toContain(kept);
    expect(part("xl/worksheets/sheet2.xml")).toContain("<f>SUM(Animals[Dose])</f><v>240</v>");
    expect(part("xl/tables/table1.xml")).toContain('ref="A1:C6"><autoFilter ref="A1:C6"');
    expect(part("xl/charts/chart1.xml")).toContain("Doses!$B$2:$B$6");
    expect(part("xl/drawings/drawing1.xml")).toMatch(
      /<xdr:row>4<\/xdr:row>.*<xdr:row>13<\/xdr:row>/,
    );
  });

  it("gives new rows of a table the formula of their column, not that of a neighbour", () => {
    const book = open(study());
    book.run(enter("C3", "=B3*9"));
    book.run(change("remove", "row", 1));
    book.run(change("insert", "row", 2));
    expect(["C2", "C3", "C4"].map((cell) => text(book, cell))).toEqual(["=B2*9", "=B3*2", "=B4*2"]);
    expect(saved(book)("xl/tables/table1.xml")).toContain("<calculatedColumnFormula>B2*2<");
  });

  it("works out again what was joined of two cells or asks a name where it is", () => {
    const summary = (names: string) =>
      makeWorkbook(
        {
          Data: `<sheetData>${[1, 2, 3, 4].map((row) => `<row r="${row}">${numberCell(`A${row}`, row)}</row>`).join("")}</sheetData>`,
          Sums: `<sheetData><row r="1">${formula("A1", "SUM(Data!A1:Data!A4)", 10)}${formula("B1", "ROW(last)", 4)}</row></sheetData>`,
        },
        { names: `<definedNames>${names}</definedNames>` },
      );
    const book = open(summary('<definedName name="last">Data!$A$4</definedName>'));
    expect(book.run(change("remove", "row", 1)).ok).toBe(true);
    const sheet = saved(book)("xl/worksheets/sheet2.xml");
    expect(sheet).toContain("<v>8</v>");
    expect(sheet).not.toContain("<v>4</v>");
  });

  it("shows the error of a formula on another sheet that lost its cells, not an empty cell", () => {
    const lost = {
      "Doses!B2+1": "#REF!",
      "COUNTIF(Doses!B2:B5,1)": "#VALUE!",
      "SUMIF(Doses!B2:B5,1,Doses!A2:A5)": "#REF!",
      "ROWS(Doses!B2:B5)": "#REF!",
      "VLOOKUP(1,Doses!B2:B5,1,FALSE)": "#REF!",
      "IFERROR(SUM(Doses!B2:B5),7)": "7",
    };
    const row = (cells: string, index: number) => `<row r="${index + 1}">${cells}</row>`;
    const cells = Object.keys(lost).map((one, index) => `<c r="A${index + 1}"><f>${one}</f></c>`);
    const book = open(
      makeWorkbook({
        Doses: `<sheetData>${row(textCell("A1", "M1") + numberCell("B1", 20), 0)}</sheetData>`,
        Summary: `<sheetData>${cells.map(row).join("")}</sheetData>`,
      }),
    );
    expect(book.run(change("remove", "column", 1)).ok).toBe(true);
    expect(text(book, "A2", 1)).toBe("=COUNTIF(Doses!#REF!,1)");
    const sheet = saved(book)("xl/worksheets/sheet2.xml");
    expect([...sheet.matchAll(/<v>([^<]*)<\/v>/g)].map(([, value]) => value)).toEqual(
      Object.values(lost),
    );
  });

  it("is undone and done again among other edits, and undone to the last it leaves the file as it was", () => {
    const original = study();
    const book = open(original);
    const steps = [
      enter("A6", "late"),
      change("remove", "row", 2),
      enter("A5", "later"),
      change("insert", "column", 1),
      enter("B2", "x"),
    ];
    const seen = () => ["A5", "A6", "B2", "C6", "C7"].map((cell) => text(book, cell));
    const states = [seen()];
    for (const step of steps) {
      expect(book.run(step).ok).toBe(true);
      states.push(seen());
    }
    expect(states.at(-1)).toEqual(["later", "", "x", "=SUM(C2:C4)", ""]);
    for (const state of states.toReversed().slice(1)) {
      book.run({ kind: "undo" });
      expect(seen()).toEqual(state);
    }
    expect(book.edited).toBe(false);
    const outcome = book.save();
    expect(outcome.ok && outcome.bytes).toEqual(original);
    for (const state of states.slice(1)) {
      book.run({ kind: "redo" });
      expect(seen()).toEqual(state);
    }
    expect(book.canRedo).toBe(false);
  });

  it.each([
    [change("remove", "row", 0), "", "A table would lose its headings, its totals or all its rows"],
    [
      change("insert", "row", 3),
      '<legacyDrawing r:id="rId9"/><controls><control shapeId="1" r:id="rId8"/></controls>',
      "The sheet has buttons or other controls",
    ],
    [
      { ...change("insert", "row", 3), count: 1_048_570 },
      "",
      "Cells at the end of the sheet would be lost",
    ],
  ])("refuses what it cannot move, by name, and changes nothing (%#)", (asked, extra, reason) => {
    const original = study(extra);
    const book = open(original);
    const refused = [{ cell: "Doses", reason }];
    expect(book.run(asked)).toMatchObject({ ok: false, refused });
    expect(book.canUndo).toBe(false);
    const outcome = book.save();
    expect(outcome.ok && outcome.bytes).toEqual(original);
  });

  it("moves cut cells with all that points at them, also to another sheet", () => {
    const original = study();
    const book = open(original);
    const move = (box: string, sheet: number, to: string) =>
      book.run({ kind: "move", sheet: 0, box: parseBox(box)!, to: { sheet, at: at(to) } });
    // The list a validation reads, the end of a total, and merged cells.
    expect(move("B4:B5", 0, "B5")).toMatchObject({ ok: true, box: parseBox("B5:B6") });
    expect(["B4", "B7", "C4", "C5"].map((cell) => text(book, cell))).toEqual([
      "",
      "=SUM(B2:B6)",
      "=B5*2",
      "=B6*2",
    ]);
    expect(text(book, "A1", 1)).toBe("=SUM(Doses!B2:B6)");
    expect(move("C4:C5", 1, "D9")).toMatchObject({ ok: true, sheet: 1 });
    expect(text(book, "D9", 1)).toBe("=Doses!B5*2");
    expect(move("A9:C10", 1, "D5")).toMatchObject({ ok: true, sheet: 1 });
    const part = saved(book);
    expect(part("xl/worksheets/sheet1.xml")).not.toContain("mergeCell");
    expect(part("xl/worksheets/sheet2.xml")).toContain(
      '<mergeCells count="1"><mergeCell ref="D5:F6"/></mergeCells>',
    );
    expect(part("xl/worksheets/sheet2.xml")).toContain("<f>SUM(Doses!B2:B6)</f><v>140</v>");
    const reasonFor = (...asked: Parameters<typeof move>) => {
      const result = move(...asked);
      return result.ok ? "" : result.refused[0]?.reason;
    };
    expect(reasonFor("A1:A2", 0, "E1")).toContain("A table would lose its headings");
    // A rule reads this cell, and cannot read one on another sheet.
    expect(reasonFor("B7", 1, "E3")).toContain("A conditional format or validation rule");
    for (let step = 0; step < 3; step++) book.run({ kind: "undo" });
    const outcome = book.save();
    expect(outcome.ok && outcome.bytes).toEqual(original);
  });

  it("does not overwrite hidden cells, and works out what depends on a formula's place", () => {
    const cells = (name: string) => ({ sheet: 0, box: parseBox(name)! });
    const book = open(
      makeWorkbook({
        Data: `<sheetData><row r="1">${numberCell("A1", 1)}${formula("B1", "A1:A3*10", 10)}${formula("C1", "SHEET()", 1)}${formula("D1", "C1*5", 5)}</row><row r="2" hidden="1">${numberCell("A2", 2)}</row><row r="3">${numberCell("A3", 7)}</row></sheetData>`,
        Out: "<sheetData/>",
      }),
    );
    const move = (box: string, sheet: number, to: string) =>
      book.run({ kind: "move", ...cells(box), to: { sheet, at: at(to) } });
    expect(move("D1:E3", 0, "A1")).toMatchObject({
      refused: [{ cell: "Data!A2", reason: "This cell is hidden" }],
    });
    expect(move("C1", 1, "A1")).toMatchObject({ ok: true });
    expect(move("B1", 0, "B3")).toMatchObject({ ok: true });
    const part = saved(book);
    expect(part("xl/worksheets/sheet2.xml")).not.toContain("<v>1</v>");
    expect(part("xl/worksheets/sheet1.xml")).not.toContain("<v>5</v>");
    expect(part("xl/worksheets/sheet1.xml")).not.toMatch(/A1:A3\*10<\/f><v>10</);
  });

  it("comes back from kept edits, and is not brought to a file that changed", () => {
    const commands = [
      change("insert", "row", 3),
      enter("B4", "100"),
      change("remove", "column", 0),
    ];
    const book = open(study());
    for (const command of commands) book.run(command);
    const again = open(study());
    expect(replay(again, commands)).toMatchObject({ left: [], refused: [] });
    expect(again.save()).toEqual(book.save());
    const now = open(study());
    const [before, after] = [open(study()), open(study())];
    expect(carry(commands, 0, { before, after, now })).toMatchObject({ ok: false });
    expect(now.edited).toBe(false);
  });
});

describe("a chart whose cells the engine does not follow", () => {
  /** The study, whose chart has these values stored. */
  const withStored = (values: readonly number[], column = "B") => {
    const parts = unzipSync(study());
    const points = values.map((value, n) => `<c:pt idx="${n}"><c:v>${value}</c:v></c:pt>`);
    const chart = strFromU8(parts["xl/charts/chart1.xml"] ?? new Uint8Array());
    const stored = `</c:f><c:numCache>${points.join("")}</c:numCache>`;
    return zipSync({
      ...parts,
      "xl/charts/chart1.xml": strToU8(
        chart.replaceAll("$B$", () => `$${column}$`).replace("</c:f>", stored),
      ),
    });
  };
  const notes = (book: SheetBook) => book.charts(0).map(({ box: { top }, shows }) => [top, shows]);

  it("is said to show older values, until it follows again", () => {
    const book = open(withStored([20, 30, 40, 50]));
    book.run(enter("B3", "99"));
    expect(notes(book)).toEqual([]);
    book.run(enter("B4", "late"));
    expect(notes(book)).toEqual([[3, "earlier"]]);
    book.run(enter("B4", "7"));
    expect(notes(book)).toEqual([]);
  });

  it("is said not to be drawn right where the file has no values stored", () => {
    const book = open(study());
    book.run(change("insert", "row", 3));
    expect(notes(book)).toEqual([[4, "wrong"]]);
    book.run(change("remove", "row", 3));
    expect(notes(book)).toEqual([]);
  });

  it("has a note too when its cells are deleted or hold TRUE", () => {
    const book = open(withStored([20, 1, 40, 50]));
    book.run(enter("B3", "FALSE"));
    expect(notes(book)).toEqual([[3, "earlier"]]);
    const other = open(withStored([1, 2, 3, 4], "E"));
    expect(other.run(change("remove", "column", 4)).ok).toBe(true);
    expect(notes(other)).toEqual([[3, "earlier"]]);
  });

  it("does not stop a workbook from opening when its drawing cannot be read", () => {
    const parts = unzipSync(study());
    const drawing = "xl/drawings/drawing1.xml";
    const text = `\uFEFF${strFromU8(parts[drawing] ?? new Uint8Array())}`;
    const wide = Uint8Array.from(
      [...text].flatMap((one) => [one.charCodeAt(0) & 255, one.charCodeAt(0) >> 8]),
    );
    const book = open(zipSync({ ...parts, [drawing]: wide }));
    expect(notes(book)).toEqual([]);
    expect(book.run(enter("B4", "7")).ok).toBe(true);
  });
});
