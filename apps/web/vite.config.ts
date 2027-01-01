import * as NodeURL from "node:url";
import * as NodeZlib from "node:zlib";

import react from "@vitejs/plugin-react";
import { tanstackRouter } from "@tanstack/router-plugin/vite";
import compression from "compression";
import { defineProject, type TestProjectInlineConfiguration } from "vite-plus/test/config";
import "vite-plus/test/config";
import { defineConfig, type Connect, type Plugin } from "vite-plus";
import * as Hash from "effect/Hash";
import pkg from "./package.json" with { type: "json" };
import pdfjsPkg from "pdfjs-dist/package.json" with { type: "json" };

import { DEV_PROXIED_PATH_PREFIXES } from "@t3tools/shared/devProxy";
import { SCIENT_DESKTOP_IDENTITY } from "@t3tools/shared/scientDesktopIdentity";

import { cliTestFiles } from "../../scripts/lib/cli-test-files";
import { loadRepoEnv } from "../../scripts/lib/public-config";
import { scientOcrAssets } from "./scripts/scientOcrAssets";
import { scientPdfAssets } from "./scripts/scientPdfAssets";
import { resolveTaggedSourceVersion } from "../../scripts/lib/tagged-source-version";
import { testWorkerLimit } from "../../packages/shared/src/testing/workerLimit";
import { thirdPartyLicensesPlugin } from "../../scripts/lib/third-party-licenses";
import { desktopFrontendPlugin } from "./vite/desktopFrontend";
import { tailwindPlugins } from "./vite/tailwind";
import { warmBundledDevPlugin } from "./vite/warmBundledDev";
import { formatAppDisplayName, resolveWebAppStageLabel } from "./src/branding.logic";
// SCIENT-FORK:START — balance CI's fixed three web shards using recorded file durations.
import pureUnitFiles from "./src/testUtils/pureUnitFiles.json" with { type: "json" };
import { WeightedShardSequencer } from "./src/testUtils/weightedShardSequencer";
// SCIENT-FORK:END
// SCIENT-FORK:START — opt-in CI attribution of browser page and socket loss.
import { browserProvider } from "./src/testUtils/browserLifecycleDiagnostics";
// SCIENT-FORK:END
// SCIENT-FORK:START — opt-in CI-like CPU throttle for local browser runs.
import { applyCpuThrottle } from "./test/scientCpuThrottle";
import { composeText } from "./test/scientIme";
// SCIENT-FORK:END

const repoEnv = loadRepoEnv();
Object.assign(process.env, repoEnv);

// Signal single-origin dev explicitly; loadRepoEnv can restore deleted URL keys from .env.
const isSingleOriginDev = process.env.T3CODE_SINGLE_ORIGIN_DEV === "1";

const port = Number(process.env.PORT ?? 5733);
// The dev runner names the address its announced URL uses; a HOST from .env must not move the
// bind elsewhere, where another account could serve that URL.
const runnerHost = process.env.T3CODE_DEV_WEB_HOST?.trim();
const inheritedHost = process.env.HOST?.trim();
// Desktop dev pins HMR with HOST equal to the runner's host; any other HOST is ignored then.
const explicitHost = runnerHost && inheritedHost !== runnerHost ? undefined : inheritedHost;
// Numeric, so the dev server and the URL the runner announces name the same socket.
const host = runnerHost || explicitHost || "127.0.0.1";
const configuredWsUrl = isSingleOriginDev ? undefined : process.env.VITE_WS_URL?.trim();
const configuredHttpUrl = isSingleOriginDev ? undefined : process.env.VITE_HTTP_URL?.trim();
const configuredRelayUrl = SCIENT_DESKTOP_IDENTITY.cloudEnabled
  ? repoEnv.VITE_T3CODE_RELAY_URL?.trim() || ""
  : "";
const configuredClerkPublishableKey = SCIENT_DESKTOP_IDENTITY.cloudEnabled
  ? repoEnv.VITE_CLERK_PUBLISHABLE_KEY?.trim() || ""
  : "";
const configuredClerkJwtTemplate = SCIENT_DESKTOP_IDENTITY.cloudEnabled
  ? repoEnv.VITE_CLERK_JWT_TEMPLATE?.trim() || ""
  : "";
