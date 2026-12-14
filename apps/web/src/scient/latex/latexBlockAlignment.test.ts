import { describe, expect, it } from "vite-plus/test";
import { latexBlockAlignment } from "./latexBlockAlignment";

describe("an outside change is read as its separate changes", () => {
  it.each([
    ["changes at both ends", ["L", "A", "B", "T"], ["N", "A", "B", "E"], [0, 1, 2, 3]],
    ["a block added between", ["A", "B"], ["A", "X", "B"], [0, 2]],
    ["both neighbours changed in place", ["L", "A", "B", "T"], ["L", "a", "b", "T"], [0, 1, 2, 3]],
    [
      "a run replaced by a longer one",
      ["L", "A", "B", "T"],
      ["L", "x", "y", "z", "T"],
      [0, -1, -1, 4],
    ],
    ["a block removed", ["A", "B", "C"], ["A", "C"], [0, -1, 1]],
  ])("%s", (_case, before, after, expected) => {
    expect(latexBlockAlignment(before, after)).toEqual(expected);
  });
});
