// oxlint-disable effecttsgo/node-builtin-import -- The engine's WASM file is read straight from its package.
import * as NodeFS from "node:fs";
import * as NodeModule from "node:module";
import * as NodePath from "node:path";

import { initWasm, openWorkbook } from "@betteroffice/xlsx";
import { strFromU8, strToU8, unzipSync, zipSync } from "fflate";
import { beforeAll, describe, expect, it } from "vite-plus/test";

import { withDecimals } from "./cellLook.ts";
import {
  carry,
  custom,
  type KeptCommand,
  type LookChange,
  parseBox,
  parseCell,
  regionFromLocale,
  SheetBook,
  type SheetCommand,
} from "./index.ts";
import { makeWorkbook, numberCell, textCell } from "./testWorkbook.ts";

beforeAll(async () => {
  const entry = NodeModule.createRequire(import.meta.url).resolve("@betteroffice/xlsx");
  await initWasm(
    NodeFS.readFileSync(NodePath.join(NodePath.dirname(entry), "generated/xlsx_wasm_bg.wasm")),
  );
});

const setting = { region: regionFromLocale("en-US"), year: 2026 };
const box = (name: string) => {
  const found = parseBox(name);
  if (!found) throw new Error(name);
  return found;
};
const at = (name: string) => {
  const found = parseCell(name);
  if (!found) throw new Error(name);
  return found;
};
const format = (range: string, change: LookChange): SheetCommand => ({
  kind: "format",
  sheet: 0,
  box: box(range),
  change,
});
const enter = (cell: string, text: string): SheetCommand => ({
  kind: "enter",
  sheet: 0,
  at: at(cell),
  text,
});

function open(bytes: Uint8Array) {
  const book = new SheetBook(openWorkbook, bytes, setting);
  const commands: KeptCommand[] = [];
  const run = (command: SheetCommand) => {
    const result = book.run(command);
    if (result.ok && result.box) commands.push({ ...command, outcome: book.outcome });
    return result;
  };
  const saved = () => {
    const outcome = book.save();
    if (!outcome.ok) throw new Error(JSON.stringify(outcome.problems));
    return outcome.bytes;
  };
  const look = (cell: string) => book.session.look(0, at(cell));
  const shown = (cell: string) => {
    const { row, col } = at(cell);
    return book.session.workbook.readCells({
      ranges: [
        {
          sheetId: book.session.workbook.sheetInfo().sheetIds[0] ?? "",
          range: { kind: "rowCol", start: { row, col }, end: { row, col } },
        },
      ],
    });
  };
  return {
    book,
    commands,
    run,
    saved,
    look,
    shown: (cell: string) => {
      const result = shown(cell);
      return result.ok ? result.ranges[0]?.cells[0]?.[0]?.displayText : undefined;
    },
  };
}

const part = (bytes: Uint8Array, name: string) =>
  strFromU8(unzipSync(bytes)[name] ?? new Uint8Array());
const sheetOf = (bytes: Uint8Array) => part(bytes, "xl/worksheets/sheet1.xml");
/** Font, fill and the format's own XML of a cell in a saved file. */
function styleOf(bytes: Uint8Array, cell: string) {
  const styles = part(bytes, "xl/styles.xml");
  const items = (list: string, item: string) => {
    const inside = new RegExp(`<${list}\\b[^>]*>(.*?)</${list}>`, "s").exec(styles)?.[1] ?? "";
    return inside.match(new RegExp(`<${item}\\b[^>]*?(?:/>|>.*?</${item}>)`, "gs")) ?? [];
  };
  const index = Number(new RegExp(`<c r="${cell}"[^>]* s="(\\d+)"`).exec(sheetOf(bytes))?.[1] ?? 0);
  const xf = items("cellXfs", "xf")[index] ?? "";
  const number = (name: string) => Number(new RegExp(`${name}="(\\d+)"`).exec(xf)?.[1] ?? 0);
  return {
    xf,
    font: items("fonts", "font")[number("fontId")] ?? "",
    fill: items("fills", "fill")[number("fillId")] ?? "",
  };
}

