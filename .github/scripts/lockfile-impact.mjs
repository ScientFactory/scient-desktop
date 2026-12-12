// SCIENT-FORK:START — zero-dependency, fail-closed lockfile and root-manifest impact helpers.
import * as NodeChildProcess from "node:child_process";
import * as NodeModule from "node:module";
import * as NodePath from "node:path";

const require = NodeModule.createRequire(import.meta.url);
const MAX_GIT_BLOB_BYTES = 64 * 1024 * 1024;
const COMMIT_SHA = /^[a-f0-9]{40,64}$/;

/** Read a tracked blob at `rev:filePath`, or null if unavailable (callers must fail closed). */
export function readGitBlob(rev, filePath, cwd) {
  if (typeof rev !== "string" || !COMMIT_SHA.test(rev)) return null;
  try {
    return NodeChildProcess.execFileSync("git", ["show", `${rev}:${filePath}`], {
      cwd,
      encoding: "utf8",
      timeout: 30_000,
      maxBuffer: MAX_GIT_BLOB_BYTES,
      stdio: ["ignore", "pipe", "ignore"],
    });
  } catch {
    return null;
  }
}

/**
 * Compute workspace directory closure (`dir` strings like `apps/server`, `packages/shared`, plus
 * root `.` by default because pnpm/Node resolve root devDependencies across workspace packages)
 * reachable from `rootNames` via declared workspace dependencies. Returns null if any root is unknown.
 */
export function workspaceClosureDirs(
  rootNames,
  packages,
  { includeBuildOnly = {}, includeRoot = true } = {},
) {
  const byName = new Map(packages.map((pkg) => [pkg.name, pkg]));
  const visited = new Set();
  const queue = [...rootNames];
  while (queue.length > 0) {
    const name = queue.shift();
    if (visited.has(name)) continue;
    const pkg = byName.get(name);
    if (!pkg) return null;
    visited.add(name);
    for (const dep of pkg.deps ?? []) queue.push(dep);
    for (const dep of includeBuildOnly[name] ?? []) queue.push(dep);
  }
  const dirs = [...visited].map((name) => byName.get(name).dir);
  if (includeRoot && !dirs.includes(".")) dirs.push(".");
  return dirs.sort();
}

/**
 * Decode a single-line YAML scalar key/value, returning null on any escape or construct
 * we cannot decode identically to a full YAML 1.2 parser (strictly fail-closed).
 */
