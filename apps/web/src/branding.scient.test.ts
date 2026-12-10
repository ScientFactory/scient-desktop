import { afterEach, describe, expect, it, vi } from "vite-plus/test";
import {
  resolveServerBackedAppDisplayName,
  resolveServerBackedAppStageLabel,
} from "./branding.logic";

const originalWindow = globalThis.window;

afterEach(() => {
  vi.resetModules();

  if (originalWindow === undefined) {
    Reflect.deleteProperty(globalThis, "window");
    return;
  }

  globalThis.window = originalWindow;
});

describe("branding", () => {
  // regression: 409ff90a14 Nightly release channel (#2012)
  it("uses injected desktop branding when available", async () => {
    Object.defineProperty(globalThis, "window", {
      configurable: true,
      value: {
        desktopBridge: {
          getAppBranding: () => ({
            baseName: "Scient",
            stageLabel: "Nightly",
            displayName: "Scient (Nightly)",
          }),
        },
      },
    });

    const branding = await import("./branding");

    expect(branding.APP_BASE_NAME).toBe("Scient");
    expect(branding.APP_STAGE_LABEL).toBe("Nightly");
    expect(branding.APP_DISPLAY_NAME).toBe("Scient (Nightly)");
  });
});

describe("branding logic", () => {
  it("identifies a Beta server explicitly", () => {
    expect(
      resolveServerBackedAppStageLabel({
        primaryServerVersion: "0.6.23-beta.20261010.1",
        fallbackStageLabel: "Alpha",
      }),
    ).toBe("Beta");
  });

  // regression: 8d61172f8b Cosmetic fix: Sync web title with nightly server branding (#3219)
  it("updates the display name for nightly primary server versions", () => {
    expect(
      resolveServerBackedAppDisplayName({
        baseName: "Scient",
        fallbackDisplayName: "Scient (Alpha)",
        fallbackStageLabel: "Alpha",
        primaryServerVersion: "0.0.28-nightly.20260616.12",
      }),
    ).toBe("Scient (Nightly)");
  });

  // regression: 8d61172f8b Cosmetic fix: Sync web title with nightly server branding (#3219)
  it("keeps the fallback display name for malformed nightly primary server versions", () => {
    expect(
      resolveServerBackedAppDisplayName({
        baseName: "Scient",
        fallbackDisplayName: "Scient (Alpha)",
        fallbackStageLabel: "Alpha",
        primaryServerVersion: "0.0.28-nightly.20260616",
      }),
    ).toBe("Scient (Alpha)");
  });
});
