import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import { afterEach, assert, describe, it } from "vite-plus/test";

import { runReadySmoke } from "./smoke-child-ready.testkit.mjs";
import { runDesktopSmoke } from "./smoke-test.mjs";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Context from "effect/Context";

const isWindows = Context.get(Context.empty(), HostProcess.Platform) === "win32";

const roots = [];

function makeFixture() {
  const root = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "scient-smoke-gate-"));
  roots.push(root);
  return {
    root,
    env: { PATH: NodePath.dirname(process.execPath), HOME: root, TMPDIR: root },
  };
}

async function runChild(source, waitForReadiness = true) {
  const fixture = makeFixture();
  const options = {
    executable: process.execPath,
    cwd: fixture.root,
    env: fixture.env,
    survivalMs: 1_000,
    shutdownGraceMs: 1_000,
  };
  const result = waitForReadiness
    ? await runReadySmoke(runDesktopSmoke, options, source)
    : await runDesktopSmoke({ ...options, args: ["-e", source] });
  if (result.pid !== undefined) assert.throws(() => process.kill(result.pid, 0), /ESRCH/);
  return result;
}

afterEach(() => {
  for (const root of roots.splice(0)) NodeFS.rmSync(root, { recursive: true, force: true });
});

describe("actual desktop smoke child lifecycle", () => {
  it.each(
    // Exit 0 is the case that matters: a clean code must still fail an early exit.
    [0].map((code) => ({
      caseTitle: `rejects an early exit ${code} without fatal output`,
      code,
    })),
  )("$caseTitle", async ({ code }) => {
    const result = await runChild(
      `process.stdout.write("ordinary early output"); process.exitCode = ${code};`,
      false,
    );
    assert.equal(result.passed, false);
    assert.equal(result.code, code);
    assert.equal(result.shutdownRequested, false);
    assert.deepEqual(result.failures, []);
    assert.equal(result.stdout, "ordinary early output");
  });

  it.skipIf(isWindows)("rejects a child requiring forced termination", async () => {
    const result = await runChild(`
      setInterval(() => {}, 1000);
      process.on("SIGTERM", () => process.stdout.write("refused graceful shutdown"));
    `);
    assert.equal(result.passed, false);
    assert.equal(result.shutdownRequested, true);
    assert.equal(result.forcedKill, true);
    assert.equal(result.signal, "SIGKILL");
    assert.equal(result.stdout, "refused graceful shutdown");
  });
});
