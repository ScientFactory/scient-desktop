// oxlint-disable effecttsgo/node-builtin-import, effecttsgo/global-console -- reason not recorded before the move to Oxlint
// Runs only the test suites affected by this branch's changes (including uncommitted and
// untracked files), reusing the same ownership map and fail-closed gates as CI.
//
//   vp run test:affected                  compare against closest remote main merge-base
//   vp run test:affected <ref>            compare against merge-base with <ref>
//   vp run test:affected --dry-run        print affected packages, Node tests, and CI gates
//   vp run test:affected --include-heavy  also run selected web/server suites (even on a cold cache)
//   vp run test:affected --no-cached      use normal package test commands
//   vp run test:affected --server-workers 4
//   vp run test:affected --all            force full workspace test run
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodeModule from "node:module";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeURL from "node:url";
import * as NodeUtil from "node:util";

import * as HostProcess from "@t3tools/shared/HostProcess";

import { vitePlusCommand } from "./check-changed-command.ts";

const require = NodeModule.createRequire(import.meta.url);
const { decide, readWorkspace } = require("../.github/scripts/ci-changes.cjs") as {
  readWorkspace: () => Array<WorkspacePackage>;
  decide: (
    files: string[] | null,
    packages: ReadonlyArray<WorkspacePackage>,
    full: boolean,
    context?: { base?: string; head?: string; cwd?: string } | null,
  ) => {
    affected: string[];
    outputs: Record<string, string | boolean>;
  };
};
const { computeQualificationSuites } = require("../.github/scripts/compute-ci-gate.mjs") as {
  computeQualificationSuites: (
    paths: ReadonlyArray<string>,
    context?: {
      base?: string;
      head?: string;
      cwd?: string;
      packages?: ReadonlyArray<WorkspacePackage>;
    } | null,
  ) => {
    realKernel: boolean;
    managedPython: boolean;
    pythonProduct: boolean;
    platforms: string;
  };
};
const { needsLinuxPackaging, needsRemoteServerPackaging, needsWindowsPackaging } =
  require("../.github/scripts/windows-packaging-ci-gate.mjs") as {
    needsWindowsPackaging: (paths: ReadonlyArray<string>, context?: unknown) => boolean;
    needsRemoteServerPackaging: (paths: ReadonlyArray<string>, context?: unknown) => boolean;
    needsLinuxPackaging: (paths: ReadonlyArray<string>, context?: unknown) => boolean;
  };
const { needsWindowsOverleaf } = require("../.github/scripts/overleaf-windows-ci-gate.mjs") as {
  needsWindowsOverleaf: (paths: ReadonlyArray<string>, context?: unknown) => boolean;
};
const { needsMacOverleaf } = require("../.github/scripts/overleaf-macos-ci-gate.mjs") as {
  needsMacOverleaf: (paths: ReadonlyArray<string>, context?: unknown) => boolean;
};
const { needsDocumentLab } = require("../.github/scripts/document-lab-ci-gate.mjs") as {
  needsDocumentLab: (paths: ReadonlyArray<string>, context?: unknown) => boolean;
};

export interface WorkspacePackage {
  readonly name: string;
  readonly dir: string;
  readonly hasTest: boolean;
  readonly deps: ReadonlyArray<string>;
}

export interface AffectedTestPlan {
  readonly files: ReadonlyArray<string>;
  readonly full: boolean;
  readonly packages: ReadonlyArray<WorkspacePackage>;
  readonly nodeTests: ReadonlyArray<string>;
  readonly ciGates: {
    readonly rust: boolean;
    readonly releaseSmoke: boolean;
    readonly mobileNative: boolean;
    readonly windowsOverleaf: boolean;
    readonly macosOverleaf: boolean;
    readonly windowsPackaging: boolean;
    readonly remoteServerPackaging: boolean;
    readonly linuxPackaging: boolean;
    readonly documentLab: boolean;
    readonly compute: {
      readonly realKernel: boolean;
      readonly managedPython: boolean;
      readonly pythonProduct: boolean;
      readonly platforms: string;
    };
  };
}

