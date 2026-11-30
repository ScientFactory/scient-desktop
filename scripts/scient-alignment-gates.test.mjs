import * as NodeAssert from "node:assert/strict";
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodeModule from "node:module";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeURL from "node:url";
import { afterEach, test, vi } from "vite-plus/test";
import {
  acquireGatesLock,
  baselinePath,
  claimGatesSlot,
  commandEnvFor,
  main,
  serverWorkers,
} from "./scient-alignment-gates.mjs";

const cli = NodeURL.fileURLToPath(new URL("./scient-alignment-gates.mjs", import.meta.url));
const directories = [];
afterEach(() => {
  for (const directory of directories.splice(0))
    NodeFS.rmSync(directory, { recursive: true, force: true });
});

// A fake pnpm: lint fails, the smoke step uses its home unless told not to, and
// any leaked host variable fails the step that sees it.
const fakePnpm = `
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
const args = process.argv.slice(2);
if (args[0] === "--version") { console.log("11.10.0"); process.exit(0); }
if (process.env.ELECTRON_RUN_AS_NODE || process.env.SCIENT_ANALYTICS_ENABLED) process.exit(9);
if (args.includes("lint")) process.exit(1);
if (args.includes("test:desktop-smoke") && !process.env.FAKE_SMOKE_IGNORES_HOME) {
  NodeFS.mkdirSync(NodePath.join(process.env.SCIENT_NEXT_HOME, "dev"), { recursive: true });
  NodeFS.writeFileSync(NodePath.join(process.env.SCIENT_NEXT_HOME, "dev", "state"), "");
}
if (process.env.FAKE_CALLS) NodeFS.appendFileSync(process.env.FAKE_CALLS, JSON.stringify(args) + "\\n");
if (process.env.FAKE_TEMP_RECORD) NodeFS.appendFileSync(process.env.FAKE_TEMP_RECORD, JSON.stringify({ args: args.join(" "), tmp: process.env.TMPDIR, home: process.env.SCIENT_NEXT_HOME, t3Home: process.env.T3CODE_HOME }) + "\\n");
const list = (name) => (process.env[name] ?? "").split(",").filter(Boolean);
if (args[0] === "-r" && args[1] === "ls") {
  const packages = ["a", "b", "untested"].map((name) => ({ name, path: NodePath.resolve("packages", name) }));
  console.log(JSON.stringify([{ name: "root", path: process.cwd() }, ...packages]));
}
const filter = args[args.indexOf("--filter") + 1];
if (args.includes("test") && filter === "!t3" && process.env.FAKE_PLAN_RECORD) {
  const { spawnSync } = await import("node:child_process");
  const result = spawnSync(process.execPath, [process.env.FAKE_VP_CLI, "run", "--dry-run", "--json", ...args.slice(3)], { encoding: "utf8" });
  if (result.status !== 0) {
    process.stderr.write(result.stderr);
    process.exit(result.status ?? 1);
  }
  NodeFS.writeFileSync(process.env.FAKE_PLAN_RECORD, result.stdout);
}
if (args.includes("test") && filter === "!t3" && list("FAKE_FAILING_PACKAGES").length) {
  // vp's summary: the failing package ran to its failure and "a" was cancelled.
  if (!process.env.FAKE_NO_SUMMARY) {
    const failed = (exit_code) => ({ Spawned: { outcome: { Failed: { exit_code } } } });
    const code = Number(process.env.FAKE_FAIL_CODE ?? 1);
    const tasks = list("FAKE_FAILING_PACKAGES").map((name) => ({ package_name: name, task_name: "test", result: failed(code) }));
    tasks.push({ package_name: "a", task_name: "test", result: failed(137) });
    const dir = NodePath.join(process.env.VITE_CACHE_PATH, "v18");
    NodeFS.mkdirSync(dir, { recursive: true });
    NodeFS.writeFileSync(NodePath.join(dir, "last-summary.json"), JSON.stringify({ tasks, exit_code: 1 }));
  }
  process.exit(1);
}
if (process.env.FAKE_PASS_ALONE && args.includes("test")) process.exit(0);
if (args.includes("test") && list("FAKE_FAILING_PACKAGES").includes(filter)) process.exit(1);
if (args.includes("test") && filter === "t3") {
  const report = args.find((arg) => arg.startsWith("--outputFile.json=")).slice(18);
  const requested = args.filter((arg) => arg.endsWith(".test.ts"));
  const failing = args.includes("--fileParallelism")
    ? list("FAKE_SERVER_FAILS_IN_PARALLEL")
    : list("FAKE_SERVER_FAILS_ALONE").filter((file) => requested.includes(file));
  const loadErrors = list("FAKE_SERVER_FILE_ERRORS");
  // A full run always reports at least one file; a targeted one, the files it was given.
  const files = requested.length ? requested : ["src/passing.test.ts"];
  const testResults = [...new Set([...files, ...failing, ...loadErrors])].map((file) => ({
    name: NodePath.resolve("apps/server", file),
    status: failing.includes(file) || loadErrors.includes(file) ? "failed" : "passed",
    assertionResults: failing.includes(file)
      ? [{ status: "failed", fullName: "fails", failureMessages: [process.env.FAKE_FAILURE ?? "AssertionError: expected"] }]
      : [],
    ...(loadErrors.includes(file) ? { message: "Failed to load the file" } : {}),
  }));
  NodeFS.writeFileSync(report, JSON.stringify({ testResults: process.env.FAKE_EMPTY_REPORT ? [] : testResults }));
  const outcome = process.env.SCIENT_VITEST_RUN_OUTCOME;
  const unhandled = list("FAKE_UNHANDLED_ERRORS");
  if (outcome && !process.env.FAKE_NO_OUTCOME) {
    const failed = failing.length || loadErrors.length || unhandled.length;
    const suiteErrors = list("FAKE_SUITE_ERRORS").map((file) => ({ file: NodePath.resolve("apps/server", file), message: "afterAll failed" }));
    NodeFS.writeFileSync(outcome, JSON.stringify({ reason: failed ? "failed" : "passed", unfinished: [], unhandledErrors: unhandled, suiteErrors }));
  }
  if (failing.length || loadErrors.length || unhandled.length || process.env.FAKE_EXIT_1) process.exit(1);
}
`;

