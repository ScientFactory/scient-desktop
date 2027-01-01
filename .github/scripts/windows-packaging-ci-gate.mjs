import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodeModule from "node:module";
import * as NodeURL from "node:url";
import { resolveComparisonBase } from "./ci-comparison-base.cjs";
import {
  SHARED_BUILD_CONFIG,
  SHARED_GATE_SCRIPTS,
  SHARED_TOOLCHAIN_CONFIG,
} from "./ci-gate-inputs.mjs";
import { testGatePasses } from "./compute-ci-gate.mjs";
import {
  lockfileAffectsImporters,
  readGitBlob,
  rootPackageJsonAffects,
  workspaceClosureDirs,
} from "./lockfile-impact.mjs";

const require = NodeModule.createRequire(import.meta.url);
const { readWorkspace } = require("./ci-changes.cjs");

/**
 * These trees bypass bundler import reachability through wholesale copying/compilation, so every
 * path matters: public assets, desktop/GNOME resources, patches, and native sources/helpers.
 */
const COPIED_PAYLOAD_PREFIXES = [
  "apps/web/public/",
  "apps/desktop/resources/",
  "apps/desktop/prod-resources/",
  "apps/desktop/gnome-extension/",
  "patches/",
  "native/",
];

/**
 * Keep test/fixture/docs exclusions synchronized with Tailwind's @source not list.
 * testUtils/testing remain relevant through build/runtime imports; license, notice, and SKILL
 * Markdown is shipped product content.
 */
export function cannotAffectPackaging(path) {
  if (COPIED_PAYLOAD_PREFIXES.some((prefix) => path.startsWith(prefix))) return false;
  const name = path.slice(path.lastIndexOf("/") + 1);
  // Case-sensitive like Tailwind's `@source not "../**/*.md"`: a `.MD` file is
  // still scanned for classes, so it must still select packaging.
  if (name.endsWith(".md"))
    return !/^(?:licen[cs]e|copying|notice|third_party_notices|skill)\b/i.test(name);
  return (
    /\.(?:test|spec|testkit)\./.test(name) ||
    /(?:^|\/)(?:__tests__|test|tests|fixtures|testkit|docs)\//.test(path)
  );
}

const DESKTOP_CLOSURE_ROOTS = ["@t3tools/desktop", "t3", "@t3tools/web", "@t3tools/scripts"];
const REMOTE_SERVER_CLOSURE_ROOTS = ["t3", "@t3tools/web", "@t3tools/scripts"];
const BUILD_ONLY_DEPS = { t3: ["@t3tools/web"] };

function lockfileAffectsRoots(roots, context) {
  if (!context?.base || !context?.head) return true;
  const packages = context.packages ?? readWorkspace();
  const targetImporters = workspaceClosureDirs(roots, packages, {
    includeBuildOnly: BUILD_ONLY_DEPS,
  });
  if (!targetImporters) return true;
  const baseContent = readGitBlob(context.base, "pnpm-lock.yaml", context.cwd);
  const headContent = readGitBlob(context.head, "pnpm-lock.yaml", context.cwd);
  return lockfileAffectsImporters({ baseContent, headContent, targetImporters });
}

function rootPackageAffectsPackaging(context, relevantScripts) {
  if (!context?.base || !context?.head) return true;
  const baseContent = readGitBlob(context.base, "package.json", context.cwd);
  const headContent = readGitBlob(context.head, "package.json", context.cwd);
  return rootPackageJsonAffects({ baseContent, headContent, relevantScripts });
}

