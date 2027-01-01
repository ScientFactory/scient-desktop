// oxlint-disable effecttsgo/node-builtin-import -- verifies native task caching in isolated subprocesses.
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

import { describe, expect, it } from "vite-plus/test";

import { cachedTestInclude, cachedTestTasks } from "./cached-tests.ts";

describe("cachedTestTasks", () => {
  it("keeps shell metacharacters in filenames out of the command", () => {
    using directory = NodeFS.mkdtempDisposableSync(NodePath.join(NodeOS.tmpdir(), "cached-tests-"));
    const requestFile = NodePath.join(directory.path, "request.json");
    NodeFS.writeFileSync(
      requestFile,
      JSON.stringify({ run: "r", files: ["src/a'$(touch injected).test.ts"], groupSize: 1 }),
    );
    const tasks = cachedTestTasks(requestFile);
    const task = Object.entries(tasks).find(([key]) => key !== "test-cache")![1];
    expect(task.command).toBe(
      "T3_CACHED_TEST_INCLUDE=1 node 'scripts/lib/cached-tests.ts' test run -- 'src/a'\"'\"'$(touch injected).test.ts'",
    );
  });
});

describe("cachedTestInclude", () => {
  it("includes only the files Scient's runner names after --", async () => {
    const root = NodePath.resolve(import.meta.dirname, "../..");
    const cwd = NodePath.join(root, "apps/web");
    const runner = NodePath.join(import.meta.dirname, "cached-tests.ts");
    const include = await cachedTestInclude(
      { T3_CACHED_TEST_INCLUDE: "1" },
      ["node", runner, "test", "run", "--isolate", "--", "src/a(b).test.ts", "src/c.test.ts"],
      cwd,
    );
    expect(include).toEqual(["src/a\\(b\\).test.ts", "src/c.test.ts"]);
  });
});