function unquoteYamlScalar(raw) {
  if (typeof raw !== "string") return null;
  const trimmed = raw.trim();
  if (trimmed.length === 0) return "";
  if (trimmed.startsWith("'") || trimmed.startsWith('"')) {
    if (trimmed.length < 2) return null;
    if (trimmed.startsWith("'")) {
      if (!trimmed.endsWith("'")) return null;
      const inner = trimmed.slice(1, -1);
      // Reject stray unescaped single quotes.
      if (inner.replaceAll("''", "").includes("'")) return null;
      return inner.replaceAll("''", "'");
    }
    if (!trimmed.endsWith('"')) return null;
    // Double-quoted YAML supports escapes outside JSON (e.g. \x61, \0, \N); fail closed if JSON.parse rejects it.
    try {
      const parsed = JSON.parse(trimmed);
      return typeof parsed === "string" ? parsed : null;
    } catch {
      return null;
    }
  }
  // Reject YAML anchors, aliases, tags, flow collections, or block scalar indicators in unquoted scalars.
  if (/^[&*!{[|>%@]/.test(trimmed)) return null;
  return trimmed;
}

/**
 * Split a pnpm lockfile into its YAML documents. pnpm v12 writes a leading `---`
 * package-manager document followed by a second `---` workspace document; pnpm v9
 * writes a single workspace document. Returns `{ prefixDocs, mainDoc }` or null.
 */
function splitYamlDocuments(text) {
  if (typeof text !== "string" || text.length === 0) return null;
  const normalized = text.replace(/\r\n/g, "\n");
  const rawDocs = normalized.split(/^---[ \t]*$/m);
  const docs = rawDocs.filter((doc, index) => !(index === 0 && doc.trim() === ""));
  if (docs.length === 0 || docs.length > 2) return null;
  return {
    prefixDocs: docs.slice(0, -1),
    mainDoc: docs[docs.length - 1],
  };
}

/**
 * Split a pnpm v9/v12 workspace lockfile document into top-level sections.
 * Returns null if the document is not a recognizable lockfile v9 document.
 */
function splitTopLevelSections(text) {
  if (typeof text !== "string" || text.length === 0) return null;
  const lines = text.split("\n");
  const sections = new Map();
  let currentName = null;
  let currentLines = [];
  let seenLockfileVersion = false;

  for (const line of lines) {
    if (line.trim() === "" || line.trimStart().startsWith("#")) {
      if (currentName !== null) currentLines.push(line);
      continue;
    }
    if (!line.startsWith(" ")) {
      const colon = line.indexOf(":");
      if (colon <= 0) return null;
      if (currentName !== null) sections.set(currentName, currentLines.join("\n"));
      const key = unquoteYamlScalar(line.slice(0, colon));
      const rest = line.slice(colon + 1).trim();
      if (!key || sections.has(key)) return null;
      if (key === "lockfileVersion") {
        if (unquoteYamlScalar(rest) !== "9.0") return null;
        seenLockfileVersion = true;
      }
      currentName = key;
      currentLines = [line];
    } else {
      if (currentName === null) return null;
      currentLines.push(line);
    }
  }
  if (currentName !== null) sections.set(currentName, currentLines.join("\n"));
  if (!seenLockfileVersion || !sections.has("importers")) return null;
  return sections;
}

/**
 * Parse a 2-space-indented map (`importers:`, `packages:`, `snapshots:`) into
 * `Map<key, rawEntryText>`. Supports YAML explicit `? key` / `: value` entries used by
 * pnpm for keys exceeding 1024 bytes. Fails closed (returns null) on duplicate keys,
 * unparseable YAML escapes, flow collections, or unexpected indentation.
 */
function parseIndentedMap(sectionText) {
  if (typeof sectionText !== "string") return new Map();
  const lines = sectionText.split("\n");
  const header = lines[0]?.trim() ?? "";
  const headerColon = header.indexOf(":");
  if (headerColon <= 0) return null;
  const headerRest = header.slice(headerColon + 1).trim();
  if (headerRest === "{}") return new Map();
  if (headerRest !== "") return null;

  const entries = new Map();
  let key = null;
  let block = [];

  const flush = () => {
    if (key === null) return true;
    if (entries.has(key)) return false;
    entries.set(key, block.join("\n").trimEnd());
    return true;
  };

  for (let i = 1; i < lines.length; i++) {
    const line = lines[i];
    if (line.trim() === "" || line.trimStart().startsWith("#")) {
      if (key !== null) block.push(line);
      continue;
    }
    if (line.startsWith("  ? ")) {
      if (!flush()) return null;
      key = unquoteYamlScalar(line.slice(4));
      if (!key) return null;
      block = [line];
      const next = lines[i + 1];
      if (typeof next !== "string" || (!next.startsWith("  :") && next !== "  :")) return null;
      i++;
      block.push(next);
    } else if (line.startsWith("  ") && !line.startsWith("   ")) {
      const trimmed = line.slice(2);
      const match = /^('(?:''|[^'])*'|"(?:\\.|[^"])*"|[^:]+):(.*)$/.exec(trimmed);
      if (!match) return null;
      if (!flush()) return null;
      key = unquoteYamlScalar(match[1]);
      if (!key) return null;
      const valueRest = match[2].trim();
      if (valueRest !== "" && valueRest !== "{}") return null;
      block = [line];
    } else if (line.startsWith("    ")) {
      if (key === null) return null;
      block.push(line);
    } else {
      return null;
    }
  }
  if (!flush()) return null;
  return entries;
}

const IMPORTER_DEP_GROUPS = new Set([
  "dependencies",
  "devDependencies",
  "optionalDependencies",
  "peerDependencies",
]);

/** Extract direct resolved `(name, version)` deps from an `importers` entry block. Fail-closed. */
function parseImporterDeps(entryText) {
  const deps = [];
  const lines = entryText.split("\n");
  let inDepGroup = false;
  let currentPkg = null;
  let currentPkgHasVersion = false;

  const finishCurrentPkg = () => {
    if (currentPkg !== null && !currentPkgHasVersion) return false;
    currentPkg = null;
    currentPkgHasVersion = false;
    return true;
  };

  for (let i = 1; i < lines.length; i++) {
    const line = lines[i];
    if (line.trim() === "" || line.trimStart().startsWith("#")) continue;
    if (line.startsWith("    ") && !line.startsWith("     ")) {
      if (!finishCurrentPkg()) return null;
      const trimmed = line.slice(4);
      const colon = trimmed.indexOf(":");
      if (colon <= 0) return null;
      const group = unquoteYamlScalar(trimmed.slice(0, colon));
      if (!group) return null;
      const rest = trimmed.slice(colon + 1).trim();
      if (IMPORTER_DEP_GROUPS.has(group)) {
        if (rest !== "" && rest !== "{}") return null;
        inDepGroup = rest === "";
      } else {
        inDepGroup = false;
      }
    } else if (inDepGroup && line.startsWith("      ") && !line.startsWith("       ")) {
      if (!finishCurrentPkg()) return null;
      const trimmed = line.slice(6);
      const match = /^('(?:''|[^'])*'|"(?:\\.|[^"])*"|[^:]+):(.*)$/.exec(trimmed);
      if (!match) return null;
      const rest = match[2].trim();
      if (rest !== "") return null;
      currentPkg = unquoteYamlScalar(match[1]);
      if (!currentPkg) return null;
      currentPkgHasVersion = false;
    } else if (
      inDepGroup &&
      currentPkg !== null &&
      line.startsWith("        ") &&
      !line.startsWith("         ")
    ) {
      const trimmed = line.slice(8);
      const match = /^('(?:''|[^'])*'|"(?:\\.|[^"])*"|[^:]+):(.*)$/.exec(trimmed);
      if (!match) return null;
      const field = unquoteYamlScalar(match[1]);
      if (!field) return null;
      if (field === "version") {
        if (currentPkgHasVersion) return null;
        const version = unquoteYamlScalar(match[2]);
        if (!version) return null;
        deps.push({ name: currentPkg, version });
        currentPkgHasVersion = true;
      }
    } else if (inDepGroup) {
      return null;
    }
  }
  if (!finishCurrentPkg()) return null;
  return deps;
}

