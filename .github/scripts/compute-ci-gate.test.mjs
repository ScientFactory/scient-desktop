import * as NodeAssert from "node:assert/strict";
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeURL from "node:url";
import * as NodeTest from "node:test";
import {
  computeQualificationSuites,
  intelToolkitTier,
  toolkitTransitions,
  needsComputeQualification,
  testGatePasses,
} from "./compute-ci-gate.mjs";

const suites = (realKernel, managedPython, pythonProduct, platforms) => ({
  realKernel,
  managedPython,
  pythonProduct,
  platforms,
});
const neither = suites(false, false, false, "none");
const kernel = suites(true, false, false, "all");
const managed = suites(false, true, false, "all");
const both = suites(true, true, false, "all");
const linux = suites(true, true, false, "linux");
const product = "apps/server/src/scient/compute/ComputeProduct.integration.test.ts";

NodeTest.test(
  "both managed sequences flip one toolkit at a time, retain all-on and end at base",
  () => {
    const full = toolkitTransitions();
    NodeAssert.deepEqual(new Set(full), new Set([0, 1, 2, 3, 4, 5, 6, 7]));
    const pairwise = toolkitTransitions("pairwise");
    NodeAssert.throws(() => toolkitTransitions("unknown"), /Unknown managed toolkit tier/);
    for (const [sequence, length] of [
      [full, 8],
      [pairwise, 6],
    ]) {
      NodeAssert.equal(sequence.length, length);
      NodeAssert.ok(sequence.includes(7));
      NodeAssert.equal(sequence.at(-1), 0);
      let previous = 0;
      for (const mask of sequence) {
        NodeAssert.ok([1, 2, 4].includes(previous ^ mask), `transition ${previous} -> ${mask}`);
        previous = mask;
      }
      for (const pair of [3, 5, 6]) {
        NodeAssert.equal(new Set(sequence.map((mask) => mask & pair)).size, 4, `pair ${pair}`);
      }
    }
    NodeAssert.deepEqual(pairwise, [1, 3, 7, 6, 4, 0]);
  },
);

NodeTest.test("a managed input promotes the entire Intel diff to full", () => {
  const runtime = "apps/server/src/scient/compute/PythonComputeRuntime.ts";
  NodeAssert.equal(intelToolkitTier([runtime]), "pairwise");
  for (const path of [
    "managed-python/bridge-host/uv.lock",
    "managed-python/bundled-recipes.json",
    "ComputeRecipeSource.ts",
    "ManagedPythonProvisioner.ts",
    "ManagedPythonProduct.bench.ts",
    "PythonToolkitCatalog.ts",
  ])
    NodeAssert.equal(
      intelToolkitTier([runtime, `apps/server/src/scient/compute/${path}`]),
      "full",
      path,
    );
  for (const path of [
    "apps/server/scripts/compute-recipes.ts",
    ".github/workflows/scient-compute-recipes.yml",
  ]) {
    NodeAssert.equal(intelToolkitTier([path]), "full", path);
    NodeAssert.equal(computeQualificationSuites([path]).managedPython, true, path);
  }
});

NodeTest.test("known suite-specific inputs select only their consumer", () => {
  for (const path of [
    "apps/server/src/preview/PortScanner.ts",
    "apps/server/src/preview/PortScannerPythonCompute.integration.test.ts",
    "apps/server/src/scient/compute/PythonKernel.integration.test.ts",
    "apps/server/src/scient/compute/PythonComputeService.integration.test.ts",
    "apps/server/src/scient/compute/FreshCompute.integration.test.ts",
  ])
    NodeAssert.deepEqual(computeQualificationSuites([path]), kernel, path);
  for (const path of [
    "apps/server/src/scient/compute/ManagedPythonProduct.live.test.ts",
    "apps/server/src/scient/compute/ManagedPythonProduct.bench.ts",
    "apps/server/src/scient/compute/ComputeRecipe.live.test.ts",
    "apps/server/src/scient/compute/managed-python/pyproject.toml",
  ])
    NodeAssert.deepEqual(computeQualificationSuites([path]), managed, path);
});