const people = [
  ["ID", "Age", "Note"],
  ["S01", "31", "ok"],
  ["S02", "42", "ok"],
  ["S03", "53", "ok"],
];
const table = (rows: readonly (readonly string[])[], around = "") =>
  makeWorkbook({
    S: `<sheetData>${rows
      .map(
        (cells, row) =>
          `<row r="${row + 1}">${cells
            .map((text, col) => {
              const name = `${"ABC"[col]}${row + 1}`;
              return /^\d+$/.test(text) ? numberCell(name, Number(text)) : textCell(name, text);
            })
            .join("")}</row>`,
      )
      .join("")}</sheetData>${around}`,
  });

describe("the look of cells", () => {
  it("changes only what was asked, and leaves every value, formula and other cell alone", () => {
    const formula = '<c r="A2"><f>A1*2</f><v>10</v></c>';
    const file = makeWorkbook({
      S: `<sheetData><row r="1">${numberCell("A1", 5, 4)}${textCell("B1", "x")}</row><row r="2">${formula}</row></sheetData>`,
    });
    const { run, look, saved } = open(file);
    run(format("A1:A2", { bold: true, fillColor: "#FFFF00" }));
    run(format("A1:A2", { textColor: "#C00000", align: "center", italic: true, underline: true }));
    expect(look("A1")).toEqual({
      bold: true,
      italic: true,
      underline: true,
      textColor: "#c00000",
      fillColor: "#ffff00",
      align: "center",
      number: "percent",
    });
    expect(look("B1")).toMatchObject({ bold: false, fillColor: undefined, align: undefined });
    const bytes = saved();
    expect(sheetOf(bytes)).toMatch(/<c r="A2" s="\d+"><f>A1\*2<\/f><v>10<\/v><\/c>/);
    expect(sheetOf(bytes)).toContain(textCell("B1", "x"));
    const { font, fill, xf } = styleOf(bytes, "A1");
    expect(font).toMatch(/<b\/>.*<i\/>/);
    expect(font).toMatch(/rgb="FFC00000"/i);
    expect(fill).toMatch(/patternType="solid".*rgb="FFFFFF00"/i);
    expect(xf).toMatch(/numFmtId="9".*horizontal="center"/);
  });

  it("keeps what Scient cannot show, such as gradients, slanted text and superscript", () => {
    const parts = unzipSync(
      makeWorkbook({ S: `<sheetData><row r="1">${textCell("A1", "x", 7)}</row></sheetData>` }),
    );
    const styles = strFromU8(parts["xl/styles.xml"] ?? new Uint8Array())
      .replace(
        /<fonts count="2">(.*?)<\/fonts>/,
        '<fonts count="3">$1<font><vertAlign val="superscript"/><sz val="14"/><name val="Arial"/><family val="2"/><charset val="177"/></font></fonts>',
      )
      .replace(
        /<fills count="2">(.*?)<\/fills>/,
        '<fills count="3">$1<fill><gradientFill degree="90"><stop position="0"><color rgb="FFFFFFFF"/></stop><stop position="1"><color rgb="FF4F81BD"/></stop></gradientFill></fill></fills>',
      )
      .replace(
        /<cellXfs count="7">(.*?)<\/cellXfs>/,
        '<cellXfs count="8">$1<xf numFmtId="0" fontId="2" fillId="2" borderId="0" xfId="0" applyAlignment="1"><alignment horizontal="left" indent="2" textRotation="45" readingOrder="2"/></xf></cellXfs>',
      );
    const { run, saved } = open(zipSync({ ...parts, "xl/styles.xml": strToU8(styles) }));
    run(format("A1", { bold: true }));
    const { font, fill, xf } = styleOf(saved(), "A1");
    expect(font).toMatch(/<b\/>/);
    for (const kept of [/superscript/, /charset val="177"/, /family val="2"/])
      expect(font).toMatch(kept);
    expect(fill).toMatch(/gradientFill degree="90"/);
    for (const kept of [/indent="2"/, /textRotation="45"/, /readingOrder="2"/])
      expect(xf).toMatch(kept);
  });

  it("goes back and forth as one step, and leaves the file as it was once taken back", () => {
    const file = table(people);
    const { run, look, saved, book } = open(file);
    run(format("A1:C4", { bold: true }));
    run({ kind: "undo" });
    expect(look("A1").bold).toBe(false);
    expect(sheetOf(saved())).toBe(sheetOf(file));
    run({ kind: "redo" });
    expect([look("A1").bold, look("C4").bold, book.session.canUndo]).toEqual([true, true, true]);
    run(format("A1:C4", { bold: true }));
    run({ kind: "undo" });
    expect(look("A1").bold).toBe(false);
  });

  it("stays when a value is entered, and does not touch a value entered before", () => {
    const { run, look, saved } = open(table(people));
    run(enter("B2", "77"));
    run(format("B2:B3", { fillColor: "#FFFF00" }));
    run(enter("B3", "88"));
    expect([look("B2").fillColor, look("B3").fillColor]).toEqual(["#ffff00", "#ffff00"]);
    expect(sheetOf(saved())).toMatch(/<c r="B2" s="\d+"><v>77<\/v><\/c>/);
    expect(sheetOf(saved())).toMatch(/<c r="B3" s="\d+"><v>88<\/v><\/c>/);
  });

  it("bounds only whole lines by the data, even after formatting and reopening", () => {
    for (const [selection, expected, inside, outside] of [
      ["B1:B1048576", "B1:B1004", "B500", "C4"],
      ["A1:XFD1", "A1:AB1", "F1", "A2"],
      ["A1:XFD1048576", "A1:C4", "C4", "C5"],
      ["XFA1048500:XFD1048576", "XFA1048500:XFD1048576", "XFD1048576", "XEZ1048500"],
      ["B1047000:B1048576", "B1047000:B1048576", "B1048576", "C1048576"],
    ] as const) {
      const { run, look, saved, commands } = open(table(people));
      expect(run(format(selection, { bold: true }))).toMatchObject({ box: box(expected) });
      expect([look(inside).bold, look(outside).bold]).toEqual([true, false]);
      const steps = commands.length;
      expect(run(format(selection, { bold: true }))).toMatchObject({ box: undefined });
      expect(commands).toHaveLength(steps);
      expect(run(format(selection, { italic: true }))).toMatchObject({ box: box(expected) });
      expect(open(saved()).run(format(selection, { bold: false }))).toMatchObject({
        box: box(expected),
      });
    }
  });

  it("refuses a protected sheet and more cells than it can take", () => {
    const guarded = open(table(people, '<sheetProtection sheet="1"/>'));
    expect(guarded.run(format("A1", { bold: true }))).toMatchObject({
      ok: false,
      refused: [{ why: "locked" }],
    });
    const { run } = open(table(people));
    expect(run(format("A1:CV5000", { bold: true }))).toMatchObject({
      ok: false,
      refused: [{ why: "too-many" }],
    });
  });

  it("says so when the text of a cell has fonts of its own, and fills it all the same", () => {
    const words = '<is><r><t>CO</t></r><r><rPr><vertAlign val="subscript"/></rPr><t>2</t></r></is>';
    const cell = `<c r="A1" t="inlineStr">${words}</c>`;
    const { run, saved } = open(
      makeWorkbook({ S: `<sheetData><row r="1">${cell}</row></sheetData>` }),
    );
    expect(run(format("A1", { bold: true }))).toMatchObject({
      ok: false,
      refused: [{ why: "unsupported" }],
    });
    expect(run(format("A1", { fillColor: "#FFFF00" })).ok).toBe(true);
    expect(sheetOf(saved())).toContain(words);
  });

  it("leaves out rows that a filter hides, but not rows hidden by hand", () => {
    const hidden = (filter: string, row = 3) => {
      const bytes = table(people, filter);
      const parts = unzipSync(bytes);
      const name = "xl/worksheets/sheet1.xml";
      return zipSync({
        ...parts,
        [name]: strToU8(sheetOf(bytes).replace(`<row r="${row}">`, `<row r="${row}" hidden="1">`)),
      });
    };
    const filtered = open(
      hidden(
        '<autoFilter ref="A1:C4"><filterColumn colId="0"><filters><filter val="S01"/><filter val="S03"/></filters></filterColumn></autoFilter>',
      ),
    );
    filtered.run(format("A2:C4", { fillColor: "#FFFF00" }));
    expect(["A2", "A3", "A4"].map((cell) => filtered.look(cell).fillColor)).toEqual([
      "#ffff00",
      undefined,
      "#ffff00",
    ]);
    for (const filter of [
      "",
      '<autoFilter ref="A1:C2"><filterColumn colId="0"><filters><filter val="S01"/></filters></filterColumn></autoFilter>',
    ]) {
      const byHand = open(hidden(filter, 4));
      byHand.run(format("A2:C4", { fillColor: "#FFFF00" }));
      expect(["B2", "B3", "B4"].map((cell) => byHand.look(cell).fillColor)).toEqual([
        "#ffff00",
        "#ffff00",
        "#ffff00",
      ]);
    }
  });

  it("starts decimals from what is shown, and gives each format its own", () => {
    const { run, shown } = open(
      makeWorkbook({
        S: `<sheetData><row r="1">${numberCell("A1", 50.49)}${numberCell("B1", 7)}${numberCell("C1", 0.1234, 4)}${numberCell("D1", 46085, 2)}</row></sheetData>`,
      }),
    );
    run(format("A1:D1", { decimals: -1 }));
    expect(["A1", "B1", "C1", "D1"].map(shown)).toEqual(["50.5", "7.0", "12%", "04/03/2026"]);
    run(format("A1:D1", { decimals: 1 }));
    expect(["A1", "B1", "C1", "D1"].map(shown)).toEqual(["50.49", "7.00", "12.3%", "04/03/2026"]);
  });

  it("changes the decimals in every part of a format, and nothing in its words", () => {
    const fewer = (pattern: string) => withDecimals(custom(pattern), -1, 0);
    const more = (pattern: string) => withDecimals(custom(pattern), 1, 0);
    expect(fewer("0.0%;[Red]-0.0%")).toEqual(custom("0%;[Red]-0%"));
    expect(more('0 "mg 0"')).toEqual(custom('0.0 "mg 0"'));
    expect(more('_(* #,##0.00_);_(* \\(#,##0.00\\);_(* "-"??_);_(@_)')).toEqual(
      custom('_(* #,##0.000_);_(* \\(#,##0.000\\);_(* "-"??_);_(@_)'),
    );
    expect(more("0.00E+00")).toEqual(custom("0.000E+00"));
    expect(more("#,##0,")).toEqual(custom("#,##0.0,"));
    expect(more("# ?/?")).toBeUndefined();
    expect(more("h:mm:ss")).toBeUndefined();
    expect(more("@")).toBeUndefined();
    expect(fewer("0")).toBeUndefined();
    expect(more(".00")).toEqual(custom(".000"));
    expect(fewer(".0")).toEqual(custom("0"));
    expect(withDecimals(custom('General" mg"'), 1, 2)).toEqual(custom('0.000" mg"'));
    expect(more("000-00-0000")).toBeUndefined();
    expect(more("[>1]0.0;h:mm:ss.00")).toEqual(custom("[>1]0.00;h:mm:ss.00"));
    expect(more("#,##0.0,,")).toEqual(custom("#,##0.00,,"));
  });

  it("uses Excel's own numbers for its own formats", () => {
    const { run, look, saved } = open(table(people));
    run(format("B2", { numberFormat: { kind: "builtin", id: 4 } }));
    run(format("B3", { numberFormat: { kind: "builtin", id: 49 } }));
    run(format("B4", { numberFormat: custom("yyyy-mm-dd") }));
    expect(["B2", "B3", "B4"].map((cell) => look(cell).number)).toEqual(["number", "text", "date"]);
    const bytes = saved();
    expect(styleOf(bytes, "B2").xf).toContain('numFmtId="4"');
    expect(styleOf(bytes, "B3").xf).toContain('numFmtId="49"');
    expect(part(bytes, "xl/styles.xml")).toContain('formatCode="yyyy-mm-dd"');
  });
});

