import * as NodeAssert from "node:assert/strict";
import * as NodeTest from "node:test";
import {
  LABEL,
  LIMITS,
  addedSeconds,
  allowedCases,
  exception,
  judge,
  measuredSeconds,
  readDiff,
} from "./test-growth.mjs";

const test = NodeTest.default;
const assert = NodeAssert.default;
const file = (path, lines, { from = `a/${path}`, to = `b/${path}` } = {}) =>
  `diff --git a/${path} b/${path}\n--- ${from}\n+++ ${to}\n@@ -0,0 +1 @@\n${lines.join("\n")}\n`;
const cases = (count, sign = "+") =>
  Array.from({ length: count }, (_, i) => `${sign}  it("case ${i}", () => {`);

test("counts Scient's own cases net of removals, and new code but not T3's tests or test support", () => {
  const diff = [
    file("apps/web/src/a.test.ts", cases(5)),
    file("apps/web/src/gone.test.ts", cases(2, "-"), { to: "/dev/null" }),
    file("apps/web/src/t3.test.ts", cases(9)),
    file("apps/web/src/a.ts", ["+one", "+two", "-old"]),
    file("apps/web/test/helper.ts", ["+three"]),
    file("docs/a.md", ["+four"]),
  ].join("");
  assert.deepEqual(
    readDiff(diff, (path) => path.endsWith("t3.test.ts")),
    {
      files: [
        { path: "apps/web/src/a.test.ts", net: 5, deleted: false },
        { path: "apps/web/src/gone.test.ts", net: -2, deleted: true },
      ],
      sourceLines: 2,
    },
  );
});

test("a larger change may add more cases, up to a ceiling", () => {
  assert.equal(allowedCases(0), LIMITS.freeCases);
  assert.equal(allowedCases(4_000), 60);
  assert.equal(allowedCases(1_000_000), LIMITS.maxCases);
  const files = [{ path: "a.test.ts", net: LIMITS.freeCases, seconds: 0 }];
  assert.deepEqual(judge({ files, sourceLines: 0 }).problems, []);
  files[0].net += 1;
  assert.equal(judge({ files, sourceLines: 0 }).problems.length, 1);
});

test("charges a file for its added cases, forgives a slow runner and credits a deleted file", () => {
  const name = (path) => `/runner/repo/apps/web/${path}`;
  const result = (path, seconds) => ({ name: name(path), startTime: 0, endTime: seconds * 1_000 });
  const weights = new Map([
    ["apps/web/src/x.test.ts", 1],
    ["apps/web/src/y.test.ts", 2],
    ["apps/web/src/gone.test.ts", 4],
  ]);
  // Every recorded file took twice its usual time, so the new file's 60 s count as 30.
  const testResults = [
    result("src/x.test.ts", 2),
    result("src/y.test.ts", 4),
    result("src/new.test.ts", 60),
  ];
  const seconds = measuredSeconds([{ suite: "web", report: { testResults } }], weights);
  const files = addedSeconds(
    [
      { path: "apps/web/src/new.test.ts", net: 3, deleted: false },
      { path: "apps/web/src/y.test.ts", net: 1, deleted: false },
      { path: "apps/web/src/gone.test.ts", net: -5, deleted: true },
    ],
    { seconds, weights, casesNow: (path) => (path.endsWith("new.test.ts") ? 3 : 4) },
  );
  assert.deepEqual(
    files.map((entry) => entry.seconds),
    [30, 0.5, -4],
  );
  assert.match(judge({ files, sourceLines: 0 }).problems.join(), /27 s of CI time/);
});

test("an exception needs both the label and a written reason", () => {
  const body = "Fixes it.\n\nTest growth: each case is a sign-in page that broke before.\n";
  assert.equal(exception({ labels: [LABEL], body }).accepted, true);
  assert.equal(exception({ labels: [], body }).accepted, false);
  assert.equal(exception({ labels: [LABEL], body: "Fixes it." }).accepted, false);
  assert.equal(exception({ labels: [LABEL], body: "Test growth: ok" }).accepted, false);
  assert.equal(exception({ labels: [LABEL], body: null }).accepted, false);
});
