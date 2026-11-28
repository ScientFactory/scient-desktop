// SCIENT-FORK:START — gate for the cross-platform Document Lab LibreOffice qualification workflow.
// Skips only when the diff provably cannot affect Document Lab, LibreOffice provisioning, or
// the dependency closures (`t3`, `@t3tools/scripts`) the workflow installs.
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodeModule from "node:module";
import * as NodeURL from "node:url";
import { resolveComparisonBase } from "./ci-comparison-base.cjs";
import { lockfileAffectsImporters, readGitBlob, workspaceClosureDirs } from "./lockfile-impact.mjs";

const require = NodeModule.createRequire(import.meta.url);
const { readWorkspace } = require("./ci-changes.cjs");

const EXACT = new Set([
  ".github/workflows/scient-document-lab-qualification.yml",
  ".github/scripts/document-lab-ci-gate.mjs",
  ".github/scripts/document-lab-ci-gate.test.mjs",
  ".github/scripts/lockfile-impact.mjs",
  ".github/scripts/ci-comparison-base.cjs",
  "apps/server/src/mcp/toolkits/documents/projectDocumentBuild.ts",
  "apps/server/src/scient/workspace/WorkspaceFileMutations.ts",
  "apps/server/src/workspace/WorkspaceFileSystem.ts",
  "apps/server/package.json",
  "scripts/package.json",
  "scripts/document-lab-office.mjs",
  "pnpm-workspace.yaml",
]);

const PREFIXES = [
  "apps/server/src/scient/documents/docxJob/",
  "apps/server/src/mcp/toolkits/documents/docxTrackedReplace",
  "apps/server/src/scient/documentExport/",
  "apps/server/src/scient/documentArtifacts/",
];

function lockfileAffectsDocumentLab(context) {
  if (!context?.base || !context?.head) return true;
  const packages = context.packages ?? readWorkspace();
  const targetImporters = workspaceClosureDirs(["t3", "@t3tools/scripts"], packages);
  if (!targetImporters) return true;
  const baseContent = readGitBlob(context.base, "pnpm-lock.yaml", context.cwd);
  const headContent = readGitBlob(context.head, "pnpm-lock.yaml", context.cwd);
  return lockfileAffectsImporters({ baseContent, headContent, targetImporters });
}

export function needsDocumentLab(paths, context = null) {
  for (const path of paths) {
    if (EXACT.has(path) || PREFIXES.some((prefix) => path.startsWith(prefix))) return true;
    if (path === "pnpm-lock.yaml") {
      if (lockfileAffectsDocumentLab(context)) return true;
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
    return needsDocumentLab(paths, { base, head });
  } catch {
    console.warn("Could not establish the changed paths; running Document Lab qualification.");
    return true;
  }
}

if (process.argv[1] && import.meta.url === NodeURL.pathToFileURL(process.argv[1]).href) {
  const changed = detect();
  NodeFS.appendFileSync(process.env.GITHUB_OUTPUT, `changed=${changed}\n`);
  console.log("Document Lab qualification applies:", changed);
}
// SCIENT-FORK:END
