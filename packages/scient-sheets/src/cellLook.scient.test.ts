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

  it("takes whole columns and rows as far as they are used and a little on", () => {
    const { run, look, saved } = open(table(people));
    const whole = run(format("B1:B1048576", { bold: true }));
    expect(whole.ok && whole.box).toEqual(box("B1:B1004"));
    expect([look("B4").bold, look("B500").bold, look("C4").bold]).toEqual([true, true, false]);
    run({ kind: "undo" });
    run(format("A1:XFD1", { bold: true }));
    expect([look("C1").bold, look("F1").bold, look("A2").bold]).toEqual([true, true, false]);
    run({ kind: "undo" });
    run(format("A1:XFD1048576", { italic: true }));
    expect([look("C4").italic, look("C5").italic]).toEqual([true, false]);
    saved();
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
    const hidden = (filter: string) => {
      const bytes = table(people, filter);
      const parts = unzipSync(bytes);
      const name = "xl/worksheets/sheet1.xml";
      return zipSync({
        ...parts,
        [name]: strToU8(sheetOf(bytes).replace('<row r="3">', '<row r="3" hidden="1">')),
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
    const byHand = open(hidden(""));
    byHand.run(format("A2:C4", { fillColor: "#FFFF00" }));
    expect(byHand.look("A3").fillColor).toBe("#ffff00");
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
  const brought = (
    then: readonly (readonly string[])[],
    edits: readonly SheetCommand[],
    saved = 0,
  ) => {
    const old = table(people);
    const mine = open(old);
    for (const edit of edits) mine.run(edit);
    const now = open(table(then));
    const fresh = () => new SheetBook(openWorkbook, old, setting);
    const result = carry(mine.commands, saved, { before: fresh(), after: fresh(), now: now.book });
    return { result, now };
  };

  it("comes along where the rows are still the same, next to what was changed there", () => {
    const changed = people.map((row, index) => (index === 3 ? ["S03", "53", "new"] : row));
    const { result, now } = brought(changed, [
      format("A1:C1", { bold: true }),
      enter("B2", "99"),
      format("B2:B3", { fillColor: "#FFFF00" }),
    ]);
    expect(result).toMatchObject({ ok: true });
    expect([now.look("A1").bold, now.look("B2").fillColor, now.shown("B2")]).toEqual([
      true,
      "#ffff00",
      "99",
    ]);
    expect([now.shown("C4"), now.look("B4").fillColor]).toEqual(["new", undefined]);
    now.saved();
  });

  it("is not put on other rows than it was given to", () => {
    const [head = [], ...rows] = people;
    const { result, now } = brought(
      [head, ...rows.toReversed()],
      [format("A2:C2", { fillColor: "#FFFF00" })],
    );
    expect(result.ok).toBe(false);
    expect(now.look("A2").fillColor).toBeUndefined();
  });

  it("does not come along once it was taken back", () => {
    const { result } = brought(people, [format("A1", { bold: true }), { kind: "undo" }], 1);
    expect(result.ok).toBe(false);
  });
});
