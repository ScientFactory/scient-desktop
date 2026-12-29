// oxlint-disable effecttsgo/node-builtin-import -- Vite loads this before dependency installation and service initialization.
import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

interface CachedTestTask {
  command: string;
  cwd?: string;
  dependsOn?: Array<string>;
  cache:
    | false
    | {
        input: Array<string | { auto: true }>;
        output: Array<string>;
        untrackedEnv: Array<string>;
      };
}

interface TaskRunSummary {
  tasks: Array<{
    task_name: string;
    command: string;
    result: { CacheHit?: { source: string; saved_duration_ms: number } };
  }>;
}

// Vite Task records every directory Vitest's `include` globs list as an input, so a new file anywhere
// would miss every cached task; generated commands set this marker to include only the named files.
// Inspect with `vp run -vv` (each cached run's inputs) or `vp run --dry-run --json` (would it hit).
const includeMarker = "T3_CACHED_TEST_INCLUDE";

/** The literal `test.include` for a generated cached test command, or undefined for any other run. */
export async function cachedTestInclude(
  env = process.env,
  argv = process.argv,
  cwd = process.cwd(),
) {
  if (env[includeMarker] !== "1") return undefined;
  const root = NodePath.resolve(import.meta.dirname, "../..");
  // SCIENT-FORK:START — Scient's runner (below) names its files after `--`.
  const separator = argv.indexOf("--");
  const { cliTestFiles } = await import("./cli-test-files.ts");
  const files =
    argv[1] && NodePath.resolve(argv[1]) === import.meta.filename && separator >= 0
      ? argv
          .slice(separator + 1)
          .map((file) => NodePath.relative(root, NodePath.resolve(cwd, file)).replaceAll("\\", "/"))
      : await cliTestFiles(argv, cwd);
  // SCIENT-FORK:END
  return files?.map((file) =>
    NodePath.relative(cwd, NodePath.join(root, file))
      .replaceAll("\\", "/")
      .replace(/[\\*?[\]{}()!+@|]/g, "\\$&"),
  );
}

// vp keeps one last-summary.json per cache, rewritten by every `vp run`, so a run is
// recognized by an uncached task that every test depends on and that carries its id.
const runTask = "test-cache:run";
const runCommand = (run: string) => `node -e "" ${run}`;

export function readRunSummary(cacheRoot: string, run: string): TaskRunSummary | undefined {
  try {
    for (const entry of NodeFS.readdirSync(cacheRoot, { withFileTypes: true })) {
      if (!entry.isDirectory() && !entry.isSymbolicLink()) continue;
      try {
        const summary: TaskRunSummary = JSON.parse(
          NodeFS.readFileSync(NodePath.join(cacheRoot, entry.name, "last-summary.json"), "utf8"),
        );
        if (summary.tasks.some((task) => task.command === runCommand(run))) return summary;
      } catch {
        continue;
      }
    }
  } catch {
    return undefined;
  }
}

export function matchesTestPath(file: string, filters: Array<string>) {
  return (
    filters.length === 0 ||
    filters.some((filter) => filter === "" || file === filter || file.startsWith(`${filter}/`))
  );
}

// Their `test` task is in their vite.config.ts, not package.json, and runs with the root config.
const rootConfigTestPackages = new Set([
  "evals",
  "infra/relay",
  "infra/task-cache",
  "oxlint-plugin-t3code",
  "packages/contracts",
  "packages/effect-acp",
  "packages/effect-codex-app-server",
  "packages/issue-tracker-jira",
  "packages/issue-tracker-linear",
  "packages/provider-acp",
  "packages/provider-acp-registry",
  "packages/provider-core",
  "packages/provider-cursor",
  "packages/provider-fx",
  "packages/provider-kiro",
  "packages/provider-muse",
  "packages/provider-opencode",
  "packages/provider-pi",
  "packages/provider-testing",
  "packages/secret-provider-core",
  "packages/secret-provider-onepassword",
  "packages/shared",
  "packages/source-control-azure-devops",
  "packages/source-control-bitbucket",
  "packages/source-control-bitbucket-data-center",
  "packages/source-control-core",
  "packages/source-control-cursor-origin",
  "packages/source-control-forgejo",
  "packages/source-control-gitcafe",
  "packages/source-control-github",
  "packages/source-control-gitlab",
  "packages/source-control-tanstack-source",
  "packages/ssh",
  "packages/tailscale",
]);