const WINDOWS_SCRIPT_PREFIXES = [
  "scripts/build-desktop-artifact",
  "scripts/stage-",
  "scripts/lib/",
  "scripts/scient/",
  "scripts/qualify-windows-",
  "scripts/qualify-desktop-update",
  "scripts/qualify-wsl-runtime.mjs",
  "scripts/scient-wsl-qualification.mjs",
  "scripts/write-scient-wsl-install-script.mjs",
  "scripts/verify-windows-desktop-artifact",
  "scripts/prepare-server-compile-cache.cjs",
  "scripts/native-server-compile-cache.mjs",
  "scripts/publication-after-sign.ts",
  "scripts/qualify-packaged-speech.mjs",
  "scripts/qualify-overleaf-packaged.mjs",
  "scripts/apply-web-brand-assets.ts",
  "scripts/update-release-package-versions.ts",
  "scripts/package.json",
];

// Shared workspace modules in the desktop builder's import graph.
const WINDOWS_BUILDER_INPUTS = new Set([
  // Read by the license list generator, which the builder imports.
  "apps/server/src/device/deviceToolVersions.json",
  "packages/shared/src/HostProcess.ts",
  "packages/shared/src/directoryEntries.ts",
  "packages/shared/src/logging.ts",
  "packages/shared/src/observability.ts",
  "packages/shared/src/relayAuth.ts",
  "packages/shared/src/routineSpan.ts",
  "packages/shared/src/schemaJson.ts",
  "packages/shared/src/schemaYaml.ts",
  "packages/shared/src/scientDesktopIdentity.ts",
  "packages/shared/src/scientRelease.ts",
  "packages/shared/src/semver.ts",
  "packages/shared/src/shell.ts",
]);

// Source that reaches the installer only inside the bundles, which the shorter proof builds,
// installs and launches until the workspace is usable. A word such as "install", "update",
// "permission" or "native" in its names is about plugins, documents, agent approvals or
// provider sessions.
const BUNDLED_ONLY_SOURCE =
  /^(?:apps\/web|packages\/(?:contracts|client-runtime)|apps\/server\/src\/(?:orchestration-v2|scient\/extensions))\//;

/**
 * Whether a shared package's manifest only gained `exports` entries. The desktop builder resolves
 * its own imports through that map, so every existing entry must stay as it was, and a pattern
 * entry, which a new one could take a path from, counts as a change. So does an added or removed
 * manifest, or one that cannot be read.
 */
function onlyAddsExports(path, context) {
  if (!/^packages\/[^/]+\/package\.json$/.test(path)) return false;
  try {
    const [base, head] = [context.base, context.head].map((rev) => {
      const { exports, ...rest } = JSON.parse(readGitBlob(rev, path, context.cwd));
      return { exports: Object.entries(exports), rest: JSON.stringify(rest) };
    });
    const after = new Map(head.exports);
    return (
      base.rest === head.rest &&
      base.exports.every(
        ([name, target]) =>
          !name.includes("*") && JSON.stringify(target) === JSON.stringify(after.get(name)),
      )
    );
  } catch {
    return false;
  }
}

// Only ordinary packaged source qualifies for the shorter proof, which still builds, verifies,
// installs and launches the app. Build inputs, copied trees and unfamiliar paths keep the full
// installer fixtures when they accompany a runtime edit. A path that needs no Windows packaging
// of its own (mobile, marketing, lint rules, other workflows) does not lengthen it for the rest.
export function windowsPackagingTier(paths, context = null) {
  for (const path of paths) {
    if (WINDOWS_BUILDER_INPUTS.has(path)) return "full";
    if (!needsWindowsPackaging([path], context)) continue;
    if (path.startsWith(".github/")) return "full";
    // The shorter proof packages the app and checks its license list.
    if (path.startsWith("third-party-licenses")) continue;
    if (cannotAffectPackaging(path)) continue;
    // Test stories; nothing packaged imports them.
    if (path.startsWith("apps/server/stories/")) continue;
    if (onlyAddsExports(path, context)) continue;
    if (
      // JSON and Markdown here are bundled data: translations, manifests, snapshots, skills.
      !/^(?:apps\/(?:web|server|desktop)|packages\/[^/]+)\/src\/.+\.(?:[cm]?[jt]sx?|css|json|md)$/.test(
        path,
      ) ||
      // Source that the installer fixtures exercise. The desktop builder's own imports are
      // WINDOWS_BUILDER_INPUTS, so names such as LatexBuildService or releaseNotes are not.
      (!BUNDLED_ONLY_SOURCE.test(path) &&
        (/(?:install|updat|permission|security|junction|reparse|file.?exchange|publication|native|helper|packag(?:ing|ed)|resource.?monitor|win32|windows|wsl)/i.test(
          path,
        ) ||
          // Whole words only: "acl" is also inside "wacli".
          /(?:^|[^A-Za-z])acl|Acl|ACL/.test(path))) ||
      /^apps\/desktop\/src\/(?:app\/|settings\/|linuxSecretStorage\.)/.test(path)
    )
      return "full";
  }
  return "pr";
}

