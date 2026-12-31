// Unknown paths run every job; recognized packages pull in their dependents.
// scripts/check-changed.ts shares these decisions so local checks match CI.
const fs = require("node:fs");
const path = require("node:path");

const root = path.resolve(__dirname, "../..");

// Inert for package ownership and release smoke. Tests still run for these paths.
const INERT = [
  /^docs\//,
  /^\.(agents|cursor|vscode|devcontainer|macroscope|repos)\//,
  /^[^/]+\.md$/,
  /^LICENSE$/,
];

// Shared test setup and vendored mobile dependencies affect every package.
const RUNS_EVERYTHING = [
  /^packages\/shared\/src\/(HostProcess|testing\/(longTempDir|providerEnv|gitEnv|gitRepositoryEnv))\.ts$/,
  /^apps\/mobile\/deps\//,
];

// Includes cross-package reads absent from package.json dependencies.
const EXTRA_OWNERS = [
  // Vite configs and tsconfigs of these apps import scripts/lib directly.
  [/^scripts\/lib\//, ["@t3tools/desktop", "@t3tools/mobile", "@t3tools/web", "t3"]],
  // scripts/build-desktop-artifact.ts reads the GNOME extension manifest.
  [/^apps\/desktop\/gnome-extension\//, ["@t3tools/scripts"]],
  [/^native\/browser-secret\//, ["@t3tools/desktop"]],
  [/^native\/kde-snap-shot\//, ["@t3tools/desktop"]],
  [/^native\/mac-modifier-pair\//, ["@t3tools/desktop"]],
  [/^native\/libghostty-vt\//, ["@t3tools/web", "@t3tools/mobile-nitro"]],
  // apps/server/src/cloud/ConnectReachability.test.ts checks the guide's headings.
  [/^docs\/user\/t3-connect-troubleshooting\.md$/, ["t3"]],
  // SCIENT-FORK:START — undeclared cross-package and doc-reader test edges for local tooling.
  [/^docs\/user\/scient-connect-troubleshooting\.md$/, ["t3"]],
  [/^docs\/internals\/t3-connect-troubleshooting\.md$/, ["t3"]],
  [/^docs\/fixtures\/scient-chat-plotly\.md$/, ["@t3tools/web"]],
  [/^apps\/desktop\/src\/scient\/documentExport\//, ["@t3tools/web"]],
  [/^apps\/server\/src\/scient\/markdown\/http\.ts$/, ["@t3tools/web"]],
  [/^apps\/web\/src\/session-logic\.ts$/, ["t3"]],
  [/^apps\/web\/public\/\.well-known\//, ["@t3tools/mobile"]],
  [/^apps\/web\/src\/assets\//, ["@t3tools/mobile"]],
  [/^packages\/client-runtime\/src\/state\//, ["t3"]],
  // SCIENT-FORK:END
  // apps/mobile-nitro imports/bundles/symlinks shared catalogs, assets, browser streams, and native sources from apps/mobile.
  [/^apps\/mobile\/gt\.config\.json$/, ["@t3tools/mobile-nitro"]],
  [/^apps\/mobile\/src\/i18n\/translations\//, ["@t3tools/mobile-nitro"]],
  [/^apps\/mobile\/assets\//, ["@t3tools/mobile-nitro"]],
  [
    /^apps\/mobile\/src\/features\/(browser\/preview-stream|devices\/device-stream)\.browser\.ts$/,
    ["@t3tools/mobile-nitro"],
  ],
  [/^apps\/mobile\/modules\/(t3-highlights|t3-terminal)\//, ["@t3tools/mobile-nitro"]],
  [
    /^apps\/mobile\/modules\/t3-preview-tunnel\/ios\/T3SocksListener\.swift$/,
    ["@t3tools/mobile-nitro"],
  ],
  [
    /^apps\/mobile\/modules\/t3-native-controls\/android\/src\/main\/java\/com\/t3tools\/media\//,
    ["@t3tools/mobile-nitro"],
  ],
];
// SCIENT-FORK:START — test-only reverse-seam consumers included in `affected` for local testing
// without expanding hosted `release_smoke` ownership.
const TEST_ONLY_EXTRA_OWNERS = [
  [/^apps\/web\/src\/lib\/diffRendering\.ts$/, ["@t3tools/shared"]],
  [/^apps\/desktop\/src\/ipc\/DesktopIpcHandlers\.ts$/, ["@t3tools/web"]],
  [/^apps\/desktop\/src\/i18n\/translations\/he\.json$/, ["@t3tools/web"]],
  [/^packages\/client-runtime\/src\/work-log\/threadFeed\.ts$/, ["t3"]],
];
// SCIENT-FORK:END
const RUST = /^native\/(resource-monitor|kde-snap-shot|hyprland-snap-shot)\//;
// SCIENT-FORK:START — Rust inputs outside the crates do not change release-smoke ownership.
const RUST_INPUT =
  /(?:^|\/)(?:[^/]+\.rs|Cargo\.(?:toml|lock)|rust-toolchain(?:\.toml)?)$|(?:^|\/)\.cargo\//;
// SCIENT-FORK:END

// These tests read other packages without declaring dependencies.
const TEST_ONLY_DEPS = {
  // Evals import the server's source to test its real model-facing text, and each client's search
  // order to test where results land.
  "@t3tools/evals": [
    "t3",
    "@t3tools/client-runtime",
    "@t3tools/mobile",
    "@t3tools/mobile-nitro",
    "@t3tools/web",
  ],
  "@t3tools/provider-pi": ["@t3tools/client-runtime"],
  "@t3tools/scripts": [
    "@t3tools/desktop",
    "@t3tools/mobile",
    "@t3tools/web",
    "t3",
    "@t3tools/provider-cursor",
  ],
};
// The server bundles the web build without importing it.
const BUILD_ONLY_DEPS = { t3: ["@t3tools/web"] };

const MOBILE_NATIVE =
  /^apps\/mobile\/.*\.(swift|kt|kts)$|^apps\/mobile\/(\.swiftlint\.yml|detekt\.yml|\.editorconfig|Brewfile)$|^scripts\/mobile-native-static-check\.ts$|^scripts\/package\.json$|^package\.json$|^pnpm-workspace\.yaml$|^pnpm-lock\.yaml$|^\.pnpmfile\.cjs$|^\.github\/workflows\/ci\.yml$|^\.github\/scripts\/ci-changes\.cjs$|^\.github\/actions\/ci-changes\//s;

// The vendored terminal library, and what builds it or checks it.
const GHOSTTY =
  /^native\/libghostty-vt\/|^packages\/terminal-ghostty\/src\/vendor\/|^apps\/mobile\/modules\/t3-terminal\/(Vendor|scripts|android\/src\/main\/jniLibs)\/|^apps\/web\/scripts\/(build-libghostty-wasm\.sh|ghostty-write-pty\.zig)$|^\.github\/scripts\/ghostty-binaries\.sh$/;
// SCIENT-FORK:START — these run everything else, but the Ghostty job checks none of them out: it
// builds from pinned sources with its own Zig and NDK.
const NOT_GHOSTTY = [
  /^((?:[^/]+\/[^/]+\/)?package\.json|pnpm-lock\.yaml|scient-[a-z-]+-seams\.json|third-party-licenses\.config\.json|\.github\/scripts\/ci-changes\.[^/]+)$/,
  /^native\/(mac-update-helper|windows-launcher)\//,
  /^\.github\/workflows\/(desktop-update-qualification|release|windows-packaging)\.yml$/,
];
// SCIENT-FORK:END

// Packages whose `test` task lives in vite.config.ts (for Vite+ caching) rather than package.json scripts.
const VITE_TASK_TEST_PACKAGES = new Set([
  "@t3tools/client-runtime",
  "@t3tools/contracts",
  "@t3tools/desktop",
  "@t3tools/evals",
  "@t3tools/issue-tracker-jira",
  "@t3tools/issue-tracker-linear",
  "@t3tools/marketing",
  "@t3tools/mobile",
  "@t3tools/mobile-nitro",
  "@t3tools/oxlint-plugin-t3code",
  "@t3tools/provider-acp",
  "@t3tools/provider-acp-registry",
  "@t3tools/provider-copilot",
  "@t3tools/provider-core",
  "@t3tools/provider-cursor",
  "@t3tools/provider-fx",
  "@t3tools/provider-kiro",
  "@t3tools/provider-muse",
  "@t3tools/provider-opencode",
  "@t3tools/provider-pi",
  "@t3tools/provider-testing",
  "@t3tools/secret-provider-core",
  "@t3tools/secret-provider-onepassword",
  "@t3tools/shared",
  "@t3tools/source-control-azure-devops",
  "@t3tools/source-control-bitbucket",
  "@t3tools/source-control-bitbucket-data-center",
  "@t3tools/source-control-core",
  "@t3tools/source-control-cursor-origin",
  "@t3tools/source-control-forgejo",
  "@t3tools/source-control-gitcafe",
  "@t3tools/source-control-github",
  "@t3tools/source-control-gitlab",
  "@t3tools/source-control-tanstack-source",
  "@t3tools/ssh",
  "@t3tools/status",
  "@t3tools/tailscale",
  "@t3tools/task-cache",
  "effect-acp",
  "@t3tools/web",
  "effect-codex-app-server",
  "t3code-relay",
]);

function readWorkspace() {
  const patterns = [];
  let inPackages = false;
  for (const line of fs.readFileSync(path.join(root, "pnpm-workspace.yaml"), "utf8").split("\n")) {
    if (/^\S/.test(line)) inPackages = line.startsWith("packages:");
    const entry = inPackages && line.match(/^\s+-\s+["']?([^"'\s]+)/);
    if (entry) patterns.push(entry[1]);
  }

  const dirs = patterns.flatMap((pattern) => {
    if (!pattern.endsWith("/*")) return [pattern];
    const parent = pattern.slice(0, -2);
    return fs.readdirSync(path.join(root, parent)).map((name) => `${parent}/${name}`);
  });

  const packages = [];
  for (const dir of dirs) {
    const manifestPath = path.join(root, dir, "package.json");
    if (!fs.existsSync(manifestPath)) continue;
    const manifest = JSON.parse(fs.readFileSync(manifestPath, "utf8"));
    const deps = {
      ...manifest.dependencies,
      ...manifest.devDependencies,
      ...manifest.peerDependencies,
      // SCIENT-FORK: optional workspace links participate in workspace closure.
      ...manifest.optionalDependencies,
    };
    packages.push({
      name: manifest.name,
      dir,
      hasTest: Boolean(manifest.scripts?.test) || VITE_TASK_TEST_PACKAGES.has(manifest.name),
      deps: Object.keys(deps).filter(
        (dep) =>
          String(deps[dep]).startsWith("workspace:") &&
          !BUILD_ONLY_DEPS[manifest.name]?.includes(dep),
      ),
    });
  }
  return packages;
}

// [] means inert; null means unknown and requires every job.
function ownersOf(file, roots) {
  const extra = EXTRA_OWNERS.flatMap(([pattern, names]) => (pattern.test(file) ? names : []));
  if (INERT.some((pattern) => pattern.test(file))) return extra;
  // A manifest can change dependencies or versions other packages read.
  if (path.posix.basename(file) === "package.json") return null;
  if (RUNS_EVERYTHING.some((pattern) => pattern.test(file))) return null;
  // scripts/build-desktop-artifact.test.ts reads the crates' sources.
  if (RUST.test(file)) return ["@t3tools/scripts", ...extra];

  let end = file.lastIndexOf("/");
  while (end > 0) {
    const owner = roots.get(file.slice(0, end));
    if (owner) return [owner.name, ...extra];
    end = file.lastIndexOf("/", end - 1);
  }
  return extra.length > 0 ? extra : null;
}

// SCIENT-FORK:START — narrow root package.json and pnpm-lock.yaml for mobile_native when diff bounds are readable.
function packageJsonAffectsMobileNative(context) {
  if (!context?.base || !context?.head) return true;
  try {
    const { readGitBlob, rootPackageJsonAffects } = require("./lockfile-impact.mjs");
    const baseContent = readGitBlob(context.base, "package.json", context.cwd);
    const headContent = readGitBlob(context.head, "package.json", context.cwd);
    return rootPackageJsonAffects({
      baseContent,
      headContent,
      relevantScripts: (name) => name === "lint:mobile",
    });
  } catch {
    return true;
  }
}

function lockfileAffectsMobileNative(packages, context) {
  if (!context?.base || !context?.head) return true;
  try {
    const {
      lockfileAffectsImporters,
      readGitBlob,
      workspaceClosureDirs,
    } = require("./lockfile-impact.mjs");
    const targetImporters = workspaceClosureDirs(["@t3tools/scripts"], packages);
    if (!targetImporters) return true;
    const baseContent = readGitBlob(context.base, "pnpm-lock.yaml", context.cwd);
    const headContent = readGitBlob(context.head, "pnpm-lock.yaml", context.cwd);
    return lockfileAffectsImporters({ baseContent, headContent, targetImporters });
  } catch {
    return true;
  }
}

function needsMobileNative(files, packages, full, context) {
  if (full || files === null) return true;
  return files.some((file) => {
    if (!MOBILE_NATIVE.test(file)) return false;
    if (file === "package.json") return packageJsonAffectsMobileNative(context);
    if (file === "pnpm-lock.yaml") return lockfileAffectsMobileNative(packages, context);
    return true;
  });
}
// SCIENT-FORK:END

function decide(files, packages, full, context = null) {
  const all = new Set(packages.map((pkg) => pkg.name));
  const roots = new Map(packages.map((pkg) => [pkg.dir, pkg]));
  let affected = new Set();
  let everything = full || files === null;
  let rust = false;

  for (const file of files ?? []) {
    if (RUST.test(file) || RUST_INPUT.test(file)) rust = true;
    const owners = ownersOf(file, roots);
    if (owners === null) {
      everything = true;
      console.error(`Runs everything: ${file}`);
    } else {
      for (const owner of owners) affected.add(owner);
    }
  }

  // Release smoke reads scripts/ itself, not what the scripts tests read.
  let scriptsChanged = everything;
  if (everything) {
    affected = all;
  } else {
    let grew = true;
    while (grew) {
      grew = false;
      for (const pkg of packages) {
        if (!affected.has(pkg.name) && pkg.deps.some((dep) => affected.has(dep))) {
          affected.add(pkg.name);
          grew = true;
        }
      }
    }
    scriptsChanged = affected.has("@t3tools/scripts");
    for (const [name, deps] of Object.entries(TEST_ONLY_DEPS)) {
      if (deps.some((dep) => affected.has(dep))) affected.add(name);
    }
    // SCIENT-FORK:START — add test-only reverse-seam consumers without affecting release_smoke.
    for (const file of files ?? []) {
      for (const [pattern, names] of TEST_ONLY_EXTRA_OWNERS) {
        if (pattern.test(file)) {
          for (const name of names) affected.add(name);
        }
      }
    }
    // SCIENT-FORK:END
  }

  return {
    affected: [...affected].sort(),
    outputs: {
      // SCIENT-FORK:START — test inputs extend beyond the package/import graph.
      // Keep upstream outputs for local tooling, but never select a subset in CI.
      typecheck: true,
      build: true,
      test: true,
      test_packages: "",
      test_web: true,
      test_server: true,
      // SCIENT-FORK:END
      rust: everything || rust,
      release_smoke: scriptsChanged,
      // SCIENT-FORK:START — files known not to be inputs of the Ghostty build do not start it.
      ghostty:
        full ||
        files === null ||
        files.some(
          (file) =>
            GHOSTTY.test(file) ||
            (ownersOf(file, roots) === null && !NOT_GHOSTTY.some((pattern) => pattern.test(file))),
        ),
      // SCIENT-FORK:END
      // SCIENT-FORK:START — main is the full backstop, including native static analysis.
      mobile_native: needsMobileNative(files, packages, full, context),
      // SCIENT-FORK:END
    },
  };
}

function main() {
  const args = process.argv.slice(2);
  const pathsIndex = args.indexOf("--paths");
  // NUL-separated (`git diff -z`): newline-separated output quotes unusual paths.
  // SCIENT-FORK:START — hosted detection preserves diff bounds.
  const baseIndex = args.indexOf("--base");
  const headIndex = args.indexOf("--head");
  const context =
    baseIndex !== -1 && headIndex !== -1
      ? { base: args[baseIndex + 1], head: args[headIndex + 1] }
      : null;
  // SCIENT-FORK:END
  const files =
    pathsIndex === -1
      ? null
      : fs
          .readFileSync(args[pathsIndex + 1], "utf8")
          .split("\0")
          .filter(Boolean);
  const { affected, outputs } = decide(files, readWorkspace(), args.includes("--full"), context);

  console.error(`Affected packages: ${affected.join(", ") || "none"}`);
  for (const [key, value] of Object.entries(outputs)) console.log(`${key}=${value}`);
}

module.exports = { readWorkspace, decide };

if (require.main === module) main();
