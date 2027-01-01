// oxlint-disable effecttsgo/node-builtin-import -- tests selective local test planning against real workspace manifests.
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeModule from "node:module";
import { describe, expect, it } from "@effect/vitest";

import {
  planAffectedTests,
  scopedGitInputs,
  selectNodeTests,
  type WorkspacePackage,
} from "./test-affected.ts";

const require = NodeModule.createRequire(import.meta.url);
const { readWorkspace } = require("../.github/scripts/ci-changes.cjs") as {
  readWorkspace: () => Array<WorkspacePackage>;
};

const root = NodePath.resolve(import.meta.dirname, "..");
const packages = readWorkspace();

describe("test:affected planning", () => {
  it("selects the owning package and its workspace and test consumers for scoped changes", () => {
    const mobilePlan = planAffectedTests({
      files: ["apps/mobile/src/App.tsx"],
      packages,
      root,
    });
    expect(mobilePlan.full).toBe(false);
    expect(mobilePlan.packages.map((pkg) => pkg.name)).toEqual([
      "@t3tools/evals",
      "@t3tools/mobile",
      "@t3tools/scripts",
    ]);
    expect(mobilePlan.nodeTests).toEqual([]);
    expect(mobilePlan.ciGates.windowsOverleaf).toBe(false);
    expect(mobilePlan.ciGates.windowsPackaging).toBe(false);
    expect(mobilePlan.ciGates.remoteServerPackaging).toBe(false);
    expect(mobilePlan.ciGates.documentLab).toBe(false);

    const desktopPlan = planAffectedTests({
      files: ["apps/desktop/src/main.ts"],
      packages,
      root,
    });
    expect(desktopPlan.full).toBe(false);
    expect(desktopPlan.packages.map((pkg) => pkg.name)).toEqual([
      "@t3tools/desktop",
      "@t3tools/scripts",
    ]);
    expect(desktopPlan.ciGates.windowsPackaging).toBe(true);
    expect(desktopPlan.ciGates.linuxPackaging).toBe(true);
    expect(desktopPlan.ciGates.remoteServerPackaging).toBe(false);
    expect(desktopPlan.ciGates.windowsOverleaf).toBe(true);
  });

  it("includes undeclared cross-package and doc-reader consumers", () => {
    const plotlyPlan = planAffectedTests({
      files: ["docs/fixtures/scient-chat-plotly.md"],
      packages,
      root,
    });
    expect(plotlyPlan.full).toBe(false);
    expect(plotlyPlan.packages.map((pkg) => pkg.name)).toEqual([
      "@t3tools/evals",
      "@t3tools/scripts",
      "@t3tools/web",
    ]);

    const ipcPlan = planAffectedTests({
      files: ["apps/desktop/src/ipc/DesktopIpcHandlers.ts"],
      packages,
      root,
    });
    expect(ipcPlan.packages.map((pkg) => pkg.name)).toEqual([
      "@t3tools/desktop",
      "@t3tools/scripts",
      "@t3tools/web",
    ]);

    const clientRuntimePlan = planAffectedTests({
      files: ["packages/client-runtime/src/state/threads.ts"],
      packages,
      root,
    });
    expect(clientRuntimePlan.packages.map((pkg) => pkg.name)).toContain("t3");
    expect(clientRuntimePlan.packages.map((pkg) => pkg.name)).toContain("@t3tools/web");
  });

  it("fails closed to all testable packages and Node tests on unknown files, root manifests, and shared test setup", () => {
    const allTestableCount = packages.filter((pkg) => pkg.hasTest).length;
    for (const file of [
      "unknown-root-file.txt",
      "package.json",
      "packages/shared/src/HostProcess.ts",
      "packages/shared/src/testing/gitEnv.ts",
    ]) {
      const plan = planAffectedTests({ files: [file], packages, root });
      expect(plan.full, file).toBe(true);
      expect(plan.packages.length, file).toBe(allTestableCount);
      expect(plan.nodeTests.length, file).toBeGreaterThan(10);
    }
  });

  it("runs every gate's Node tests for a script the gates share", () => {
    const gateTests = selectNodeTests([".github/workflows/ci.yml"], root).filter((file) =>
      file.endsWith("-ci-gate.test.mjs"),
    );
    expect(gateTests.length).toBeGreaterThan(4);
    for (const file of ["ci-gate-inputs.mjs", "lockfile-impact.mjs"]) {
      const selected = selectNodeTests([`.github/scripts/${file}`], root);
      expect(selected, file).toEqual(expect.arrayContaining(gateTests));
    }
  });
});

