import { defineConfig } from "vite-plus";

// Astro reads astro.config.mjs. This file only configures `vp run` tasks.
export default defineConfig({
  run: {
    tasks: {
      // SCIENT-FORK:START — Scient ships no hosted install scripts and publishes its guide
      // elsewhere, so the build is Astro alone (docs/user/README.md, which apps/docs reads, is gone).
      build: {
        command: "astro build",
        // Vite+ withholds *_TOKEN from cached tasks; the star count in stats.ts needs it.
        cache: { untrackedEnv: ["GITHUB_TOKEN"] },
      },
      // SCIENT-FORK:END
      // `astro check` regenerates .astro/*.d.ts and then reads them, which
      // keeps a task out of the cache. Its real inputs are tracked as usual.
      typecheck: {
        command: "astro check",
        cache: { input: [{ auto: true }, "!.astro/**"] },
      },
    },
  },
});
