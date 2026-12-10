import { describe, expect, it } from "vite-plus/test";

import { resolveScientRichFenceKind } from "./ScientRichFence";

describe("resolveScientRichFenceKind", () => {
  it("does not capture ordinary code fences or low-level Vega", () => {
    expect(resolveScientRichFenceKind("json")).toBeNull();
    expect(resolveScientRichFenceKind("vega")).toBeNull();
    expect(resolveScientRichFenceKind("plotly-v3")).toBeNull();
    expect(resolveScientRichFenceKind("typescript")).toBeNull();
  });
});
