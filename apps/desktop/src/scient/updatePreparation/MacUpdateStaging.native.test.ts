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

    it("relaunches the intact old app on post-exit verification failure and refuses read-only swap", async () => {
      const scratch = await NodeFSP.mkdtemp(
        NodePath.join(NodeOS.tmpdir(), "scient-mac-helper-recovery-"),
      );
      try {
        const helperDir = NodePath.join(scratch, "helper");
        const { executable: helperPath } = await stageMacUpdateHelper({
          arch: HostProcess.Architecture.defaultValue() === "x64" ? "x64" : "arm64",
          destination: helperDir,
        });
        const installDir = NodePath.join(scratch, "Applications");
        const stageDir = NodePath.join(scratch, "staged");
        const baseDir = NodePath.join(scratch, "base");
        const markerPath = NodePath.join(scratch, "old-app-relaunched.txt");
        await NodeFSP.mkdir(installDir, { recursive: true });
        await NodeFSP.mkdir(stageDir, { recursive: true });

        // Build an old 0.6.24 bundle whose executable writes a marker file when relaunched!
        const currentApp = NodePath.join(installDir, "Scient.app");
        await NodeFSP.mkdir(NodePath.join(currentApp, "Contents", "MacOS"), { recursive: true });
        const markerSrc = NodePath.join(scratch, "old-stub.c");
        await NodeFSP.writeFile(
          markerSrc,
          `#include <stdio.h>
#include <unistd.h>
int main(void) {
  FILE *f = fopen("${markerPath.replaceAll("\\", "\\\\").replaceAll('"', '\\"')}", "w");
  if (f) { fputs("relaunched-old-0.6.24", f); fclose(f); }
  // Keep the test bundle alive until LaunchServices has acknowledged the launch.
  usleep(600000);
  return 0;
}
`,
          "utf8",
        );
        NodeChildProcess.execFileSync(
          "cc",
          [markerSrc, "-o", NodePath.join(currentApp, "Contents", "MacOS", "Scient")],
          { stdio: "pipe" },
        );
        await NodeFSP.writeFile(
          NodePath.join(currentApp, "Contents", "Info.plist"),
          `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
  <key>CFBundleIdentifier</key><string>com.scientfactory.scient.recovery</string>
  <key>CFBundleName</key><string>Scient</string>
  <key>CFBundleExecutable</key><string>Scient</string>
  <key>CFBundleShortVersionString</key><string>0.6.24</string>
  <key>CFBundleVersion</key><string>0.6.24</string>
  <key>CFBundlePackageType</key><string>APPL</string>
</dict></plist>`,
          "utf8",
        );
        NodeChildProcess.execFileSync(
          "codesign",
          ["--force", "--deep", "--sign", "-", currentApp],
          {
            stdio: "pipe",
          },
        );

        // Build mismatched staged bundle (says 0.6.25, apply expects 0.6.28!).
        const wrongStagedApp = await createSyntheticAppBundle({
          dir: stageDir,
          bundleId: "com.scientfactory.scient.recovery",
          version: "0.6.25",
          adHocSign: true,
        });

        // Permission preflight refuses read-only target bundle.
        await NodeFSP.chmod(currentApp, 0o555);
        expect(
          await canFastSwapMacBundle({
            helperPath,
            targetAppPath: currentApp,
            stagedAppPath: wrongStagedApp,
          }),
        ).toBe(false);
        await NodeFSP.chmod(currentApp, 0o755);

        const sPath = sessionFilePath(baseDir);
        const fixedNow = 1_700_000_000_000;
        writeUpdateInstallSessionSync(sPath, {
          schemaVersion: 1,
          attemptId: "post-exit-fail-1",
          fromVersion: "0.6.24",
          targetVersion: "0.6.28",
          installMode: "click",
          stage: "installing",
          reopenAfterInstall: true,
          explicitReopenRequested: true,
          visibleProgress: true,
          preserveQuietRelaunch: false,
          startedAt: fixedNow,
          stageStartedAt: fixedNow,
          progressUpdatedAt: fixedNow,
          updatedAt: fixedNow,
          expiresAt: fixedNow + DESKTOP_UPDATE_SESSION_TTL_MS,
          ownerPid: 999999,
          pendingActivations: [],
        });

        const res = NodeChildProcess.spawnSync(
          helperPath,
          [
            "apply",
            "--session",
            sPath,
            "--target-app",
            currentApp,
            "--staged-app",
            wrongStagedApp,
            "--expected-version",
            "0.6.28",
            "--old-pid",
            "0",
            "--reference-app",
            currentApp,
            "--no-ui",
          ],
          { encoding: "utf8" },
        );
        expect(res.status).toBe(1);

        // Session marked failed, old bundle untouched, AND intact old app relaunched!
        const failedSession = readUpdateInstallSessionSync(sPath);
        expect(failedSession?.stage).toBe("failed");
        expect(failedSession?.errorMessage).toContain("Version mismatch");
        const plistAfter = await NodeFSP.readFile(
          NodePath.join(currentApp, "Contents", "Info.plist"),
          "utf8",
        );
        expect(plistAfter).toContain("<string>0.6.24</string>");

        // LaunchServices returns before the relaunched process writes its marker.
        const watcher = NodeFSP.watch(scratch, { signal: AbortSignal.timeout(5000) });
        try {
          if (!(await NodeFSP.stat(markerPath).catch(() => null))) {
            for await (const event of watcher) {
              if (event.filename === NodePath.basename(markerPath)) break;
            }
          }
          expect((await NodeFSP.stat(markerPath)).isFile()).toBe(true);
        } finally {
          await watcher.return?.();
        }

        // A user reopening during a quit-only Squirrel install should launch the exact
        // updated bundle once. The synthetic executable writes a marker and exits.
        await NodeFSP.rm(markerPath, { force: true });
        const { helperPid: _helperPid, ...fallback } = failedSession!;
        writeUpdateInstallSessionSync(sPath, {
          ...fallback,
          attemptId: "fallback-reopen",
          stage: "installing",
          installMode: "quit",
          fromVersion: "0.6.23",
          targetVersion: "0.6.24",
          installerWillRelaunch: false,
          explicitReopenRequested: true,
        });
        const observer = NodeChildProcess.spawn(
          helperPath,
          ["progress", "--session", sPath, "--fallback-app", currentApp, "--no-ui"],
          { stdio: "ignore", timeout: 10000 },
        );
        const exit = new Promise<number | null>((resolve, reject) => {
          observer.once("error", reject);
          observer.once("exit", resolve);
        });
        try {
          await expect
            .poll(async () => NodeFSP.readFile(markerPath, "utf8").catch(() => ""), {
              timeout: 7000,
            })
            .toBe("relaunched-old-0.6.24");
          const launching = readUpdateInstallSessionSync(sPath)!;
          expect(launching.stage, launching.errorMessage).toBe("launching");
          writeUpdateInstallSessionSync(sPath, { ...launching, newAppPid: process.pid });
          expect(await exit).toBe(0);
        } finally {
          if (observer.exitCode === null) observer.kill();
        }

        // Verify `progress` subcommand exits cleanly once session reaches usable or is removed.
        writeUpdateInstallSessionSync(sPath, {
          ...failedSession!,
          stage: "usable",
        });
        const progRes = NodeChildProcess.spawnSync(
          helperPath,
          ["progress", "--session", sPath, "--no-ui"],
          { encoding: "utf8", timeout: 10_000 },
        );
        expect(progRes.status).toBe(0);
      } finally {
        await NodeFSP.rm(scratch, { recursive: true, force: true });
      }
    });
  },
);