NodeTest.test(
  "the product case alone runs only its Linux leg, and joins any wider selection",
  () => {
    NodeAssert.deepEqual(
      computeQualificationSuites([product]),
      suites(false, false, true, "linux"),
    );
    NodeAssert.equal(needsComputeQualification([product]), true);
    for (const path of [
      "apps/server/src/scient/data/DataViews.ts",
      "apps/server/src/scient/data/DataViews.live.test.ts",
      "packages/shared/src/savedDataView.ts",
    ]) {
      NodeAssert.deepEqual(computeQualificationSuites([path]), suites(false, false, true, "linux"));
    }
    NodeAssert.equal(
      needsComputeQualification(["apps/server/src/scient/data/DataViews.scale.live.test.ts"]),
      false,
    );
    NodeAssert.deepEqual(
      computeQualificationSuites(["apps/server/src/scient/compute/managed-python/uv.lock"]),
      suites(false, true, true, "all"),
    );
    NodeAssert.deepEqual(
      computeQualificationSuites([product, "apps/server/src/scient/compute/Kernel.ts"]),
      suites(true, true, true, "all"),
    );
    NodeAssert.deepEqual(
      computeQualificationSuites([product, "pnpm-lock.yaml"]),
      suites(true, true, true, "linux"),
    );
  },
);

NodeTest.test("Compute's own code and how it runs select both suites on every platform", () => {
  for (const path of [
    "apps/server/src/scient/compute/ComputeSessionService.ts",
    "apps/server/src/scient/compute/ManagedPythonEnvironment.ts",
    "apps/server/src/scient/compute/ManagedPythonProvisioner.ts",
    "apps/server/src/scient/compute/ComputeRecipeSource.ts",
    "apps/server/src/scient/compute/managed-python/bundled-recipes.json",
    "apps/server/src/scient/compute/NewRuntimeDependency.ts",
    "apps/server/src/scient/compute/bridge/scient_compute_bridge.py",
    "apps/server/src/scient/execution/LocalOwnedProcess.ts",
    "apps/server/src/atomicWrite.ts",
    "apps/server/vite.config.ts",
    "packages/scient-execution/src/index.ts",
    "packages/scient-project-init/src/index.ts",
    "packages/scient-provider-runtime/src/index.ts",
    "packages/shared/src/hostProcess.ts",
    "apps/server/scripts/compute-recipes.ts",
    ".github/workflows/scient-compute-python-kernel.yml",
    ".github/scripts/match-windows-llvm.sh",
    ".github/scripts/compute-roles.mjs",
    "apps/server/src/scient/analysis/RunTableAdapter.ts",
    "apps/server/src/scient/analysis/RunTableAdapter.live.test.ts",
    "apps/server/src/scient/analysis/StanRun.ts",
    "apps/server/src/scient/analysis/batchLogOutput.ts",
    "packages/contracts/src/scient/computeRunTable.ts",
    "packages/scient-analysis/src/index.ts",
  ])
    NodeAssert.deepEqual(computeQualificationSuites([path]), both, path);
});

NodeTest.test("dependencies, configuration and workspace code select both suites on Linux", () => {
  for (const path of [
    "pnpm-lock.yaml",
    "pnpm-workspace.yaml",
    "package.json",
    "apps/server/package.json",
    "vite.config.ts",
    "apps/server/src/config.ts",
    "apps/server/src/serverSettings.ts",
    "apps/server/src/workspace/WorkspacePaths.ts",
    "apps/server/src/testUtils/gitConfig.setup.ts",
    ".github/workflows/ci.yml",
  ])
    NodeAssert.deepEqual(computeQualificationSuites([path]), linux, path);
  // An alignment's lockfile beside a Compute file still runs every platform.
  NodeAssert.deepEqual(
    computeQualificationSuites(["pnpm-lock.yaml", "apps/server/src/scient/compute/Kernel.ts"]),
    both,
  );
});

NodeTest.test("unit tests and the server's RPC fixture select nothing", () => {
  for (const path of [
    "apps/server/src/scient/compute/ComputeSessionService.test.ts",
    "apps/server/src/scient/compute/ComputeRpcServerTests.ts",
    "apps/server/src/preview/PortScanner.test.ts",
    "apps/server/src/atomicWrite.test.ts",
    "apps/server/src/workspace/WorkspaceEntries.test.ts",
    "scripts/compute-ci-workflows.test.ts",
  ])
    NodeAssert.deepEqual(computeQualificationSuites([path]), neither, path);
});

