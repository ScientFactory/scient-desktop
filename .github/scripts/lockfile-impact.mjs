// SCIENT-FORK:START — zero-dependency, fail-closed lockfile and root-manifest impact helpers.
import * as NodeChildProcess from "node:child_process";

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
 * Compute workspace directory closure (`dir` strings like `apps/server`, `packages/shared`)
 * reachable from `rootNames` via declared workspace dependencies. Optionally includes
 * build-only deps (e.g. `t3` bundles `@t3tools/web`). Returns null if any root is unknown.
 */
export function workspaceClosureDirs(rootNames, packages, { includeBuildOnly = {} } = {}) {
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
  return [...visited].map((name) => byName.get(name).dir).sort();
}

function unquoteYamlKey(raw) {
  const trimmed = raw.trim();
  if (trimmed.length >= 2 && trimmed.startsWith("'") && trimmed.endsWith("'")) {
    return trimmed.slice(1, -1).replaceAll("''", "'");
  }
  if (trimmed.length >= 2 && trimmed.startsWith('"') && trimmed.endsWith('"')) {
    try {
      return JSON.parse(trimmed);
    } catch {
      return trimmed.slice(1, -1);
    }
  }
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
  // Drop empty preface before an initial `---`.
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
      const key = unquoteYamlKey(line.slice(0, colon));
      const rest = line.slice(colon + 1).trim();
      if (sections.has(key)) return null;
      if (key === "lockfileVersion") {
        if (unquoteYamlKey(rest) !== "9.0") return null;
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
 * pnpm for keys exceeding 1024 bytes. Returns null on unexpected structure.
 */
function parseIndentedMap(sectionText) {
  if (typeof sectionText !== "string") return new Map();
  const lines = sectionText.split("\n");
  const header = lines[0]?.trim() ?? "";
  if (header.endsWith(": {}")) return new Map();
  const entries = new Map();
  let key = null;
  let block = [];

  for (let i = 1; i < lines.length; i++) {
    const line = lines[i];
    if (line.trim() === "" || line.trimStart().startsWith("#")) {
      if (key !== null) block.push(line);
      continue;
    }
    if (line.startsWith("  ? ")) {
      if (key !== null) entries.set(key, block.join("\n").trimEnd());
      key = unquoteYamlKey(line.slice(4));
      block = [line];
      const next = lines[i + 1];
      if (typeof next !== "string" || (!next.startsWith("  :") && next !== "  :")) return null;
      i++;
      block.push(next);
    } else if (line.startsWith("  ") && !line.startsWith("   ")) {
      const trimmed = line.slice(2);
      const match = /^('(?:''|[^'])*'|"(?:\\.|[^"])*"|[^:]+):(.*)$/.exec(trimmed);
      if (!match) return null;
      if (key !== null) entries.set(key, block.join("\n").trimEnd());
      key = unquoteYamlKey(match[1]);
      block = [line];
    } else if (line.startsWith("    ")) {
      if (key === null) return null;
      block.push(line);
    } else {
      return null;
    }
  }
  if (key !== null) entries.set(key, block.join("\n").trimEnd());
  return entries;
}

/** Extract direct resolved `(name, version)` npm deps from an `importers` entry block. */
function parseImporterDeps(entryText) {
  const deps = [];
  const lines = entryText.split("\n");
  let inDepGroup = false;
  let currentPkg = null;

  for (let i = 1; i < lines.length; i++) {
    const line = lines[i];
    if (line.trim() === "") continue;
    if (line.startsWith("    ") && !line.startsWith("     ")) {
      const group = unquoteYamlKey(line.slice(4).replace(/:.*$/, ""));
      inDepGroup =
        group === "dependencies" ||
        group === "devDependencies" ||
        group === "optionalDependencies" ||
        group === "peerDependencies";
      currentPkg = null;
    } else if (inDepGroup && line.startsWith("      ") && !line.startsWith("       ")) {
      const trimmed = line.slice(6);
      const match = /^('(?:''|[^'])*'|"(?:\\.|[^"])*"|[^:]+):(.*)$/.exec(trimmed);
      if (!match) return null;
      currentPkg = unquoteYamlKey(match[1]);
    } else if (inDepGroup && currentPkg !== null && line.startsWith("        ")) {
      const trimmed = line.slice(8);
      if (trimmed.startsWith("version:")) {
        const version = unquoteYamlKey(trimmed.slice("version:".length));
        deps.push({ name: currentPkg, version });
      }
    }
  }
  return deps;
}

