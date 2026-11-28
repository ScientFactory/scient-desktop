// SCIENT-FORK:START — the advisory Overleaf macOS job runs on a pull request only when its diff
// can reach what that job tests. Main pushes and the nightly run always run it.
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodeModule from "node:module";
import * as NodeURL from "node:url";
import { resolveComparisonBase } from "./ci-comparison-base.cjs";
import {
  lockfileAffectsImporters,
  readGitBlob,
  rootPackageJsonAffects,
  workspaceClosureDirs,
} from "./lockfile-impact.mjs";
import { classifyServerViteConfigDiff } from "./vite-config-impact.mjs";

const require = NodeModule.createRequire(import.meta.url);
const { readWorkspace } = require("./ci-changes.cjs");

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
  ".github/scripts/vite-config-impact.mjs",
  ".github/scripts/ci-comparison-base.cjs",
  "apps/desktop/scripts/google-sign-in-smoke.mjs",
  "apps/desktop/scripts/password-reveal-smoke.mjs",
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

function lockfileAffectsMacOverleaf(context) {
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

function rootPackageAffectsMacOverleaf(context) {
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

function serverViteConfigAffectsMacOverleaf(context) {
  if (!context?.base || !context?.head) return true;
  const baseSource = readGitBlob(context.base, "apps/server/vite.config.ts", context.cwd);
  const headSource = readGitBlob(context.head, "apps/server/vite.config.ts", context.cwd);
  return classifyServerViteConfigDiff(baseSource, headSource) !== "none";
}

export function needsMacOverleaf(paths, context = null) {
  for (const path of paths) {
    if (EXACT.has(path) || PREFIXES.some((prefix) => path.startsWith(prefix))) return true;
    if (path === "apps/server/vite.config.ts") {
      if (serverViteConfigAffectsMacOverleaf(context)) return true;
      continue;
    }
    if (PACKAGE_CONFIG.test(path)) return true;
    if (path === "pnpm-lock.yaml") {
      if (lockfileAffectsMacOverleaf(context)) return true;
      continue;
    }
    if (path === "package.json") {
      if (rootPackageAffectsMacOverleaf(context)) return true;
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
    // No rename detection: a file moved out of these directories counts by its old path too.
    const paths = NodeChildProcess.execFileSync(
      "git",
      ["diff", "--name-only", "--no-renames", "-z", base, head, "--"],
      { encoding: "utf8", timeout: 30_000, maxBuffer: 16 * 1024 * 1024 },
    )
      .split("\0")
      .filter(Boolean);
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