const configuredClerkCliOAuthClientId = SCIENT_DESKTOP_IDENTITY.cloudEnabled
  ? repoEnv.VITE_CLERK_CLI_OAUTH_CLIENT_ID?.trim() || ""
  : "";
const configuredRelayTracingUrl = SCIENT_DESKTOP_IDENTITY.outboundTelemetryEnabled
  ? repoEnv.VITE_RELAY_OTLP_TRACES_URL?.trim() || ""
  : "";
const configuredRelayTracingDataset = SCIENT_DESKTOP_IDENTITY.outboundTelemetryEnabled
  ? repoEnv.VITE_RELAY_OTLP_TRACES_DATASET?.trim() || ""
  : "";
const configuredRelayTracingToken = SCIENT_DESKTOP_IDENTITY.outboundTelemetryEnabled
  ? repoEnv.VITE_RELAY_OTLP_TRACES_TOKEN?.trim() || ""
  : "";
const configuredHostedAppChannel = process.env.VITE_HOSTED_APP_CHANNEL?.trim() || "";
const configuredReleaseChannel =
  process.env.T3CODE_BUILT_DEV === "1" ? "dev" : process.env.VITE_RELEASE_CHANNEL?.trim() || "";
const configuredDesktopUpdateRepository =
  process.env.T3CODE_DESKTOP_UPDATE_REPOSITORY?.trim() ||
  process.env.GITHUB_REPOSITORY?.trim() ||
  "";
const configuredHostedAppUrl = (() => {
  const explicitHostedAppUrl = process.env.VITE_HOSTED_APP_URL?.trim();
  if (explicitHostedAppUrl) {
    return explicitHostedAppUrl;
  }
  if (process.env.VERCEL_ENV === "production" && process.env.VERCEL_PROJECT_PRODUCTION_URL) {
    return `https://${process.env.VERCEL_PROJECT_PRODUCTION_URL}`;
  }
  if (process.env.VERCEL_URL) {
    return `https://${process.env.VERCEL_URL}`;
  }
  return undefined;
})();
const sourcemapEnv = process.env.T3CODE_WEB_SOURCEMAP?.trim().toLowerCase();

// `vp run dev --share --built` rebuilds on every change. The license manifest
// is about 2 s of each build, and nothing in that mode reads it.
const builtDev = process.env.T3CODE_BUILT_DEV === "1";

const bundledDevEnv = process.env.T3CODE_BUNDLED_DEV?.trim().toLowerCase();
const bundledDev = bundledDevEnv === "1" || bundledDevEnv === "true";

// Bundled dev and `build --watch` pass Rolldown `exclude` but not Vite's default `ignored`, so
// they watch node_modules. Those files are pnpm-store hardlinks shared by every worktree, so each
// `vp i` or worktree removal elsewhere rebuilds every long-running server and leaks native memory.
const rolldownWatchExclude = [/[\\/]node_modules[\\/]/];

const buildSourcemap: boolean | "hidden" =
  sourcemapEnv === "0" || sourcemapEnv === "false"
    ? false
    : sourcemapEnv === "hidden"
      ? "hidden"
      : true;

const unitTestProject = {
  extends: true,
  resolve: { alias: [{ find: /^gt-react$/, replacement: "gt-react/testing" }] },
  test: {
    name: "unit",
    include: ["src/**/*.test.{ts,tsx}"],
    exclude: ["src/**/*.browser.test.{ts,tsx}"],
    // SCIENT-FORK:START — native DOM benchmarks belong to the browser project.
    benchmark: {
      include: ["src/**/*.bench.{ts,tsx}"],
      exclude: ["src/**/*.browser.bench.{ts,tsx}"],
    },
    // SCIENT-FORK:END
    hookTimeout: 15_000,
    testTimeout: 15_000,
    setupFiles: [
      "./test/i18n.ts",
      "../../packages/shared/src/testing/longTempDir.ts",
      "../../packages/shared/src/testing/providerEnv.ts",
      "../../packages/shared/src/testing/gitEnv.ts",
    ],
  },
} satisfies TestProjectInlineConfiguration;