function fixture() {
  const cwd = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "scient-gates-"));
  directories.push(cwd);
  const git = (...args) => NodeChildProcess.execFileSync("git", args, { cwd, encoding: "utf8" });
  git("init", "--quiet", "--initial-branch=main");
  git("config", "core.hooksPath", NodePath.join(cwd, "no-hooks"));
  NodeFS.writeFileSync(NodePath.join(cwd, "file.txt"), "content\n");
  NodeFS.writeFileSync(
    NodePath.join(cwd, "package.json"),
    JSON.stringify({
      name: "gates-fixture-root",
      private: true,
      scripts: { test: "vp run -r test" },
    }),
  );
  for (const [name, scripts] of [
    ["a", { test: "node -e '0'" }],
    ["b", { test: "node -e '0'" }],
    ["untested", {}],
  ]) {
    NodeFS.mkdirSync(NodePath.join(cwd, "packages", name), { recursive: true });
    NodeFS.writeFileSync(
      NodePath.join(cwd, "packages", name, "package.json"),
      JSON.stringify({ name, scripts }),
    );
  }
  git("add", ".");
  git("-c", "user.name=Gates", "-c", "user.email=gates@example.invalid", "commit", "-qm", "base");
  // The candidate is origin/main unless a test moves it.
  git("update-ref", "refs/remotes/origin/main", "HEAD");
  const bin = NodePath.join(cwd, "..", `${NodePath.basename(cwd)}-bin`);
  directories.push(bin);
  NodeFS.mkdirSync(bin);
  NodeFS.writeFileSync(NodePath.join(bin, "fake-pnpm.mjs"), fakePnpm);
  NodeFS.writeFileSync(
    NodePath.join(bin, "pnpm"),
    `#!/bin/sh\nexec "${process.execPath}" "${NodePath.join(bin, "fake-pnpm.mjs")}" "$@"\n`,
    { mode: 0o755 },
  );
  NodeFS.writeFileSync(
    NodePath.join(bin, "pnpm.cmd"),
    `@"${process.execPath}" "%~dp0fake-pnpm.mjs" %*\r\n`,
  );
  return { cwd, bin, git };
}

