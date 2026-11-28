const assert = require("node:assert/strict");
const { execFileSync } = require("node:child_process");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const test = require("node:test");
const { decide, readWorkspace } = require("./ci-changes.cjs");

const packages = readWorkspace();

test("undeclared cross-package and doc-reader seams expand affected packages for local tooling", () => {
  for (const [file, expectedOwner] of [
    ["docs/user/scient-connect-troubleshooting.md", "t3"],
    ["docs/internals/t3-connect-troubleshooting.md", "t3"],
    ["docs/fixtures/scient-chat-plotly.md", "@t3tools/web"],
    ["apps/desktop/src/scient/documentExport/helper.ts", "@t3tools/web"],
    ["apps/server/src/scient/markdown/http.ts", "@t3tools/web"],
    ["apps/web/src/session-logic.ts", "t3"],
    ["apps/web/src/lib/diffRendering.ts", "@t3tools/shared"],
    ["apps/web/public/.well-known/apple-app-site-association", "@t3tools/mobile"],
    ["apps/web/src/assets/icon.svg", "@t3tools/mobile"],
    ["apps/mobile/src/lib/threadActivity.ts", "t3"],
    ["packages/client-runtime/src/state/threads.ts", "t3"],
  ]) {
    const { affected } = decide([file], packages, false);
    assert.ok(affected.includes(expectedOwner), `${file} -> ${affected.join(", ")}`);
  }
});

test("mobile_native ignores unrelated root package.json script additions when diff bounds are available", (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ci-changes-mobile-pkg-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const git = (...args) => execFileSync("git", args, { cwd: dir, encoding: "utf8" }).trim();
  git("init", "--quiet");
  git("config", "user.name", "CI");
  git("config", "user.email", "ci@example.invalid");

  const basePkg = JSON.stringify({
    name: "@t3tools/monorepo",
    scripts: { "lint:mobile": "node scripts/mobile-native-static-check.ts" },
    engines: { node: "26.13.1" },
  });
  const unrelatedPkg = JSON.stringify({
    name: "@t3tools/monorepo",
    scripts: {
      "lint:mobile": "node scripts/mobile-native-static-check.ts",
      "i18n:translate": "node scripts/i18n-translate.ts",
    },
    engines: { node: "26.13.1" },
  });
  const lintMobileChanged = JSON.stringify({
    name: "@t3tools/monorepo",
    scripts: { "lint:mobile": "node scripts/other.ts" },
    engines: { node: "26.13.1" },
  });

  fs.writeFileSync(path.join(dir, "package.json"), basePkg);
  git("add", "package.json");
  git("-c", "core.hooksPath=/dev/null", "commit", "--quiet", "-m", "base");
  const base = git("rev-parse", "HEAD");

  fs.writeFileSync(path.join(dir, "package.json"), unrelatedPkg);
  git("add", "package.json");
  git("-c", "core.hooksPath=/dev/null", "commit", "--quiet", "-m", "unrelated script");
  const unrelatedHead = git("rev-parse", "HEAD");

  fs.writeFileSync(path.join(dir, "package.json"), lintMobileChanged);
  git("add", "package.json");
  git("-c", "core.hooksPath=/dev/null", "commit", "--quiet", "-m", "lint:mobile");
  const mobileHead = git("rev-parse", "HEAD");

  assert.equal(
    decide(["package.json"], packages, false, { base, head: unrelatedHead, cwd: dir }).outputs
      .mobile_native,
    false,
  );
  assert.equal(
    decide(["package.json"], packages, false, { base: unrelatedHead, head: mobileHead, cwd: dir })
      .outputs.mobile_native,
    true,
  );
  // Missing diff bounds fail closed.
  assert.equal(decide(["package.json"], packages, false).outputs.mobile_native, true);
});