// SCIENT-FORK:START — short unit files that leave nothing behind share a process, because loading
// their modules takes far longer than their tests. .github/scripts/shared-test-files.mjs has the rule.
const isolatedUnitTestProject = {
  ...unitTestProject,
  test: { ...unitTestProject.test, exclude: [...unitTestProject.test.exclude, ...pureUnitFiles] },
} satisfies TestProjectInlineConfiguration;
const sharedUnitTestProject = {
  ...unitTestProject,
  test: {
    ...unitTestProject.test,
    name: "unit-pure",
    include: pureUnitFiles,
    isolate: false,
    setupFiles: [
      ...unitTestProject.test.setupFiles,
      "../../packages/shared/src/testing/leavesNothingBehind.ts",
    ],
    benchmark: { exclude: ["**/*"] },
  },
} satisfies TestProjectInlineConfiguration;
// SCIENT-FORK:END

// Starting the browser project costs several seconds; skip whichever project
// a run of named test files does not need.
const namedTestFiles = await cliTestFiles();
const namesBrowserTest = namedTestFiles?.some((file) => /\.browser\.test\.tsx?$/.test(file));
const namesUnitTest = namedTestFiles?.some((file) => !/\.browser\.test\.tsx?$/.test(file));

// Hash checkout paths to ports 20000-23999; Vitest's fixed port collides under inherited strictPort.
// Stay below ephemeral ranges: Windows reserves Hyper-V/WSL blocks there and EACCES is not skipped.
const browserTestApiPort = 20_000 + ((Hash.string(import.meta.dirname) >>> 0) % 4_000);

// Requests under this path never answer, so a test can hold a download open without CDP Fetch
// interception (Fetch.enable can reply before the test frame's requests pass through it).
function pendingResponsePlugin(): Plugin {
  return {
    name: "t3code:test-pending-response",
    configureServer(server) {
      server.middlewares.use("/__test-pending/", () => {});
    },
  };
}

const browserTestProject = {
  extends: true,
  // SCIENT-FORK:START — browser benchmarks cannot read the CI runner's environment.
  define: {
    "process.env.SCIENT_MARKDOWN_PERF_STRICT": JSON.stringify(
      process.env.SCIENT_MARKDOWN_PERF_STRICT === "1" ? "1" : "0",
    ),
  },
  // SCIENT-FORK:END
  plugins: [pendingResponsePlugin()],
  // Pre-bundle lazy browser and worker dependencies to avoid mid-run reloads.
  optimizeDeps: {
    include: [
      "vite-plus/test/browser",
      "@base-ui/react/autocomplete",
      "@effect/vitest",
      "@pierre/diffs/ssr",
      "effect/testing",
      "saxes",
      "@noble/ciphers/aes.js",
      "@noble/hashes/hmac.js",
      "@noble/hashes/legacy.js",
      "@noble/hashes/pbkdf2.js",
      "@noble/hashes/sha2.js",
      "@noble/hashes/utils.js",
      "@betteroffice/docx/editor",
      "@betteroffice/docx/layout",
      "@betteroffice/docx/layout/render",
      "@betteroffice/docx/yrs",
      "@betteroffice/fonts",
      "@betteroffice/pptx",
      "@betteroffice/xlsx",
      "@betteroffice/xlsx/headless",
      "fast-xml-parser",
      "parse5",
      "entities",
      "dompurify",
      "jszip",
      "pdfjs-dist",
      "sql.js",
      "tiff",
      // SCIENT-FORK:START — Scient's lazy previews and Visual recovery codec.
      "plotly.js-strict-dist-min",
      "mathjax/es5/tex-svg.js",
      "geotiff",
      "fflate",
      // SCIENT-FORK:END
    ],
  },
  test: {
    name: "browser",
    include: ["src/**/*.browser.test.{ts,tsx}"],
    // SCIENT-FORK:START — opt-in benchmarks retain real browser performance budgets.
    benchmark: { include: ["src/**/*.browser.bench.{ts,tsx}"] },
    // SCIENT-FORK:END
    hookTimeout: 15_000,
    // SCIENT-FORK:START — Cold document construction shares the native-input budget.
    testTimeout: 30_000,
    // SCIENT-FORK:END
    // SCIENT-FORK:START — CI runners lay out 4-7x slower than a Mac; 1 s waits are too tight.
    // test/scientBrowserSetup.ts gives vi.waitFor the same 5 s default and applies
    // SCIENT_TEST_CPU_THROTTLE. A wait that checks responsiveness states its own timeout.
    expect: { poll: { timeout: 5_000 } },
    setupFiles: ["./test/browserSetup.ts", "./test/scientBrowserSetup.ts"],
    // SCIENT-FORK:END
    api: { port: browserTestApiPort, strictPort: false },
    browser: {
      enabled: true,
      headless: true,
      // SCIENT-FORK:START — Playwright, plus lifecycle records when CI opts in.
      provider: browserProvider(),
      // SCIENT-FORK:END
      instances: [{ browser: "chromium" }],
      screenshotFailures: false,
      commands: {
        // Playwright's mouse outlives each test, so whatever mounts under its last
        // position starts hovered. test/browserSetup.ts parks it off the page before each test.
        resetPointer: async ({ page }) => {
          await page.mouse.move(-1, -1);
        },
        // A press held across a render: userEvent only offers whole clicks.
        pointerDown: async ({ page }) => {
          await page.mouse.down();
        },
        pointerUp: async ({ page }) => {
          await page.mouse.up();
        },
        // SCIENT-FORK:START — SCIENT_TEST_CPU_THROTTLE (test/scientCpuThrottle.ts).
        applyCpuThrottle,
        // SCIENT-FORK:END
        // SCIENT-FORK:START — input method composition (test/scientIme.ts).
        composeText,
        // SCIENT-FORK:END
        // SCIENT-FORK:START — userEvent advances fake timers while an action waits for its
        // target; this wheel leaves the test's clock where the test put it.
        wheelOver: async ({ iframe, page }, selector: string, deltaY: number) => {
          await iframe.locator(selector).hover();
          await page.mouse.wheel(0, deltaY);
        },
        // SCIENT-FORK:END
        // userEvent.wheel moves to its target first; this scrolls whatever is under the mouse.
        pointerWheel: async ({ page }, deltaY: number) => {
          await page.mouse.wheel(0, deltaY);
        },
      },
    },
  },
} satisfies TestProjectInlineConfiguration;

