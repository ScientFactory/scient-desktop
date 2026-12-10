import { describe, expect, it } from "vite-plus/test";

import { tiffAxisSteps } from "./tiffPreviewText";

describe("tiffAxisSteps", () => {
  it("steps each named axis by its own stride, in C, Z, T order", () => {
    const axes = [
      { name: "Z", size: 5 },
      { name: "C", size: 2 },
      { name: "T", size: 1 },
    ] as const;
    // Plane 7 is z=2, c=1 when Z is fastest.
    expect(tiffAxisSteps(7, axes)).toEqual([
      { name: "C", index: 1, size: 2, stride: 5 },
      { name: "Z", index: 2, size: 5, stride: 1 },
    ]);
  });
});
