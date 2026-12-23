// SCIENT-FORK:START — picks the web and server unit test files that may share one process.
// A file qualifies only when nothing it does outlives it. See docs/internals/ci.md.
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import * as NodeURL from "node:url";

export const ROOT = NodeURL.fileURLToPath(new URL("../../", import.meta.url));
export const LISTS = {
  server: "apps/server/src/testUtils/pureUnitFiles.json",
  web: "apps/web/src/testUtils/pureUnitFiles.json",
};

/** Files the rule accepts but that were seen to depend on having a process of their own. */
export const NEEDS_OWN_PROCESS = new Map([]);

// Starting a process is a small part of a file this long, and its leftovers would be larger.
const LONGEST_SECONDS = 3;
const TEST_FILE = /\.test\.tsx?$/;
const OWN_PROCESS_NAME =
  /\.(?:browser|integration|live|native|stress)\.|(?:^|\/)(?:replays|benchmarks)\//;
// Module mocks, global stubs, fake clocks and process-wide changes reach the next file.
// Effect's metrics are process-wide too, so reading them counts what earlier files recorded.
const REACHES_NEXT_FILE =
  /\bvi\s*\.\s*(?:mock|doMock|hoisted|stubGlobal|stubEnv|resetModules|useFakeTimers|spyOn)\b|\bprocess\.env(?:\.\w+|\[[^\]]+\])\s*=[^=]|\bdelete process\.env|\bprocess\.(?:chdir|on|once|umask)\b|\bglobalThis\.[\w.]+\s*=[^=]|\bObject\.(?:defineProperty|assign)\(\s*(?:globalThis|window|process|navigator)\b|\bMetric\.(?:snapshot|value|dump)\b/;
// A helper module is evaluated once per process, so a hook it registers runs for the first file
// that loads it and never again: the next file would find what the hook cleaned up.
const HELPER = /testkit|test-support|test-?utils|fixture|harness|testing|\/test\//i;
const MODULE_HOOK = /^(?:void )?(?:before|after)(?:All|Each)\(/m;
const INDENTED_HOOK = /^\s+(?:before|after)All\(/m;
const IMPORT = /(?:\bfrom|\bimport)\s*\(?\s*["']([^"']+)["']/g;

const read = (path) => NodeFS.readFileSync(path, "utf8");

function resolveImport(app, from, specifier) {
  const base = specifier.startsWith("~/")
    ? NodePath.join(ROOT, "apps", app, "src", specifier.slice(2))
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
function inspect(app, path) {
  let found = modules.get(path);
  if (found === undefined) {
    const source = read(path);
    found = {
      imports: [...source.matchAll(IMPORT)]
        .map(([, specifier]) => resolveImport(app, path, specifier))
        .filter((resolved) => resolved !== null),
      carriesState:
        HELPER.test(NodePath.relative(ROOT, path)) &&
        (MODULE_HOOK.test(source) || INDENTED_HOOK.test(source) || REACHES_NEXT_FILE.test(source)),
    };
    modules.set(path, found);
  }
  return found;
}

/** Why `file` (relative to the app) needs its own process, or null when it can share one. */
export function sharedFileProblem(app, file) {
  const path = NodePath.join(ROOT, "apps", app, file);
  if (!NodeFS.existsSync(path)) return "the file is gone";
  if (!TEST_FILE.test(file) || OWN_PROCESS_NAME.test(file))
    return "its name marks a real-system test";
  const known = NEEDS_OWN_PROCESS.get(`apps/${app}/${file}`);
  if (known !== undefined) return known;
  const reaching = REACHES_NEXT_FILE.exec(read(path));
  if (reaching !== null) return `\`${reaching[0].trim()}\` reaches the next file`;
  const seen = new Set([path]);
  const queue = [path];
  for (let next = queue.pop(); next !== undefined; next = queue.pop()) {
    for (const imported of inspect(app, next).imports) {
      if (seen.has(imported)) continue;
      seen.add(imported);
      if (inspect(app, imported).carriesState)
        return `its helper ${NodePath.relative(ROOT, imported)} keeps state or registers hooks`;
      queue.push(imported);
    }
  }
  return null;
}

export function qualifyingFiles(app) {
  const weights = JSON.parse(
    read(NodePath.join(ROOT, "apps", app, "src/testUtils/shardWeights.json")),
  );
  return NodeChildProcess.execFileSync("git", ["ls-files", "-z"], {
    cwd: NodePath.join(ROOT, "apps", app),
    encoding: "utf8",
    maxBuffer: 64 * 1024 * 1024,
  })
    .split("\0")
    .filter(
      (file) =>
        TEST_FILE.test(file) &&
        (weights[file] ?? 0) <= LONGEST_SECONDS &&
        sharedFileProblem(app, file) === null,
    )
    .sort();
}

if (process.argv[1] && NodeURL.pathToFileURL(process.argv[1]).href === import.meta.url) {
  if (process.argv[2] !== "--write") throw new Error("Usage: shared-test-files.mjs --write");
  for (const [app, list] of Object.entries(LISTS)) {
    const files = qualifyingFiles(app);
    NodeFS.writeFileSync(NodePath.join(ROOT, list), `${JSON.stringify(files, null, 2)}\n`);
    console.log(`${app}: ${files.length} files share a process`);
  }
}
// SCIENT-FORK:END
