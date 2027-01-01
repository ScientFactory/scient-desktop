import "vite-plus/test/config";
// oxlint-disable-next-line effecttsgo/node-builtin-import -- tsdown embeds the server assets and Pi extension as source text.
import * as NodeFS from "node:fs";
// oxlint-disable-next-line effecttsgo/node-builtin-import -- tsdown needs the asset path when it reads this config.
import * as NodePath from "node:path";
import * as NodeURL from "node:url";
import { defineConfig, mergeConfig } from "vite-plus";

import baseConfig from "../../vite.config.ts";
import { loadRepoEnv } from "../../scripts/lib/public-config.ts";
import { resolveTaggedSourceVersion } from "../../scripts/lib/tagged-source-version.ts";
import rootPackageJson from "../../package.json" with { type: "json" };
import packageJson from "./package.json" with { type: "json" };
import { SCIENT_DESKTOP_IDENTITY } from "@t3tools/shared/scientDesktopIdentity";
import { WeightedShardSequencer } from "./src/testUtils/weightedShardSequencer.ts";
import pureUnitFiles from "./src/testUtils/pureUnitFiles.json" with { type: "json" };
import skippedOnLinux from "./src/testUtils/skippedOnLinux.json" with { type: "json" };

// NSIS install time tracks file count, not bytes.
import { cliAssets } from "../../scripts/lib/cli-assets.ts";
// WSL's plain Node cannot read inside asar; external packages must exist on disk.
// Bundle everything except cli-external-packages exemptions to bound installer file count.
import {
  isExternalCliDependency,
  shouldBundleCliDependency,
} from "../../scripts/lib/cli-external-packages.ts";
import { CLI_BUNDLE_ALIASES } from "../../scripts/lib/cli-bundle-aliases.ts";

export { shouldBundleCliDependency };

const sourceDir = NodePath.join(import.meta.dirname, "src");
// Vitest also loads this config. Walking src here makes every cached test task
// depend on unrelated files. Read the embedded assets only when packing the CLI.
const readServerAssets = () =>
  Object.fromEntries(
    NodeFS.globSync("**/*.raw.{html,js,mjs,cjs}", { cwd: sourceDir })
      .sort()
      .map((file) => [
        file.replaceAll("\\", "/"),
        NodeFS.readFileSync(NodePath.join(sourceDir, file), "utf8"),
      ]),
  );

// SCIENT-FORK:START — other workflows run these files by name, where their cases run.
const sharedWhenSkipped =
  // oxlint-disable-next-line t3code/no-global-process-runtime -- Vite config, outside Effect.
  process.platform === "linux" && process.argv.some((arg) => /^--shard(?:=|$)/.test(arg))
    ? skippedOnLinux
    : [];
// SCIENT-FORK:END

const repoEnv = loadRepoEnv();
const serverManifestPath = NodePath.join(import.meta.dirname, "package.json");
// The desktop packager passes APP_VERSION; it can equal the manifest at a commit tagged otherwise.
const buildVersion =
  process.env.APP_VERSION?.trim() ||
  resolveTaggedSourceVersion(NodePath.join(import.meta.dirname, "../.."), packageJson.version);
const cliBuildChannel = buildVersion.includes("-beta.")
  ? "beta"
  : /^[^-+]+-(?:nightly|preview)\./.test(buildVersion)
    ? "nightly"
    : "latest";