function run({ cwd, bin }, args, env = {}) {
  const pathKey = Object.keys(process.env).find((key) => key.toUpperCase() === "PATH") ?? "PATH";
  const result = NodeChildProcess.spawnSync(process.execPath, [cli, ...args], {
    cwd,
    encoding: "utf8",
    env: {
      ...process.env,
      [pathKey]: `${bin}${NodePath.delimiter}${process.env[pathKey]}`,
      ELECTRON_RUN_AS_NODE: "1",
      SCIENT_ANALYTICS_ENABLED: "true",
      ...env,
    },
  });
  const resultsPath = /Results: (.+results\.json)/u.exec(result.stdout)?.[1];
  const record = resultsPath ? JSON.parse(NodeFS.readFileSync(resultsPath, "utf8")) : null;
  if (resultsPath) directories.push(NodePath.dirname(resultsPath));
  return { ...result, record, statuses: record?.gates.map((gate) => [gate.id, gate.status]) };
}

test("one failing gate does not stop the rest, and host variables never reach a gate", () => {
  const result = run(fixture(), ["--tests"]);
  NodeAssert.equal(result.status, 1, result.stderr);
  NodeAssert.deepEqual(result.statuses, [
    ["fmt", "passed"],
    ["lint", "failed"],
    ["knip", "passed"],
    ["typecheck", "passed"],
    ["test", "passed"],
    ["build", "passed"],
    ["smoke", "passed"],
    ["brand", "passed"],
    ["diff-index", "passed"],
    ["diff-worktree", "passed"],
  ]);
  NodeAssert.equal(
    result.record.gates.find((gate) => gate.id === "knip").command,
    "pnpm run knip:check",
  );
  NodeAssert.equal(
    result.record.gates.find((gate) => gate.id === "typecheck").command,
    "pnpm run typecheck",
  );
  NodeAssert.equal(result.record.pnpm, "11.10.0");
  NodeAssert.equal(result.record.dirty, false);
  NodeAssert.match(result.stdout, /\| lint \| failed, \d+ s \|/u);
  NodeAssert.match(result.stdout, /Failed: lint/u);
});

test("the real task plan selects each child suite once and keeps the server separate", () => {
  const gates = fixture();
  NodeFS.writeFileSync(
    NodePath.join(gates.cwd, "pnpm-workspace.yaml"),
    "packages:\n  - packages/*\n  - apps/*\n",
  );
  const server = NodePath.join(gates.cwd, "apps", "server");
  NodeFS.mkdirSync(server, { recursive: true });
  NodeFS.writeFileSync(
    NodePath.join(server, "package.json"),
    JSON.stringify({ name: "t3", scripts: { test: "node -e '0'" } }),
  );
  const planPath = NodePath.join(gates.bin, "plan.json");
  const require = NodeModule.createRequire(import.meta.url);
  const vp = NodePath.join(
    NodePath.dirname(require.resolve("vite-plus/package.json")),
    "bin",
    "vp",
  );
  const result = run(gates, ["--only", "test", "--tests"], {
    FAKE_PLAN_RECORD: planPath,
    FAKE_VP_CLI: vp,
  });
  NodeAssert.equal(
    result.status,
    0,
    result.stdout +
      result.stderr +
      (result.record?.gates[0].log ? NodeFS.readFileSync(result.record.gates[0].log, "utf8") : ""),
  );
  const { plan } = JSON.parse(NodeFS.readFileSync(planPath, "utf8"));
  NodeAssert.deepEqual(Object.keys(plan).sort(), ["packages/a#test", "packages/b#test"]);
  NodeAssert.match(
    result.record.gates[0].command,
    /--filter !gates-fixture-root --concurrency-limit 1 test;/u,
  );
});

