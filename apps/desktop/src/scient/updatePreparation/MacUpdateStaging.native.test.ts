// oxlint-disable effecttsgo/node-builtin-import -- Real native macOS helper integration test on synthetic bundles.
import * as NodeChildProcess from "node:child_process";
import * as NodeFSP from "node:fs/promises";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as HostProcess from "@t3tools/shared/HostProcess";
import { describe, expect, it } from "vite-plus/test";

import { stageMacUpdateHelper } from "../../../../../scripts/stage-mac-update-helper.ts";
import {
  canFastSwapMacBundle,
  cleanupVerifiedMacBackup,
  clearStagedMacUpdates,
  macRollbackRecordPath,
  stageMacUpdateReversibly,
} from "./MacUpdateStaging.ts";
import {
  DESKTOP_UPDATE_SESSION_TTL_MS,
  readUpdateInstallSessionSync,
  sessionFilePath,
  writeUpdateInstallSessionSync,
} from "../updateCoordination/session.ts";

async function createSyntheticAppBundle(input: {
  readonly dir: string;
  readonly name?: string;
  readonly bundleId: string;
  readonly version: string;
  readonly adHocSign?: boolean;
}): Promise<string> {
  const appPath = NodePath.join(input.dir, input.name ?? "Scient.app");
  const macosDir = NodePath.join(appPath, "Contents", "MacOS");
  await NodeFSP.mkdir(macosDir, { recursive: true });
  const executable = NodePath.join(macosDir, "Scient");
  // Minimal real executable binary (compiled Mach-O via cc so codesign works natively).
  const src = NodePath.join(input.dir, `stub-${input.version}.c`);
  await NodeFSP.writeFile(src, "int main(void) { return 0; }\n", "utf8");
  NodeChildProcess.execFileSync("cc", [src, "-o", executable], { stdio: "pipe" });
  await NodeFSP.rm(src, { force: true });
  const infoPlist = `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
  <key>CFBundleIdentifier</key><string>${input.bundleId}</string>
  <key>CFBundleName</key><string>Scient</string>
  <key>CFBundleExecutable</key><string>Scient</string>
  <key>CFBundleShortVersionString</key><string>${input.version}</string>
  <key>CFBundleVersion</key><string>${input.version}</string>
  <key>CFBundlePackageType</key><string>APPL</string>
</dict></plist>`;
  await NodeFSP.writeFile(NodePath.join(appPath, "Contents", "Info.plist"), infoPlist, "utf8");
  if (input.adHocSign) {
    NodeChildProcess.execFileSync("codesign", ["--force", "--deep", "--sign", "-", appPath], {
      stdio: "pipe",
    });
  }
  return appPath;
}

function zipAppBundle(appPath: string, zipPath: string): void {
  NodeChildProcess.execFileSync(
    "ditto",
    ["-c", "-k", "--sequesterRsrc", "--keepParent", appPath, zipPath],
    { stdio: "pipe" },
  );
}