export function needsWindowsPackaging(paths, context = null) {
  const exact = new Set([
    ...SHARED_GATE_SCRIPTS,
    ...SHARED_BUILD_CONFIG,
    ...SHARED_TOOLCHAIN_CONFIG,
    ".github/actions/setup-ci-deps/action.yml",
    ".github/workflows/ci.yml",
    ".github/workflows/windows-packaging.yml",
    ".cargo/config.toml",
    ".github/scripts/ci-comparison-base.cjs",
    ".github/scripts/resource-monitor-smoke.mjs",
    ".github/workflows/release.yml",
    ".github/scripts/windows-packaging-ci-gate.mjs",
    ".github/scripts/windows-packaging-ci-gate.test.mjs",
    ".github/scripts/wait-for-job.sh",
    "t3.json",
    // Packaging fails when a staged package has no notice.
    "third-party-licenses.config.json",
  ]);
  const prefixes = [
    ...WINDOWS_SCRIPT_PREFIXES,
    "apps/desktop/",
    "apps/server/",
    "apps/web/",
    "packages/",
    "native/",
    "patches/",
    "third-party-licenses/",
  ];
  for (const path of paths) {
    if (exact.has(path)) return true;
    if (path === "pnpm-lock.yaml") {
      if (lockfileAffectsRoots(DESKTOP_CLOSURE_ROOTS, context)) return true;
      continue;
    }
    if (path === "package.json") {
      if (
        rootPackageAffectsPackaging(
          context,
          (name) => name.startsWith("build") || name.startsWith("dist:"),
        )
      )
        return true;
      continue;
    }
    if (prefixes.some((prefix) => path.startsWith(prefix)) && !cannotAffectPackaging(path))
      return true;
  }
  return false;
}

// A full commit ID always names the same manifests, so one process reads each commit once.
const workspaceDirs = new Map();
function remoteServerWorkspaceDirs(rev, cwd) {
  if (!/^[a-f0-9]{40,64}$/.test(rev ?? "")) return null;
  const key = JSON.stringify([cwd, rev]);
  const known = workspaceDirs.get(key);
  if (known) return known;
  const dirs = readRemoteServerWorkspaceDirs(rev, cwd);
  // A failed read is not remembered, so the next call tries again.
  if (dirs) workspaceDirs.set(key, dirs);
  return dirs;
}

