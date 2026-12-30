// SCIENT-FORK:START — required gate for the Windows Overleaf, Accounts, Browser and Sources
// qualification job (`overleaf_windows`). Main pushes and the nightly run always execute it;
// pull requests and merge-queue runs skip it only when the diff provably cannot reach its tests.
import * as NodeFS from "node:fs";
import * as NodeURL from "node:url";
import { readChangedPaths } from "./ci-comparison-base.cjs";
import { testGatePasses } from "./compute-ci-gate.mjs";
import { lockfileAffectsClosure, rootPackageAffectsScripts } from "./lockfile-impact.mjs";

const EXACT = new Set([
  ".github/workflows/ci.yml",
  ".github/scripts/overleaf-platform-tests.cjs",
  ".github/scripts/overleaf-windows-ci-gate.mjs",
  ".github/scripts/overleaf-windows-ci-gate.test.mjs",
  ".github/scripts/lockfile-impact.mjs",
  ".github/scripts/ci-comparison-base.cjs",
  "apps/server/src/config.ts",
  "apps/server/src/serverSettings.ts",
  "apps/server/src/auth/serverInternalPaths.ts",
  "apps/server/src/atomicWrite.ts",
  "apps/server/src/noCopyOnWrite.ts",
  "apps/server/src/scient/projectScope/WorkspaceBindingResolver.ts",
  "packages/provider-core/src/server/pathExpansion.ts",
  "scripts/stage-file-exchange.ts",
  "pnpm-workspace.yaml",
  ".npmrc",
  ".pnpmfile.cjs",
  ".node-version",
  ".nvmrc",
  "vite.config.ts",
  "vite.package.config.ts",
  "infra/task-cache/src/remoteCache.ts",
  "tsconfig.base.json",
]);

const PREFIXES = [
  "apps/desktop/",
  "apps/server/src/scient/overleaf/",
  "apps/server/src/scient/workspace/",
  "apps/server/src/scient/sources/",
  "apps/server/src/scient/accounts/",
  "apps/server/src/workspace/",
  "apps/server/src/peer/fixtures/",
  "apps/server/src/testUtils/",
  "packages/scient-citations/",
  "packages/scient-sources/",
  "packages/scient-markdown/",
  "packages/contracts/src/",
  "packages/shared/src/",
  "native/file-exchange/",
  "native/browser-secret/",
  "scripts/lib/",
  "patches/",
];

const PACKAGE_CONFIG =
  /^(?:apps\/(?:server|desktop)|packages\/(?:shared|contracts|provider-core|scient-sources|scient-citations|scient-markdown)|scripts)\/(?:package\.json|vite\.config\.ts|tsconfig\.json)$/;

const CLOSURE_ROOTS = ["t3", "@t3tools/desktop", "@t3tools/scripts"];
const relevantScripts = (name) =>
  name === "build:file-exchange" || name === "overleaf:qualify:git" || name.startsWith("test");

export function needsWindowsOverleaf(paths, context = null) {
  for (const path of paths) {
    if (EXACT.has(path) || PREFIXES.some((prefix) => path.startsWith(prefix))) return true;
    if (PACKAGE_CONFIG.test(path)) return true;
    if (path === "pnpm-lock.yaml") {
      if (lockfileAffectsClosure(context, CLOSURE_ROOTS)) return true;
      continue;
    }
    if (path === "package.json") {
      if (rootPackageAffectsScripts(context, relevantScripts)) return true;
    }
  }
  return false;
}

function detect() {
  try {
    const { base, head, paths } = readChangedPaths();
    return needsWindowsOverleaf(paths, { base, head });
  } catch {
    console.warn("Could not establish the changed paths; running Overleaf Windows.");
    return true;
  }
}

if (process.argv[1] && import.meta.url === NodeURL.pathToFileURL(process.argv[1]).href) {
  if (process.argv[2] === "detect") {
    const changed = detect();
    NodeFS.appendFileSync(process.env.GITHUB_OUTPUT, `changed=${changed}\n`);
    console.log("Overleaf Windows applies:", changed);
  } else if (process.argv[2] === "check") {
    const results = {
      workspace: process.env.WORKSPACE_RESULT,
      detection: process.env.WINDOWS_OVERLEAF_DETECTION_RESULT,
      changed: process.env.WINDOWS_OVERLEAF_CHANGED,
      native: process.env.WINDOWS_OVERLEAF_RESULT,
    };
    console.log("Overleaf Windows gate:", results);
    if (!testGatePasses(results)) process.exitCode = 1;
  } else {
    throw new Error("Expected detect or check");
  }
}
// SCIENT-FORK:END