describe.runIf(HostProcess.Platform.defaultValue() === "darwin")(
  "macOS native scient-update-helper (reversible staging, verification, atomic swap)",
  () => {
    it("stages reversibly, rejects tampered signatures, supports supersession, and swaps silently on Quit", async () => {
      const scratch = await NodeFSP.mkdtemp(
        NodePath.join(NodeOS.tmpdir(), "scient-mac-helper-e2e-"),
      );
      try {
        const helperDir = NodePath.join(scratch, "helper");
        const { executable: helperPath } = await stageMacUpdateHelper({
          arch: HostProcess.Architecture.defaultValue() === "x64" ? "x64" : "arm64",
          destination: helperDir,
        });

        const installDir = NodePath.join(scratch, "Applications");
        const buildDir = NodePath.join(scratch, "builds");
        const baseDir = NodePath.join(scratch, "base");
        await NodeFSP.mkdir(installDir, { recursive: true });
        await NodeFSP.mkdir(buildDir, { recursive: true });

        const currentApp = await createSyntheticAppBundle({
          dir: installDir,
          bundleId: "com.scientfactory.scient.synthetic",
          version: "0.6.24",
          adHocSign: true,
        });

        // Build valid 0.6.25 ZIP
        const build25 = NodePath.join(buildDir, "v25");
        await NodeFSP.mkdir(build25, { recursive: true });
        const app25 = await createSyntheticAppBundle({
          dir: build25,
          bundleId: "com.scientfactory.scient.synthetic",
          version: "0.6.25",
          adHocSign: true,
        });
        const zip25 = NodePath.join(buildDir, "Scient-0.6.25.zip");
        zipAppBundle(app25, zip25);

        // 1) Reversible background stage succeeds without modifying installed 0.6.24 app!
        const staged25 = await stageMacUpdateReversibly({
          helperPath,
          baseDir,
          version: "0.6.25",
          zipPath: zip25,
          referenceAppPath: currentApp,
          priority: "normal",
        });
        expect(staged25.ok).toBe(true);
        if (!staged25.ok) throw new Error(staged25.error);
        expect(staged25.receipt.version).toBe("0.6.25");
        expect(staged25.receipt.bundleId).toBe("com.scientfactory.scient.synthetic");
        expect(staged25.receipt.signed).toBe(true);
        expect(
          await canFastSwapMacBundle({
            helperPath,
            targetAppPath: currentApp,
            stagedAppPath: staged25.receipt.stagedAppPath,
          }),
        ).toBe(true);

        // Installed app is STILL 0.6.24 (staging is strictly reversible!).
        const installedPlistBefore = await NodeFSP.readFile(
          NodePath.join(currentApp, "Contents", "Info.plist"),
          "utf8",
        );
        expect(installedPlistBefore).toContain("<string>0.6.24</string>");

        // 2) Tampered signature MUST be rejected by native Security.framework validation!
        const tamperedDir = NodePath.join(buildDir, "tampered");
        await NodeFSP.mkdir(tamperedDir, { recursive: true });
        const tamperedApp = await createSyntheticAppBundle({
          dir: tamperedDir,
          bundleId: "com.scientfactory.scient.synthetic",
          version: "0.6.26",
          adHocSign: true,
        });
        // Corrupt signed Info.plist after signing.
        await NodeFSP.appendFile(
          NodePath.join(tamperedApp, "Contents", "Info.plist"),
          "\n<!-- tampered -->\n",
        );
        const tamperedZip = NodePath.join(buildDir, "Scient-0.6.26-tampered.zip");
        zipAppBundle(tamperedApp, tamperedZip);
        const tamperedResult = await stageMacUpdateReversibly({
          helperPath,
          baseDir,
          version: "0.6.26",
          zipPath: tamperedZip,
          referenceAppPath: currentApp,
          priority: "normal",
        });
        expect(tamperedResult.ok).toBe(false);

        // 3) Supersede with valid 0.6.27 ZIP cleanly replaces stage dir.
        const build27 = NodePath.join(buildDir, "v27");
        await NodeFSP.mkdir(build27, { recursive: true });
        const app27 = await createSyntheticAppBundle({
          dir: build27,
          bundleId: "com.scientfactory.scient.synthetic",
          version: "0.6.27",
          adHocSign: true,
        });
        const zip27 = NodePath.join(buildDir, "Scient-0.6.27.zip");
        zipAppBundle(app27, zip27);
        const staged27 = await stageMacUpdateReversibly({
          helperPath,
          baseDir,
          version: "0.6.27",
          zipPath: zip27,
          referenceAppPath: currentApp,
          priority: "normal",
        });
        expect(staged27.ok).toBe(true);
        if (!staged27.ok) throw new Error(staged27.error);

        // 4) Silent Quit atomic swap (reopenAfterInstall: false) swaps fast and exits 0 without relaunching!
        const sPath = sessionFilePath(baseDir);
        const rPath = macRollbackRecordPath(baseDir);
        const fixedNow = 1_700_000_000_000;
        writeUpdateInstallSessionSync(sPath, {
          schemaVersion: 1,
          attemptId: "quit-swap-1",
          fromVersion: "0.6.24",
          targetVersion: "0.6.27",
          installMode: "quit",
          stage: "stopping",
          reopenAfterInstall: false,
          visibleProgress: false,
          preserveQuietRelaunch: false,
          startedAt: fixedNow,
          stageStartedAt: fixedNow,
          updatedAt: fixedNow,
          expiresAt: fixedNow + DESKTOP_UPDATE_SESSION_TTL_MS,
          ownerPid: 999999, // already exited
          pendingActivations: [],
        });

        NodeChildProcess.execFileSync(
          helperPath,
          [
            "apply",
            "--session",
            sPath,
            "--target-app",
            currentApp,
            "--staged-app",
            staged27.receipt.stagedAppPath,
            "--expected-version",
            "0.6.27",
            "--old-pid",
            "0",
            "--reference-app",
            currentApp,
            "--rollback-record",
            rPath,
            "--no-ui",
          ],
          { stdio: "pipe" },
        );

        // Installed bundle is now 0.6.27, session cleared, and backup recorded.
        const installedPlistAfter = await NodeFSP.readFile(
          NodePath.join(currentApp, "Contents", "Info.plist"),
          "utf8",
        );
        expect(installedPlistAfter).toContain("<string>0.6.27</string>");
        expect(readUpdateInstallSessionSync(sPath)).toBeNull();

        // 5) Post-health cleanup removes backup cleanly.
        await cleanupVerifiedMacBackup(baseDir, "0.6.27");
        const entries = await NodeFSP.readdir(installDir);
        expect(entries).toEqual(["Scient.app"]);

        await clearStagedMacUpdates(baseDir);
      } finally {
        await NodeFSP.rm(scratch, { recursive: true, force: true });
      }
    });
  },
);
