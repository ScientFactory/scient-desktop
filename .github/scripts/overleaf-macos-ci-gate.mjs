// SCIENT-FORK:START — the advisory Overleaf macOS job runs on a pull request only when its diff
// can reach what that job tests. Main pushes and the nightly run always run it.
import * as NodeFS from "node:fs";
import * as NodeURL from "node:url";
import { readChangedPaths } from "./ci-comparison-base.cjs";
import { lockfileAffectsClosure, rootPackageAffectsScripts } from "./lockfile-impact.mjs";

// What only macOS can show: the job's platform files (overleaf-platform-tests.cjs), the code they
// test, the native file-publication helper they build, the Electron browser smokes and the
// toolchain. The same files also run on Linux and Windows in required lanes, through their full
// server import graph, so a change that breaks them on every platform still fails there.
const EXACT = new Set([
  ".github/workflows/ci.yml",
  ".github/scripts/overleaf-platform-tests.cjs",
  ".github/scripts/overleaf-macos-ci-gate.mjs",
  ".github/scripts/overleaf-macos-ci-gate.test.mjs",
  ".github/scripts/lockfile-impact.mjs",
  ".github/scripts/ci-comparison-base.cjs",
  "apps/desktop/scripts/electron-smoke-harness.mjs",
  "apps/desktop/scripts/google-sign-in-smoke.mjs",
  "apps/desktop/scripts/hidden-preview-smoke.mjs",
  "apps/desktop/src/scient/multiWindow/nativePreview.ts",
  "apps/desktop/src/scient/multiWindow/previewHostWindows.ts",
  "apps/desktop/src/preview/WebviewPreferences.ts",
  "apps/desktop/scripts/password-reveal-smoke.mjs",
  "apps/desktop/scripts/browser-download-smoke.mjs",
  "apps/desktop/src/preview/DesktopBrowserHost.ts",
  "apps/desktop/src/preview/DownloadCopy.ts",
  "apps/desktop/scripts/ensure-electron-runtime.mjs",
  "apps/server/src/config.ts",
  "apps/server/src/auth/serverInternalPaths.ts",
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
  "apps/server/src/scient/overleaf/",
  "apps/server/src/scient/workspace/",
  "apps/server/src/workspace/",
  "apps/server/src/peer/fixtures/",
  // The server suite's setup files, Git configuration among them (apps/server/vite.config.ts).
  "apps/server/src/testUtils/",
  "native/file-exchange/",
  "apps/desktop/src/scient/browser/",
  "apps/desktop/src/window/",
  "packages/shared/src/",
  "scripts/lib/",
  "patches/",
];

const PACKAGE_CONFIG =
  /^(?:apps\/(?:server|desktop)|packages\/(?:shared|contracts|provider-core)|scripts)\/(?:package\.json|vite\.config\.ts|tsconfig\.json)$/;

const CLOSURE_ROOTS = ["t3", "@t3tools/desktop", "@t3tools/scripts"];
const relevantScripts = (name) =>
  name === "build:file-exchange" || name === "overleaf:qualify:git" || name.startsWith("test");

export function needsMacOverleaf(paths, context = null) {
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
    return needsMacOverleaf(paths, { base, head });
  } catch {
    console.warn("Could not establish the changed paths; running Overleaf macOS.");
    return true;
  }
}

if (process.argv[1] && import.meta.url === NodeURL.pathToFileURL(process.argv[1]).href) {
  const changed = detect();
  NodeFS.appendFileSync(process.env.GITHUB_OUTPUT, `changed=${changed}\n`);
  console.log("Overleaf macOS applies:", changed);
}
// SCIENT-FORK:END