function resolveDevProxyTarget(
  backendPort: string | undefined,
  backendHost: string | undefined,
  wsUrl: string | undefined,
): string | undefined {
  const port = Number(backendPort?.trim());
  if (Number.isInteger(port) && port > 0) {
    // Numeric: a `localhost` target can reach another account's listener on the other family.
    const normalized = backendHost?.trim().replace(/^\[|\]$/gu, "");
    // A `::` wildcard can be IPv6-only (bindv6only), but it always answers on ::1.
    const loopback = normalized === "::1" || normalized === "::" ? "[::1]" : "127.0.0.1";
    return `http://${loopback}:${port}/`;
  }

  // dev:desktop connects directly to the backend; derive its target from the explicit WebSocket URL.
  if (!wsUrl) {
    return undefined;
  }

  try {
    const url = new URL(wsUrl);
    if (url.protocol === "ws:") {
      url.protocol = "http:";
    } else if (url.protocol === "wss:") {
      url.protocol = "https:";
    }
    url.pathname = "";
    url.search = "";
    url.hash = "";
    return url.toString();
  } catch {
    return undefined;
  }
}

const devProxyTarget = resolveDevProxyTarget(
  process.env.T3CODE_PORT,
  process.env.T3CODE_HOST,
  configuredWsUrl,
);

// Brotli quality 5 encodes in hundreds of ms; default quality 11 would replace transfer stalls with encode stalls.
function devCompressionPlugin(): Plugin {
  return {
    name: "t3code:dev-compression",
    apply: "serve",
    configureServer(server) {
      server.middlewares.use(
        compression({
          brotli: { params: { [NodeZlib.constants.BROTLI_PARAM_QUALITY]: 5 } },
        }) as unknown as Connect.NextHandleFunction,
      );
    },
  };
}

// A static import cycle between chunks can run a chunk before the values it imports exist,
// which blanks the app at boot. Fail the build instead of shipping it.
function chunkCycleGuardPlugin(): Plugin {
  return {
    name: "t3code:chunk-cycle-guard",
    apply: "build",
    generateBundle(_options, bundle) {
      const done = new Set<string>();
      const visit = (fileName: string, path: string[]) => {
        if (done.has(fileName)) return;
        const start = path.indexOf(fileName);
        if (start !== -1) {
          this.error(`Chunk import cycle: ${[...path.slice(start), fileName].join(" -> ")}`);
        }
        const chunk = bundle[fileName];
        if (chunk?.type !== "chunk") return;
        for (const imported of chunk.imports) visit(imported, [...path, fileName]);
        done.add(fileName);
      };
      for (const fileName of Object.keys(bundle)) visit(fileName, []);
    },
  };
}

