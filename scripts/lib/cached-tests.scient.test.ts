// @effect-diagnostics nodeBuiltinImport:off - verifies native task caching in isolated subprocesses.
import { describe, expect, it } from "vite-plus/test";

import { cachedTestTasks } from "./cached-tests.ts";

describe("cachedTestTasks", () => {
  it("keeps shell metacharacters in filenames out of the command", () => {
    const tasks = cachedTestTasks(
      JSON.stringify({ run: "r", files: ["src/a'$(touch injected).test.ts"], groupSize: 1 }),
    );
    const task = Object.entries(tasks).find(([key]) => key !== "test-cache")![1];
    expect(task.command).toBe(
      "node 'scripts/lib/cached-tests.ts' test run -- 'src/a'\"'\"'$(touch injected).test.ts'",
    );
  });
});
