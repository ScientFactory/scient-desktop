import * as NodeAssert from "node:assert/strict";
import * as NodeTest from "node:test";
import {
  LABEL,
  LIMITS,
  addedSourceLines,
  allowedCases,
  changedTests,
  exception,
  judge,
  measuredSeconds,
  shardDrift,
  timeFiles,
} from "./test-growth.mjs";

const test = NodeTest.default;
const assert = NodeAssert.default;
const chunk = (path, lines, { added = false, deleted = false } = {}) =>
  `diff --git a/${path} b/${path}\n--- ${added ? "/dev/null" : `a/${path}`}\n+++ ${deleted ? "/dev/null" : `b/${path}`}\n@@ -0,0 +1 @@\n${lines.join("\n")}\n`;
const cases = (count, sign = "+") =>
  Array.from({ length: count }, (_, i) => `${sign}  it("case ${i}", () => {`);

test("counts Scient's own cases, and gives no credit for tests T3 removed", () => {
  const diff = [
    chunk("apps/web/src/a.test.ts", cases(5), { added: true }),
    chunk("apps/web/src/gone.test.ts", cases(2, "-"), { deleted: true }),
    chunk("apps/web/src/t3.test.ts", cases(9)),
    chunk("apps/web/src/t3-new.test.ts", cases(9), { added: true }),
    chunk("apps/web/src/t3-gone.test.ts", cases(400, "-"), { deleted: true }),
    chunk("apps/web/src/a.ts", ["+one"]),
  ].join("");
  assert.deepEqual(
    changedTests(diff, {
      upstreamBefore: new Set(["apps/web/src/t3.test.ts", "apps/web/src/t3-gone.test.ts"]),
      upstreamAfter: new Set(["apps/web/src/t3.test.ts", "apps/web/src/t3-new.test.ts"]),
    }),
    [
      { path: "apps/web/src/a.test.ts", net: 5, added: true, deleted: false },
      { path: "apps/web/src/gone.test.ts", net: -2, added: false, deleted: true },
    ],
  );
});

test("a larger change may add more cases, up to a ceiling; tests and their support earn none", () => {
  const diff = [
    chunk("apps/web/src/a.ts", ["+one", "+two", "-old"]),
    chunk("apps/web/src/a.test.ts", ["+three"]),
    chunk("apps/web/test/helper.ts", ["+four"]),
    chunk("docs/a.md", ["+five"]),
  ].join("");
  assert.equal(addedSourceLines(diff), 2);
  assert.equal(allowedCases(0), LIMITS.freeCases);
  assert.equal(allowedCases(4_000), 60);
  assert.equal(allowedCases(1_000_000), LIMITS.maxCases);
  const files = [{ path: "a.test.ts", net: LIMITS.freeCases, seconds: 0 }];
  assert.deepEqual(judge({ files, sourceLines: 0 }).problems, []);
  files[0].net += 1;
  assert.equal(judge({ files, sourceLines: 0 }).problems.length, 1);
});

const web = (path) => `apps/web/src/${path}.test.ts`;
const changed = (path, flags = {}) => ({
  path: web(path),
  net: 0,
  added: false,
  deleted: false,
  ...flags,
});
const weights = new Map([
  [web("steady"), 2],
  [web("heavy"), 42],
  [web("grew"), 5],
  [web("gone"), 4],
]);

test("charges new files and real growth, not an existing file's own weight or its noise", () => {
  const seconds = new Map([
    [web("new"), 30],
    [web("heavy"), 60],
    [web("grew"), 65],
    [web("unknown"), 50],
  ]);
  const timing = timeFiles(
    [
      changed("new", { added: true }),
      changed("heavy", { net: 1 }),
      // Rows added to an existing table declare no new case.
      changed("grew"),
      changed("gone", { deleted: true }),
      changed("unknown"),
    ],
    { seconds, weights, ran: { web: true, server: true } },
  );
  assert.deepEqual(
    timing.files.map((file) => file.seconds),
    [30, 0, 60, -4, 0],
  );
  assert.deepEqual(timing.unrecorded, [web("unknown")]);
  assert.match(judge({ files: timing.files, sourceLines: 0 }).problems.join(), /86 s of CI time/);
});

