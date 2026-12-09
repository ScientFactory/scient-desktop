import { describe, expect, it } from "vite-plus/test";

import { countWords } from "./documentCounts";

describe("document word counts", () => {
  it("counts words separated by any white space, in any script", () => {
    expect(countWords("")).toBe(0);
    expect(countWords("   \n\t ")).toBe(0);
    expect(countWords("one")).toBe(1);
    expect(countWords("  one   two\nthree\tfour ")).toBe(4);
    expect(countWords("שלום עולם and English")).toBe(4);
    expect(countWords("x = y + 1")).toBe(5);
  });
});
