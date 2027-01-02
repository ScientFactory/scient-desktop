const assert = require("node:assert/strict");
const test = require("node:test");
const { GATED, JOBS, jobFailures } = require("./ci-check.cjs");

function normal(eventName = "pull_request") {
  const needs = Object.fromEntries(JOBS.map((job) => [job, { result: "success", outputs: {} }]));
  return { needs, eventName };
}
const failures = (f) => jobFailures(f.needs, f.eventName);

test("all events require successful applicable jobs and permit only expected housekeeping skips", () => {
  for (const event of ["pull_request", "push", "schedule"]) {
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
      const { [job]: _, ...others } = f.needs;
      assert.deepEqual(failures({ ...f, needs: others }), [`${job}: missing`], event);
    }
    f.needs.fork_archives.result = "skipped";
    assert.ok(failures(f).includes("fork_archives: skipped without a reason"), event);
  }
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

test("false change outputs cannot excuse missing lint, test or build lanes", () => {
  for (const event of ["pull_request", "push", "schedule"]) {
    for (const job of ["lint", "build", "test", "test_web", "test_server"]) {
      const f = normal(event);
      for (const key of ["typecheck", "build", "test", "test_web", "test_server"])
        f.needs.changes.outputs[key] = "false";
      f.needs[job].result = "skipped";
      assert.ok(failures(f).includes(`${job}: skipped without a reason`), `${event}: ${job}`);
    }
  }
});

test("main accepts no skipped lane, and unknown and missing jobs fail closed", () => {
  const f = normal("push");
  f.needs.test_server.result = "skipped";
  f.needs.changes.outputs.test_server = "false";
  assert.ok(failures(f).some((error) => error.includes("test_server")));
  f.needs.new_lane = { result: "success" };
  assert.ok(failures(f).includes("Unknown CI job: new_lane"));
  delete f.needs.build;
  assert.ok(failures(f).includes("build: missing"));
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

test("the nightly run accepts no skipped lane", () => {
  const f = normal("schedule");
  assert.deepEqual(failures(f), []);
  for (const job of Object.keys(GATED)) {
    const g = normal("schedule");
    g.needs[job].result = "skipped";
    for (const key of GATED[job]) g.needs.changes.outputs[key] = "false";
    assert.ok(failures(g).includes(`${job}: skipped without a reason`), job);
  }
});

test("only plain test-lane failures are quarantine candidates", () => {
  const { quarantineCandidate } = require("./ci-check.cjs");
  const f = normal();
  assert.equal(quarantineCandidate(f.needs, failures(f)), false);
  f.needs.test_web.result = "failure";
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
});
