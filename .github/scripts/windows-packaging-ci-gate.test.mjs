import "./git-fixture-env.cjs";
import * as NodeAssert from "node:assert/strict";
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeURL from "node:url";
import * as NodeTest from "node:test";
import {
  needsLinuxPackaging,
  needsRemoteServerPackaging,
  needsWindowsPackaging,
  windowsPackagingTier,
} from "./windows-packaging-ci-gate.mjs";

const script = NodeURL.fileURLToPath(new URL("./windows-packaging-ci-gate.mjs", import.meta.url));

NodeTest.test("only ordinary packaged source receives the PR installer proof", () => {
  const ordinary = [
    "apps/web/src/App.tsx",
    "apps/server/src/git/GitManager.ts",
    "packages/shared/src/format.ts",
    "docs/ci.md",
  ];
  NodeAssert.equal(windowsPackagingTier(ordinary), "pr");
  for (const input of [
    "apps/web/src/i18n/translations/de.json",
    "apps/server/src/provider/agentContextBudget.scient.json",
    "apps/server/src/scient/latex/LatexBuildService.ts",
    "apps/server/src/scient/whatsapp/wacliJson.ts",
    "apps/web/src/releaseNotes/catalog.ts",
    "apps/server/stories/ProviderSessions.story.ts",
    "apps/mobile/src/lib/modelOptions.ts",
    ".github/workflows/pr-size.yml",
    // Bundled source about plugins, documents, approvals and provider sessions.
    "apps/web/src/scient/extensions/StoreInstall.tsx",
    "apps/web/src/scient/markdownEditor/prosemirror/sourceUpdate.ts",
    "packages/contracts/src/clientRpcPermissions.ts",
    "packages/client-runtime/src/state/threadUpdates.ts",
    "apps/server/src/orchestration-v2/Adapters/NativeSessionAdapterV2.ts",
    "apps/server/src/scient/extensions/ClaudeInstalledPlugins.ts",
  ])
    NodeAssert.equal(windowsPackagingTier([...ordinary, input]), "pr", input);
  // A staged package without a notice fails packaging, so these inputs need a Windows build.
  for (const input of [
    "third-party-licenses.config.json",
    "third-party-licenses/spdx/v3.28.0/MIT.json",
  ]) {
    NodeAssert.equal(needsWindowsPackaging([input]), true, input);
    NodeAssert.equal(windowsPackagingTier([input]), "pr", input);
  }
  for (const input of [
    "apps/desktop/resources/installer.nsh",
    "apps/desktop/src/electron/ElectronUpdater.ts",
    "packages/shared/src/directoryEntries.ts",
    "packages/shared/src/scientDesktopIdentity.ts",
    "packages/shared/src/windowsSecurityDescriptor.ts",
    "packages/shared/src/scientInstallerTimes.ts",
    "apps/server/src/workspace/folderAcl.ts",
    "apps/server/src/scient/workspace/WindowsNativeFile.ts",
    "apps/server/src/telemetry/PackageInstallAnalytics.ts",
    "apps/desktop/src/scient/installTiming/DesktopInstallTiming.ts",
    "packages/shared/package.json",
    ".github/workflows/windows-packaging.yml",
    "native/resource-monitor/build.rs",
    ".cargo/config.toml",
    "scripts/stage-synctex-runtime.ts",
    "scripts/build-desktop-artifact.ts",
    "apps/desktop/package.json",
    "pnpm-lock.yaml",
    "scripts/qualify-windows-packaged-runtime.mjs",
    ".github/scripts/resource-monitor-smoke.mjs",
    ".github/scripts/windows-packaging-ci-gate.test.mjs",
    "apps/server/some-future-build-input",
  ]) {
    NodeAssert.equal(needsWindowsPackaging([input]), true, input);
    NodeAssert.equal(windowsPackagingTier([...ordinary, input]), "full", input);
  }
});

