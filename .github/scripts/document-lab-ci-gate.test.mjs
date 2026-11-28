import * as NodeAssert from "node:assert/strict";
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeTest from "node:test";
import * as NodeURL from "node:url";
import { needsDocumentLab } from "./document-lab-ci-gate.mjs";

const here = (file) => NodeURL.fileURLToPath(new URL(file, import.meta.url));

NodeTest.test(
  "Document Lab inputs, provisioning, and workflow changes select qualification",
  () => {
    for (const path of [
      "apps/server/src/scient/documents/docxJob/DocxTrackedReplacement.integration.test.ts",
      "apps/server/src/scient/documents/docxJob/docxXml.ts",
      "apps/server/src/mcp/toolkits/documents/docxTrackedReplaceHandler.ts",
      "apps/server/src/mcp/toolkits/documents/docxTrackedReplaceHandler.test.ts",
      "apps/server/src/mcp/toolkits/documents/projectDocumentBuild.ts",
      "apps/server/src/scient/documentExport/index.ts",
      "apps/server/src/scient/documentArtifacts/store.ts",
      "apps/server/src/scient/workspace/WorkspaceFileMutations.ts",
      "apps/server/src/workspace/WorkspaceFileSystem.ts",
      "apps/server/package.json",
      "scripts/package.json",
      "scripts/document-lab-office.mjs",
      "pnpm-lock.yaml",
      ".github/workflows/scient-document-lab-qualification.yml",
      ".github/scripts/document-lab-ci-gate.mjs",
      ".github/scripts/lockfile-impact.mjs",
    ]) {
      NodeAssert.equal(needsDocumentLab([path]), true, path);
    }
  },
);

NodeTest.test("unrelated MCP server, UI, and documentation changes skip Document Lab", () => {
  NodeAssert.equal(
    needsDocumentLab([
      "apps/server/src/mcp/McpHttpServer.ts",
      "apps/server/src/scient/accounts/AccountStore.ts",
      "apps/web/src/components/ChatView.tsx",
      "docs/user/documents.md",
    ]),
    false,
  );
});

NodeTest.test(
  "lockfile edits confined to unrelated importers skip Document Lab; server/script deps run it",
  () => {
    const dir = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "doc-lab-gate-"));
    const git = (...args) =>
      NodeChildProcess.execFileSync("git", args, { cwd: dir, encoding: "utf8" }).trim();
    const packages = [
      { name: "t3", dir: "apps/server", deps: [] },
      { name: "@t3tools/scripts", dir: "scripts", deps: [] },
    ];
    const makeLock = ({ rootDep = "1.0.0", serverDep = "1.0.0" }) => `lockfileVersion: '9.0'

importers:

  .:
    devDependencies:
      i18n-only:
        specifier: ${rootDep}
        version: ${rootDep}

  apps/server:
    dependencies:
      docx-helper:
        specifier: ${serverDep}
        version: ${serverDep}

  scripts: {}

packages:

  i18n-only@${rootDep}:
    resolution: {integrity: sha512-i18n-${rootDep}}

  docx-helper@${serverDep}:
    resolution: {integrity: sha512-docx-${serverDep}}

snapshots:

  i18n-only@${rootDep}: {}

  docx-helper@${serverDep}: {}
`;
    try {
      git("init", "--quiet");
      git("config", "user.name", "CI fixture");
      git("config", "user.email", "fixture@example.invalid");
      NodeFS.writeFileSync(NodePath.join(dir, "pnpm-lock.yaml"), makeLock({}));
      git("add", "pnpm-lock.yaml");
      git("-c", "core.hooksPath=/dev/null", "commit", "--quiet", "-m", "base");
      const base = git("rev-parse", "HEAD");

      NodeFS.writeFileSync(NodePath.join(dir, "pnpm-lock.yaml"), makeLock({ rootDep: "2.0.0" }));
      git("add", "pnpm-lock.yaml");
      git("-c", "core.hooksPath=/dev/null", "commit", "--quiet", "-m", "root only");
      const rootHead = git("rev-parse", "HEAD");

      NodeFS.writeFileSync(
        NodePath.join(dir, "pnpm-lock.yaml"),
        makeLock({ rootDep: "2.0.0", serverDep: "2.0.0" }),
      );
      git("add", "pnpm-lock.yaml");
      git("-c", "core.hooksPath=/dev/null", "commit", "--quiet", "-m", "server dep");
      const serverHead = git("rev-parse", "HEAD");

      NodeAssert.equal(
        needsDocumentLab(["pnpm-lock.yaml"], { base, head: rootHead, cwd: dir, packages }),
        false,
      );
      NodeAssert.equal(
        needsDocumentLab(["pnpm-lock.yaml"], {
          base: rootHead,
          head: serverHead,
          cwd: dir,
          packages,
        }),
        true,
      );
    } finally {
      NodeFS.rmSync(dir, { recursive: true, force: true });
    }
  },
);

NodeTest.test("unreadable diffs fail closed and run Document Lab", () => {
  const dir = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "doc-lab-fail-closed-"));
  try {
    const output = NodePath.join(dir, "output");
    const result = NodeChildProcess.spawnSync(
      process.execPath,
      [here("./document-lab-ci-gate.mjs")],
      {
        cwd: dir,
        encoding: "utf8",
        env: {
          ...process.env,
          GITHUB_EVENT_PATH: NodePath.join(dir, "missing.json"),
          GITHUB_OUTPUT: output,
          GITHUB_SHA: "0".repeat(40),
        },
      },
    );
    NodeAssert.equal(result.status, 0, result.stderr);
    NodeAssert.equal(NodeFS.readFileSync(output, "utf8"), "changed=true\n");
  } finally {
    NodeFS.rmSync(dir, { recursive: true, force: true });
  }
});
