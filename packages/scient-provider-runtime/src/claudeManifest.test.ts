import { describe, expect, it } from "vite-plus/test";

import { resolveReviewedClaudeArtifact } from "./claudeManifest.ts";

describe("reviewed Claude runtime manifest", () => {
  it("uses the platform executable name expected by each host", () => {
    const macos = resolveReviewedClaudeArtifact({ platform: "darwin", arch: "arm64" });
    const linux = resolveReviewedClaudeArtifact({
      platform: "linux",
      arch: "x64",
      libc: "glibc",
    });
    const windowsX64 = resolveReviewedClaudeArtifact({ platform: "win32", arch: "x64" });
    const windowsArm64 = resolveReviewedClaudeArtifact({ platform: "win32", arch: "arm64" });

    expect(macos?.executablePath).toBe("claude");
    expect(macos?.url).toMatch(/\/darwin-arm64\/claude$/u);
    expect(linux?.executablePath).toBe("claude");
    expect(linux?.url).toMatch(/\/linux-x64\/claude$/u);
    expect(windowsX64?.executablePath).toBe("claude.exe");
    expect(windowsX64?.url).toMatch(/\/win32-x64\/claude\.exe$/u);
    expect(windowsArm64?.executablePath).toBe("claude.exe");
    expect(windowsArm64?.url).toMatch(/\/win32-arm64\/claude\.exe$/u);
  });
});
