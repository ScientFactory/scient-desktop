import { describe, expect, it } from "vite-plus/test";

import { resolveReviewedCursorArtifact } from "./cursorManifest.ts";

describe("Cursor managed-runtime manifest", () => {
  it("uses the official Windows launcher with a directly executable smoke test", () => {
    const artifact = resolveReviewedCursorArtifact({ platform: "win32", arch: "x64" });

    expect(artifact).toMatchObject({
      archiveFormat: "zip",
      executablePath: "dist-package/cursor-agent.cmd",
      smokeExecutablePath: "dist-package/node.exe",
      smokeWorkingDirectory: "dist-package",
      smokeArgs: ["index.js", "--disable-auto-update", "--version"],
    });
  });
});
