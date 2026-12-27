import * as NodeAssert from "node:assert/strict";
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeURL from "node:url";
import { afterEach, test } from "vite-plus/test";
import {
  checkEnvironment,
  compareFailures,
  readVitestReport,
  selectBoundaries,
  webUnitOutcome,
} from "./scient-alignment-checks.mjs";

const cli = NodeURL.fileURLToPath(new URL("./scient-alignment-checks.mjs", import.meta.url));
const ids = (paths) => selectBoundaries(paths).boundaries.map((row) => row.id);
const all = [
  "provider",
  "stop",
  "adapters",
  "queue",
  "settings",
  "persistence",
  "fork",
  "ownership",
  "reader",
];
const directories = [];
afterEach(() => {
  for (const directory of directories.splice(0))
    NodeFS.rmSync(directory, { recursive: true, force: true });
});

test("the web unit check runs every web project except the browser", () => {
  const { groups } = JSON.parse(
    NodeFS.readFileSync(new URL("./scient-alignment-checks.json", import.meta.url), "utf8"),
  );
  const config = NodeFS.readFileSync(
    new URL("../apps/web/vite.config.ts", import.meta.url),
    "utf8",
  );
  const projects = [...config.matchAll(/^ {4}name: "([a-z-]+)",$/gm)].map(([, name]) => name);
  NodeAssert.ok(projects.includes("unit") && projects.includes("unit-pure"), projects.join());
  const [prefix, ...rest] = groups["web-unit"].args.at(-1).split("*");
  NodeAssert.deepEqual(rest, [""]);
  NodeAssert.deepEqual(
    projects.filter((name) => !name.startsWith(prefix)),
    ["browser"],
  );
});

test("shared contracts and unknown consumers conservatively select all boundaries", () => {
  NodeAssert.deepEqual(ids(["packages/contracts/src/orchestrationV2.ts"]), all);
  NodeAssert.deepEqual(ids(["apps/server/src/a-new-consumer.ts"]), all);
  NodeAssert.deepEqual(selectBoundaries(["unmapped.ts"]).unknown, ["unmapped.ts"]);
  const settings = selectBoundaries(["packages/shared/src/scientModel.ts"]).boundaries.find(
    (row) => row.id === "settings",
  );
  NodeAssert.ok(settings.checks.server.includes("src/provider/ProviderRegistry.test.ts"));
  NodeAssert.ok(settings.checks.shared.includes("src/modelVisibility.test.ts"));
  NodeAssert.ok(settings.checks.shared.includes("src/projectSettings.test.ts"));
  NodeAssert.deepEqual(
    ids(["apps/mobile/src/features/settings/SettingsModelsRouteScreen.tsx"]),
    all,
  );
  NodeAssert.deepEqual(ids(["apps/server/src/orchestration-v2/EventSink.ts"]), all);
});

test("checks replace the desktop host's variables with a synthetic home and keep test inputs", () => {
  NodeAssert.deepEqual(
    checkEnvironment(
      {
        ELECTRON_RUN_AS_NODE: "1",
        T3CODE_HOME: "live",
        T3CODE_CLI_PATH: "live",
        T3CODE_THREAD_ID: "host-thread",
        T3CODE_DESKTOP_HOST_SCOPE: "host",
        Scient_Next_Home: "live",
        SCIENT_NEXT_SAFETY_ENVELOPE: "true",
        SCIENT_ANALYTICS_ENABLED: "true",
        SCIENT_PI_TEST_BINARY: "/opt/pi",
        T3CODE_TRANSFER_BUDGET_REPORT_PATH: "report.json",
        PATH: "bin",
      },
      "synthetic",
    ),
    {
      SCIENT_PI_TEST_BINARY: "/opt/pi",
      T3CODE_TRANSFER_BUDGET_REPORT_PATH: "report.json",
      PATH: "bin",
      SCIENT_NEXT_HOME: "synthetic",
      T3CODE_HOME: "synthetic",
    },
  );
});

function fixture() {
  const cwd = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "scient-check-selector-"));
  directories.push(cwd);
  const git = (...args) => NodeChildProcess.execFileSync("git", args, { cwd, encoding: "utf8" });
  git("init", "--quiet", "--initial-branch=main");
  git("config", "commit.gpgsign", "false");
  git("config", "core.hooksPath", NodePath.join(cwd, "no-hooks"));
  NodeFS.mkdirSync(NodePath.join(cwd, "apps/web/src/components/chat"), { recursive: true });
  NodeFS.writeFileSync(NodePath.join(cwd, "apps/web/src/components/chat/deleted file.ts"), "old\n");
  git("add", ".");
  git(
    "-c",
    "user.name=Selector fixture",
    "-c",
    "user.email=selector@example.invalid",
    "commit",
    "--quiet",
    "-m",
    "fixture",
  );
  return { cwd, git };
}