NodeTest.test("selection is a union: adding files never removes required coverage", () => {
  const paths = [
    "README.md",
    "apps/server/src/preview/PortScanner.ts",
    "apps/server/src/scient/compute/managed-python/uv.lock",
    "apps/server/src/scient/compute/PythonComputeRuntime.ts",
    product,
    "pnpm-lock.yaml",
  ];
  for (const first of paths)
    for (const second of paths) {
      const a = computeQualificationSuites([first]);
      const b = computeQualificationSuites([second]);
      const platforms = [a.platforms, b.platforms].includes("all")
        ? "all"
        : [a.platforms, b.platforms].includes("linux")
          ? "linux"
          : "none";
      NodeAssert.deepEqual(computeQualificationSuites([first, second]), {
        realKernel: a.realKernel || b.realKernel,
        managedPython: a.managedPython || b.managedPython,
        pythonProduct: a.pythonProduct || b.pythonProduct,
        platforms,
      });
    }
  NodeAssert.deepEqual(computeQualificationSuites([]), neither);
});

NodeTest.test(
  "native inputs, lifecycle dependencies and the gate itself trigger qualification",
  () => {
    for (const path of [
      "apps/server/src/scient/compute/PythonKernel.integration.test.ts",
      "apps/server/src/scient/execution/LocalOwnedProcess.ts",
      "apps/server/src/atomicWrite.ts",
      "apps/server/src/preview/PortScannerPythonCompute.integration.test.ts",
      "apps/server/src/localEndpoints/OwnedLocalEndpointRegistry.ts",
      "apps/server/scripts/compute-recipes.ts",
      "packages/scient-compute/src/service.ts",
      "packages/contracts/src/scientCompute.ts",
      "pnpm-lock.yaml",
      "pnpm-workspace.yaml",
      "package.json",
      "apps/server/package.json",
      "apps/server/vite.config.ts",
      ".github/workflows/ci.yml",
      ".github/workflows/scient-compute-python-kernel.yml",
      ".github/scripts/compute-ci-gate.mjs",
      ".github/scripts/compute-ci-gate.test.mjs",
    ])
      NodeAssert.equal(needsComputeQualification([path]), true, path);
  },
);

NodeTest.test("unrelated changes and empty diffs do not schedule native kernels", () => {
  NodeAssert.equal(needsComputeQualification([]), false);
  NodeAssert.equal(needsComputeQualification(["README.md", "apps/web/src/App.tsx"]), false);
});

NodeTest.test("all result combinations reject failures, cancellations and unexpected skips", () => {
  const results = ["success", "failure", "cancelled", "skipped", ""];
  let accepted = 0;
  for (const workspace of results)
    for (const detection of results)
      for (const changed of ["true", "false", ""])
        for (const native of results) {
          const expected =
            workspace === "success" &&
            detection === "success" &&
            ((changed === "true" && native === "success") ||
              (changed === "false" && native === "skipped"));
          NodeAssert.equal(testGatePasses({ workspace, detection, changed, native }), expected);
          if (expected) accepted += 1;
        }
  NodeAssert.equal(accepted, 2);
});