NodeTest.test(
  "runtime, dependency, packaging and gate changes require Windows qualification",
  () => {
    for (const path of [
      "apps/server/src/new-provider.ts",
      "apps/desktop/src/main.ts",
      "apps/web/src/App.tsx",
      "packages/shared/src/index.ts",
      "native/resource-monitor/Cargo.toml",
      "scripts/build-desktop-artifact.ts",
      "scripts/scient/installFolderProtection.ts",
      "scripts/qualify-windows-packaged-runtime.mjs",
      "scripts/qualify-overleaf-packaged.mjs",
      "scripts/update-release-package-versions.ts",
      "patches/native.patch",
      "pnpm-lock.yaml",
      ".github/workflows/release.yml",
      ".github/workflows/ci.yml",
      ".github/workflows/windows-packaging.yml",
      ".github/scripts/windows-packaging-ci-gate.test.mjs",
      ".github/scripts/wait-for-job.sh",
    ])
      NodeAssert.equal(needsWindowsPackaging([path]), true, path);
    for (const path of [
      "docs/user/agents.md",
      "README.md",
      "scripts/i18n-translate.ts",
      "scripts/check-changed.ts",
      "scripts/mobile-native-static-check.ts",
      "scripts/document-lab-office.mjs",
      ".github/workflows/remote-server-packaging.yml",
      ".github/workflows/linux-packaging.yml",
    ])
      NodeAssert.equal(needsWindowsPackaging([path]), false, path);
  },
);

NodeTest.test(
  "Remote server packaging covers server, web, shared packages and its own scripts, not desktop-only edits",
  () => {
    for (const path of [
      "apps/server/src/ws.ts",
      "apps/web/src/App.tsx",
      "packages/shared/src/index.ts",
      "native/file-exchange/publication-posix.c",
      "native/libghostty-vt/src/lib.zig",
      "scripts/package-scient-server.ts",
      "scripts/qualify-scient-server.mjs",
      "scripts/qualify-overleaf-packaged.mjs",
      "scripts/stage-file-exchange.ts",
      "scripts/apply-web-brand-assets.ts",
      "scripts/lib/cli-bundle-aliases.ts",
      "scripts/lib/cli-external-packages.ts",
      "scripts/lib/resolve-catalog.ts",
      "patches/native.patch",
      "apps/mobile/package.json",
      "pnpm-lock.yaml",
      ".github/workflows/remote-server-packaging.yml",
      ".github/workflows/ci.yml",
      ".github/scripts/windows-packaging-ci-gate.mjs",
    ])
      NodeAssert.equal(needsRemoteServerPackaging([path]), true, path);
    for (const path of [
      "apps/desktop/src/main.ts",
      "apps/desktop/scripts/smoke-test.mjs",
      "native/resource-monitor/Cargo.toml",
      "native/kde-snap-shot/src/main.rs",
      "native/browser-secret/main.c",
      "scripts/build-desktop-artifact.ts",
      "scripts/qualify-windows-packaged-runtime.mjs",
      "scripts/qualify-linux-packaged-runtime.mjs",
      "scripts/i18n-translate.ts",
      ".github/workflows/windows-packaging.yml",
      ".github/workflows/linux-packaging.yml",
      "docs/operations/scient-release.md",
    ])
      NodeAssert.equal(needsRemoteServerPackaging([path]), false, path);
  },
);

