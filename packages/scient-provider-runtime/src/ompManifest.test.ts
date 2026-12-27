import { describe, expect, it } from "vite-plus/test";

import { OMP_MINIMUM_VERSION, OMP_SUPPORTED_MAJOR, isSupportedOmpMajor } from "./ompManifest.ts";

describe("Oh My Pi supported major", () => {
  it("accepts only releases inside the supported major", () => {
    expect(OMP_SUPPORTED_MAJOR).toBe(18);
    expect(isSupportedOmpMajor(OMP_MINIMUM_VERSION)).toBe(true);
    expect(isSupportedOmpMajor("v18.3.1")).toBe(true);
    expect(isSupportedOmpMajor("19.0.0")).toBe(false);
    expect(isSupportedOmpMajor("17.9.9")).toBe(false);
    expect(isSupportedOmpMajor("latest")).toBe(false);
  });
});
