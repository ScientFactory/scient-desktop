import * as NodeAssert from "node:assert/strict";
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeTest from "node:test";
import * as NodeURL from "node:url";
import { needsWindowsOverleaf } from "./overleaf-windows-ci-gate.mjs";

const here = (file) => NodeURL.fileURLToPath(new URL(file, import.meta.url));

NodeTest.test(
  "every win32 Overleaf test, Accounts/Browser/Sources suite, and smoke selects the job",
  () => {
    const source = NodeFS.readFileSync(here("./overleaf-platform-tests.cjs"), "utf8");
    const win32 = /win32: \[([\s\S]*?)\]/.exec(source)?.[1].match(/"[^"]+"/g) ?? [];
    NodeAssert.ok(win32.length >= 10, "the win32 list was read");
    for (const file of win32) {
      const path = `apps/server/${file.slice(1, -1)}`;
      NodeAssert.equal(needsWindowsOverleaf([path]), true, path);
    }
    for (const path of [
      "apps/server/src/scient/overleaf/OverleafSync.bench.ts",
      "apps/server/src/scient/workspace/NativeFilePublication.ts",
      "apps/server/src/scient/sources/ManagedBibliography.test.ts",
      "apps/server/src/scient/accounts/AccountStore.ts",
      "apps/server/src/scient/projectScope/WorkspaceBindingResolver.ts",
      "apps/desktop/src/scient/accounts/chromeWindow.real.test.ts",
      "apps/desktop/src/scient/browser/googleSignInRecovery.ts",
      "apps/desktop/src/preview/Manager.ts",
      "apps/desktop/src/preview/BrowserImport.test.ts",
      "apps/desktop/src/window/passwordReveal.ts",
      "apps/desktop/scripts/google-sign-in-smoke.mjs",
      "apps/desktop/scripts/password-reveal-smoke.mjs",
      "apps/desktop/scripts/ensure-electron-runtime.mjs",
      "packages/scient-citations/src/managedBibliography.ts",
      "packages/scient-sources/src/projectFilePublication.test.ts",
      "packages/shared/src/HostProcess.ts",
      "packages/contracts/src/scientAccounts.ts",
      "native/file-exchange/publication-win.c",
      "native/browser-secret/main.c",
      "scripts/stage-file-exchange.ts",
      "scripts/lib/public-config.ts",
      "apps/server/vite.config.ts",
      "pnpm-lock.yaml",
      "package.json",
      ".github/workflows/ci.yml",
    ]) {
      NodeAssert.equal(needsWindowsOverleaf([path]), true, path);
    }
  },
);

NodeTest.test(
  "unrelated renderer, mobile, marketing, server, and docs edits skip Overleaf Windows",
  () => {
    NodeAssert.equal(
      needsWindowsOverleaf([
        "apps/web/src/components/ChatView.tsx",
        "apps/server/src/orchestration-v2/Adapters/ClaudeAdapterV2.ts",
        "apps/server/src/mcp/McpHttpServer.ts",
        "apps/mobile/src/App.tsx",
        "apps/marketing/src/pages/index.astro",
        "docs/operations/scient-release.md",
        "scripts/i18n-translate.ts",
      ]),
      false,
    );
  },
);

