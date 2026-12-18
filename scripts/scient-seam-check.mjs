import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

// Only CLI/schema differences live here. Ownership and integration locators remain
// in the existing manifests, not in a second alignment policy registry.
const definitions = {
  onboarding: { schema: 2, signals: "onboardingDiffSignals" },
  skills: { schema: 1, signals: "skillDiffSignals" },
  analysis: { schema: 2, signals: "analysisDiffSignals" },
  latex: { schema: 2, signals: "latexDiffSignals" },
  omp: { schema: 2, signals: "ompDiffSignals" },
  extensions: { schema: 2, signals: "extensionsDiffSignals" },
  accounts: { schema: 2, signals: "accountsDiffSignals" },
  "side-panel": { schema: 2, signals: "sidePanelDiffSignals" },
};

function git(cwd, args, env = process.env) {
  return NodeChildProcess.execFileSync("git", ["--literal-pathspecs", ...args], {
    cwd,
    env,
    encoding: "utf8",
    maxBuffer: 256 * 1024 * 1024,
    stdio: ["ignore", "pipe", "pipe"],
  });
}

function parseArgs(argv) {
  const args = {};
  for (let i = 0; i < argv.length; i += 1) {
    const key = argv[i];
    if (key === "--") continue;
    if (!["--base", "--head", "--snapshot", "--upstream-ref", "--format", "--seam"].includes(key)) {
      throw new Error(`Unsupported argument: ${key}`);
    }
    const value = argv[++i];
    if (!value || value.startsWith("--") || Object.hasOwn(args, key)) {
      throw new Error(`Missing value or duplicate argument: ${key}`);
    }
    args[key] = value;
  }
  if (args["--head"] && (!args["--base"] || args["--snapshot"])) {
    throw new Error("--head requires --base and cannot be combined with --snapshot");
  }
  if (args["--snapshot"] && !["index", "working-tree"].includes(args["--snapshot"])) {
    throw new Error("--snapshot must be index or working-tree");
  }
  if (args["--format"] && !["text", "json"].includes(args["--format"])) {
    throw new Error("--format must be text or json");
  }
  return args;
}

const commit = (run, ref) =>
  run(["rev-parse", "--verify", "--end-of-options", `${ref}^{commit}`]).trim();
const read = (run, tree, path) => run(["show", `${tree}:${path}`]);
const treePaths = (run, tree) =>
  new Set(run(["ls-tree", "-r", "--name-only", "-z", tree]).split("\0").filter(Boolean));
const inside = (path, root) => path === root || path.startsWith(`${root}/`);
const exists = (paths, path) => [...paths].some((entry) => inside(entry, path));
const validPath = (path) =>
  typeof path === "string" &&
  path.length > 0 &&
  path !== "." &&
  path !== ".." &&
  !path.startsWith("/") &&
  !path.startsWith("../") &&
  !path.includes("\\") &&
  !path.includes("\0") &&
  NodePath.posix.normalize(path) === path;

function snapshot(run, mode, env, resources) {
  if (run(["ls-files", "--unmerged", "-z"])) {
    throw new Error("Unresolved index conflicts: finish resolving them before seam verification");
  }
  const objects = run(["rev-parse", "--path-format=absolute", "--git-path", "objects"]).trim();
  const index = run(["rev-parse", "--path-format=absolute", "--git-path", "index"]).trim();
  resources.directory = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "scient-seam-snapshot-"));
  env.GIT_INDEX_FILE = NodePath.join(resources.directory, "index");
  env.GIT_OBJECT_DIRECTORY = NodePath.join(resources.directory, "objects");
  NodeFS.mkdirSync(env.GIT_OBJECT_DIRECTORY);
  env.GIT_ALTERNATE_OBJECT_DIRECTORIES = [
    JSON.stringify(objects),
    env.GIT_ALTERNATE_OBJECT_DIRECTORIES,
  ]
    .filter(Boolean)
    .join(NodePath.delimiter);
  // All object/index writes remain private, including write-tree. Keep the
  // objects alive until every check finishes, then dispose them in finally.
  if (NodeFS.existsSync(index)) {
    // A newer index timestamp can hide same-size edits with matching cached stats.
    // Whole seconds from the exact nanosecond time never move it forward.
    const indexTime = Number(NodeFS.statSync(index, { bigint: true }).mtimeNs / 1_000_000_000n);
    NodeFS.copyFileSync(index, env.GIT_INDEX_FILE);
    NodeFS.utimesSync(env.GIT_INDEX_FILE, indexTime, indexTime);
  } else run(["read-tree", "--empty"]);
  if (mode === "working-tree") run(["add", "--all", "--", "."]);
  return run(["write-tree"]).trim();
}