const SNAPSHOT_DEP_GROUPS = new Set(["dependencies", "optionalDependencies"]);

/** Extract transitive `(name, version)` deps from a `snapshots` entry block. Fail-closed. */
function parseSnapshotDeps(entryText) {
  const deps = [];
  const lines = entryText.split("\n");
  let inDepGroup = false;

  const enterGroup = (rawLine) => {
    const colon = rawLine.indexOf(":");
    if (colon <= 0) return false;
    const group = unquoteYamlScalar(rawLine.slice(0, colon));
    if (!group) return false;
    const rest = rawLine.slice(colon + 1).trim();
    if (SNAPSHOT_DEP_GROUPS.has(group)) {
      // Flow-style mappings like `optionalDependencies: {foo: 1.0.0}` are rejected so we fail closed.
      if (rest !== "" && rest !== "{}") return false;
      inDepGroup = rest === "";
    } else {
      inDepGroup = false;
    }
    return true;
  };

  for (let i = 1; i < lines.length; i++) {
    const line = lines[i];
    if (line.trim() === "" || line.trimStart().startsWith("#")) continue;
    // Explicit `? key` / `: dependencies:` entries carry the first group on the `: ` line at indent 2.
    if (line.startsWith("  :")) {
      const rest = line.slice(3).trim();
      if (rest === "" || rest === "{}") {
        inDepGroup = false;
        continue;
      }
      if (!enterGroup(rest)) return null;
      continue;
    }
    if (line.startsWith("    ") && !line.startsWith("     ")) {
      if (!enterGroup(line.slice(4))) return null;
    } else if (inDepGroup && line.startsWith("      ") && !line.startsWith("       ")) {
      const trimmed = line.slice(6);
      const match = /^('(?:''|[^'])*'|"(?:\\.|[^"])*"|[^:]+):(.*)$/.exec(trimmed);
      if (!match) return null;
      const name = unquoteYamlScalar(match[1]);
      const version = unquoteYamlScalar(match[2]);
      if (!name || !version) return null;
      deps.push({ name, version });
    } else if (inDepGroup) {
      return null;
    }
  }
  return deps;
}

function snapshotKeyFor(name, version) {
  if (version.startsWith("link:")) return null;
  const paren = version.indexOf("(");
  const base = paren === -1 ? version : version.slice(0, paren);
  // Aliased specs (`@scope/real@1.2.3(...)` or `real@1.2.3(...)`) carry `@` after index 0 before `(`.
  if (base.indexOf("@", 1) !== -1) return version;
  return `${name}@${version}`;
}

function resolveLinkedImporter(fromImporter, version) {
  if (!version.startsWith("link:")) return null;
  const rel = version.slice("link:".length);
  const baseDir = fromImporter === "." ? "" : fromImporter;
  const normalized = NodePath.posix.normalize(NodePath.posix.join(baseDir, rel));
  if (normalized === "" || normalized === ".") return ".";
  if (normalized.startsWith("..")) return null;
  return normalized.replace(/\/+$/, "");
}

