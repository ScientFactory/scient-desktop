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
  f.needs.test_web_reused.result = "skipped";
  assert.ok(failures(f).some((error) => error.includes("test_web_reused")));
  f.needs.test_web_reused.result = "success";
  f.needs.queue_ci.result = "failure";
  assert.ok(failures(f).some((error) => error.includes("lint: skipped")));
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