// Vite emits every `new URL("x.wasm", import.meta.url)` it sees before tree-shaking, so engines we
// never call (Office "lean" and preflight WASM) still ship in every server archive. A hashed name can
// only be loaded by output that spells it; unhashed ones (PDF.js decoders) are looked up by name.
function dropUnreferencedAssetsPlugin(): Plugin {
  return {
    name: "t3code:drop-unreferenced-assets",
    apply: "build",
    enforce: "post",
    generateBundle(_options, bundle) {
      const files = Object.values(bundle);
      const candidates = files
        .filter(
          (file) =>
            file.type === "asset" &&
            /\.(?:wasm|m?js)$/.test(file.fileName) &&
            !file.names.some((name) => file.fileName.endsWith(`/${name}`)),
        )
        .map(({ fileName }) => ({
          fileName,
          name: fileName.slice(fileName.lastIndexOf("/") + 1),
          referencedBy: new Set<string>(),
        }));
      if (candidates.length === 0) return;

      // A suffix lookup lets us check each extension occurrence without rescanning the bundle per asset.
      const suffixLength = candidates.reduce(
        (length, { name }) => Math.min(length, name.length),
        12,
      );
      const candidatesBySuffix = new Map<string, typeof candidates>();
      for (const candidate of candidates) {
        const suffix = candidate.name.slice(-suffixLength);
        const matches = candidatesBySuffix.get(suffix);
        if (matches) matches.push(candidate);
        else candidatesBySuffix.set(suffix, [candidate]);
      }

      const decoder = new TextDecoder();
      for (const file of files) {
        const content = file.type === "chunk" ? file.code : file.source;
        if (
          typeof content !== "string" &&
          !/\.(?:m?js|css|html|json|webmanifest)$/.test(file.fileName)
        )
          continue;

        const source = typeof content === "string" ? content : decoder.decode(content);
        for (const match of source.matchAll(/\.(?:wasm|m?js)/g)) {
          const end = match.index + match[0].length;
          const matches = candidatesBySuffix.get(source.substring(end - suffixLength, end));
          for (const candidate of matches ?? []) {
            if (candidate.fileName !== file.fileName && source.endsWith(candidate.name, end)) {
              candidate.referencedBy.add(file.fileName);
            }
          }
        }
      }

      let removed = true;
      while (removed) {
        removed = false;
        for (const candidate of candidates) {
          const referenced = Array.from(candidate.referencedBy).some(
            (fileName) => fileName in bundle,
          );
          if (referenced || !(candidate.fileName in bundle)) continue;
          delete bundle[candidate.fileName];
          delete bundle[`${candidate.fileName}.map`];
          removed = true;
        }
      }
    },
  };
}

