// SCIENT-FORK:START — picks the unit test files of each workspace below that may share one process.
// A file qualifies only when nothing it does outlives it. See docs/internals/ci.md.
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import * as NodeURL from "node:url";

export const ROOT = NodeURL.fileURLToPath(new URL("../../", import.meta.url));
/** Each workspace's list, whose files its Vite config runs in the `unit-pure` project. */
export const LISTS = {
  "apps/server": "apps/server/src/testUtils/pureUnitFiles.json",
  "apps/web": "apps/web/src/testUtils/pureUnitFiles.json",
  "apps/desktop": "apps/desktop/pureUnitFiles.json",
  "apps/mobile": "apps/mobile/pureUnitFiles.json",
  "packages/client-runtime": "packages/client-runtime/pureUnitFiles.json",
  "packages/contracts": "packages/contracts/pureUnitFiles.json",
  "packages/shared": "packages/shared/pureUnitFiles.json",
};

/** Files the rule accepts but that were seen to depend on having a process of their own. */
const LOADS_PDFJS = "pdf.js fills in missing browser globals";
const REFRESHES_PATH = "it reads PATH from a login shell into this process";
const LOADS_UPDATER = "electron-updater's graceful-fs replaces process.cwd and process.chdir";
export const NEEDS_OWN_PROCESS = new Map([
  ["apps/desktop/src/app/DesktopStartupRecovery.scient.test.ts", LOADS_UPDATER],
  ["apps/desktop/src/app/DesktopStartupRecovery.test.ts", LOADS_UPDATER],
  ["apps/desktop/src/electron/WindowsUpdateBase.scient.test.ts", LOADS_UPDATER],
  ["apps/desktop/src/scient/automaticUpdates/backgroundIdle.scient.test.ts", LOADS_UPDATER],
  ["apps/desktop/src/scient/automaticUpdates/controller.test.ts", LOADS_UPDATER],
  ["apps/desktop/src/scient/automaticUpdates/installAtLaunch.test.ts", LOADS_UPDATER],
  ["apps/desktop/src/scient/updateCoordination/updaterIntegration.scient.test.ts", LOADS_UPDATER],
  ["apps/desktop/src/updates/DesktopRemoteUpdates.test.ts", LOADS_UPDATER],
  ["apps/desktop/src/updates/DesktopUpdates.scient.test.ts", LOADS_UPDATER],
  ["apps/desktop/src/updates/DesktopUpdates.test.ts", LOADS_UPDATER],
  ["apps/server/src/mcp/toolkits/annotations/handlers.test.ts", LOADS_PDFJS],
  ["apps/server/src/provider/ProviderRegistryNativeInventory.test.ts", REFRESHES_PATH],
  ["apps/server/src/provider/ProviderRegistryTransientState.test.ts", REFRESHES_PATH],
  ["apps/server/src/scient/annotations/ScientAnnotations.test.ts", LOADS_PDFJS],
  ["apps/server/src/scient/execution/LocalDuplexProcess.test.ts", "it leaves a variable set"],
  [
    "apps/server/src/scient/extensions/connectors/connectorTemplate.test.ts",
    "the template server replaces the console",
  ],
  [
    "apps/server/src/scient/providerLifecycle/CursorSdkConnectionActions.test.ts",
    "the Cursor SDK installs a process-wide request context",
  ],
  ["apps/server/src/scient/sources/ScientSourcesCoordinator.test.ts", LOADS_PDFJS],
  ["apps/server/src/scient/sources/SourceFullText.test.ts", LOADS_PDFJS],
  ["apps/server/src/scient/sources/agentAdd.test.ts", LOADS_PDFJS],
  ["apps/server/src/secrets/SecretCheck.test.ts", REFRESHES_PATH],
  ["apps/server/src/sourceControl/SourceControlDiscovery.test.ts", REFRESHES_PATH],
  ["apps/server/src/speech/MathSpeech.test.ts", "its XPath library installs a global"],
  [
    "apps/server/src/workflows/WorkflowRuntime.scient.test.ts",
    "the workflow runtime puts its API on the global object",
  ],
  ["apps/web/src/desktopFrontend.test.ts", "Vite's createServer installs a global config scope"],
  ["apps/web/src/scient/annotations/pdfRegionGeometry.test.ts", LOADS_PDFJS],
  [
    "apps/web/src/scient/pdf/pdfAssetDelivery.scient.test.ts",
    "Vite's createServer installs a global config scope",
  ],
  ["apps/web/src/scient/pdf/pdfEditor.test.ts", LOADS_PDFJS],
  ["apps/web/src/scient/sources/sourceTextReveal.test.ts", LOADS_PDFJS],
]);