test.each([
  ["vp's summary", {}, ["!t3", "a", "t3"], ["a"], ["b"]],
  ["a crash in the summary", { FAKE_FAIL_CODE: "134" }, ["!t3", "a", "t3"], ["a"], ["b"]],
  ["no summary", { FAKE_NO_SUMMARY: "1" }, ["!t3", "a", "b", "t3"], ["a", "b"], ["b"]],
  [
    "no summary and passes alone",
    { FAKE_NO_SUMMARY: "1", FAKE_PASS_ALONE: "1" },
    ["!t3", "a", "b", "t3"],
    ["a", "b"],
    ["(the aggregate failed, yet no package failed on its own)"],
  ],
])(
  "with %s, packages the aggregate did not finish rerun alone and the server still runs",
  (_name, extra, expectedFilters, rerun, failedPackages) => {
    const gates = fixture();
    const env = { FAKE_FAILING_PACKAGES: "b", FAKE_CALLS: NodePath.join(gates.bin, "calls.jsonl") };
    const result = run(gates, ["--only", "test", "--tests", "--server-workers", "3"], {
      ...env,
      ...extra,
    });
    NodeAssert.equal(result.status, 1, result.stderr);
    NodeAssert.deepEqual(result.record.gates[0].tests.packagesFailed, failedPackages);
    NodeAssert.deepEqual(result.record.gates[0].tests.packagesRerun, rerun);
    const calls = NodeFS.readFileSync(env.FAKE_CALLS, "utf8").trim().split("\n").map(JSON.parse);
    const filters = calls.filter((args) => args.includes("--filter")).map((args) => args[4]);
    NodeAssert.deepEqual(filters, expectedFilters);
    const aggregateCall = calls.find((args) => args[4] === "!t3");
    NodeAssert.deepEqual(aggregateCall.slice(7), ["--concurrency-limit", "1", "test"]);
    NodeAssert.ok(calls.at(-1).includes("--maxWorkers=3"));
    NodeAssert.match(result.stdout, /server \d+ s, 3 files at a time; failed packages: .+; rerun/u);
  },
);

test("a failed server file runs once more alone, and the gate fails either way", () => {
  const result = run(fixture(), ["--only", "test", "--tests", "--server-workers", "4"], {
    FAKE_SERVER_FAILS_IN_PARALLEL: "src/flaky.test.ts,src/broken.test.ts",
    FAKE_SERVER_FAILS_ALONE: "src/broken.test.ts",
  });
  NodeAssert.equal(result.status, 1, result.stderr);
  const { server } = result.record.gates[0].tests;
  NodeAssert.deepEqual(server.failedAgainAlone, ["src/broken.test.ts"]);
  NodeAssert.deepEqual(server.passedWhenRerunAlone, ["src/flaky.test.ts"]);
  NodeAssert.match(
    result.stdout,
    /failed again alone: src\/broken\.test\.ts; passed when rerun alone \(load, or a race with other files\): src\/flaky\.test\.ts \|/u,
  );
});

const baselineOf = ({ cwd }) => baselinePath(NodePath.join(cwd, ".git"));
const id = (file, kind = "AssertionError") => `${file} > fails :: ${kind}`;
const writeBaseline = (gates, failures, change = {}) => {
  NodeFS.mkdirSync(NodePath.dirname(baselineOf(gates)), { recursive: true });
  NodeFS.writeFileSync(
    baselineOf(gates),
    JSON.stringify({
      head: gates.git("rev-parse", "HEAD").trim(),
      // Recorded when the fixture's commit was made, moments ago.
      recordedAt: gates.git("log", "-1", "--format=%cI").trim(),
      failures,
      ...change,
    }),
  );
};

test("a baseline from origin/main records every failure of the suite, without reruns", () => {
  const gates = fixture();
  const calls = NodePath.join(gates.bin, "calls.jsonl");
  const result = run(
    gates,
    ["--only", "test", "--tests", "--server-workers", "4", "--record-baseline"],
    { FAKE_SERVER_FAILS_IN_PARALLEL: "src/known.test.ts,src/flaky.test.ts", FAKE_CALLS: calls },
  );
  NodeAssert.equal(result.status, 0, result.stdout + result.stderr);
  const baseline = JSON.parse(NodeFS.readFileSync(baselineOf(gates), "utf8"));
  NodeAssert.deepEqual(baseline.failures, [id("src/flaky.test.ts"), id("src/known.test.ts")]);
  NodeAssert.equal(baseline.head, result.record.head);
  NodeAssert.match(result.stdout, /baseline recorded: 2 failure/u);
  NodeAssert.ok(!NodeFS.readFileSync(calls, "utf8").includes("--no-file-parallelism"));
});