/** Strip trailing peer-dependency suffix `(...)` from a snapshot key to get its `packages` key. */
function packageKeyFromSnapshot(snapKey) {
  const paren = snapKey.indexOf("(");
  return paren === -1 ? snapKey : snapKey.slice(0, paren);
}

function parseLockfile(text) {
  const split = splitYamlDocuments(text);
  if (!split) return null;
  const sections = splitTopLevelSections(split.mainDoc);
  if (!sections) return null;
  const importers = parseIndentedMap(sections.get("importers"));
  const packages = parseIndentedMap(sections.get("packages") ?? "packages: {}");
  const snapshots = parseIndentedMap(sections.get("snapshots") ?? "snapshots: {}");
  if (!importers || !packages || !snapshots) return null;
  return { prefixDocs: split.prefixDocs, sections, importers, packages, snapshots };
}

function collectClosure(parsed, targetImporters) {
  const importerKeys = new Set();
  const snapshotKeys = new Set();
  const packageKeys = new Set();
  const importerQueue = [...targetImporters];
  const snapshotQueue = [];

  while (importerQueue.length > 0) {
    const importer = importerQueue.shift();
    if (importerKeys.has(importer)) continue;
    const entry = parsed.importers.get(importer);
    // Missing target or linked importer: fail closed.
    if (entry === undefined) return null;
    importerKeys.add(importer);
    const deps = parseImporterDeps(entry);
    if (deps === null) return null;
    for (const { name, version } of deps) {
      if (version.startsWith("link:")) {
        const linked = resolveLinkedImporter(importer, version);
        if (!linked) return null;
        if (!importerKeys.has(linked)) importerQueue.push(linked);
        continue;
      }
      const snapKey = snapshotKeyFor(name, version);
      if (snapKey !== null) snapshotQueue.push(snapKey);
    }
  }

  while (snapshotQueue.length > 0) {
    const snapKey = snapshotQueue.shift();
    if (snapshotKeys.has(snapKey)) continue;
    const snapEntry = parsed.snapshots.get(snapKey);
    if (snapEntry === undefined) return null;
    snapshotKeys.add(snapKey);
    const pkgKey = packageKeyFromSnapshot(snapKey);
    if (parsed.packages.has(pkgKey)) packageKeys.add(pkgKey);
    else return null;
    const deps = parseSnapshotDeps(snapEntry);
    if (deps === null) return null;
    for (const { name, version } of deps) {
      const nextKey = snapshotKeyFor(name, version);
      if (nextKey !== null && !snapshotKeys.has(nextKey)) snapshotQueue.push(nextKey);
    }
  }
  return { importerKeys, snapshotKeys, packageKeys };
}

const DYNAMIC_SECTIONS = new Set(["importers", "packages", "snapshots"]);

/**
 * Returns true if the pnpm-lock.yaml change between `baseContent` and `headContent`
 * can affect any of `targetImporters` (or if the lockfile cannot be proven unaffected).
 * Strictly fail-closed.
 */
export function lockfileAffectsImporters({ baseContent, headContent, targetImporters }) {
  if (!Array.isArray(targetImporters) || targetImporters.length === 0) return true;
  if (typeof baseContent !== "string" || typeof headContent !== "string") return true;
  if (baseContent === headContent) return false;

  const base = parseLockfile(baseContent);
  const head = parseLockfile(headContent);
  if (!base || !head) return true;

  // Any change to a leading packageManagerDependencies document affects every job.
  if (
    base.prefixDocs.length !== head.prefixDocs.length ||
    base.prefixDocs.some((doc, index) => doc !== head.prefixDocs[index])
  ) {
    return true;
  }

  // Any change to top-level settings, overrides, patchedDependencies, catalogs, etc. affects all.
  const allSectionNames = new Set([...base.sections.keys(), ...head.sections.keys()]);
  for (const section of allSectionNames) {
    if (DYNAMIC_SECTIONS.has(section)) continue;
    if (base.sections.get(section) !== head.sections.get(section)) return true;
  }

  const baseClosure = collectClosure(base, targetImporters);
  const headClosure = collectClosure(head, targetImporters);
  if (!baseClosure || !headClosure) return true;

  // Every reachable importer (including traversed `link:` workspace edges) must be identical.
  if (baseClosure.importerKeys.size !== headClosure.importerKeys.size) return true;
  for (const key of baseClosure.importerKeys) {
    if (base.importers.get(key) !== head.importers.get(key)) return true;
  }

  // Every reachable snapshot and package entry must be identical in base and head.
  if (baseClosure.snapshotKeys.size !== headClosure.snapshotKeys.size) return true;
  for (const key of baseClosure.snapshotKeys) {
    if (base.snapshots.get(key) !== head.snapshots.get(key)) return true;
  }
  if (baseClosure.packageKeys.size !== headClosure.packageKeys.size) return true;
  for (const key of baseClosure.packageKeys) {
    if (base.packages.get(key) !== head.packages.get(key)) return true;
  }
  return false;
}

