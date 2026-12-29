import { defineConfig } from "vite-plus";

// Astro reads astro.config.mjs. This file only configures `vp run` tasks.
export default defineConfig({
  run: {
    tasks: {
      // SCIENT-FORK:START — Scient ships no hosted install scripts and publishes its guide
      // elsewhere, so the build is Astro alone (docs/user/README.md, which apps/docs reads, is gone).
      build: {
        command: "astro build",
        // Vite+ passes a cached task only the env it lists. stats.ts reads both.
        cache: { env: ["T3CODE_GITHUB_STARS"], untrackedEnv: ["GITHUB_TOKEN"] },
      },
      // SCIENT-FORK:END
      // `astro check` regenerates .astro/*.d.ts and then reads them, which
      // keeps a task out of the cache. Its real inputs are tracked as usual.
      typecheck: {
        command: "astro check",
        cache: { input: [{ auto: true }, "!.astro/**"] },
      },
      test: {
        command: "vp test run",
        cache: {
          // Vitest reads and rewrites these caches while running otherwise unchanged tests;
          // ignore Astro's generated .astro/ directory to match typecheck above.
          input: [
            { auto: true },
            "!.astro/**",
            "!**/node_modules/.vite/**",
            "!**/node_modules/.vitest-cache/**",
          ],
          output: [],
          untrackedEnv: ["GITHUB_ACTIONS", "GITHUB_STEP_SUMMARY"],
        },
      },
    },
  },
});
