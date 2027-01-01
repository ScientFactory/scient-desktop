// oxlint-disable effecttsgo/node-builtin-import -- The engine's WASM file is read straight from its package.
import * as NodeFS from "node:fs";
import * as NodeModule from "node:module";
import * as NodePath from "node:path";

import { initWasm, openWorkbook } from "@betteroffice/xlsx";
import { strFromU8, strToU8, unzipSync, zipSync } from "fflate";
import { beforeAll, describe, expect, it } from "vite-plus/test";

import { parseBox, parseCell, regionFromLocale, SheetBook, type SheetCommand } from "./index.ts";
import { type KeptCommand, placeOf, replay, unsavedAfter } from "./replay.ts";
import { TakenCells } from "./taken.ts";
import { makeWorkbook, numberCell, textCell } from "./testWorkbook.ts";

beforeAll(async () => {
  const entry = NodeModule.createRequire(import.meta.url).resolve("@betteroffice/xlsx");
  await initWasm(
    NodeFS.readFileSync(NodePath.join(NodePath.dirname(entry), "generated/xlsx_wasm_bg.wasm")),
  );
});

const book = (amount: number, limit = "120") =>
  makeWorkbook({
    Data: `<sheetData><row r="1">${textCell("A1", "ID")}${textCell("B1", "Amount")}</row><row r="2">${textCell("A2", "00012")}${numberCell("B2", amount)}</row></sheetData><dataValidations count="1"><dataValidation type="whole" allowBlank="1" showErrorMessage="1" sqref="B2:B100"><formula1>0</formula1><formula2>${limit}</formula2></dataValidation></dataValidations>`,
    Other: `<sheetData><row r="1">${textCell("A1", "x")}</row></sheetData>`,
  });
const open = (bytes: Uint8Array) =>
  new SheetBook(openWorkbook, bytes, { region: regionFromLocale("en-US"), year: 2026 });
const at = (name: string) => parseCell(name) ?? { row: 0, col: 0 };
const enter = (cell: string, text: string): SheetCommand => ({
  kind: "enter",
  sheet: 0,
  at: at(cell),
  text,
});