// tsdown SEA needs one chunk (sourcemaps count) and Node >=25.7, so package separately.
// "bundle" emits the embedded CLI. "1" builds dist-exe/t3 from the bootstrap.
const packMode = process.env.T3CODE_PACK_EXE;
const packBootstrap = packMode === "1";
const packExecutable = packBootstrap || packMode === "bundle";
const cliAssetDir = process.env.T3CODE_CLI_ASSET_DIR ?? "";
if (packExecutable && !cliAssetDir) throw new Error("Build the executable with build:exe.");
const bundledOfficeEngines = new Set<string>();
const SEA_TARGETS = {
  "darwin-arm64": { platform: "darwin", arch: "arm64" },
  "darwin-x64": { platform: "darwin", arch: "x64" },
  "linux-x64": { platform: "linux", arch: "x64" },
  "win-arm64": { platform: "win", arch: "arm64" },
  "win-x64": { platform: "win", arch: "x64" },
} as const;
const packExecutableTarget = process.env.T3CODE_PACK_EXE_TARGET?.trim();
const cliNodeVersion = rootPackageJson.engines.node;
if (packExecutable && !packExecutableTarget && process.versions.node !== cliNodeVersion) {
  throw new Error(
    `Native CLI executables must be built with Node ${cliNodeVersion}; running ${process.versions.node}.`,
  );
}
if (packExecutableTarget && !Object.hasOwn(SEA_TARGETS, packExecutableTarget)) {
  throw new Error(
    `T3CODE_PACK_EXE_TARGET must be one of ${Object.keys(SEA_TARGETS).join(", ")}, got "${packExecutableTarget}".`,
  );
}
const packExecutableTargets = packExecutableTarget
  ? [
      {
        ...SEA_TARGETS[packExecutableTarget as keyof typeof SEA_TARGETS],
        nodeVersion: cliNodeVersion,
      },
    ]
  : undefined;

// The root config's `projects` route repo-root runs to package configs,
// including this one. Inheriting them would make this config a container.
// Give the root include only to server-isolated: inherited arrays concatenate with
// unit-pure includes and otherwise run every server test in both projects.
const {
  projects: _rootTestProjects,
  include: rootTestInclude,
  ...baseTestConfig
} = baseConfig.test ?? {};
// Workspace cache configuration is invalid on a package config.
const { run: _rootRunConfig, ...basePackageConfig } = baseConfig;