NodeTest.test("detector handles PRs, pushes, deletions/renames and unresolved comparisons", () => {
  const directory = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "scient-ci-gate-"));
  const script = NodeURL.fileURLToPath(new URL("./compute-ci-gate.mjs", import.meta.url));
  const git = (...args) =>
    NodeChildProcess.execFileSync("git", args, { cwd: directory, encoding: "utf8" }).trim();
  const detect = (event, sha) => {
    const eventPath = NodePath.join(directory, "event.json");
    const outputPath = NodePath.join(directory, "output.txt");
    NodeFS.writeFileSync(eventPath, JSON.stringify(event));
    NodeFS.writeFileSync(outputPath, "");
    NodeChildProcess.execFileSync(process.execPath, [script, "detect"], {
      cwd: directory,
      env: {
        ...process.env,
        GITHUB_EVENT_PATH: eventPath,
        GITHUB_OUTPUT: outputPath,
        GITHUB_SHA: sha,
      },
      stdio: "pipe",
    });
    return Object.fromEntries(
      NodeFS.readFileSync(outputPath, "utf8")
        .trim()
        .split("\n")
        .map((line) => line.split("=")),
    );
  };
  try {
    git("init", "--quiet");
    git("config", "user.name", "CI fixture");
    git("config", "user.email", "fixture@example.invalid");
    NodeFS.mkdirSync(NodePath.join(directory, "apps/server/src"), { recursive: true });
    NodeFS.writeFileSync(NodePath.join(directory, "apps/server/src/atomicWrite.ts"), "fixture\n");
    git("add", "apps");
    git("-c", "core.hooksPath=/dev/null", "commit", "--quiet", "-m", "baseline");
    const base = git("rev-parse", "HEAD");
    NodeAssert.deepEqual(detect({ before: base }, base), {
      changed: "false",
      real_kernel: "false",
      managed_python: "false",
      python_product: "false",
      intel_tier: "full",
      platforms: "none",
    });
    NodeFS.renameSync(
      NodePath.join(directory, "apps/server/src/atomicWrite.ts"),
      NodePath.join(directory, "moved.txt"),
    );
    git("add", "apps", "moved.txt");
    git("-c", "core.hooksPath=/dev/null", "commit", "--quiet", "-m", "move out of scope");
    const head = git("rev-parse", "HEAD");
    const all = {
      changed: "true",
      real_kernel: "true",
      managed_python: "true",
      python_product: "false",
      intel_tier: "full",
      platforms: "all",
    };
    // A comparison that can't be resolved runs everything, the product case included.
    const failOpen = { ...all, python_product: "true" };
    NodeAssert.deepEqual(detect({ pull_request: { base: { sha: base } } }, head), {
      ...all,
      intel_tier: "pairwise",
    });
    NodeAssert.deepEqual(detect({ merge_group: { base_sha: base } }, head), {
      ...all,
      intel_tier: "pairwise",
    });
    NodeAssert.deepEqual(detect({ before: base }, head), all);
    NodeAssert.deepEqual(detect({ before: "0".repeat(40) }, head), failOpen);
    NodeAssert.deepEqual(detect({}, head), failOpen);
    // A normal PR and a post-merge push select the same relevant suites.
    NodeFS.mkdirSync(NodePath.join(directory, "apps/server/src/preview"), { recursive: true });
    NodeFS.writeFileSync(
      NodePath.join(directory, "apps/server/src/preview/PortScanner.ts"),
      "fixture\n",
    );
    git("add", "apps");
    git("-c", "core.hooksPath=/dev/null", "commit", "--quiet", "-m", "scanner change");
    const scannerHead = git("rev-parse", "HEAD");
    const scanner = {
      changed: "true",
      real_kernel: "true",
      managed_python: "false",
      python_product: "false",
      intel_tier: "full",
      platforms: "all",
    };
    NodeAssert.deepEqual(detect({ before: head }, scannerHead), scanner);
    NodeAssert.deepEqual(detect({ pull_request: { base: { sha: head } } }, scannerHead), {
      ...scanner,
      intel_tier: "pairwise",
    });
    NodeFS.mkdirSync(NodePath.join(directory, "apps/server/src/scient/compute/managed-python"), {
      recursive: true,
    });
    NodeFS.writeFileSync(
      NodePath.join(directory, "apps/server/src/scient/compute/managed-python/uv.lock"),
      "fixture\n",
    );
    git("add", "apps");
    git("-c", "core.hooksPath=/dev/null", "commit", "--quiet", "-m", "managed recipe change");
    const recipeHead = git("rev-parse", "HEAD");
    const recipe = {
      changed: "true",
      real_kernel: "false",
      managed_python: "true",
      python_product: "true",
      intel_tier: "full",
      platforms: "all",
    };
    NodeAssert.deepEqual(detect({ before: scannerHead }, recipeHead), recipe);
    NodeAssert.deepEqual(
      detect({ pull_request: { base: { sha: scannerHead } } }, recipeHead),
      recipe,
    );
    // Both changes in the same PR must retain both suites.
    NodeAssert.deepEqual(detect({ pull_request: { base: { sha: head } } }, recipeHead), failOpen);
  } finally {
    NodeFS.rmSync(directory, { recursive: true, force: true });
  }
});