test("a baseline is recorded only from a clean checkout of origin/main", () => {
  const dirty = fixture();
  NodeFS.writeFileSync(NodePath.join(dirty.cwd, "file.txt"), "changed\n");
  const fromDirty = run(dirty, ["--only", "test", "--tests", "--record-baseline"]);
  NodeAssert.equal(fromDirty.status, 2);
  NodeAssert.match(fromDirty.stderr, /clean checkout of origin\/main/u);

  const branch = fixture();
  branch.git(
    "-c",
    "user.name=G",
    "-c",
    "user.email=g@example.invalid",
    "commit",
    "-qm",
    "x",
    "--allow-empty",
  );
  const fromBranch = run(branch, ["--only", "test", "--tests", "--record-baseline"]);
  NodeAssert.equal(fromBranch.status, 2);
  NodeAssert.match(fromBranch.stderr, /clean checkout of origin\/main/u);
  NodeAssert.ok(!NodeFS.existsSync(baselineOf(branch)));
});

test("failures known on main pass the gate; new ones block even when they pass alone", () => {
  const gates = fixture();
  const calls = NodePath.join(gates.bin, "calls.jsonl");
  writeBaseline(gates, [id("src/known.test.ts"), id("src/fixed.test.ts")]);
  const known = run(gates, ["--only", "test", "--tests", "--server-workers", "4"], {
    FAKE_SERVER_FAILS_IN_PARALLEL: "src/known.test.ts",
    FAKE_CALLS: calls,
  });
  NodeAssert.equal(known.status, 0, known.stdout);
  const { baseline } = known.record.gates[0].tests;
  NodeAssert.deepEqual(baseline.knownOnMain, [id("src/known.test.ts")]);
  NodeAssert.deepEqual(baseline.notFailingHere, [id("src/fixed.test.ts")]);
  NodeAssert.ok(
    !NodeFS.readFileSync(calls, "utf8").includes("--no-file-parallelism"),
    "a known failure is not rerun",
  );
  NodeAssert.match(known.stdout, /no new failures; also failing on main/u);

  const fresh = run(gates, ["--only", "test", "--tests", "--server-workers", "4"], {
    FAKE_SERVER_FAILS_IN_PARALLEL: "src/known.test.ts,src/broken.test.ts,src/loaded.test.ts",
    FAKE_SERVER_FAILS_ALONE: "src/broken.test.ts",
  });
  NodeAssert.equal(fresh.status, 1);
  const labels = fresh.record.gates[0].tests.baseline;
  NodeAssert.deepEqual(labels.new, [id("src/broken.test.ts"), id("src/loaded.test.ts")]);
  const { server } = fresh.record.gates[0].tests;
  NodeAssert.deepEqual(server.failedAgainAlone, ["src/broken.test.ts"]);
  NodeAssert.deepEqual(server.passedWhenRerunAlone, ["src/loaded.test.ts"]);

  // Alone it passes, but the suite failed it: load, or a race this branch added.
  const onlyAlone = run(gates, ["--only", "test", "--tests", "--server-workers", "4"], {
    FAKE_SERVER_FAILS_IN_PARALLEL: "src/known.test.ts,src/loaded.test.ts",
  });
  NodeAssert.equal(onlyAlone.status, 1, onlyAlone.stdout);
  NodeAssert.deepEqual(onlyAlone.record.gates[0].tests.baseline.new, [id("src/loaded.test.ts")]);
});

test.each([
  ["an error outside any test", { FAKE_UNHANDLED_ERRORS: "boom" }, /error outside any test: boom/u],
  ["a missing run outcome", { FAKE_NO_OUTCOME: "1" }, /Vitest wrote no run outcome/u],
  [
    "a suite hook error",
    { FAKE_SUITE_ERRORS: "src/known.test.ts" },
    /error in a file or suite hook: src\/known\.test\.ts: afterAll failed/u,
  ],
  [
    "a known test failing another way",
    { FAKE_FAILURE: "Error: Test timed out in 5000ms." },
    /new failures: src\/known\.test\.ts > fails :: timeout/u,
  ],
  ["an empty report", { FAKE_EMPTY_REPORT: "1" }, /no readable report of any test file/u],
  [
    "a file that failed to load",
    { FAKE_SERVER_FILE_ERRORS: "src/known.test.ts" },
    /new failures: src\/known\.test\.ts > \(file error\)/u,
  ],
])("%s blocks the gate even when every failed test is known on main", (_name, env, message) => {
  const gates = fixture();
  writeBaseline(gates, [id("src/known.test.ts"), "src/known.test.ts > (file error) :: file"]);
  const result = run(gates, ["--only", "test", "--tests", "--server-workers", "4"], {
    FAKE_SERVER_FAILS_IN_PARALLEL: "src/known.test.ts",
    ...env,
  });
  NodeAssert.equal(result.status, 1, result.stdout);
  NodeAssert.match(result.stdout, message);
});