// Changes runs before dependency installation. Read the manifests from Git, including the side
// where a removed or renamed dependency still existed.
function readRemoteServerWorkspaceDirs(rev, cwd) {
  try {
    const git = (args, input) =>
      NodeChildProcess.execFileSync("git", args, {
        cwd,
        input,
        encoding: "utf8",
        timeout: 30_000,
        maxBuffer: 16 * 1024 * 1024,
        stdio: ["pipe", "pipe", "ignore"],
      });
    const workspace = readGitBlob(rev, "pnpm-workspace.yaml", cwd);
    const entries = /^packages:[ \t]*\r?\n((?:(?:[ \t#][^\n]*|)\n)*)/m.exec(workspace ?? "")?.[1];
    if (!entries) return null;
    const patterns = entries
      .split("\n")
      .filter((line) => line.trim() && !line.trimStart().startsWith("#"))
      .map((line) => {
        const match = /^\s*-\s+([\w/-]+(?:\/\*)?)\s*$/.exec(line);
        if (!match) throw new Error("Unknown workspace pattern");
        return match[1];
      });
    // Git pathspec globs use the workspace's own directory patterns. Unreadable or empty
    // manifests cannot satisfy a dependency edge.
    if (!patterns.length) return null;
    const paths = git([
      "grep",
      "--full-name",
      "-lz",
      "^",
      rev,
      "--",
      ...patterns.map((pattern) => `:(glob)${pattern}/package.json`),
    ])
      .split("\0")
      .filter(Boolean)
      .map((path) => path.slice(rev.length + 1));
    const records = git(
      ["cat-file", "--batch", "-Z"],
      paths.map((path) => `${rev}:${path}\0`).join(""),
    ).split("\0");
    if (records.length !== 2 * paths.length + 1) return null;
    const packages = paths.map((path, i) => {
      if (!/^[a-f0-9]+ blob \d+$/.test(records[2 * i])) throw new Error("Unreadable manifest");
      const manifest = JSON.parse(records[2 * i + 1]);
      if (typeof manifest.name !== "string" || !manifest.name) throw new Error("Unnamed workspace");
      const deps = new Set();
      for (const group of [
        "dependencies",
        "devDependencies",
        "peerDependencies",
        "optionalDependencies",
      ]) {
        const entries = manifest[group] ?? {};
        if (typeof entries !== "object" || Array.isArray(entries))
          throw new Error("Invalid dependency group");
        for (const [name, spec] of Object.entries(entries)) {
          if (spec.startsWith("workspace:")) {
            // Aliases and path-based workspace specs need resolution before we can skip.
            deps.add(/^workspace:[*^~]$/.test(spec) ? name : spec);
          } else if (
            /^(?:file|link):/.test(spec) &&
            !/^file:(?:\.\/)?(?:[\w-][\w.-]*\/)*[\w-][\w.-]*\.tgz$/.test(spec)
          ) {
            deps.add(spec);
          }
        }
      }
      return { name: manifest.name, dir: path.slice(0, -"/package.json".length), deps };
    });
    if (new Set(packages.map((pkg) => pkg.name)).size !== packages.length) return null;
    return workspaceClosureDirs(REMOTE_SERVER_CLOSURE_ROOTS, packages, { includeRoot: false });
  } catch {
    return null;
  }
}

const REMOTE_SERVER_INPUTS = new Set([
  ...SHARED_GATE_SCRIPTS,
  ...SHARED_BUILD_CONFIG,
  ...SHARED_TOOLCHAIN_CONFIG,
  ".github/actions/setup-ci-deps/action.yml",
  ".github/workflows/ci.yml",
  ".github/workflows/remote-server-packaging.yml",
  ".github/workflows/release.yml",
  ".github/scripts/windows-packaging-ci-gate.mjs",
  ".github/scripts/windows-packaging-ci-gate.test.mjs",
  "t3.json",
  // vite.config.ts imports the lint allowlists.
  "oxlint-plugin-t3code/legacy-mock-soup-allowlist.json",
  "oxlint-plugin-t3code/scient-legacy-mock-soup-allowlist.json",
  ".github/scripts/ci-comparison-base.cjs",
  "apps/desktop/package.json",
  // .pnpmfile.cjs reads apps/mobile/package.json during filtered pnpm install.
  "apps/mobile/package.json",
  "apps/web/test/scientCpuThrottle.ts",
  "apps/web/test/scientIme.ts",
  "third-party-licenses.config.json",
  "apps/mobile/modules/t3-composer-editor/LICENSE",
  "scripts/lib/brand-assets.ts",
  "scripts/lib/cached-tests.ts",
  "scripts/lib/cli-assets.ts",
  "scripts/lib/cli-test-files.ts",
  "scripts/lib/cli-bundle-aliases.ts",
  "scripts/lib/cli-executable-imports.ts",
  "scripts/lib/cli-external-packages.ts",
  "scripts/lib/public-config.ts",
  "scripts/lib/resolve-catalog.ts",
  "scripts/lib/tagged-source-version.ts",
  "scripts/lib/third-party-licenses.ts",
  "scripts/package.json",
  "scripts/package-scient-server.ts",
  "scripts/qualify-scient-server.mjs",
  "scripts/qualify-overleaf-packaged.mjs",
  "scripts/stage-file-exchange.ts",
  "scripts/apply-web-brand-assets.ts",
]);

export function needsRemoteServerPackaging(paths, context = null) {
  const packagePaths = [];
  const prefixes = [
    "apps/server/",
    "apps/web/",
    "assets/",
    "third-party-licenses/",
    "native/file-exchange/",
    "native/libghostty-vt/",
    "patches/",
  ];
  for (const path of paths) {
    if (REMOTE_SERVER_INPUTS.has(path)) return true;
    if (path === "pnpm-lock.yaml") {
      if (
        lockfileAffectsImporters({
          baseContent: readGitBlob(context?.base, path, context?.cwd),
          headContent: readGitBlob(context?.head, path, context?.cwd),
          targetImporters: [".", "apps/server", "apps/web", "scripts"],
        })
      )
        return true;
      continue;
    }
    if (path === "package.json") {
      if (
        rootPackageAffectsPackaging(
          context,
          (name) => name === "build" || name.startsWith("build:file-exchange"),
        )
      )
        return true;
      continue;
    }
    if (cannotAffectPackaging(path)) continue;
    if (prefixes.some((prefix) => path.startsWith(prefix))) return true;
    // The scripts workspace supplies packaging tools. Its source inputs are listed above.
    if (!path.startsWith("scripts/")) packagePaths.push(path);
  }
  if (packagePaths.length === 0) return false;
  if (!context) return packagePaths.some((path) => path.startsWith("packages/"));
  return [...new Set([context.base, context.head])].some((rev) => {
    const dirs = remoteServerWorkspaceDirs(rev, context?.cwd);
    return !dirs || packagePaths.some((path) => dirs.some((dir) => path.startsWith(`${dir}/`)));
  });
}

/** Linux assembly/native/probe changes need an AppImage; ordinary renderer edits do not. */
export function needsLinuxPackaging(paths, context = null) {
  const exact = new Set([
    ...SHARED_GATE_SCRIPTS,
    ...SHARED_BUILD_CONFIG,
    ...SHARED_TOOLCHAIN_CONFIG,
    ".github/scripts/linux-packaging-probe.test.mjs",
    ".github/actions/setup-ci-deps/action.yml",
    ".github/workflows/ci.yml",
    ".github/workflows/linux-packaging.yml",
    ".github/workflows/release.yml",
    ".github/scripts/windows-packaging-ci-gate.mjs",
    ".github/scripts/windows-packaging-ci-gate.test.mjs",
    "apps/server/src/config.ts",
    "apps/server/src/overleaf-packaging-probe.ts",
    // Read by the license list generator, which the desktop builder imports.
    "apps/server/src/device/deviceToolVersions.json",
    "t3.json",
  ]);
  const prefixes = [
    ".github/actions/setup-apt-mirrors/",
    "apps/desktop/",
    "native/",
    "patches/",
    "scripts/build-desktop-artifact",
    "scripts/stage-",
    "scripts/lib/",
    "scripts/scient/",
    "scripts/prepare-server-compile-cache.cjs",
    "scripts/native-server-compile-cache.mjs",
    "scripts/publication-after-sign.ts",
    "scripts/linux-after-pack.ts",
    "scripts/linux-glibc.ts",
    "scripts/qualify-linux-",
    "scripts/qualify-packaged-speech.mjs",
    "scripts/qualify-overleaf-packaged.mjs",
    "scripts/apply-web-brand-assets.ts",
    "scripts/update-release-package-versions.ts",
    "apps/server/src/speech/",
    "apps/server/src/speech-packaging-probe.ts",
    "apps/server/src/scient/overleaf/",
    "apps/server/src/scient/workspace/",
    "apps/server/src/workspace/",
    "scripts/measure-linux-",
  ];
  for (const path of paths) {
    if (exact.has(path)) return true;
    if (path === "pnpm-lock.yaml") {
      if (lockfileAffectsRoots(DESKTOP_CLOSURE_ROOTS, context)) return true;
      continue;
    }
    if (path === "package.json") {
      if (
        rootPackageAffectsPackaging(
          context,
          (name) => name.startsWith("build") || name.startsWith("dist:"),
        )
      )
        return true;
      continue;
    }
    if (
      /^(?:apps\/(?:desktop|server|web)|packages\/[^/]+|scripts)\/package\.json$/.test(path) ||
      (prefixes.some((prefix) => path.startsWith(prefix)) && !cannotAffectPackaging(path))
    )
      return true;
  }
  return false;
}

function detectChanges() {
  try {
    const event = JSON.parse(NodeFS.readFileSync(process.env.GITHUB_EVENT_PATH, "utf8"));
    const head = process.env.GITHUB_SHA;
    const base = resolveComparisonBase({ event, head });
    if (![base, head].every((sha) => typeof sha === "string" && /^[a-f0-9]{40,64}$/.test(sha)))
      throw new Error("Missing immutable diff bounds");
    // No rename detection: moving a runtime file out of its directory must
    // include its old path, just like deleting it.
    const paths = NodeChildProcess.execFileSync(
      "git",
      ["diff", "--name-only", "--no-renames", "-z", base, head, "--"],
      { encoding: "utf8", timeout: 30_000, maxBuffer: 16 * 1024 * 1024 },
    )
      .split("\0")
      .filter(Boolean);
    const context = { base, head };
    return {
      changed: needsWindowsPackaging(paths, context),
      tier: event.pull_request || event.merge_group ? windowsPackagingTier(paths, context) : "full",
      remote_server_changed: needsRemoteServerPackaging(paths, context),
      linux_changed: needsLinuxPackaging(paths, context),
    };
  } catch {
    console.warn("Could not establish the changed paths; running desktop packaging qualification.");
    return { changed: true, tier: "full", remote_server_changed: true, linux_changed: true };
  }
}

if (process.argv[1] && import.meta.url === NodeURL.pathToFileURL(process.argv[1]).href) {
  if (process.argv[2] === "detect") {
    const result = detectChanges();
    NodeFS.appendFileSync(
      process.env.GITHUB_OUTPUT,
      `changed=${result.changed}\nremote_server_changed=${result.remote_server_changed}\nlinux_changed=${result.linux_changed}\ntier=${result.tier}\n`,
    );
    console.log("Desktop packaging required:", result);
  } else if (process.argv[2] === "check") {
    const results = {
      workspace: process.env.WORKSPACE_RESULT,
      detection: process.env.WINDOWS_DETECTION_RESULT,
      changed: process.env.WINDOWS_CHANGED,
      native: process.env.WINDOWS_NATIVE_RESULT,
    };
    console.log("Windows packaging gate:", results);
    const remote = {
      ...results,
      changed: process.env.REMOTE_SERVER_CHANGED,
      native: process.env.REMOTE_SERVER_RESULT,
    };
    console.log("Remote server packaging gate:", remote);
    const linux = {
      ...results,
      changed: process.env.LINUX_CHANGED,
      native: process.env.LINUX_NATIVE_RESULT,
    };
    console.log("Linux packaging gate:", linux);
    if (!testGatePasses(results) || !testGatePasses(remote) || !testGatePasses(linux))
      process.exitCode = 1;
  } else throw new Error("Expected detect or check");
}
