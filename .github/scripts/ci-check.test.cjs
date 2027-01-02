const assert = require("node:assert/strict");
const test = require("node:test");
const { GATED, JOBS, jobFailures } = require("./ci-check.cjs");

function normal(eventName = "pull_request", qualifyingPr = true) {
  const needs = Object.fromEntries(
    [...JOBS, "qualification"].map((job) => [job, { result: "success", outputs: {} }]),
  );
  if (eventName !== "merge_group" && eventName !== "push") needs.queue_ci.result = "skipped";
  if (eventName === "push" || eventName === "schedule" || !qualifyingPr)
    needs.qualification.result = "skipped";
  for (const job of ["test_web_reused", "test_server_reused", "stable_contexts_reused"])
    needs[job].result = "skipped";
  return { needs, options: { eventName, qualifyingPr } };
}
const failures = (f) => jobFailures(f.needs, f.options);

test("all events require successful applicable jobs and permit only expected housekeeping skips", () => {
  for (const event of ["pull_request", "merge_group", "push"]) {
    const f = normal(event);
    assert.deepEqual(failures(f), []);
    for (const job of Object.keys(f.needs)) {
      const original = f.needs[job].result;
      for (const result of ["failure", "cancelled", "unknown"]) {
        f.needs[job].result = result;
        assert.ok(
          failures(f).some((error) => error.includes(job)),
          `${event}: ${job}: ${result}`,
        );
      }
      f.needs[job].result = original;
    }
    f.needs.fork_archives.result = "skipped";
    assert.ok(failures(f).includes("fork_archives: skipped without a reason"), event);
  }
  assert.deepEqual(failures(normal("pull_request", false)), []);
});

test("every conditional lane needs explicit false outputs from a successful Changes job", () => {
  for (const [job, keys] of Object.entries(GATED)) {
    const f = normal();
    f.needs[job].result = "skipped";
    assert.ok(failures(f).some((error) => error.includes(job)));
    for (const key of keys) f.needs.changes.outputs[key] = "false";
    assert.deepEqual(failures(f), []);
    for (const key of keys) {
      f.needs.changes.outputs[key] = "true";
      assert.ok(failures(f).some((error) => error.includes(job)));
      f.needs.changes.outputs[key] = "false";
    }
    f.needs.changes.result = "failure";
    assert.ok(failures(f).some((error) => error.includes(`${job}: skipped`)));
  }
});

test("only exact queue reuse can suppress unconditional suites and requires reporters", () => {
  const f = normal("merge_group");
  for (const job of [
    "changes",
    "lint",
    "build",
    "test",
    "test_web",
    "test_server",
    ...Object.keys(GATED),
  ])
    f.needs[job].result = "skipped";
  f.needs.queue_ci.outputs = {
    reused: "true",
    web_reports: "true",
    server_reports: "true",
    overleaf_windows: "true",
  };
  for (const job of ["test_web_reused", "test_server_reused", "stable_contexts_reused"])
    f.needs[job].result = "success";
  assert.deepEqual(failures(f), []);
  // Archive provenance runs even when everything else is reused.
  f.needs.fork_archives.result = "skipped";
  assert.ok(failures(f).some((error) => error.includes("fork_archives: skipped")));
  f.needs.fork_archives.result = "success";
  f.needs.test_web_reused.result = "skipped";
  assert.ok(failures(f).some((error) => error.includes("test_web_reused")));
  f.needs.test_web_reused.result = "success";
  f.needs.queue_ci.result = "failure";
  assert.ok(failures(f).some((error) => error.includes("lint: skipped")));
});

test("false change outputs cannot excuse missing test/build lanes", () => {
  for (const event of ["pull_request", "merge_group", "push"]) {
    for (const job of ["build", "test", "test_web", "test_server"]) {
      const f = normal(event);
      for (const key of ["typecheck", "build", "test", "test_web", "test_server"])
        f.needs.changes.outputs[key] = "false";
      f.needs[job].result = "skipped";
      assert.ok(failures(f).includes(`${job}: skipped without a reason`), `${event}: ${job}`);
    }
  }
});

test("main reuses only confirmed exact queue qualification; unknown and missing jobs fail closed", () => {
  const reusedPush = normal("push");
  for (const job of [
    "changes",
    "lint",
    "build",
    "test",
    "test_web",
    "test_server",
    "overleaf_windows",
    ...Object.keys(GATED),
  ])
    reusedPush.needs[job].result = "skipped";
  for (const job of ["test_web_reused", "test_server_reused", "stable_contexts_reused"])
    reusedPush.needs[job].result = "success";
  reusedPush.needs.queue_ci.outputs = {
    reused: "true",
    web_reports: "true",
    server_reports: "true",
    overleaf_windows: "true",
  };
  assert.deepEqual(failures(reusedPush), []);
  reusedPush.needs.queue_ci.result = "failure";
  assert.ok(failures(reusedPush).some((error) => error.includes("lint: skipped")));
  const f = normal("push");
  f.needs.queue_ci.outputs.reused = "false";
  f.needs.lint.result = "skipped";
  assert.ok(failures(f).some((error) => error.includes("lint")));
  f.needs.test_server.result = "skipped";
  f.needs.changes.outputs.test_server = "false";
  assert.ok(failures(f).some((error) => error.includes("test_server")));
  f.needs.new_lane = { result: "success" };
  assert.ok(failures(f).includes("Unknown CI job: new_lane"));
  delete f.needs.build;
  assert.ok(failures(f).includes("build: missing"));
});

