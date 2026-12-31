// oxlint-disable effecttsgo/node-builtin-import -- Native Windows packaging uses PE byte offsets, NSIS, and the host build toolchain.
// SCIENT-OWNED: Regression tests for Windows updater packaging (7z.exe + launcher validation,
// PE architecture verification) and WindowsUpdateStaging verification/rollback guards.
import * as NodeAssert from "node:assert/strict";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, describe, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as HostProcess from "@t3tools/shared/HostProcess";

import {
  canRollbackAcrossMigrations,
  parsePinnedPublisherNameFromAppUpdateYml,
  stageWindowsUpdateReversibly,
  writeWindowsReleasePointerAtomic,
} from "../../apps/desktop/src/scient/updatePreparation/WindowsUpdateStaging.ts";
import {
  validateWindowsPackagedPayload,
  WindowsPackagedPayloadValidationError,
} from "../build-desktop-artifact.ts";
import { makeWindowsPayloadFixture } from "../build-desktop-artifact.scient.testkit.ts";
import {
  readPeMachineType,
  stageWindowsUpdateTools,
  WINDOWS_7ZIP_TOOLSET,
} from "../stage-windows-update-tools.ts";

function makeMinimalPeBuffer(machine: number): Buffer {
  const buf = Buffer.alloc(128, 0);
  buf[0] = 0x4d; // 'M'
  buf[1] = 0x5a; // 'Z'
  buf.writeUInt32LE(0x40, 0x3c); // PE header offset
  buf[0x40] = 0x50; // 'P'
  buf[0x41] = 0x45; // 'E'
  buf[0x42] = 0x00;
  buf[0x43] = 0x00;
  buf.writeUInt16LE(machine, 0x44);
  return buf;
}