function context(cwd, args, resources) {
  const root = git(cwd, ["rev-parse", "--show-toplevel"]).trim();
  const env = { ...process.env };
  const stats = { gitCommands: 1, diffBatches: 0 };
  const run = (params) => {
    stats.gitCommands += 1;
    return git(root, params, env);
  };
  const base = args["--base"] ? commit(run, args["--base"]) : null;
  const head = args["--head"] ? commit(run, args["--head"]) : null;
  const mode = head ? "commit" : (args["--snapshot"] ?? "working-tree");
  const tree = head
    ? run(["rev-parse", `${head}^{tree}`]).trim()
    : snapshot(run, mode, env, resources);
  const upstreamRef =
    args["--upstream-ref"] ?? JSON.parse(read(run, tree, "upstream-state.json")).integrationBase;
  if (typeof upstreamRef !== "string" || !upstreamRef) {
    throw new Error("Supply --upstream-ref or a valid integrationBase in the inspected snapshot");
  }
  const upstream = commit(run, upstreamRef);
  const paths = treePaths(run, tree);
  const basePaths = base ? treePaths(run, base) : new Set();
  const upstreamPaths = treePaths(run, upstream);
  // No rename heuristic: both sides of a move, plus deletions and type changes,
  // must be considered. NUL delimiters preserve spaces and unusual filenames.
  const changed = base
    ? run(["diff", "--no-renames", "--name-only", "-z", base, tree, "--"])
        .split("\0")
        .filter(Boolean)
    : [];
  const references = changed.filter((path) => path.startsWith(".repos/"));
  return {
    run,
    stats,
    base,
    head,
    mode,
    tree,
    upstream,
    paths,
    basePaths,
    upstreamPaths,
    changed,
    references,
  };
}

function readDiffs(ctx) {
  const result = new Map();
  const paths = ctx.changed.filter((path) => !path.startsWith(".repos/"));
  // Bounded argv and output, one read per batch shared across all four checks.
  // Raw NUL-delimited paths avoid parsing Git's quoted display filenames.
  for (let i = 0; i < paths.length; i += 64) {
    ctx.stats.diffBatches += 1;
    const output = ctx.run([
      "diff",
      "--raw",
      "-z",
      "--patch",
      "--no-ext-diff",
      "--no-textconv",
      "--no-color",
      "--no-renames",
      "--unified=0",
      ctx.base,
      ctx.tree,
      "--",
      ...paths.slice(i, i + 64),
    ]);
    const boundary = output.indexOf("\0\0");
    if (boundary < 0) throw new Error("Unable to decode batched Git diff");
    const records = output.slice(0, boundary).split("\0");
    const patches = output.slice(boundary + 2).split(/(?=^diff --git )/mu);
    if (records.length % 2 !== 0 || !patches.every((patch) => patch.startsWith("diff --git ")))
      throw new Error("Incomplete batched Git diff");
    let patchIndex = 0;
    for (let j = 0; j < records.length; j += 2) {
      const typeChange = /^:(\d{6}) (\d{6}) [0-9a-f]+ [0-9a-f]+ T$/u.exec(records[j]);
      const count = typeChange ? 2 : 1;
      const sections = patches.slice(patchIndex, patchIndex + count);
      // A raw T record has one path but Git emits a deletion and an addition.
      // Retain both so removed signals are audited too, without consuming the
      // following file's patch. Filenames still come only from the raw records.
      if (
        sections.length !== count ||
        (typeChange &&
          (!sections[0].includes(`\ndeleted file mode ${typeChange[1]}\n`) ||
            !sections[1].includes(`\nnew file mode ${typeChange[2]}\n`)))
      )
        throw new Error("Incomplete batched Git diff");
      result.set(records[j + 1], sections.join(""));
      patchIndex += count;
    }
    if (patchIndex !== patches.length) throw new Error("Incomplete batched Git diff");
  }
  return result;
}

