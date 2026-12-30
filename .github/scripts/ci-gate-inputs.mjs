// SCIENT-FORK:START — inputs that several change gates share, listed once so one cannot go missing
// from a single gate. A gate adds a list only when every path in it can change what its jobs run.
// Inputs of one gate, or of only some, stay in that gate.

/** What every gate imports to decide. The gates diff with this file, so it selects them all. */
export const SHARED_GATE_SCRIPTS = [
  ".github/scripts/ci-gate-inputs.mjs",
  ".github/scripts/lockfile-impact.mjs",
];

/** Workspace layout and the Vite configuration every package's tests and builds load. */
export const SHARED_BUILD_CONFIG = [
  "pnpm-workspace.yaml",
  "vite.config.ts",
  "vite.package.config.ts",
  // vite.config.ts imports it.
  "infra/task-cache/src/remoteCache.ts",
];

/** Install and compiler settings. Compute skips this list and names only .pnpmfile.cjs itself. */
export const SHARED_TOOLCHAIN_CONFIG = [
  ".npmrc",
  ".pnpmfile.cjs",
  ".node-version",
  ".nvmrc",
  "tsconfig.base.json",
];
// SCIENT-FORK:END
