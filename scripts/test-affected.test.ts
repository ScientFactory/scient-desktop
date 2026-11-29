// @effect-diagnostics nodeBuiltinImport:off -- tests selective local test planning against real workspace manifests.
import * as NodePath from "node:path";
import * as NodeModule from "node:module";
import { describe, expect, it } from "@effect/vitest";

import {
  cachedTestArgs,
  planAffectedTests,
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
  it("batches the same package selection and respects explicit group sizes", () => {
    const dirs = ["apps/server", "packages/shared"];
    const args = ["scripts/test-cached.ts", "--concurrency", "2", "--group-size"];
    expect(cachedTestArgs(dirs, 2)).toEqual([...args, "4", ...dirs]);
    expect(cachedTestArgs(dirs, 2, "1")).toEqual([...args, "1", ...dirs]);
    for (const size of ["0", "-1", "1.5", "x"])
      expect(() => cachedTestArgs(dirs, 2, size)).toThrow("--group-size");
  });

  it("selects only the owning package and its workspace dependents for scoped changes", () => {
    const mobilePlan = planAffectedTests({
      files: ["apps/mobile/src/App.tsx"],
      packages,
      root,
    });
    expect(mobilePlan.full).toBe(false);
    expect(mobilePlan.packages.map((pkg) => pkg.name)).toEqual(["@t3tools/mobile"]);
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
    expect(desktopPlan.packages.map((pkg) => pkg.name)).toEqual(["@t3tools/desktop"]);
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
    expect(plotlyPlan.packages.map((pkg) => pkg.name)).toEqual(["@t3tools/web"]);

    const ipcPlan = planAffectedTests({
      files: ["apps/desktop/src/ipc/DesktopIpcHandlers.ts"],
      packages,
      root,
    });
    expect(ipcPlan.packages.map((pkg) => pkg.name)).toEqual(["@t3tools/desktop", "@t3tools/web"]);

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

  it("selects matching .github/scripts Node tests for workflow, flake-register, cross-file, and gate edits", () => {
    expect(selectNodeTests(["docs/operations/ci-flakes.md"], root)).toContain(
      ".github/scripts/ci-quarantine.test.cjs",
    );
    expect(selectNodeTests(["scripts/qualify-linux-packaged-runtime.mjs"], root)).toEqual([
      ".github/scripts/linux-packaging-probe.test.mjs",
    ]);
    expect(selectNodeTests([".github/scripts/document-lab-ci-gate.mjs"], root)).toEqual([
      ".github/scripts/document-lab-ci-gate.test.mjs",
    ]);
    expect(selectNodeTests([".github/scripts/lockfile-impact.mjs"], root)).toContain(
      ".github/scripts/compute-ci-gate.test.mjs",
    );
    expect(selectNodeTests([".github/workflows/ci.yml"], root)).toContain(
      ".github/scripts/ci-check.test.cjs",
    );
  });

  it("returns empty test selection for inert docs", () => {
    const plan = planAffectedTests({
      files: ["docs/user/install.md"],
      packages,
      root,
    });
    expect(plan.full).toBe(false);
    expect(plan.packages).toEqual([]);
    expect(plan.nodeTests).toEqual([]);
  });
});
