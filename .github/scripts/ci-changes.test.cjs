const assert = require("node:assert/strict");
const test = require("node:test");
const { decide, readWorkspace } = require("./ci-changes.cjs");
const packages = readWorkspace();

test("every diff runs all test lanes, build and typecheck without a package subset", () => {
  for (const files of [
    [],
    ["docs/operations/00_development.md"],
    ["docs/fixtures/scient-chat-plotly.md"],
    ["apps/mobile/src/features/review/reviewModel.ts"],
    ["packages/scient-analytics/src/wireContract.ts"],
    ["apps/web/src/authBootstrap.test.ts"],
    ["apps/server/src/git/GitManager.test.ts"],
    ["packages/contracts/src/setup.ts"],
    ["packages/shared/src/__snapshots__/cross-package.snap"],
  ]) {
    const { outputs } = decide(files, packages, false);
    for (const key of ["typecheck", "build", "test", "test_web", "test_server"])
      assert.equal(outputs[key], true, `${files}: ${key}`);
    assert.equal(outputs.test_packages, "", `${files}: all workspace test tasks`);
  }
});

test("the mobile native gate preserves arbitrary filenames and its configuration inputs", () => {
  for (const file of [
    "apps/mobile/Foo\nBar.swift",
    "apps/mobile/src/Module.kt",
    "apps/mobile/build.gradle.kts",
    "apps/mobile/Brewfile",
    "scripts/mobile-native-static-check.ts",
    "package.json",
    ".github/workflows/ci.yml",
  ])
    assert.equal(decide([file], packages, false).outputs.mobile_native, true, file);
  for (const file of ["docs/a.md", "samples/Foo.swift", "apps/mobile/src/a.ts"])
    assert.equal(decide([file], packages, false).outputs.mobile_native, false, file);
});