// The request arrives as a file because Linux caps one environment string at 128 KiB, which the
// checkout's full test list nearly fills.
export function cachedTestTasks(
  requestFile: string | undefined,
  root = NodePath.resolve(import.meta.dirname, "../.."),
): Record<string, CachedTestTask> {
  if (!requestFile) return {};
  const request: unknown = JSON.parse(NodeFS.readFileSync(requestFile, "utf8"));
  if (
    typeof request !== "object" ||
    request === null ||
    !("files" in request) ||
    !Array.isArray(request.files) ||
    !("groupSize" in request) ||
    typeof request.groupSize !== "number" ||
    !Number.isSafeInteger(request.groupSize) ||
    request.groupSize < 1 ||
    !("run" in request) ||
    typeof request.run !== "string" ||
    !/^[\w-]+$/.test(request.run)
  ) {
    throw new Error("Invalid cached test request");
  }
  const uncached = "uncached" in request ? request.uncached : [];
  if (!Array.isArray(uncached) || !uncached.every((file) => typeof file === "string")) {
    throw new Error("Invalid uncached test files");
  }
  // Vite+ takes ready tasks in descending name order. Rank before grouping so
  // the server sequencer's longest files keep priority throughout the shard.
  const ranks = new Map<string, number>();
  const rankWidth = String(request.files.length).length;
  for (const file of request.files) {
    if (
      typeof file !== "string" ||
      NodePath.isAbsolute(file) ||
      file.split(/[\\/]/).includes("..") ||
      !/\.(?:test|spec|story)\.[cm]?[jt]sx?$/.test(file)
    ) {
      throw new Error("Cached tests must be test files inside the checkout");
    }
    if (!ranks.has(file)) ranks.set(file, request.files.length - ranks.size);
  }
  const tasks: Record<string, CachedTestTask> = {};
  const sorted = [...ranks.keys()].sort();
  // SCIENT-FORK:START — a package's configured suite can include files outside its directory.
  const packageDir = "packageDir" in request ? request.packageDir : undefined;
  if (
    packageDir !== undefined &&
    (typeof packageDir !== "string" ||
      NodePath.isAbsolute(packageDir) ||
      packageDir.split(/[\\/]/).includes(".."))
  ) {
    throw new Error("Invalid cached test package directory");
  }
  // SCIENT-FORK:END
  const owners = new Map<string, string>();
  const owningDirectory = (file: string) => {
    if (packageDir !== undefined) return NodePath.resolve(root, packageDir);
    const folder = NodePath.dirname(NodePath.join(root, file));
    let directory = owners.get(folder);
    if (directory === undefined) {
      directory = folder;
      while (directory !== root && !NodeFS.existsSync(NodePath.join(directory, "package.json"))) {
        directory = NodePath.dirname(directory);
      }
      owners.set(folder, directory);
    }
    return directory;
  };
  const packages = new Map<string, Array<string>>();
  for (const file of sorted) {
    const directory = owningDirectory(file);
    const entries = packages.get(directory) ?? [];
    entries.push(file);
    packages.set(directory, entries);
  }
  for (const [directory, entries] of packages) {
    const name = NodePath.relative(root, directory).replaceAll("\\", "/");
    const manifest: unknown = JSON.parse(
      NodeFS.readFileSync(NodePath.join(directory, "package.json"), "utf8"),
    );
    const command =
      directory !== root &&
      typeof manifest === "object" &&
      manifest !== null &&
      "scripts" in manifest &&
      typeof manifest.scripts === "object" &&
      manifest.scripts !== null &&
      "test" in manifest.scripts &&
      typeof manifest.scripts.test === "string"
        ? manifest.scripts.test
        : rootConfigTestPackages.has(name)
          ? `vp test run --config ${NodePath.posix.relative(name, "vite.config.ts")} --dir .`
          : "vp test run";
    if (!command.startsWith("vp test run")) {
      throw new Error(`Unsupported test command in ${directory}`);
    }
    const cacheable = entries.filter((file) => !uncached.includes(file));
    const groups: Array<Array<string>> = [];
    for (let index = 0; index < cacheable.length; index += request.groupSize) {
      groups.push(cacheable.slice(index, index + request.groupSize));
    }
    groups.push(...entries.filter((file) => uncached.includes(file)).map((file) => [file]));
    const quoteRelativePath = (path: string) => {
      const relative = NodePath.relative(directory, path).split(NodePath.sep).join("/");
      return `'${relative.replaceAll("'", "'\"'\"'")}'`;
    };
    const runner = quoteRelativePath(NodePath.join(import.meta.dirname, "cached-tests.ts"));
    for (const group of groups) {
      const key = NodeCrypto.createHash("sha256").update(group.join("\0")).digest("hex");
      const workerOptions = group.length > 1 ? " --isolate --maxWorkers=1" : "";
      const paths = group.map((file) => quoteRelativePath(NodePath.join(root, file))).join(" ");
      const cached = !uncached.includes(group[0]!);
      const rank = group.reduce((best, file) => Math.max(best, ranks.get(file)!), 0);
      tasks[`test-cache:${String(rank).padStart(rankWidth, "0")}-${key}`] = {
        dependsOn: [runTask],
        command: `${cached ? `${includeMarker}=1 ` : ""}node ${runner} ${command.slice("vp ".length)}${workerOptions} -- ${paths}`,
        ...(directory === root ? {} : { cwd: NodePath.relative(root, directory) }),
        cache: cached
          ? {
              // Vitest reads and rewrites these caches while running otherwise unchanged tests.
              input: [
                { auto: true },
                "!**/node_modules/.vite/**",
                "!**/node_modules/.vitest-cache/**",
              ],
              output: [],
              // Vite+ withholds GITHUB_* from cached tasks; Vitest needs these for CI annotations
              // and the job summary.
              untrackedEnv: ["GITHUB_ACTIONS", "GITHUB_STEP_SUMMARY"],
            }
          : false,
      };
    }
  }
  return {
    ...tasks,
    [runTask]: { command: runCommand(request.run), cache: false },
    "test-cache": { command: 'node -e ""', dependsOn: Object.keys(tasks), cache: false },
  };
}

