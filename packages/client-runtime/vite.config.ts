import "vite-plus/test/config";
import { defineConfig } from "vite-plus";

import { testWorkerLimit } from "../shared/src/testing/workerLimit.ts";
// SCIENT-FORK:START — short test files that leave nothing behind share a process.
import { withSharedProcess } from "../shared/src/testing/sharedProcessProjects.ts";
import pureUnitFiles from "./pureUnitFiles.json" with { type: "json" };

const config = defineConfig({
  // SCIENT-FORK:END
  run: {
    tasks: {
      test: {
        command: "vp test run",
        cache: {
          // Vitest reads and rewrites these caches while running otherwise unchanged tests.
          input: [{ auto: true }, "!**/node_modules/.vite/**", "!**/node_modules/.vitest-cache/**"],
          output: [],
          untrackedEnv: ["GITHUB_ACTIONS", "GITHUB_STEP_SUMMARY"],
        },
      },
    },
  },
  test: {
    ...testWorkerLimit(),
    environment: "node",
    include: ["src/**/*.test.ts", "stories/**/*.story.ts", "benchmarks/**/*.test.ts"],
    setupFiles: [
      "../shared/src/testing/i18n.ts",
      "../shared/src/testing/longTempDir.ts",
      "../shared/src/testing/providerEnv.ts",
      "../shared/src/testing/gitEnv.ts",
    ],
  },
});

// SCIENT-FORK:START
export default withSharedProcess(config, pureUnitFiles);
// SCIENT-FORK:END