NodeTest.test(
  "remote packaging follows workspace links in each Git tree and fails closed on unreadable inputs",
  () => {
    const cwd = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "remote-server-closure-"));
    const git = (...args) =>
      NodeChildProcess.execFileSync("git", args, { cwd, encoding: "utf8" }).trim();
    const manifest = (dir, data) => {
      NodeFS.mkdirSync(NodePath.join(cwd, dir), { recursive: true });
      NodeFS.writeFileSync(NodePath.join(cwd, dir, "package.json"), JSON.stringify(data));
    };
    const snapshot = (message) => {
      git("add", ".");
      git("-c", "core.hooksPath=/dev/null", "commit", "-qm", message);
      return git("rev-parse", "HEAD");
    };
    try {
      git("init", "-q");
      git("config", "user.name", "Qualification fixture");
      git("config", "user.email", "fixture@example.invalid");
      NodeFS.writeFileSync(
        NodePath.join(cwd, "pnpm-workspace.yaml"),
        "packages:\n  - apps/*\n  - packages/*\n  - scripts\n",
      );
      manifest("apps/server", { name: "t3", dependencies: { bridge: "workspace:*" } });
      manifest("apps/web", { name: "@t3tools/web" });
      manifest("scripts", { name: "@t3tools/scripts" });
      manifest("packages/bridge", {
        name: "bridge",
        optionalDependencies: { worker: "workspace:*" },
      });
      manifest("packages/old-worker", { name: "worker" });
      manifest("packages/unused", { name: "unused" });
      const base = snapshot("optional worker");
      git("mv", "packages/old-worker", "packages/new-worker");
      const head = snapshot("renamed worker");
      const gate = (file, context = { base, head, cwd }) =>
        needsRemoteServerPackaging([file], context);
      // Prove each side's contribution independently of the manifest paths in the full diff.
      NodeAssert.equal(gate("packages/old-worker/src/worker.ts"), true);
      NodeAssert.equal(gate("packages/new-worker/src/worker.ts"), true);
      NodeAssert.equal(gate("apps/mobile/package.json"), true);
      NodeAssert.equal(gate("packages/unused/src/worker.ts"), false);
      NodeAssert.equal(
        gate("packages/unused/src/worker.ts", { base: "0".repeat(40), head, cwd }),
        true,
      );
      manifest("packages/bridge", { name: "bridge", dependencies: { missing: "workspace:*" } });
      const broken = snapshot("unresolved workspace edge");
      NodeAssert.equal(gate("packages/unused/src/worker.ts", { base, head: broken, cwd }), true);
    } finally {
      NodeFS.rmSync(cwd, { recursive: true, force: true });
    }
  },
);

NodeTest.test("a shared manifest that only gains exports keeps the PR installer proof", () => {
  const cwd = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "manifest-exports-"));
  const git = (...args) =>
    NodeChildProcess.execFileSync("git", args, { cwd, encoding: "utf8" }).trim();
  const path = "packages/shared/package.json";
  const snapshot = (text) => {
    NodeFS.writeFileSync(NodePath.join(cwd, path), text);
    git("add", ".");
    git("-c", "core.hooksPath=/dev/null", "commit", "-qm", "fixture");
    return git("rev-parse", "HEAD");
  };
  try {
    git("init", "-q");
    git("config", "user.name", "Qualification fixture");
    git("config", "user.email", "fixture@example.invalid");
    NodeFS.mkdirSync(NodePath.join(cwd, "packages/shared"), { recursive: true });
    const manifest = {
      name: "@t3tools/shared",
      exports: { "./shell": "./src/shell.ts" },
      dependencies: { effect: "1.0.0" },
    };
    const base = snapshot(JSON.stringify(manifest));
    const exports = { ...manifest.exports, "./semver": "./src/semver.ts" };
    const tier = (head, from = base) =>
      windowsPackagingTier(["packages/shared/src/format.ts", path], { base: from, head, cwd });
    NodeAssert.equal(tier(snapshot(JSON.stringify({ ...manifest, exports }))), "pr");
    for (const change of [
      { dependencies: { effect: "1.0.1" } },
      { scripts: { postinstall: "node setup.mjs" } },
      { type: "module" },
      // The builder resolves its imports through the entries that already exist.
      { exports: { "./shell": "./src/semver.ts" } },
      { exports: { "./semver": "./src/semver.ts" } },
      { exports: "./src/shell.ts" },
    ])
      NodeAssert.equal(
        tier(snapshot(JSON.stringify({ ...manifest, exports, ...change }))),
        "full",
        JSON.stringify(change),
      );
    const pattern = { ...manifest, exports: { "./*": "./src/*.ts" } };
    NodeAssert.equal(
      tier(
        snapshot(JSON.stringify({ ...pattern, exports: { ...pattern.exports, ...exports } })),
        snapshot(JSON.stringify(pattern)),
      ),
      "full",
    );
    const unreadable = snapshot("{");
    NodeAssert.equal(tier(unreadable), "full");
    NodeAssert.equal(tier(unreadable, unreadable), "full");
    NodeAssert.equal(tier(base, "0".repeat(40)), "full");
  } finally {
    NodeFS.rmSync(cwd, { recursive: true, force: true });
  }
});

