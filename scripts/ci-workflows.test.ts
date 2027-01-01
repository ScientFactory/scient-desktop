// oxlint-disable effecttsgo/node-builtin-import -- execute the workflow's own conditions against synthetic events.
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodeModule from "node:module";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeVM from "node:vm";
import { describe, expect, it } from "@effect/vitest";
import * as YAML from "yaml";
const require = NodeModule.createRequire(import.meta.url);
const { computeQualificationSuites } = require("../.github/scripts/compute-ci-gate.mjs") as {
  computeQualificationSuites: (paths: string[]) => {
    realKernel: boolean;
    managedPython: boolean;
    pythonProduct: boolean;
    platforms: string;
  };
};
const { needsLinuxPackaging, needsRemoteServerPackaging, needsWindowsPackaging } =
  require("../.github/scripts/windows-packaging-ci-gate.mjs") as {
    needsLinuxPackaging: (paths: string[]) => boolean;
    needsRemoteServerPackaging: (paths: string[]) => boolean;
    needsWindowsPackaging: (paths: string[]) => boolean;
  };
const { needsWindowsOverleaf } = require("../.github/scripts/overleaf-windows-ci-gate.mjs") as {
  needsWindowsOverleaf: (paths: string[]) => boolean;
};
const { needsMacOverleaf } = require("../.github/scripts/overleaf-macos-ci-gate.mjs") as {
  needsMacOverleaf: (paths: string[]) => boolean;
};
const { decide, readWorkspace } = require("../.github/scripts/ci-changes.cjs") as {
  readWorkspace: () => unknown;
  decide: (
    files: string[] | null,
    packages: unknown,
    full: boolean,
  ) => {
    outputs: Record<string, string | boolean>;
  };
};
const { ADVISORY, jobFailures } = require("../.github/scripts/ci-check.cjs") as {
  ADVISORY: ReadonlyArray<string>;
  jobFailures: (
    needs: Record<string, JobResult>,
    options: { eventName: string; qualifyingPr: boolean },
  ) => string[];
};
type JobResult = { result: string; outputs: Record<string, string> };
type Job = {
  steps?: Array<{ name?: string; uses?: string; run?: string; env?: Record<string, string> }>;
  if?: string;
  needs?: string | string[];
  // A string is a `${{ fromJSON(...) }}` expression over the caller's inputs.
  strategy?: { matrix: Record<string, unknown[] | string> };
  with?: Record<string, string>;
  name?: string;
  uses?: string;
  "runs-on"?: string;
  "timeout-minutes"?: number;
};
const workflow = YAML.parse(
  NodeFS.readFileSync(new URL("../.github/workflows/ci.yml", import.meta.url), "utf8"),
) as { jobs: Record<string, Job> };

function simulate(
  files: string[],
  eventName = "pull_request",
  reused = false,
  baseRef = "main",
  notesOnly = false,
) {
  // Main pushes and the nightly run select every lane; only PR and queue gates narrow them.
  const full = eventName !== "pull_request" && eventName !== "merge_group";
  const outputs = decide(eventName === "schedule" ? null : files, readWorkspace(), full).outputs;
  const compute = computeQualificationSuites(files);
  const gates = Object.fromEntries(
    Object.entries({
      ...outputs,
      notes_only: notesOnly,
      compute_changed: full || compute.realKernel || compute.managedPython || compute.pythonProduct,
      real_kernel: full || compute.realKernel,
      managed_python: full || compute.managedPython,
      python_product: full || compute.pythonProduct,
      compute_platforms: full ? "all" : compute.platforms,
      windows_changed: full || needsWindowsPackaging(files),
      remote_server_changed: full || needsRemoteServerPackaging(files),
      linux_changed: full || needsLinuxPackaging(files),
      windows_overleaf: full || needsWindowsOverleaf(files),
      macos_overleaf: eventName !== "pull_request" || needsMacOverleaf(files),
    }).map(([key, value]) => [key, String(value)]),
  );
  const needs: Record<string, JobResult> = {};
  const github = {
    event_name: eventName,
    ref: full ? "refs/heads/main" : "refs/pull/1/merge",
    repository: "ScientFactory/scient-desktop",
    event: {
      pull_request: {
        base: { ref: baseRef },
        head: { repo: { full_name: "ScientFactory/scient-desktop" } },
      },
    },
  };
  const pending = new Set(Object.keys(workflow.jobs));
  while (pending.size) {
    let advanced = false;
    for (const id of pending) {
      const job = workflow.jobs[id]!;
      const deps = typeof job.needs === "string" ? [job.needs] : (job.needs ?? []);
      if (deps.some((dep) => !needs[dep])) continue;
      const condition = job.if?.replace(/^\$\{\{ | \}\}$/g, "") ?? "true";
      const run = Boolean(
        NodeVM.runInNewContext(condition, {
          needs,
          github,
          cancelled: () => false,
          always: () => true,
        }),
      );
      needs[id] = { result: run ? "success" : "skipped", outputs: {} };
      if (run && id === "queue_ci")
        needs[id].outputs = {
          reused: String(reused),
          web_reports: "true",
          server_reports: "true",
          overleaf_windows: "true",
        };
      if (run && id === "changes") needs[id].outputs = gates;
      pending.delete(id);
      advanced = true;
    }
    if (!advanced) throw new Error("Workflow has a dependency cycle or missing job");
  }
  // The gate sees only the jobs it needs.
  const gated = workflow.jobs.check!.needs as string[];
  const gateNeeds = Object.fromEntries(Object.entries(needs).filter(([id]) => gated.includes(id)));
  return {
    needs,
    gateNeeds,
    failures: jobFailures(gateNeeds, {
      eventName,
      qualifyingPr: Boolean(
        NodeVM.runInNewContext(
          workflow.jobs
            .check!.steps!.find((step) => step.name === "Require every job to pass")!
            .env!.QUALIFYING_PR!.slice(3, -2),
          { github, needs },
        ),
      ),
    }),
  };
}

