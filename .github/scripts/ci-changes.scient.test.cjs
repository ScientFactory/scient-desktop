const assert = require("node:assert/strict");
const { execFileSync } = require("node:child_process");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const test = require("node:test");
const { decide, readWorkspace } = require("./ci-changes.cjs");

const packages = readWorkspace();

test("mobile_native covers install inputs and narrows root package.json and pnpm-lock.yaml when diff bounds are available", (t) => {
  assert.equal(decide(["pnpm-workspace.yaml"], packages, false).outputs.mobile_native, true);
  assert.equal(decide(["scripts/package.json"], packages, false).outputs.mobile_native, true);
  assert.equal(decide(["pnpm-lock.yaml"], packages, false).outputs.mobile_native, true);

  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ci-changes-mobile-pkg-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const git = (...args) => execFileSync("git", args, { cwd: dir, encoding: "utf8" }).trim();
  git("init", "--quiet");
  git("config", "user.name", "CI");
  git("config", "user.email", "ci@example.invalid");

  const smallPackages = [
    { name: "@t3tools/scripts", dir: "scripts", deps: [] },
    { name: "@t3tools/web", dir: "apps/web", deps: [] },
  ];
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
  const makeLock = (webVer, scriptsVer) => `lockfileVersion: '9.0'

importers:

  .: {}

  scripts:
    dependencies:
      tool:
        specifier: ${scriptsVer}
        version: ${scriptsVer}

  apps/web:
    dependencies:
      ui:
        specifier: ${webVer}
        version: ${webVer}

packages:

  tool@${scriptsVer}:
    resolution: {integrity: sha512-tool-${scriptsVer}}

  ui@${webVer}:
    resolution: {integrity: sha512-ui-${webVer}}

snapshots:

  tool@${scriptsVer}: {}

  ui@${webVer}: {}
`;

  fs.writeFileSync(path.join(dir, "package.json"), basePkg);
  fs.writeFileSync(path.join(dir, "pnpm-lock.yaml"), makeLock("1.0.0", "1.0.0"));
  git("add", ".");
  git("-c", "core.hooksPath=/dev/null", "commit", "--quiet", "-m", "base");
  const base = git("rev-parse", "HEAD");

  fs.writeFileSync(path.join(dir, "package.json"), unrelatedPkg);
  fs.writeFileSync(path.join(dir, "pnpm-lock.yaml"), makeLock("2.0.0", "1.0.0"));
  git("add", ".");
  git("-c", "core.hooksPath=/dev/null", "commit", "--quiet", "-m", "unrelated script and web lock");
  const unrelatedHead = git("rev-parse", "HEAD");

  fs.writeFileSync(path.join(dir, "package.json"), lintMobileChanged);
  git("add", ".");
  git("-c", "core.hooksPath=/dev/null", "commit", "--quiet", "-m", "lint:mobile");
  const mobileHead = git("rev-parse", "HEAD");

  fs.writeFileSync(path.join(dir, "pnpm-lock.yaml"), makeLock("2.0.0", "2.0.0"));
  git("add", ".");
  git("-c", "core.hooksPath=/dev/null", "commit", "--quiet", "-m", "scripts lock");
  const scriptsLockHead = git("rev-parse", "HEAD");

  assert.equal(
    decide(["package.json", "pnpm-lock.yaml"], smallPackages, false, {
      base,
      head: unrelatedHead,
      cwd: dir,
    }).outputs.mobile_native,
    false,
  );
  assert.equal(
    decide(["package.json"], smallPackages, false, {
      base: unrelatedHead,
      head: mobileHead,
      cwd: dir,
    }).outputs.mobile_native,
    true,
  );
  assert.equal(
    decide(["pnpm-lock.yaml"], smallPackages, false, {
      base: mobileHead,
      head: scriptsLockHead,
      cwd: dir,
    }).outputs.mobile_native,
    true,
  );
  // Missing diff bounds fail closed.
  assert.equal(decide(["package.json"], smallPackages, false).outputs.mobile_native, true);
});
