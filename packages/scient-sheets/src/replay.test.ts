// oxlint-disable effecttsgo/node-builtin-import -- The engine's WASM file is read straight from its package.
import * as NodeFS from "node:fs";
import * as NodeModule from "node:module";
import * as NodePath from "node:path";

import { initWasm, openWorkbook } from "@betteroffice/xlsx";
import { beforeAll, describe, expect, it } from "vite-plus/test";

import { parseBox, parseCell, regionFromLocale, type SheetCommand, SheetSession } from "./index.ts";
import { replay } from "./replay.ts";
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
  new SheetSession(openWorkbook, bytes, { region: regionFromLocale("en-US"), year: 2026 });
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
    expect(replay(again, commands)).toEqual({ ran: commands, left: [], refused: [] });
    for (const one of [session, again]) {
      expect(one.editText(0, at("A3"))).toBe("00013");
      expect(one.editText(0, at("B3"))).toBe("9");
    }
    expect(again.save()).toEqual(session.save());
    again.run({ kind: "undo" });
    again.run({ kind: "undo" });
    expect(again.editText(0, at("A3"))).toBe("");
    expect(again.edited).toBe(false);
  });

  it("leave out what is refused now, with its undo and what was made from it", () => {
    const copy = (from: string, to: string): SheetCommand => {
      const [source, target] = [parseBox(from)!, parseBox(to)!];
      return { kind: "copy", from: { sheet: 0, box: source }, sheet: 0, to: target };
    };
    const undo: SheetCommand = { kind: "undo" };
    const redo: SheetCommand = { kind: "redo" };
    const commands = [
      enter("A3", "kept"),
      enter("B3", "90"),
      undo,
      redo,
      copy("B3:B3", "C3:C3"),
      copy("A3:A3", "C4:C4"),
      undo,
      undo,
      undo,
      enter("B3", "9"),
      copy("B3:B3", "C5:C5"),
    ];
    const before = open(book(30));
    for (const command of commands) expect(before.run(command).ok).toBe(true);
    const session = open(book(30, "50"));
    const { ran, left, refused } = replay(session, commands);
    expect(left).toEqual([1, 2, 3, 4, 7, 8]);
    expect(refused.map((one) => one.cell)).toEqual(["B3", "C3"]);
    const texts = ["A3", "B3", "C3", "C4", "C5"].map((cell) => session.editText(0, at(cell)));
    expect(texts).toEqual(["kept", "9", "", "", "9"]);
    // Kept as they are now, they are all carried out.
    expect(replay(open(book(30, "50")), ran)).toEqual({ ran, left: [], refused: [] });
  });
});
