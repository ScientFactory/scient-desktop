import { expect, it } from "vite-plus/test";
import { pastePlainCellRange } from "./latexPastedTables";

it("pastes a whole plain rectangle or leaves every original cell alone", () => {
  const rows = [
    ["alpha", "beta"],
    ["gamma", "delta"],
  ];
  const paste = (text: string) => pastePlainCellRange(rows, 0, 1, 0, 1, text, () => true);
  expect(paste("a\tb\r\nc\td\r\n")).toEqual([
    ["a", "b"],
    ["c", "d"],
  ]);
  expect(paste("a\tb\nc")).toBeNull();
  expect(paste('a\tb\nc\t"d')).toBeNull();
  expect(pastePlainCellRange(rows, 0, 1, 0, 1, "a\tb\nc\td", (r, c) => r + c < 2)).toBeNull();
  for (const cell of ["$a$", "\\textbf{gamma}", "gamma% note"]) {
    expect(pastePlainCellRange([["alpha", cell]], 0, 0, 0, 1, "a\tb", () => true)).toBeNull();
  }
  expect(rows).toEqual([
    ["alpha", "beta"],
    ["gamma", "delta"],
  ]);
});