describe("CI workflow decisions", () => {
  it("qualifies feature-base PRs without creating a main-only reuse receipt", () => {
    const f = simulate(
      ["apps/web/src/authBootstrap.test.ts"],
      "pull_request",
      false,
      "feature/parent",
    );
    expect(f.needs.qualification!.result).toBe("skipped");
    expect(f.failures).toEqual([]);
  });

  it.each(["pull_request", "merge_group"])(
    "%s blocks the reported cross-package and documentation regressions",
    (eventName) => {
      for (const [file, consumerJob] of [
        ["apps/mobile/src/features/review/reviewModel.ts", "test"],
        ["packages/scient-analytics/src/wireContract.ts", "test_web"],
        ["docs/fixtures/scient-chat-plotly.md", "test_web"],
        ["packages/client-runtime/src/state/threads.ts", "test_server"],
      ]) {
        const f = simulate([file!], eventName);
        expect(f.needs[consumerJob!]!.result, file).toBe("success");
        expect(f.needs.changes!.outputs.test_packages).toBe("");
        expect(f.failures, file).toEqual([]);
        f.gateNeeds[consumerJob!]!.result = "failure";
        expect(jobFailures(f.gateNeeds, { eventName, qualifyingPr: true })).toContain(
          `${consumerJob}: failure`,
        );
      }
    },
  );

  it.each(["pull_request", "merge_group"])(
    "%s replaces the matrices only with positive catalog proof and passing focused tests",
    (eventName) => {
      const files = ["apps/web/src/scient/releaseNotes/catalog.ts"];
      const normal = simulate(files, eventName);
      const focused = simulate(files, eventName, false, "main", true);
      expect(normal.failures).toEqual([]);
      expect(focused.failures).toEqual([]);
      expect(normal.needs.release_notes!.result).toBe("skipped");
      for (const id of [
        "test",
        "test_web",
        "test_server",
        "windows_packaging",
        "remote_server_packaging",
      ]) {
        expect(normal.needs[id]!.result, id).toBe("success");
        expect(focused.needs[id]!.result, id).toBe("skipped");
      }
      for (const id of ["release_notes", "lint", "build", "qualification", "check"])
        expect(focused.needs[id]!.result, id).toBe("success");
      const options = { eventName, qualifyingPr: true };
      for (const result of ["skipped", "failure", "cancelled"]) {
        focused.gateNeeds.release_notes!.result = result;
        expect(jobFailures(focused.gateNeeds, options).join()).toContain("release_notes:");
      }
      focused.gateNeeds.release_notes!.result = "success";
      focused.gateNeeds.changes!.result = "failure";
      expect(jobFailures(focused.gateNeeds, options)).toContain("test: skipped without a reason");
    },
  );

  it("has one required gate covering every job", () => {
    expect(workflow.jobs.check).toMatchObject({ name: "Check", if: "${{ always() }}" });
    expect([...(workflow.jobs.check!.needs as string[])].sort()).toEqual(
      Object.keys(workflow.jobs)
        .filter((id) => id !== "check" && !ADVISORY.includes(id))
        .sort(),
    );
    // A receipt stands for a whole run, so it waits for everything the gate does.
    expect(["qualification", ...(workflow.jobs.qualification!.needs as string[])].sort()).toEqual(
      [...(workflow.jobs.check!.needs as string[])].sort(),
    );
    // Only archives the fork's own CI built may ship.
    expect(workflow.jobs.fork_archives!.steps).toContainEqual(
      expect.objectContaining({ run: "node .github/scripts/fork-archives.cjs" }),
    );
    expect(workflow.jobs.lint!.name).toBe("Lint");
    expect(workflow.jobs.test_server).toMatchObject({ "timeout-minutes": 20 });
    expect(workflow.jobs.test_web).toMatchObject({ "runs-on": "ubuntu-24.04" });
  });

  it.each([
    [
      "web test",
      ["apps/web/src/authBootstrap.test.ts"],
      "pull_request",
      ["test_server", "test_web", "build", "test"],
      [
        "rust",
        "compute_native",
        "mobile_native_static_analysis",
        "release_smoke",
        "overleaf_windows",
        "linux_packaging",
        "windows_packaging",
        "remote_server_packaging",
      ],
    ],
    [
      "server test",
      ["apps/server/src/git/GitManager.test.ts"],
      "pull_request",
      ["test_web", "test_server", "build", "test"],
      [
        "rust",
        "compute_native",
        "mobile_native_static_analysis",
        "release_smoke",
        "overleaf_windows",
        "linux_packaging",
        "windows_packaging",
        "remote_server_packaging",
      ],
    ],
    [
      "web production",
      ["apps/web/src/authBootstrap.ts"],
      "pull_request",
      ["test_server", "test_web", "build", "test", "windows_packaging", "remote_server_packaging"],
      ["linux_packaging", "overleaf_windows"],
    ],
    [
      "server production",
      ["apps/server/src/git/GitManager.ts"],
      "pull_request",
      ["test_web", "test_server", "build", "test", "windows_packaging", "remote_server_packaging"],
      ["linux_packaging", "overleaf_windows"],
    ],
    [
      "desktop production",
      ["apps/desktop/src/main.ts"],
      "pull_request",
      [
        "test_web",
        "test_server",
        "build",
        "test",
        "overleaf_windows",
        "windows_packaging",
        "linux_packaging",
      ],
      ["remote_server_packaging"],
    ],
    [
      "Overleaf production",
      ["apps/server/src/scient/overleaf/OverleafSync.ts"],
      "pull_request",
      [
        "test_web",
        "test_server",
        "build",
        "test",
        "overleaf_windows",
        "overleaf_macos",
        "windows_packaging",
        "remote_server_packaging",
        "linux_packaging",
      ],
      [],
    ],
    [
      "docs",
      ["docs/operations/00_development.md"],
      "pull_request",
      ["lint", "test_web", "test_server", "test", "build"],
      [
        "compute_native",
        "overleaf_windows",
        "windows_packaging",
        "remote_server_packaging",
        "linux_packaging",
        "rust",
        "mobile_native_static_analysis",
        "release_smoke",
      ],
    ],
    [
      "workflow",
      [".github/workflows/ci.yml"],
      "pull_request",
      [
        "test_web",
        "test_server",
        "test",
        "build",
        "overleaf_windows",
        "compute_native",
        "windows_packaging",
        "remote_server_packaging",
        "linux_packaging",
        "rust",
        "mobile_native_static_analysis",
        "release_smoke",
      ],
      [],
    ],
    [
      "queue fallback",
      ["apps/web/src/authBootstrap.test.ts"],
      "merge_group",
      ["test_server", "queue_ci", "test_web", "test", "build"],
      ["rust", "compute_native", "overleaf_windows"],
    ],
    [
      "main backstop",
      ["docs/operations/00_development.md"],
      "push",
      [
        "queue_ci",
        "changes",
        "lint",
        "build",
        "test",
        "test_web",
        "test_server",
        "overleaf_windows",
        "rust",
        "mobile_native_static_analysis",
        "release_smoke",
        "compute_native",
        "windows_packaging",
        "remote_server_packaging",
        "linux_packaging",
        "main_git",
      ],
      [
        "qualification",
        "test_web_reused",
        "test_server_reused",
        "stable_contexts_reused",
        "main_caches",
        "main_browser_deps",
      ],
    ],
  ])("%s runs and skips the intended jobs", (_label, files, event, runs, skips) => {
    const f = simulate(files as string[], event as string);
    expect(f.failures).toEqual([]);
    for (const id of runs) expect(f.needs[id]!.result, id).toBe("success");
    for (const id of skips) expect(f.needs[id]!.result, id).toBe("skipped");
    f.gateNeeds.lint!.result = "failure";
    expect(jobFailures(f.gateNeeds, { eventName: event as string, qualifyingPr: true })).toContain(
      "lint: failure",
    );
  });

  it("a main push reuses queue qualification but still checks archives and refreshes stores", () => {
    const reused = simulate(["apps/server/src/git/GitManager.ts"], "push", true);
    expect(reused.failures).toEqual([]);
    for (const [id, job] of Object.entries(reused.needs)) {
      const expected = [
        "queue_ci",
        "fork_archives",
        "test_web_reused",
        "test_server_reused",
        "stable_contexts_reused",
        "main_caches",
        "main_browser_deps",
        "main_git",
        "check",
      ].includes(id);
      expect(job.result, id).toBe(expected ? "success" : "skipped");
    }
    const nightly = simulate(["apps/server/src/git/GitManager.ts"], "schedule", true);
    expect(nightly.failures).toEqual([]);
    for (const id of [
      "queue_ci",
      "test_web_reused",
      "test_server_reused",
      "stable_contexts_reused",
      "main_caches",
      "main_browser_deps",
    ])
      expect(nightly.needs[id]!.result, id).toBe("skipped");
    for (const id of [
      "compute_native",
      "windows_packaging",
      "linux_packaging",
      "overleaf_macos",
      "main_git",
    ])
      expect(nightly.needs[id]!.result, id).toBe("success");
    const fallback = simulate(["apps/server/src/git/GitManager.ts"], "push", false);
    expect(fallback.failures).toEqual([]);
    expect(fallback.needs.main_caches!.result).toBe("skipped");
    for (const id of ["compute_native", "windows_packaging", "overleaf_windows", "overleaf_macos"])
      expect(fallback.needs[id]!.result, id).toBe("success");
  });

  // GET repos/ScientFactory/scient-desktop/branches/release%2Fstable/protection/required_status_checks
  const STABLE_REQUIRED = [
    "Check",
    "Test",
    "Test Server 1",
    "Test Server 2",
    "Test Server 3",
    "Rust",
    "Release Smoke",
  ];
  // Check names the run reports: a skipped matrix reports only its unexpanded name.
  function reportedChecks(needs: Record<string, JobResult>) {
    return Object.entries(workflow.jobs).flatMap(([id, job]) => {
      const name = job.name ?? id;
      const matrix = job.strategy?.matrix;
      if (!matrix || needs[id]!.result !== "success" || !name.includes("${{"))
        return [{ name, result: needs[id]!.result }];
      const rows = matrix.include
        ? (matrix.include as Record<string, unknown>[])
        : Object.entries(matrix).flatMap(([key, values]) =>
            (values as unknown[]).map((value) => ({ [key]: value })),
          );
      const format = (template: string, ...args: unknown[]) =>
        template.replace(/\{(\d+)\}/g, (_, index) => String(args[Number(index)]));
      return rows.map((row) => ({
        name: name.replace(/\$\{\{ (.*?) \}\}/g, (_, expression: string) =>
          String(NodeVM.runInNewContext(expression, { matrix: row, format })),
        ),
        result: "success",
      }));
    });
  }

  it.each([
    ["fresh PR", "pull_request", false],
    ["fresh queue", "merge_group", false],
    ["reused queue", "merge_group", true],
    ["fresh main push", "push", false],
    ["reused main push", "push", true],
    ["nightly", "schedule", false],
  ] as const)("a %s reports every check release/stable requires", (_label, event, reused) => {
    const f = simulate(["apps/server/src/git/GitManager.ts"], event, reused);
    const reported = reportedChecks(f.needs);
    for (const check of STABLE_REQUIRED)
      expect(
        reported.some(
          (entry) => entry.name === check && ["success", "skipped"].includes(entry.result),
        ),
        check,
      ).toBe(true);
  });

  it("exact queue reuse requires reporters", () => {
    const reused = simulate(["apps/web/src/authBootstrap.test.ts"], "merge_group", true);
    expect(reused.failures).toEqual([]);
    for (const id of [
      "lint",
      "build",
      "test",
      "test_web",
      "test_server",
      "changes",
      "overleaf_windows",
    ])
      expect(reused.needs[id]!.result).toBe("skipped");
    for (const id of ["test_web_reused", "test_server_reused", "stable_contexts_reused"])
      expect(reused.needs[id]!.result).toBe("success");
  });

  it("runs the lanes of an advisory gate unless its detection succeeded and said no", () => {
    const { outputs } = workflow.jobs.changes as { outputs: Record<string, string> };
    for (const id of ["macos_overleaf", "mobile_compiler"]) {
      const evaluate = (reported: Record<string, string>) =>
        NodeVM.runInNewContext(outputs[id]!.slice(3, -2), {
          steps: { gates: { outputs: reported } },
        });
      expect(evaluate({ [`${id}_changed`]: "false" }), id).toBe("false");
      expect(evaluate({ [`${id}_changed`]: "true" }), id).toBe("true");
      // A gate that failed, or did not run for this event, reports nothing.
      expect(evaluate({}), id).toBe("true");
    }
  });

  it("runs advisory Overleaf macOS on pull requests only when their diff can reach it", () => {
    const run = (file: string, event = "pull_request") =>
      simulate([file], event).needs.overleaf_macos!.result;
    expect(run("apps/web/src/authBootstrap.test.ts")).toBe("skipped");
    expect(run("apps/server/src/scient/overleaf/OverleafSync.ts")).toBe("success");
    expect(run("apps/web/src/authBootstrap.test.ts", "push")).toBe("success");
    expect(run("apps/web/src/authBootstrap.test.ts", "schedule")).toBe("success");
    expect(run("apps/server/src/scient/overleaf/OverleafSync.ts", "merge_group")).toBe("skipped");
  });

  it("bundles main's browser dependencies as the web shards will look for them", () => {
    type Step = { uses?: string; with?: Record<string, string> };
    const steps = (id: string) => workflow.jobs[id]!.steps! as Array<Step>;
    const caches = (id: string) =>
      steps(id)
        .filter((step) => step.with?.path?.includes("/.vite/"))
        .map((step) => [step.with!.path, step.with!.key]);
    const [entry] = caches("test_web");
    expect([...caches("test_web"), ...caches("main_browser_deps")]).toEqual(
      Array.from({ length: 4 }, () => entry),
    );
    // Vite compares the installed lockfile, which depends on the install filter.
    const filter = (id: string) =>
      steps(id).find((step) => step.uses === "./.github/actions/setup-ci-deps")!.with![
        "install-args"
      ];
    expect(filter("main_browser_deps")).toBe(filter("test_web"));
  });

  it("reserves the full pnpm store upload for Lint on fresh runs", () => {
    const writers: string[] = [];
    for (const [id, job] of Object.entries(workflow.jobs)) {
      if (id === "main_caches") continue;
      for (const step of job.steps ?? []) {
        if (step.uses !== "./.github/actions/setup-ci-deps") continue;
        const inputs = (step as { with?: Record<string, string> }).with;
        if (inputs?.install === "false" || inputs?.["install-args"]) continue;
        if (inputs?.["save-pnpm-store"] !== "false") writers.push(id);
      }
    }
    expect(writers).toEqual(["lint"]);
    expect(workflow.jobs.lint!.steps).toContainEqual(
      expect.objectContaining({ with: { "save-pnpm-store": "true" } }),
    );
  });

  it("refreshes main's store only when its exact store or verification is missing", () => {
    type Step = {
      name?: string;
      id?: string;
      if?: string;
      uses?: string;
      run?: string;
      "continue-on-error"?: boolean;
      with?: Record<string, string>;
    };
    const action = YAML.parse(
      NodeFS.readFileSync(
        new URL("../.github/actions/setup-ci-deps/action.yml", import.meta.url),
        "utf8",
      ),
    ) as { runs: { steps: Array<Step> } };
    const own = (name: string) => action.runs.steps.find((step) => step.name === name)!;
    const steps = workflow.jobs.main_caches!.steps! as Array<Step>;
    const step = (id: string) => steps.find((candidate) => candidate.id === id)!;
    // The same entries setup-ci-deps restores and saves, for the whole-workspace store.
    expect(step("exact_store").with).toEqual({
      path: "${{ steps.store.outputs.path }}",
      key: own("Restore pnpm store").with!.key!.replace(
        "${{ steps.pnpm_store.outputs.namespace }}",
        "full",
      ),
      "lookup-only": true,
    });
    expect(step("exact_verified").with).toEqual({
      path: "${{ runner.temp }}/pnpm-metadata/lockfile-verified.jsonl",
      key: own("Restore lockfile verification").with!.key,
      "lookup-only": true,
    });
    expect(step("exact_store").uses).toBe(own("Restore pnpm store").uses);
    expect(step("store").run).toBe('echo "path=$(vp pm cache dir)" >> "$GITHUB_OUTPUT"');
    const refresh = steps.find((candidate) => candidate.name === "Refresh the Linux store")!;
    expect(refresh).toMatchObject({ uses: "./.github/actions/setup-ci-deps" });
    expect(refresh.with).toBeUndefined();
    // A lookup that fails is a miss: it neither fails the job nor skips the refresh.
    for (const id of ["exact_store", "exact_verified"])
      expect(step(id)["continue-on-error"], id).toBe(true);
    // `cache-hit` is one name in an Actions expression, a subtraction in JavaScript.
    const evaluate = (condition: string, steps: object) =>
      NodeVM.runInNewContext(condition.replaceAll(".cache-hit", '["cache-hit"]'), { steps });
    const lookup = (outcome: string, hit: string) => ({ outcome, outputs: { "cache-hit": hit } });
    expect(evaluate(step("exact_verified").if!, { exact_store: lookup("failure", "") })).toBe(
      false,
    );
    for (const [store, verified, runs] of [
      [lookup("success", "true"), lookup("success", "true"), false],
      [lookup("success", "true"), lookup("success", "false"), true],
      [lookup("success", "true"), lookup("failure", ""), true],
      [lookup("success", "false"), lookup("skipped", ""), true],
      [lookup("success", ""), lookup("skipped", ""), true],
      [lookup("failure", ""), lookup("skipped", ""), true],
      // A failure after the lookup set its output is still a miss.
      [lookup("failure", "true"), lookup("success", "true"), true],
      [lookup("success", "true"), lookup("failure", "true"), true],
    ] as const)
      expect(
        evaluate(refresh.if!, { exact_store: store, exact_verified: verified }),
        JSON.stringify([store, verified]),
      ).toBe(runs);
  });

  it("keeps setup-vp's own dependency store out of the workflows that share CI's 10 GB cache", () => {
    const directory = new URL("../.github/workflows/", import.meta.url);
    // Releases, and T3's mobile and preview workflows, which Scient's runs skip. Anything else
    // evicts main's caches with a second whole store: see Dependency caches in ci.md.
    const allowed = [
      "mobile-eas-preview.yml",
      "mobile-eas-production.yml",
      "mobile-showcase-screenshots.yml",
      "relay-preview-cleanup.yml",
      "relay-preview.yml",
      "release.yml",
      "scheduled-stable-candidate.yml",
      "web-preview.yml",
    ];
    const unexpected: string[] = [];
    for (const file of NodeFS.readdirSync(directory).filter((name) => name.endsWith(".yml"))) {
      const { jobs } = YAML.parse(NodeFS.readFileSync(new URL(file, directory), "utf8")) as {
        jobs: Record<string, { steps?: Array<{ uses?: string; with?: Record<string, unknown> }> }>;
      };
      const cached = Object.values(jobs).some((job) =>
        job.steps?.some(
          (step) =>
            step.uses?.startsWith("voidzero-dev/setup-vp@") &&
            (step.with?.cache ?? false) !== false,
        ),
      );
      if (cached && !allowed.includes(file)) unexpected.push(file);
    }
    expect(unexpected).toEqual([]);
  });

  // Git asks for a sparse checkout's file contents once per remote, so without the second one a
  // dropped or silent download fails the job.
  it("starts a checkout only from a complete, unmodified copy of main's files", () => {
    const check = workflow.jobs.lint!.steps!.find((step) => step.name === "Check main's files")!;
    using temp = NodeFS.mkdtempDisposableSync(NodePath.join(NodeOS.tmpdir(), "git-copy-"));
    const git = (cwd: string, ...args: string[]) =>
      NodeChildProcess.execFileSync(
        "git",
        ["-c", "user.name=CI", "-c", "user.email=ci@example.invalid", ...args],
        { cwd, encoding: "utf8", stdio: "pipe" },
      ).trim();
    const copies = NodePath.join(temp.path, "main");
    NodeFS.mkdirSync(copies);
    git(copies, "init", "-q");
    // Only what Git writes on Linux: on a Mac it adds settings about the file system.
    NodeFS.writeFileSync(
      NodePath.join(copies, ".git/config"),
      '[core]\n\trepositoryformatversion = 0\n\tfilemode = true\n[remote "origin"]\n' +
        "\turl = https://github.com/ScientFactory/scient-desktop\n",
    );
    NodeFS.writeFileSync(NodePath.join(copies, "file.txt"), "main\n");
    git(copies, "add", ".");
    git(copies, "commit", "-qm", "main");
    const blob = git(copies, "rev-parse", "HEAD:file.txt");
    let runs = 0;
    const run = (change: (copy: string) => void) => {
      const job = NodePath.join(temp.path, `job-${runs++}`);
      NodeFS.mkdirSync(NodePath.join(job, "temp"), { recursive: true });
      const cwd = NodePath.join(job, "workspace");
      NodeFS.mkdirSync(cwd);
      NodeFS.cpSync(NodePath.join(copies, ".git"), NodePath.join(cwd, ".git"), { recursive: true });
      change(NodePath.join(cwd, ".git"));
      const output = NodePath.join(job, "output");
      NodeFS.writeFileSync(output, "");
      NodeChildProcess.execFileSync("bash", ["-e", "-c", check.run!], {
        cwd,
        stdio: "pipe",
        env: {
          ...process.env,
          GITHUB_OUTPUT: output,
          GITHUB_REPOSITORY: "ScientFactory/scient-desktop",
          GITHUB_SERVER_URL: "https://github.com",
          RUNNER_TEMP: NodePath.join(job, "temp"),
        },
      });
      return { usable: NodeFS.readFileSync(output, "utf8"), files: NodeFS.readdirSync(cwd) };
    };
    expect(run(() => {})).toEqual({ usable: "usable=true\n", files: [".git", "file.txt"] });
    const none = { usable: "", files: [] };
    expect(run((copy) => NodeFS.rmSync(copy, { recursive: true }))).toEqual(none);
    const damage: Record<string, (copy: string) => void> = {
      "a missing object": (copy) =>
        NodeFS.rmSync(NodePath.join(copy, "objects", blob.slice(0, 2), blob.slice(2))),
      "no HEAD": (copy) => NodeFS.rmSync(NodePath.join(copy, "HEAD")),
      "a hook": (copy) =>
        NodeFS.writeFileSync(NodePath.join(copy, "hooks", "post-checkout"), "#!/bin/sh\n"),
      "a setting that runs a command": (copy) =>
        NodeFS.appendFileSync(NodePath.join(copy, "config"), "[core]\n\tfsmonitor = false\n"),
      "another repository": (copy) =>
        NodeFS.appendFileSync(
          NodePath.join(copy, "config"),
          '[remote "origin"]\n\turl = https://github.com/example/other\n',
        ),
    };
    for (const [name, change] of Object.entries(damage)) expect(run(change), name).toEqual(none);
  });

  it("gives every checkout in CI a silence limit and a second download", () => {
    const directory = new URL("../.github/workflows/", import.meta.url);
    const read = (file: string) =>
      YAML.parse(NodeFS.readFileSync(new URL(file, directory), "utf8")) as {
        jobs: Record<string, Job>;
      };
    const called = Object.values(workflow.jobs).flatMap(
      ({ uses }) => uses?.match(/^\.\/\.github\/workflows\/(.+)$/)?.[1] ?? [],
    );
    expect(called.length).toBeGreaterThan(0);
    const bare: string[] = [];
    for (const file of ["ci.yml", ...called])
      for (const [id, job] of Object.entries(read(file).jobs))
        for (const step of job.steps ?? [])
          if (
            step.uses?.startsWith("actions/checkout@") &&
            !(
              step.env?.GIT_HTTP_LOW_SPEED_LIMIT &&
              step.env.GIT_HTTP_LOW_SPEED_TIME &&
              step.env.GIT_CONFIG_KEY_0 === "remote.retry.url" &&
              step.env.GIT_CONFIG_KEY_1 === "remote.retry.promisor"
            )
          )
            bare.push(`${file}: ${id}`);
    expect(bare).toEqual([]);
  });

  it("saves packaging's large caches only from main", () => {
    type Step = { name?: string; if?: string; uses?: string; with?: { path?: string } };
    const LARGE = /scient-speech-probe|msvc\.outputs\.spectre|electron-builder/;
    const contexts = [
      ["pull_request", "refs/pull/1/merge"],
      ["merge_group", "refs/heads/gh-readonly-queue/main/pr-1-abc"],
      ["workflow_dispatch", "refs/heads/feature"],
      ["workflow_dispatch", "refs/heads/main"],
      ["push", "refs/heads/main"],
      ["schedule", "refs/heads/main"],
    ] as const;
    const saves: string[] = [];
    for (const [file, id] of [
      ["windows-packaging.yml", "package_windows"],
      ["linux-packaging.yml", "appimage"],
    ] as const) {
      const { jobs } = YAML.parse(
        NodeFS.readFileSync(new URL(`../.github/workflows/${file}`, import.meta.url), "utf8"),
      ) as { jobs: Record<string, { steps: Array<Step> }> };
      for (const step of jobs[id]!.steps) {
        if (!step.uses?.startsWith("actions/cache") || !LARGE.test(step.with?.path ?? "")) continue;
        if (step.uses.startsWith("actions/cache/restore@")) continue;
        // A plain actions/cache step has no condition here, so it would save from every event.
        const condition = (step.if ?? "true")
          .replace(/^\$\{\{ | \}\}$/g, "")
          .replaceAll(".cache-hit", '["cache-hit"]');
        // The restore action leaves cache-hit unset when it finds nothing.
        for (const hit of ["", "true"]) {
          const lookup = { outcome: "success", outputs: { "cache-hit": hit } };
          for (const [event_name, ref] of contexts)
            expect(
              NodeVM.runInNewContext(condition, {
                github: { event_name, ref },
                steps: { speech_cache: lookup, spectre_cache: lookup, electron_cache: lookup },
              }),
              `${file}: ${step.name} on ${event_name} at ${ref}, cache-hit "${hit}"`,
            ).toBe(ref === "refs/heads/main" && hit !== "true");
        }
        saves.push(`${file}: ${LARGE.exec(step.with!.path!)![0]}`);
      }
    }
    // Main still saves each of them, or every run would miss.
    expect(saves.toSorted()).toEqual([
      "linux-packaging.yml: scient-speech-probe",
      "windows-packaging.yml: electron-builder",
      "windows-packaging.yml: msvc.outputs.spectre",
      "windows-packaging.yml: scient-speech-probe",
    ]);
  });

  it("runs every workspace's tests exactly once across the package runners", () => {
    const steps = workflow.jobs.test!.steps as Array<{ name?: string; if?: string; run?: string }>;
    const parts = (
      workflow.jobs.test!.strategy!.matrix as unknown as {
        include: Array<{ part: number; packages: string }>;
      }
    ).include;
    const filters = (packages: string) =>
      [...packages.matchAll(/--filter '?([^' ]+)'?/g)].map((match) => match[1]!);
    // Mobile's suite is two tasks, each a step of its own on part 2. Only its React Compiler check
    // may be skipped, and only on an explicit `false`.
    const mobile = steps.filter((step) => step.run?.includes("--filter @t3tools/mobile "));
    expect(mobile.map((step) => /test:\w+$/.exec(step.run!)?.[0])).toEqual([
      "test:runtime",
      "test:compiler",
    ]);
    const runs = (step: { if?: string }, part: number, mobile_compiler: string) =>
      NodeVM.runInNewContext(step.if!.slice(3, -2), {
        cancelled: () => false,
        matrix: { part },
        needs: { changes: { outputs: { mobile_compiler } } },
      });
    for (const part of [1, 2, 3])
      for (const output of ["true", "", "false"]) {
        expect(runs(mobile[0]!, part, output)).toBe(part === 2);
        expect(runs(mobile[1]!, part, output)).toBe(part === 2 && output !== "false");
      }
    // Part 1 runs everything except the server, web and root packages and what runs elsewhere.
    const named = ["@t3tools/mobile", ...parts.slice(1).flatMap((part) => filters(part.packages))];
    expect(new Set(named).size).toBe(named.length);
    const testable = (readWorkspace() as Array<{ name: string; hasTest: boolean }>)
      .filter((pkg) => pkg.hasTest)
      .map((pkg) => pkg.name);
    for (const name of named) expect(testable).toContain(name);
    expect(filters(parts[0]!.packages).toSorted()).toEqual(
      ["!t3", "!@t3tools/monorepo", "!@t3tools/web", ...named.map((name) => `!${name}`)].toSorted(),
    );
    expect(workflow.jobs.test!.name).toBe(
      "${{ matrix.part == 1 && 'Test' || format('Test {0}', matrix.part) }}",
    );
    expect(workflow.jobs.build!.if).not.toContain("needs.changes.outputs");
    for (const id of ["test", "test_web", "test_server"])
      expect(workflow.jobs[id]!.if!.match(/needs\.changes\.outputs\.\w+/g)).toEqual([
        "needs.changes.outputs.notes_only",
      ]);
  });
});
