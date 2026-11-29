import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Context from "effect/Context";
import { afterEach, assert, describe, expect, it } from "vite-plus/test";

import { runReadySmoke } from "./smoke-child-ready.testkit.mjs";
import { runDesktopSmoke, runDesktopSmokeWithOutputFiles } from "./smoke-test.mjs";

const isWindows = Context.get(Context.empty(), HostProcess.Platform) === "win32";
const roots = [];
const lingering = [];

function makeFixture() {
  const root = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "scient-smoke-files-"));
  roots.push(root);
  return {
    root,
    env: { PATH: NodePath.dirname(process.execPath), HOME: root, TMPDIR: root },
  };
}

afterEach(() => {
  for (const pid of lingering.splice(0)) {
    try {
      process.kill(pid, "SIGKILL");
    } catch {}
  }
  for (const root of roots.splice(0)) NodeFS.rmSync(root, { recursive: true, force: true });
});

// The app stops, but a helper it started keeps its inherited output handles for a while.
const appWithLingeringHelper = (pidFile) => `
  const { spawn } = require("node:child_process");
  const helper = spawn(process.execPath, ["-e", "setTimeout(() => {}, 5000)"], { stdio: ["ignore", "inherit", "inherit"] });
  require("node:fs").writeFileSync(${JSON.stringify(pidFile)}, String(helper.pid));
  process.stdout.write("app started\\n");
  setInterval(() => {}, 1000);
  process.on("SIGTERM", () => process.exit(0));
`;

const remember = (pidFile) => {
  if (!NodeFS.existsSync(pidFile)) return;
  const pid = Number(NodeFS.readFileSync(pidFile, "utf8"));
  // An empty or partly written file must never become PID 0, which signals the whole group.
  if (Number.isSafeInteger(pid) && pid > 0) lingering.push(pid);
};

