// oxlint-disable effecttsgo/node-builtin-import -- The engine's WASM file is read straight from its package.
import * as NodeFS from "node:fs";
import * as NodeModule from "node:module";
import * as NodePath from "node:path";

import { initWasm, openWorkbook } from "@betteroffice/xlsx";
import { strFromU8, unzipSync } from "fflate";
import { beforeAll, describe, expect, it } from "vite-plus/test";

import {
  cellName,
  parseBox,
  parseCell,
  type Region,
  regionFromLocale,
  type SetValue,
  SheetSession,
  type SheetResult,
} from "./index.ts";
import { makeWorkbook, numberCell, textCell } from "./testWorkbook.ts";

beforeAll(async () => {
  const entry = NodeModule.createRequire(import.meta.url).resolve("@betteroffice/xlsx");
  await initWasm(
    NodeFS.readFileSync(NodePath.join(NodePath.dirname(entry), "generated/xlsx_wasm_bg.wasm")),
  );
});

const us = regionFromLocale("en-US");

// Identifiers as text in A, day-first dates in B, a drop-down in C, a limit in D, bold 0.00 numbers in E,
// percents in F, a formula in G, and a column marked as text in H.
const samples = makeWorkbook({
  Samples: `<cols><col min="8" max="8" width="12" style="1" customWidth="1"/></cols><sheetData>
<row r="1">${textCell("A1", "ID")}${textCell("B1", "Collected")}</row>
<row r="2" ht="20" customHeight="1">${textCell("A2", "00012")}${numberCell("B2", 46085, 2)}${textCell("C2", "Control")}${numberCell("D2", 30)}${numberCell("E2", 1.5, 3)}${numberCell("F2", 0.5, 4)}<c r="G2"><f>D2*2</f><v>60</v></c></row>
<row r="3">${textCell("A3", "00013")}${numberCell("B3", 46086, 2)}${textCell("C3", "Treated")}${numberCell("D3", 40)}${numberCell("E3", 2.5, 3)}${numberCell("F3", 0.25, 4)}</row>
</sheetData><mergeCells count="1"><mergeCell ref="J1:K2"/></mergeCells><dataValidations count="2"><dataValidation type="list" allowBlank="1" showErrorMessage="1" sqref="C2:C100"><formula1>Lists!$A$1:$A$3</formula1></dataValidation><dataValidation type="whole" allowBlank="1" showErrorMessage="1" sqref="D2:D100"><formula1>0</formula1><formula2>120</formula2></dataValidation></dataValidations>`,
  Lists: `<sheetData><row r="1">${textCell("A1", "Control")}</row><row r="2">${textCell("A2", "Treated")}</row><row r="3">${textCell("A3", "1/2")}</row></sheetData>`,
});

function open(bytes: Uint8Array = samples, region: Region = us) {
  const session = new SheetSession(openWorkbook, bytes, { region, year: 2026 });
  const { workbook } = session;
  const point = (name: string) => {
    const at = parseCell(name);
    if (!at) throw new Error(name);
    return at;
  };
  const cell = (name: string) => {
    const at = point(name);
    const result = workbook.readCells({
      ranges: [
        {
          sheetId: workbook.sheetInfo().sheetIds[0] ?? "",
          range: { kind: "rowCol", start: at, end: at },
        },
      ],
    });
    if (!result.ok) throw new Error(result.failure.message);
    return result.ranges[0]?.cells[0]?.[0];
  };
  return {
    workbook,
    session,
    type: (name: string, text: string) =>
      session.run({ kind: "enter", sheet: 0, at: point(name), text }),
    paste: (name: string, rows: string[][]) =>
      session.run({ kind: "paste", sheet: 0, at: point(name), rows }),
    set: (name: string, rows: SetValue[][]) =>
      session.run({ kind: "set", sheet: 0, at: point(name), rows }),
    value: (name: string) => {
      const value = cell(name)?.value;
      return value && "value" in value ? value.value : null;
    },
    shown: (name: string) => cell(name)?.displayText,
    formula: (name: string) => cell(name)?.formula,
    column: (from: string, rows: number) => {
      const { row, col } = point(from);
      return Array.from({ length: rows }, (_, index) => {
        const value = cell(cellName({ row: row + index, col }))?.value;
        return value && "value" in value ? value.value : null;
      });
    },
    /** The cell as the saved file has it, and its style's XML. */
    saved: (name: string) => {
      const outcome = session.save();
      if (!outcome.ok) throw new Error(JSON.stringify(outcome.problems));
      const parts = unzipSync(outcome.bytes);
      const sheet = strFromU8(parts["xl/worksheets/sheet1.xml"] ?? new Uint8Array());
      const xml = new RegExp(`<c r="${name}"[^>]*?(?:/>|>.*?</c>)`).exec(sheet)?.[0];
      const styles = strFromU8(parts["xl/styles.xml"] ?? new Uint8Array());
      const list = /<cellXfs[^>]*>(.*)<\/cellXfs>/s.exec(styles)?.[1] ?? "";
      const index = Number(/ s="(\d+)"/.exec(xml ?? "")?.[1] ?? 0);
      return { xml, style: list.match(/<xf .*?(?:\/>|<\/xf>)/gs)?.[index] ?? "" };
    },
  };
}

function reasons(result: SheetResult): string[] {
  if (result.ok) throw new Error("It was accepted");
  return result.refused.map((one) => `${one.cell}: ${one.reason}`);
}

describe("typing", () => {
  it("keeps identifiers, and marks them so that Excel keeps them too", () => {
    const book = open();
    for (const [cell, text] of [
      ["M5", "00123"],
      ["M6", "2310009E13"],
      ["M7", "SEPT2"],
    ] as const) {
      expect(book.type(cell, text).ok).toBe(true);
      expect(book.value(cell)).toBe(text);
      const { xml, style } = book.saved(cell);
      expect(xml).toContain(`>${text}</t>`);
      expect(style).toContain('quotePrefix="1"');
    }
  });

  it("follows the column's own dates and format", () => {
    const book = open();
    const result = book.type("B4", "4/3/2026");
    expect(book.value("B4")).toBe(46085);
    expect(book.shown("B4")).toBe("04/03/2026");
    expect(result).toMatchObject({
      notes: [{ label: "4 Mar 2026", others: [{ label: "3 Apr 2026" }, { as: "text" }] }],
    });
  });

  it("starts from the cell's own format when it is typed in again", () => {
    const book = open();
    book.type("M5", "2026-03-04");
    book.type("M5", "12%");
    expect(book.shown("M5")).toBe("12%");
    book.type("M5", "5");
    expect(book.shown("M5")).toBe("5");
    book.type("M5", "00123");
    book.type("M5", "7.5");
    expect(book.saved("M5").style).not.toContain('quotePrefix="1"');
  });

  it("keeps everything else about the cell's format", () => {
    const book = open();
    book.type("E2", "7");
    expect(book.shown("E2")).toBe("7.00");
    book.type("E3", "00123");
    expect(book.saved("E2").style).toContain('fontId="1"');
    expect(book.saved("E3").style).toContain('fontId="1"');
  });

  it("a short number among identifiers stays text", () => {
    const book = open();
    book.type("A4", "14");
    expect(book.value("A4")).toBe("14");
  });

  it("opening a cell and entering it unchanged changes nothing", () => {
    const book = open();
    for (const cell of ["A2", "B2", "D2", "E2", "F2", "G2"]) {
      const at = parseCell(cell);
      if (at) book.type(cell, book.session.editText(0, at));
    }
    expect(book.session.canUndo).toBe(false);
  });

  it("clears a cell and keeps its format", () => {
    const book = open();
    book.type("B2", "");
    expect(book.value("B2")).toBeNull();
    expect(book.saved("B2").xml).toMatch(/^<c r="B2" s="2"(?:\/>|><\/c>)$/);
  });
});

describe("rules in the file", () => {
  it("refuse what the file does not allow, whichever way it comes", () => {
    const book = open();
    expect(reasons(book.type("C4", "Contrl"))).toEqual(["C4: Allowed: Control, Treated, 1/2"]);
    expect(reasons(book.type("D4", "150"))).toEqual(["D4: Allowed: a whole number 0–120"]);
    expect(
      reasons(
        book.paste("C4", [
          ["Control", "5"],
          ["x", "500"],
        ]),
      ),
    ).toHaveLength(2);
    expect(reasons(book.set("D4", [[{ number: 500 }]]))).toHaveLength(1);
    expect(
      reasons(
        book.session.run({
          kind: "replace",
          sheet: 0,
          find: "Control",
          replacement: "Other",
        }),
      ),
    ).toEqual(["C2: Allowed: Control, Treated, 1/2"]);
    expect(book.session.canUndo).toBe(false);
    expect(book.value("C4")).toBeNull();
  });

  it("accept the file's own items as they are written", () => {
    const book = open();
    expect(book.type("C4", "1/2").ok).toBe(true);
    expect(book.value("C4")).toBe("1/2");
    expect(book.session.dropDown(0, { row: 3, col: 2 })).toEqual(["Control", "Treated", "1/2"]);
    const kept = open(
      makeWorkbook({
        S: `<sheetData><row r="1">${textCell("A1", "=1+2")}${numberCell("B1", 7.349)}${numberCell("C1", 7.35)}</row></sheetData><dataValidations count="1"><dataValidation type="list" showErrorMessage="1" sqref="A2:A9"><formula1>$A$1:$C$1</formula1></dataValidation></dataValidations>`,
      }),
    );
    const choose = (cell: string, text: string, item: number) =>
      kept.session.run({ kind: "enter", sheet: 0, at: parseCell(cell)!, text, item });
    expect([choose("A2", "=1+2", 0).ok, choose("A3", "7.349", 1).ok]).toEqual([true, true]);
    expect(kept.saved("A2").xml).toContain(">=1+2</t>");
    expect(kept.value("A3")).toBe(7.349);
  });

  it("refuse the covered part of a merged cell", () => {
    expect(reasons(open().type("K2", "x"))).toEqual(["K2: Part of a merged cell"]);
  });
});