test("external --cwd diff includes deletions, staged renames and untracked consumers without changing index", () => {
  const { cwd, git } = fixture();
  git("mv", "apps/web/src/components/chat/deleted file.ts", "renamed file.ts");
  NodeFS.writeFileSync(NodePath.join(cwd, "untracked consumer.ts"), "new\n");
  const before = git("status", "--porcelain=v1");
  const result = NodeChildProcess.spawnSync(
    process.execPath,
    [cli, "--cwd", cwd, "--base", "HEAD"],
    {
      encoding: "utf8",
    },
  );
  NodeAssert.equal(result.status, 0, result.stderr);
  const plan = JSON.parse(result.stdout);
  NodeAssert.equal(plan.cwd, NodeFS.realpathSync(cwd));
  NodeAssert.deepEqual(plan.paths.sort(), [
    "apps/web/src/components/chat/deleted file.ts",
    "renamed file.ts",
    "untracked consumer.ts",
  ]);
  NodeAssert.deepEqual(plan.boundaries, all);
  NodeAssert.equal(plan.commands.find((command) => command.id === "native").included, false);
  NodeAssert.equal(git("status", "--porcelain=v1"), before);
});

test("staged provider impact survives restoration of working bytes without unstaging", () => {
  const { cwd, git } = fixture();
  const path = "apps/server/src/provider/PiDriverComposition.ts";
  const file = NodePath.join(cwd, path);
  NodeFS.mkdirSync(NodePath.dirname(file), { recursive: true });
  NodeFS.writeFileSync(file, "base\n");
  git("add", path);
  git(
    "-c",
    "user.name=Selector fixture",
    "-c",
    "user.email=selector@example.invalid",
    "commit",
    "--quiet",
    "-m",
    "provider base",
  );
  NodeFS.writeFileSync(file, "staged policy\n");
  git("add", path);
  NodeFS.writeFileSync(file, "base\n");
  NodeAssert.equal(git("status", "--porcelain=v1"), `MM ${path}\n`);
  const index = NodeFS.readFileSync(NodePath.join(cwd, ".git/index"));
  const result = NodeChildProcess.spawnSync(
    process.execPath,
    [cli, "--cwd", cwd, "--base", "HEAD"],
    { encoding: "utf8" },
  );
  NodeAssert.equal(result.status, 0, result.stderr);
  const plan = JSON.parse(result.stdout);
  NodeAssert.deepEqual(plan.paths, [path]);
  NodeAssert.deepEqual(plan.boundaries, all);
  NodeAssert.deepEqual(NodeFS.readFileSync(NodePath.join(cwd, ".git/index")), index);
});

test("missing target suite refuses execution before running a substring-filtered empty gate", () => {
  const { cwd } = fixture();
  const result = NodeChildProcess.spawnSync(
    process.execPath,
    [cli, "--cwd", cwd, "--boundary", "reader", "--run"],
    {
      encoding: "utf8",
    },
  );
  NodeAssert.equal(result.status, 2);
  NodeAssert.match(result.stderr, /Unavailable check in target checkout/);
  const adapters = NodeChildProcess.spawnSync(
    process.execPath,
    [cli, "--cwd", cwd, "--boundary", "adapters", "--run"],
    { encoding: "utf8" },
  );
  NodeAssert.equal(adapters.status, 2);
  NodeAssert.match(
    adapters.stderr,
    /Unavailable check in target checkout: src\/orchestration-v2\/Adapters\//,
  );
});

test("a failing group does not hide later groups", () => {
  const { cwd } = fixture();
  const files = [
    "apps/server/src/serverRuntimeState.test.ts",
    "apps/web/src/components/chat/readerScrollPolicy.test.ts",
    "apps/web/src/components/chat/timelineScrollAnchoring.test.tsx",
    "apps/web/src/components/chat/readerScrolling.browser.test.tsx",
    "apps/web/src/components/chat/responseFollow.browser.test.tsx",
    "apps/web/src/components/chat/readingEnd.browser.test.tsx",
  ];
  for (const file of files) {
    NodeFS.mkdirSync(NodePath.dirname(NodePath.join(cwd, file)), { recursive: true });
    NodeFS.writeFileSync(NodePath.join(cwd, file), "");
  }
  // A failing pnpm on PATH makes every group fail.
  const bin = NodePath.join(cwd, "fake-bin");
  NodeFS.mkdirSync(bin);
  NodeFS.writeFileSync(NodePath.join(bin, "pnpm"), "#!/bin/sh\nexit 1\n", { mode: 0o755 });
  NodeFS.writeFileSync(NodePath.join(bin, "pnpm.cmd"), "@exit /b 1\r\n");
  const pathKey = Object.keys(process.env).find((key) => key.toUpperCase() === "PATH") ?? "PATH";
  const result = NodeChildProcess.spawnSync(
    process.execPath,
    [cli, "--cwd", cwd, "--boundary", "ownership", "--boundary", "reader", "--run"],
    {
      encoding: "utf8",
      env: { ...process.env, [pathKey]: `${bin}${NodePath.delimiter}${process.env[pathKey]}` },
    },
  );
  NodeAssert.equal(result.status, 1, result.stderr);
  NodeAssert.match(result.stdout, /Failed checks: server, web-unit, web-browser/);
});

