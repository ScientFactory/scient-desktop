import { describe, expect, it } from "vite-plus/test";

import { isReferenceFileName } from "./referenceFileSummary";

describe("reference file names", () => {
  it.each([
    ["refs.BIB", true],
    // regression: a dropped RIS or BibTeX .txt went through PDF intake
    ["pubmed-export.txt", true],
    ["paper.pdf", false],
  ])("recognises %s as a reference file: %s", (name, expected) => {
    expect(isReferenceFileName(name)).toBe(expected);
  });
});
