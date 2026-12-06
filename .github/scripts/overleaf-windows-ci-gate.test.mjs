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