describe("numbers a cell cannot hold as typed", () => {
  it("are refused where a rule takes only numbers", () => {
    const limited = makeWorkbook({
      S: `<sheetData><row r="1">${textCell("A1", "Count")}</row></sheetData><dataValidations count="1"><dataValidation type="whole" operator="greaterThan" showErrorMessage="1" sqref="A2:A9"><formula1>0</formula1></dataValidation></dataValidations>`,
    });
    const book = open(limited);
    for (const typed of ["9007199254740993", "00123", "+97231234567"]) {
      expect(reasons(book.type("A2", typed))[0], typed).toContain(typed);
      expect(book.value("A2")).toBeNull();
    }
    expect(book.type("A2", "123").ok).toBe(true);
  });

  it("can stay as typed, whichever way they are written", () => {
    const book = open();
    for (const typed of [
      "1.234567890123456789%",
      "1.234567890123456789e-5",
      "$1.234567890123456789",
    ]) {
      const result = book.type("M5", typed);
      const [note] = result.ok ? result.notes : [];
      expect(
        note?.others.map((one) => one.as),
        typed,
      ).toContain("text");
    }
    const pasted = book.paste("N1", [["1.5"], ["1.234567890123456789"]]);
    expect(
      pasted.ok && pasted.notes.flatMap((note) => note.others.map((one) => one.label)),
    ).toEqual(["1.234567890123456789"]);
  });
});

describe("cells the file keeps from being written", () => {
  it("takes input only in the unlocked cells of a protected sheet", () => {
    const book = open(
      makeWorkbook({
        S: `<sheetData><row r="1">${textCell("A1", "x")}${numberCell("B1", 5, 6)}</row></sheetData><sheetProtection sheet="1" objects="1" scenarios="1"/>`,
      }),
    );
    expect(reasons(book.type("A1", "y"))).toEqual(["A1: The file protects this cell"]);
    expect(reasons(book.session.run({ kind: "markText", sheet: 0, col: 0 }))).toHaveLength(1);
    expect(book.type("B1", "7").ok).toBe(true);
    expect(book.value("B1")).toBe(7);
  });

  it("does not split a formula that fills several cells", () => {
    const book = open(
      makeWorkbook({
        S: `<sheetData><row r="1">${numberCell("A1", 1)}<c r="B1"><f t="array" ref="B1:B2">A1:A2*2</f><v>2</v></c><c r="C1"><f t="array" ref="C1">SUM(A1:A2*2)</f><v>6</v></c></row><row r="2">${numberCell("A2", 2)}<c r="B2"><v>4</v></c></row></sheetData>`,
      }),
    );
    for (const cell of ["B1", "B2"])
      expect(reasons(book.type(cell, "5"))[0]).toContain("fills several cells");
    // Its mark goes with it: without one, Excel takes a single cell here.
    book.type("D1", "A1:A2");
    expect(book.type("C1", "=SUM(INDIRECT(D1)*2)")).toMatchObject({ notes: [{ kind: "waiting" }] });
    expect(book.type("C1", "5").ok).toBe(true);
  });

  it("keeps the headings of a table", () => {
    const main = "http://schemas.openxmlformats.org/spreadsheetml/2006/main";
    const book = open(
      makeWorkbook(
        {
          S: `<sheetData><row r="1">${textCell("A1", "Age")}</row><row r="2">${numberCell("A2", 5)}</row></sheetData><tableParts count="1"><tablePart r:id="rId1"/></tableParts>`,
        },
        {
          parts: {
            "xl/worksheets/_rels/sheet1.xml.rels": `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/table" Target="../tables/table1.xml"/></Relationships>`,
            "xl/tables/table1.xml": `<table xmlns="${main}" id="1" name="T" displayName="T" ref="A1:A2"><autoFilter ref="A1:A2"/><tableColumns count="1"><tableColumn id="1" name="Age"/></tableColumns></table>`,
          },
        },
      ),
    );
    expect(reasons(book.type("A1", "Years"))).toEqual(["A1: Table headings cannot be changed yet"]);
    expect(book.type("A2", "6").ok).toBe(true);
    expect(book.session.save().ok).toBe(true);
  });
});

describe("pasting", () => {
  it("reads each column as a whole, in one step to undo", () => {
    const book = open();
    book.paste("M5", [
      ["00123", "4/3/2026", "1.5"],
      ["10000", "25/3/2026", "2"],
    ]);
    expect([book.value("M5"), book.value("M6")]).toEqual(["00123", "10000"]);
    expect([book.value("N5"), book.value("N6")]).toEqual([46085, 46106]);
    expect([book.value("O5"), book.value("O6")]).toEqual([1.5, 2]);
    book.session.run({ kind: "undo" });
    expect(book.value("M5")).toBeNull();
    expect(book.session.canUndo).toBe(false);
    book.session.run({ kind: "redo" });
    expect(book.value("N6")).toBe(46106);
  });

  it("changes a whole doubtful column at once", () => {
    const book = open();
    const result = book.paste("M5", [["4/3/2026"], ["5/3/2026"], ["6/6/2026"]]);
    expect(result).toMatchObject({ notes: [{ cells: 2, label: "3 Apr 2026" }] });
    if (!result.ok || !result.notes[0]) throw new Error("no note");
    const { boxes, others } = result.notes[0];
    if (!others[0]) throw new Error("no other reading");
    book.session.run({ kind: "choose", sheet: 0, boxes, to: others[0] });
    expect(book.column("M5", 3)).toEqual([46085, 46086, 46179]);
  });

  it("reads all of a column's percents the same way when another way is chosen", () => {
    const made = makeWorkbook({
      S: `<sheetData><row r="1">${numberCell("A1", 0.4, 4)}</row></sheetData>`,
    });
    const type = (texts: readonly string[], way: "points" | "fractions") => {
      const book = open(made);
      const boxes = parseBox("A1:A9");
      const styled = book.session.run({
        kind: "copy",
        from: { sheet: 0, box: parseBox("A1:A1")! },
        sheet: 0,
        to: parseBox("A1:A4")!,
      });
      expect(styled.ok).toBe(true);
      book.paste(
        "A1",
        texts.map((text) => [text]),
      );
      if (boxes)
        book.session.run({ kind: "choose", sheet: 0, boxes: [boxes], to: { as: "number", way } });
      return book.column("A1", texts.length);
    };
    const texts = ["0.5", "12"];
    // 0.5 is taken for half and 12 for twelve percent. Each choice means one thing for both.
    expect(type(texts, "points")).toEqual([0.005, 0.12]);
    expect(type(texts, "fractions")).toEqual([0.5, 12]);
  });

  it("leaves a cell alone that got another value since the choice was offered", () => {
    const book = open();
    const result = book.paste("M5", [["4/3/2026"], ["5/3/2026"]]);
    if (!result.ok || !result.notes[0]) throw new Error("no note");
    const { boxes } = result.notes[0];
    book.type("M5", "");
    book.session.run({ kind: "choose", sheet: 0, boxes, to: { as: "date", way: "dmy" } });
    expect(book.column("M5", 2)).toEqual([null, 46086]);
  });
});

describe("cells out of sight", () => {
  const hidden = makeWorkbook({
    S: `<cols><col min="5" max="5" hidden="1" width="9"/></cols><sheetData><row r="1">${textCell("A1", "a")}</row><row r="2" hidden="1">${textCell("A2", "b")}</row><row r="3">${textCell("A3", "c")}${numberCell("E3", 5)}</row></sheetData>`,
  });
  const whole = { top: 0, left: 0, bottom: 2, right: 0 };

  it("are not written over by what goes over several cells", () => {
    const book = open(hidden);
    expect(reasons(book.paste("A1", [["x"], ["y"], ["z"]]))[0]).toContain("A2");
    expect(reasons(book.paste("D3", [["1", "2"]]))[0]).toContain("E3");
    const { session } = book;
    expect(reasons(session.run({ kind: "clear", sheet: 0, box: whole }))[0]).toContain("A2");
    const from = { sheet: 0, box: { top: 0, left: 0, bottom: 0, right: 0 } };
    expect(reasons(session.run({ kind: "copy", from, sheet: 0, to: whole }))[0]).toContain("A2");
    expect(book.column("A1", 3)).toEqual(["a", "b", "c"]);
    expect(book.paste("A3", [["x"], ["y"]]).ok).toBe(true);
  });
});

describe("a paste", () => {
  it("leaves alone what its shorter rows do not reach", () => {
    const book = open();
    book.set("M1", [
      ["a", "b", "c"],
      ["d", "e", "f"],
    ]);
    book.paste("M1", [["1"], ["2", ""], ["3", "4", "5"]]);
    expect([book.column("M1", 3), book.column("N1", 3), book.column("O1", 3)]).toEqual([
      [1, 2, 3],
      ["b", null, 4],
      ["c", "f", 5],
    ]);
  });

  it("is held against the lists and limits it brings along", () => {
    const rules = makeWorkbook({
      S: `<sheetData><row r="1">${textCell("A1", "old")}${numberCell("B1", 10)}</row></sheetData><dataValidations count="2"><dataValidation type="list" showErrorMessage="1" sqref="C1:C9"><formula1>$A$1:$A$2</formula1></dataValidation><dataValidation type="whole" operator="lessThan" showErrorMessage="1" sqref="D1:D9"><formula1>$B$1</formula1></dataValidation></dataValidations>`,
    });
    const book = open(rules);
    expect(reasons(book.paste("A1", [["new", "10", "old"]]))[0]).toContain("C1");
    expect(reasons(book.paste("A1", [["new", "3", "new", "5"]]))[0]).toContain("D1");
    expect(book.paste("A1", [["new", "30", "new", "25"]]).ok).toBe(true);
  });
});