describe("the look of cells in a file that changed outside", () => {
  /** Someone else opens the file as it was saved, changes it, and these edits are to be brought to that. */
  const after = (
    file: Uint8Array,
    edits: readonly SheetCommand[],
    outside: readonly SheetCommand[],
    saved = 0,
    unanswered: readonly SheetCommand[] = [],
  ) => {
    const mine = open(file);
    for (const edit of edits.slice(0, saved)) mine.run(edit);
    const theirs = open(mine.saved());
    for (const edit of edits.slice(saved)) mine.run(edit);
    for (const edit of outside) expect(theirs.run(edit).ok).toBe(true);
    const changed = theirs.saved();
    const now = open(changed);
    const fresh = () => new SheetBook(openWorkbook, file, setting);
    const result = carry([...mine.commands, ...unanswered], saved, {
      before: fresh(),
      after: fresh(),
      now: now.book,
    });
    return { result, now, changed };
  };
  const other = enter("C4", "changed");
  const bold = format("B2", { bold: true });
  const clearAndUndo: SheetCommand[] = [
    { kind: "clear", sheet: 0, box: box("F5") },
    { kind: "undo" },
  ];

  it("is not brought there, and neither is anything else, so that the file stays as it is", () => {
    const cases: readonly (readonly [readonly SheetCommand[], number])[] = [
      [[bold], 0],
      [[enter("B2", "99"), bold], 0],
      [[enter("B2", "=12+5"), bold], 1],
      // Taking back a look that the file has is a change of looks as well.
      [[bold, { kind: "undo" }], 1],
    ];
    for (const [edits, saved] of cases)
      for (const outside of [other, enter("B2", "=100+1")]) {
        const { result, now, changed } = after(table(people), edits, [outside], saved);
        expect(result.ok ? [] : result.cells).toContain("S!B2");
        expect(now.saved()).toEqual(changed);
      }
    const undone = after(
      table(people),
      [enter("B2", "42"), bold],
      [enter("B2", "=99+1")],
      2,
      clearAndUndo,
    );
    expect(undone.result.ok).toBe(false);
    expect(undone.now.saved()).toEqual(undone.changed);
  });

  it("does not stand in the way once it is saved or was taken back before", () => {
    const saved = after(table(people), [bold, enter("B2", "99")], [other], 1);
    expect(saved.result.ok).toBe(true);
    expect([saved.now.shown("B2"), saved.now.look("B2").bold]).toEqual(["99", true]);
    const undone = after(
      table(people),
      [bold, { kind: "undo" }, enter("B3", "99")],
      [other, enter("B2", "=100+1")],
    );
    expect(undone.result.ok).toBe(true);
    expect([undone.now.shown("B2"), undone.now.look("B2").bold]).toEqual(["101", false]);
    const pending = after(table(people), [enter("B3", "99"), bold], [other], 0, clearAndUndo);
    expect(pending.result.ok).toBe(true);
    expect([pending.now.shown("B3"), pending.now.look("B2").bold]).toEqual(["99", false]);
  });

  it("does not make a result out of a formula for several cells an entry", () => {
    const formulas = (b2: string, b3: string) =>
      makeWorkbook({
        S: `<sheetData><row r="1">${["A1", "B1", "C1"].map((cell) => textCell(cell, `Head ${cell}`)).join("")}</row><row r="2">${textCell("A2", "S01")}${b2}${numberCell("C2", 1)}</row><row r="3">${textCell("A3", "S02")}${b3}${numberCell("C3", 2)}</row></sheetData>`,
      });
    const mine = open(
      formulas(
        '<c r="B2"><f t="array" ref="B2:B3">C2:C3*2</f><v>2</v></c>',
        '<c r="B3"><v>4</v></c>',
      ),
    );
    mine.run(format("B3", { bold: true }));
    mine.run(enter("C3", "5"));
    const now = open(
      formulas('<c r="B2"><f>C2*50</f><v>50</v></c>', '<c r="B3"><f>C3*50</f><v>100</v></c>'),
    );
    const old = formulas(
      '<c r="B2"><f t="array" ref="B2:B3">C2:C3*2</f><v>2</v></c>',
      '<c r="B3"><v>4</v></c>',
    );
    const fresh = () => new SheetBook(openWorkbook, old, setting);
    carry(mine.commands, 1, { before: fresh(), after: fresh(), now: now.book });
    expect(sheetOf(now.saved())).toContain("<f>C3*50</f>");
  });
});