export default mergeConfig(
  { ...basePackageConfig, test: baseTestConfig },
  defineConfig({
    run: {
      tasks: {
        build: {
          command: "node scripts/cli.ts build",
          dependsOn: ["@t3tools/web#build"],
          cache: false,
        },
        // SCIENT-FORK:START — desktop development renders from the Vite dev server, so its
        // server build skips the web production build and its copy (minutes per launch).
        "build:dev": {
          command: "node scripts/cli.ts build --skip-web-client",
          cache: false,
        },
        // SCIENT-FORK:END
        // A local tsbuildinfo is leftover build state, not a typecheck input.
        typecheck: {
          command: "effect-tsgo tsrs --noEmit",
          cache: { input: [{ auto: true }, "!*.tsbuildinfo"] },
        },
      },
    },
    pack: {
      alias: CLI_BUNDLE_ALIASES,
      plugins: [
        {
          // Every server module reads its version from this manifest import.
          name: "t3code:build-version",
          load(id) {
            if (NodePath.resolve(id) !== serverManifestPath) return;
            return {
              code: JSON.stringify({ ...packageJson, version: buildVersion }),
              moduleType: "json",
            };
          },
        },
        {
          // T3 always launches the user's Copilot CLI. The SDK's in-process runtime is unused, and
          // it imports koffi, which a single executable cannot load.
          name: "t3code:copilot-in-process-runtime",
          load: {
            filter: { id: /copilot-sdk[\\/]dist[\\/]ffiRuntimeHost\.js$/ },
            handler: () => ({ code: "export const FfiRuntimeHost = undefined;", moduleType: "js" }),
          },
        },
        {
          // The web client beside the bundle already ships these engines.
          name: "t3code:office-engines",
          transform: {
            filter: { id: /@betteroffice/, code: /_bg\.wasm/ },
            // SCIENT-FORK: `id` finds the engine for a build without the web client.
            handler: (source, id) => ({
              map: null,
              code: source.replaceAll(
                /new URL\("(\.\/generated\/(?:edit\/)?((?:docx_edit|pptx_wasm|xlsx_wasm)_bg)\.wasm)",import\.meta\.url\)/g,
                (_, file: string, engine: string) => {
                  bundledOfficeEngines.add(engine);
                  // SCIENT-FORK:START — a development build has no web client, so it reads the
                  // engine from its package.
                  if (process.env.SCIENT_SKIP_WEB_CLIENT === "1") {
                    const engineUrl = new URL(file, NodeURL.pathToFileURL(id));
                    return `new URL(${JSON.stringify(engineUrl.href)})`;
                  }
                  // SCIENT-FORK:END
                  const assets = 'new URL("./client/assets/",import.meta.url)';
                  return `new URL(process.getBuiltinModule("node:fs").readdirSync(${assets}).find((name)=>name.startsWith("${engine}-")),${assets})`;
                },
              ),
            }),
          },
          buildEnd() {
            // SCIENT-FORK: the service launcher is packed on its own and reads no Office file.
            if (![...this.getModuleIds()].some((id) => id.endsWith("officeText.ts"))) return;
            if (!packBootstrap && bundledOfficeEngines.size !== 3)
              this.error("BetterOffice changed how it locates its engines.");
          },
        },
      ],
      // SEA embeds one entry; expose the workers as hidden subcommands.
      // Desktop precompiles server.mjs. Shared chunks can also be named server-<hash>.mjs.
      entry: packBootstrap
        ? ["src/bin.ts"]
        : packExecutable
          ? ["src/binMain.ts"]
          : [
              "src/bin.ts",
              "src/server.ts",
              // SCIENT-FORK:START — execute the real bundled engine from installed qualification.
              "src/overleaf-packaging-probe.ts",
              "src/speech-packaging-probe.ts",
              // A new process reads Messages and Mail each time, so a Full Disk Access grant
              // works without a restart.
              "src/sign-in-codes-worker.ts",
              // SCIENT-FORK:END
              "src/analytics-worker.ts",
              "src/claude-history-worker.ts",
              "src/pdf-validation-worker.ts",
              "src/tool-discovery-worker.ts",
              "src/pdf.worker.ts",
            ],
      outDir: packBootstrap ? "dist-exe" : packExecutable ? cliAssetDir : "dist",
      sourcemap: !packExecutable,
      // V8 keeps every loaded module's source resident.
      minify: true,
      clean: true,
      outputOptions: {
        // One non-ASCII character makes V8 store a chunk's whole source as UTF-16.
        charset: "ascii",
        keepNames: true,
        // The SEA main can only resolve built-ins; bin.ts serves the CLI's chunks from SEA assets.
        ...(packBootstrap ? { codeSplitting: false } : {}),
      },
      ...(packBootstrap
        ? {
            exe: {
              fileName: SCIENT_DESKTOP_IDENTITY.cliCommandName,
              outDir: "dist-exe",
              ...(packExecutableTargets ? { targets: packExecutableTargets } : {}),
              // Node SEA useCodeCache breaks import(), which the server needs.
              seaConfig: {
                useCodeCache: false,
                // The bootstrap loads the embedded CLI with require(esm).
                execArgv: ["--require-module"],
                assets: cliAssets(cliAssetDir),
              },
            },
          }
        : {}),
      deps: {
        // alwaysBundle=false has no opinion; neverBundle must retain transitive native acceleration.
        alwaysBundle: shouldBundleCliDependency,
        neverBundle: (id: string) =>
          (packBootstrap && id === "./binMain.ts") || isExternalCliDependency(id),
        onlyBundle: false,
      },
      banner: {
        js: "#!/usr/bin/env node\n",
      },
      define: {
        get __T3CODE_SERVER_ASSETS__() {
          return JSON.stringify(readServerAssets());
        },
        get __T3CODE_PI_MCP_EXTENSION__() {
          return JSON.stringify(
            NodeFS.readFileSync(
              new URL("../../packages/provider-pi/src/server/mcpExtension.ts", import.meta.url),
              "utf8",
            ),
          );
        },
        __T3CODE_BUILD_CHANNEL__: JSON.stringify(cliBuildChannel),
        __T3CODE_BUILD_RELAY_URL__: JSON.stringify(
          SCIENT_DESKTOP_IDENTITY.cloudEnabled ? (repoEnv.T3CODE_RELAY_URL?.trim() ?? "") : "",
        ),
        __T3CODE_BUILD_CLERK_PUBLISHABLE_KEY__: JSON.stringify(
          SCIENT_DESKTOP_IDENTITY.cloudEnabled
            ? (repoEnv.T3CODE_CLERK_PUBLISHABLE_KEY?.trim() ?? "")
            : "",
        ),
        __T3CODE_BUILD_CLERK_CLI_OAUTH_CLIENT_ID__: JSON.stringify(
          SCIENT_DESKTOP_IDENTITY.cloudEnabled
            ? (repoEnv.T3CODE_CLERK_CLI_OAUTH_CLIENT_ID?.trim() ?? "")
            : "",
        ),
        __T3CODE_BUILD_RELAY_CLIENT_OTLP_TRACES_URL__: JSON.stringify(
          SCIENT_DESKTOP_IDENTITY.outboundTelemetryEnabled
            ? (repoEnv.T3CODE_RELAY_CLIENT_OTLP_TRACES_URL?.trim() ?? "")
            : "",
        ),
        __T3CODE_BUILD_RELAY_CLIENT_OTLP_TRACES_DATASET__: JSON.stringify(
          SCIENT_DESKTOP_IDENTITY.outboundTelemetryEnabled
            ? (repoEnv.T3CODE_RELAY_CLIENT_OTLP_TRACES_DATASET?.trim() ?? "")
            : "",
        ),
        __T3CODE_BUILD_RELAY_CLIENT_OTLP_TRACES_TOKEN__: JSON.stringify(
          SCIENT_DESKTOP_IDENTITY.outboundTelemetryEnabled
            ? (repoEnv.T3CODE_RELAY_CLIENT_OTLP_TRACES_TOKEN?.trim() ?? "")
            : "",
        ),
      },
    },
    test: {
      // Parallel sqlite/git/worktree/orchestration tests introduce load-sensitive flakes.
      fileParallelism: false,
      // SCIENT-FORK:START — Vitest requires a separate group for the server's serial worker limit
      // in mixed runs. Keep both server projects together for parallel CI shards.
      sequence: { sequencer: WeightedShardSequencer, groupOrder: 1 },
      // SCIENT-FORK:END
      projects: [
        {
          extends: true,
          test: {
            name: "server-isolated",
            include: rootTestInclude ?? ["**/*.{test,spec,story}.?(c|m)[jt]s?(x)"],
            exclude: [...pureUnitFiles, ...sharedWhenSkipped],
          },
        },
        // SCIENT-FORK:START — see skippedOnLinux.setup.ts.
        ...(sharedWhenSkipped.length > 0
          ? [
              {
                extends: true as const,
                test: {
                  name: "skipped-on-linux",
                  include: sharedWhenSkipped,
                  isolate: false,
                  setupFiles: [
                    "./src/testUtils/sharedProcess.setup.ts",
                    "./src/testUtils/skippedOnLinux.setup.ts",
                  ],
                },
              },
            ]
          : []),
        // SCIENT-FORK:END
        {
          extends: true,
          test: {
            name: "unit-pure",
            include: pureUnitFiles,
            isolate: false,
            // SCIENT-FORK:START — neither which file loads first nor what one leaves may matter here.
            setupFiles: [
              "./src/testUtils/sharedProcess.setup.ts",
              "../../packages/shared/src/testing/leavesNothingBehind.ts",
            ],
            // SCIENT-FORK:END
            benchmark: { exclude: ["**/*"] },
          },
        },
      ],
      // SCIENT-FORK:START — real measurements run in the maintained benchmark lane.
      benchmark: { include: ["src/**/*.bench.ts"] },
      globalSetup: "./src/testUtils/databaseImage.globalSetup.ts",
      // SCIENT-FORK:END
      setupFiles: [
        // SCIENT-FORK: databases start from one migrated once for the run.
        "./src/testUtils/databaseImage.setup.ts",
        "./src/testUtils/gitConfig.setup.ts",
        // SCIENT-FORK:START — deduplicate repeated gitConfig.setup.ts env appends in isolate:false workers.
        "./src/testUtils/gitConfig.scient.setup.ts",
        // SCIENT-FORK:END
        "./src/testUtils/managedServiceEnv.setup.ts",
        // SCIENT-FORK:START — Git cannot reach the source checkout from a test.
        "./src/testUtils/checkoutIsolation.setup.ts",
        // SCIENT-FORK:END
        // SCIENT-FORK:START — Scient Accounts: an unhandled rejection fails the test (round 6s).
        "./src/testUtils/unhandledRejection.scient.setup.ts",
        // SCIENT-FORK:END
      ],
      hookTimeout: 120_000,
      testTimeout: 120_000,
    },
  }),
);