test("a failed exit that the report does not account for blocks, baseline or not", () => {
  const gates = fixture();
  writeBaseline(gates, [id("src/known.test.ts")]);
  const result = run(gates, ["--only", "test", "--tests", "--server-workers", "4"], {
    FAKE_EXIT_1: "1",
  });
  NodeAssert.equal(result.status, 1, result.stdout);
  NodeAssert.match(result.stdout, /the server suite exited 1 without a failure in its report/u);
});

test.each([
  ["older than seven days", { recordedAt: "2000-01-01T00:00:00.000Z" }, /record it again/u],
  [
    "from a commit outside the candidate's history",
    { head: "0".repeat(40) },
    /not in this candidate's history/u,
  ],
])("a baseline %s is not used", (_name, change, reason) => {
  const gates = fixture();
  writeBaseline(gates, [id("src/known.test.ts")], change);
  const result = run(gates, ["--only", "test", "--tests", "--server-workers", "4"], {
    FAKE_SERVER_FAILS_IN_PARALLEL: "src/known.test.ts",
  });
  NodeAssert.equal(result.status, 1, result.stdout);
  NodeAssert.match(result.stdout, reason);
  NodeAssert.equal(result.record.gates[0].tests.baseline, undefined);
});

test("recording a baseline on Windows needs the test gate to run there", () => {
  const { cwd } = fixture();
  NodeAssert.throws(
    () => main(["--only", "test", "--record-baseline"], { cwd, platform: "win32" }),
    /needs --tests on Windows/u,
  );
});

const lockFixture = () => {
  const commonDir = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "scient-gates-lock-"));
  directories.push(commonDir);
  const lock = NodePath.join(commonDir, "scient-alignment-gates.lock");
  const slots = () =>
    NodeFS.readdirSync(lock)
      .filter((name) => /^\d+$/u.test(name))
      .map(Number)
      .sort((a, b) => a - b);
  const owner = (slot) =>
    JSON.parse(NodeFS.readFileSync(NodePath.join(lock, String(slot), "owner.json"), "utf8"));
  const dead = NodeChildProcess.spawnSync(process.execPath, ["-e", ""]).pid;
  return { commonDir, lock, slots, owner, dead };
};

test("gates runs queue behind a live holder and take over a dead one's slot", () => {
  const { commonDir, lock, slots, owner, dead } = lockFixture();
  const release = acquireGatesLock(commonDir, { root: "first" });
  let waits = 0;
  const messages = [];
  const second = acquireGatesLock(commonDir, {
    root: "second",
    log: (line) => messages.push(line),
    // The live holder finishes during the second wait, then a crashed run takes the next slot.
    wait: () => {
      waits++;
      if (waits === 2) {
        release();
        NodeFS.mkdirSync(NodePath.join(lock, "2"));
        NodeFS.writeFileSync(
          NodePath.join(lock, "2", "owner.json"),
          JSON.stringify({ pid: dead, root: "crashed", started: "" }),
        );
      }
    },
  });
  NodeAssert.equal(waits, 2);
  NodeAssert.equal(messages.length, 1);
  NodeAssert.match(messages[0], /Waiting for the gates run in first/u);
  NodeAssert.deepEqual(slots(), [3]);
  NodeAssert.equal(owner(3).root, "second");
  second();
  const third = acquireGatesLock(commonDir, { root: "third", wait: () => NodeAssert.fail() });
  NodeAssert.deepEqual(slots(), [4]);
  third();
});

