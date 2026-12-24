// oxlint-disable effecttsgo/node-builtin-import -- The engine's WASM file is read straight from its package.
import * as NodeFS from "node:fs";
import * as NodeModule from "node:module";
import * as NodePath from "node:path";

import { initWasm, openWorkbook } from "@betteroffice/xlsx";
import { beforeAll, describe, expect, it } from "vite-plus/test";

import { parseCell, regionFromLocale, type SheetCommand, SheetSession } from "./index.ts";
import { clashes, replay, standing } from "./replay.ts";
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
    expect(replay(again, commands)).toEqual({ ran: commands, refused: [] });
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

  it("go onto a changed file, and tell which cells both changed", () => {
    const commands = [enter("B2", "50"), enter("B3", "60"), enter("A3", "00013")];
    const now = open(book(31));
    const touched = clashes(commands, { old: open(book(30)), scratch: open(book(30)), now });
    expect(touched).toEqual(["Data!B2"]);
    const { ran, refused } = replay(now, commands);
    expect([ran.length, refused.length]).toEqual([3, 0]);
    expect(now.editText(0, at("B2"))).toBe("50");
  });

  it("leave out what the changed file no longer allows", () => {
    const now = open(book(30, "55"));
    const { ran, refused } = replay(now, [enter("B2", "50"), enter("B3", "60")]);
    expect(ran).toHaveLength(1);
    expect(refused.map((one) => one.cell)).toEqual(["B3"]);
  });

  it("count only as far as they were not undone", () => {
    const [a, b, c] = [enter("A3", "1"), enter("A4", "2"), enter("A5", "3")] as const;
    expect(standing([a, b, { kind: "undo" }, c])).toEqual([a, c]);
    expect(standing([a, b, { kind: "undo" }, { kind: "redo" }])).toEqual([a, b]);
    expect(standing([{ kind: "undo" }, a])).toEqual([a]);
  });
});