describe("a new look between other steps", () => {
  const plain: LookChange[] = [
    { bold: true },
    { italic: true },
    { fillColor: "#FFFF00" },
    { align: "center" },
  ];

  it("does not change what typing over a number means", () => {
    for (const change of plain) {
      const { run, saved, look, shown } = open(table(people));
      run(enter("B2", "12%"));
      run(format("B2", change));
      run(enter("B2", "5"));
      expect(sheetOf(saved())).toMatch(/<c r="B2" s="\d+"><v>5<\/v><\/c>/);
      expect([shown("B2"), look("B2").number]).toEqual(["5", "general"]);
      expect(look("B2")).toMatchObject(change.fillColor ? { fillColor: "#ffff00" } : change);
      run({ kind: "undo" });
      run(enter("B2", "6%"));
      run({ kind: "copy", from: { sheet: 0, box: box("B2") }, sheet: 0, to: box("B3") });
      for (const cell of ["B2", "B3"]) {
        run(enter(cell, "7"));
        expect(shown(cell)).toBe("7");
      }
    }
    const { run, shown } = open(table(people));
    run(enter("B2", "12%"));
    run(format("B2", { numberFormat: { kind: "builtin", id: 10 } }));
    run(enter("B2", "5"));
    expect(shown("B2")).toBe("5.00%");
  });

  it("keeps a chosen number format chosen, also where typing had made the same", () => {
    const { run, shown } = open(table(people));
    const typedOver = (cell: string) => {
      run(enter(cell, "5"));
      const now = shown(cell);
      run({ kind: "undo" });
      return now;
    };
    run(enter("B2", "12%"));
    run(enter("B3", "12%"));
    run(format("B2", { numberFormat: custom("0%") }));
    expect(["B2", "B3"].map(typedOver)).toEqual(["5%", "5"]);
    run(format("B2:B3", { bold: true }));
    expect(["B2", "B3"].map(typedOver)).toEqual(["5%", "5"]);
    const copy = (from: string, to: string): SheetCommand => ({
      kind: "copy",
      from: { sheet: 0, box: box(from) },
      sheet: 0,
      to: box(to),
    });
    run(copy("B2:B3", "C2:C3"));
    expect(["C2", "C3"].map(typedOver)).toEqual(["5%", "5"]);
    // A typed date has no decimals to choose.
    run(enter("B4", "2026-12-30"));
    run(format("B4", { decimals: 1 }));
    expect(typedOver("B4")).toBe("5");
  });

  it("copies what typing goes by with cells that changed since they were copied", () => {
    const { run, shown, book } = open(table(people));
    run(enter("B2", "12%"));
    run(enter("B3", "12%"));
    run(format("B2:B3", { italic: true }));
    run(format("B2", { numberFormat: custom("0%") }));
    const was = book.session.snapshot(0, box("B2:B3"));
    run(enter("B2", "word"));
    run(enter("B3", "word"));
    run({ kind: "copy", from: { sheet: 0, box: box("B2:B3") }, sheet: 0, to: box("C2:C3"), was });
    run(enter("C2", "5"));
    run(enter("C3", "5"));
    expect(["C2", "C3"].map(shown)).toEqual(["5%", "5"]);
  });

  it("does not take one text cell below the values for a column of text", () => {
    const bytes = table(people);
    const name = "xl/worksheets/sheet1.xml";
    const sheet = sheetOf(bytes).replace(
      "</sheetData>",
      '<row r="5"><c r="B5" s="1"/></row></sheetData>',
    );
    const styled = open(bytes);
    styled.run(format("B5", { numberFormat: { kind: "builtin", id: 49 } }));
    for (const { run, saved, book } of [
      open(zipSync({ ...unzipSync(bytes), [name]: strToU8(sheet) })),
      styled,
      open(styled.saved()),
    ]) {
      run(format("A1", { bold: true }));
      expect(book.session.isMarked(0, 1)).toBe(false);
      run(enter("B20", "=1+2"));
      expect(sheetOf(saved())).toContain("<f>1+2</f>");
    }
  });

  it("lets a mark for text win over what was quoted before", () => {
    const { run, saved } = open(table(people));
    run(enter("B2", "'abc"));
    run(format("B2", { bold: true }));
    run({ kind: "markText", sheet: 0, col: 1 });
    run(enter("B2", "=1+2"));
    expect(sheetOf(saved())).toContain(">=1+2</t>");
  });

  it("does not end a column of text where an empty cell far below got a look", () => {
    const { run, saved, book } = open(table(people));
    run({ kind: "markText", sheet: 0, col: 1 });
    run(format("D5000", { bold: true }));
    const again = open(saved());
    expect(book.session.isMarked(0, 1)).toBe(true);
    run(enter("B1500", "77"));
    expect(sheetOf(saved())).toContain(">77</t>");
    expect(again.book.session.isMarked(0, 1)).toBe(true);
    again.run(enter("B1600", "78"));
    expect(sheetOf(again.saved())).toContain(">78</t>");
  });

  it("goes by the cell as it is when its turn comes", () => {
    const { run, look } = open(table(people));
    const toggle = (cell: string, range: string): SheetCommand => ({
      kind: "format",
      sheet: 0,
      box: box(range),
      change: { toggle: "bold", as: at(cell) },
    });
    run(format("B3", { bold: true }));
    run(toggle("B2", "B2:B3"));
    expect([look("B2").bold, look("B3").bold]).toEqual([true, true]);
    run(toggle("B2", "B2:B3"));
    expect([look("B2").bold, look("B3").bold]).toEqual([false, false]);
  });
});

