// SCIENT-FORK:START — files that share a test process must keep qualifying for it.
import * as NodeAssert from "node:assert/strict";
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import * as NodeTest from "node:test";

import { LISTS, ROOT, sharedFileProblem } from "./shared-test-files.mjs";

for (const [app, list] of Object.entries(LISTS)) {
  NodeTest.test(`every ${app} file that shares a test process still can`, () => {
    const files = JSON.parse(NodeFS.readFileSync(NodePath.join(ROOT, list), "utf8"));
    NodeAssert.ok(files.length > 0);
    const problems = files.flatMap((file) => {
      const problem = sharedFileProblem(app, file);
      return problem === null ? [] : [`${file}: ${problem}`];
    });
    NodeAssert.deepEqual(
      problems,
      [],
      `Remove these from ${list}, or run \`node .github/scripts/shared-test-files.mjs --write\`.`,
    );
  });
}

NodeTest.test("a file that mocks modules or shares a stateful helper keeps its own process", () => {
  NodeAssert.match(
    sharedFileProblem("web", "src/scient/fileSurfaces/missing.test.ts") ?? "",
    /gone/,
  );
  NodeAssert.match(
    sharedFileProblem("server", "src/orchestration-v2/RunMetrics.test.ts") ?? "",
    /Metric\.snapshot/,
  );
  NodeAssert.match(
    sharedFileProblem("web", "src/scient/documents/userTemplates.test.ts") ?? "",
    /fake-indexeddb/,
  );
  // Its helper builds one native tool per process and removes it after the first file.
  NodeAssert.match(
    sharedFileProblem("server", "src/scient/overleaf/OverleafCoordinator.privacy.test.ts") ?? "",
    /testkit\.ts keeps state or registers hooks/,
  );
});
// SCIENT-FORK:END