describe("edits kept from an earlier window", () => {
  it("bring back the same workbook, with its undo steps, after looking at other sheets", () => {
    const commands: SheetCommand[] = [
      enter("A3", "00013"),
      { kind: "size", sheet: 0, axis: "column", index: 0, size: 30 },
      enter("B3", "7"),
      { kind: "undo" },
      { kind: "undo" },
      enter("B3", "9"),
    ];
    const session = open(book(30));
    for (const command of commands) {
      session.run(command);
      session.workbook.setActiveSheet(1);
      session.workbook.setActiveSheet(0);
    }
    const again = open(book(30));
    expect(replay(again, commands)).toMatchObject({ ran: commands, left: [], refused: [] });
    for (const one of [session, again]) {
      expect(one.session.editText(0, at("A3"))).toBe("00013");
      expect(one.session.editText(0, at("B3"))).toBe("9");
    }
    expect(again.save()).toEqual(session.save());
    again.run({ kind: "undo" });
    again.run({ kind: "undo" });
    expect(again.session.editText(0, at("A3"))).toBe("");
    expect(again.edited).toBe(false);
  });

  const recorded = (commands: readonly SheetCommand[], limit = "120") => {
    const session = open(book(30, limit));
    return commands.map((command): KeptCommand => {
      expect(session.run(command)).toMatchObject({ ok: true });
      return "sheet" in command ? { ...command, outcome: session.outcome } : command;
    });
  };
  const undo: SheetCommand = { kind: "undo" };
  const redo: SheetCommand = { kind: "redo" };
  const texts = (session: SheetBook, ...cells: string[]) =>
    cells.map((cell) => session.session.editText(0, at(cell)));

  it("leave out what comes to something else now, with its undo and what was made from it", () => {
    const copy = (from: string, to: string): SheetCommand => {
      const [source, target] = [parseBox(from)!, parseBox(to)!];
      return { kind: "copy", from: { sheet: 0, box: source }, sheet: 0, to: target };
    };
    const commands = recorded([
      enter("A5", "kept"),
      enter("B4", "90"),
      undo,
      redo,
      // Neither goes as far as B4.
      { kind: "paste", sheet: 0, at: at("A3"), rows: [["a", "1"], ["b"]] },
      copy("D8:D9", "B2:B4"),
      copy("B4:B4", "C3:C3"),
      copy("A5:A5", "C4:C4"),
      undo,
      enter("B4", "9"),
      copy("B4:B4", "C5:C5"),
    ]);
    const session = open(book(30, "50"));
    const { ran, left, refused } = replay(session, commands);
    expect(left).toEqual([1, 2, 3, 6]);
    expect(refused.map((one) => one.cell)).toEqual(["B4", "C3"]);
    expect(texts(session, "A5", "B4", "C3", "C4", "C5")).toEqual(["kept", "9", "", "", "9"]);
    // Kept as they are now, they are all carried out.
    expect(replay(open(book(30, "50")), ran)).toEqual({ ran, left: [], refused: [] });
  });

  it("are a step for an undo only if they were one then", () => {
    const [seven] = recorded([enter("B3", "7")]);
    const none: KeptCommand = {
      ...enter("B4", "8"),
      refused: { cell: "B4", reason: "Too much", why: "invalid" },
    };
    const nothing: SheetCommand = { kind: "clear", sheet: 0, box: parseBox("B4:B4")! };
    const wide = { kind: "size", sheet: 0, axis: "column", index: 0 } as const;
    const pressed: KeptCommand = { ...undo, afterEntry: true };
    for (const [commands, text, told] of [
      [[none, undo], "", ["B4"]],
      [[undo, none, redo], "7", ["B4"]],
      // Those that got no answer.
      [[nothing, undo], "", []],
      [[enter("B4", "999"), undo], "", ["B4"]],
      [[wide, undo], "7", []],
      // It ends what could be done again.
      [[undo, wide, redo], "", []],
      // Pressed while B4 was still being typed in.
      [[enter("B4", "999"), pressed], "7", ["B4"]],
      [[none, pressed], "7", ["B4"]],
      [[enter("B4", "9"), pressed], "7", []],
    ] as const) {
      const session = open(book(30));
      const { refused } = replay(session, [seven!, ...commands]);
      expect(refused.map(({ cell }) => cell)).toEqual(told);
      expect(texts(session, "B3", "B4")).toEqual([text, ""]);
    }
    // What was undone before an edit stays undone, also if that edit is left out or was a size without an answer.
    for (const later of [wide, { ...enter("B4", "999"), outcome: "then" }]) {
      const session = open(book(30));
      const { ran } = replay(session, [seven!, undo, later]);
      expect(session.canRedo).toBe(false);
      const again = open(book(30));
      replay(again, ran);
      expect(again.canRedo).toBe(false);
    }
    // The first sheet can be a chart, which has no sizes.
    const chart = () => {
      const parts = unzipSync(makeWorkbook({ Chart: "<sheetData/>", Data: "<sheetData/>" }));
      const swap = (part: string, from: string, to: string) =>
        (parts[part] = strToU8(strFromU8(parts[part] ?? new Uint8Array()).replace(from, to)));
      swap("xl/_rels/workbook.xml.rels", '/worksheet"', '/chartsheet"');
      swap("[Content_Types].xml", "worksheet+xml", "chartsheet+xml");
      const main = "http://schemas.openxmlformats.org/spreadsheetml/2006/main";
      parts["xl/worksheets/sheet1.xml"] = strToU8(`<chartsheet xmlns="${main}"/>`);
      return open(zipSync(parts));
    };
    const second = (cell: string, text: string) => ({ ...enter(cell, text), sheet: 1 });
    const other = { ...second("E1", "90"), outcome: "then" };
    const session = chart();
    const { ran } = replay(session, [second("B1", "8"), second("A1", "7"), undo, other, undo]);
    expect(session.session.editText(1, at("B1"))).toBe("8");
    expect(session.canRedo).toBe(true);
    const again = chart();
    expect(replay(again, ran).left).toEqual([]);
    again.run(redo);
    expect(["A1", "B1", "E1"].map((cell) => again.session.editText(1, at(cell)))).toEqual([
      "",
      "8",
      "",
    ]);
    // So many cells are only known until something is done to them. That was so for the worker, too.
    const many: KeptCommand = {
      kind: "copy",
      sheet: 0,
      from: { sheet: 0, box: parseBox("A1:A20001")! },
      to: parseBox("C1:C1")!,
      pastes: { after: 0, cut: { rows: false, columns: false } },
    };
    const reason = "Copy these cells again";
    expect(replay(open(book(30)), [wide, undo, many]).refused).toMatchObject([{ reason }]);
    // A size does not change them. Pasting so many takes seconds on a busy CI runner.
    const { session: source } = open(book(30));
    const { pastes: _, ...paste } = many;
    const taken = new TakenCells(source, 0, paste.from.box);
    taken.edited(source.run(wide));
    expect(taken.pasted(paste)).toEqual(paste);
    expect(unsavedAfter([seven!, none, undo], 0)).toBe(false);
    expect(unsavedAfter([seven!, nothing, undo], 1)).toBe(true);
  });

  it("are named by the cells they go to", () => {
    const from = { sheet: 0, box: parseBox("A2:B3")! };
    const place = (to: string) => placeOf({ kind: "copy", from, sheet: 0, to: parseBox(to)! });
    expect(["D2:D2", "D2:F4", "D2:E5"].map(place)).toEqual(["D2:E3", "D2:E3", "D2:E5"]);
    // More rows than a function takes arguments.
    const rows = Array.from({ length: 130_000 }, () => ["1"]);
    expect(placeOf({ kind: "paste", sheet: 0, at: at("D2"), rows })).toBe("D2:D130001");
  });

  it("have to be known to be the same when the file has them", () => {
    const { outcome: _, ...edit } = recorded([enter("B3", "90")])[0]!;
    expect(replay(open(book(30)), [edit]).left).toEqual([]);
    expect(replay(open(book(30)), [edit], 1).left).toEqual([0]);
  });
});
