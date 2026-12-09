import { describe, expect, it } from "vite-plus/test";

import { resolveReviewedGrokArtifact } from "./grokManifest.ts";

describe("reviewed Grok runtime manifest", () => {
  it("uses the platform executable name", () => {
    expect(resolveReviewedGrokArtifact({ platform: "darwin", arch: "arm64" })?.executablePath).toBe(
      "grok",
    );
    expect(resolveReviewedGrokArtifact({ platform: "win32", arch: "x64" })?.executablePath).toBe(
      "grok.exe",
    );
  });
});