NodeTest.test(
  "Linux packaging selects assembly, native and dependency changes but skips ordinary renderer/server edits",
  () => {
    for (const path of [
      "scripts/build-desktop-artifact.ts",
      "scripts/lib/scient-synctex-build.ts",
      "scripts/scient/conversationAssociation.ts",
      "scripts/qualify-linux-packaged-runtime.mjs",
      "scripts/qualify-packaged-speech.mjs",
      "scripts/qualify-overleaf-packaged.mjs",
      "scripts/apply-web-brand-assets.ts",
      "scripts/update-release-package-versions.ts",
      "apps/server/src/speech/native.ts",
      "apps/server/src/speech/catalog.json",
      "apps/server/src/speech-packaging-probe.ts",
      "apps/server/src/overleaf-packaging-probe.ts",
      "apps/server/src/scient/overleaf/OverleafSync.ts",
      "apps/server/src/config.ts",
      ".github/actions/setup-apt-mirrors/action.yml",
      "apps/desktop/src/main.ts",
      "native/kde-snap-shot/src/main.rs",
      "apps/server/package.json",
      "pnpm-lock.yaml",
      ".github/workflows/linux-packaging.yml",
      ".github/workflows/ci.yml",
      ".github/scripts/windows-packaging-ci-gate.mjs",
    ])
      NodeAssert.equal(needsLinuxPackaging([path]), true, path);
    NodeAssert.equal(
      needsLinuxPackaging([
        "apps/web/src/App.tsx",
        "apps/server/src/ws.ts",
        "apps/mobile/package.json",
        "scripts/i18n-translate.ts",
        "docs/operations/scient-release.md",
      ]),
      false,
    );
  },
);

NodeTest.test(
  "test-only and docs-only changes skip packaging; runtime inputs still select it",
  () => {
    const testOnly = [
      "apps/server/src/ws.test.ts",
      "apps/web/src/components/ChatView.browser.test.tsx",
      "apps/desktop/src/main.spec.ts",
      "apps/server/src/textGeneration/__tests__/prompt.ts",
      "apps/web/test/browserSetup.ts",
      "apps/server/src/workspace/knownWorkspaces.testkit.ts",
      "apps/server/testkit/fixtures/shared.ts",
      "packages/effect-omp-rpc/test/fixtures/v18.3.1/live-turn.jsonl",
      "apps/desktop/src/__snapshots__/main.test.ts.snap",
      "apps/web/latexPaging.vitest.config.ts",
      "scripts/build-desktop-artifact.test.ts",
      "scripts/lib/scient-synctex-build.test.ts",
    ];
    const docsOnly = [
      "apps/server/README.md",
      "scripts/lib/conversation-preview-build.md",
      "apps/desktop/docs/notes.txt",
      "docs/user/agents.md",
    ];
    for (const paths of [testOnly, docsOnly, [...testOnly, ...docsOnly]]) {
      NodeAssert.equal(needsWindowsPackaging(paths), false, paths.join());
      NodeAssert.equal(needsRemoteServerPackaging(paths), false, paths.join());
      NodeAssert.equal(needsLinuxPackaging(paths), false, paths.join());
    }
    // Source, packaging config and product Markdown keep selecting packaging,
    // including when mixed with test-only edits.
    for (const path of [
      "apps/server/src/ws.ts",
      "apps/server/vite.config.ts",
      "apps/server/src/testUtils/weightedShardSequencer.ts",
      "apps/server/src/scient/skills/built-ins/latex-authoring/SKILL.md",
      "apps/server/src/provider/pi/NOTICE.md",
      "apps/web/src/components/GUIDE.MD",
      "apps/web/src/components/Notes.Md",
    ]) {
      NodeAssert.equal(needsWindowsPackaging([...testOnly, ...docsOnly, path]), true, path);
      NodeAssert.equal(needsRemoteServerPackaging([...testOnly, ...docsOnly, path]), true, path);
    }
    // Trees copied or compiled wholesale ship every file, whatever its name.
    for (const path of [
      "apps/web/public/docs/help.html",
      "apps/web/public/fixtures/loader.test.js",
      "apps/web/public/help.md",
      "patches/some-dep@1.0.0.test.patch",
    ]) {
      NodeAssert.equal(needsWindowsPackaging([path]), true, path);
      NodeAssert.equal(needsRemoteServerPackaging([path]), true, path);
    }
    for (const path of [
      "apps/desktop/resources/docs/help.html",
      "apps/desktop/resources/README.md",
      "apps/desktop/gnome-extension/captureService.test.js",
      "native/kde-snap-shot/tests/qml/tst_feedback.qml",
      "native/conversation-preview/README.md",
      "native/resource-monitor/src/sampler.test.rs",
    ]) {
      NodeAssert.equal(needsWindowsPackaging([path]), true, path);
      NodeAssert.equal(needsLinuxPackaging([path]), true, path);
    }
    for (const path of [
      "apps/desktop/src/main.ts",
      "apps/desktop/package.json",
      "scripts/build-desktop-artifact.ts",
      "pnpm-lock.yaml",
    ]) {
      NodeAssert.equal(needsWindowsPackaging([...testOnly, path]), true, path);
      NodeAssert.equal(needsLinuxPackaging([...testOnly, path]), true, path);
    }
    for (const path of [
      ".github/actions/setup-ci-deps/action.yml",
      ".github/scripts/ci-gate-inputs.mjs",
      "vite.config.ts",
      "vite.package.config.ts",
    ]) {
      NodeAssert.equal(needsWindowsPackaging([path]), true, path);
      NodeAssert.equal(windowsPackagingTier([path]), "full", path);
      NodeAssert.equal(needsLinuxPackaging([path]), true, path);
      NodeAssert.equal(needsRemoteServerPackaging([path]), true, path);
    }
    // Test files that packaging jobs execute stay exact inputs.
    NodeAssert.equal(needsLinuxPackaging([".github/scripts/linux-packaging-probe.test.mjs"]), true);
    NodeAssert.equal(
      needsWindowsPackaging([".github/scripts/windows-packaging-ci-gate.test.mjs"]),
      true,
    );
  },
);

