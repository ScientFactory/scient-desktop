import * as NodeAssert from "node:assert/strict";
import * as NodeTest from "node:test";
import { classifyServerViteConfigDiff } from "./vite-config-impact.mjs";

const BASE_CONFIG = `import { defineConfig, mergeConfig } from "vite-plus";
const packMode = process.env.T3CODE_PACK_EXE;
export default mergeConfig(
  baseConfig,
  defineConfig({
    run: {
      tasks: {
        build: { command: "node scripts/cli.ts build", cache: false },
      },
    },
    pack: {
      entry: [
        "src/bin.ts",
        "src/analytics-worker.ts",
      ],
      define: {
        __FLAG__: JSON.stringify("a"),
      },
    },
    test: {
      fileParallelism: false,
      setupFiles: [
        "./src/testUtils/gitConfig.setup.ts",
        "./src/testUtils/managedServiceEnv.setup.ts",
      ],
      hookTimeout: 120_000,
      testTimeout: 120_000,
    },
  }),
);
`;

NodeTest.test("pack-only and run-only edits return none", () => {
  const packEdit = BASE_CONFIG.replace(
    '"src/analytics-worker.ts",',
    '"src/sign-in-codes-worker.ts",\n        "src/analytics-worker.ts",',
  );
  NodeAssert.equal(classifyServerViteConfigDiff(BASE_CONFIG, packEdit), "none");

  const runEdit = BASE_CONFIG.replace("cache: false", "cache: true");
  NodeAssert.equal(classifyServerViteConfigDiff(BASE_CONFIG, runEdit), "none");

  const commentOnly = BASE_CONFIG.replace(
    "fileParallelism: false,",
    "// keep serial locally\n      fileParallelism: false,",
  );
  NodeAssert.equal(classifyServerViteConfigDiff(BASE_CONFIG, commentOnly), "none");
});

NodeTest.test("adding a static test setupFile returns setup-only", () => {
  const setupEdit = BASE_CONFIG.replace(
    '"./src/testUtils/managedServiceEnv.setup.ts",',
    '"./src/testUtils/managedServiceEnv.setup.ts",\n        "./src/testUtils/unhandledRejection.scient.setup.ts",',
  );
  NodeAssert.equal(classifyServerViteConfigDiff(BASE_CONFIG, setupEdit), "setup-only");

  // Combined pack + setupFiles edit still returns setup-only.
  const combined = setupEdit.replace(
    '"src/analytics-worker.ts",',
    '"src/sign-in-codes-worker.ts",\n        "src/analytics-worker.ts",',
  );
  NodeAssert.equal(classifyServerViteConfigDiff(BASE_CONFIG, combined), "setup-only");
});

NodeTest.test(
  "platform test exclusions, timeout changes, dynamic setupFiles, top-level edits, and parse errors fail closed to all",
  () => {
    const platformExclude = BASE_CONFIG.replace(
      "fileParallelism: false,",
      'fileParallelism: false,\n      exclude: process.platform === "win32" ? ["src/scient/compute/**"] : [],',
    );
    NodeAssert.equal(classifyServerViteConfigDiff(BASE_CONFIG, platformExclude), "all");

    const timeoutEdit = BASE_CONFIG.replace("testTimeout: 120_000,", "testTimeout: 60_000,");
    NodeAssert.equal(classifyServerViteConfigDiff(BASE_CONFIG, timeoutEdit), "all");

    const dynamicSetup = BASE_CONFIG.replace(
      '"./src/testUtils/managedServiceEnv.setup.ts",',
      '...(process.platform === "win32" ? [] : ["./src/testUtils/managedServiceEnv.setup.ts"]),',
    );
    NodeAssert.equal(classifyServerViteConfigDiff(BASE_CONFIG, dynamicSetup), "all");

    const topLevelEdit = BASE_CONFIG.replace("process.env.T3CODE_PACK_EXE", "process.env.OTHER");
    NodeAssert.equal(classifyServerViteConfigDiff(BASE_CONFIG, topLevelEdit), "all");

    NodeAssert.equal(classifyServerViteConfigDiff(null, BASE_CONFIG), "all");
    NodeAssert.equal(classifyServerViteConfigDiff(BASE_CONFIG, "/* unterminated"), "all");
  },
);