describe("formulas in cells with a new look", () => {
  it("can still be worked out and saved, for several cells or as one of a shared formula", () => {
    const rows = (first: string, second: string) =>
      makeWorkbook({
        S: `<sheetData><row r="1">${numberCell("A1", 1)}${first}</row><row r="2">${numberCell("A2", 2)}${second}</row></sheetData>`,
      });
    const array = open(
      rows('<c r="B1"><f t="array" ref="B1:B2">A1:A2*2</f><v>2</v></c>', '<c r="B2"><v>4</v></c>'),
    );
    array.run(format("B2", { bold: true }));
    array.run(enter("A2", "5"));
    expect(sheetOf(array.saved())).toMatch(/<c r="B2" s="\d+"><v>10<\/v><\/c>/);
    // The file may have nothing for a cell that only shows a part of the result.
    const absent = open(rows('<c r="B1"><f t="array" ref="B1:B2">A1:A2*2</f><v>2</v></c>', ""));
    absent.run(format("B2", { bold: true }));
    expect(sheetOf(absent.saved())).toMatch(/<c r="B2" s="\d+"\/>/);
    absent.run(enter("A2", "5"));
    expect(sheetOf(absent.saved())).toMatch(/<c r="B2" s="\d+"\/>/);
    const shared = open(
      rows(
        '<c r="B1"><f t="shared" ref="B1:B2" si="0">A1*2</f><v>2</v></c>',
        '<c r="B2"><f t="shared" si="0"/><v>4</v></c>',
      ),
    );
    shared.run(format("B2", { bold: true }));
    shared.run(enter("B1", "7"));
    expect(sheetOf(shared.saved())).toMatch(/<c r="B2" s="\d+"><f>A2\*2<\/f><v>4<\/v><\/c>/);
  });
});