NodeTest.test("unknown diff bounds run packaging instead of silently skipping it", () => {
  const root = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "windows-ci-gate-"));
  try {
    const event = NodePath.join(root, "event.json");
    const output = NodePath.join(root, "output");
    NodeFS.writeFileSync(event, "{}");
    const result = NodeChildProcess.spawnSync(process.execPath, [script, "detect"], {
      env: {
        ...process.env,
        GITHUB_EVENT_PATH: event,
        GITHUB_OUTPUT: output,
        GITHUB_SHA: "unknown",
      },
      encoding: "utf8",
    });
    NodeAssert.equal(result.status, 0, result.stderr);
    NodeAssert.equal(
      NodeFS.readFileSync(output, "utf8"),
      "changed=true\nremote_server_changed=true\nlinux_changed=true\ntier=full\n",
    );
  } finally {
    NodeFS.rmSync(root, { recursive: true, force: true });
  }
});

// compute-ci-gate.test.mjs checks every input of the shared predicate; these rows prove each
// CLI binding reaches it.
NodeTest.test(
  "required gate passes green or permitted skips and fails each input that is not green",
  () => {
    const green = {
      WORKSPACE_RESULT: "success",
      WINDOWS_DETECTION_RESULT: "success",
      WINDOWS_CHANGED: "true",
      WINDOWS_NATIVE_RESULT: "success",
      REMOTE_SERVER_CHANGED: "true",
      REMOTE_SERVER_RESULT: "success",
      LINUX_CHANGED: "true",
      LINUX_NATIVE_RESULT: "success",
    };
    const skipped = {
      ...green,
      WINDOWS_CHANGED: "false",
      WINDOWS_NATIVE_RESULT: "skipped",
      REMOTE_SERVER_CHANGED: "false",
      REMOTE_SERVER_RESULT: "skipped",
      LINUX_CHANGED: "false",
      LINUX_NATIVE_RESULT: "skipped",
    };
    const desktopOnly = {
      ...green,
      REMOTE_SERVER_CHANGED: "false",
      REMOTE_SERVER_RESULT: "skipped",
    };
    for (const [label, env, passes] of [
      ["all green", green, true],
      ["permitted skip", skipped, true],
      ["desktop-only skips remote server", desktopOnly, true],
      ["failed detection", { ...skipped, WINDOWS_DETECTION_RESULT: "failure" }, false],
      ["failed workspace", { ...green, WORKSPACE_RESULT: "failure" }, false],
      ["failed Windows packaging", { ...green, WINDOWS_NATIVE_RESULT: "failure" }, false],
      ["failed remote server packaging", { ...green, REMOTE_SERVER_RESULT: "failure" }, false],
      ["required remote server skipped", { ...green, REMOTE_SERVER_RESULT: "skipped" }, false],
      ["failed Linux packaging", { ...green, LINUX_NATIVE_RESULT: "failure" }, false],
      ["required Linux packaging skipped", { ...green, LINUX_NATIVE_RESULT: "skipped" }, false],
    ]) {
      const result = NodeChildProcess.spawnSync(process.execPath, [script, "check"], {
        env: { ...process.env, ...env },
        encoding: "utf8",
      });
      NodeAssert.equal(result.status, passes ? 0 : 1, label);
    }
  },
);