// Starting a process is a small part of a file this long, and its leftovers would be larger.
const LONGEST_SECONDS = 3;
const TEST_FILE = /\.test\.tsx?$/;
const OWN_PROCESS_NAME =
  /\.(?:browser|chromium|integration|live|native|stress)\.|(?:^|\/)(?:replays|benchmarks)\//;
// Module mocks, global stubs, fake clocks and process-wide changes reach the next file.
// Effect's metrics are process-wide too, so reading them counts what earlier files recorded.
// packages/shared/src/testing/leavesNothingBehind.ts catches what this cannot see, as it runs.
const REACHES_NEXT_FILE =
  /\bvi\s*\.\s*(?:mock|doMock|hoisted|stubGlobal|stubEnv|resetModules|useFakeTimers|spyOn)\b|\bprocess\.env(?:\.\w+|\[[^\]]+\])\s*=[^=]|\bdelete process\.env|\bprocess\.(?:chdir|on|once|umask)\b|\bglobalThis\.[\w.]+\s*=[^=]|\bObject\.(?:defineProperty|assign)\(\s*(?:globalThis|window|process|navigator)\b|\bMetric\.(?:snapshot|value|dump)\b|\bimport\s*\(?\s*["']fake-indexeddb\/auto["']/;
// A process started without waiting can outlive its file, and a test that looks at its own children
// or signals them would meet another file's. The `…Sync` calls end before they return.
// Watching files is fine: a watcher reports only to whoever opened it, and no shared file leaves one.
const STARTS_PROCESSES =
  /\b(?:Node)?ChildProcess\.(?:spawn|exec|execFile|fork)\b|import \{[^}]*\b(?:spawn|exec|execFile|fork)\b[^}]*\} from "node:child_process"/;
// A helper module is evaluated once per process, so a hook it registers runs for the first file
// that loads it and never again: the next file would find what the hook cleaned up.
const HELPER = /testkit|test-support|test-?utils|fixture|harness|testing|\/test\//i;
const MODULE_HOOK = /^(?:void )?(?:before|after)(?:All|Each)\(/m;
const INDENTED_HOOK = /^\s+(?:before|after)All\(/m;
const IMPORT = /(?:\bfrom|\bimport)\s*\(?\s*["']([^"']+)["']/g;

const read = (path) => NodeFS.readFileSync(path, "utf8");

function resolveImport(workspace, from, specifier) {
  const base = specifier.startsWith("~/")
    ? NodePath.join(ROOT, workspace, "src", specifier.slice(2))
    : specifier.startsWith(".")
      ? NodePath.resolve(NodePath.dirname(from), specifier)
      : specifier.startsWith("@t3tools/shared/")
        ? NodePath.join(ROOT, "packages/shared/src", specifier.slice("@t3tools/shared/".length))
        : null;
  if (base === null) return null;
  return (
    [base, `${base}.ts`, `${base}.tsx`, NodePath.join(base, "index.ts")].find((path) =>
      NodeFS.statSync(path, { throwIfNoEntry: false })?.isFile(),
    ) ?? null
  );
}

const modules = new Map();
function inspect(workspace, path) {
  let found = modules.get(path);
  if (found === undefined) {
    const source = read(path);
    found = {
      imports: [...source.matchAll(IMPORT)]
        .map(([, specifier]) => resolveImport(workspace, path, specifier))
        .filter((resolved) => resolved !== null),
      carriesState:
        HELPER.test(NodePath.relative(ROOT, path)) &&
        (MODULE_HOOK.test(source) || INDENTED_HOOK.test(source) || REACHES_NEXT_FILE.test(source)),
    };
    modules.set(path, found);
  }
  return found;
}

// A Vite config names the files of its other projects (a DOM, a preload script), one by one.
const configs = new Map();
function isNamedByConfig(workspace, file) {
  let source = configs.get(workspace);
  if (source === undefined) {
    source = read(NodePath.join(ROOT, workspace, "vite.config.ts"));
    configs.set(workspace, source);
  }
  return source.includes(`"${file}"`);
}

/** Why `file` (relative to its workspace) needs its own process, or null when it can share one. */
export function sharedFileProblem(workspace, file) {
  const path = NodePath.join(ROOT, workspace, file);
  if (!NodeFS.existsSync(path)) return "the file is gone";
  if (!TEST_FILE.test(file) || OWN_PROCESS_NAME.test(file))
    return "its name marks a real-system test";
  const known = NEEDS_OWN_PROCESS.get(`${workspace}/${file}`);
  if (known !== undefined) return known;
  if (isNamedByConfig(workspace, file)) return "another Vitest project runs it";
  const reaching = REACHES_NEXT_FILE.exec(read(path));
  if (reaching !== null) return `\`${reaching[0].trim()}\` reaches the next file`;
  const starting = STARTS_PROCESSES.exec(read(path));
  if (starting !== null) return `\`${starting[0]}\` starts a process that can outlive the file`;
  const seen = new Set([path]);
  const queue = [path];
  for (let next = queue.pop(); next !== undefined; next = queue.pop()) {
    for (const imported of inspect(workspace, next).imports) {
      if (seen.has(imported)) continue;
      seen.add(imported);
      if (inspect(workspace, imported).carriesState)
        return `its helper ${NodePath.relative(ROOT, imported)} keeps state or registers hooks`;
      queue.push(imported);
    }
  }
  return null;
}

export function qualifyingFiles(workspace) {
  // Only the suites that CI splits record how long their files take.
  const recorded = NodePath.join(ROOT, workspace, "src/testUtils/shardWeights.json");
  const weights = NodeFS.existsSync(recorded) ? JSON.parse(read(recorded)) : {};
  return NodeChildProcess.execFileSync("git", ["ls-files", "-z"], {
    cwd: NodePath.join(ROOT, workspace),
    encoding: "utf8",
    maxBuffer: 64 * 1024 * 1024,
  })
    .split("\0")
    .filter(
      (file) =>
        TEST_FILE.test(file) &&
        (weights[file] ?? 0) <= LONGEST_SECONDS &&
        sharedFileProblem(workspace, file) === null,
    )
    .sort();
}

if (process.argv[1] && NodeURL.pathToFileURL(process.argv[1]).href === import.meta.url) {
  const [flag, ...workspaces] = process.argv.slice(2);
  if (flag !== "--write" || workspaces.some((workspace) => !Object.hasOwn(LISTS, workspace)))
    throw new Error(`Usage: shared-test-files.mjs --write [${Object.keys(LISTS).join(" | ")}]...`);
  for (const workspace of workspaces.length > 0 ? workspaces : Object.keys(LISTS)) {
    const files = qualifyingFiles(workspace);
    NodeFS.writeFileSync(
      NodePath.join(ROOT, LISTS[workspace]),
      `${JSON.stringify(files, null, 2)}\n`,
    );
    console.log(`${workspace}: ${files.length} files share a process`);
  }
}
// SCIENT-FORK:END