function cliFixture(realCache = false) {
  const temp = NodeFS.mkdtempDisposableSync(NodePath.join(NodeOS.tmpdir(), "test-affected-"));
  const write = (path: string, text: string) => {
    const file = NodePath.join(temp.path, path);
    NodeFS.mkdirSync(NodePath.dirname(file), { recursive: true });
    NodeFS.writeFileSync(file, text);
  };
  const git = (...args: string[]) =>
    NodeChildProcess.execFileSync(
      "git",
      ["-c", "core.hooksPath=.no-hooks", "-c", "commit.gpgSign=false", ...args],
      {
        cwd: temp.path,
        encoding: "utf8",
      },
    ).trim();
  const run = (ref: string, ...flags: string[]) => {
    const { status, stdout, stderr, error } = NodeChildProcess.spawnSync(
      process.execPath,
      ["scripts/test-affected.ts", ref, "--server-workers", "1", ...flags],
      {
        cwd: temp.path,
        encoding: "utf8",
        env: {
          ...process.env,
          VITE_CACHE_PATH: NodePath.join(temp.path, "node_modules-cache"),
          VP_REMOTE_CACHE: "off",
        },
      },
    );
    if (error) throw error;
    return { status, output: stdout + stderr };
  };
  try {
    write(".gitignore", "node_modules\nnode_modules-cache\n");
    write("package.json", '{"type":"module","scripts":{}}');
    write("pnpm-workspace.yaml", "packages:\n  - apps/*\n");
    for (const [dir, name] of [
      ["web", "@t3tools/web"],
      ["server", "t3"],
      ["desktop", "@t3tools/desktop"],
      ["mobile", "@t3tools/mobile"],
    ]) {
      write(`apps/${dir}/package.json`, JSON.stringify({ name, scripts: { test: "vp test run" } }));
    }
    write("apps/web/old.test.ts", "");
    write("apps/server/server.test.ts", "");
    write("scripts/test-cached.ts", 'console.log("EXECUTED", ...process.argv.slice(2))');
    for (const script of ["test-affected.ts", "check-changed-command.ts"]) {
      NodeFS.copyFileSync(
        NodePath.join(root, "scripts", script),
        NodePath.join(temp.path, "scripts", script),
      );
    }
    NodeFS.symlinkSync(
      NodePath.join(root, "scripts/node_modules"),
      NodePath.join(temp.path, "scripts/node_modules"),
      "junction",
    );
    NodeFS.cpSync(
      NodePath.join(root, ".github/scripts"),
      NodePath.join(temp.path, ".github/scripts"),
      {
        recursive: true,
        filter: (path) => !path.includes(".test."),
      },
    );
    write(".github/scripts/probe.test.mjs", 'console.log("NODE PROBE RAN")');
    if (realCache) {
      NodeFS.symlinkSync(
        NodePath.join(root, "node_modules"),
        NodePath.join(temp.path, "node_modules"),
        "junction",
      );
      for (const file of [
        "test-cached.ts",
        "lib/cached-tests.ts",
        "lib/cli-test-files.ts",
        "lib/sharded-tests.ts",
      ]) {
        const target = NodePath.join(temp.path, "scripts", file);
        NodeFS.mkdirSync(NodePath.dirname(target), { recursive: true });
        NodeFS.copyFileSync(NodePath.join(root, "scripts", file), target);
      }
      write(
        "vite.config.ts",
        'import {cachedTestTasks} from "./scripts/lib/cached-tests.ts"; export default {test:{exclude:["**/masked.test.ts"]},run:{tasks:cachedTestTasks(process.env.T3_CACHED_TESTS_FILE,import.meta.dirname)}};',
      );
      write("pnpm-workspace.yaml", "packages:\n  - apps/*\n  - infra/*\n");
      for (const dir of ["apps/marketing", "infra/scient-feedback"]) {
        write(`${dir}/only.test.ts`, 'import {test} from "vite-plus/test"; test("passes",()=>{});');
      }
      NodeFS.copyFileSync(
        NodePath.join(root, "infra/scient-feedback/package.json"),
        NodePath.join(temp.path, "infra/scient-feedback/package.json"),
      );
      // Exercise a Vite task with no scripts block, like Bitbucket Data Center.
      write("apps/marketing/package.json", '{"name":"@t3tools/marketing","type":"module"}');
      NodeFS.copyFileSync(
        NodePath.join(root, "apps/marketing/vite.config.ts"),
        NodePath.join(temp.path, "apps/marketing/vite.config.ts"),
      );
    }
    git("init", "--quiet");
    git("config", "user.name", "Test");
    git("config", "user.email", "test@example.invalid");
    git("add", ".");
    git("commit", "-qm", "base");
    return { ...temp, [Symbol.dispose]: () => temp.remove(), git, run, write };
  } catch (error) {
    temp.remove();
    throw error;
  }
}