describe("runDesktopSmokeWithOutputFiles", () => {
  // Both apps stop from a SIGTERM handler, which Windows never runs.
  it.skipIf(isWindows)(
    "passes an app that stopped although a helper still holds its output handles",
    async () => {
      const piped = makeFixture();
      const pipedPidFile = NodePath.join(piped.root, "helper.pid");
      const withPipes = await runReadySmoke(
        runDesktopSmoke,
        {
          executable: process.execPath,
          cwd: piped.root,
          env: piped.env,
          shutdownGraceMs: 1_000,
        },
        appWithLingeringHelper(pipedPidFile),
      );
      remember(pipedPidFile);
      assert.equal(withPipes.passed, false, "pipes wait for the helper");
      assert.equal(withPipes.drainageTimedOut, true);

      const filed = makeFixture();
      const filedPidFile = NodePath.join(filed.root, "helper.pid");
      const withFiles = await runReadySmoke(
        runDesktopSmokeWithOutputFiles,
        {
          executable: process.execPath,
          cwd: filed.root,
          env: filed.env,
          outputDirectory: NodePath.join(filed.root, "output"),
          shutdownGraceMs: 1_000,
          settleMs: 0,
        },
        appWithLingeringHelper(filedPidFile),
      );
      remember(filedPidFile);
      assert.equal(withFiles.passed, true);
      assert.equal(withFiles.shutdownRequested, true);
      assert.equal(withFiles.forcedKill, false);
      assert.equal(withFiles.stdout, "app started\n");
    },
  );

  // The app exits from its SIGTERM handler, which Windows never runs.
  it.skipIf(isWindows)("still rejects fatal output written after the exit", async () => {
    const fixture = makeFixture();
    const helper = `
      process.on("disconnect", () => setTimeout(() => process.stderr.write("Uncaught TypeError: late", () => process.exit(0)), 50));
      process.send("ready");
    `;
    const result = await runReadySmoke(
      runDesktopSmokeWithOutputFiles,
      {
        executable: process.execPath,
        cwd: fixture.root,
        env: fixture.env,
        outputDirectory: NodePath.join(fixture.root, "output"),
        shutdownGraceMs: 1_000,
        settleMs: 500,
      },
      `
      const { spawn } = require("node:child_process");
      const helper = spawn(process.execPath, ["-e", ${JSON.stringify(helper)}], { stdio: ["ignore", "inherit", "inherit", "ipc"] });
      const ready = new Promise(resolve => helper.once("message", resolve));
      process.on("SIGTERM", () => ready.then(() => process.exit(0)));
    `,
    );
    assert.equal(result.passed, false);
    assert.deepEqual(result.failures, ["Uncaught TypeError"]);
  });

  it("scans output only after the caller's wait, so late output from the app's helpers counts", async () => {
    const fixture = makeFixture();
    const pidFile = NodePath.join(fixture.root, "helper.pid");
    // The helper writes only once the caller's wait releases it, after the app has stopped.
    const releaseFile = NodePath.join(fixture.root, "release");
    const alive = (pid) => {
      try {
        process.kill(pid, 0);
        return true;
      } catch {
        return false;
      }
    };
    let result;
    try {
      result = await runReadySmoke(
        runDesktopSmokeWithOutputFiles,
        {
          executable: process.execPath,
          cwd: fixture.root,
          env: fixture.env,
          outputDirectory: NodePath.join(fixture.root, "output"),
          shutdownGraceMs: 1_000,
          settleMs: 0,
          // Like the Windows qualification: wait until the app's processes are gone.
          beforeScan: async () => {
            const helper = Number(NodeFS.readFileSync(pidFile, "utf8"));
            assert.isTrue(alive(helper), "the helper outlives the app");
            assert.notInclude(
              NodeFS.readFileSync(NodePath.join(fixture.root, "output", "stderr.log"), "utf8"),
              "Uncaught",
            );
            NodeFS.writeFileSync(releaseFile, "");
            await expect.poll(() => alive(helper), { timeout: 5_000 }).toBe(false);
          },
        },
        `
          const { spawn } = require("node:child_process");
          const helper = spawn(process.execPath, ["-e", ${JSON.stringify(
            `const started = Date.now();
            const release = setInterval(() => {
              // Bounded, so it exits by itself even if the test never releases it.
            if (Date.now() - started > 30000) process.exit(0);
            if (!require("node:fs").existsSync(${JSON.stringify(releaseFile)})) return;
              clearInterval(release);
              process.stderr.write("Uncaught Error: late");
            }, 10);`,
          )}], { stdio: ["ignore", "inherit", "inherit"] });
          require("node:fs").writeFileSync(${JSON.stringify(pidFile)}, String(helper.pid));
          setInterval(() => {}, 1000);
        `,
      );
    } finally {
      // Even when the runner never calls beforeScan, the helper is stopped after the test.
      remember(pidFile);
    }
    assert.equal(result.passed, false);
    assert.deepEqual(result.failures, ["Uncaught Error"]);
  });

  it("fails, instead of waiting forever, when the wait before the scan fails", async () => {
    const fixture = makeFixture();
    let error;
    try {
      await runReadySmoke(
        runDesktopSmokeWithOutputFiles,
        {
          executable: process.execPath,
          cwd: fixture.root,
          env: fixture.env,
          outputDirectory: NodePath.join(fixture.root, "output"),
          shutdownGraceMs: 1_000,
          settleMs: 0,
          beforeScan: async () => {
            throw new Error("process listing failed");
          },
        },
        "setInterval(() => {}, 1000);",
      );
    } catch (caught) {
      error = caught;
    }
    assert.equal(error?.message, "process listing failed");
  });

  it.skipIf(isWindows)("still rejects an app that needs a forced kill", async () => {
    const fixture = makeFixture();
    const result = await runReadySmoke(
      runDesktopSmokeWithOutputFiles,
      {
        executable: process.execPath,
        cwd: fixture.root,
        env: fixture.env,
        outputDirectory: NodePath.join(fixture.root, "output"),
        shutdownGraceMs: 1_000,
        settleMs: 0,
      },
      `setInterval(() => {}, 1000); process.on("SIGTERM", () => {});`,
    );
    assert.equal(result.passed, false);
    assert.equal(result.forcedKill, true);
  });

  it("reports an app that cannot start", async () => {
    const fixture = makeFixture();
    const result = await runDesktopSmokeWithOutputFiles({
      executable: NodePath.join(fixture.root, "missing-app"),
      cwd: fixture.root,
      env: fixture.env,
      outputDirectory: NodePath.join(fixture.root, "output"),
      settleMs: 0,
    });
    assert.equal(result.passed, false);
    assert.isDefined(result.error);
  });
});