NodeTest.test(
  "scoped server vite.config, lockfile, and root package.json diffs narrow Compute qualification",
  () => {
    const dir = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "compute-scoped-"));
    const git = (...args) =>
      NodeChildProcess.execFileSync("git", args, { cwd: dir, encoding: "utf8" }).trim();
    const packages = [
      { name: "t3", dir: "apps/server", deps: [] },
      { name: "@t3tools/mobile", dir: "apps/mobile", deps: [] },
    ];
    const baseVite = `export default defineConfig({ pack: { entry: ["src/index.ts"] }, test: { setupFiles: ["./src/testUtils/a.ts"] } });\n`;
    const packVite = `export default defineConfig({ pack: { entry: ["src/index.ts", "src/extra.ts"] }, test: { setupFiles: ["./src/testUtils/a.ts"] } });\n`;
    const setupVite = `export default defineConfig({ pack: { entry: ["src/index.ts", "src/extra.ts"] }, test: { setupFiles: ["./src/testUtils/a.ts", "./src/testUtils/b.ts"] } });\n`;
    const excludeVite = `export default defineConfig({ pack: { entry: ["src/index.ts", "src/extra.ts"] }, test: { setupFiles: ["./src/testUtils/a.ts", "./src/testUtils/b.ts"], exclude: ["foo"] } });\n`;
    const basePkg = JSON.stringify({ name: "@t3tools/monorepo", scripts: { test: "vp test" } });
    const unrelatedPkg = JSON.stringify({
      name: "@t3tools/monorepo",
      scripts: { test: "vp test", "i18n:translate": "node scripts/i18n-translate.ts" },
    });
    const makeLock = (mobileVer, serverVer) => `lockfileVersion: '9.0'

importers:

  .: {}

  apps/server:
    dependencies:
      srv:
        specifier: ${serverVer}
        version: ${serverVer}

  apps/mobile:
    dependencies:
      mob:
        specifier: ${mobileVer}
        version: ${mobileVer}

packages:

  srv@${serverVer}:
    resolution: {integrity: sha512-srv-${serverVer}}

  mob@${mobileVer}:
    resolution: {integrity: sha512-mob-${mobileVer}}

snapshots:

  srv@${serverVer}: {}

  mob@${mobileVer}: {}
`;
    try {
      git("init", "--quiet");
      git("config", "user.name", "CI fixture");
      git("config", "user.email", "fixture@example.invalid");
      NodeFS.mkdirSync(NodePath.join(dir, "apps/server"), { recursive: true });
      NodeFS.writeFileSync(NodePath.join(dir, "apps/server/vite.config.ts"), baseVite);
      NodeFS.writeFileSync(NodePath.join(dir, "package.json"), basePkg);
      NodeFS.writeFileSync(NodePath.join(dir, "pnpm-lock.yaml"), makeLock("1.0.0", "1.0.0"));
      git("add", ".");
      git("-c", "core.hooksPath=/dev/null", "commit", "--quiet", "-m", "base");
      const base = git("rev-parse", "HEAD");

      NodeFS.writeFileSync(NodePath.join(dir, "apps/server/vite.config.ts"), packVite);
      NodeFS.writeFileSync(NodePath.join(dir, "package.json"), unrelatedPkg);
      NodeFS.writeFileSync(NodePath.join(dir, "pnpm-lock.yaml"), makeLock("2.0.0", "1.0.0"));
      git("add", ".");
      git("-c", "core.hooksPath=/dev/null", "commit", "--quiet", "-m", "unrelated changes");
      const unrelatedHead = git("rev-parse", "HEAD");

      NodeFS.writeFileSync(NodePath.join(dir, "apps/server/vite.config.ts"), setupVite);
      git("add", ".");
      git("-c", "core.hooksPath=/dev/null", "commit", "--quiet", "-m", "setup file");
      const setupHead = git("rev-parse", "HEAD");

      NodeFS.writeFileSync(NodePath.join(dir, "apps/server/vite.config.ts"), excludeVite);
      git("add", ".");
      git("-c", "core.hooksPath=/dev/null", "commit", "--quiet", "-m", "exclude change");
      const excludeHead = git("rev-parse", "HEAD");

      NodeFS.writeFileSync(NodePath.join(dir, "pnpm-lock.yaml"), makeLock("2.0.0", "2.0.0"));
      git("add", ".");
      git("-c", "core.hooksPath=/dev/null", "commit", "--quiet", "-m", "server lock");
      const serverLockHead = git("rev-parse", "HEAD");

      NodeAssert.deepEqual(
        computeQualificationSuites(
          ["apps/server/vite.config.ts", "package.json", "pnpm-lock.yaml"],
          {
            base,
            head: unrelatedHead,
            cwd: dir,
            packages,
          },
        ),
        neither,
      );
      NodeAssert.deepEqual(
        computeQualificationSuites(["apps/server/vite.config.ts"], {
          base: unrelatedHead,
          head: setupHead,
          cwd: dir,
          packages,
        }),
        both,
      );
      NodeAssert.deepEqual(
        computeQualificationSuites(["apps/server/vite.config.ts"], {
          base: setupHead,
          head: excludeHead,
          cwd: dir,
          packages,
        }),
        both,
      );
      NodeAssert.deepEqual(
        computeQualificationSuites(["pnpm-lock.yaml"], {
          base: excludeHead,
          head: serverLockHead,
          cwd: dir,
          packages,
        }),
        linux,
      );
    } finally {
      NodeFS.rmSync(dir, { recursive: true, force: true });
    }
  },
);
