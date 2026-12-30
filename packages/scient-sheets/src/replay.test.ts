// oxlint-disable effecttsgo/node-builtin-import -- The engine's WASM file is read straight from its package.
import * as NodeFS from "node:fs";
import * as NodeModule from "node:module";
import * as NodePath from "node:path";

import { initWasm, openWorkbook } from "@betteroffice/xlsx";
import { beforeAll, describe, expect, it } from "vite-plus/test";

import { parseBox, parseCell, regionFromLocale, type SheetCommand, SheetSession } from "./index.ts";
import { type KeptCommand, placeOf, replay, unknownOutcome, unsavedAfter } from "./replay.ts";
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

  it("are no step when they were refused, and are one with an undo when nothing is known of them", () => {
    const [seven] = recorded([enter("B3", "7")]);
    const late = enter("B4", "8");
    const none: KeptCommand = { ...late, refused: { cell: "B4", reason: "Too much" } };
    const lost: KeptCommand = { ...late, outcome: unknownOutcome };
    for (const [commands, text, reason] of [
      [[seven!, none, undo], "", "Too much"],
      [[seven!, undo, none, redo], "7", "Too much"],
      [[seven!, lost, undo], "7", expect.stringContaining("not finished")],
    ] as const) {
      const session = open(book(30));
      const { left, refused } = replay(session, commands);
      expect(refused).toEqual([{ cell: "B4", reason }]);
      expect(left).toContain(commands.findIndex((one) => one === none || one === lost));
      expect(texts(session, "B3", "B4")).toEqual([text, ""]);
      expect(unsavedAfter(commands, 0)).toBe(text === "7");
    }
  });

  it("with no answer are a step only if they come to something", () => {
    const [seven] = recorded([enter("B3", "7")]);
    const nothing: SheetCommand = { kind: "clear", sheet: 0, box: parseBox("B4:B4")! };
    const pressed: KeptCommand = { ...undo, outcome: unknownOutcome };
    for (const [late, step, text] of [
      [nothing, undo, ""],
      [enter("B4", "999"), undo, ""],
      // Pressed while B4 was still being typed in, which was refused.
      [enter("B4", "999"), pressed, "7"],
      [enter("B4", "9"), pressed, "7"],
    ] as const) {
      const session = open(book(30));
      replay(session, [seven!, late, step]);
      expect(texts(session, "B3", "B4")).toEqual([text, ""]);
    }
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
