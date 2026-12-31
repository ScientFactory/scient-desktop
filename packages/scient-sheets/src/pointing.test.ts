import { describe, expect, it } from "vite-plus/test";

import { referenceSpot, referenceTo } from "./pointing.ts";
import { lastCol, lastRow } from "./refs.ts";

/** `|` is the cursor, or both ends of what is selected. */
const takes = (text: string) => {
  const [before = "", ...more] = text.split("|");
  const start = before.length;
  const end = more.length > 1 ? start + (more[0]?.length ?? 0) : start;
  return referenceSpot(text.replaceAll("|", ""), { start, end }) !== undefined;
};

describe("pointing at cells for a formula", () => {
  it("is possible where a reference can stand", () => {
    for (const text of [
      "=|",
      "=SUM(|",
      "=SUM(A1, |)",
      "=A1+|",
      "=A1*|A2|",
      "=IF(A1>|,1,2)",
      "=A1:|",
    ])
      expect(takes(text), text).toBe(true);
    for (const text of ['="a"&|', "='My sheet'!A1+|", "=A1&|&B1", "=SUM(A1;|)"])
      expect(takes(text), text).toBe(true);
  });

  it("is not possible anywhere else", () => {
    for (const text of [
      "|",
      "12|",
      "a+|",
      "=A1|",
      "=SUM|",
      "=12|",
      "=SUM(A1)|",
      '="a+|',
      "='My +|",
    ])
      expect(takes(text), text).toBe(false);
    for (const text of ["=|A1", "=SUM(|B2)", "|=A1", '="it"|', "=+|SUM(A1)"])
      expect(takes(text), text).toBe(false);
  });

  it("names the cells as a formula does", () => {
    const box = { top: 1, left: 1, bottom: 3, right: 2 };
    expect(referenceTo(box)).toBe("B2:C4");
    expect(referenceTo({ ...box, top: 0, bottom: lastRow })).toBe("B:C");
    expect(referenceTo({ ...box, left: 0, right: lastCol })).toBe("2:4");
    expect(referenceTo(box, "Doses")).toBe("Doses!B2:C4");
    for (const [sheet, name] of [
      ["Q1", "'Q1'"],
      ["R2C2", "'R2C2'"],
      ["2026", "'2026'"],
      ["Mia's mice", "'Mia''s mice'"],
      ["נתונים", "'נתונים'"],
    ] as const)
      expect(referenceTo(box, sheet)).toBe(`${name}!B2:C4`);
  });
});
