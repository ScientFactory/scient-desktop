import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

import { afterEach, assert, describe, it } from "vite-plus/test";

import { runReadySmoke } from "./smoke-child-ready.testkit.mjs";
import { runDesktopSmokeWithOutputFiles } from "./smoke-test.mjs";

const roots = [];

function makeFixture() {
  const root = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "scient-smoke-files-"));
  roots.push(root);
  return {
    root,
    env: { PATH: NodePath.dirname(process.execPath), HOME: root, TMPDIR: root },
  };
}

afterEach(() => {
  for (const root of roots.splice(0)) NodeFS.rmSync(root, { recursive: true, force: true });
});

describe("runDesktopSmokeWithOutputFiles", () => {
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
});
