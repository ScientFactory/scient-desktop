// SCIENT-FORK:START — files that share a test process must keep qualifying for it.
import * as NodeAssert from "node:assert/strict";
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeTest from "node:test";

import { LISTS, ROOT, sharedFileProblem } from "./shared-test-files.mjs";

for (const [workspace, list] of Object.entries(LISTS)) {
  NodeTest.test(`every ${workspace} file that shares a test process still can`, () => {
    const files = JSON.parse(NodeFS.readFileSync(NodePath.join(ROOT, list), "utf8"));
    NodeAssert.ok(files.length > 0);
    const problems = files.flatMap((file) => {
      const problem = sharedFileProblem(workspace, file);
      return problem === null ? [] : [`${file}: ${problem}`];
    });
    NodeAssert.deepEqual(
      problems,
      [],
      `Remove these from ${list}, or run \`node .github/scripts/shared-test-files.mjs --write ${workspace}\`.`,
    );
  });
}

NodeTest.test("a file that mocks modules or shares a stateful helper keeps its own process", () => {
  NodeAssert.match(
    sharedFileProblem("apps/web", "src/scient/fileSurfaces/missing.test.ts") ?? "",
    /gone/,
  );
  NodeAssert.match(
    sharedFileProblem("apps/server", "src/orchestration-v2/RunMetrics.test.ts") ?? "",
    /Metric\.snapshot/,
  );
  NodeAssert.match(
    sharedFileProblem("apps/web", "src/scient/documents/userTemplates.test.ts") ?? "",
    /fake-indexeddb/,
  );
  // Its helper builds one native tool per process and removes it after the first file.
  NodeAssert.match(
    sharedFileProblem("apps/server", "src/scient/overleaf/OverleafCoordinator.privacy.test.ts") ??
      "",
    /testkit\.ts keeps state or registers hooks/,
  );
  // It looks through this process's own children.
  NodeAssert.match(
    sharedFileProblem("apps/desktop", "src/app/DesktopExitChildren.test.ts") ?? "",
    /NodeChildProcess\.spawn` starts a process/,
  );
  NodeAssert.equal(
    sharedFileProblem("apps/desktop", "src/updates/githubChannels.test.ts"),
    null,
    "execFileSync leaves no process behind",
  );
  // Mobile's React project compiles this file and gives it a DOM.
  NodeAssert.match(
    sharedFileProblem("apps/mobile", "src/lib/filePreview.test.ts") ?? "",
    /another Vitest project/,
  );
});

NodeTest.test("a listed file that leaves something behind fails, in the process it shares", () => {
  const root = NodeFS.realpathSync(
    NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "shared-process-")),
  );
  try {
    const write = (file, source) => NodeFS.writeFileSync(NodePath.join(root, file), source);
    const helper = NodePath.join(ROOT, "packages/shared/src/testing/sharedProcessProjects.ts");
    NodeFS.symlinkSync(NodePath.join(ROOT, "node_modules"), NodePath.join(root, "node_modules"));
    write("package.json", '{"type":"module"}');
    write(
      "vite.config.ts",
      `import { withSharedProcess } from ${JSON.stringify(helper)};
export default withSharedProcess(
  { test: { include: ["*.test.ts"], maxWorkers: 1, sequence: { groupOrder: 0 } } },
  ["clean.test.ts", "global.test.ts", "later.test.ts"],
);`,
    );
    const test = (body) =>
      `import { expect, it } from "vite-plus/test";\nit("runs", () => { ${body} });\n`;
    write("clean.test.ts", test("expect(1).toBe(1);"));
    write("global.test.ts", test("globalThis.leftBehind = true;"));
    write("later.test.ts", test("expect(process.pid).toBeGreaterThan(0);"));
    // Unlisted, so it has a process of its own and may change what it likes.
    write("unlisted.test.ts", test("globalThis.leftBehind = true;"));
    const { stdout, stderr, status } = NodeChildProcess.spawnSync(
      process.execPath,
      [NodePath.join(ROOT, "node_modules/vite-plus/dist/bin.js"), "test", "run"],
      { cwd: root, encoding: "utf8", env: { ...process.env, NO_COLOR: "1" } },
    );
    const output = stdout + stderr;
    NodeAssert.equal(status, 1, output);
    NodeAssert.match(output, /FAIL\s+\S*unit-pure\S*\s+global\.test\.ts/);
    NodeAssert.match(output, /left these changed[\s\S]*globalThis\.leftBehind/);
    NodeAssert.match(output, /Test Files\s+1 failed \| 3 passed \(4\)/);
  } finally {
    NodeFS.rmSync(root, { recursive: true, force: true });
  }
});
// SCIENT-FORK:END
