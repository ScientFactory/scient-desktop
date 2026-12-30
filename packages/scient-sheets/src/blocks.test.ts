import { expect, it } from "vite-plus/test";

import { type Block, blockFormula } from "./blocks.ts";
import { parseBox } from "./refs.ts";

const box = (name: string) => parseBox(name) ?? { top: 0, left: 0, bottom: 0, right: 0 };
/** Cells of the sheet Data that go to a cell there, or on the sheet Out. */
function block(cells: string, target: string): Block {
  const [from, name] = [box(cells), target.replace("Out!", "")];
  const at = box(name);
  const by = { rows: at.top - from.top, columns: at.left - from.left };
  const to = {
    top: at.top,
    left: at.left,
    bottom: from.bottom + by.rows,
    right: from.right + by.columns,
  };
  const sheet = name === target ? 0 : 1;
  return {
    from: { sheet: 0, box: from },
    to: { sheet, box: to },
    by,
    sheets: ["Data", "Out"],
    names: new Set(["local", "p0"]),
  };
}

it.each([
  // What is about the moved cells goes along, and the rest stays.
  ["B2+$B$3+C2", "B2:B3", "D5", "D5+$D$6+C2"],
  ["SUM(B2:B3)+SUM(B3:B2)", "A1:B9", "C1", "SUM(D2:D3)+SUM(D3:D2)"],
  ["B2+Data!B2+Out!B2", "B2", "Out!C4", "Out!C4+Out!C4+Out!B2"],
  // What was in their new place is gone.
  ["D5+SUM(D5:D6)", "B2:B3", "D5", "#REF!+SUM(#REF!)"],
  // An end that is moved takes a range along, but alone not past cells that stay. All as Excel itself did it.
  ["SUM(A1:A5)", "A5", "A8", "SUM(A1:A8)"],
  ["SUM(A2:A5)", "A2", "A1", "SUM(A1:A5)"],
  ["SUM(A1:A5)", "A1", "A3", "SUM(A2:A5)"],
  ["SUM(A1:A5)", "A5", "A3", "SUM(A1:A4)"],
  ["SUM(A2:A5)", "A1:A2", "A3", "SUM(A4:A5)"],
  ["SUM(A1:A5)", "A5", "Out!A1", "SUM(A1:A4)"],
  ["SUM(A1:C1)", "C1:C9", "E1", "SUM(A1:E1)"],
  // Not out at the other side, to another column, from the middle, or a part of its breadth.
  ["SUM(A1:A5)", "A1", "A8", "SUM(A1:A5)"],
  ["SUM(A1:A5)", "A5", "B5", "SUM(A1:A5)"],
  ["SUM(A1:A5)", "A3", "C3", "SUM(A1:A5)"],
  ["SUM(A1:B5)", "A5", "A8", "SUM(A1:B5)"],
  // An end that is overwritten is lost to the range only when that goes on beyond it.
  ["SUM(A1:A5)", "C1", "A5", "SUM(A1:A5)"],
  ["SUM(A1:A5)", "C1:C2", "A5", "SUM(A1:A4)"],
  ["SUM(A2:A5)", "C1:C2", "A1", "SUM(A3:A5)"],
  // Whole columns stay whole.
  ["SUM(A:A)+SUM(1:1)", "A1", "A9", "SUM(A:A)+SUM(1:1)"],
  ["SUM(A:B)", "A:B", "D1", "SUM(D:E)"],
])("%s after %s went to %s", (formula, cells, target, expected) => {
  expect(blockFormula(formula, block(cells, target), { sheet: 0 }).text).toBe(expected);
});

it("a moved formula keeps its cells, also from another sheet", () => {
  const read = (formula: string, target: string) =>
    blockFormula(formula, block("B2:C3", target), { sheet: 0, moves: true }).text;
  expect(read("A1+B2*SUM(C3:C9)", "F6")).toBe("A1+F6*SUM(C3:C9)");
  expect(read("A1+B2+Out!A1+rate", "Out!F6")).toBe("Data!A1+F6+Out!A1+rate");
  expect(() => read("local*2", "Out!F6")).toThrow("name");
  expect(() => read("Doses[[#This Row],[v]]", "F6")).toThrow("tableRow");
  expect(read("Doses[[#This Row],[v]]", "F2")).toBe("Doses[[#This Row],[v]]");
  expect(() => read("2*[[#This Row],[v]]", "F2")).toThrow("tableRow");
  expect(() => read("P0*2", "Out!F6")).toThrow("name");
  expect(() => read("SUM(A1:INDEX(A:A,3))", "Out!F6")).toThrow("range");
  expect(() => read("SUM(A1:C2)", "A1")).toThrow("overlap");
});
