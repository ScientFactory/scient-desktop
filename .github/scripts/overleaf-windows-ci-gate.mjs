// SCIENT-FORK:START — required gate for the Windows Overleaf, Accounts, Browser and Sources
// qualification job (`overleaf_windows`). Main pushes and the nightly run always execute it;
// pull requests and merge-queue runs skip it only when the diff provably cannot reach its tests.
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodeModule from "node:module";
import * as NodeURL from "node:url";
import { resolveComparisonBase } from "./ci-comparison-base.cjs";
import { testGatePasses } from "./compute-ci-gate.mjs";
import {
  lockfileAffectsImporters,
  readGitBlob,
  rootPackageJsonAffects,
  workspaceClosureDirs,
} from "./lockfile-impact.mjs";
import { classifyServerViteConfigDiff } from "./vite-config-impact.mjs";

const require = NodeModule.createRequire(import.meta.url);
const { readWorkspace } = require("./ci-changes.cjs");

const EXACT = new Set([
  ".github/workflows/ci.yml",
  ".github/scripts/overleaf-platform-tests.cjs",
  ".github/scripts/overleaf-windows-ci-gate.mjs",
  ".github/scripts/overleaf-windows-ci-gate.test.mjs",
  ".github/scripts/lockfile-impact.mjs",
  ".github/scripts/vite-config-impact.mjs",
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

function lockfileAffectsWindowsOverleaf(context) {
  if (!context?.base || !context?.head) return true;
  const packages = context.packages ?? readWorkspace();
  const targetImporters = workspaceClosureDirs(
    ["t3", "@t3tools/desktop", "@t3tools/scripts"],
    packages,
  );
  if (!targetImporters) return true;
  const baseContent = readGitBlob(context.base, "pnpm-lock.yaml", context.cwd);
  const headContent = readGitBlob(context.head, "pnpm-lock.yaml", context.cwd);
  return lockfileAffectsImporters({ baseContent, headContent, targetImporters });
}

function rootPackageAffectsWindowsOverleaf(context) {
  if (!context?.base || !context?.head) return true;
  const baseContent = readGitBlob(context.base, "package.json", context.cwd);
  const headContent = readGitBlob(context.head, "package.json", context.cwd);
  return rootPackageJsonAffects({
    baseContent,
    headContent,
    relevantScripts: (name) =>
      name === "build:file-exchange" || name === "overleaf:qualify:git" || name.startsWith("test"),
  });
}

function serverViteConfigAffectsWindowsOverleaf(context) {
  if (!context?.base || !context?.head) return true;
  const baseSource = readGitBlob(context.base, "apps/server/vite.config.ts", context.cwd);
  const headSource = readGitBlob(context.head, "apps/server/vite.config.ts", context.cwd);
  return classifyServerViteConfigDiff(baseSource, headSource) !== "none";
}

export function needsWindowsOverleaf(paths, context = null) {
  for (const path of paths) {
    if (EXACT.has(path) || PREFIXES.some((prefix) => path.startsWith(prefix))) return true;
    if (path === "apps/server/vite.config.ts") {
      if (serverViteConfigAffectsWindowsOverleaf(context)) return true;
      continue;
    }
    if (PACKAGE_CONFIG.test(path)) return true;
    if (path === "pnpm-lock.yaml") {
      if (lockfileAffectsWindowsOverleaf(context)) return true;
      continue;
    }
    if (path === "package.json") {
      if (rootPackageAffectsWindowsOverleaf(context)) return true;
    }
  }
  return false;
}

function detect() {
  try {
    const event = JSON.parse(NodeFS.readFileSync(process.env.GITHUB_EVENT_PATH, "utf8"));
    const head = process.env.GITHUB_SHA;
    const base = resolveComparisonBase({ event, head });
    if (![base, head].every((sha) => typeof sha === "string" && /^[a-f0-9]{40,64}$/.test(sha)))
      throw new Error("Missing immutable diff bounds");
    const paths = NodeChildProcess.execFileSync(
      "git",
      ["diff", "--name-only", "--no-renames", "-z", base, head, "--"],
      { encoding: "utf8", timeout: 30_000, maxBuffer: 16 * 1024 * 1024 },
    )
      .split("\0")
      .filter(Boolean);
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