NodeTest.test(
  "pack-only server vite.config edits and unrelated root scripts skip Overleaf Windows",
  () => {
    const dir = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "overleaf-win-scoped-"));
    const git = (...args) =>
      NodeChildProcess.execFileSync("git", args, { cwd: dir, encoding: "utf8" }).trim();
    const baseVite = `export default defineConfig({ pack: { entry: ["src/index.ts"] }, test: { setupFiles: ["./src/testUtils/a.ts"] } });\n`;
    const packVite = `export default defineConfig({ pack: { entry: ["src/index.ts", "src/extra.ts"] }, test: { setupFiles: ["./src/testUtils/a.ts"] } });\n`;
    const setupVite = `export default defineConfig({ pack: { entry: ["src/index.ts", "src/extra.ts"] }, test: { setupFiles: ["./src/testUtils/a.ts", "./src/testUtils/b.ts"] } });\n`;
    const basePkg = JSON.stringify({ name: "@t3tools/monorepo", scripts: { test: "vp test" } });
    const unrelatedPkg = JSON.stringify({
      name: "@t3tools/monorepo",
      scripts: { test: "vp test", "i18n:translate": "node scripts/i18n-translate.ts" },
    });
    try {
      git("init", "--quiet");
      git("config", "user.name", "CI fixture");
      git("config", "user.email", "fixture@example.invalid");
      NodeFS.mkdirSync(NodePath.join(dir, "apps/server"), { recursive: true });
      NodeFS.writeFileSync(NodePath.join(dir, "apps/server/vite.config.ts"), baseVite);
      NodeFS.writeFileSync(NodePath.join(dir, "package.json"), basePkg);
      git("add", ".");
      git("-c", "core.hooksPath=/dev/null", "commit", "--quiet", "-m", "base");
      const base = git("rev-parse", "HEAD");

      NodeFS.writeFileSync(NodePath.join(dir, "apps/server/vite.config.ts"), packVite);
      NodeFS.writeFileSync(NodePath.join(dir, "package.json"), unrelatedPkg);
      git("add", ".");
      git("-c", "core.hooksPath=/dev/null", "commit", "--quiet", "-m", "pack and script");
      const packHead = git("rev-parse", "HEAD");

      NodeFS.writeFileSync(NodePath.join(dir, "apps/server/vite.config.ts"), setupVite);
      git("add", ".");
      git("-c", "core.hooksPath=/dev/null", "commit", "--quiet", "-m", "setup file");
      const setupHead = git("rev-parse", "HEAD");

      NodeAssert.equal(
        needsWindowsOverleaf(["apps/server/vite.config.ts", "package.json"], {
          base,
          head: packHead,
          cwd: dir,
        }),
        false,
      );
      NodeAssert.equal(
        needsWindowsOverleaf(["apps/server/vite.config.ts"], {
          base: packHead,
          head: setupHead,
          cwd: dir,
        }),
        true,
      );
    } finally {
      NodeFS.rmSync(dir, { recursive: true, force: true });
    }
  },
);

NodeTest.test("unreadable diffs fail closed and check CLI enforces gate invariants", () => {
  const dir = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "overleaf-win-gate-"));
  try {
    const output = NodePath.join(dir, "output");
    const detect = NodeChildProcess.spawnSync(
      process.execPath,
      [here("./overleaf-windows-ci-gate.mjs"), "detect"],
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
    NodeAssert.equal(detect.status, 0, detect.stderr);
    NodeAssert.equal(NodeFS.readFileSync(output, "utf8"), "changed=true\n");

    const pass = NodeChildProcess.spawnSync(
      process.execPath,
      [here("./overleaf-windows-ci-gate.mjs"), "check"],
      {
        encoding: "utf8",
        env: {
          ...process.env,
          WORKSPACE_RESULT: "success",
          WINDOWS_OVERLEAF_DETECTION_RESULT: "success",
          WINDOWS_OVERLEAF_CHANGED: "false",
          WINDOWS_OVERLEAF_RESULT: "skipped",
        },
      },
    );
    NodeAssert.equal(pass.status, 0, pass.stderr);

    const fail = NodeChildProcess.spawnSync(
      process.execPath,
      [here("./overleaf-windows-ci-gate.mjs"), "check"],
      {
        encoding: "utf8",
        env: {
          ...process.env,
          WORKSPACE_RESULT: "success",
          WINDOWS_OVERLEAF_DETECTION_RESULT: "success",
          WINDOWS_OVERLEAF_CHANGED: "true",
          WINDOWS_OVERLEAF_RESULT: "skipped",
        },
      },
    );
    NodeAssert.equal(fail.status, 1);
  } finally {
    NodeFS.rmSync(dir, { recursive: true, force: true });
  }
});