test("invalid scope and parent traversal are refused", () => {
  for (const args of [
    ["--all", "--base", "HEAD"],
    ["--boundary", "typo"],
    ["--path", "../other-checkout.ts"],
  ]) {
    const result = NodeChildProcess.spawnSync(process.execPath, [cli, ...args], {
      encoding: "utf8",
    });
    NodeAssert.equal(result.status, 2);
  }
});

test("Vitest failures are named by test and file error; only a clean, non-empty exit-0 run passes", () => {
  const cwd = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "scient-web-unit-report-"));
  directories.push(cwd);
  const path = NodePath.join(cwd, "vitest.json");
  const read = (report) => {
    NodeFS.writeFileSync(path, JSON.stringify(report));
    return readVitestReport(path, cwd);
  };
  const failing = read(fakeVitestReport(cwd));
  NodeAssert.deepEqual(failing, {
    files: 3,
    failures: ["src/a.test.ts > a fails", "src/broken.test.ts > (file error)"],
    signatures: [
      "src/a.test.ts > a fails :: AssertionError",
      "src/broken.test.ts > (file error) :: file",
    ],
  });
  // How a test failed, without the message: a timeout, an error's name, or neither.
  const kinds = fakeVitestReport(cwd);
  kinds.testResults[0].assertionResults[0].failureMessages = [
    "Error: Test timed out in 120000ms.\nIf this is a long-running test...",
  ];
  NodeAssert.equal(read(kinds).signatures[0], "src/a.test.ts > a fails :: timeout");
  kinds.testResults[0].assertionResults[0].failureMessages = ["boom at /tmp/x:12"];
  NodeAssert.equal(read(kinds).signatures[0], "src/a.test.ts > a fails :: error");
  // Every error counts, so a cleanup error after a known assertion changes the signature.
  kinds.testResults[0].assertionResults[0].failureMessages = [
    "TypeError: cannot read x",
    "AssertionError: expected 1 to be 2",
    "Error: plain",
  ];
  NodeAssert.equal(
    read(kinds).signatures[0],
    "src/a.test.ts > a fails :: AssertionError+Error+TypeError",
  );
  // An assertion that prints a timeout message in its value is still an assertion.
  kinds.testResults[0].assertionResults[0].failureMessages = [
    "AssertionError: expected 'Test timed out in 5000ms' to be 'ok'",
  ];
  NodeAssert.equal(read(kinds).signatures[0], "src/a.test.ts > a fails :: AssertionError");
  kinds.testResults[0].assertionResults[0].failureMessages = [
    "AssertionError: Test timed out in 5000ms",
  ];
  NodeAssert.equal(read(kinds).signatures[0], "src/a.test.ts > a fails :: AssertionError");
  // A file error of its own is labeled beside the file's failed assertions.
  const hooked = fakeVitestReport(cwd);
  hooked.testResults[0].message = "Error: afterAll cleanup failed";
  NodeAssert.ok(read(hooked).failures.includes("src/a.test.ts > (file error)"));
  const clean = read({ testResults: [fakeVitestReport(cwd).testResults[2]] });
  const empty = read({ testResults: [] });
  const outcome = (status, report, signal = null) => webUnitOutcome({ status, signal }, report);
  NodeAssert.equal(outcome(0, clean).passed, true);
  for (const [result, reason] of [
    [outcome(1, failing), /2 failure\(s\) \(exit 1\)/u],
    // An interrupted run (Ctrl+C: 130, or Windows 0xC000013A) with a partial report.
    [outcome(130, failing), /exit 130/u],
    [outcome(3221225786, clean), /exit 3221225786/u],
    [outcome(0, failing), /2 failure\(s\) \(exit 0\)/u],
    [outcome(0, empty), /no test files/u],
    [outcome(0, null), /no readable Vitest report/u],
    [outcome(null, clean, "SIGKILL"), /terminated abnormally \(SIGKILL\)/u],
    [outcome(1, clean), /^exit 1$/u],
  ]) {
    NodeAssert.equal(result.passed, false);
    NodeAssert.match(result.reason, reason);
  }
  NodeAssert.equal(readVitestReport(NodePath.join(cwd, "missing.json"), cwd), null);
  NodeAssert.deepEqual(compareFailures(["new", "old"], ["old", "gone"]), {
    new: ["new"],
    preexisting: ["old"],
    noLongerFailing: ["gone"],
  });
});

function fakeVitestReport(cwd) {
  const file = (name) => `${cwd.split(NodePath.sep).join("/")}/${name}`;
  return {
    testResults: [
      {
        name: file("src/a.test.ts"),
        status: "failed",
        message: "",
        assertionResults: [
          {
            fullName: "a fails",
            status: "failed",
            failureMessages: ["AssertionError: expected 1 to be 2 // Object.is equality"],
          },
          { fullName: "a passes", status: "passed" },
        ],
      },
      {
        name: file("src/broken.test.ts"),
        status: "failed",
        message: "Failed to load",
        assertionResults: [],
      },
      {
        name: file("src/b.test.ts"),
        status: "passed",
        message: "",
        assertionResults: [{ fullName: "b", status: "passed" }],
      },
    ],
  };
}
