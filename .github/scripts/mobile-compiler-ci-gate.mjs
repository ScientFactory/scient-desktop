// SCIENT-FORK:START — mobile's React Compiler check compiles every mobile source file, the longest
// package test by far. Its result follows from those files and the tools that compile them, so a
// pull request or queue run skips it when neither changed. Nightly, manual and main runs never do.
import * as NodeFS from "node:fs";
import * as NodeURL from "node:url";
import { readChangedPaths } from "./ci-comparison-base.cjs";
import {
  SHARED_BUILD_CONFIG,
  SHARED_GATE_SCRIPTS,
  SHARED_TOOLCHAIN_CONFIG,
} from "./ci-gate-inputs.mjs";
import { lockfileAffectsClosure } from "./lockfile-impact.mjs";

const EXACT = new Set([
  ...SHARED_GATE_SCRIPTS,
  ...SHARED_BUILD_CONFIG,
  ...SHARED_TOOLCHAIN_CONFIG,
  ".github/workflows/ci.yml",
  ".github/scripts/ci-comparison-base.cjs",
  ".github/scripts/mobile-compiler-ci-gate.mjs",
  ".github/scripts/mobile-compiler-ci-gate.test.mjs",
  // mobile's tsconfig extends it.
  "tsconfig.effect.json",
]);
const PREFIXES = [
  "apps/mobile/",
  "patches/",
  // Mobile's Vite config and test setup.
  "packages/shared/src/testing/",
  ".github/actions/setup-ci-deps/",
];
// To see what the check reads: `vp run -vv --filter @t3tools/mobile test:compiler`, twice. Outside
// apps/mobile that is this list, the installed packages and every workspace's manifest.
const MANIFEST = /(?:^|\/)package\.json$/;

export function needsMobileCompiler(paths, context = null) {
  return paths.some((path) =>
    path === "pnpm-lock.yaml"
      ? lockfileAffectsClosure(context, ["@t3tools/mobile"])
      : EXACT.has(path) ||
        MANIFEST.test(path) ||
        PREFIXES.some((prefix) => path.startsWith(prefix)),
  );
}

export function detect(eventName = process.env.GITHUB_EVENT_NAME) {
  if (eventName !== "pull_request" && eventName !== "merge_group") return true;
  try {
    const { base, head, paths } = readChangedPaths();
    return needsMobileCompiler(paths, { base, head });
  } catch {
    console.warn("Could not establish the changed paths; running the React Compiler check.");
    return true;
  }
}

if (process.argv[1] && import.meta.url === NodeURL.pathToFileURL(process.argv[1]).href) {
  const changed = detect();
  NodeFS.appendFileSync(process.env.GITHUB_OUTPUT, `changed=${changed}\n`);
  console.log("React Compiler check applies:", changed);
}
// SCIENT-FORK:END