const NODE_TEST_FILE = /\.test\.[cm]?js$/;

function listAllGithubScriptTests(root: string): string[] {
  const dir = NodePath.join(root, ".github/scripts");
  if (!NodeFS.existsSync(dir)) return [];
  return NodeFS.readdirSync(dir)
    .filter((entry) => NODE_TEST_FILE.test(entry))
    .map((entry) => `.github/scripts/${entry}`)
    .sort();
}

const CROSS_FILE_NODE_TESTS: ReadonlyArray<readonly [RegExp, string]> = [
  [
    /^scripts\/qualify-linux-packaged-runtime\.mjs$/,
    ".github/scripts/linux-packaging-probe.test.mjs",
  ],
];

export function selectNodeTests(files: ReadonlyArray<string>, root: string): string[] {
  const selected = new Set<string>();
  let runAllGithubScriptTests = false;

  for (const file of files) {
    for (const [pattern, target] of CROSS_FILE_NODE_TESTS) {
      if (pattern.test(file) && NodeFS.existsSync(NodePath.join(root, target))) {
        selected.add(target);
      }
    }
    if (
      file.startsWith(".github/workflows/") ||
      file.startsWith(".github/actions/") ||
      file === ".github/scripts/ci-quarantine.json" ||
      file === "docs/operations/ci-flakes.md"
    ) {
      runAllGithubScriptTests = true;
      continue;
    }
    if (file.startsWith(".github/scripts/")) {
      if (NODE_TEST_FILE.test(file) && NodeFS.existsSync(NodePath.join(root, file))) {
        selected.add(file);
      } else {
        const stem = NodePath.posix.basename(file).replace(/\.[cm]?[jt]s$/, "");
        for (const candidate of listAllGithubScriptTests(root)) {
          if (NodePath.posix.basename(candidate).startsWith(`${stem}.`)) {
            selected.add(candidate);
          }
        }
        // Shared helper changes (ci-gate-inputs, lockfile-impact, ci-comparison-base, ci-changes)
        // affect multiple gate scripts, so run the full .github/scripts Node suite.
        if (
          stem === "ci-gate-inputs" ||
          stem === "lockfile-impact" ||
          stem === "ci-comparison-base" ||
          stem === "ci-changes" ||
          stem === "ci-check"
        ) {
          runAllGithubScriptTests = true;
        }
      }
    }
  }

  if (runAllGithubScriptTests) {
    for (const candidate of listAllGithubScriptTests(root)) selected.add(candidate);
  }
  return [...selected].sort();
}

export function planAffectedTests({
  files,
  packages,
  root,
  base,
  head,
  forceAll = false,
}: {
  readonly files: ReadonlyArray<string>;
  readonly packages: ReadonlyArray<WorkspacePackage>;
  readonly root: string;
  readonly base?: string | undefined;
  readonly head?: string | undefined;
  readonly forceAll?: boolean | undefined;
}): AffectedTestPlan {
  const context = base && head ? { base, head, cwd: root, packages } : null;
  const { affected, outputs } = decide([...files], packages, false, context);
  const testable = packages
    .filter((pkg) => pkg.hasTest && (forceAll || affected.includes(pkg.name)))
    .sort((a, b) => a.name.localeCompare(b.name));
  const allTestableCount = packages.filter((pkg) => pkg.hasTest).length;
  const full = forceAll || (files.length > 0 && testable.length === allTestableCount);
  // Fail closed on Node tests whenever ownership fell back to all workspace packages.
  const nodeTests = full ? listAllGithubScriptTests(root) : selectNodeTests(files, root);

  const compute = computeQualificationSuites(files, context);
  return {
    files: [...files],
    full,
    packages: testable,
    nodeTests,
    ciGates: {
      rust: Boolean(outputs.rust),
      releaseSmoke: Boolean(outputs.release_smoke),
      mobileNative: Boolean(outputs.mobile_native),
      windowsOverleaf: needsWindowsOverleaf(files, context),
      macosOverleaf: needsMacOverleaf(files, context),
      windowsPackaging: needsWindowsPackaging(files, context),
      remoteServerPackaging: needsRemoteServerPackaging(files, context),
      linuxPackaging: needsLinuxPackaging(files, context),
      documentLab: needsDocumentLab(files, context),
      compute,
    },
  };
}

