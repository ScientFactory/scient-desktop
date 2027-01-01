// SCIENT-OWNED: tests for cross-OS reversible background update preparation & fast activation hooks.
// oxlint-disable effecttsgo/node-builtin-import -- Unit test exercises Windows staging filesystem helpers.
import * as NodeEvents from "node:events";
import * as NodeFSP from "node:fs/promises";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import { afterEach, describe, expect, it } from "vite-plus/test";

import {
  MacUpdatePreparation,
  type StagedMacRelease,
} from "../../electron/MacUpdatePreparation.ts";
import {
  confirmWindowsReleaseHealthAndPrune,
  readWindowsReleasePointer,
  writeWindowsReleasePointerAtomic,
} from "./WindowsUpdateStaging.ts";
import { evaluatePreparationThrottle } from "./throttle.ts";

class FakeNativeUpdater extends NodeEvents.EventEmitter {
  checkCount = 0;
  quitAndInstallCount = 0;
  checkForUpdates(): void {
    this.checkCount += 1;
  }
  quitAndInstall(): void {
    this.quitAndInstallCount += 1;
  }
}

const VALID_URL = `http://127.0.0.1:43210/${"a".repeat(128)}.zip`;

describe("BackgroundUpdatePreparation & fast-activation lifecycle", () => {
  const dirs: string[] = [];

  afterEach(async () => {
    for (const dir of dirs.splice(0)) {
      await NodeFSP.rm(dir, { recursive: true, force: true });
    }
  });

  it("disarms macOS fast authorization on postpone without arming Squirrel or blocking supersession", async () => {
    const native = new FakeNativeUpdater();
    const activated: Array<{ version: string; relaunch: boolean }> = [];
    const prep = new MacUpdatePreparation(native, {
      canActivate: async () => true,
      activate: (staged, relaunch) => {
        activated.push({ version: staged.version, relaunch });
        return true;
      },
    });

    prep.recordDownloaded({ version: "2.0.0", nativeUpdateUrl: VALID_URL });
    const staged: StagedMacRelease = {
      version: "2.0.0",
      stagedAppPath: "/tmp/staged/Scient.app",
      zipPath: "/tmp/2.0.0.zip",
      verifiedAtMs: 1_700_000_000_000,
    };
    expect(prep.recordStaged(staged)).toBe(true);
    expect(prep.authorizedVersion).toBeNull();
    expect(prep.stagedVersion).toBe("2.0.0");

    // Consent authorizes fast activation without invoking Squirrel.
    await prep.prepare("2.0.0");
    expect(native.checkCount).toBe(0);
    expect(prep.authorizedVersion).toBe("2.0.0");
    expect(prep.readyVersion).toBe("2.0.0");

    // An automatic/background install aborts before commitment (user returned during save):
    // clearFastAuthorization disarms quit-install while preserving the reversible stage!
    prep.clearFastAuthorization();
    expect(prep.authorizedVersion).toBeNull();
    expect(prep.readyVersion).toBeNull();
    expect(prep.stagedVersion).toBe("2.0.0");

    // Because nothing was armed, a newer release can still supersede cleanly.
    expect(() => prep.assertCanDownload()).not.toThrow();
    expect(prep.stagedVersion).toBeNull();
    expect(activated).toHaveLength(0);
  });

  it("respects relaunch=false on macOS fast activation for silent Quit installs", async () => {
    const native = new FakeNativeUpdater();
    const activated: Array<{ version: string; relaunch: boolean }> = [];
    const prep = new MacUpdatePreparation(native, {
      canActivate: async () => true,
      activate: (staged, relaunch) => {
        activated.push({ version: staged.version, relaunch });
        return true;
      },
    });

    prep.recordDownloaded({ version: "2.1.0", nativeUpdateUrl: VALID_URL });
    prep.recordStaged({
      version: "2.1.0",
      stagedAppPath: "/tmp/staged/Scient.app",
      zipPath: "/tmp/2.1.0.zip",
      verifiedAtMs: 1_700_000_000_000,
    });
    await prep.prepare("2.1.0");
    prep.quitAndInstall("2.1.0", false);

    expect(activated).toEqual([{ version: "2.1.0", relaunch: false }]);
    expect(native.quitAndInstallCount).toBe(0);
  });

  it("throttles background preparation under low disk, active Compute, battery, thermal, and CPU/RAM pressure", () => {
    const base = {
      onBatteryPower: false,
      thermalState: "nominal" as const,
      cpuLoadRatio: 0.25,
      freeMemoryBytes: 8 * 1024 ** 3,
      totalMemoryBytes: 16 * 1024 ** 3,
      freeDiskBytes: 20 * 1024 ** 3,
      estimatedPayloadBytes: 500 * 1024 ** 2,
      activeComputeCount: 0,
    };
    expect(evaluatePreparationThrottle(base).allowed).toBe(true);
    expect(evaluatePreparationThrottle({ ...base, freeDiskBytes: 1024 ** 3 })).toMatchObject({
      allowed: false,
      reason: "low-disk",
    });
    expect(evaluatePreparationThrottle({ ...base, activeComputeCount: 1 })).toMatchObject({
      allowed: false,
      reason: "active-compute",
    });
    expect(evaluatePreparationThrottle({ ...base, onBatteryPower: true })).toMatchObject({
      allowed: false,
      reason: "battery",
    });
    expect(evaluatePreparationThrottle({ ...base, thermalState: "serious" })).toMatchObject({
      allowed: false,
      reason: "thermal-pressure",
    });
    expect(evaluatePreparationThrottle({ ...base, cpuLoadRatio: 0.92 })).toMatchObject({
      allowed: false,
      reason: "cpu-pressure",
    });
    expect(
      evaluatePreparationThrottle({ ...base, freeMemoryBytes: 256 * 1024 ** 2 }),
    ).toMatchObject({
      allowed: false,
      reason: "memory-pressure",
    });
  });

  it("confirms Windows release health and prunes obsolete versions while retaining running and previous", async () => {
    const installDir = await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "scient-win-prune-"));
    dirs.push(installDir);
    await NodeFSP.mkdir(NodePath.join(installDir, "app-1.0.0"), { recursive: true });
    await NodeFSP.mkdir(NodePath.join(installDir, "app-1.1.0"), { recursive: true });
    await NodeFSP.mkdir(NodePath.join(installDir, "app-1.2.0"), { recursive: true });
    await NodeFSP.writeFile(NodePath.join(installDir, "app-1.0.0", "stage-receipt.json"), "{}");
    await NodeFSP.mkdir(NodePath.join(installDir, "app-notes"));
    const staging = NodePath.join(installDir, "releases", "staging");
    await NodeFSP.mkdir(NodePath.join(staging, "stale-1.1.5"), { recursive: true });

    await writeWindowsReleasePointerAtomic(installDir, {
      schemaVersion: 1,
      activeVersion: "1.2.0",
      previousVersion: "1.1.0",
      pendingHealthVersion: "1.2.0",
      activatedAt: 1_700_000_000_000,
      launcherVersion: 1,
    });

    await confirmWindowsReleaseHealthAndPrune({
      installDir,
      runningVersion: "1.2.0",
    });

    const pointer = readWindowsReleasePointer(installDir);
    expect(pointer?.pendingHealthVersion).toBeUndefined();
    expect(pointer?.activeVersion).toBe("1.2.0");

    const remaining = (await NodeFSP.readdir(installDir))
      .filter((name) => name.startsWith("app-"))
      .sort();
    expect(remaining).toEqual(["app-1.1.0", "app-1.2.0", "app-notes"]);
    await expect(NodeFSP.stat(staging)).rejects.toMatchObject({ code: "ENOENT" });
  });
});
