// oxlint-disable effecttsgo/node-builtin-import -- The engine's WASM file is read straight from its package.
import * as NodeFS from "node:fs";
import * as NodeModule from "node:module";
import * as NodePath from "node:path";

import { initWasm, openWorkbook } from "@betteroffice/xlsx";
import { beforeAll, expect, it } from "vite-plus/test";

import { regionFromLocale, SheetBook, type SheetCommand } from "./index.ts";
import { makeWorkbook, numberCell } from "./testWorkbook.ts";

beforeAll(async () => {
  const entry = NodeModule.createRequire(import.meta.url).resolve("@betteroffice/xlsx");
  await initWasm(
    NodeFS.readFileSync(NodePath.join(NodePath.dirname(entry), "generated/xlsx_wasm_bg.wasm")),
  );
});

const cells = `<sheetData><row r="1">${numberCell("A1", 1)}</row><row r="2" hidden="1">${numberCell("A2", 2)}</row><row r="3">${numberCell("A3", 3)}</row></sheetData>`;
const rule = `<dataValidations count="1"><dataValidation type="whole" showErrorMessage="1" error="Ask Dr. Levi" sqref="F1"><formula1>1</formula1><formula2>9</formula2></dataValidation></dataValidations>`;
const merges = `<mergeCells count="1"><mergeCell ref="G1:H2"/></mergeCells>`;
const enter = (row: number, col: number, text: string, sheet = 0): SheetCommand => ({
  kind: "enter",
  sheet,
  at: { row, col },
  text,
});

it("says in a closed word what stood in the way, also where the text quotes the file", () => {
  const book = new SheetBook(
    openWorkbook,
    makeWorkbook({
      Plain: cells + merges + rule,
      Guarded: `${cells}<sheetProtection sheet="1"/>`,
    }),
    { region: regionFromLocale("en-US"), year: 2026 },
  );
  const why = (command: SheetCommand) => {
    const result = book.run(command);
    return result.ok ? "done" : result.refused[0]?.why;
  };
  const from = { sheet: 0, box: { top: 0, left: 0, bottom: 2, right: 0 } };
  const past = { top: 1_048_575, left: 0, bottom: 1_048_575, right: 0 };
  expect({
    rule: why(enter(0, 5, "99")),
    locked: why(enter(0, 0, "5", 1)),
    merged: why(enter(1, 7, "5")),
    empty: why(enter(0, 2, "=")),
    broken: why(enter(0, 2, "=SUM(")),
    hidden: why({ kind: "paste", sheet: 0, at: { row: 0, col: 0 }, rows: [["1"], ["2"], ["3"]] }),
    past: why({ kind: "copy", from, sheet: 0, to: past }),
    accepted: why(enter(0, 5, "5")),
  }).toEqual({
    rule: "data-rule",
    locked: "locked",
    merged: "merged-cells",
    empty: "formula",
    broken: "formula",
    hidden: "hidden-cells",
    past: "sheet-edge",
    accepted: "done",
  });
});
