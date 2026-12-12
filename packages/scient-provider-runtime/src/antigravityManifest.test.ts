import { describe, expect, it } from "vite-plus/test";

import { resolveReviewedAntigravityArtifact } from "./antigravityManifest.ts";

describe("reviewed Antigravity runtime manifest", () => {
  it("uses Google's tarball executable name on Unix and agy.exe on Windows", () => {
    expect(
      resolveReviewedAntigravityArtifact({ platform: "darwin", arch: "arm64" })?.executablePath,
    ).toBe("antigravity");
    expect(
      resolveReviewedAntigravityArtifact({ platform: "win32", arch: "x64" })?.executablePath,
    ).toBe("agy.exe");
  });
});