// @betteroffice/fonts-cjk lists each CJK face twice: whole (`<Face>.otf.zst`) and as progressive
// slices (`<Face>/...`), 27 MB each. Our Office previews hand the engines whole faces through
// `loadBundledFontBytes` and never a sliced provider, so only the whole files are ever fetched.
const CJK_SLICE_ENTRY = /^[ \t]*"[^"\n/]+\/[^"\n]*": \(\) => new URL\([^\n]*\),?[ \t]*$/gm;
function wholeCjkFontsOnlyPlugin(): Plugin {
  return {
    name: "t3code:whole-cjk-fonts-only",
    transform(code, id) {
      if (!/[/\\]@betteroffice[/\\]fonts-cjk[/\\]dist[/\\]index\.js$/.test(id)) return;
      const stripped = code.replace(CJK_SLICE_ENTRY, "");
      if (stripped === code) this.warn("found no CJK font slice entries to drop");
      return { code: stripped, map: null };
    },
  };
}

// Bundled dev never evicts emitted files from memory (vitejs/vite#23781), so hashed names keep
// a copy of every changed chunk from every rebuild. Fixed names overwrite the previous copy.
function bundledDevStableNamesPlugin(): Plugin {
  return {
    name: "t3code:bundled-dev-stable-names",
    apply: "serve",
    outputOptions: (options) => ({
      ...options,
      chunkFileNames: "assets/[name].js",
      assetFileNames: "assets/[name][extname]",
    }),
  };
}

// Stamps index.html's title with the name branding.ts resolves once the app
// loads, so a tab opens on the right channel instead of flashing another's.
// Desktop swaps in its injected branding from an inline script in index.html.
function bootstrapTitlePlugin(): Plugin {
  let development = false;
  return {
    name: "t3code:bootstrap-title",
    configResolved(config) {
      // The same flag Vite exposes to the app as import.meta.env.DEV.
      development = !config.isProduction;
    },
    transformIndexHtml(html) {
      const stageLabel = resolveWebAppStageLabel({
        hostedAppChannel: configuredHostedAppChannel,
        development,
      });
      const title = formatAppDisplayName({
        // SCIENT-FORK: the boot title names Scient, not T3 Code.
        baseName: SCIENT_DESKTOP_IDENTITY.baseName,
        stageLabel,
      });
      return html.replace(/<title>[^<]*<\/title>/, `<title>${title}</title>`);
    },
  };
}

// Allow Tailnet hosts for sharing; Tailscale-controlled DNS prevents attacker rebinding.
const configuredAllowedHosts = (process.env.T3CODE_DEV_ALLOWED_HOSTS ?? "")
  .split(",")
  .map((entry) => entry.trim())
  .filter((entry) => entry.length > 0);
const allowedHosts = [".ts.net", ...configuredAllowedHosts];

export default defineConfig(({ command, mode }) => {
  // `vp dev` and `--built` dev pair this client with a server run from source, which reports the
  // manifest version. Only a production build is paired with a packed server.
  const configuredAppVersion =
    process.env.APP_VERSION?.trim() ||
    (command === "build" && !builtDev
      ? resolveTaggedSourceVersion(`${import.meta.dirname}/../..`, pkg.version)
      : pkg.version);
  return {
    run: {
      tasks: {
        // A local tsbuildinfo is leftover build state, not a typecheck input.
        typecheck: {
          command: "effect-tsgo tsrs --noEmit",
          cache: { input: [{ auto: true }, "!*.tsbuildinfo"] },
        },
        test: {
          // SCIENT-FORK: Include the shared unit-pure project in the full test run.
          command: "vp test run --passWithNoTests",
          cache: {
            // Vitest reads and rewrites these caches while running otherwise unchanged tests.
            input: [
              { auto: true },
              "!**/node_modules/.vite/**",
              "!**/node_modules/.vitest-cache/**",
            ],
            output: [],
            untrackedEnv: [
              "GITHUB_ACTIONS",
              "GITHUB_STEP_SUMMARY",
              // SCIENT-FORK: the task hides other variables, and CI turns on the browser records.
              "SCIENT_BROWSER_LIFECYCLE_DIAGNOSTICS",
              "SCIENT_BROWSER_LIFECYCLE_REPORT",
            ],
          },
        },
      },
    },
    assetsInclude: ["**/*.wasm"],
    plugins: [
      bootstrapTitlePlugin(),
      scientPdfAssets(),
      scientOcrAssets(),
      devCompressionPlugin(),
      desktopFrontendPlugin(),
      chunkCycleGuardPlugin(),
      dropUnreferencedAssetsPlugin(),
      wholeCjkFontsOnlyPlugin(),
      builtDev
        ? undefined
        : thirdPartyLicensesPlugin({
            bundleName: "web",
            configFile: new URL("../../third-party-licenses.config.json", import.meta.url),
            packageManifests: [
              { bundle: "web", path: new URL("./package.json", import.meta.url) },
              { bundle: "server", path: new URL("../server/package.json", import.meta.url) },
              { bundle: "desktop", path: new URL("../desktop/package.json", import.meta.url) },
            ],
          }),
      tanstackRouter({ autoCodeSplitting: true }),
      // Precompute before React Compiler, without loading GT's compiler in dev or tests (generaltranslation/gt#3093).
      command === "build"
        ? import("@generaltranslation/compiler").then(({ vite }) => vite())
        : undefined,
      react({ compiler: true }),
      tailwindPlugins(bundledDev),
      warmBundledDevPlugin(),
      bundledDev ? bundledDevStableNamesPlugin() : undefined,
    ],
    optimizeDeps: {
      // Keep the barrel, icon factory and icons together: splitting only the
      // icons can create a cycle back to an uninitialized factory in the barrel.
      rolldownOptions: {
        output: {
          codeSplitting: {
            groups: [
              {
                name: "lucide-icons",
                test: /[/\\]lucide-react[/\\]dist[/\\]esm[/\\]/,
                includeDependenciesRecursively: false,
              },
            ],
          },
        },
      },
      include: [
        "@clerk/clerk-js",
        "@clerk/react/internal",
        "@pierre/diffs",
        "@pierre/diffs/edit",
        "@pierre/diffs/react",
        "@pierre/diffs/worker",
        "@pierre/diffs/worker/worker.js",
        "@t3tools/client-runtime > @zip.js/zip.js/index-native.cjs",
        "effect/Array",
        "effect/Order",
        "react-dom/client",
        // The passive math converter loads in a module worker. Discovering its
        // dependency after the page starts can leave that worker waiting on a
        // new optimizer pass; prepare both MathLive entry points up front.
        "mathlive",
        "mathlive/ssr",
        // Page editing starts in a worker; prepare its dependency before a document action.
        "pdf-lib",
        ...(process.env.VITEST
          ? [
              "@base-ui/react/alert-dialog",
              "@base-ui/react/autocomplete",
              "@base-ui/react/collapsible",
              "@base-ui/react/combobox",
              "@base-ui/react/direction-provider",
              "@base-ui/react/number-field",
              "@base-ui/react/otp-field",
              "@base-ui/react/radio",
              "@base-ui/react/radio-group",
              "@base-ui/react/scroll-area",
              "@base-ui/react/separator",
              "@base-ui/react/toggle",
              "@base-ui/react/toggle-group",
              "@daypicker/react",
              "@dnd-kit/core",
              "@dnd-kit/modifiers",
              "@dnd-kit/utilities",
              "@pierre/diffs/utils/parsePatchFiles",
              "@pierre/trees",
              "@pierre/trees/react",
              "shiki/core",
              "shiki/engine/oniguruma",
              "shiki/langs/mermaid.mjs",
              "shiki/wasm",
              "effect/reactivity/AsyncResult",
              "heic-to/csp",
              "@scientfactory/conversation > mdast-util-from-markdown",
              "@scientfactory/conversation > mdast-util-frontmatter",
              "@scientfactory/conversation > mdast-util-gfm",
              "@scientfactory/conversation > mdast-util-math",
              "@scientfactory/conversation > micromark-extension-frontmatter",
              "@scientfactory/conversation > micromark-extension-gfm",
              "@scientfactory/conversation > micromark-extension-math",
              "@scientfactory/conversation > yaml",
              "zustand/vanilla/shallow",
            ]
          : []),
      ],
    },
    define: {
      "import.meta.env.VITE_WS_URL": JSON.stringify(configuredWsUrl ?? ""),
      // Override .env URLs with empty values in single-origin dev so clients use window.location.origin.
      "import.meta.env.VITE_HTTP_URL": JSON.stringify(configuredHttpUrl ?? ""),
      "import.meta.env.VITE_T3CODE_RELAY_URL": JSON.stringify(configuredRelayUrl),
      "import.meta.env.VITE_CLERK_PUBLISHABLE_KEY": JSON.stringify(configuredClerkPublishableKey),
      "import.meta.env.VITE_CLERK_JWT_TEMPLATE": JSON.stringify(configuredClerkJwtTemplate),
      "import.meta.env.VITE_CLERK_CLI_OAUTH_CLIENT_ID": JSON.stringify(
        configuredClerkCliOAuthClientId,
      ),
      "import.meta.env.VITE_RELAY_OTLP_TRACES_URL": JSON.stringify(configuredRelayTracingUrl),
      "import.meta.env.VITE_RELAY_OTLP_TRACES_DATASET": JSON.stringify(
        configuredRelayTracingDataset,
      ),
      "import.meta.env.VITE_RELAY_OTLP_TRACES_TOKEN": JSON.stringify(configuredRelayTracingToken),
      "import.meta.env.VITE_HOSTED_APP_URL": JSON.stringify(configuredHostedAppUrl ?? ""),
      "import.meta.env.VITE_HOSTED_APP_CHANNEL": JSON.stringify(configuredHostedAppChannel),
      "import.meta.env.T3CODE_DESKTOP_UPDATE_REPOSITORY": JSON.stringify(
        configuredDesktopUpdateRepository,
      ),
      "import.meta.env.VITE_RELEASE_CHANNEL": JSON.stringify(configuredReleaseChannel),
      "import.meta.env.APP_VERSION": JSON.stringify(configuredAppVersion),
    },
    resolve: {
      tsconfigPaths: true,
      // SCIENT-FORK:START — Markdown runs on the page and in a worker. Share the package's
      // DOM-free default decoder so both parse entities identically, including in dev.
      alias: {
        "decode-named-character-reference": NodeURL.fileURLToPath(
          import.meta.resolve("decode-named-character-reference"),
        ),
      },
      // SCIENT-FORK:END
      dedupe: ["react", "react-dom"],
    },
    // Dev transforms default to esnext, so Safari gets `using` it cannot parse.
    // Mirror the build's baseline-widely-available list; Oxc lowers `using` for
    // chrome111 (its compat data has no Safari entry, so safari16.4 alone won't).
    oxc: {
      target: ["chrome111", "edge111", "firefox114", "safari16.4", "ios16.4"],
    },
    experimental: {
      bundledDev,
    },
    server: {
      host,
      port,
      strictPort: true,
      allowedHosts,
      // Warm the module graph before first request to avoid serial import transforms over tailnet.
      // Bundled dev ignores this; warmBundledDevPlugin handles it there.
      warmup: {
        // Component fixtures load their own entry. Warming the entire chat app
        // can hold their test page behind unrelated transforms and time it out.
        clientFiles: mode === "test" ? [] : ["./src/main.tsx"],
      },
      watch: { exclude: rolldownWatchExclude },
      // Tests render against an in-process fake environment; a session's T3CODE_PORT would route them to a live server.
      ...(devProxyTarget && mode !== "test"
        ? {
            // Share prefixes with the backend catch-all so the proxy and 404 lists cannot drift.
            proxy: Object.fromEntries(
              DEV_PROXIED_PATH_PREFIXES.map((prefix) => [
                prefix,
                {
                  target: devProxyTarget,
                  // Keep the client's Host: OAuth metadata, cookie Origin checks and DPoP proofs
                  // all compare against the URL the client used.
                  changeOrigin: false,
                  ...(prefix === "/ws" || prefix === "/api" ? { ws: true } : {}),
                },
              ]),
            ),
          }
        : {}),
      // Electron needs an explicit HMR host; elsewhere derive it from page origin for Tailscale/LAN.
      ...(explicitHost
        ? {
            hmr: {
              protocol: "ws",
              host: explicitHost,
              clientPort: port,
            },
          }
        : {}),
    },
    // Tailwind needs devSourcemap to avoid Rolldown SOURCEMAP_BROKEN on sourcemapped builds.
    css: {
      devSourcemap: buildSourcemap !== false,
    },
    build: {
      outDir: "dist",
      emptyOutDir: true,
      manifest: true,
      sourcemap: buildSourcemap,
      ...(builtDev ? { watch: { exclude: rolldownWatchExclude } } : {}),
      // SCIENT-FORK:START — the standalone document page the desktop prints
      // for PDF export ships beside the app entry.
      rolldownOptions: {
        input: {
          main: NodeURL.fileURLToPath(new URL("./index.html", import.meta.url)),
          "epub-preview": NodeURL.fileURLToPath(new URL("./epub-preview.html", import.meta.url)),
          "scient-document": NodeURL.fileURLToPath(
            new URL("./scient-document.html", import.meta.url),
          ),
        },
        output: {
          // PDF.js resolves decoder modules and ICC data relative to wasmUrl.
          assetFileNames: (asset) =>
            asset.originalFileNames.some((path) => /[/\\]pdfjs-dist[/\\]wasm[/\\]/.test(path))
              ? `assets/pdfjs-${pdfjsPkg.version}/[name][extname]`
              : "assets/[name]-[hash][extname]",
        },
      },
      // SCIENT-FORK:END
    },
    worker: { format: "es", plugins: () => [wholeCjkFontsOnlyPlugin()] },
    test: {
      ...testWorkerLimit(),
      projects: [
        // SCIENT-FORK:START — the unit project is split in two.
        ...(namesUnitTest === false
          ? []
          : [defineProject(isolatedUnitTestProject), defineProject(sharedUnitTestProject)]),
        // SCIENT-FORK:END
        ...(namesBrowserTest === false ? [] : [defineProject(browserTestProject)]),
      ],
      // SCIENT-FORK:START — balance both test projects by recorded duration.
      sequence: { sequencer: WeightedShardSequencer },
      // SCIENT-FORK:END
    },
  };
});
