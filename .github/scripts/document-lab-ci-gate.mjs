// SCIENT-FORK:START — gate for the cross-platform Document Lab LibreOffice qualification workflow.
// Skips only when the diff provably cannot affect Document Lab, LibreOffice provisioning,
// native file-publication helpers, test setup, or the dependency closures (`t3`, `@t3tools/scripts`,
// plus root `.`) the workflow installs.
import * as NodeFS from "node:fs";
import * as NodeURL from "node:url";
import { readChangedPaths } from "./ci-comparison-base.cjs";
import {
  SHARED_BUILD_CONFIG,
  SHARED_GATE_SCRIPTS,
  SHARED_TOOLCHAIN_CONFIG,
} from "./ci-gate-inputs.mjs";
import { lockfileAffectsClosure, rootPackageAffectsScripts } from "./lockfile-impact.mjs";

// The workflow's `paths` filter repeats these; scripts/ci-gate-soundness.test.ts compares them.
export const EXACT = new Set([
  ...SHARED_GATE_SCRIPTS,
  ...SHARED_BUILD_CONFIG,
  ...SHARED_TOOLCHAIN_CONFIG,
  ".github/workflows/scient-document-lab-qualification.yml",
  ".github/scripts/document-lab-ci-gate.mjs",
  ".github/scripts/document-lab-ci-gate.test.mjs",
  ".github/scripts/ci-comparison-base.cjs",
  "apps/server/src/mcp/toolkits/documents/projectDocumentBuild.ts",
  "apps/server/src/scient/workspace/WorkspaceFileMutations.ts",
  "apps/server/src/workspace/WorkspaceFileSystem.ts",
  "apps/server/src/config.ts",
  "apps/server/package.json",
  "apps/server/tsconfig.json",
  "apps/server/vite.config.ts",
  "scripts/package.json",
  "scripts/document-lab-office.mjs",
  "scripts/local-dev-app.mjs",
  "scripts/dev-app/host.mjs",
  "scripts/dev-identity-transfer.mjs",
  "scripts/dev-identity.mjs",
  "scripts/stage-file-exchange.ts",
  "apps/desktop/scripts/dev-app-bundle.mjs",
  "apps/desktop/scripts/dev-app-process.mjs",
  "apps/desktop/scripts/dev-cold-handoff.mjs",
]);

export const PREFIXES = [
  ".github/actions/drop-checkout-credentials/",
  "apps/server/src/scient/documents/docxJob/",
  "apps/server/src/mcp/toolkits/documents/docxTrackedReplace",
  "apps/server/src/scient/documentExport/",
  "apps/server/src/scient/documentArtifacts/",
  "apps/server/src/scient/workspace/",
  "apps/server/src/testUtils/",
  "native/file-exchange/",
  "packages/scient-document/",
  "packages/scient-document-artifacts/",
  "packages/scient-pdf-validation/",
  "packages/shared/",
  "packages/contracts/",
  "scripts/lib/",
  "patches/",
];

const relevantScripts = (name) => name === "build:file-exchange" || name.startsWith("test");

export function needsDocumentLab(paths, context = null) {
  for (const path of paths) {
    if (EXACT.has(path) || PREFIXES.some((prefix) => path.startsWith(prefix))) return true;
    if (path === "pnpm-lock.yaml") {
      if (lockfileAffectsClosure(context, ["t3", "@t3tools/scripts"])) return true;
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