describe("test:affected CLI", () => {
  it("holds back heavy suites even with caching, runs the remaining work and reports incomplete coverage", () => {
    using repo = cliFixture();
    repo.write("apps/server/changed.ts", "");
    const serverOnly = repo.run("HEAD");
    expect(serverOnly.status).toBe(1);
    expect(serverOnly.output).toMatch(/Held back: t3 \(~1 Git-listed test files?\)/);
    expect(serverOnly.output).not.toContain("EXECUTED");
    NodeFS.unlinkSync(NodePath.join(repo.path, "apps/server/changed.ts"));
    repo.write("apps/web/new.test.ts", "");
    repo.write("apps/desktop/main.ts", "");
    repo.write("docs/operations/ci-flakes.md", "changed");
    const held = repo.run("HEAD", "--cached");
    expect(held.output).toContain("NODE PROBE RAN");
    expect(held.output.split("\n").filter((line) => line.startsWith("EXECUTED "))).toEqual([
      "EXECUTED --concurrency 1 --group-size 4 --package apps/desktop",
    ]);
    expect(held.output).toMatch(/@t3tools\/web \(~2 Git-listed test files\)/);
    expect(held.output).toContain("vp run check:changed HEAD");
    expect(held.status).toBe(1);
    const dry = repo.run("HEAD", "--dry-run");
    expect(dry.status).toBe(0);
    expect(dry.output).toContain(
      "node scripts/test-cached.ts --concurrency 1 --group-size 4 --package apps/desktop",
    );
    expect(dry.output).toContain("node --test .github/scripts/probe.test.mjs");
    expect(dry.output).toContain("CI gates:");
    expect(dry.output).not.toContain("EXECUTED");
    expect(dry.output).not.toContain("NODE PROBE RAN");
    const included = repo.run("HEAD", "--include-heavy");
    expect(included.status).toBe(0);
    expect(included.output).toContain("EXECUTED --concurrency 1 --group-size 4 --package apps/web");
    const all = repo.run("HEAD", "--all", "--dry-run");
    expect(all.status).toBe(0);
    expect(all.output).toContain("--package apps/server");
    expect(all.output).toContain("--filter @t3tools/mobile test");
    for (const flag of ["--no-cached", "--uncached"]) {
      const uncached = repo.run("HEAD", flag, "--dry-run");
      expect(uncached.status).toBe(0);
      expect(uncached.output).toContain("--filter @t3tools/desktop test");
      expect(uncached.output).not.toContain("--filter @t3tools/web");
      expect(uncached.output).not.toContain("scripts/test-cached.ts");
    }
  });

  it("preserves empty-package failures when another package passes", () => {
    using repo = cliFixture(true);
    repo.write("apps/marketing/change.ts", "");
    NodeFS.unlinkSync(NodePath.join(repo.path, "infra/scient-feedback/only.test.ts"));
    const result = repo.run("HEAD");
    expect(result.output).toContain("No test files found");
    expect(result.status).toBe(1);
  });

  it.each(["infra/scient-feedback", "apps/marketing"])(
    "executes failing package tests hidden by Git's local exclude file in %s",
    (dir) => {
      using repo = cliFixture(true);
      repo.write(`${dir}/change.ts`, "");
      if (dir === "apps/marketing") {
        repo.write(
          `${dir}/vitest.config.ts`,
          'export default {test:{exclude:["masked.test.ts"]}};',
        );
      }
      repo.write(`${dir}/masked.test.ts`, 'throw new Error("excluded by Vitest")');
      repo.write(".git/info/exclude", "ignored.test.ts\n");
      repo.write(
        `${dir}/ignored.test.ts`,
        'import {test} from "vite-plus/test"; test("ignored by git",()=>{throw new Error("local exclude probe")});',
      );
      const result = repo.run("HEAD");
      expect(result.output).toContain("local exclude probe");
      expect(result.output).not.toContain("excluded by Vitest");
      expect(result.status).toBe(1);
      repo.write(
        `${dir}/ignored.test.ts`,
        'import {test} from "vite-plus/test"; test("ignored by git",()=>{});',
      );
      const fixed = repo.run("HEAD");
      expect(fixed.status, fixed.output).toBe(0);
    },
  );

  it("retains scoped comparisons for unrelated dirt and fails closed for dirty Git inputs", () => {
    using repo = cliFixture();
    const base = repo.git("rev-parse", "HEAD");
    repo.write("package.json", '{"type":"module","scripts":{"local-only":"true"}}');
    repo.git("commit", "-qam", "unrelated script");
    repo.write("docs/dirty.md", "");
    const gates = () => {
      const result = repo.run(base, "--dry-run");
      expect(result.status, result.output).toBe(0);
      return result.output.split("CI gates: ")[1]!.split("\n")[0];
    };
    expect(gates()).not.toContain("mobile_native");
    // Without a commit to compare, the command above adds every gate; asking Git alone is faster.
    const head = () => scopedGitInputs(repo.path).head;
    const unchanged = () => expect(head()).toBe(repo.git("rev-parse", "HEAD"));
    const manifest = "apps/web/package.json";
    const original = NodeFS.readFileSync(NodePath.join(repo.path, manifest), "utf8");
    for (const [flag, unflag] of [
      ["--assume-unchanged", "--no-assume-unchanged"],
      ["--skip-worktree", "--no-skip-worktree"],
    ] as const) {
      repo.git("update-index", flag, manifest);
      expect(scopedGitInputs(repo.path), flag).toEqual({
        head: repo.git("rev-parse", "HEAD"),
        hiddenChanges: [],
      });
      // Git's own status and diff leave these out.
      repo.write(manifest, `${original}\n`);
      const hidden = { head: undefined, hiddenChanges: [manifest] };
      expect(scopedGitInputs(repo.path), `${flag}, changed`).toEqual(hidden);
      if (flag === "--skip-worktree") {
        const { output } = repo.run(base, "--dry-run");
        expect(output).toContain("test:affected: 3 changed file(s)");
        expect(output).toMatch(/Packages \(\d+\): .*@t3tools\/web/);
        expect(output).toMatch(/CI gates: .*mobile_native/);
      }
      NodeFS.unlinkSync(NodePath.join(repo.path, manifest));
      expect(scopedGitInputs(repo.path), `${flag}, deleted`).toEqual(hidden);
      repo.write(manifest, original);
      repo.git("update-index", unflag, manifest);
    }
    repo.git("config", "status.showUntrackedFiles", "no");
    repo.write("new folder/sub/package.json", "{}");
    expect(head()).toBeUndefined();
    repo.git("add", "new folder");
    expect(head()).toBeUndefined();
    repo.git("commit", "-qm", "nested manifest");
    repo.git("mv", "new folder/sub/package.json", "new folder/sub/renamed");
    expect(head()).toBeUndefined();
    repo.git("commit", "-qm", "rename from scoped path");
    unchanged();
    repo.git("mv", "new folder/sub/renamed", "new folder/sub/package.json");
    expect(head()).toBeUndefined();
    repo.git("commit", "-qm", "rename to scoped path");
    unchanged();
    // At the root, only Git's record of the old name tells.
    repo.git("mv", "package.json", "manifest.json");
    expect(head()).toBeUndefined();
    repo.git("mv", "manifest.json", "package.json");
    unchanged();
    for (const path of [
      "pnpm-lock.yaml",
      "apps/server/vite.config.ts",
      "pnpm-workspace.yaml",
      "package.json",
    ]) {
      const file = NodePath.join(repo.path, path);
      const original = NodeFS.existsSync(file) ? NodeFS.readFileSync(file, "utf8") : undefined;
      repo.write(path, (original ?? "") + "\n");
      expect(scopedGitInputs(repo.path).head, path).toBeUndefined();
      if (original === undefined) NodeFS.unlinkSync(file);
      else repo.write(path, original);
    }
  });
});
