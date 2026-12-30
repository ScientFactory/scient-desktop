import * as NodeEvents from "node:events";
import { describe, expect, it, vi } from "vite-plus/test";

import { MacUpdatePreparation } from "./MacUpdatePreparation.ts";

function makeFakeNative() {
  const emitter = new NodeEvents.EventEmitter();
  return Object.assign(emitter, {
    checkForUpdates: vi.fn(),
    quitAndInstall: vi.fn(),
  });
}

const VALID_URL_1 = `http://127.0.0.1:45123/${"a".repeat(128)}.zip`;
const VALID_URL_2 = `http://127.0.0.1:45123/${"b".repeat(128)}.zip`;

describe("MacUpdatePreparation reversible staging vs consent authorization", () => {
  it("never arms quit install, pins version, or blocks supersession during reversible staging", () => {
    const native = makeFakeNative();
    const fastActivator = {
      canActivate: vi.fn(async () => true),
      activate: vi.fn(() => true),
    };
    const prep = new MacUpdatePreparation(native, fastActivator);

    prep.recordDownloaded({ version: "0.6.25", nativeUpdateUrl: VALID_URL_1 });
    expect(
      prep.recordStaged({
        version: "0.6.25",
        stagedAppPath: "/tmp/stage/0.6.25/Scient.app",
        zipPath: "/tmp/cache/0.6.25.zip",
        verifiedAtMs: 1_700_000_000_000,
      }),
    ).toBe(true);

    // Reversible staging must NOT arm Squirrel, must NOT set authorizedVersion/readyVersion!
    expect(prep.stagedVersion).toBe("0.6.25");
    expect(prep.authorizedVersion).toBeNull();
    expect(prep.readyVersion).toBeNull();
    expect(native.checkForUpdates).not.toHaveBeenCalled();

    // Supersession before consent MUST succeed without throwing!
    expect(() => prep.assertCanDownload()).not.toThrow();
    expect(prep.stagedVersion).toBeNull();

    // Downloading newer version cleanly supersedes older reversible stage.
    prep.recordDownloaded({ version: "0.6.26", nativeUpdateUrl: VALID_URL_2 });
    expect(
      prep.recordStaged({
        version: "0.6.26",
        stagedAppPath: "/tmp/stage/0.6.26/Scient.app",
        zipPath: "/tmp/cache/0.6.26.zip",
        verifiedAtMs: 1_700_000_001_000,
      }),
    ).toBe(true);
    expect(prep.stagedVersion).toBe("0.6.26");
    expect(prep.authorizedVersion).toBeNull();
  });

  it("uses fast helper activation on consent when staged & writable, bypassing Squirrel delay", async () => {
    const native = makeFakeNative();
    const fastActivator = {
      canActivate: vi.fn(async () => true),
      activate: vi.fn(() => true),
    };
    const prep = new MacUpdatePreparation(native, fastActivator);

    prep.recordDownloaded({ version: "0.6.25", nativeUpdateUrl: VALID_URL_1 });
    prep.recordStaged({
      version: "0.6.25",
      stagedAppPath: "/tmp/stage/0.6.25/Scient.app",
      zipPath: "/tmp/cache/0.6.25.zip",
      verifiedAtMs: 1_700_000_000_000,
    });

    await prep.prepare("0.6.25");
    expect(fastActivator.canActivate).toHaveBeenCalledTimes(1);
    expect(native.checkForUpdates).not.toHaveBeenCalled();
    expect(prep.authorizedVersion).toBe("0.6.25");
    expect(prep.readyVersion).toBe("0.6.25");

    // Once consented, downloading another release is blocked until completion/restart.
    expect(() => prep.assertCanDownload()).toThrow();

    prep.quitAndInstall("0.6.25", true);
    expect(fastActivator.activate).toHaveBeenCalledWith(
      expect.objectContaining({ version: "0.6.25" }),
      true,
    );
    expect(native.quitAndInstall).not.toHaveBeenCalled();
  });

  it("falls back cleanly to consented Squirrel preparation when target bundle is not fast-writable", async () => {
    const native = makeFakeNative();
    const fastActivator = {
      canActivate: vi.fn(async () => false),
      activate: vi.fn(() => true),
    };
    const prep = new MacUpdatePreparation(native, fastActivator);

    prep.recordDownloaded({ version: "0.6.25", nativeUpdateUrl: VALID_URL_1 });
    prep.recordStaged({
      version: "0.6.25",
      stagedAppPath: "/tmp/stage/0.6.25/Scient.app",
      zipPath: "/tmp/cache/0.6.25.zip",
      verifiedAtMs: 1_700_000_000_000,
    });

    const pending = prep.prepare("0.6.25");
    await Promise.resolve();
    expect(fastActivator.canActivate).toHaveBeenCalledTimes(1);
    expect(native.checkForUpdates).toHaveBeenCalledTimes(1);

    native.emit(
      "update-downloaded",
      {},
      "",
      "0.6.25",
      // oxlint-disable-next-line effecttsgo/global-date -- Electron's native update-downloaded event passes a JS Date.
      new Date(1_700_000_000_000),
      VALID_URL_1,
    );
    await pending;
    expect(prep.readyVersion).toBe("0.6.25");

    prep.quitAndInstall("0.6.25", true);
    expect(native.quitAndInstall).toHaveBeenCalledTimes(1);
    expect(fastActivator.activate).not.toHaveBeenCalled();
  });
});