test("the gate CLI requires the main PR receipt using the workflow's environment flag", () => {
  const { spawnSync } = require("node:child_process");
  const path = require("node:path");
  const f = normal();
  f.needs.qualification.result = "skipped";
  for (const qualifying of ["true", "false"]) {
    const result = spawnSync(process.execPath, [path.join(__dirname, "ci-check.cjs")], {
      env: {
        ...process.env,
        RESULTS: JSON.stringify(f.needs),
        GITHUB_EVENT_NAME: "pull_request",
        QUALIFYING_PR: qualifying,
      },
      encoding: "utf8",
    });
    assert.equal(result.status, qualifying === "true" ? 1 : 0, result.stderr);
  }
});

test("CI refuses missing native analyzers instead of accepting SwiftLint's optional local skip", (t) => {
  const fs = require("node:fs");
  const os = require("node:os");
  const path = require("node:path");
  const { spawnSync } = require("node:child_process");
  const source = fs.readFileSync(path.join(__dirname, "../workflows/ci.yml"), "utf8");
  const block = source.match(
    /- name: Verify mobile native static analysis tools\n        run: \|\n((?: {10}.*\n)+)/,
  )?.[1];
  assert.ok(block, "CI must preserve the mandatory analyzer preflight");
  const script = block
    .split("\n")
    .map((line) => line.slice(10))
    .join("\n");
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "ci-analyzer-tools-"));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  const tools = ["swiftlint", "ktlint", "detekt"];
  for (const missing of [null, ...tools]) {
    for (const tool of tools) {
      const file = path.join(directory, tool);
      fs.rmSync(file, { force: true });
      if (tool !== missing) fs.writeFileSync(file, "#!/bin/sh\nexit 0\n", { mode: 0o700 });
    }
    const restrictPath =
      'if command -v cygpath >/dev/null; then PATH="$(cygpath -u "$1")"; else PATH="$1"; fi\n';
    const result = spawnSync("bash", ["-c", restrictPath + script, "ci-analyzers", directory], {
      encoding: "utf8",
    });
    assert.equal(result.status, missing === null ? 0 : 1, result.stderr);
  }
});

test("Windows Overleaf runs unless exact reuse carries its verified pass", () => {
  for (const event of ["pull_request", "merge_group"]) {
    const f = normal(event);
    if (event === "merge_group") {
      f.needs.queue_ci.outputs = { reused: "true", web_reports: "true", server_reports: "true" };
      for (const job of ["test_web_reused", "test_server_reused", "stable_contexts_reused"])
        f.needs[job].result = "success";
    }
    for (const result of ["skipped", "failure", "cancelled"]) {
      f.needs.overleaf_windows.result = result;
      assert.ok(failures(f).some((error) => error.startsWith("overleaf_windows:")));
    }
    delete f.needs.overleaf_windows;
    assert.ok(failures(f).includes("overleaf_windows: missing"));
  }
  const f = normal("merge_group");
  for (const job of ["test_web_reused", "test_server_reused", "stable_contexts_reused"])
    f.needs[job].result = "success";
  f.needs.overleaf_windows.result = "skipped";
  for (const job of [
    "changes",
    "lint",
    "build",
    "test",
    "test_web",
    "test_server",
    ...Object.keys(GATED),
  ])
    f.needs[job].result = "skipped";
  f.needs.queue_ci.outputs = { reused: "true", web_reports: "true", server_reports: "true" };
  assert.ok(failures(f).includes("overleaf_windows: skipped without a reason"));
  f.needs.queue_ci.outputs.overleaf_windows = "false";
  assert.ok(failures(f).includes("overleaf_windows: skipped without a reason"));
  f.needs.queue_ci.outputs.overleaf_windows = "true";
  assert.deepEqual(failures(f), []);
  // A reuse claim that did not succeed never excuses the skip.
  f.needs.queue_ci.result = "failure";
  assert.ok(failures(f).some((error) => error.startsWith("overleaf_windows: skipped")));
});

test("the nightly run qualifies every lane fresh and cannot claim reuse", () => {
  const f = normal("schedule");
  assert.deepEqual(failures(f), []);
  for (const job of Object.keys(GATED)) {
    const g = normal("schedule");
    g.needs[job].result = "skipped";
    for (const key of GATED[job]) g.needs.changes.outputs[key] = "false";
    assert.ok(failures(g).includes(`${job}: skipped without a reason`), job);
  }
  f.needs.queue_ci = {
    result: "success",
    outputs: { reused: "true", web_reports: "true", server_reports: "true" },
  };
  f.needs.lint.result = "skipped";
  assert.ok(failures(f).includes("lint: skipped without a reason"));
});

test("only plain test-lane failures are quarantine candidates", () => {
  const { quarantineCandidate } = require("./ci-check.cjs");
  const f = normal("merge_group");
  f.needs.queue_ci.outputs = { reused: "false" };
  assert.equal(quarantineCandidate(f.needs, failures(f)), false);
  f.needs.test_web.result = "failure";
  f.needs.qualification.result = "failure";
  assert.equal(quarantineCandidate(f.needs, failures(f)), true);
  for (const [job, result] of [
    ["build", "failure"],
    ["lint", "failure"],
    ["changes", "failure"],
    ["mobile_native_static_analysis", "failure"],
    ["test_server", "cancelled"],
  ]) {
    const g = structuredClone(f);
    g.needs[job].result = result;
    assert.equal(quarantineCandidate(g.needs, failures(g)), false, `${job}: ${result}`);
  }
  const receiptOnly = normal("merge_group");
  receiptOnly.needs.queue_ci.outputs = { reused: "false" };
  receiptOnly.needs.qualification.result = "failure";
  assert.equal(quarantineCandidate(receiptOnly.needs, failures(receiptOnly)), false);
});