describe("cells for another workbook", () => {
  const formats = `<cellXfs count="4">${[0, 2, 14, 21].map((id) => `<xf numFmtId="${id}"/>`).join("")}</cellXfs>`;
  const styles = {
    "xl/styles.xml": `<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><fonts count="1"><font/></fonts><fills count="1"><fill/></fills><borders count="1"><border/></borders>${formats}</styleSheet>`,
  };
  const from1904 = makeWorkbook(
    {
      S: `<sheetData><row r="1">${numberCell("A1", 1.23456, 1)}${textCell("B1", "+972501234567")}${numberCell("C1", 44623, 2)}${numberCell("D1", 0.5, 3)}<c r="E1" t="e"><v>#N/A</v></c><c r="F1"><f>A1*2</f><v>2.46912</v></c><c r="G1" t="b"><v>1</v></c><c r="H1"><f>IF(G1,"","no")</f><v></v></c></row></sheetData>`,
    },
    { parts: styles, properties: '<workbookPr date1904="1"/>' },
  );
  const box = parseBox("A1:H1")!;

  it("have all their digits, the same day and no formula", () => {
    const source = open(from1904);
    const given = source.session.values(0, box);
    if (!("rows" in given)) throw new Error("Something is missing");
    const book = open();
    expect(
      book.set(
        "M5",
        given.rows.map((row) => [...row]),
      ).ok,
    ).toBe(true);
    const cells = ["M5", "N5", "O5", "P5", "Q5", "R5", "S5", "T5"];
    const values = [1.23456, "+972501234567", 46085, 0.5, "#N/A", 2.46912, true, ""];
    expect(cells.map(book.value)).toEqual(values);
    expect([book.shown("M5"), book.shown("P5")]).toEqual(["1.23", "12:00:00"]);
    expect(book.saved("N5").xml).toContain(">+972501234567</t>");
    // Back in a file that counts from 1904 the day has its own number again.
    const { rows } = book.session.values(0, parseBox("O5:O5")!) as typeof given;
    source.set(
      "C9",
      rows.map((row) => [...row]),
    );
    expect(source.value("C9")).toBe(44623);
  });

  it("are not given while Excel still has to work one out", () => {
    const source = open(from1904);
    source.type("F1", '=COUNTIF(A1:B1,">1")');
    expect(source.session.values(0, box)).toMatchObject({ refused: { cell: "F1" } });
  });

  it("are not given as days where only some numbers show as one", () => {
    const format = { kind: "custom", pattern: "[>=40000]yyyy-mm-dd;0.00" } as const;
    const source = open(from1904);
    for (const pattern of [
      format.pattern,
      '[>=40000]yyyy-mm-dd;"low"',
      'yyyy-mm-dd;yyyy-mm-dd;"NA"',
      "yyyy-mm-dd;;",
    ]) {
      const cell = { number: 37.5, format: { ...format, pattern } };
      expect(reasons(source.set("A5", [[cell]]))[0], pattern).toContain("count days");
    }
    // The section for text says nothing about numbers.
    const day = { kind: "custom", pattern: 'yyyy-mm-dd;@" (text)"' } as const;
    expect(source.set("A5", [[{ number: 46085, format: day }]]).ok).toBe(true);
    expect(source.value("A5")).toBe(44623);
    const book = open();
    book.set("M5", [[{ number: 37.5, format }]]);
    expect(book.session.values(0, parseBox("M5:M5")!)).toEqual({
      rows: [[{ number: 37.5, format }]],
    });
  });

  it("are not changed into what a list has", () => {
    const list = makeWorkbook({
      S: `<sheetData><row r="1">${numberCell("J1", 1.23456, 3)}${numberCell("K1", 1.23)}</row></sheetData><dataValidations count="2"><dataValidation type="list" showErrorMessage="1" sqref="A1"><formula1>$J$1:$J$1</formula1></dataValidation><dataValidation type="list" showErrorMessage="1" sqref="A2"><formula1>$J$1:$K$1</formula1></dataValidation></dataValidations>`,
    });
    const book = open(list);
    expect(reasons(book.set("A1", [[{ number: 1.23 }]]))).toHaveLength(1);
    book.set("A2", [[{ number: 1.23 }]]);
    expect(book.value("A2")).toBe(1.23);
  });
});

describe("what agents say outright", () => {
  it("is not read again", () => {
    const book = open();
    const result = book.set("M5", [
      [
        { text: "123" },
        { number: 7 },
        { date: "2026-03-04" },
        { logical: true },
        { formula: "D2+1" },
        "00123",
      ],
    ]);
    expect(result.ok ? [] : result.refused).toEqual([]);
    expect([
      book.value("M5"),
      book.value("N5"),
      book.value("O5"),
      book.value("P5"),
      book.value("Q5"),
      book.value("R5"),
    ]).toEqual(["123", 7, 46085, true, 31, "00123"]);
    expect(book.shown("O5")).toBe("4 Mar 2026");
    expect(reasons(book.set("M5", [[{ date: "4/3/2026" }]]))).toHaveLength(1);
  });
});

describe("a column of text cells", () => {
  it("goes on with every row typed below it", () => {
    const cell = (at: string) => `<c r="${at}" s="1" t="inlineStr"><is><t>00001</t></is></c>`;
    const rows = `<row r="5">${cell("M5")}</row><row r="6">${cell("M6")}</row>`;
    const book = open(makeWorkbook({ Data: `<sheetData>${rows}</sheetData>` }));
    for (const row of [7, 8, 9, 10]) {
      const result = book.type(`M${row}`, String(row));
      expect(result.ok && result.notes).toEqual([]);
      expect(book.value(`M${row}`)).toBe(String(row));
    }
  });
});

describe("filling", () => {
  it("continues numbers, codes, dates and formulas", () => {
    const book = open();
    book.paste("M5", [
      ["1", "S01"],
      ["2", "S02"],
    ]);
    const box = (name: string) => {
      const [a, b] = name.split(":").map((one) => parseCell(one));
      if (!a || !b) throw new Error(name);
      return { top: a.row, left: a.col, bottom: b.row, right: b.col };
    };
    book.session.run({ kind: "fill", sheet: 0, from: box("M5:N6"), to: box("M7:N8") });
    expect(book.column("M5", 4)).toEqual([1, 2, 3, 4]);
    expect(book.column("N5", 4)).toEqual(["S01", "S02", "S03", "S04"]);
    book.session.run({ kind: "fill", sheet: 0, from: box("A2:B3"), to: box("A4:B5") });
    expect(book.column("A2", 4)).toEqual(["00012", "00013", "00014", "00015"]);
    expect(book.shown("B5")).toBe("07/03/2026");
    book.session.run({ kind: "fill", sheet: 0, from: box("G2:G2"), to: box("G3:G3") });
    expect(book.formula("G3")).toBe("D3*2");
    expect(book.value("G3")).toBe(80);
  });

  it("does not go past a limit in the file", () => {
    const book = open();
    const result = book.session.run({
      kind: "fill",
      sheet: 0,
      from: { top: 1, left: 3, bottom: 2, right: 3 },
      to: { top: 3, left: 3, bottom: 20, right: 3 },
    });
    expect(reasons(result)[0]).toBe("D12: Allowed: a whole number 0–120");
  });
});

describe("copying cells", () => {
  it("leaves the unlocked cells of a protected sheet unlocked", () => {
    const guarded = makeWorkbook({
      S: `<sheetData><row r="1">${numberCell("A1", 1.5, 3)}${numberCell("B1", 2, 6)}</row></sheetData><sheetProtection sheet="1"/>`,
    });
    const book = open(guarded);
    const from = { sheet: 0, box: { top: 0, left: 0, bottom: 0, right: 0 } };
    const to = { top: 0, left: 1, bottom: 0, right: 1 };
    expect(book.session.run({ kind: "copy", from, sheet: 0, to }).ok).toBe(true);
    expect([book.value("B1"), book.shown("B1")]).toEqual([1.5, "1.50"]);
    expect(book.type("B1", "7").ok).toBe(true);
    expect(book.saved("B1").style).toContain('locked="0"');
  });

  const box = (top: number, left: number, bottom: number, right: number) => ({
    top,
    left,
    bottom,
    right,
  });

  it("keeps all digits, looks and identifiers, and moves formulas along", () => {
    const book = open();
    book.set("E2", [[{ number: 1.23456789 }]]);
    expect(book.shown("E2")).toBe("1.23");
    const from = { sheet: 0, box: box(1, 0, 1, 6) };
    book.session.run({ kind: "copy", from, sheet: 0, to: box(3, 0, 3, 0) });
    expect([book.value("A4"), book.shown("B4")]).toEqual(["00012", book.shown("B2")]);
    expect([book.value("E4"), book.shown("E4")]).toEqual([1.23456789, "1.23"]);
    expect([book.formula("G4"), book.value("G4")]).toEqual(["D4*2", 60]);
    expect(book.session.save().ok).toBe(true);
    book.session.run({ kind: "undo" });
    expect([book.value("A4"), book.formula("G4")]).toEqual([null, null]);
  });

  it("repeats the cells when the place is a multiple of them", () => {
    const book = open();
    const from = { sheet: 0, box: box(1, 0, 2, 0) };
    book.session.run({ kind: "copy", from, sheet: 0, to: box(4, 12, 7, 13) });
    expect(book.column("M5", 4)).toEqual(["00012", "00013", "00012", "00013"]);
    expect(book.column("N5", 4)).toEqual(["00012", "00013", "00012", "00013"]);
  });
});