test("a run that saw an older slot cannot claim beside the live holder", () => {
  const { commonDir, slots, owner, dead } = lockFixture();
  const stale = { pid: dead, root: "stale", token: "stale", started: "" };
  const release = acquireGatesLock(commonDir, { root: "live" });
  // It saw no slot, then paused while the live run claimed slot 1.
  NodeAssert.equal(claimGatesSlot(commonDir, 0, stale), null);
  NodeAssert.deepEqual(slots(), [1]);
  // It saw slot 1 before a later run cleared it, then claims into the gap below that run.
  release();
  const later = acquireGatesLock(commonDir, { root: "later" });
  NodeAssert.deepEqual(slots(), [2]);
  NodeAssert.equal(claimGatesSlot(commonDir, 0, stale), null);
  NodeAssert.deepEqual(slots(), [2]);
  NodeAssert.equal(owner(2).root, "later");
  // Its rename onto slot 1 failed, and slot 1 was cleared before it looked again.
  const fs = NodeModule.createRequire(import.meta.url)("node:fs");
  const renameSync = fs.renameSync;
  fs.renameSync = () => {
    throw Object.assign(new Error("taken"), { code: "EPERM" });
  };
  NodeModule.syncBuiltinESMExports();
  try {
    NodeAssert.equal(claimGatesSlot(commonDir, 0, stale), null);
  } finally {
    fs.renameSync = renameSync;
    NodeModule.syncBuiltinESMExports();
  }
  NodeAssert.deepEqual(slots(), [2]);
  later();
});

test("a run whose lock folder was deleted leaves the next owner's slot when it ends", () => {
  const { commonDir, lock, slots } = lockFixture();
  const first = acquireGatesLock(commonDir, { root: "first" });
  NodeFS.rmSync(lock, { recursive: true });
  const second = acquireGatesLock(commonDir, { root: "second" });
  first();
  NodeAssert.equal(NodeFS.existsSync(NodePath.join(lock, String(slots()[0]), "released")), false);
  second();
  NodeAssert.equal(NodeFS.existsSync(NodePath.join(lock, String(slots()[0]), "released")), true);
});

test("server workers leave busy cores alone", () => {
  NodeAssert.equal(serverWorkers(18, 64 * 1024 ** 3, 0), 6);
  NodeAssert.equal(serverWorkers(18, 64 * 1024 ** 3, 12), 3);
  NodeAssert.equal(serverWorkers(18, 64 * 1024 ** 3, 40), 1);
});

test("server workers leave half the cores free, need 4 GiB each, and stay between 1 and 6", () => {
  const GiB = 1024 ** 3;
  NodeAssert.equal(serverWorkers(18, 48 * GiB), 6);
  NodeAssert.equal(serverWorkers(8, 32 * GiB), 4);
  NodeAssert.equal(serverWorkers(8, 8 * GiB), 2);
  NodeAssert.equal(serverWorkers(1, 2 * GiB), 1);
});

test("a smoke run that ignores its synthetic home fails", () => {
  const result = run(fixture(), ["--only", "smoke"], { FAKE_SMOKE_IGNORES_HOME: "1" });
  NodeAssert.equal(result.status, 1, result.stderr);
  NodeAssert.deepEqual(result.statuses, [["smoke", "failed"]]);
  NodeAssert.equal(result.record.gates[0].reason, "the desktop did not use the synthetic home");
  NodeAssert.deepEqual(result.record.partial, ["smoke"]);
});

// oxlint-disable-next-line t3code/no-global-process-runtime -- The spawned CLI runs on the host platform.
const hostPlatform = () => NodeOS.platform();

/** macOS's standard per-user temp root as the system names it, or null on other hosts. */
function macSystemTempAlias() {
  if (hostPlatform() !== "darwin") return null;
  try {
    const root = NodeChildProcess.execFileSync("getconf", ["DARWIN_USER_TEMP_DIR"], {
      encoding: "utf8",
    })
      .trim()
      .replace(/\/+$/u, "");
    return root.startsWith("/var/folders/") ? root : null;
  } catch {
    return null;
  }
}

/** Records what each gate invocation saw: its temp root and both isolated home variables. */
function tempRecords(argv, env) {
  const dir = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "scient-gates-record-"));
  directories.push(dir);
  const record = NodePath.join(dir, "temp-record.jsonl");
  const result = run(fixture(), argv, { ...env, FAKE_TEMP_RECORD: record });
  NodeAssert.equal(result.status, 0, result.stderr);
  return NodeFS.readFileSync(record, "utf8")
    .trim()
    .split("\n")
    .map((line) => JSON.parse(line));
}

function assertTempRoot(records, expected) {
  // The server run is the test invocation: both homes must be isolated under the same root.
  const server = records.filter((seen) => seen.args.includes("--filter t3"));
  NodeAssert.ok(server.length > 0, "no server test invocation was recorded");
  for (const seen of server) {
    NodeAssert.ok(seen.home?.startsWith(expected + NodePath.sep), seen.home);
    NodeAssert.ok(seen.t3Home?.startsWith(expected + NodePath.sep), seen.t3Home);
  }
  for (const seen of records) {
    NodeAssert.equal(seen.tmp, expected, seen.args);
    if (seen.home !== undefined)
      NodeAssert.ok(seen.home.startsWith(expected + NodePath.sep), seen.home);
  }
}