function supportingPath(path, name) {
  if (
    /(^|\/)(__tests__\/|[^/]+\.(test|spec)\.[cm]?[jt]sx?$)/u.test(path) ||
    path.endsWith(".md") ||
    // A vendored API schema describes another service; its words are not Scient seams.
    /(^|\/)schema\/[^/]+\.graphql$/u.test(path) ||
    // Generated translation catalogs hold UI text keyed by hash; their source strings are audited.
    /^apps\/[a-z]+\/src\/i18n\/translations\/[^/]+\.json$/u.test(path) ||
    /^scient-[a-z0-9-]+-seams\.json$/u.test(path) ||
    // Lint allowlists name files by path; each named file is audited on its own.
    /^oxlint-plugin-t3code\/[^/]+-allowlist\.json$/u.test(path) ||
    /^scripts\/verify-scient-[a-z0-9-]+-seams\.mjs$/u.test(path) ||
    path === "scripts/scient-seam-check.mjs"
  )
    return true;
  // Preserve the existing checks' package/workflow exclusions.
  if (name === "onboarding") return path === "package.json";
  return (
    path.endsWith("package.json") ||
    path.endsWith("pnpm-lock.yaml") ||
    (["analysis", "latex"].includes(name) && path.startsWith(".github/"))
  );
}

function refinementSource(diff, additionsOnly) {
  const lines = [];
  let inHunk = false;
  for (const line of diff.split("\n")) {
    if (line.startsWith("diff --git ")) inHunk = false;
    else if (line.startsWith("@@ ")) {
      inHunk = true;
      const declaration = /^@@ -\d+(?:,\d+)? \+\d+(?:,\d+)? @@ ?(.*)$/u.exec(line)?.[1];
      if (!additionsOnly && declaration) lines.push(declaration);
    } else if (inHunk && (line.startsWith("+") || (!additionsOnly && line.startsWith("-"))))
      lines.push(line);
  }
  return lines.join("\n");
}

function diffMatchers(manifests, signalKey, manifestPath) {
  const matchers = new Map();
  for (const manifest of manifests) {
    const signals = manifest[signalKey];
    const refinements =
      manifest.diffSignalRefinements === undefined ? [] : manifest.diffSignalRefinements;
    if (
      !Array.isArray(signals) ||
      !signals.every((signal) => typeof signal === "string" && signal.length > 0) ||
      !Array.isArray(refinements)
    )
      throw new Error(`Invalid diff signals in ${manifestPath}`);
    for (const signal of signals) {
      if (!matchers.has(signal))
        matchers.set(signal, { signal: new RegExp(signal, "u"), refinements: [] });
    }
    for (const rule of refinements) {
      if (
        !rule ||
        !signals.includes(rule.signal) ||
        typeof rule.changed !== "string" ||
        rule.changed.length === 0 ||
        (rule.fileContext !== undefined &&
          (typeof rule.fileContext !== "string" || rule.fileContext.length === 0)) ||
        Object.keys(rule).some((key) => !["signal", "changed", "fileContext"].includes(key))
      )
        throw new Error(`Invalid diffSignalRefinements in ${manifestPath}`);
      matchers.get(rule.signal).refinements.push({
        changed: new RegExp(rule.changed, "u"),
        fileContext: rule.fileContext === undefined ? null : new RegExp(rule.fileContext, "u"),
      });
    }
  }
  return [...matchers.values()];
}