describe("find and replace", () => {
  it("text stays text, numbers are read again", () => {
    const book = open();
    book.paste("M5", [["x5"], ["15"], ["S-1"]]);
    book.session.run({ kind: "replace", sheet: 0, find: "x", replacement: "" });
    expect(book.value("M5")).toBe("5");
    book.session.run({
      kind: "replace",
      sheet: 0,
      find: "15",
      replacement: "0015",
      box: { top: 5, left: 12, bottom: 5, right: 12 },
    });
    expect(book.value("M6")).toBe("0015");
  });
});

describe("a column marked as text", () => {
  it("keeps what is there and everything entered later", () => {
    const book = open();
    book.paste("M1", [["ID"], ["5"], ["6"]]);
    book.session.run({ kind: "markText", sheet: 0, col: 12 });
    expect(book.session.isMarked(0, 12)).toBe(true);
    expect(book.column("M1", 3)).toEqual(["ID", 5, 6]);
    book.type("M4", "123");
    book.type("M900", "4/3/2026");
    book.type("M1500", "77");
    expect(book.value("M4")).toBe("123");
    expect(book.value("M900")).toBe("4/3/2026");
    expect(book.value("M1500")).toBe("77");
    expect(book.saved("M4").style).toContain('numFmtId="49"');
  });
});

describe("formulas", () => {
  it("refuses what Excel would work out differently or could not read", () => {
    const book = open();
    for (const text of ["=SEQUENCE(3,2)", "=SORT(UNIQUE(A2:A3))", "=D2:D3"])
      expect(reasons(book.type("M5", text))[0], text).toContain("cannot be saved for Excel yet");
    expect(book.type("M5", "=LAMBDA(x,x^2)(5)").ok).toBe(false);
    expect(reasons(book.type("M5", "="))).toEqual(["M5: Nothing follows the equals sign"]);
    for (const text of [
      "=SUM(D2:D3)",
      "=SUM(D2:D3)*2",
      "=SUMPRODUCT(D2:D3*2)",
      '=COUNTIF(D2:D3,">5")',
      "=SUM(D:D)",
    ])
      expect(book.type("M5", text).ok, text).toBe(true);
  });
});

// What Excel for Mac 16.118 says to each of these was looked up in Excel itself.
describe("formulas Excel does not take", () => {
  const taken = (text: string) => open().type("M5", text).ok;

  it.each([
    ["=COUNTBLANK(D2:D3,E2)", "COUNTBLANK has the wrong number of arguments"],
    ["=LET(x,1)", "LET has the wrong number of arguments"],
    ["=MAX()", "MAX has the wrong number of arguments"],
    ["=2*ROUND(D2)", "ROUND has the wrong number of arguments"],
    ["=IF(SUM(D2,D3)>1,LEFT())", "LEFT has the wrong number of arguments"],
    ["=SUMIFS(D2:D3,E2:E3)", "SUMIFS has the wrong number of arguments"],
    ["=COUNTIF(5,5)", "COUNTIF needs cells where it has a value"],
    ["=COUNTIF((5),5)", "COUNTIF needs cells where it has a value"],
    ["=COUNTIF(-D2,5)", "COUNTIF needs cells where it has a value"],
    ["=COUNTIF({1,2},5)", "COUNTIF needs cells where it has a value"],
    ["=SUMIF(ABS(D2),5)", "SUMIF needs cells where it has a value"],
    ["=SUMIFS(D2:D3,E2:E3,1,TRUE,1)", "SUMIFS needs cells where it has a value"],
    ["=RANK(D2,3)", "RANK needs cells where it has a value"],
    ["=SUBTOTAL(9,D2:D3,1)", "SUBTOTAL needs cells where it has a value"],
  ])("refuses %s, with which it would call the file damaged", (text, reason) => {
    expect(reasons(open().type("M5", text))).toEqual([`M5: ${reason}`]);
  });

  it.each([
    "=COUNTIF((D2:D3),5)",
    "=COUNTIF(CHOOSE(1,D2,D3),5)",
    "=COUNTIF(INDEX(D2:D3,1),5)",
    "=COUNTIF(MYADDIN(1),5)",
    "=COUNTIFS(D2:D3,5,E2:E3,6)",
    "=IF(D2,,)",
    "=AREAS((D2,E2:E3))",
    '=LEFT("a,b(,",2)',
    "=LEFT(Lists!A1)",
    "=PI()",
    "=ROW()",
    "=MYADDIN()",
    "=LET(x,1,x)",
    '=SUM({1,2;3,4},1E+2,"3")',
  ])("takes %s", (text) => {
    expect(taken(text), text).toBe(true);
  });
});