function git(cwd: string, args: ReadonlyArray<string>): string {
  return NodeChildProcess.execFileSync("git", ["-c", "core.quotePath=false", ...args], {
    cwd,
    encoding: "utf8",
    maxBuffer: 64 * 1024 * 1024,
  });
}

function isScopedInput(path: string): boolean {
  return (
    NodePath.posix.basename(path) === "package.json" ||
    ["pnpm-lock.yaml", "pnpm-workspace.yaml", "apps/server/vite.config.ts"].includes(path)
  );
}

export function scopedGitInputs(root: string) {
  // Porcelain -z uses slash-separated paths and puts a rename/copy source in the next field.
  const status = git(root, ["status", "--porcelain=v1", "-z", "-uall"]).split("\0");
  let dirty = false;
  for (let i = 0; i < status.length; i++) {
    const entry = status[i]!;
    if (isScopedInput(entry.slice(3))) dirty = true;
    if (/[RC]/.test(entry.slice(0, 2)) && isScopedInput(status[++i]!)) dirty = true;
  }
  const hiddenChanges: string[] = [];
  for (const entry of git(root, ["ls-files", "-v", "--stage", "-z"]).split("\0")) {
    if (!/^[a-zS] /.test(entry)) continue;
    const tab = entry.indexOf("\t");
    const path = entry.slice(tab + 1);
    if (!isScopedInput(path)) continue;
    const [, mode, blob] = entry.slice(0, tab).split(" ");
    const stat = NodeFS.lstatSync(NodePath.join(root, path), { throwIfNoEntry: false });
    if (
      !stat?.isFile() ||
      !mode?.startsWith("100") ||
      git(root, ["hash-object", "--", path]).trim() !== blob
    ) {
      hiddenChanges.push(path);
    }
  }
  return {
    head: dirty || hiddenChanges.length > 0 ? undefined : git(root, ["rev-parse", "HEAD"]).trim(),
    hiddenChanges,
  };
}

function countTestFiles(root: string, dir: string): number {
  const paths = git(root, [
    "ls-files",
    "-z",
    "--cached",
    "--others",
    "--exclude-standard",
    "--",
    dir,
  ]);
  return [...new Set(paths.split("\0"))].filter(
    (file) =>
      /\.(?:test|spec)\.[cm]?[jt]sx?$/.test(file) && NodeFS.existsSync(NodePath.join(root, file)),
  ).length;
}

function displayArg(arg: string): string {
  return /^[\w@./=:-]+$/.test(arg) ? arg : `'${arg.replaceAll("'", "'\"'\"'")}'`;
}

function resolveComparisonBase(root: string, explicitRef?: string): { ref: string; base: string } {
  const candidates = explicitRef
    ? [{ ref: explicitRef, rev: explicitRef }]
    : git(root, ["remote"])
        .split("\n")
        .filter(Boolean)
        .map((name) => ({ ref: `${name}/main`, rev: `refs/remotes/${name}/main` }));
  let closest: { ref: string; base: string; ahead: number } | undefined;
  for (const { ref, rev } of candidates) {
    let base: string;
    try {
      base = git(root, ["merge-base", "HEAD", rev]).trim();
    } catch {
      continue;
    }
    if (!base) continue;
    const ahead = Number(git(root, ["rev-list", "--count", `${base}..HEAD`]).trim());
    if (!closest || ahead < closest.ahead) closest = { ref, base, ahead };
  }
  if (!closest) {
    const tried = candidates.map(({ ref }) => ref).join(", ") || "a remote main";
    throw new Error(`test:affected: no merge base with ${tried}. Run git fetch or pass a ref.`);
  }
  return { ref: closest.ref, base: closest.base };
}