function check(name, ctx) {
  const manifestPath = `scient-${name}-seams.json`;
  const definition = definitions[name];
  const findings = [];
  const report = (kind, message) => findings.push({ kind, message });
  const manifest = JSON.parse(read(ctx.run, ctx.tree, manifestPath));
  const roots = manifest.ownedRoots;
  const files = manifest.ownedFiles;
  const mounts = manifest.upstreamMounts;
  // Optional: Scient-owned files another seam (or shared Scient code) owns,
  // where this seam only mounts an anchored integration point.
  const scientMounts = manifest.scientMounts ?? [];
  const isMount = (mount) => mount && typeof mount.anchor === "string" && mount.anchor.length > 0;
  if (
    manifest.schemaVersion !== definition.schema ||
    manifest.owner !== "ScientFactory" ||
    !Array.isArray(roots) ||
    !Array.isArray(files) ||
    !Array.isArray(mounts) ||
    !Array.isArray(scientMounts) ||
    !Array.isArray(manifest[definition.signals]) ||
    !manifest[definition.signals].every(
      (signal) => typeof signal === "string" && signal.length > 0,
    ) ||
    !mounts.every(isMount) ||
    !scientMounts.every(isMount)
  ) {
    return {
      name,
      status: "failed",
      findings: [{ kind: "failed", message: `Invalid ${manifestPath} schema or owner` }],
    };
  }
  const allPaths = [
    ...roots,
    ...files,
    ...mounts.map((mount) => mount.path),
    ...scientMounts.map((mount) => mount.path),
  ];
  if (!allPaths.every(validPath) || new Set(allPaths).size !== allPaths.length) {
    return {
      name,
      status: "failed",
      findings: [{ kind: "failed", message: `Invalid or duplicate path in ${manifestPath}` }],
    };
  }
  const signalManifests = [manifest];
  // A reviewed relocation removes the old declaration. Still recognize that
  // old path when auditing its removal, without retaining a dead mount forever.
  let previousRoots = [];
  let previousFiles = [];
  if (ctx.base && ctx.basePaths.has(manifestPath)) {
    const previous = JSON.parse(read(ctx.run, ctx.base, manifestPath));
    previousRoots = previous.ownedRoots;
    previousFiles = [
      ...previous.ownedFiles,
      ...previous.upstreamMounts.map((mount) => mount.path),
      ...(previous.scientMounts ?? []).map((mount) => mount.path),
    ];
    if (![...previousRoots, ...previousFiles].every(validPath))
      throw new Error(`Invalid base paths in ${manifestPath}`);
    signalManifests.push(previous);
  }
  // Retain base signals and refinement alternatives, including when the current
  // manifest removes one. A refinement applies only to its named signal.
  const matchers = diffMatchers(signalManifests, definition.signals, manifestPath);
  for (const path of [...roots, ...files]) {
    if (!(files.includes(path) ? ctx.paths.has(path) : exists(ctx.paths, path)))
      report("review-needed", `Owned path missing: ${path}`);
    if (exists(ctx.upstreamPaths, path))
      report("review-needed", `Owned path exists upstream; reconcile classification: ${path}`);
  }
  for (const mount of mounts) {
    if (!ctx.paths.has(mount.path)) {
      report("review-needed", `Mount missing: ${mount.path}`);
    } else if (!read(ctx.run, ctx.tree, mount.path).includes(mount.anchor)) {
      report("review-needed", `Mount ${mount.path} missing locator: ${mount.anchor}`);
    }
    if (!ctx.upstreamPaths.has(mount.path)) {
      report("review-needed", `Mount absent at frozen upstream: ${mount.path}`);
    }
  }
  for (const mount of scientMounts) {
    if (!ctx.paths.has(mount.path)) {
      report("review-needed", `Scient mount missing: ${mount.path}`);
    } else if (!read(ctx.run, ctx.tree, mount.path).includes(mount.anchor)) {
      report("review-needed", `Scient mount ${mount.path} missing locator: ${mount.anchor}`);
    }
    if (ctx.upstreamPaths.has(mount.path)) {
      report("review-needed", `Scient mount exists upstream; use an upstream mount: ${mount.path}`);
    }
  }
  for (const path of ctx.changed) {
    if (
      allPaths.includes(path) ||
      roots.some((root) => inside(path, root)) ||
      supportingPath(path, name) ||
      path.startsWith(".repos/")
    )
      continue;
    const diff = ctx.diffs.get(path);
    if (diff === undefined) throw new Error(`Missing diff for ${path}`);
    const previouslyClassified =
      previousFiles.includes(path) || previousRoots.some((root) => inside(path, root));
    const inspectedDiff = previouslyClassified
      ? diff
          .split("\n")
          .filter((line) => line.startsWith("+") && !line.startsWith("+++"))
          .join("\n")
      : diff;
    let changedLines;
    let fileContext;
    const matches = matchers.some(({ signal, refinements }) => {
      if (!signal.test(inspectedDiff)) return false;
      if (!refinements.length) return true;
      changedLines ??= refinementSource(diff, previouslyClassified);
      return refinements.some((rule) => {
        if (!rule.changed.test(changedLines)) return false;
        if (!rule.fileContext) return true;
        // An unchanged import, or a namespace removed with its last usage, still
        // identifies the boundary. Read both immutable versions, not live files.
        fileContext ??= [
          ctx.basePaths.has(path) ? read(ctx.run, ctx.base, path) : "",
          ctx.paths.has(path) ? read(ctx.run, ctx.tree, path) : "",
        ].join("\n");
        return rule.fileContext.test(fileContext);
      });
    });
    if (matches) {
      report("review-needed", `Changed path is not classified in ${manifestPath}: ${path}`);
    }
  }
  return {
    name,
    status: findings.length ? "review-needed" : "passed",
    manifestChanged: ctx.changed.includes(manifestPath),
    findings,
  };
}

