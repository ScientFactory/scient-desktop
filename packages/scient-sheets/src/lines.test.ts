import { describe, expect, it } from "vite-plus/test";

import { type Lines, movedFormula } from "./lines.ts";
import { ordered } from "./moveRules.ts";

/** What Microsoft Excel 16.118 made of the same formulas on a sheet called Data. */
const cases: readonly [formula: string, inserted: string, deleted: string][] = [
  ["SUM(A1:A12)", "SUM(A1:A13)", "SUM(A1:A11)"],
  ["A5", "A6", "#REF!"],
  ["SUM(A5:A8)", "SUM(A6:A9)", "SUM(A5:A7)"],
  ["A4+A6", "A4+A7", "A4+A5"],
  ["SUM(A1:A5)", "SUM(A1:A6)", "SUM(A1:A4)"],
  ["SUM(5:6)", "SUM(6:7)", "SUM(5:5)"],
  ["SUM(A:A)", "SUM(A:A)", "SUM(A:A)"],
  ["SUM(Data!A5:'Data'!A8)", "SUM(Data!A6:'Data'!A9)", "SUM(Data!#REF!:'Data'!A7)"],
  ["SUM(A4:INDEX(A:A,8))", "SUM(A4:INDEX(A:A,8))", "SUM(A4:INDEX(A:A,8))"],
  ["SUM($A$5:$A$8)", "SUM($A$6:$A$9)", "SUM($A$5:$A$7)"],
  ["SUM(Data:Last!A5:A8)", "SUM(Data:Last!A5:A8)", "SUM(Data:Last!A5:A8)"],
  ['INDIRECT("A5")', 'INDIRECT("A5")', 'INDIRECT("A5")'],
  ["'My ''x'' y'!A9+Doses[[#This Row],[A5]]", "'My ''x'' y'!A9+Doses[[#This Row],[A5]]", ""],
  ["[1]Data!A9+LOG10(A9)+P0+B9.x", "[1]Data!A9+LOG10(A10)+P0+B9.x", "[1]Data!A9+LOG10(A8)+P0+B9.x"],
  ["SUM(A8:A5)", "SUM(A9:A6)", "SUM(A7:A5)"],
];
const row = (kind: Lines["kind"]): Lines => ({ kind, axis: "row", at: 4, count: 1 });

describe("formulas when rows and columns are added or deleted", () => {
  it.each(cases)("%s", (formula, inserted, deleted) => {
    const move = (kind: Lines["kind"], place = { sheet: "Data", own: true }) =>
      movedFormula(formula, row(kind), place).text;
    expect(move("insert")).toBe(inserted);
    expect(move("remove")).toBe(deleted || inserted);
  });

  it("on another sheet only what names this one", () => {
    const move = movedFormula("A9+data!A9", row("insert"), { sheet: "Data", own: false });
    expect(move.text).toBe("A9+data!A10");
  });

  it("columns", () => {
    const change: Lines = { kind: "remove", axis: "column", at: 1, count: 2 };
    const place = { sheet: "Data", own: true };
    expect(movedFormula("SUM(A1:C1)+$D$2+B7+SUM(B:D)+SUM(5:6)", change, place).text).toBe(
      "SUM(A1:A1)+$B$2+#REF!+SUM(B:B)+SUM(5:6)",
    );
  });

  it("names keep what has no $", () => {
    const place = { sheet: "Data", own: false, defined: true };
    const text = "SUM(Data!$A$5:$A$8)*Data!A5+Data!A$5+Data!$A$5:$A8+Data!$5:$6";
    expect(movedFormula(text, row("insert"), place).text).toBe(
      "SUM(Data!$A$6:$A$9)*Data!A5+Data!A$6+Data!$A$6:$A8+Data!$6:$7",
    );
  });

  it("tells which results can be others", () => {
    const place = { sheet: "Data", own: true };
    const of = (formula: string) => {
      const { other, names } = movedFormula(formula, row("insert"), place);
      return other ? "other" : names ? "names" : "same";
    };
    expect(["A9*2", "SUM(A5:A8)", "SUM(B1:B3)", 'IF(A9="x5",TRUE)'].map(of)).toEqual(
      Array(4).fill("same"),
    );
    expect(
      ["SUM(A1:A8)", "ROW(A9)", "SUM(A:A)", 'INDIRECT("A9")', "SUM(A1:(Data!A8))"].map(of),
    ).toEqual(Array(5).fill("other"));
    expect(
      ["rate*A9", "SUM(Doses[v])", 'SUMIF(A5:A9,">1",B5)', "SUM(Data:Last!A1)", "SUM(P0)"].map(of),
    ).toEqual(Array(5).fill("names"));
  });

  it("counts rules again from the first when one became several", () => {
    const rules = (...all: string[]) =>
      all.map((one) => `<cfRule type="top10" priority="${one}"/>`).join("");
    expect(ordered(rules("7.1", "2147483647", "7", "3"))).toBe(rules("3", "4", "2", "1"));
    expect(ordered(rules("7", "3"))).toBe(rules("7", "3"));
  });
});