function defaultServerWorkers(): number {
  const cpus = NodeOS.availableParallelism();
  const gib = Math.floor(NodeOS.totalmem() / 1024 ** 3);
  return Math.max(1, Math.min(4, Math.floor(cpus / 2), Math.floor(gib / 4)));
}

function formatCiGates(gates: AffectedTestPlan["ciGates"]): string[] {
  const active: string[] = [];
  if (gates.rust) active.push("rust");
  if (gates.releaseSmoke) active.push("release_smoke");
  if (gates.mobileNative) active.push("mobile_native");
  if (gates.windowsOverleaf) active.push("overleaf_windows");
  if (gates.macosOverleaf) active.push("overleaf_macos (advisory)");
  if (gates.windowsPackaging) active.push("windows_packaging");
  if (gates.remoteServerPackaging) active.push("remote_server_packaging");
  if (gates.linuxPackaging) active.push("linux_packaging");
  if (gates.documentLab) active.push("document_lab");
  if (gates.compute.realKernel || gates.compute.managedPython || gates.compute.pythonProduct) {
    const suites = [
      gates.compute.realKernel ? "kernel" : null,
      gates.compute.managedPython ? "managed" : null,
      gates.compute.pythonProduct ? "product" : null,
    ].filter(Boolean);
    active.push(`compute_native (${suites.join("+")}, ${gates.compute.platforms})`);
  }
  return active;
}

function resolveVpCommand(
  root: string,
  args: ReadonlyArray<string>,
): [command: string, args: Array<string>] {
  const platform = HostProcess.Platform.defaultValue();
  if (platform === "win32") return vitePlusCommand(args, platform);
  const localVp = NodePath.join(root, "node_modules/.bin/vp");
  if (NodeFS.existsSync(localVp)) return [localVp, [...args]];
  return vitePlusCommand(args, platform);
}

function runCommand(command: string, args: ReadonlyArray<string>, cwd: string): number {
  const result = NodeChildProcess.spawnSync(command, args, {
    cwd,
    stdio: "inherit",
  });
  if (result.error) throw result.error;
  return result.status ?? 1;
}

export function cachedTestArgs(workers: number, groupSize = "4") {
  const size = Number(groupSize);
  if (!Number.isSafeInteger(size) || size < 1)
    throw new Error("--group-size must be a positive integer");
  return [
    "scripts/test-cached.ts",
    "--concurrency",
    String(workers),
    "--group-size",
    String(size),
    "--package",
  ];
}