test("only macOS's system temp alias is resolved for gate commands", (t) => {
  for (const platform of ["win32", "linux"])
    NodeAssert.deepEqual(commandEnvFor(platform, "/var/folders/x/T"), {});
  // Not the system alias: the spelling the caller chose stays.
  for (const plain of ["/tmp", "/definitely/not/a/temp/root", "/var/folders/no-such-root"])
    NodeAssert.deepEqual(commandEnvFor("darwin", plain), {});
  // Positive control: the real system alias resolves to exactly /private plus its own path.
  const alias = macSystemTempAlias();
  if (alias === null) return t.skip("no macOS /var/folders temp alias on this host");
  NodeAssert.deepEqual(commandEnvFor("darwin", alias), { TMPDIR: `/private${alias}` });
});

test("a caller's own symlink keeps its spelling, short or long", (t) => {
  if (hostPlatform() === "win32") return t.skip("symlink aliases need Windows privileges");
  const target = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "scient-gates-target-"));
  directories.push(target);
  // A short and a long symlink, both outside the system temp root.
  const base = NodeFS.mkdtempSync(NodePath.join("/tmp", "scient-gates-alias-"));
  directories.push(base);
  for (const alias of [`${base}-s`, `${base}-${"x".repeat(60)}`]) {
    NodeFS.symlinkSync(target, alias);
    directories.push(alias);
    NodeAssert.deepEqual(commandEnvFor("darwin", alias), {});
    assertTempRoot(tempRecords(["--only", "fmt,test"], { TMPDIR: alias }), alias);
  }
  // A caller's symlink under the system root keeps its spelling too: its realpath is never /private plus itself.
  const system = macSystemTempAlias();
  if (system !== null) {
    const alias = `${system}/scient-gates-custom-${process.pid}`;
    NodeFS.symlinkSync(target, alias);
    directories.push(alias);
    NodeAssert.deepEqual(commandEnvFor("darwin", alias), {});
    assertTempRoot(tempRecords(["--only", "fmt,test"], { TMPDIR: alias }), alias);
  }
});

test("gate commands run under macOS's system temp root, given that alias explicitly", (t) => {
  const alias = macSystemTempAlias();
  if (alias === null) return t.skip("no macOS /var/folders temp alias on this host");
  assertTempRoot(tempRecords(["--only", "fmt,test"], { TMPDIR: alias }), `/private${alias}`);
});

test("on Windows the local test aggregate is an explicit gap unless requested", () => {
  const { cwd, bin } = fixture();
  const pathKey = Object.keys(process.env).find((key) => key.toUpperCase() === "PATH") ?? "PATH";
  const original = process.env[pathKey];
  const log = vi.spyOn(console, "log").mockImplementation(() => {});
  process.env[pathKey] = `${bin}${NodePath.delimiter}${original}`;
  try {
    NodeAssert.equal(main(["--only", "test,brand"], { cwd, platform: "win32" }), 0);
    const output = log.mock.calls.flat().join("\n");
    NodeAssert.match(output, /\| test \| not run: the local aggregate is not a supported/u);
    NodeAssert.match(output, /\| brand \| passed/u);
    NodeAssert.match(output, /Not run: test/u);
    const before = log.mock.calls.length;
    NodeAssert.equal(main(["--only", "test", "--tests"], { cwd, platform: "win32" }), 0);
    NodeAssert.match(log.mock.calls.slice(before).flat().join("\n"), /\| test \| passed/u);
  } finally {
    for (const [line] of log.mock.calls) {
      const results = /Results: (.+results\.json)/u.exec(String(line))?.[1];
      if (results) directories.push(NodePath.dirname(results));
    }
    process.env[pathKey] = original;
    log.mockRestore();
  }
});

test("unknown gates and arguments are refused", () => {
  for (const args of [["--only", "typo"], ["--only"], ["--fast"], ["--server-workers", "0"]]) {
    NodeAssert.equal(run(fixture(), args).status, 2);
  }
});
