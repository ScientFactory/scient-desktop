import { describe, expect, it } from "vite-plus/test";

import { OMP_MINIMUM_VERSION, OMP_SUPPORTED_MAJOR, isSupportedOmpMajor } from "./ompManifest.ts";

describe("Oh My Pi supported major", () => {
  it("accepts only releases in the qualified majors", () => {
    expect(OMP_SUPPORTED_MAJOR).toBe(19);
    expect(isSupportedOmpMajor(OMP_MINIMUM_VERSION)).toBe(true);
    expect(isSupportedOmpMajor("v18.3.1")).toBe(true);
    expect(isSupportedOmpMajor("19.0.0")).toBe(true);
    expect(isSupportedOmpMajor("v19.8.16")).toBe(true);
    expect(isSupportedOmpMajor("20.0.0-beta.1")).toBe(false);
    expect(isSupportedOmpMajor("17.9.9")).toBe(false);
    expect(isSupportedOmpMajor("latest")).toBe(false);
  });
});