function main(): void {
  const root = NodePath.resolve(import.meta.dirname, "..");
  const cliArgs = process.argv.slice(process.argv[2] === "--" ? 3 : 2);
  const { values, positionals } = NodeUtil.parseArgs({
    args: cliArgs,
    allowPositionals: true,
    options: {
      "dry-run": { type: "boolean", default: false },
      cached: { type: "boolean" },
      "no-cached": { type: "boolean" },
      uncached: { type: "boolean" },
      "include-heavy": { type: "boolean" },
      all: { type: "boolean", default: false },
      "server-workers": { type: "string" },
      "group-size": { type: "string" },
      help: { type: "boolean", short: "h", default: false },
    },
  });

  if (values.help) {
    console.log(
      "Usage: vp run test:affected [ref] [--dry-run] [--cached (default) | --no-cached | --uncached] [--group-size <n>] [--server-workers <n>] [--include-heavy | --all]",
    );
    return;
  }

  const useCache = !(values["no-cached"] || values.uncached);
  if (!useCache && values.cached)
    throw new Error("Choose either --cached or --no-cached/--uncached");

  const serverWorkers = values["server-workers"]
    ? Number(values["server-workers"])
    : defaultServerWorkers();
  if (!Number.isSafeInteger(serverWorkers) || serverWorkers < 1) {
    throw new Error("--server-workers must be a positive integer");
  }

  const { ref, base } = resolveComparisonBase(root, positionals[0]);
  const changed = git(root, ["diff", "--name-only", "--no-renames", "-z", base, "--"])
    .split("\0")
    .filter(Boolean);
  const untracked = git(root, ["ls-files", "--others", "--exclude-standard", "-z"])
    .split("\0")
    .filter(Boolean);
  const { head, hiddenChanges } = scopedGitInputs(root);
  const files = [...new Set([...changed, ...untracked, ...hiddenChanges])].sort();

  const packages = readWorkspace();
  const plan = planAffectedTests({
    files,
    packages,
    root,
    base,
    head,
    forceAll: Boolean(values.all),
  });

  console.log(
    `test:affected: ${files.length} changed file(s) since ${base.slice(0, 12)} (${ref})` +
      (plan.full ? " [all testable packages selected]" : ""),
  );
  const heavy = new Map(
    plan.packages
      .filter((pkg) => pkg.dir === "apps/web" || pkg.dir === "apps/server")
      .map((pkg) => [
        pkg.dir,
        `${pkg.name} (~${countTestFiles(root, pkg.dir)} Git-listed test files)`,
      ]),
  );
  console.log(
    `  Packages (${plan.packages.length}): ${plan.packages.map((pkg) => heavy.get(pkg.dir) ?? pkg.name).join(", ") || "none"}`,
  );
  console.log(`  Node tests (${plan.nodeTests.length}): ${plan.nodeTests.join(", ") || "none"}`);
  const activeGates = formatCiGates(plan.ciGates);
  console.log(`  CI gates: ${activeGates.join(", ") || "none (core lanes only)"}`);

  const holdHeavy = heavy.size > 0 && !values["include-heavy"] && !values.all;
  const runnable = plan.packages.filter((pkg) => !holdHeavy || !heavy.has(pkg.dir));
  if (holdHeavy) {
    const optIn = ["--include-heavy", ...cliArgs.filter((arg) => arg !== "--dry-run")];
    console.error(`Held back: ${[...heavy.values()].join(", ")}. A cold cache runs every selected file.
  Use vp run check:changed ${displayArg(ref)} or focused vp test run <files>.
  To run the full affected suites: vp run test:affected ${optIn.map(displayArg).join(" ")}`);
  }
  const dryRun = values["dry-run"];
  let exitCode = 0;
  const run = (program: "node" | "vp", args: string[]) => {
    console.log(`> ${program} ${args.map(displayArg).join(" ")}`);
    if (dryRun) return;
    const [cmd, cmdArgs] =
      program === "node" ? [process.execPath, args] : resolveVpCommand(root, args);
    const status = runCommand(cmd, cmdArgs, root);
    exitCode ||= status;
  };

  // Mobile's nested module manifests would run their tests outside the mobile Vitest projects.
  const cached = useCache ? runnable.filter((pkg) => pkg.dir !== "apps/mobile") : [];
  const cacheArgs = useCache ? cachedTestArgs(serverWorkers, values["group-size"]) : [];
  if (plan.nodeTests.length) run("node", ["--test", ...plan.nodeTests]);
  for (const pkg of cached) run("node", [...cacheArgs, pkg.dir]);
  const regular = runnable.filter((pkg) => !cached.includes(pkg));
  const nonServer = regular.filter((pkg) => pkg.name !== "t3");
  if (nonServer.length) {
    run("vp", [
      "run",
      "--parallel",
      "--concurrency-limit",
      String(Math.min(4, nonServer.length)),
      ...nonServer.flatMap((pkg) => ["--filter", pkg.name]),
      "test",
    ]);
  }
  if (regular.some((pkg) => pkg.name === "t3")) {
    run("vp", [
      "run",
      "--filter",
      "t3",
      "test",
      "--fileParallelism",
      `--maxWorkers=${serverWorkers}`,
    ]);
  }
  if (!plan.packages.length && !plan.nodeTests.length) console.log("No affected tests to run.");
  if (holdHeavy && !dryRun) {
    console.error("Affected run incomplete: the heavy suites listed above were held back.");
    exitCode ||= 1;
  }
  if (exitCode) process.exitCode = exitCode;
}

if (process.argv[1] && import.meta.url === NodeURL.pathToFileURL(process.argv[1]).href) {
  main();
}
