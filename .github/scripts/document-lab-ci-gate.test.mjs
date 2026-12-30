import "./git-fixture-env.cjs";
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
  "Document Lab inputs, provisioning, native helpers, local actions, and workflow changes select qualification",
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
      "apps/server/src/testUtils/gitConfig.setup.ts",
      "apps/server/package.json",
      "apps/server/vite.config.ts",
      "scripts/package.json",
      "scripts/document-lab-office.mjs",
      "scripts/local-dev-app.mjs",
      "native/file-exchange/publication-windows.c",
      "packages/scient-document-artifacts/src/index.ts",
      "pnpm-lock.yaml",
      "package.json",
      ".github/actions/drop-checkout-credentials/action.yml",
      ".github/workflows/scient-document-lab-qualification.yml",
      ".github/scripts/document-lab-ci-gate.mjs",
      ".github/scripts/lockfile-impact.mjs",
      ".github/scripts/ci-gate-inputs.mjs",
      "vite.config.ts",
      "vite.package.config.ts",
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
  "lockfile edits confined to unrelated workspace importers skip Document Lab; root/server/script deps run it",
  () => {
    const dir = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "doc-lab-gate-"));
    const git = (...args) =>
      NodeChildProcess.execFileSync("git", args, { cwd: dir, encoding: "utf8" }).trim();
    const packages = [
      { name: "t3", dir: "apps/server", deps: [] },
      { name: "@t3tools/scripts", dir: "scripts", deps: [] },
      { name: "@t3tools/mobile", dir: "apps/mobile", deps: [] },
    ];
    const makeLock = ({
      mobileDep = "1.0.0",
      rootDep = "1.0.0",
      serverDep = "1.0.0",
    }) => `lockfileVersion: '9.0'

importers:

  .:
    devDependencies:
      vite-plus:
        specifier: ${rootDep}
        version: ${rootDep}

  apps/mobile:
    dependencies:
      expo:
        specifier: ${mobileDep}
        version: ${mobileDep}

  apps/server:
    dependencies:
      docx-helper:
        specifier: ${serverDep}
        version: ${serverDep}

  scripts: {}

packages:

  vite-plus@${rootDep}:
    resolution: {integrity: sha512-vp-${rootDep}}

  expo@${mobileDep}:
    resolution: {integrity: sha512-expo-${mobileDep}}

  docx-helper@${serverDep}:
    resolution: {integrity: sha512-docx-${serverDep}}

snapshots:

  vite-plus@${rootDep}: {}

  expo@${mobileDep}: {}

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

      NodeFS.writeFileSync(NodePath.join(dir, "pnpm-lock.yaml"), makeLock({ mobileDep: "2.0.0" }));
      git("add", "pnpm-lock.yaml");
      git("-c", "core.hooksPath=/dev/null", "commit", "--quiet", "-m", "mobile only");
      const mobileHead = git("rev-parse", "HEAD");

      NodeFS.writeFileSync(
        NodePath.join(dir, "pnpm-lock.yaml"),
        makeLock({ mobileDep: "2.0.0", rootDep: "2.0.0" }),
      );
      git("add", "pnpm-lock.yaml");
      git("-c", "core.hooksPath=/dev/null", "commit", "--quiet", "-m", "root dep");
      const rootHead = git("rev-parse", "HEAD");

      NodeFS.writeFileSync(
        NodePath.join(dir, "pnpm-lock.yaml"),
        makeLock({ mobileDep: "2.0.0", rootDep: "2.0.0", serverDep: "2.0.0" }),
      );
      git("add", "pnpm-lock.yaml");
      git("-c", "core.hooksPath=/dev/null", "commit", "--quiet", "-m", "server dep");
      const serverHead = git("rev-parse", "HEAD");

      NodeAssert.equal(
        needsDocumentLab(["pnpm-lock.yaml"], { base, head: mobileHead, cwd: dir, packages }),
        false,
      );
      NodeAssert.equal(
        needsDocumentLab(["pnpm-lock.yaml"], {
          base: mobileHead,
          head: rootHead,
          cwd: dir,
          packages,
        }),
        true,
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
