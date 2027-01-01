// oxlint-disable effecttsgo/node-builtin-import -- Unit test exercises Windows versioned-release filesystem helpers.
import * as NodeFSP from "node:fs/promises";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import { describe, expect, it } from "vite-plus/test";

import {
  canRollbackAcrossMigrations,
  confirmWindowsReleaseHealthAndPrune,
  readDatabaseMigrationGuard,
  readWindowsReleasePointer,
  recordDatabaseMigrationGuard,
  resolveWindowsVersionedInstallDir,
  stageWindowsUpdateReversibly,
  writeWindowsReleasePointerAtomic,
} from "./WindowsUpdateStaging.ts";

describe("WindowsUpdateStaging", () => {
  it("stages reversibly without modifying current.json, verifies signatures, confirms health, and prunes obsolete data", async () => {
    const installDir = await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "scient-win-stage-"));
    try {
      const releasesRoot = installDir;
      await NodeFSP.mkdir(NodePath.join(releasesRoot, "app-0.6.23", "resources"), {
        recursive: true,
      });
      await NodeFSP.writeFile(
        NodePath.join(releasesRoot, "app-0.6.23", ".scient-activated"),
        "0.6.23",
      );
      await NodeFSP.mkdir(NodePath.join(releasesRoot, "app-0.6.24", "resources"), {
        recursive: true,
      });
      await NodeFSP.writeFile(NodePath.join(releasesRoot, "app-0.6.24", "Scient.exe"), "old");
      await NodeFSP.writeFile(
        NodePath.join(releasesRoot, "app-0.6.24", "resources", "app.asar"),
        "asar",
      );
      await writeWindowsReleasePointerAtomic(installDir, {
        schemaVersion: 1,
        activeVersion: "0.6.24",
        previousVersion: "0.6.23",
        activatedAt: 1000,
        launcherVersion: 1,
      });

      expect(
        resolveWindowsVersionedInstallDir({
          execPath: NodePath.join(releasesRoot, "app-0.6.24", "Scient.exe"),
        }),
      ).toBe(installDir);

      const fakeInstaller = NodePath.join(installDir, "Scient-Setup-0.6.25.exe");
      await NodeFSP.writeFile(fakeInstaller, "fake-nsis");

      // 1) Reject untrusted signature before unpacking.
      const rejected = await stageWindowsUpdateReversibly({
        installDir,
        version: "0.6.25",
        installerPath: fakeInstaller,
        sevenZipPath: "7z",
        pinnedPublisherName: "ScientFactory Ltd",
        verifyFile: async () => ({ ok: false, signed: false, error: "Untrusted signer" }),
      });
      expect(rejected.ok).toBe(false);

      // 2) Valid background unpack + verification stages app-0.6.25 without changing current.json.
      const staged = await stageWindowsUpdateReversibly({
        installDir,
        version: "0.6.25",
        installerPath: fakeInstaller,
        sevenZipPath: "7z",
        pinnedPublisherName: "ScientFactory Ltd",
        verifyFile: async () => ({ ok: true, signed: true }),
        extractArchive: async (_archive, dest) => {
          await NodeFSP.mkdir(NodePath.join(dest, "resources"), { recursive: true });
          await NodeFSP.writeFile(NodePath.join(dest, "Scient.exe"), "new-exe");
          await NodeFSP.writeFile(NodePath.join(dest, "resources", "app.asar"), "new-asar");
          await NodeFSP.writeFile(
            NodePath.join(dest, "resources", "app-update.yml"),
            "provider: github\n",
          );
        },
      });
      expect(staged.ok).toBe(true);
      // current.json STILL points to 0.6.24 (reversible!).
      expect(readWindowsReleasePointer(installDir)?.activeVersion).toBe("0.6.24");

      // 3) Simulate fast activation -> health confirmation -> obsolete pruning (keeps 0.6.25 & 0.6.24, prunes 0.6.23 & staging).
      await writeWindowsReleasePointerAtomic(installDir, {
        schemaVersion: 1,
        activeVersion: "0.6.25",
        previousVersion: "0.6.24",
        pendingHealthVersion: "0.6.25",
        activatedAt: 2000,
        launcherVersion: 1,
      });
      const result = await confirmWindowsReleaseHealthAndPrune({
        installDir,
        runningVersion: "0.6.25",
      });
      expect(result.confirmed).toBe(true);
      expect(result.pruned).toContain("app-0.6.23");
      expect(readWindowsReleasePointer(installDir)?.pendingHealthVersion).toBeUndefined();
    } finally {
      await NodeFSP.rm(installDir, { recursive: true, force: true });
    }
  });

  it("blocks rollback across incompatible database migrations", async () => {
    const stateDir = await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "scient-mig-guard-"));
    try {
      await recordDatabaseMigrationGuard(stateDir, {
        schemaVersion: 1,
        writtenByAppVersion: "0.6.25",
        highestAppliedMigration: 42,
        incompatibleBelowVersion: "0.6.25",
      });
      const guard = readDatabaseMigrationGuard(stateDir);
      expect(guard?.incompatibleBelowVersion).toBe("0.6.25");

      expect(
        canRollbackAcrossMigrations({
          previousVersion: "0.6.24",
          targetVersion: "0.6.25",
          migrationGuard: guard,
        }),
      ).toBe(false);

      expect(
        canRollbackAcrossMigrations({
          previousVersion: "0.6.25",
          targetVersion: "0.6.26",
          migrationGuard: guard,
        }),
      ).toBe(false);
      expect(
        canRollbackAcrossMigrations({
          previousVersion: "0.6.25",
          targetVersion: "0.6.26",
          migrationGuard: guard && { ...guard, writtenByAppVersion: "0.6.26" },
        }),
      ).toBe(true);
    } finally {
      await NodeFSP.rm(stateDir, { recursive: true, force: true });
    }
  });
});