describe("Windows updater packaging and staging regressions", () => {
  it.effect(
    "validateWindowsPackagedPayload rejects Windows builds missing scient-win-launcher.exe or 7z.exe",
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const fixture = yield* makeWindowsPayloadFixture({
            copyUnpackedNatives: true,
            omitWindowsLauncherTools: true,
          });
          const error = yield* validateWindowsPackagedPayload({
            stageDistDir: fixture.stageDistDir,
            appExecutableName: fixture.appExecutableName,
            targetArch: "x64",
          }).pipe(Effect.flip);

          assert.instanceOf(error, WindowsPackagedPayloadValidationError);
          assert.equal(error.reason, "windows-launcher-missing");
          assert.deepStrictEqual(error.missingFiles, [
            "windows-launcher/scient-win-launcher.exe",
            "windows-launcher/7z.exe",
            "windows-launcher/7z.dll",
            "windows-launcher/LICENSE.7zip",
          ]);
        }),
      ).pipe(
        Effect.provide(NodeServices.layer),
        Effect.provideService(HostProcess.Platform, "linux"),
      ),
  );

  it("stages arch-matched Windows launcher and 7z.exe and rejects PE architecture mismatches", async () => {
    const tmp = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "scient-win-tools-test-"));
    try {
      const x64Launcher = NodePath.join(tmp, "launcher-x64.exe");
      const arm64Launcher = NodePath.join(tmp, "launcher-arm64.exe");
      const x64SevenZip = NodePath.join(tmp, "7z-x64.exe");
      NodeFS.writeFileSync(x64Launcher, makeMinimalPeBuffer(WINDOWS_7ZIP_TOOLSET.x64.peMachine));
      NodeFS.writeFileSync(
        arm64Launcher,
        makeMinimalPeBuffer(WINDOWS_7ZIP_TOOLSET.arm64.peMachine),
      );
      NodeFS.writeFileSync(x64SevenZip, makeMinimalPeBuffer(WINDOWS_7ZIP_TOOLSET.x64.peMachine));

      NodeFS.writeFileSync(
        NodePath.join(tmp, "7z.dll"),
        makeMinimalPeBuffer(WINDOWS_7ZIP_TOOLSET.x64.peMachine),
      );
      NodeFS.writeFileSync(NodePath.join(tmp, "License.txt"), "fixture license");
      assert.equal(readPeMachineType(x64Launcher), 0x8664);
      assert.equal(readPeMachineType(arm64Launcher), 0xaa64);

      const dest = NodePath.join(tmp, "staged-x64");
      const staged = await stageWindowsUpdateTools({
        repoRoot: tmp,
        arch: "x64",
        destination: dest,
        prebuiltLauncher: x64Launcher,
        sevenZipPath: x64SevenZip,
      });
      assert.isTrue(NodeFS.existsSync(staged.launcherPath));
      assert.isTrue(NodeFS.existsSync(staged.sevenZipPath));
      assert.isTrue(NodeFS.existsSync(NodePath.join(dest, "LICENSE.7zip")));

      assert.equal(readPeMachineType(NodePath.join(dest, "7z.dll")), 0x8664);
      assert.include(
        NodeFS.readFileSync(NodePath.join(dest, "LICENSE.7zip"), "utf8"),
        "fixture license",
      );
      NodeFS.writeFileSync(NodePath.join(tmp, "7z.dll"), makeMinimalPeBuffer(0x014c));
      await NodeAssert.rejects(
        stageWindowsUpdateTools({
          repoRoot: tmp,
          arch: "x64",
          destination: dest,
          prebuiltLauncher: x64Launcher,
          sevenZipPath: x64SevenZip,
        }),
        /7-Zip PE arch mismatch/,
      );

      // Arch mismatch (arm64 launcher for x64 build) MUST fail!
      let rejected = false;
      try {
        await stageWindowsUpdateTools({
          repoRoot: tmp,
          arch: "x64",
          destination: NodePath.join(tmp, "bad"),
          prebuiltLauncher: arm64Launcher,
          sevenZipPath: x64SevenZip,
        });
      } catch (err) {
        rejected = /PE arch mismatch/.test(String(err));
      }
      assert.equal(rejected, true);
    } finally {
      NodeFS.rmSync(tmp, { recursive: true, force: true });
    }
  });

  it("parses pinned publisherName from app-update.yml, fails closed on missing migration guard, and validates complete Windows staged payload", async () => {
    assert.equal(
      parsePinnedPublisherNameFromAppUpdateYml(
        'provider: github\npublisherName:\n  - "Scient Factory Inc."\n',
      ),
      "Scient Factory Inc.",
    );
    assert.equal(
      parsePinnedPublisherNameFromAppUpdateYml('publisherName: "Scient Labs"\n'),
      "Scient Labs",
    );
    assert.equal(parsePinnedPublisherNameFromAppUpdateYml("provider: github\n"), null);

    // Fail-closed rollback guard.
    assert.equal(
      canRollbackAcrossMigrations({
        previousVersion: "0.6.24",
        targetVersion: "0.6.25",
        migrationGuard: null,
      }),
      false,
    );
    assert.equal(
      canRollbackAcrossMigrations({
        previousVersion: "0.6.24",
        targetVersion: "0.6.25",
        migrationGuard: {
          schemaVersion: 1,
          writtenByAppVersion: "0.6.25",
          highestAppliedMigration: 10,
          incompatibleBelowVersion: "0.6.25",
        },
      }),
      false,
    );
    assert.equal(
      canRollbackAcrossMigrations({
        previousVersion: "0.6.24",
        targetVersion: "0.6.25",
        migrationGuard: {
          schemaVersion: 1,
          writtenByAppVersion: "0.6.25",
          highestAppliedMigration: 10,
          incompatibleBelowVersion: "0.6.20",
        },
      }),
      true,
    );

    const tmp = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "scient-win-stage-"));
    try {
      await writeWindowsReleasePointerAtomic(tmp, {
        schemaVersion: 1,
        activeVersion: "0.6.24",
        activatedAt: 100,
        launcherVersion: 1,
      });

      // Refuses overwriting currently active release!
      const activeOverwrite = await stageWindowsUpdateReversibly({
        installDir: tmp,
        version: "0.6.24",
        installerPath: NodePath.join(tmp, "setup.exe"),
        sevenZipPath: NodePath.join(tmp, "7z.exe"),
        pinnedPublisherName: null,
        extractArchive: async () => {},
        verifyFile: async () => ({ ok: true, signed: false }),
      });
      assert.equal(activeOverwrite.ok, false);

      // Rejects version mismatch on extracted Scient.exe!
      const versionMismatch = await stageWindowsUpdateReversibly({
        installDir: tmp,
        version: "0.6.25",
        installerPath: NodePath.join(tmp, "setup.exe"),
        sevenZipPath: NodePath.join(tmp, "7z.exe"),
        pinnedPublisherName: null,
        requireServerAsar: true,
        processArch: "arm64",
        extractArchive: async (archive, dest) => {
          if (archive.endsWith("setup.exe")) {
            const plugins = NodePath.join(dest, "$PLUGINSDIR");
            NodeFS.mkdirSync(plugins, { recursive: true });
            for (const filename of ["app-64.7z", "app-arm64.7z"]) {
              NodeFS.writeFileSync(NodePath.join(plugins, filename), filename);
            }
            return;
          }
          assert.equal(NodePath.basename(archive), "app-arm64.7z");
          NodeFS.mkdirSync(NodePath.join(dest, "resources"), { recursive: true });
          NodeFS.writeFileSync(NodePath.join(dest, "Scient.exe"), "MZ");
          NodeFS.writeFileSync(NodePath.join(dest, "resources", "app.asar"), "asar");
          NodeFS.writeFileSync(
            NodePath.join(dest, "resources", "app-update.yml"),
            "provider: github\n",
          );
          NodeFS.writeFileSync(NodePath.join(dest, "resources", "server.asar"), "server");
        },
        verifyFile: async () => ({ ok: true, signed: true }),
        readExeVersion: async () => "0.6.99.0",
      });
      assert.equal(versionMismatch.ok, false);
      if (!versionMismatch.ok) {
        assert.include(versionMismatch.error, "version mismatch");
      }
    } finally {
      NodeFS.rmSync(tmp, { recursive: true, force: true });
    }
  });
});
