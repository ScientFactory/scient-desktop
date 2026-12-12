import { describe, expect, it } from "@effect/vitest";

import { artifactUrlRejection } from "../latex/LatexManagedToolchain.ts";
import {
  WACLI_ALLOWED_HOSTS,
  WACLI_MANIFEST,
  WACLI_PLATFORM_ARCHES,
  resolveWacliAsset,
} from "./wacliManifest.ts";

describe("WACLI_MANIFEST", () => {
  it("pins wacli 0.26.1 from the official release over HTTPS, by size and digest", () => {
    for (const platformArch of WACLI_PLATFORM_ARCHES) {
      const asset = WACLI_MANIFEST.assets[platformArch];
      if (asset === null) continue;
      expect(asset.url).toBe(
        `https://github.com/openclaw/wacli/releases/download/v0.26.1/${asset.fileName}`,
      );
      expect(artifactUrlRejection(asset.url, WACLI_ALLOWED_HOSTS)).toBeNull();
      expect(asset.sha256).toMatch(/^[0-9a-f]{64}$/u);
      expect(asset.sizeBytes).toBeGreaterThan(5_000_000);
      expect(asset.executableRelativePath).toBe(
        platformArch.startsWith("win32") ? "wacli.exe" : "wacli",
      );
      expect(asset.archive).toBe(platformArch.startsWith("win32") ? "zip" : "tar-gz");
    }
    expect(WACLI_MANIFEST.assets["win32-arm64"]).toBeNull();
  });
});

describe("resolveWacliAsset", () => {
  it("never hands one architecture another's binary", () => {
    const lookup = resolveWacliAsset("darwin", "x64");
    expect(lookup.supported && lookup.asset.fileName).toBe("wacli_0.26.1_darwin_amd64.tar.gz");
    expect(resolveWacliAsset("win32", "arm64")).toEqual({
      supported: false,
      message: "WhatsApp linking is not available on Windows Arm64 yet.",
    });
    expect(resolveWacliAsset("freebsd", "x64")).toEqual({
      supported: false,
      message: "WhatsApp linking is not available on freebsd x64 yet.",
    });
  });
});