NodeTest.test(
  "real Git diff detects deleted or renamed runtime inputs for PRs, pushes and merge groups",
  () => {
    const root = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "windows-ci-git-"));
    const git = (...args) =>
      NodeChildProcess.execFileSync("git", args, { cwd: root, encoding: "utf8" }).trim();
    try {
      git("init", "--quiet");
      git("config", "user.name", "Qualification fixture");
      git("config", "user.email", "fixture@example.invalid");
      NodeFS.mkdirSync(NodePath.join(root, "apps/server/src"), { recursive: true });
      NodeFS.writeFileSync(NodePath.join(root, "apps/server/src/runtime.ts"), "runtime fixture");
      git("add", ".");
      git("commit", "--quiet", "-m", "fixture base");
      const base = git("rev-parse", "HEAD");
      NodeFS.mkdirSync(NodePath.join(root, "docs"));
      git("mv", "apps/server/src/runtime.ts", "docs/removed-runtime.md");
      git("commit", "--quiet", "-m", "move runtime input");
      const head = git("rev-parse", "HEAD");
      for (const [index, payload] of [
        { pull_request: { base: { sha: base } } },
        { before: base },
        { merge_group: { base_sha: base } },
      ].entries()) {
        const event = NodePath.join(root, `event-${index}.json`);
        const output = NodePath.join(root, `output-${index}`);
        NodeFS.writeFileSync(event, JSON.stringify(payload));
        const result = NodeChildProcess.spawnSync(process.execPath, [script, "detect"], {
          cwd: root,
          env: {
            ...process.env,
            GITHUB_EVENT_PATH: event,
            GITHUB_OUTPUT: output,
            GITHUB_SHA: head,
          },
          encoding: "utf8",
        });
        NodeAssert.equal(result.status, 0, result.stderr);
        NodeAssert.equal(
          NodeFS.readFileSync(output, "utf8"),
          `changed=true\nremote_server_changed=true\nlinux_changed=false\ntier=${payload.before ? "full" : "pr"}\n`,
        );
      }
    } finally {
      NodeFS.rmSync(root, { recursive: true, force: true });
    }
  },
);

NodeTest.test("remote qualification failure blocks otherwise green Windows packaging", () => {
  for (const remote of ["failure", "cancelled", "skipped", ""]) {
    const result = NodeChildProcess.spawnSync(process.execPath, [script, "check"], {
      env: {
        ...process.env,
        WORKSPACE_RESULT: "success",
        WINDOWS_DETECTION_RESULT: "success",
        WINDOWS_CHANGED: "true",
        WINDOWS_NATIVE_RESULT: "success",
        REMOTE_SERVER_CHANGED: "true",
        REMOTE_SERVER_RESULT: remote,
        LINUX_CHANGED: "false",
        LINUX_NATIVE_RESULT: "skipped",
      },
      encoding: "utf8",
    });
    NodeAssert.equal(result.status, 1, remote);
  }
});