/** Compared with Excel: in each of these the engine gets another result, which would look like any other. */
describe("results left to Excel", () => {
  const list = (...column: readonly string[]) => {
    const book = open(makeWorkbook({ Data: "<sheetData/>" }));
    for (const [index, text] of column.entries()) if (text) book.type(`A${index + 1}`, text);
    return book;
  };
  const noted = (result: SheetResult) => result.ok && result.notes.map((one) => one.kind);

  it.each([
    ["numbers written as text", '=COUNTIF(A1:A3,">1")', ["'1", "'2", "'10"], 5],
    ["numbers written as text", '=COUNTIF(A1:A3,"<>"&A1)', ["'1", "'2", "'10"], 5],
    ["a date in a criterion", '=COUNTIF(A1:A3,">=2025-01-31")', ["45688", "", ""], undefined],
    ["an error among what is added", '=SUMIF(A1:A3,"<>7",A1:A3)', ["#N/A", "2", "3"], 1],
    ["an error among what is added", '=SUMIFS(A1:A3,A1:A3,">0")', ["#N/A", "2", "3"], 1],
    ["a wildcard", '=MATCH("ap*",A1:A3,0)', ["pear", "apple", ""], undefined],
    ["a wildcard in the cell looked up", "=MATCH(A3,A1:A2,0)", ["ab", "a", "a*"], "a"],
    ["a list that is not sorted", "=VLOOKUP(4,A1:B3,1)", ["3", "9", "1"], undefined],
    ["the nearest", '=XLOOKUP(5,A1:A3,A1:A3,"none",-1)', ["3", "9", "1"], undefined],
    ["a function the engine lacks", '=REGEXTEST(A1,"a")', ["a", "", ""], undefined],
  ])("%s: %s", (_, formula, column, better) => {
    const book = list(...column);
    expect(noted(book.type("C1", formula))).toEqual(["waiting"]);
    expect(book.value("C1")).toBeNull();
    // What uses it waits as well, and both are in the file as formulas without a result.
    book.type("C2", "=C1&1");
    expect(book.value("C2")).toBeNull();
    expect(book.saved("C1").xml).toMatch(/<f>.+<\/f><\/c>/);
    expect(book.saved("C2").xml).toMatch(/<f>C1&amp;1<\/f><\/c>/);
    expect(book.session.editText(0, { row: 0, col: 2 })).toBe(formula);
    if (better === undefined) return;
    // Tried again once the cells it uses allow it.
    const others = column.flatMap((text, index) =>
      /^['#]|\*/.test(text) ? [`A${index + 1}`] : [],
    );
    for (const cell of others)
      expect(
        book.set(cell, [[typeof better === "number" ? { number: better } : { text: better }]]).ok,
      ).toBe(true);
    expect(book.value("C1")).not.toBeNull();
    expect(book.value("C2")).toBe(`${String(book.value("C1"))}1`);
    expect(book.saved("C2").xml).toContain("<v>");
    for (const _ of others) book.session.run({ kind: "undo" });
    expect([book.value("C1"), book.value("C2")]).toEqual([null, null]);
  });

  it.each([
    ['=COUNTIF(A1:A3,">1")', 2],
    ['=COUNTIF(A1:A3,"<>b")', 3],
    ['=SUMIF(A1:A3,">1")', 12],
    ["=MATCH(4,A1:A3)", 2],
    ["=MATCH(3,A1:A3,0)", 2],
    ["=VLOOKUP(9,A1:B3,1,FALSE)", 9],
    ["=XLOOKUP(3,A1:A3,A1:A3)", 3],
    ["=RANK(A1,A1:A3)", 3],
  ])("works out %s as Excel does", (formula, result) => {
    const book = list("1", "3", "9");
    expect(noted(book.type("C1", formula))).toEqual([]);
    expect(book.value("C1")).toBe(result);
  });

  // What Excel for Mac 16.118 gives stands beside each. A holds 1, TRUE, 0, "TRUE", nothing and 2; B 1 to 6.
  const mixed = () => {
    const book = list("1", "TRUE", "0", "'TRUE", "", "2");
    for (let row = 1; row <= 6; row++) book.type(`B${row}`, `${row}`);
    book.type("D1", '=""');
    book.type("D2", "x");
    book.type("E1", "4.35");
    book.type("E2", "2014-11-01");
    book.type("E3", "'2020-01-02 7:45");
    book.type("E4", "1.15");
    return book;
  };
  it.each([
    ["TRUE among numbers", "=COUNTIF(A1:A6,1)", 1],
    ["TRUE among numbers", '=COUNTIF(A1:A6,">0")', 2],
    ["TRUE among numbers", "=COUNTIF(A1:A6,A3)", 1],
    ["TRUE among numbers", "=SUMIF(A1:A6,1,B1:B6)", 1],
    ['the text "TRUE"', "=COUNTIF(A1:A6,TRUE)", 1],
    ['the text "TRUE"', '=SUMIFS(B1:B6,A1:A6,"TRUE")', 2],
    ["a text of no letters", '=COUNTIF(D1:D3,"")', 2],
    ["a sign alone", '=SUMIF(A1:A6,">=",B1:B6)', 0],
    ["a number just below", "=ROUNDDOWN(E1,2)", 4.35],
    ["a number just below", "=TRUNC(8.94-8,2)", 0.94],
    ["a number just below", "=INT((0.1+0.7)*10)", 8],
    ["a number just below", "=FLOOR(0.3,0.1)", 0.3],
    ["a mean just below", "=ROUNDDOWN(AVERAGE(E1,E1),2)", 4.35],
    ["days from a Saturday", "=WORKDAY(E2,5)", 41950],
    ["days from a Saturday", "=WORKDAY(DATE(2014,11,1),-5)", 41939],
    ["a day off written as text", '=WORKDAY(E2,5,"2014-11-05")', 41953],
    ["another weekend", "=WORKDAY.INTL(E2,5,7)", 41949],
    ["a time after a date in a text", "=HOUR(E3)", 7],
    ["part of a minute", "=TIME(1,2.5,0)", 0.0430555555555556],
    ["days without the years", '=DATEDIF(DATE(2008,1,1),DATE(2009,7,1),"yd")', 182],
    ["an argument left out", "=AVERAGE(1,)", 0.5],
    ["an argument left out", "=MIN(5,)", 0],
    ["the root of a number below zero", "=(-8)^(1/3)", -2],
    ["the root of a number below zero", "=POWER(-8,1/3)", -2],
    ["an empty cell", "=LCM(4,A5)", 4],
    ["a list in the formula", '=VLOOKUP(2,{1,"a";2,"b"},2,FALSE)', "b"],
    ["zero with a minus", '=TEXT(-0.001,"0.00")', "0.00"],
    ["the pica of print", '=CONVERT(1,"pica","in")', 1 / 6],
    ["the pica of print, put together", '=CONVERT(1,"pi"&"ca","in")', 1 / 6],
    // What the engine gets wrong is hidden by what stands around it.
    ["an error caught", '=IFERROR(VLOOKUP(2,{1,"a";2,"b"},2,FALSE),"none")', "b"],
    ["an error caught", "=IFERROR(XMATCH(2,{1,2,3}),42)", 2],
    ["an error caught", "=IFERROR(POWER(-8,1/3),0)", -2],
    ["an error caught", "=IFERROR((-8)^(1/3),0)", -2],
    ["an error caught", "=IFERROR(HYPGEOM.DIST(5,4,12,20,TRUE),0)", 1],
    ["a comparison", '=TEXT(-0.001,"0.00")="0.00"', true],
    ["days counted on", "=WORKDAY(E2,5)+1", 41951],
    // What is given to it is worked out first.
    ["a number just below, from a function", "=ROUNDDOWN(SUM(E4)*100,0)", 115],
    ["a number just below, from a function", "=INT(SUM(0.1,0.7)*10)", 8],
    ["a number just below, from a function", "=FLOOR(SUM(E4)*100,1)", 115],
    ["part of a minute, from a function", "=TIME(1,AVERAGE(2,3),0)", 0.0430555555555556],
    ["a text put together", '=HOUR("2020-01-02"&" 7:45")', 7],
    ["a unit chosen", '=DATEDIF(DATE(2008,1,1),DATE(2009,7,1),IF(FALSE,"d","yd"))', 182],
    ["zero to the power of zero", "=A3^A3", "#NUM!"],
    ["zero to the power of zero", "=POWER(SUM(0),0)", "#NUM!"],
    ["TRUE among numbers, in brackets", "=COUNTIF(A1:A6,(1))", 1],
    ["TRUE among numbers, written otherwise", "=COUNTIF(A1:A6,1E0)", 1],
    ['the text "TRUE", in brackets', "=COUNTIF(A1:A6,(TRUE))", 1],
    ["a text of no letters, put together", '=COUNTIF(D1:D3,""&"")', 2],
    ["the root of a number below zero, otherwise written", "=IFERROR((-32)^2E-1,42)", -2],
    ["the root of a number below zero, otherwise written", "=IFERROR(- 8^(1/3),42)", -2],
    ["digits that are not whole", "=ROUNDDOWN(E1,AVERAGE(2,3))", 4.35],
    ["a list, of which the second goes wrong", "=SUM(ROUNDDOWN({4.36;4.35},2))", 8.71],
    // Worked out by itself, each of these could come to something else.
    ["the end of the sheet", "=ROUNDDOWN(SUM(XFC:XFC,E1),2)", 4.35],
    ["chance", "=ROUNDDOWN(IF(RAND()>0.5,4.35,4.35),2)", 4.35],
    ["a text that looks like a function", '=ROUNDDOWN(IF("ROW()"="1",4.36,E1),2)', 4.35],
  ])("%s: %s", (_, formula, excel) => {
    const book = mixed();
    expect(noted(book.type("G1", formula)), `Excel gives ${excel}`).toEqual(["waiting"]);
    expect(book.value("G1")).toBeNull();
    expect(book.saved("G1").xml).toMatch(/<\/f><\/c>/);
  });

  it.each([
    ['=COUNTIF(A1:A6,"x")', 0],
    ['=COUNTIF(A1:A6,"<>x")', 6],
    ["=COUNTIF(B1:B6,3)", 1],
    ['=COUNTIF(B1:B6,">=3")', 4],
    ['=COUNTIF(D1:D3,"x")', 1],
    ["=SUM(A1:A6)", 3],
    ["=ROUNDDOWN(4.36,1)", 4.3],
    ["=ROUNDDOWN(AVERAGE(B1:B6),1)", 3.5],
    ["=ROUNDDOWN(ROW()/3,1)", 0.3],
    ["=ROUNDDOWN(SUM(H:H,1.26),1)", 1.2],
    ["=INT(RAND()*0.9)", 0],
    ['=INT(LEN("a@b.org")/2)', 3],
    ["=LET(x,B3,POWER(x,2))", 9],
    ['=IFERROR(VLOOKUP("z",A1:B6,2,FALSE),"none")', "none"],
    ["=WORKDAY(DATE(2014,11,1),4)", 41949],
    ["=YEAR(WORKDAY(DATE(2014,11,3),5))", 2014],
    ["=WORKDAY.INTL(DATE(2014,11,3),5,1)", 41953],
    ["=TIME(1,SUM(B1:B2),0)", 0.04375],
    ["=(-8)^3", -512],
    ["=2^0", 1],
    ["=0^2", 0],
    ["=INT(-4.2)", -5],
    ["=INT(B3/2)", 1],
    ["=FLOOR(5,2)", 4],
    ["=WORKDAY(DATE(2014,11,3),5)", 41953],
    ["=WORKDAY(E2+2,5)", 41953],
    ['=HOUR("7:45")', 7],
    ["=TIME(1,2,3)", 0.0430902777777778],
    ['=DATEDIF(DATE(2008,1,1),DATE(2009,7,1),"ym")', 6],
    ["=AVERAGE(1,2)", 1.5],
    ["=POWER(2,3)", 8],
    ["=8^(1/3)", 2],
    ["=LCM(4,6)", 12],
    ['=CHOOSE(2,"a","b")', "b"],
    ['=TEXT(-1.5,"0.0")', "-1.5"],
    ['=TEXT(E2,"yyyy-mm-dd")', "2014-11-01"],
    ["=SUBTOTAL(9,B1:B6)", 21],
  ])("still works out %s", (formula, result) => {
    const book = mixed();
    expect(noted(book.type("G1", formula))).toEqual([]);
    const value = book.value("G1");
    if (typeof result === "number") expect(value).toBeCloseTo(result, 12);
    else expect(value).toBe(result);
  });

  it("leaves totals of hidden rows to Excel only where it leaves those rows out", () => {
    const rows = [1, 10, 100, 1000].map(
      (value, index) =>
        `<row r="${index + 1}"${index === 1 ? ' hidden="1"' : ""}>${numberCell(`A${index + 1}`, value)}</row>`,
    );
    const filter =
      '<autoFilter ref="A1:A4"><filterColumn colId="0"><filters><filter val="100"/></filters></filterColumn></autoFilter>';
    const total = (more: string, formula: string) => {
      const book = open(makeWorkbook({ S: `<sheetData>${rows.join("")}</sheetData>${more}` }));
      expect(book.type("C9", formula).ok).toBe(true);
      return book.value("C9");
    };
    for (const formula of ["=SUBTOTAL(109,A1:A4)", "=AGGREGATE(9,5,A1:A4)"])
      expect([total("", formula), total(filter, formula)], formula).toEqual([null, null]);
    expect([total("", "=SUBTOTAL(9,A1:A4)"), total(filter, "=SUBTOTAL(9,A1:A4)")]).toEqual([
      1111,
      null,
    ]);
    expect(total(filter, "=AGGREGATE(9,6,A1:A4)")).toBe(1111);
    expect(total(filter, "=SUBTOTAL(9,A3:A4)")).toBe(1100);
    expect(total(filter, "=SUM(A1:A4)")).toBe(1111);
    // Which cells these mean shows only while calculating.
    for (const range of ["OFFSET(A1,0,0,3,1)", 'INDIRECT("A"&1&":A3")'])
      expect(total("", `=SUBTOTAL(109,${range})`), range).toBeNull();
  });

  it("knows the weekend of a workbook that counts its days from 1904", () => {
    const book = open(
      makeWorkbook({ S: "<sheetData/>" }, { properties: '<workbookPr date1904="1"/>' }),
    );
    // A Sunday, for which Excel gives Friday 40488, and the Monday after it.
    expect(noted(book.type("A1", "=WORKDAY(DATE(2014,11,2),5)"))).toEqual(["waiting"]);
    book.type("A2", "=WORKDAY(DATE(2014,11,3),5)");
    expect(book.value("A2")).toBe(40491);
  });

  it("works parts of a formula out without leaving anything behind", () => {
    const book = mixed();
    book.type("G1", "=INT(SUM(B1:B6)/4)");
    const used = () => book.workbook.selectionData(0, 0, 0, "usedRange").usedRange;
    expect(used()).toMatchObject({ bottom: 5, right: 6 });
    // Also when the engine can read one and not another.
    book.paste("H1", [["=INT(SUM(1,2))"], ["=TIME(1,NOSUCH(1),0)"]]);
    expect(used()).toMatchObject({ bottom: 5, right: 7 });
    book.session.run({ kind: "undo" });
    expect(book.value("H1")).toBeNull();
    book.session.run({ kind: "undo" });
    expect(book.value("G1")).toBeNull();
    book.session.run({ kind: "redo" });
    expect(book.value("G1")).toBe(5);
    book.session.run({ kind: "redo" });
    expect([book.value("H1"), book.session.canRedo]).toEqual([3, false]);
    expect(book.formula("G1")).toBe("INT(SUM(B1:B6)/4)");
    expect(used()).toMatchObject({ bottom: 5, right: 7 });
  });

  it("leaves only the groups with an error among them to Excel", () => {
    const book = list("a", "b", "B", "5", "'5");
    for (const [index, text] of ["1", "2", "#N/A", "8", "16"].entries())
      book.type(`B${index + 1}`, text);
    const result = (formula: string) => {
      expect(book.type("D1", formula).ok).toBe(true);
      return book.value("D1");
    };
    expect(result('=SUMIF(A1:A5,"a",B1:B5)')).toBe(1);
    expect(result("=SUMIF(A1:A5,A1,B1)")).toBe(1);
    expect(result("=SUMIFS(B1:B5,A1:A5,5)")).toBe(24);
    expect(result('=AVERAGEIFS(B1:B5,A1:A5,"b",B1:B5,2)')).toBe(2);
    expect(result('=SUMIF(A1:A5,"b",B1:B5)')).toBeNull();
    expect(result("=SUMIF(A1:A5,A2,B1)")).toBeNull();
    expect(result('=SUMIF(A1:A5,"<>a",B1:B5)')).toBeNull();
    expect(result('=MAXIFS(B1:B5,A1:A5,"b*")')).toBeNull();
    book.set("B3", [[{ number: 4 }]]);
    expect(book.value("D1")).toBe(4);
  });

  it("works out a formula once what it looks up is typed", () => {
    const book = list("", "S1", "S2");
    book.type("C1", "=XLOOKUP(A1,A2:A3,A2:A3)");
    expect(book.value("C1")).toBeNull();
    book.type("A1", "S2");
    expect(book.value("C1")).toBe("S2");
  });
});

it("types a call as Excel keeps it, without a space before its brackets", () => {
  const book = open();
  book.type("M1", '=SUM (D2:D3)&" (n) "');
  expect(book.saved("M1").xml).toContain('<f>SUM(D2:D3)&amp;" (n) "</f><v>70 (n) </v>');
});

/** Without the mark of an array, which cannot be written yet, Excel takes one cell of each of these. */
describe("a formula that works on several cells at once", () => {
  const names = [
    ["Doses", "Data!$A$1:$A$3"],
    ["Up", "Data!XFD1048576"],
    ["Listed", "{1;2;3}"],
    ["Twice", "Data!$A$1:$A$3*2"],
    ["Shared", "Data!$A$1:$A$3 Data!$A$2:$B$2"],
  ];
  const numbers = () => {
    const book = open(
      makeWorkbook(
        { Data: "<sheetData/>" },
        {
          names: `<definedNames>${names.map(([name, text]) => `<definedName name="${name}">${text}</definedName>`).join("")}</definedNames>`,
        },
      ),
    );
    for (const [index, row] of ["1 2", "2 4", "3 6"].entries())
      for (const [column, text] of row.split(" ").entries())
        book.type(`${column === 0 ? "A" : "B"}${index + 1}`, text);
    return book;
  };

  it.each([
    "=A1:A3*2",
    "=SUM(A1:A3*2)",
    "=SUM(Doses*2)",
    "=SUM(ABS(A1:A3))",
    "=SUM(IF(A1:A3>1,B1:B3))",
    "=MAX(LEN(A1:A3))",
    "=INDEX(A1:B3,0,2)",
    "=TRANSPOSE(A1:A3)",
    "=UNIQUE(A1:A3)",
    "=SUM(TRANSPOSE(A1:A3))",
    "=SUMPRODUCT(IF(A1:A3>1,1,0))",
    '=CONCATENATE(A1:A3,"")',
    "=A1:INDEX(A:A,3)",
    "=SUM(ABS (A1:A3))",
    "=SUM(OFFSET(A1:A3,0,0)*2)",
    // Taken for each of the names before it again, this would never end.
    `=LET(${Array.from({ length: 30 }, (_, i) => (i ? `v_${i},v_${i - 1}+v_${i - 1}` : "v_0,A1:A2")).join()},SUM(v_29))`,
  ])("is refused: %s", (formula) => {
    expect(reasons(numbers().type("D1", formula))).toEqual([
      "D1: Formulas that work on several cells at once cannot be saved for Excel yet",
    ]);
  });

  it.each([
    ["=SUM(Doses)", 6],
    ["=SUM(A1:INDEX(A:A,3))", 6],
    ["=SUM(A1:A3)*MAX(B1:B3)", 36],
    ["=SUM({1,2,3}*2)", 12],
    ["=SUM(SUMIF(A1:A3,{1,2},B1:B3))", 6],
    ["=SUM(UNIQUE(A1:A3))", 6],
    ["=SUMPRODUCT(A1:A3,B1:B3)", 28],
    ["=SUMPRODUCT(--(A1:A3>1),B1:B3)", 10],
    ["=SUMPRODUCT((A1:A3>1)*(B1:B3<5)*B1:B3)", 4],
    ["=SUMPRODUCT(1/COUNTIF(A1:A3,A1:A3))", 3],
    ["=AGGREGATE(14,6,A1:A3/(B1:B3>2),1)", 3],
    ["=LET(total,SUM(A1:A3),total/2)", 3],
    ["=LET(change,B3-A3,half,change/2,half/A3)", 0.5],
    ["=INDEX(A1:A3,B1)*2", 4],
    ['=INDIRECT("B"&A3)*2', 12],
    ["=ROWS(A1:A3)", 3],
  ])("is worked out where Excel takes them all: %s", (formula, result) => {
    const book = numbers();
    expect(book.type("D1", formula)).toMatchObject({ ok: true, notes: [] });
    expect(book.value("D1")).toBe(result);
  });

  it.each([
    ["sizes that differ", "=SUMPRODUCT(A1:B3,A1:A3)"],
    ["a single value among several", "=SUMPRODUCT(A1:A3,2)"],
    ["a list and one value of it", "=LET(x,A1:A3,SUM(x))"],
    ["one value where cells belong", "=AGGREGATE(14,6,A1,1)"],
    ["cells that one value has not", "=ROWS(MAX(A1:A3))"],
    ["a place that comes to all of them", "=SUM(INDEX(A1:A3,A1-1)*2)"],
    ["cells that a text names", "=SUM(INDIRECT(C1)*2)"],
    ["a name that moves with the cell", "=Up*2"],
    ["a name for a list", "=SUM(Listed)"],
    ["a name for something worked out with each", "=SUM(Twice)"],
    ["a name for where two ranges meet", "=SUM(Shared)"],
  ])("is left to Excel with %s: %s", (_, formula) => {
    const book = numbers();
    book.type("C1", "A1:A3");
    const result = book.type("D1", formula);
    expect(result.ok && result.notes.map((one) => one.kind)).toEqual(["waiting"]);
    expect(book.value("D1")).toBeNull();
  });
});

describe("what is left to Excel, later on", () => {
  it("has a formula of the file that needs the mark of an array and does not have it", () => {
    const book = open(
      makeWorkbook({
        S: `<sheetData><row r="1">${numberCell("A1", 1)}<c r="C1"><f>SUM(A1:A2*2)</f><v>2</v></c></row><row r="2">${numberCell("A2", 0)}</row></sheetData>`,
      }),
    );
    expect(book.value("C1")).toBe(2);
    book.type("A2", "5");
    expect(book.value("C1")).toBeNull();
    expect(book.saved("C1").xml).toContain("<f>SUM(A1:A2*2)</f></c>");
    book.session.run({ kind: "undo" });
    expect(book.value("C1")).toBe(2);
  });

  it("has what follows from a random number, of which the file keeps an earlier one", () => {
    const book = open(
      makeWorkbook({
        S: `<sheetData><row r="1"><c r="A1"><f>RAND()</f><v>0.25</v></c>${numberCell("B1", 2)}<c r="C1"><f>A1*B1</f><v>0.5</v></c><c r="D1"><f>A1*4</f><v>1</v></c></row></sheetData>`,
      }),
    );
    book.type("B1", "4");
    expect(book.value("C1")).toBeNull();
    expect(book.saved("C1").xml).toMatch(/<f>A1\*B1<\/f><\/c>/);
    expect(book.saved("A1").xml).toContain("<v>0.25</v>");
    expect(book.saved("D1").xml).toContain("<v>1</v>");
  });

  // Excel finds "ap*" at the second place.
  const lookup = "=IFERROR(MATCH(A3,A1:A2,0),0)";
  const book = (third = "ap*", more: Record<string, string> = {}) => {
    const made = open(makeWorkbook({ Data: "<sheetData/>" }));
    const cells = { A1: "pear", A2: "apple", A3: third, ...more };
    for (const [cell, text] of Object.entries(cells)) expect(made.type(cell, text).ok).toBe(true);
    return made;
  };
  const again = (one: ReturnType<typeof open>) => {
    const outcome = one.session.save();
    if (!outcome.ok) throw new Error(JSON.stringify(outcome.problems));
    return open(outcome.bytes);
  };

  it("waits after the file is opened again, with what is typed then", () => {
    const next = again(book("ap*", { C1: lookup }));
    expect(next.value("C1")).toBeNull();
    expect(next.session.editText(0, { row: 0, col: 2 })).toBe(lookup);
    expect(next.session.edited).toBe(false);
    next.type("D1", "=C1+5");
    expect(next.value("D1")).toBeNull();
    expect(next.saved("D1").xml).toContain("<f>C1+5</f></c>");
    expect(next.saved("C1").xml).toMatch(/<\/f><\/c>/);
    // Once it can be worked out, its result is in the file, even where the engine had the same one all along.
    next.type("A3", "plum");
    expect([next.value("C1"), next.value("D1")]).toEqual([0, 5]);
    expect(next.saved("C1").xml).toContain("<v>0</v>");
    next.session.run({ kind: "undo" });
    next.session.run({ kind: "undo" });
    expect(next.value("C1")).toBeNull();
    expect(next.session.canUndo).toBe(false);
  });

  it("waits after the file is opened again though nothing shows why", () => {
    // The file has another result than the engine, which cannot be told any more once it is gone.
    const made = makeWorkbook({
      Data: `<sheetData><row r="1">${numberCell("A1", 1)}<c r="B1"><f>A1*2</f><v>3</v></c></row></sheetData>`,
    });
    const first = open(made);
    first.type("A1", "2");
    expect(first.value("B1")).toBeNull();
    const next = again(first);
    next.type("C1", "=B1+1");
    expect([next.value("B1"), next.value("C1")]).toEqual([null, null]);
    next.type("B1", "=A1+A1");
    expect([next.value("B1"), next.value("C1")]).toEqual([4, 5]);
  });

  it("is worked out here when a program wrote the file without results", () => {
    const made = open(
      makeWorkbook({
        Data: `<sheetData><row r="1">${numberCell("A1", 3)}<c r="B1"><f>A1*2</f><v></v></c><c r="C1"><f>B1+1</f></c><c r="D1"><f>MATCH("a*",A1:A2,0)</f><v/></c></row></sheetData>`,
      }),
    );
    expect([made.value("B1"), made.value("C1"), made.value("D1")]).toEqual([6, 7, null]);
  });

  it.each([
    'MATCH(INDIRECT("A3"),A1:A2,0)',
    'MATCH(INDIRECT("A"&3),A1:A2,0)',
    "MATCH(OFFSET(A1,2,0),A1:A2,0)",
    'MATCH("ap"&CHAR(42),A1:A2,0)',
    "MATCH(CHOOSE(2,A1,A3),A1:A2,0)",
    "LET(k,A3,MATCH(k,A1:A2,0))",
    "MATCH(A2,A1:A3,F1)",
    'COUNTIF(A1:A3,INDIRECT("E"&1))',
    "LOOKUP(2,E1:E3,G1)",
  ])("is what is looked up but only known while calculating: %s", (formula) => {
    const made = book("ap*", { E1: "'>=2025-01-31", E2: "2", F1: "1" });
    made.type("C1", `=IFERROR(${formula},0)`);
    expect(made.value("C1")).toBeNull();
    expect(made.saved("C1").xml).toMatch(/<\/f><\/c>/);
  });

  it.each(["SUMIF(A5:A6,1,B5)", "AVERAGEIF(A5:A6,1,B5)*2", 'SUMIF(A5:A6,1,INDIRECT("B5"))'])(
    "is followed into the cells %s takes without naming them",
    (formula) => {
      const made = book("", { A5: "1", A6: "1", B5: "2" });
      made.type("C1", `=${formula}`);
      made.type("B6", "4");
      expect(made.value("C1")).toBe(6);
      made.type("B6", '=IFERROR(MATCH("ap*",A1:A2,0),0)');
      expect(made.value("C1")).toBeNull();
    },
  );

  it.each([
    ["SUMIF(A1:A2,1,B1)", 14, 16],
    ["AVERAGEIF(A1:A2,1,B1)", 7, 8],
    ['SUM(INDIRECT("B1:B2"))', 14, 16],
    ['INDIRECT("B"&2)*2', 8, 12],
    ["SUM(OFFSET(B1,1,0),B1)", 14, 16],
  ])("is not a result that follows from another one: %s", (formula, before, after) => {
    // The engine works out C1 before B2, though it needs it.
    const made = open(makeWorkbook({ Data: "<sheetData/>" }));
    const cells = { A1: "1", A2: "1", B1: "10", E1: "2", B2: "=E1*2", C1: `=${formula}` };
    for (const [cell, text] of Object.entries(cells)) made.type(cell, text);
    made.type("D1", "=C1");
    const both = () => [made.value("C1"), made.value("D1")];
    expect(both()).toEqual([before, before]);
    made.type("E1", "3");
    expect(both()).toEqual([after, after]);
    expect(made.saved("C1").xml).toContain(`<v>${after}</v>`);
    made.session.run({ kind: "undo" });
    expect(both()).toEqual([before, before]);
    made.session.run({ kind: "redo" });
    expect(both()).toEqual([after, after]);
    const next = again(made);
    next.type("E1", "4");
    expect(next.value("D1")).toBe(after * 2 - before);
  });

  const main = "http://schemas.openxmlformats.org/spreadsheetml/2006/main";
  const office = "http://schemas.openxmlformats.org/officeDocument/2006/relationships";
  /** With the table T in A1:A3, and names. */
  const named = (cells: Record<string, string>, names = "", headings = ["Age"]) => {
    const made = open(
      makeWorkbook(
        {
          Data: `<sheetData><row r="1">${headings.map((one, col) => textCell(`${"AB"[col]}1`, one)).join("")}</row></sheetData><tableParts count="1"><tablePart r:id="rId1"/></tableParts>`,
        },
        {
          names: `<definedNames>${names}</definedNames>`,
          parts: {
            "xl/worksheets/_rels/sheet1.xml.rels": `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="${office}/table" Target="../tables/table1.xml"/></Relationships>`,
            "xl/tables/table1.xml": `<table xmlns="${main}" id="1" name="T" displayName="T" ref="A1:${"AB"[headings.length - 1]}3"><tableColumns count="${headings.length}">${headings.map((one, col) => `<tableColumn id="${col + 1}" name="${one}"/>`).join("")}</tableColumns></table>`,
          },
        },
      ),
    );
    for (const [cell, text] of Object.entries(cells)) expect(made.type(cell, text).ok).toBe(true);
    return made;
  };

  it.each(['"ap*"', '"ap"&amp;CHAR(42)', "Data!$F$1&amp;Data!$F$2"])(
    "is what a name stands for: %s",
    (pattern) => {
      const made = named(
        { D1: "pear", D2: "apple", F1: "ap", F2: "'*" },
        `<definedName name="Hit">MATCH(Pattern,Data!$D$1:$D$2,0)</definedName><definedName name="Pattern">${pattern}</definedName><definedName name="Word">Data!$D$2</definedName>`,
      );
      made.type("C1", "=IFERROR(MATCH(Pattern,D1:D2,0),0)");
      made.type("C2", "=C1+5");
      made.type("C3", "=IFERROR(Hit,0)");
      expect([made.value("C1"), made.value("C2"), made.value("C3")]).toEqual([null, null, null]);
      made.type("C1", "=MATCH(Word,D1:D2,0)");
      expect(made.value("C2")).toBe(7);
    },
  );

  it.each([
    'COUNTIF(A1:A3,INDIRECT("B1"))',
    'COUNTIF(A1:A3,IF(1,B1,"x"))',
    'COUNTIF(A1:A3,">"&E1)',
    'COUNTIF(E1:E2,">="&"2025-01-31")',
    'COUNTIF(E1:E2,">="&TEXT(E1,"yyyy-mm-dd"))',
  ])("is a comparison put together while calculating: %s", (formula) => {
    const made = open(makeWorkbook({ Data: "<sheetData/>" }));
    const cells = { A1: "'1", A2: "'2", A3: "'10", B1: "'>1", E1: "1", E2: "46000" };
    for (const [cell, text] of Object.entries(cells)) made.type(cell, text);
    made.type("C1", `=${formula}`);
    expect(made.value("C1")).toBeNull();
    made.type("C1", '=COUNTIF(E1:E2,">"&AVERAGE(E1:E2))');
    expect(made.value("C1")).toBe(1);
  });

  it("does not touch the formulas another program left without a result", () => {
    const row = (book: ReturnType<typeof open>) => [book.value("B1"), book.value("C1")];
    const made = open(
      makeWorkbook({
        Data: `<sheetData><row r="1">${numberCell("A1", 3)}<c r="B1"><f>A1*2</f></c><c r="C1"><f>B1+1</f><v>7</v></c><c r="E1"><f>SUMIF(A1:A2,&quot;&gt;1,000&quot;)</f></c><c r="F1"><f>E1+1</f><v>1</v></c></row></sheetData>`,
      }),
    );
    expect(row(made)).toEqual([6, 7]);
    made.type("K1", '=REGEXTEST("a","a")');
    const next = again(made);
    expect(row(next)).toEqual([6, 7]);
    next.type("G1", "1");
    expect(next.saved("B1").xml).toBe('<c r="B1"><f>A1*2</f></c>');
    expect(next.saved("C1").xml).toBe('<c r="C1"><f>B1+1</f><v>7</v></c>');
    expect(next.saved("E1").xml).toMatch(/<c r="E1"><f>.*<\/f><\/c>/);
    expect(next.saved("F1").xml).toBe('<c r="F1"><f>E1+1</f><v>1</v></c>');
    next.type("A1", "4");
    expect(row(next)).toEqual([8, 9]);
    expect(next.saved("F1").xml).toBe('<c r="F1" t="str"><f>E1+1</f></c>');
  });

  it("is the first of equal numbers in a list that goes down", () => {
    const made = open(makeWorkbook({ Data: "<sheetData/>" }));
    for (const [cell, text] of Object.entries({ A1: "3", A2: "2", A3: "2" })) made.type(cell, text);
    made.type("C1", "=MATCH(2,A1:A3,-1)");
    expect(made.value("C1")).toBeNull();
    made.type("A3", "1");
    expect(made.value("C1")).toBe(2);
  });

  it("is taken from a database with a number written as text", () => {
    const made = open(makeWorkbook({ Data: "<sheetData/>" }));
    const cells = {
      A1: "Kind",
      B1: "Dose",
      A2: "1",
      B2: "5",
      A3: "2",
      B3: "7",
      D1: "Kind",
      D2: "1",
    };
    for (const [cell, text] of Object.entries(cells)) made.type(cell, text);
    made.type("F1", '=DSUM(A1:B3,"Dose",D1:D2)');
    expect(made.value("F1")).toBe(5);
    made.type("A3", "'1");
    expect(made.value("F1")).toBeNull();
    made.session.run({ kind: "undo" });
    expect(made.value("F1")).toBe(5);
    made.type("D2", "'>1");
    expect(made.value("F1")).toBeNull();
  });

  it("is of a table, spelled as Excel keeps it in a file", () => {
    const made = named({ A2: "10", A3: "20" });
    const typed = [
      ["B2", "T[@Age]*2", "T[[#This Row],[Age]]*2", 20],
      ["B3", "SUM(T)", "SUM(T[])", 30],
      ["C1", "COUNTA(T[#all])", "COUNTA(T[#All])", 3],
      ["C2", "COUNTA(T[[#Data],[#Totals],[Age]])", "COUNTA(T[[#Data],[#Totals],[Age]])", null],
    ] as const;
    for (const [cell, text, kept, result] of typed) {
      expect(made.type(cell, `=${text}`).ok).toBe(true);
      expect(made.saved(cell).xml).toContain(`<f>${kept}</f>`);
      expect(made.value(cell)).toBe(result);
    }
    expect(reasons(made.type("C3", "=SUM(T[Weight])"))).toEqual([
      "C3: Excel cannot read a reference to a table here",
    ]);
  });

  it("tells two headings apart that differ only in their spaces", () => {
    const cells = { A2: "1", A3: "2", B2: "8", B3: "#N/A", C2: "1", C3: "1" };
    const made = named(cells, "", ["Dose mg", "Dose  mg"]);
    made.type("D1", "=SUMIF(C2:C3,1,T[Dose mg])");
    made.type("D2", "=SUMIF(C2:C3,1,T[Dose  mg])");
    expect([made.value("D1"), made.value("D2")]).toEqual([3, null]);
  });

  it("is what a name stands for that looks like a cell", () => {
    const made = named(
      { D1: "pear", D2: "apple", A2: "3" },
      '<definedName name="P0">"ap*"</definedName><definedName name="XFE1">2</definedName>',
    );
    made.type("C1", "=IFERROR(MATCH(P0,D1:D2,0),0)");
    expect(made.value("C1")).toBeNull();
    made.type("C2", "=XFE1*A2");
    expect(made.value("C2")).toBe(6);
  });

  it("is of a value named in the formula, also where a table has that name", () => {
    const made = named({ A2: "10", D1: "pear", D2: "ap*", D3: "apple" });
    made.type("C1", "=LET(t,5,t*2)");
    expect(made.value("C1")).toBe(10);
    expect(made.saved("C1").xml).toContain("<f>_xlfn.LET(_xlpm.t,5,_xlpm.t*2)</f>");
    made.session.run({
      kind: "fill",
      sheet: 0,
      from: { top: 0, left: 2, bottom: 0, right: 2 },
      to: { top: 1, left: 2, bottom: 1, right: 2 },
    });
    expect(made.value("C2")).toBe(10);
    made.type("C3", "=LET(T,D2,MATCH(T,D1:D3,0))");
    expect(made.value("C3")).toBeNull();
  });

  it("does not use a random number from the time before", () => {
    const made = open(
      makeWorkbook({
        Data: `<sheetData><row r="1">${numberCell("A1", 1)}${numberCell("B1", 10)}<c r="C1"><f>SUMIF(A1:A2,1,B1)</f><v>10.5</v></c><c r="D1"><f>INDIRECT("B"&amp;2)</f><v>0.5</v></c>${numberCell("E1", 2)}</row><row r="2">${numberCell("A2", 1)}<c r="B2"><f>RAND()*E1</f><v>0.5</v></c></row></sheetData>`,
      }),
    );
    expect([made.value("C1"), made.value("D1")]).toEqual([10.5, 0.5]);
    made.type("E1", "3");
    expect([made.value("C1"), made.value("D1")]).toEqual([null, null]);
    expect(made.value("B2")).toBeTypeOf("number");
  });

  it("follows a long chain of formulas when the file is opened", () => {
    const rows = Array.from({ length: 39 }, (_, index) => {
      const formula = `<f>INDIRECT("A"&amp;${index + 2})+1</f>`;
      return `<row r="${index + 1}"><c r="A${index + 1}">${formula}</c></row>`;
    });
    const made = open(
      makeWorkbook({
        Data: `<sheetData>${rows.join("")}<row r="40">${numberCell("A40", 1)}</row></sheetData>`,
      }),
    );
    expect([made.value("A1"), made.value("A39")]).toEqual([40, 2]);
    made.type("F1", "1");
    expect(made.saved("F1").xml).toContain("<v>1</v>");
  });

  it("is not taken for one left to Excel when another program wrote none", () => {
    const made = open(
      makeWorkbook({
        Data: `<sheetData><row r="1">${textCell("A1", "pear")}<c r="B1" t="str"><f>UPPER(A1)</f></c><c r="C1"><f>LEN(B1)</f><v>4</v></c></row></sheetData>`,
      }),
    );
    made.type("F1", "1");
    const next = again(made);
    expect([next.value("B1"), next.value("C1")]).toEqual(["PEAR", 4]);
    next.type("A1", "apple");
    expect([next.value("B1"), next.value("C1")]).toEqual(["APPLE", 5]);
  });

  it("is told again when an undo or a redo brings it back", () => {
    const made = book("ap*", { C1: lookup, D1: "=C1+5" });
    made.type("A3", "apple");
    const noted = (kind: "undo" | "redo") => {
      const result = made.session.run({ kind });
      return result.ok && result.notes.map((one) => [one.kind, one.cells]);
    };
    expect(noted("undo")).toEqual([["waiting", 2]]);
    expect(noted("redo")).toEqual([]);
    made.type("A3", "a?ple");
    expect(noted("undo")).toEqual([]);
    expect(noted("redo")).toEqual([["waiting", 2]]);
  });
});

describe("saving", () => {
  it("writes every result an edit changed, however small the change", () => {
    const made = makeWorkbook({
      S: `<sheetData><row r="1">${numberCell("A1", 1_000_000_000_000)}<c r="B1"><f>A1</f><v>1000000000000</v></c><c r="C1"><f>D1/3</f><v>0.33333333333333</v></c>${numberCell("D1", 1)}</row></sheetData>`,
    });
    const book = open(made);
    book.type("A1", "1000000000001");
    expect(book.saved("B1").xml).toContain("<v>1000000000001</v>");
    // Nothing about this one changed, so it keeps the digits the file has.
    expect(book.saved("C1").xml).toContain("<v>0.33333333333333</v>");
    book.session.run({ kind: "undo" });
    expect(book.saved("B1").xml).toContain("<v>1000000000000</v>");
  });
});

describe("cells a formula fills", () => {
  const filled = (attributes: string) =>
    makeWorkbook({
      S: `<sheetData><row r="1">${numberCell("A1", 1)}<c r="B1"><f ${attributes}>{1,2}</f><v>1</v></c><c r="C1"><v>2</v></c></row></sheetData>`,
    });

  it("take no input, in whichever way the file writes that down", () => {
    for (const attributes of [
      `t="array" ref="B1:C1"`,
      `t='array' ref='B1:C1'`,
      `ref = "B1:C1"  t = 'array'`,
    ]) {
      const book = open(filled(attributes));
      expect(reasons(book.type("C1", "5"))[0], attributes).toContain("fills several cells");
      expect(book.type("D1", "5").ok).toBe(true);
      expect(book.saved("B1").xml).toContain("{1,2}</f>");
      expect(book.saved("C1").xml).toContain("<v>2</v>");
    }
  });
});

describe("a formula over a run of sheets", () => {
  const months = makeWorkbook({
    Sum: `<sheetData><row r="1"><c r="A1"><f>SUM(Jan:Mar!A1)</f><v>6</v></c><c r="B1"><f>A1*2</f><v>12</v></c></row></sheetData>`,
    ...Object.fromEntries(
      ["Jan", "Feb", "Mar"].map((name, index) => [
        name,
        `<sheetData><row r="1">${numberCell("A1", index + 1)}</row></sheetData>`,
      ]),
    ),
  });

  it("is left to Excel once one of them changes, with what follows from it", () => {
    const { session, ...book } = open(months);
    expect([book.value("A1"), book.value("B1")]).toEqual([6, 12]);
    const result = session.run({ kind: "enter", sheet: 2, at: { row: 0, col: 0 }, text: "20" });
    expect(result.ok && result.notes.map((note) => [note.kind, note.cells])).toEqual([
      ["waiting", 2],
    ]);
    expect([book.value("A1"), book.value("B1")]).toEqual([null, null]);
    expect(book.saved("A1").xml).toContain("SUM(Jan:Mar!A1)");
    session.run({ kind: "undo" });
    expect([book.value("A1"), book.value("B1")]).toEqual([6, 12]);
  });
});
