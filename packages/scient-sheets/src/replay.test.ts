// oxlint-disable effecttsgo/node-builtin-import -- The engine's WASM file is read straight from its package.
import * as NodeFS from "node:fs";
import * as NodeModule from "node:module";
import * as NodePath from "node:path";

import { initWasm, openWorkbook } from "@betteroffice/xlsx";
import { beforeAll, describe, expect, it } from "vite-plus/test";

import { parseBox, parseCell, regionFromLocale, type SheetCommand, SheetSession } from "./index.ts";
import { type KeptCommand, replay } from "./replay.ts";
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
    expect(replay(again, commands)).toMatchObject({ ran: commands, left: [], refused: [] });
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

  const recorded = (commands: readonly SheetCommand[], limit = "120") => {
    const session = open(book(30, limit));
    return commands.map((command): KeptCommand => {
      expect(session.run(command)).toMatchObject({ ok: true });
      return "sheet" in command ? { ...command, outcome: session.outcome } : command;
    });
  };
  const undo: SheetCommand = { kind: "undo" };
  const redo: SheetCommand = { kind: "redo" };
  const texts = (session: SheetSession, ...cells: string[]) =>
    cells.map((cell) => session.editText(0, at(cell)));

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

  it("tell when a saved edit is not the same, or its undo is lost with it", () => {
    const commands = recorded([enter("B3", "90"), enter("A3", "x"), undo, undo, enter("A4", "y")]);
    const { left, refused } = replay(open(book(30, "50")), commands, 2);
    expect(left).toEqual([0, 3]);
    expect(refused.map(({ cell, index }) => [cell, index])).toEqual([
      ["B3", 0],
      ["B3", 2],
    ]);
    // Of an edit without its outcome nobody knows what the file got.
    const { outcome: _, ...first } = commands[0]!;
    expect(replay(open(book(30)), [first], 1).left).toEqual([0]);
  });

  it("carry out a paste of very many rows", () => {
    const rows = Array.from({ length: 130_000 }, () => ["1"]);
    const commands: SheetCommand[] = [{ kind: "paste", sheet: 0, at: at("D1"), rows }];
    expect(replay(open(book(30)), commands).left).toEqual([]);
  });
});
