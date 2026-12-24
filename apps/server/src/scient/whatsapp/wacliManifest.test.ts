import { describe, expect, it } from "@effect/vitest";
import { resolveWacliAsset } from "./wacliManifest.ts";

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
