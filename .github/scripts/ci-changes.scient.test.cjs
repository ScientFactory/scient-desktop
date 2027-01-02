require("./git-fixture-env.cjs");
const assert = require("node:assert/strict");
const { execFileSync } = require("node:child_process");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const test = require("node:test");
const { decide, readWorkspace } = require("./ci-changes.cjs");

const packages = readWorkspace();

test("test:affected recognizes every workspace package that owns tracked tests", () => {
  const tracked = execFileSync("git", ["ls-files", "-z", "--", "*.test.*", "*.spec.*"], {
    cwd: path.resolve(__dirname, "../.."),
    encoding: "utf8",
    maxBuffer: 64 * 1024 * 1024,
  });
  // A nested workspace owns its tests even when its parent also has a test task.
  const deepestFirst = packages.toSorted((a, b) => b.dir.length - a.dir.length);
  const owners = new Set();
  for (const file of tracked.split("\0")) {
    if (!/\.(?:test|spec)\.[cm]?[jt]sx?$/.test(file)) continue;
    const owner = deepestFirst.find((pkg) => file.startsWith(`${pkg.dir}/`));
    if (owner) owners.add(owner);
  }
  assert.ok(owners.size > 0);
  const missing = [...owners].filter((pkg) => !pkg.hasTest).map((pkg) => pkg.name);
  assert.deepEqual(missing, []);
});

test("undeclared cross-package and doc-reader seams expand affected packages without polluting release_smoke", () => {
  for (const [file, expectedOwner] of [
    ["docs/user/scient-connect-troubleshooting.md", "t3"],
    ["docs/internals/t3-connect-troubleshooting.md", "t3"],
    ["docs/fixtures/scient-chat-plotly.md", "@t3tools/web"],
    ["apps/desktop/src/scient/documentExport/helper.ts", "@t3tools/web"],
    ["apps/desktop/src/ipc/DesktopIpcHandlers.ts", "@t3tools/web"],
    ["apps/desktop/src/i18n/translations/he.json", "@t3tools/web"],
    ["apps/server/src/scient/markdown/http.ts", "@t3tools/web"],
    ["apps/web/src/session-logic.ts", "t3"],
    ["apps/web/src/lib/diffRendering.ts", "@t3tools/shared"],
    ["apps/web/public/.well-known/apple-app-site-association", "@t3tools/mobile"],
    ["apps/web/src/assets/icon.svg", "@t3tools/mobile"],
    ["packages/client-runtime/src/work-log/threadFeed.ts", "t3"],
    ["packages/client-runtime/src/state/threads.ts", "t3"],
  ]) {
    const result = decide([file], packages, false);
    assert.ok(result.affected.includes(expectedOwner), `${file} -> ${result.affected.join(", ")}`);
  }
  // Test-only parity edge must NOT trigger hosted release_smoke.
  assert.equal(
    decide(["apps/web/src/lib/diffRendering.ts"], packages, false).outputs.release_smoke,
    false,
  );
  assert.equal(
    decide(["apps/desktop/src/ipc/DesktopIpcHandlers.ts"], packages, false).outputs.release_smoke,
    false,
  );
});

test("local test consumers follow workspace dependencies without triggering release smoke", () => {
  for (const [file, consumers] of [
    ["apps/server/src/mcp/McpHttpServer.ts", ["@t3tools/evals", "@t3tools/scripts"]],
    ["apps/mobile-nitro/src/features/keyboard/commandPaletteItems.ts", ["@t3tools/evals"]],
    ["packages/client-runtime/src/work-log/itemDetail.ts", ["@t3tools/provider-pi"]],
    // Cursor also affects client-runtime, which Pi's adapter test imports.
    ["packages/provider-cursor/src/server/sdk.ts", ["@t3tools/scripts", "@t3tools/provider-pi"]],
  ]) {
    const { affected, outputs } = decide([file], packages, false);
    for (const consumer of consumers) {
      assert.ok(affected.includes(consumer), `${file} should select ${consumer}`);
    }
    assert.equal(outputs.release_smoke, false, file);
  }
});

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

test("the Ghostty rebuild skips shared files that it does not read, and nothing else", () => {
  const ghostty = (files, full = false) => decide(files, packages, full).outputs.ghostty;
  for (const file of [
    "native/libghostty-vt/VERSION",
    "packages/terminal-ghostty/src/vendor/ghostty-vt.wasm",
    "apps/mobile/modules/t3-terminal/Vendor/libghostty-vt/ghostty-vt.xcframework/ios-arm64/libghostty-vt-fat.a",
    "apps/mobile/modules/t3-terminal/android/src/main/jniLibs/x86/libghostty-vt.so",
    "apps/mobile/modules/t3-terminal/scripts/build-libghostty-android.sh",
    "apps/web/scripts/build-libghostty-wasm.sh",
    "apps/web/scripts/ghostty-write-pty.zig",
    ".github/scripts/ghostty-binaries.sh",
    ".github/workflows/ci.yml",
    "unknown-root-file",
  ])
    assert.equal(ghostty(["pnpm-lock.yaml", file]), true, file);
  assert.equal(ghostty(null), true);
  assert.equal(ghostty(["README.md"], true), true);
  // These run everything else.
  const shared = [
    "pnpm-lock.yaml",
    "package.json",
    "apps/web/package.json",
    "scient-extensions-seams.json",
    "third-party-licenses.config.json",
    ".github/scripts/ci-changes.cjs",
  ];
  assert.equal(decide(shared, packages, false).outputs.rust, true);
  assert.equal(ghostty(shared), false);
});

test("desktop update inputs keep full desktop coverage without a terminal rebuild", () => {
  const updater = [
    ".github/workflows/desktop-update-qualification.yml",
    ".github/workflows/release.yml",
    ".github/workflows/windows-packaging.yml",
    "native/mac-update-helper/main.swift",
    "native/windows-launcher/src/main.rs",
  ];
  const { outputs } = decide(updater, packages, false);
  assert.equal(outputs.ghostty, false);
  assert.equal(outputs.rust, true);
  assert.equal(outputs.release_smoke, true);
  assert.equal(decide(updater, packages, true).outputs.ghostty, true);
  for (const path of [
    "native/libghostty-vt/VERSION",
    "native/windows-launcher-other/src/main.rs",
    ".github/workflows/ci.yml",
    ".github/workflows/other.yml",
  ]) {
    assert.equal(decide([...updater, path], packages, false).outputs.ghostty, true, path);
  }
});
