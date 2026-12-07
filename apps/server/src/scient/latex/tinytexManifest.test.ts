import { describe, expect, it } from "@effect/vitest";

import { TINYTEX_ALLOWED_HOSTS, TINYTEX_MANIFEST } from "./tinytexManifest.ts";

describe("tinytexManifest", () => {
  it("pins every supported artifact by digest on an allowed HTTPS host", () => {
    for (const platformArch of ["win32-x64", "darwin-x64", "darwin-arm64", "linux-x64"] as const) {
      const asset = TINYTEX_MANIFEST.assets[platformArch];
      expect(asset).not.toBeNull();
      // Nothing here may be resolved at runtime: an upstream re-tag must not be
      // able to change what this app installs.
      expect(asset?.sha256).toMatch(/^[a-f0-9]{64}$/u);
      expect(asset?.sizeBytes).toBeGreaterThan(0);
      expect(Number.isSafeInteger(asset?.sizeBytes)).toBe(true);

      const url = new URL(asset?.url ?? "");
      expect(url.protocol).toBe("https:");
      expect(TINYTEX_ALLOWED_HOSTS).toContain(url.hostname);
      expect(url.pathname).toContain(TINYTEX_MANIFEST.version);
    }
    expect(TINYTEX_MANIFEST.assets["win32-x64"]?.archive).toBe("seven-zip-sfx");
    expect(TINYTEX_MANIFEST.assets["darwin-x64"]?.archive).toBe("tar-xz");
    expect(TINYTEX_MANIFEST.assets["darwin-arm64"]?.archive).toBe("tar-xz");
    expect(TINYTEX_MANIFEST.assets["linux-x64"]?.archive).toBe("tar-xz");
  });

  it("names the engine by a relative path inside the unpacked tree", () => {
    expect(TINYTEX_MANIFEST.assets["win32-x64"]?.executableRelativePath).toBe(
      "TinyTeX/bin/windows/latexmk.exe",
    );
    expect(TINYTEX_MANIFEST.assets["win32-x64"]?.executableRelativePath.startsWith("/")).toBe(
      false,
    );
    expect(TINYTEX_MANIFEST.assets["win32-x64"]?.executableRelativePath).not.toContain("..");
    expect(TINYTEX_MANIFEST.assets["darwin-x64"]?.executableRelativePath).toBe(
      "TinyTeX/bin/universal-darwin/latexmk",
    );
    expect(TINYTEX_MANIFEST.assets["linux-x64"]?.executableRelativePath).toBe(
      ".TinyTeX/bin/x86_64-linux/latexmk",
    );
  });
});