/** Extract transitive `(name, version)` deps from a `snapshots` entry block. */
function parseSnapshotDeps(entryText) {
  const deps = [];
  const lines = entryText.split("\n");
  let inDepGroup = false;

  for (let i = 1; i < lines.length; i++) {
    const line = lines[i];
    if (line.trim() === "") continue;
    // Explicit `? key` / `: dependencies:` entries carry the first group on the `: ` line at indent 2.
    if (line.startsWith("  : ")) {
      const rest = line.slice(4).trim();
      const colon = rest.indexOf(":");
      if (colon > 0) {
        const group = unquoteYamlKey(rest.slice(0, colon));
        const after = rest.slice(colon + 1).trim();
        inDepGroup =
          (group === "dependencies" || group === "optionalDependencies") && after !== "{}";
      }
      continue;
    }
    if (line.startsWith("    ") && !line.startsWith("     ")) {
      const trimmed = line.slice(4);
      const colon = trimmed.indexOf(":");
      if (colon <= 0) return null;
      const group = unquoteYamlKey(trimmed.slice(0, colon));
      const rest = trimmed.slice(colon + 1).trim();
      inDepGroup = (group === "dependencies" || group === "optionalDependencies") && rest !== "{}";
    } else if (inDepGroup && line.startsWith("      ") && !line.startsWith("       ")) {
      const trimmed = line.slice(6);
      const match = /^('(?:''|[^'])*'|"(?:\\.|[^"])*"|[^:]+):(.*)$/.exec(trimmed);
      if (!match) return null;
      const name = unquoteYamlKey(match[1]);
      const version = unquoteYamlKey(match[2]);
      if (version) deps.push({ name, version });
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
  const snapshotKeys = new Set();
  const packageKeys = new Set();
  const queue = [];

  for (const importer of targetImporters) {
    const entry = parsed.importers.get(importer);
    if (entry === undefined) continue;
    const deps = parseImporterDeps(entry);
    if (deps === null) return null;
    for (const { name, version } of deps) {
      const snapKey = snapshotKeyFor(name, version);
      if (snapKey !== null) queue.push(snapKey);
    }
  }

  while (queue.length > 0) {
    const snapKey = queue.shift();
    if (snapshotKeys.has(snapKey)) continue;
    const snapEntry = parsed.snapshots.get(snapKey);
    if (snapEntry === undefined) {
      // Unresolved snapshot reference: fail closed rather than assuming safety.
      return null;
    }
    snapshotKeys.add(snapKey);
    const pkgKey = packageKeyFromSnapshot(snapKey);
    if (parsed.packages.has(pkgKey)) packageKeys.add(pkgKey);
    else return null;
    const deps = parseSnapshotDeps(snapEntry);
    if (deps === null) return null;
    for (const { name, version } of deps) {
      const nextKey = snapshotKeyFor(name, version);
      if (nextKey !== null && !snapshotKeys.has(nextKey)) queue.push(nextKey);
    }
  }
  return { snapshotKeys, packageKeys };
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

  // Every target importer must exist identically in base and head.
  for (const importer of targetImporters) {
    if (base.importers.get(importer) !== head.importers.get(importer)) return true;
  }

  // Every reachable snapshot and package entry must be identical in base and head.
  const baseClosure = collectClosure(base, targetImporters);
  const headClosure = collectClosure(head, targetImporters);
  if (!baseClosure || !headClosure) return true;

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

/**
 * Returns true if root `package.json` changed outside non-relevant `scripts` entries.
 * Any change to `engines`, `packageManager`, `dependencies`, `devDependencies`, `overrides`,
 * `pnpm`, or any script matching `relevantScripts` returns true. Strictly fail-closed.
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
  const scriptNames = new Set([...Object.keys(baseScripts), ...Object.keys(headScripts)]);
  for (const name of scriptNames) {
    if (baseScripts[name] !== headScripts[name] && relevantScripts(name)) return true;
  }
  return false;
}
// SCIENT-FORK:END