test("moving or splitting a test costs nothing, but tests added along the way count", () => {
  const spent = (files, times, renames) => {
    const seconds = new Map(times.map(([path, value]) => [web(path), value]));
    const timing = timeFiles(files, {
      seconds,
      weights,
      ran: { web: true, server: true },
      renames: new Map(renames),
    });
    return judge({ files: timing.files, sourceLines: 0 }).seconds;
  };
  const old = changed("heavy", { deleted: true, net: -9 });
  const renames = [[web("new"), web("heavy")]];
  // The same tests under a new name, on a slow run.
  assert.equal(spent([old, changed("new", { added: true, net: 9 })], [["new", 88]], renames), 0);
  // Tests moved out of a T3 file are Scient's from now on.
  assert.equal(spent([changed("new", { added: true, net: 9 })], [["new", 88]], renames), 88);
  const split = (rest) =>
    spent(
      [changed("heavy", { net: -5 }), changed("new", { added: true, net: 5 })],
      [
        ["heavy", rest],
        ["new", 30],
      ],
    );
  assert.equal(split(12), 0);
  assert.equal(split(42), 30);
});

test("reports a changed test that no shard timed, unless its suite was not run", () => {
  const files = [
    changed("new", { added: true }),
    changed("gone", { deleted: true }),
    { ...changed("x"), path: "packages/shared/src/x.test.ts" },
  ];
  const untimed = (ran) =>
    timeFiles(files, { seconds: new Map(), weights, ran: { web: ran, server: ran } }).untimed;
  assert.deepEqual(untimed(true), [web("new")]);
  assert.deepEqual(untimed(false), []);
});

test("scales a shard on a slow runner back to the recorded weights", () => {
  const result = (path, seconds) => ({
    name: `/runner/repo/${web(path)}`,
    startTime: 0,
    endTime: seconds * 1_000,
  });
  // Every recorded file took twice its usual time.
  const testResults = [result("steady", 4), result("heavy", 84), result("new", 60)];
  const seconds = measuredSeconds([{ suite: "web", report: { testResults } }], weights);
  assert.equal(seconds.get(web("new")), 30);
});

test("a file without times is unknown, unless every test in it was skipped", () => {
  const seconds = (status) => {
    const testResults = [
      { name: `/repo/${web("new")}`, startTime: 5, assertionResults: [{ status }] },
    ];
    return measuredSeconds([{ suite: "web", report: { testResults } }], weights).get(web("new"));
  };
  assert.equal(seconds("passed"), undefined);
  assert.equal(seconds("skipped"), 0);
});

test("an exception needs both the label and a written reason", () => {
  const body = "Fixes it.\n\nTest growth: each case is a sign-in page that broke before.\n";
  const accepted = (labels, text) => exception({ labels, body: text }).accepted;
  assert.equal(accepted([LABEL], body), true);
  assert.equal(accepted([], body), false);
  for (const text of ["Fixes it.", "Test growth: ok", "Test growth: <why these tests>", null])
    assert.equal(accepted([LABEL], text), false, String(text));
});

test("the time limit never fails the job for cases, nor the case limit for time", () => {
  const files = [{ path: "a.test.ts", net: LIMITS.freeCases + 1, seconds: LIMITS.seconds + 1 }];
  const problems = (parts) => judge({ files, sourceLines: 0, parts }).problems;
  assert.match(problems(["cases"]).join("\n"), /^It adds \d+ test cases[^\n]*$/);
  assert.match(problems(["time"]).join("\n"), /^Its tests add \d+ s[^\n]*$/);
  assert.deepEqual(problems(["cases", "time"]), [...problems(["cases"]), ...problems(["time"])]);
});

test("names a shard whose files outgrew their weights, not one on a slow runner", () => {
  const shard = (number, factor, extra = []) => ({
    suite: "web",
    shard: number,
    report: {
      testResults: [
        ...["steady", "heavy", "grew", "gone"].map((name) => [
          name,
          weights.get(web(name)) * factor,
        ]),
        ...extra,
      ].map(([name, seconds]) => ({
        name: `/runner/${web(name)}`,
        startTime: 0,
        endTime: seconds * 1_000,
      })),
    },
  });
  assert.deepEqual(shardDrift([shard(1, 1), shard(2, 1.9), shard(3, 1)], weights), []);
  const drift = shardDrift([shard(1, 1), shard(2, 1), shard(3, 1, [["new", 60]])], weights);
  assert.deepEqual(
    drift.map(({ shard: number }) => number),
    [3],
  );
});