// A test declaration's literal title: `it(`, `test(`, modifiers such as `it.effect(`,
// `it.skipIf(cond)(` or a multiline `it.for([...])(`, and a title the formatter wraps
// onto the next line. A title held in a variable, or new cases added to an existing
// `.each` table, are out of reach of this text scan; review catches those.
const testDeclaration =
  /^[ \t]*(?:it|test)(?:\.\w+(?:<(?:[^<>()\n]|<[^<>()\n]*>)*>)?(?:\((?:[^()]|\([^()]*\))*\))?)*\(\s*(["'`])((?:\\.|(?!\1)[^\\])*?)\1/gmu;
const t3TestFile = (path) => /(^|\/)(__tests__\/.+|[^/]+\.(test|spec))\.[cm]?[jt]sx?$/u.test(path);
// A marker is a comment line that starts with it, as every region in T3's test files
// is written, and counts only as a START…END pair: an unclosed START marks nothing.
const forkMarker = /^[ \t]*(?:\/\/|\/\*|\{\/\*|\*)[ \t]*SCIENT-FORK:(START|END)\b/u;

function markedLines(lines) {
  const open = [];
  const marked = new Set();
  for (const [index, text] of lines.entries()) {
    const type = forkMarker.exec(text)?.[1];
    if (type === "START") open.push(index);
    else if (type === "END" && open.length) {
      const from = open.pop();
      for (let line = from; line <= index; line += 1) marked.add(line);
    }
  }
  return marked;
}

function testTitles(source) {
  const marked = markedLines(source.split("\n"));
  const titles = [];
  let line = 0;
  let scanned = 0;
  for (const match of source.matchAll(testDeclaration)) {
    for (; scanned < match.index; scanned += 1) if (source[scanned] === "\n") line += 1;
    // `it.layer(layer)("name", (it) => …)` names a suite, not a test.
    if (/^\s*it\.layer\b/u.test(match[0])) continue;
    titles.push({ title: match[2], marked: marked.has(line) });
  }
  return titles;
}

const countTitles = (titles) => {
  const counts = new Map();
  for (const { title } of titles) counts.set(title, (counts.get(title) ?? 0) + 1);
  return counts;
};

// A Scient test goes in the `.scient.` sibling, or in a SCIENT-FORK region when it
// needs the file's private helpers. Counted per title, line-based; each expected test
// the change drops offsets one new title, as a retitle.
function testPlacement(ctx) {
  const findings = [];
  if (!ctx.base) return { name: "test-placement", status: "passed", findings };
  const titlesAt = (tree, paths, path) =>
    countTitles(paths.has(path) ? testTitles(read(ctx.run, tree, path)) : []);
  // The base's own upstream tells Scient's tests in the base from T3's.
  const baseUpstream = ctx.basePaths.has("upstream-state.json")
    ? commit(ctx.run, JSON.parse(read(ctx.run, ctx.base, "upstream-state.json")).integrationBase)
    : ctx.upstream;
  const baseUpstreamPaths =
    baseUpstream === ctx.upstream ? ctx.upstreamPaths : treePaths(ctx.run, baseUpstream);
  // An alignment merges T3 before it records the new boundary: a merge parent in official
  // T3 history (the ref CI verifies provenance against, or a local upstream ref) is T3's.
  const tip = ctx.head ?? commit(ctx.run, "HEAD");
  const official = ["refs/remotes/upstream-verification/main", "refs/remotes/upstream/main"]
    .map((ref) => {
      try {
        return commit(ctx.run, ref);
      } catch {
        return null;
      }
    })
    .filter((sha) => sha !== null);
  const isAncestor = (ancestor, descendant) => {
    try {
      ctx.run(["merge-base", "--is-ancestor", ancestor, descendant]);
      return true;
    } catch {
      return false;
    }
  };
  let upstream = ctx.upstream;
  const merges = official.length
    ? ctx.run(["rev-list", "--merges", "--parents", `${ctx.base}..${tip}`]).split("\n")
    : [];
  for (const line of merges) {
    for (const parent of line.split(" ").slice(1))
      if (official.some((ref) => isAncestor(parent, ref)) && isAncestor(upstream, parent))
        upstream = parent;
  }
  const upstreamPaths =
    upstream === ctx.upstream ? ctx.upstreamPaths : treePaths(ctx.run, upstream);
  for (const path of ctx.changed) {
    if (
      path.startsWith(".repos/") ||
      !t3TestFile(path) ||
      !upstreamPaths.has(path) ||
      !ctx.paths.has(path)
    )
      continue;
    const headTests = testTitles(read(ctx.run, ctx.tree, path));
    const head = countTitles(headTests);
    const headUnmarked = countTitles(headTests.filter(({ marked }) => !marked));
    const baseTests = ctx.basePaths.has(path) ? testTitles(read(ctx.run, ctx.base, path)) : [];
    const base = countTitles(baseTests);
    const baseUnmarked = countTitles(baseTests.filter(({ marked }) => !marked));
    const previous = titlesAt(baseUpstream, baseUpstreamPaths, path);
    const t3 = titlesAt(upstream, upstreamPaths, path);
    const added = [];
    let dropped = 0;
    for (const title of new Set([...head.keys(), ...base.keys(), ...t3.keys()])) {
      const [h, hU, b, bU, p, u] = [head, headUnmarked, base, baseUnmarked, previous, t3].map(
        (m) => m.get(title) ?? 0,
      );
      // Unmarked occurrences beyond what the base had unmarked or T3 has now are new.
      const extra = hU - Math.max(bU, u);
      for (let i = 0; i < extra; i += 1) added.push(title);
      // Only an unmarked test this change drops offsets one: the base's T3 tests T3
      // still has, tests T3 added since the base, and Scient's own.
      const expected = (n) => Math.min(n, p, u) + Math.max(0, u - p) + Math.max(0, n - p);
      dropped += Math.min(Math.max(0, expected(b) - h), Math.max(0, expected(bU) - hU));
    }
    if (added.length > dropped) {
      findings.push({
        kind: "review-needed",
        message: `${added.length - dropped} new test(s) in T3's test file outside a SCIENT-FORK:START/END region; put them in the .scient. sibling: ${path}: ${dropped ? "candidates " : ""}${added.map((title) => JSON.stringify(title)).join(", ")}`,
      });
    }
  }
  return { name: "test-placement", status: findings.length ? "review-needed" : "passed", findings };
}

// Public for fixture-based tests and other maintainer tooling. No output, fetch,
// branch movement, checkout change, or persistent receipt/cache is performed.
export function inspectScientSeams(
  argv = [],
  { cwd = process.cwd(), names = [...Object.keys(definitions), "test-placement"] } = {},
) {
  let ctx;
  const resources = { directory: null };
  try {
    const args = parseArgs(argv);
    ctx = context(cwd, args, resources);
    ctx.diffs = readDiffs(ctx);
    // `--seam <name>` runs one seam's check alone, as the per-seam package scripts do.
    const checks = (args["--seam"] ? [args["--seam"]] : names).map((name) => {
      try {
        if (name === "test-placement") return testPlacement(ctx);
        if (!Object.hasOwn(definitions, name)) throw new Error(`Unknown seam: ${name}`);
        return check(name, ctx);
      } catch (error) {
        return {
          name,
          status: "unavailable",
          findings: [{ kind: "unavailable", message: error.message }],
        };
      }
    });
    return {
      scope:
        "seam locators, changed-path classification and test placement, not behavioral or ancestry proof",
      context: {
        base: ctx.base,
        head: ctx.head,
        snapshot: ctx.mode,
        tree: ctx.tree,
        upstream: ctx.upstream,
      },
      coverage: ctx.base ? "changed-paths" : "inventory-only (no diff audited)",
      changedPaths: ctx.changed,
      referencePaths: ctx.references,
      stats: ctx.stats,
      checks,
    };
  } catch (error) {
    return {
      checks: [
        {
          name: "context",
          status: "unavailable",
          findings: [{ kind: "unavailable", message: error.message }],
        },
      ],
    };
  } finally {
    if (resources.directory) NodeFS.rmSync(resources.directory, { recursive: true, force: true });
  }
}

export function runScientSeams(argv = process.argv.slice(2), options) {
  const result = inspectScientSeams(argv, options);
  if (argv[argv.indexOf("--format") + 1] === "json" && argv.includes("--format")) {
    process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
  } else {
    if (result.context) {
      process.stdout.write(
        `${result.coverage}; ${result.context.snapshot} tree ${result.context.tree}; base ${result.context.base ?? "none"}; upstream ${result.context.upstream}\n`,
      );
      process.stdout.write(`${result.scope}\n`);
      process.stdout.write(
        `${result.referencePaths.length} reference-snapshot paths listed separately, not product-seam audited; ${result.stats.diffBatches} diff batches, ${result.stats.gitCommands} Git commands\n`,
      );
    }
    for (const check of result.checks) {
      process.stdout.write(`${check.name}: ${check.status}\n`);
      if (check.manifestChanged)
        process.stdout.write(
          "  Manifest changed: review classification changes and behavioral evidence.\n",
        );
      for (const finding of check.findings) process.stdout.write(`  ${finding.message}\n`);
    }
  }
  if (result.checks.some((check) => check.status !== "passed")) process.exitCode = 1;
  return result;
}

if (import.meta.main) runScientSeams();
