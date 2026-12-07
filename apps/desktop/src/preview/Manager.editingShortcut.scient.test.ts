import { describe, expect, it } from "vite-plus/test";
import type * as Electron from "electron";

import * as PreviewManager from "./Manager.ts";

describe("isPreviewEditingShortcut", () => {
  const input = (platform: NodeJS.Platform, key: string, overrides: Partial<Electron.Input> = {}) =>
    ({
      type: "keyDown",
      key,
      code: /^[a-z]$/i.test(key) ? `Key${key.toUpperCase()}` : "",
      meta: platform === "darwin",
      control: platform !== "darwin",
      shift: false,
      alt: false,
      ...overrides,
    }) as Electron.Input;

  // regression: e0e0bcb115 fix(desktop): preserve browser editing shortcuts (#10621)
  it.each(["darwin", "linux", "win32"] as const)(
    "allows native editing chords on %s without allowing host shortcuts",
    (platform) => {
      for (const key of ["a", "c", "v", "x", "z", "V"]) {
        expect(PreviewManager.isPreviewEditingShortcut(input(platform, key), platform)).toBe(true);
      }
      const redo =
        platform === "win32" ? input(platform, "y") : input(platform, "z", { shift: true });
      expect(PreviewManager.isPreviewEditingShortcut(redo, platform)).toBe(true);
      expect(
        PreviewManager.isPreviewEditingShortcut(input(platform, "v", { shift: true }), platform),
      ).toBe(true);
      if (platform === "darwin") {
        expect(
          PreviewManager.isPreviewEditingShortcut(
            input(platform, "v", { shift: true, alt: true }),
            platform,
          ),
        ).toBe(true);
      }

      for (const key of ["k", ",", "w", "j", "q", "+", "=", "-", "0", "r", "F12"]) {
        expect(PreviewManager.isPreviewEditingShortcut(input(platform, key), platform)).toBe(false);
      }
      for (const modifiers of [
        { meta: false, control: false },
        { meta: true, control: true },
        { meta: platform !== "darwin", control: platform === "darwin" },
        { alt: true },
        ...(platform === "darwin" ? [] : [{ shift: true, alt: true }]),
      ]) {
        expect(
          PreviewManager.isPreviewEditingShortcut(input(platform, "v", modifiers), platform),
        ).toBe(false);
      }
      expect(
        PreviewManager.isPreviewEditingShortcut(input(platform, "a", { shift: true }), platform),
      ).toBe(false);
    },
  );

  it.each(["darwin", "linux", "win32"] as const)(
    "recognizes editing chords from their physical key on a non-Latin layout on %s",
    (platform) => {
      for (const [key, code] of [
        ["ש", "KeyA"],
        ["ב", "KeyC"],
        ["ה", "KeyV"],
        ["ס", "KeyX"],
        ["ז", "KeyZ"],
      ] as const) {
        expect(
          PreviewManager.isPreviewEditingShortcut(input(platform, key, { code }), platform),
        ).toBe(true);
      }
      expect(
        PreviewManager.isPreviewEditingShortcut(input(platform, "ה", { code: "KeyK" }), platform),
      ).toBe(false);
    },
  );
});