// Root scripts executed automatically by pnpm/npm during `pnpm install` / `vp install`
// (even with `--filter <pkg>...`), so any edit can affect every install-dependent CI job.
const INSTALL_LIFECYCLE_SCRIPTS = new Set([
  "pnpm:devPreinstall",
  "preinstall",
  "install",
  "postinstall",
  "preprepare",
  "prepare",
  "postprepare",
  "prepublish",
]);

/**
 * Returns true if root `package.json` changed outside non-relevant `scripts` entries.
 * Any change to `engines`, `packageManager`, `dependencies`, `devDependencies`, `overrides`,
 * `pnpm`, install lifecycle hooks (`prepare`, `postinstall`, etc.), or any script matching
 * `relevantScripts` (including `pre`/`post` lifecycle hooks) returns true. Strictly fail-closed.
 */
export function rootPackageJsonAffects({
  baseContent,
  headContent,
  relevantScripts = () => false,
}) {
  if (typeof baseContent !== "string" || typeof headContent !== "string") return true;
  if (baseContent === headContent) return false;
  let base;
  let head;
  try {
    base = JSON.parse(baseContent);
    head = JSON.parse(headContent);
  } catch {
    return true;
  }
  if (
    !base ||
    !head ||
    typeof base !== "object" ||
    typeof head !== "object" ||
    Array.isArray(base) ||
    Array.isArray(head)
  ) {
    return true;
  }
  const keys = new Set([...Object.keys(base), ...Object.keys(head)]);
  for (const key of keys) {
    if (key === "scripts") continue;
    if (JSON.stringify(base[key]) !== JSON.stringify(head[key])) return true;
  }
  const baseScripts = base.scripts ?? {};
  const headScripts = head.scripts ?? {};
  if (
    typeof baseScripts !== "object" ||
    typeof headScripts !== "object" ||
    Array.isArray(baseScripts) ||
    Array.isArray(headScripts)
  ) {
    return true;
  }
  const matchesWithLifecycle = (name) => {
    if (INSTALL_LIFECYCLE_SCRIPTS.has(name)) return true;
    if (relevantScripts(name)) return true;
    if (name.startsWith("pre") && name.length > 3 && relevantScripts(name.slice(3))) return true;
    if (name.startsWith("post") && name.length > 4 && relevantScripts(name.slice(4))) return true;
    return false;
  };
  const scriptNames = new Set([...Object.keys(baseScripts), ...Object.keys(headScripts)]);
  for (const name of scriptNames) {
    if (baseScripts[name] !== headScripts[name] && matchesWithLifecycle(name)) return true;
  }
  return false;
}

/**
 * Whether the `pnpm-lock.yaml` diff between `context.base` and `context.head` can affect the
 * workspace closure of `rootNames` (`context.packages`, else the checked-out workspace). Missing
 * revisions or an unknown root count as affected.
 */
export function lockfileAffectsClosure(context, rootNames) {
  if (!context?.base || !context?.head) return true;
  // Loaded on use: ci-changes.cjs itself requires this module.
  const packages = context.packages ?? require("./ci-changes.cjs").readWorkspace();
  const targetImporters = workspaceClosureDirs(rootNames, packages);
  if (!targetImporters) return true;
  const baseContent = readGitBlob(context.base, "pnpm-lock.yaml", context.cwd);
  const headContent = readGitBlob(context.head, "pnpm-lock.yaml", context.cwd);
  return lockfileAffectsImporters({ baseContent, headContent, targetImporters });
}

/**
 * Whether the root `package.json` diff between `context.base` and `context.head` affects
 * `relevantScripts` (see `rootPackageJsonAffects`). Missing revisions count as affected.
 */
export function rootPackageAffectsScripts(context, relevantScripts) {
  if (!context?.base || !context?.head) return true;
  const baseContent = readGitBlob(context.base, "package.json", context.cwd);
  const headContent = readGitBlob(context.head, "package.json", context.cwd);
  return rootPackageJsonAffects({ baseContent, headContent, relevantScripts });
}
// SCIENT-FORK:END