// SCIENT-FORK:START — select exact Vitest specifications and verify the files reported.
export function verifyExecutedFiles(files: string[], testResults: Array<{ name: string }>): void {
  const expected = new Set(files.map((file) => NodePath.resolve(file)));
  const executed = new Set(testResults.map(({ name }) => NodePath.resolve(name)));
  const missing = files.filter((file) => !executed.has(NodePath.resolve(file)));
  if (missing.length) throw new Error(`Vitest did not run selected files: ${missing.join(", ")}`);
  const unexpected = [...executed].filter((file) => !expected.has(file));
  if (unexpected.length) throw new Error(`Vitest ran unexpected files: ${unexpected.join(", ")}`);
}

if (import.meta.main) {
  const args = process.argv.slice(2);
  const separator = args.indexOf("--");
  if (separator < 0 || separator === args.length - 1)
    throw new Error("Missing cached test selection");
  const files = args.slice(separator + 1);
  using directory = NodeFS.mkdtempDisposableSync(
    NodePath.join(NodeOS.tmpdir(), "cached-test-results-"),
  );
  const report = NodePath.join(directory.path, "results.json");
  const { createVitest, parseCLI } = await import("vite-plus/test/node");
  const { options } = parseCLI([
    "vitest",
    ...args.slice(1, separator),
    "--reporter=default",
    "--reporter=json",
    `--outputFile.json=${report}`,
  ]);
  process.env.TEST = "true";
  process.env.VITEST = "true";
  process.env.NODE_ENV ??= "test";
  const context = await createVitest({ ...options, watch: false });
  try {
    await context.standalone();
    const specs = files.flatMap((file) =>
      context.getModuleSpecifications(NodePath.resolve(file).split(NodePath.sep).join("/")),
    );
    await context.runTestSpecifications(specs);
    if (!process.exitCode) {
      const { testResults }: { testResults: Array<{ name: string }> } = JSON.parse(
        NodeFS.readFileSync(report, "utf8"),
      );
      verifyExecutedFiles(files, testResults);
    }
  } finally {
    await context.close();
  }
}
// SCIENT-FORK:END
