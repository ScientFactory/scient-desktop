import { describe, expect, it } from "vite-plus/test";

import { resolveReviewedDroidArtifact } from "./droidManifest.ts";

describe("reviewed Droid runtime manifest", () => {
  it("uses Factory's baseline x64 builds and native executable names", () => {
    expect(resolveReviewedDroidArtifact({ platform: "darwin", arch: "x64" })?.url).toContain(
      "/darwin/x64-baseline/droid",
    );
    expect(
      resolveReviewedDroidArtifact({ platform: "linux", arch: "x64", libc: "glibc" })?.url,
    ).toContain("/linux/x64-baseline/droid");
    expect(resolveReviewedDroidArtifact({ platform: "win32", arch: "x64" })?.executablePath).toBe(
      "droid.exe",
    );
  });
});