NodeTest.test(
  "unrelated lockfile and root script edits skip desktop and remote server packaging",
  () => {
    const root = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "packaging-scoped-"));
    const git = (...args) =>
      NodeChildProcess.execFileSync("git", args, { cwd: root, encoding: "utf8" }).trim();
    const packages = [
      { name: "@t3tools/desktop", dir: "apps/desktop", deps: ["t3"] },
      { name: "t3", dir: "apps/server", deps: [] },
      { name: "@t3tools/web", dir: "apps/web", deps: [] },
      { name: "@t3tools/scripts", dir: "scripts", deps: [] },
      { name: "@t3tools/mobile", dir: "apps/mobile", deps: [] },
    ];
    const basePkg = JSON.stringify({
      name: "@t3tools/monorepo",
      scripts: { build: "vp build", "dist:desktop:win": "node scripts/build-desktop-artifact.ts" },
    });
    const unrelatedPkg = JSON.stringify({
      name: "@t3tools/monorepo",
      scripts: {
        build: "vp build",
        "dist:desktop:win": "node scripts/build-desktop-artifact.ts",
        "i18n:translate": "node scripts/i18n-translate.ts",
      },
    });
    const makeLock = (mobileVer, desktopVer) => `lockfileVersion: '9.0'

importers:

  .: {}

  apps/desktop:
    dependencies:
      desk:
        specifier: ${desktopVer}
        version: ${desktopVer}

  apps/server: {}

  apps/web: {}

  scripts: {}

  apps/mobile:
    dependencies:
      mob:
        specifier: ${mobileVer}
        version: ${mobileVer}

packages:

  desk@${desktopVer}:
    resolution: {integrity: sha512-desk-${desktopVer}}

  mob@${mobileVer}:
    resolution: {integrity: sha512-mob-${mobileVer}}

snapshots:

  desk@${desktopVer}: {}

  mob@${mobileVer}: {}
`;
    try {
      git("init", "--quiet");
      git("config", "user.name", "CI fixture");
      git("config", "user.email", "fixture@example.invalid");
      NodeFS.writeFileSync(NodePath.join(root, "package.json"), basePkg);
      NodeFS.writeFileSync(NodePath.join(root, "pnpm-lock.yaml"), makeLock("1.0.0", "1.0.0"));
      git("add", ".");
      git("-c", "core.hooksPath=/dev/null", "commit", "--quiet", "-m", "base");
      const base = git("rev-parse", "HEAD");

      NodeFS.writeFileSync(NodePath.join(root, "package.json"), unrelatedPkg);
      NodeFS.writeFileSync(NodePath.join(root, "pnpm-lock.yaml"), makeLock("2.0.0", "1.0.0"));
      git("add", ".");
      git("-c", "core.hooksPath=/dev/null", "commit", "--quiet", "-m", "mobile lock and script");
      const mobileHead = git("rev-parse", "HEAD");

      NodeFS.writeFileSync(NodePath.join(root, "pnpm-lock.yaml"), makeLock("2.0.0", "2.0.0"));
      git("add", ".");
      git("-c", "core.hooksPath=/dev/null", "commit", "--quiet", "-m", "desktop lock");
      const desktopHead = git("rev-parse", "HEAD");

      const ctx1 = { base, head: mobileHead, cwd: root, packages };
      NodeAssert.equal(needsWindowsPackaging(["package.json", "pnpm-lock.yaml"], ctx1), false);
      NodeAssert.equal(needsRemoteServerPackaging(["package.json", "pnpm-lock.yaml"], ctx1), false);
      NodeAssert.equal(needsLinuxPackaging(["package.json", "pnpm-lock.yaml"], ctx1), false);

      const ctx2 = { base: mobileHead, head: desktopHead, cwd: root, packages };
      NodeAssert.equal(needsWindowsPackaging(["pnpm-lock.yaml"], ctx2), true);
      NodeAssert.equal(needsLinuxPackaging(["pnpm-lock.yaml"], ctx2), true);
      NodeAssert.equal(needsRemoteServerPackaging(["pnpm-lock.yaml"], ctx2), false);
    } finally {
      NodeFS.rmSync(root, { recursive: true, force: true });
    }
  },
);
