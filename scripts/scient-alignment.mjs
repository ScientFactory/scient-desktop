#!/usr/bin/env node

import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeUtil from "node:util";
import { carryForward, retentionReport } from "./scient-alignment-retention.mjs";

import {
  LOG_NAME as CATALOG_LOG,
  driverConfig as catalogDriverConfig,
  reportCatalogs,
  writeSourceTexts,
} from "./merge-i18n-catalogs.ts";

const { replacements } = JSON.parse(
  NodeFS.readFileSync(new URL("./scient-replaced-upstream-paths.json", import.meta.url), "utf8"),
);
// `review` globs find the commits to check and new files to classify; only `remove` files are deleted.
const reviewPathspecs = (replacement) => replacement.review.map((pattern) => `:(glob)${pattern}`);
const reviewPattern = (replacement) =>
  new RegExp(
    `^(?:${replacement.review
      .map((pattern) => pattern.replace(/[.+?^${}()|[\]\\]/gu, "\\$&").replaceAll("*", "[^/]*"))
      .join("|")})$`,
    "u",
  );
const removedPaths = new Set(replacements.flatMap((replacement) => replacement.remove));
/** Incoming paths under a replaced area that `remove` does not list: a person classifies each. */
const unclassifiedPaths = (paths) =>
  paths.filter(
    (path) =>
      !removedPaths.has(path) &&
      replacements.some((replacement) => reviewPattern(replacement).test(path)),
  );
const git = (cwd, args, options = {}) => {
  const result = NodeChildProcess.spawnSync("git", args, {
    cwd,
    env: options.env ?? process.env,
    encoding: "utf8",
    maxBuffer: 64 * 1024 * 1024,
  });
  if (result.error) throw result.error;
  if (result.status !== 0 && !(options.allowConflict && result.status === 1)) {
    throw new Error((result.stderr || result.stdout || `git ${args[0]} failed`).trim());
  }
  return result;
};
const output = (cwd, args, options) => git(cwd, args, options).stdout.trim();
const isAncestor = (cwd, older, newer) =>
  git(cwd, ["merge-base", "--is-ancestor", older, newer], { allowConflict: true }).status === 0;
const nulPaths = (value) => value.split("\0").filter(Boolean);
const isImplementationPath = (path) => !/\.(test|spec)\.[cm]?[jt]sx?$/u.test(path);

/** Incoming commits in `from..to` touching each T3 area Scient replaced: the behaviour checklist. */
export function replacedPathCommits(root, from, to) {
  return replacements
    .map((replacement) => ({
      id: replacement.id,
      title: replacement.title,
      scient: replacement.scient,
      check: replacement.check,
      commits: output(root, [
        "log",
        "--reverse",
        "--format=%h %s",
        `${from}..${to}`,
        "--",
        ...reviewPathspecs(replacement),
      ])
        .split("\n")
        .filter(Boolean),
    }))
    .filter((entry) => entry.commits.length > 0);
}

/**
 * Keeps `remove` files (scient-replaced-upstream-paths.json) deleted in the upstream merge: Scient's
 * modify/delete conflicts and files T3 adds back, only while staged and working copy are exactly
 * T3's version; anything else is kept with a reason. Also lists unlisted incoming review matches.
 */
export function resolveReplacedPaths(worktree) {
  if (
    git(worktree, ["rev-parse", "-q", "--verify", "MERGE_HEAD"], { allowConflict: true }).status
  ) {
    throw new Error("No merge in progress");
  }
  const object = (spec) => {
    const result = git(worktree, ["rev-parse", "-q", "--verify", spec], { allowConflict: true });
    return result.status === 0 ? result.stdout.trim() : undefined;
  };
  const fileMode = output(worktree, ["config", "--type=bool", "--default=true", "core.filemode"]);
  /** Why the working copy is not exactly `entry` (mode and blob); undefined when it is or is gone. */
  const workingDiffers = (path, entry) => {
    let stat;
    try {
      stat = NodeFS.lstatSync(NodePath.join(worktree, path));
    } catch (error) {
      if (error.code === "ENOENT") return undefined;
      throw error;
    }
    if (!stat.isFile()) return "not a regular file in the working copy";
    if (fileMode === "true" && ((stat.mode & 0o100) !== 0) !== (entry.mode === "100755")) {
      return "file mode changed in the working copy";
    }
    if (output(worktree, ["hash-object", "--", path]) !== entry.oid) {
      return "edited in the working copy";
    }
    return undefined;
  };
  const removed = [];
  const kept = [];
  for (const path of removedPaths) {
    const pathspec = `:(literal)${path}`;
    const [incomingEntry] = nulPaths(
      git(worktree, ["ls-tree", "-z", "MERGE_HEAD", "--", pathspec]).stdout,
    ).map((entry) => {
      const [mode, , oid] = entry.split("\t")[0].split(" ");
      return { mode, oid };
    });
    const stages = new Map(
      nulPaths(git(worktree, ["ls-files", "-s", "-z", "--", pathspec]).stdout).map((entry) => {
        const [mode, oid, stage] = entry.split("\t")[0].split(" ");
        return [stage, { mode, oid }];
      }),
    );
    if (stages.size === 0) continue;
    const sameAsIncoming = (entry) =>
      entry.oid === incomingEntry?.oid && entry.mode === incomingEntry?.mode;
    let reason;
    if (stages.has("0")) {
      // Clean in the index: only a file the incoming side adds back is removed.
      if (object(`HEAD:${path}`) !== undefined) continue;
      const staged = stages.get("0");
      if (incomingEntry === undefined) reason = "not in the incoming side";
      else if (!["100644", "100755"].includes(incomingEntry.mode)) {
        reason = "not a regular file in the incoming side";
      } else if (!sameAsIncoming(staged)) reason = "staged differently from the incoming side";
      else reason = workingDiffers(path, staged);
    } else {
      // A conflict: remove it only when Scient deleted the file and T3 changed it.
      if (stages.has("2") || !stages.has("3")) continue;
      if (incomingEntry === undefined || !sameAsIncoming(stages.get("3"))) {
        reason = "conflict stage differs from the incoming side";
      } else if (!["100644", "100755"].includes(incomingEntry.mode)) {
        reason = "not a regular file in the incoming side";
      } else {
        const differs = workingDiffers(path, incomingEntry);
        if (differs) reason = `${differs} during conflict resolution`;
      }
    }
    if (reason) {
      kept.push({ path, reason });
      continue;
    }
    git(worktree, ["rm", "-q", "-f", "--", pathspec]);
    removed.push(path);
  }
  const mergeBase = output(worktree, ["merge-base", "HEAD", "MERGE_HEAD"]);
  const unclassified = unclassifiedPaths(
    nulPaths(
      git(worktree, [
        "diff",
        "--no-renames",
        "--name-only",
        "-z",
        mergeBase,
        "MERGE_HEAD",
        "--",
        ...replacements.flatMap(reviewPathspecs),
      ]).stdout,
    ),
  );
  return { removed, kept, unclassified };
}

/**
 * Untracked or ignored files and folders in `worktree` at paths T3 changed since the merge base, or
 * in the way of their folders. Git can overwrite an ignored file there, and `merge --abort` does not
 * bring it back.
 */
export function untrackedInTheWay(worktree, target) {
  const mergeBase = output(worktree, ["merge-base", "HEAD", target]);
  const incoming = nulPaths(
    git(worktree, [
      "diff",
      "--no-renames",
      "--name-only",
      "--diff-filter=d",
      "-z",
      mergeBase,
      target,
    ]).stdout,
  );
  const tracked = nulPaths(git(worktree, ["ls-files", "-z"]).stdout);
  const ignoreCase =
    output(worktree, ["config", "--type=bool", "--default=false", "core.ignorecase"]) === "true";
  const fold = (path) => (ignoreCase ? path.toLowerCase() : path);
  const trackedFiles = new Set(tracked.map(fold));
  const trackedFolders = new Set(
    tracked.flatMap((path) =>
      path
        .split("/")
        .slice(0, -1)
        .map((_, index, parts) => fold(parts.slice(0, index + 1).join("/"))),
    ),
  );
  const stat = (path) => {
    try {
      return NodeFS.lstatSync(NodePath.join(worktree, path));
    } catch (error) {
      if (error.code === "ENOENT" || error.code === "ENOTDIR") return undefined;
      throw error;
    }
  };
  const found = new Set();
  for (const path of incoming) {
    const parts = path.split("/");
    for (let index = 1; index < parts.length; index += 1) {
      const folder = parts.slice(0, index).join("/");
      const entry = stat(folder);
      if (entry && !entry.isDirectory() && !trackedFiles.has(fold(folder))) found.add(folder);
    }
    const entry = stat(path);
    if (!entry) continue;
    if (entry.isDirectory() ? !trackedFolders.has(fold(path)) : !trackedFiles.has(fold(path))) {
      found.add(path);
    }
  }
  return [...found].sort();
}

const releaseWorkflow = ".github/workflows/release.yml";

// AUTO_MERGE holds ort's original conflict text, before rerere or any hand edits.
// Only replace complete, ordinary text conflicts. Keep Git's index unmerged for review.
export function prepareOwnedConflicts(root) {
  const prepared = [];
  const manual = [];
  const candidates = nulPaths(
    git(root, ["diff", "--name-only", "--diff-filter=U", "-z", "--", "docs/user/", releaseWorkflow])
      .stdout,
  );
  for (const path of candidates) {
    const file = NodePath.join(root, path);
    const object = (spec) => {
      const result = git(root, ["rev-parse", "-q", "--verify", spec], { allowConflict: true });
      return result.status === 0 ? result.stdout.trim() : null;
    };
    const stages = nulPaths(git(root, ["ls-files", "-u", "-z", "--", `:(literal)${path}`]).stdout);
    const [base, ours, theirs] = [1, 2, 3].map((stage) => object(`:${stage}:${path}`));
    const original = object(`AUTO_MERGE:${path}`);
    const stat = NodeFS.lstatSync(file, { throwIfNoEntry: false });
    if (
      !base ||
      !ours ||
      !theirs ||
      !original ||
      !stat?.isFile() ||
      stat.nlink !== 1 ||
      NodeFS.realpathSync(file) !== NodePath.join(NodeFS.realpathSync(root), path) ||
      !stages.every((entry) => entry.startsWith("100644 ")) ||
      ours !== object(`HEAD:${path}`) ||
      theirs !== object(`MERGE_HEAD:${path}`) ||
      base !== object(output(root, ["merge-base", "HEAD", "MERGE_HEAD"]) + ":" + path) ||
      original !== output(root, ["hash-object", "--no-filters", "--", path])
    ) {
      manual.push(path);
      continue;
    }
    // Use only the marker regions. Re-merging whole blobs could lose clean hunks
    // produced by the user's merge strategy, attributes or diff algorithm.
    const source = NodeFS.readFileSync(file);
    const text = source.toString("utf8");
    const target = output(root, ["rev-parse", "MERGE_HEAD"]);
    const markers = text.match(/^(?:<{7}|>{7}|={7}|[|]{7}).*$/gmu) ?? [];
    const expected = ["<<<<<<< HEAD", "=======", ">>>>>>> " + target];
    if (
      !markers.length ||
      markers.length % 3 ||
      markers.some((m, i) => m !== expected[i % 3]) ||
      !Buffer.from(text).equals(source) ||
      text.includes("\0") ||
      text.includes("\r")
    ) {
      manual.push(path);
      continue;
    }
    const proposed = text.replace(
      /^<<<<<<< HEAD\n([\s\S]*?)^=======\n[\s\S]*?^>>>>>>> [^\n]*\n/gmu,
      (_, owned) => owned,
    );
    if (proposed.includes("<<<<<<< HEAD")) {
      manual.push(path);
      continue;
    }
    NodeFS.writeFileSync(file, proposed);
    prepared.push(path);
  }
  return { prepared, manual };
}

/**
 * Runs the upstream merge of `target` in `worktree` with the translation-catalog driver enabled for
 * this one command, then keeps replaced T3 files deleted and reports catalogs that need a person.
 * Ordinary merges, rebases and owned-main catch-ups never get the driver.
 */
function upstreamMerge(worktree, target, { from = "HEAD" } = {}) {
  const inTheWay = untrackedInTheWay(worktree, target);
  if (inTheWay.length > 0) {
    throw new Error(
      "Untracked or ignored files sit where the merge writes T3's files, and Git may overwrite " +
        `them without a way back. Move them away, then retry:\n  ${inTheWay.join("\n  ")}`,
    );
  }
  const catalogMergeLog = output(worktree, [
    "rev-parse",
    "--path-format=absolute",
    "--git-path",
    CATALOG_LOG,
  ]);
  NodeFS.rmSync(catalogMergeLog, { force: true });
  const directory = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "scient-alignment-merge-"));
  let merge;
  try {
    const env = {
      ...process.env,
      ...writeSourceTexts(worktree, [from, target], NodePath.join(directory, "sources.json")),
    };
    merge = git(
      worktree,
      [
        ...catalogDriverConfig(),
        "merge",
        "--no-ff",
        "--no-commit",
        "--no-rerere-autoupdate",
        target,
      ],
      { allowConflict: true, env },
    );
  } finally {
    NodeFS.rmSync(directory, { recursive: true, force: true });
  }
  if (output(worktree, ["rev-parse", "--verify", "MERGE_HEAD"]) !== target) {
    throw new Error("Merge did not retain the frozen official target");
  }
  const unmerged = () =>
    nulPaths(git(worktree, ["diff", "--name-only", "--diff-filter=U", "-z"]).stdout);
  if (merge.status === 1 && unmerged().length === 0) {
    throw new Error("Merge failed without unresolved paths");
  }
  const replaced = resolveReplacedPaths(worktree);
  const ownedConflicts = prepareOwnedConflicts(worktree);
  const catalogs = reportCatalogs(worktree);
  const unmergedPaths = unmerged();
  return {
    status:
      unmergedPaths.length === 0 && catalogs.invalid.length === 0
        ? "awaiting-review"
        : "needs-resolution",
    unmergedPaths,
    ownedConflicts,
    keptDeleted: replaced.removed,
    replacedKept: replaced.kept,
    replacedUnclassified: replaced.unclassified,
    catalogs,
    catalogMergeLog,
  };
}

/**
 * Incoming commits in `from..to` that change T3's Help (`docs/user/`), with the pages they touch
 * and whether Scient's Help at `base` has each page. Each needs a recorded decision.
 */
export function helpPageChanges(root, base, from, to) {
  const log = output(root, [
    "log",
    "--reverse",
    "--format=%x00%h %s",
    "--name-only",
    `${from}..${to}`,
    "--",
    "docs/user/",
  ]);
  const scientPages = new Set(
    nulPaths(git(root, ["ls-tree", "-r", "-z", "--name-only", base, "--", "docs/user/"]).stdout),
  );
  return log
    .split("\0")
    .filter(Boolean)
    .map((entry) => {
      const [commit, ...paths] = entry.split("\n").filter(Boolean);
      return { commit, pages: paths.map((path) => ({ path, inScient: scientPages.has(path) })) };
    });
}

/** The catalog merge log entries that need a person: disputed keys and terminology warnings. */
const catalogReview = (log) =>
  log
    .split(/\n(?=### )/u)
    .filter((section) => /^- `/mu.test(section))
    .map((section) => section.trim())
    .join("\n\n");
const countDisputes = (log) => (log.match(/^- `[^`]+`: took /gmu) ?? []).length;

function impactSignals(root, previous, target, paths) {
  const signals = [];
  const report = (id, affectedPaths, suggestedCheck) => {
    if (affectedPaths.length > 0) signals.push({ id, paths: affectedPaths, suggestedCheck });
  };
  const qualityPaths = paths.filter(
    (path) =>
      path === "vite.config.ts" ||
      path === ".github/workflows/ci.yml" ||
      (isImplementationPath(path) && /^scripts\/(lint|check|verify)-/u.test(path)),
  );
  if (paths.includes("package.json")) {
    try {
      const before = JSON.parse(output(root, ["show", `${previous}:package.json`]));
      const after = JSON.parse(output(root, ["show", `${target}:package.json`]));
      if (!NodeUtil.isDeepStrictEqual(before.scripts, after.scripts))
        qualityPaths.push("package.json");
    } catch {
      // A changed or removed manifest needs review, not a failed read-only plan.
      qualityPaths.push("package.json");
    }
  }
  report("quality-policy", qualityPaths, "Inspect changed gates; run affected static checks early");
  report(
    "shared-web-ui",
    paths.filter(
      (path) => isImplementationPath(path) && path.startsWith("apps/web/src/components/ui/"),
    ),
    "Trace changed primitive APIs into Scient consumers; consider early web lint and typecheck",
  );
  report(
    "shared-contracts",
    paths.filter(
      (path) => isImplementationPath(path) && path.startsWith("packages/contracts/src/"),
    ),
    "Trace producers and clients; consider early affected-package typechecks",
  );
  return signals;
}

function argumentsFor(argv) {
  const [command, ...rest] = argv;
  if (command === "facts") {
    const full = rest.length === 3 && rest[2] === "--full";
    const pending = rest.length === 3 && rest[2] === "--pending";
    if (
      (!full && !pending && rest.length !== 2) ||
      rest[0] !== "--merge" ||
      !rest[1] ||
      rest[1].startsWith("--")
    ) {
      throw new Error("facts requires --merge <upstream-merge-commit> [--full|--pending]");
    }
    return { command, args: { "--merge": rest[1], full, pending } };
  }
  if (command === "replaced") {
    if (rest.length > 0) throw new Error("replaced takes no arguments");
    return { command, args: {} };
  }
  if (command === "extend") {
    if (rest.length !== 2 || rest[0] !== "--target") {
      throw new Error("extend requires exactly --target <frozen full official commit ID>");
    }
    return { command, args: { "--target": rest[1] } };
  }
  if (!["plan", "start"].includes(command)) {
    throw new Error("Use plan, start, extend, facts or replaced");
  }
  const args = {};
  const allowed = new Set(["--base", "--target", "--format", "--worktree", "--branch"]);
  for (let i = 0; i < rest.length; i += 1) {
    const flag = rest[i];
    if (flag === "--historical" || flag === "--existing") {
      if (command !== "plan" || Object.hasOwn(args, flag)) {
        throw new Error(`${flag} is a plan-only flag and may be supplied once`);
      }
      args[flag] = true;
      continue;
    }
    const value = rest[++i];
    if (!allowed.has(flag) || !value || value.startsWith("--") || Object.hasOwn(args, flag)) {
      throw new Error(`Invalid or duplicate argument: ${flag}`);
    }
    args[flag] = value;
  }
  if (!args["--base"] || !args["--target"]) throw new Error("--base and --target are required");
  if (args["--format"] && !["text", "json"].includes(args["--format"])) {
    throw new Error("--format must be text or json");
  }
  if (command === "plan" && (args["--worktree"] || args["--branch"])) {
    throw new Error("--worktree and --branch apply only to start");
  }
  if (args["--historical"] && args["--existing"]) {
    throw new Error("--historical and --existing cannot be combined");
  }
  if (command === "start" && (!args["--worktree"] || !args["--branch"])) {
    throw new Error("start requires --worktree and --branch");
  }
  if (
    command === "start" &&
    (!/^[0-9a-f]{40}$/u.test(args["--base"]) || !/^[0-9a-f]{40}$/u.test(args["--target"]))
  ) {
    throw new Error("start requires the frozen full base and target commit IDs from plan");
  }
  return { command, args };
}

export function simulatedConflicts(root, base, target) {
  const directory = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "scient-alignment-plan-"));
  try {
    const objects = output(root, ["rev-parse", "--path-format=absolute", "--git-path", "objects"]);
    const privateObjects = NodePath.join(directory, "objects");
    NodeFS.mkdirSync(privateObjects);
    const catalogLog = NodePath.join(directory, CATALOG_LOG);
    const env = {
      ...process.env,
      ...writeSourceTexts(root, [base, target], NodePath.join(directory, "sources.json")),
      GIT_OBJECT_DIRECTORY: privateObjects,
      GIT_ALTERNATE_OBJECT_DIRECTORIES: [
        JSON.stringify(objects),
        process.env.GIT_ALTERNATE_OBJECT_DIRECTORIES,
      ]
        .filter(Boolean)
        .join(NodePath.delimiter),
      SCIENT_I18N_MERGE_LOG: catalogLog,
    };
    // Simulate with the catalog driver `start` merges with; no config changes.
    const result = git(
      root,
      [
        ...catalogDriverConfig(),
        "merge-tree",
        "--write-tree",
        "--name-only",
        "--no-messages",
        "-z",
        base,
        target,
      ],
      { env, allowConflict: true },
    );
    const [tree, ...names] = result.stdout.split("\0");
    if (!/^[0-9a-f]{40,64}$/u.test(tree)) throw new Error("Invalid merge simulation output");
    const paths = names.filter(Boolean);
    // Git can report a conflict with no unmerged path, e.g. an ambiguous directory rename.
    if (result.status === 0 && paths.length > 0) {
      throw new Error("Inconsistent merge simulation result");
    }
    const log = NodeFS.existsSync(catalogLog) ? NodeFS.readFileSync(catalogLog, "utf8") : "";
    return { clean: result.status === 0, paths, catalogLog: log };
  } finally {
    NodeFS.rmSync(directory, { recursive: true, force: true });
  }
}

export function inspectAlignment(argv, { cwd = process.cwd() } = {}) {
  const { command, args } = argumentsFor(argv);
  const root = output(cwd, ["rev-parse", "--show-toplevel"]);
  const sourceCheckoutDirty = Boolean(git(root, ["status", "--porcelain=v1", "-z"]).stdout);
  const base = output(root, [
    "rev-parse",
    "--verify",
    "--end-of-options",
    `${args["--base"]}^{commit}`,
  ]);
  const target = output(root, [
    "rev-parse",
    "--verify",
    "--end-of-options",
    `${args["--target"]}^{commit}`,
  ]);
  const state = JSON.parse(output(root, ["show", `${base}:upstream-state.json`]));
  if (state.updateMode !== "thin-fork-merge" || !state.integrationBase) {
    throw new Error("Owned base lacks a valid upstream integration boundary");
  }
  const previous = output(root, [
    "rev-parse",
    "--verify",
    "--end-of-options",
    `${state.integrationBase}^{commit}`,
  ]);
  const ownedMain = output(root, ["rev-parse", "--verify", "refs/remotes/origin/main^{commit}"]);
  const officialMain = output(root, [
    "rev-parse",
    "--verify",
    "refs/remotes/upstream/main^{commit}",
  ]);
  if (output(root, ["remote", "get-url", "--push", "upstream"]) !== "DISABLED") {
    throw new Error("Upstream push URL must be DISABLED");
  }
  if (args["--existing"]) {
    const branch = output(root, ["branch", "--show-current"]);
    const head = output(root, ["rev-parse", "HEAD"]);
    if (
      git(root, ["rev-parse", "--verify", "-q", "MERGE_HEAD"], { allowConflict: true }).status === 0
    ) {
      throw new Error("Finish the current merge before planning an extension");
    }
    if (branch !== state.lastRefreshBranch || !branch.startsWith("codex/") || base !== head) {
      throw new Error("--existing requires HEAD of the recorded codex/ alignment branch");
    }
    const merge = state.lastRefreshMerge;
    if (typeof merge !== "string" || !isAncestor(root, merge, base)) {
      throw new Error("Existing branch lacks its recorded upstream merge");
    }
    const parents = output(root, ["rev-list", "--parents", "-n", "1", merge]).split(" ");
    if (parents.length !== 3 || parents[2] !== previous) {
      throw new Error("Recorded upstream merge does not have the integration tip as second parent");
    }
  } else if (args["--historical"]) {
    if (!isAncestor(root, base, ownedMain)) {
      throw new Error("Historical base is not in current origin/main history");
    }
  } else if (!isAncestor(root, ownedMain, base)) {
    throw new Error("Owned base is behind origin/main");
  }
  if (!isAncestor(root, previous, base))
    throw new Error("Recorded integration is absent from owned base");
  if (!isAncestor(root, previous, target) || !isAncestor(root, target, officialMain)) {
    throw new Error("Target is not on official upstream/main after the recorded integration");
  }
  if (isAncestor(root, target, base)) throw new Error("Target is already integrated in owned base");
  const mergeBase = output(root, ["merge-base", base, target]);
  const ownedPaths = nulPaths(
    git(root, ["diff", "--no-renames", "--name-only", "-z", mergeBase, base]).stdout,
  );
  const officialPaths = nulPaths(
    git(root, ["diff", "--no-renames", "--name-only", "-z", previous, target]).stdout,
  );
  const ownedSet = new Set(ownedPaths);
  const overlaps = officialPaths.filter((path) => ownedSet.has(path));
  const conflicts = simulatedConflicts(root, base, target);
  const commits = output(root, ["log", "--reverse", "--format=%H %s", `${previous}..${target}`])
    .split("\n")
    .filter(Boolean);
  let nearestTag = null;
  try {
    nearestTag = output(root, ["describe", "--tags", "--abbrev=0", target]);
  } catch (error) {
    if (!/No names found|No tags can describe/u.test(error.message)) throw error;
  }
  return {
    command,
    root,
    sourceCheckoutDirty,
    historicalReplay: args["--historical"] === true,
    existingBranch: args["--existing"] === true,
    ownedMainCatchUpRequired: !isAncestor(root, ownedMain, base),
    base,
    previous,
    target,
    officialMain,
    ownedMain,
    mergeBase,
    commits,
    nearestTag,
    officialPaths,
    impactSignals: impactSignals(root, previous, target, officialPaths),
    overlappingPaths: overlaps,
    referenceOverlaps: overlaps.filter((path) => path.startsWith(".repos/")).length,
    predictedConflicts: conflicts.paths,
    predictedCleanMerge: conflicts.clean,
    // `start` keeps these deleted; the commits behind them are the replaced-area checklist.
    replacedConflicts: conflicts.paths.filter((path) => removedPaths.has(path)),
    replacedUnclassified: unclassifiedPaths(officialPaths),
    replacedChanges: replacedPathCommits(root, previous, target),
    helpChanges: helpPageChanges(root, base, previous, target),
    releaseChanges: output(root, [
      "log",
      "--reverse",
      "--format=%h %s",
      `${previous}..${target}`,
      "--",
      releaseWorkflow,
    ])
      .split("\n")
      .filter(Boolean),
    catalogMergeLog: conflicts.catalogLog,
    worktree: args["--worktree"],
    branch: args["--branch"],
    format: args["--format"] ?? "text",
  };
}

export function startAlignment(plan) {
  if (plan.command !== "start") throw new Error("Only a start plan can create a worktree");
  const destination = NodePath.resolve(plan.worktree);
  if (!NodePath.isAbsolute(plan.worktree) || destination !== plan.worktree) {
    throw new Error("Choose a new absolute worktree path outside the current repository");
  }
  const parentPath = NodePath.dirname(destination);
  if (!NodeFS.existsSync(parentPath))
    throw new Error("Worktree parent directory must already exist");
  const root = NodeFS.realpathSync(plan.root);
  const parent = NodeFS.realpathSync(parentPath);
  if (parent === root || parent.startsWith(`${root}${NodePath.sep}`)) {
    throw new Error("Choose a worktree path outside the current repository");
  }
  try {
    NodeFS.lstatSync(destination);
    throw new Error("Worktree path already exists");
  } catch (error) {
    if (error.code !== "ENOENT") throw error;
  }
  if (!plan.branch.startsWith("codex/")) throw new Error("Use a dedicated codex/ branch");
  git(plan.root, ["check-ref-format", "--branch", plan.branch]);
  if (
    git(plan.root, ["show-ref", "--verify", "--quiet", `refs/heads/${plan.branch}`], {
      allowConflict: true,
    }).status === 0
  ) {
    throw new Error(`Branch already exists: ${plan.branch}`);
  }
  git(plan.root, ["worktree", "add", "-b", plan.branch, plan.worktree, plan.base]);
  // A successful merge deliberately remains uncommitted; conflicts deliberately
  // remain in the new worktree. Neither outcome advances the integration cursor.
  try {
    return {
      worktree: plan.worktree,
      branch: plan.branch,
      ...upstreamMerge(plan.worktree, plan.target),
    };
  } catch (error) {
    throw new Error(
      `Worktree ${plan.worktree} was left in place for inspection: ${error.message}`,
      {
        cause: error,
      },
    );
  }
}

/** Receipt boundary facts for a committed upstream merge, derived from Git instead of copied by hand. */
export function alignmentFacts(merge, { cwd = process.cwd() } = {}) {
  const root = output(cwd, ["rev-parse", "--show-toplevel"]);
  const commit = output(root, ["rev-parse", "--verify", "--end-of-options", `${merge}^{commit}`]);
  const firstParents = new Set(
    output(root, ["rev-list", "--first-parent", "HEAD"]).split("\n").filter(Boolean),
  );
  if (!firstParents.has(commit)) {
    throw new Error("Run facts on the alignment branch: the upstream merge is not on its mainline");
  }
  const [, base, target, ...extraParents] = output(root, [
    "rev-list",
    "--parents",
    "-n",
    "1",
    commit,
  ]).split(" ");
  if (!target || extraParents.length > 0) {
    throw new Error("The upstream merge must have exactly two parents");
  }
  const state = JSON.parse(output(root, ["show", `${base}:upstream-state.json`]));
  const previous = output(root, [
    "rev-parse",
    "--verify",
    "--end-of-options",
    `${state.integrationBase}^{commit}`,
  ]);
  // Owned commits never appear in official history, even after main lands an alignment.
  const officialMain = output(root, [
    "rev-parse",
    "--verify",
    "refs/remotes/upstream/main^{commit}",
  ]);
  if (!isAncestor(root, target, officialMain) || !isAncestor(root, previous, target)) {
    throw new Error("Second parent is not official history after the recorded integration");
  }
  const mergeBase = output(root, ["merge-base", base, target]);
  const owned = new Set(
    nulPaths(git(root, ["diff", "--no-renames", "--name-only", "-z", mergeBase, base]).stdout),
  );
  const officialPaths = nulPaths(
    git(root, ["diff", "--no-renames", "--name-only", "-z", previous, target]).stdout,
  );
  let nearestTag = null;
  try {
    nearestTag = output(root, ["describe", "--tags", "--abbrev=0", target]);
  } catch (error) {
    if (!/No names found|No tags can describe/u.test(error.message)) throw error;
  }
  // A later merge of official history extends the alignment; any other merge catches up owned main.
  const laterMerges = output(root, [
    "rev-list",
    "--reverse",
    "--first-parent",
    "--merges",
    "--parents",
    `${commit}..HEAD`,
  ])
    .split("\n")
    .filter(Boolean)
    .map((line) => {
      const [later, , merged] = line.split(" ");
      return {
        merge: later,
        merged,
        kind: isAncestor(root, merged, officialMain) ? "official-extension" : "owned-main-catch-up",
      };
    });
  return {
    base,
    previous,
    target,
    tagsAtTarget: output(root, ["tag", "--points-at", target]).split("\n").filter(Boolean),
    nearestTag,
    commitCount: Number(output(root, ["rev-list", "--count", `${previous}..${target}`])),
    incomingPaths: officialPaths.length,
    overlappingPaths: officialPaths.filter((path) => owned.has(path)).length,
    initiallyUnmerged: simulatedConflicts(root, base, target).paths,
    merge: commit,
    tree: output(root, ["rev-parse", `${commit}^{tree}`]),
    laterMerges,
  };
}

function printFacts(facts) {
  const tag =
    facts.tagsAtTarget.length > 0
      ? `tagged ${facts.tagsAtTarget.map((name) => `\`${name}\``).join(", ")}`
      : `no tag at the target (nearest reachable: ${facts.nearestTag ? `\`${facts.nearestTag}\`` : "none"})`;
  const lines = [
    `- Owned base: \`${facts.base}\`.`,
    `- Previous official boundary: \`${facts.previous}\`.`,
    `- Frozen official target: \`${facts.target}\`, ${tag}.`,
    `- Range: ${facts.commitCount} official commits, ${facts.incomingPaths} incoming paths, ` +
      `${facts.overlappingPaths} same-path overlaps with Scient, ` +
      `${facts.initiallyUnmerged.length} initially unmerged paths.`,
    `- Literal integration merge: \`${facts.merge}\`, tree \`${facts.tree}\`; parents are the ` +
      "owned base and the frozen official target.",
    ...facts.laterMerges.map((later) =>
      later.kind === "official-extension"
        ? `- Official extension: merge \`${later.merge}\` of official \`${later.merged}\`.`
        : `- Owned-main catch-up: merge \`${later.merge}\` of owned main \`${later.merged}\`.`,
    ),
  ];
  process.stdout.write(`${lines.join("\n")}\n`);
}

function printPlan(plan, result) {
  if (plan.format === "json") {
    process.stdout.write(`${JSON.stringify({ ...plan, result }, null, 2)}\n`);
    return;
  }
  process.stdout.write(
    `Owned base: ${plan.base}\nPrevious official: ${plan.previous}\nTarget: ${plan.target}\n` +
      `Nearest reachable tag: ${plan.nearestTag ?? "none available locally"}\n` +
      `${plan.commits.length} official commits, ${plan.officialPaths.length} changed paths, ` +
      `${plan.overlappingPaths.length} overlapping paths (${plan.referenceOverlaps} reference snapshots), ` +
      `${plan.predictedConflicts.length} predicted conflict paths.\n`,
  );
  if (plan.sourceCheckoutDirty) {
    process.stdout.write(
      "Source checkout is dirty; this plan uses committed history only and will not change it.\n",
    );
  }
  if (plan.historicalReplay) {
    process.stdout.write("Historical replay only; this base cannot be used with start.\n");
  }
  if (plan.existingBranch) {
    process.stdout.write(
      "Existing alignment branch; extend it in place after reviewing this plan.\n",
    );
    if (plan.ownedMainCatchUpRequired) {
      process.stdout.write(
        "Owned main has commits not in this branch; review one catch-up before final qualification.\n",
      );
    }
  }
  for (const commit of plan.commits) process.stdout.write(`  ${commit}\n`);
  if (plan.impactSignals.length > 0) {
    process.stdout.write("Advisory downstream-impact signals (not conflicts or blockers):\n");
    for (const signal of plan.impactSignals) {
      process.stdout.write(
        `  ${signal.id}: ${signal.paths.length} changed paths; ${signal.suggestedCheck}.\n`,
      );
    }
  }
  process.stdout.write("Overlaps (review even when Git merges cleanly):\n");
  for (const path of plan.overlappingPaths) {
    if (!path.startsWith(".repos/")) process.stdout.write(`  ${path}\n`);
  }
  process.stdout.write("Predicted conflicts:\n");
  for (const path of plan.predictedConflicts) {
    const kept = plan.replacedConflicts.includes(path) ? " (the merge keeps it deleted)" : "";
    process.stdout.write(`  ${path}${kept}\n`);
  }
  printReplacedChecklist(plan.replacedChanges);
  printUnclassified(plan.replacedUnclassified);
  if (plan.helpChanges.length > 0) {
    process.stdout.write(
      "Incoming T3 changes to Help (docs/user/). Decide whether each behaviour applies to Scient " +
        "and record it; update Scient's page in Scient's own wording:\n",
    );
    for (const change of plan.helpChanges) {
      const pages = change.pages
        .map((page) => (page.inScient ? page.path : `${page.path} (not in Scient's Help)`))
        .join(", ");
      process.stdout.write(`  - ${change.commit}: ${pages} — \n`);
    }
  }
  if (plan.releaseChanges.length)
    process.stdout.write(
      "Incoming release workflow changes (review each, including clean edits):\n",
    );
  for (const commit of plan.releaseChanges) {
    process.stdout.write(
      `  - ${commit}: ${releaseWorkflow} — review build and publication safeguards, record decision\n`,
    );
  }
  if (result) {
    for (const path of result.ownedConflicts.prepared)
      process.stdout.write(
        `Prepared Scient conflict hunks, still unmerged. Review discarded text before staging:\n  git diff AUTO_MERGE -- '${path.replaceAll("'", "'\\''")}'\n`,
      );
    for (const path of result.ownedConflicts.manual)
      process.stdout.write(`Manual review required, left untouched: ${path}\n`);
  }
  const review = catalogReview(plan.catalogMergeLog);
  process.stdout.write(
    `Translation catalogs merge key by key: ${countDisputes(plan.catalogMergeLog)} key(s) changed ` +
      "on both sides.\n",
  );
  if (review) process.stdout.write(`${review}\n`);
  if (result) {
    printReplacedResolution(result.keptDeleted, result.replacedKept);
    printCatalogReport(result.catalogs);
    const verb = plan.command === "extend" ? "Merged into" : "Created";
    process.stdout.write(
      `${verb} ${result.worktree} on ${result.branch}: ${result.status}; ` +
        `${result.unmergedPaths.length} unmerged paths. Review before staging or committing.\n` +
        `Catalog merge log: ${result.catalogMergeLog}\n`,
    );
  } else {
    process.stdout.write("Read-only plan; no worktree, branch, cursor, or commit changed.\n");
  }
}

function printCatalogReport({ invalid, takenWhole, deletedWhole, unchecked }) {
  for (const path of invalid) {
    process.stdout.write(
      `Catalog staged as a clean merge but not a JSON object; resolve it: ${path}\n`,
    );
  }
  for (const { path, dropped } of takenWhole) {
    process.stdout.write(
      `Catalog Git took whole from T3; ${dropped.length} key(s) Scient translates were dropped ` +
        `(listed in the log): ${path}\n`,
    );
  }
  for (const path of deletedWhole) {
    process.stdout.write(
      `Catalog T3 deleted or renamed; deleted by the merge (see the log): ${path}\n`,
    );
  }
  if (unchecked) process.stdout.write(`Catalogs Git took whole were not checked: ${unchecked}.\n`);
}

function printReplacedResolution(removed, kept) {
  for (const path of removed) process.stdout.write(`Kept deleted (Scient replaced it): ${path}\n`);
  for (const { path, reason } of kept) {
    process.stdout.write(`Not deleted, ${reason}; resolve it by hand: ${path}\n`);
  }
}

function printUnclassified(paths) {
  if (paths.length === 0) return;
  process.stdout.write(
    "Incoming files under a replaced T3 area that scripts/scient-replaced-upstream-paths.json does " +
      "not list. Classify each: add it to `remove` if Scient's implementation replaces it, or keep " +
      "it if surviving code uses it:\n",
  );
  for (const path of paths) process.stdout.write(`  ${path}\n`);
}

function printReplacedChecklist(changes) {
  for (const change of changes) {
    process.stdout.write(
      `Incoming T3 changes to the ${change.title}, replaced by ${change.scient}. ${change.check}\n`,
    );
    for (const commit of change.commits) process.stdout.write(`  - ${commit} — \n`);
  }
}

/**
 * For an upstream merge started without `start` or `extend`: keeps replaced T3 files deleted where
 * that is safe and prints their checklist.
 */
export function resolveReplaced({ cwd = process.cwd() } = {}) {
  const root = output(cwd, ["rev-parse", "--show-toplevel"]);
  const { removed, kept, unclassified } = resolveReplacedPaths(root);
  printReplacedResolution(removed, kept);
  printUnclassified(unclassified);
  const changes = replacedPathCommits(root, "HEAD", "MERGE_HEAD");
  printReplacedChecklist(changes);
  return { keptDeleted: removed, kept, unclassified, changes };
}

/**
 * Extends the committed alignment branch checked out in `cwd` with one more official target: the
 * same checks as `plan --existing`, then the upstream merge with the catalog driver, as in `start`.
 */
export function extendAlignment(target, { cwd = process.cwd() } = {}) {
  if (!/^[0-9a-f]{40}$/u.test(target)) {
    throw new Error("extend requires the frozen full official commit ID");
  }
  const plan = {
    ...inspectAlignment(["plan", "--existing", "--base", "HEAD", "--target", target], { cwd }),
    command: "extend",
  };
  if (git(plan.root, ["status", "--porcelain=v1", "-z", "--untracked-files=no"]).stdout) {
    throw new Error("Commit or set aside tracked changes before extending the alignment");
  }
  const result = {
    worktree: plan.root,
    branch: output(plan.root, ["branch", "--show-current"]),
    ...upstreamMerge(plan.root, plan.target),
  };
  return { plan, result };
}

export function runAlignment(argv = process.argv.slice(2), options) {
  const { command, args } = argumentsFor(argv);
  if (command === "facts") {
    const facts = alignmentFacts(args["--merge"], options);
    if (!args.pending) printFacts(facts);
    const extension = facts.laterMerges.filter((m) => m.kind === "official-extension").at(-1);
    process.stderr.write("Checking upstream retention against committed HEAD…\n");
    let report;
    try {
      report = retentionReport(options?.cwd ?? process.cwd(), {
        ...facts,
        target: extension?.merged ?? facts.target,
      });
    } catch (error) {
      throw new Error("Retention report unavailable: " + error.message, { cause: error });
    }
    const { findings } = report;
    if (args.pending) {
      const pending = carryForward(report);
      for (const [key, entry] of Object.entries(report.decisions)) {
        if (!(key in pending))
          process.stderr.write(
            `Review resolved, moved or renamed scope before dropping ${key}: ${JSON.stringify(entry)}\n`,
          );
      }
      process.stdout.write(JSON.stringify(pending, null, 2) + "\n");
      return { facts, findings };
    }
    const selected = args.full
      ? findings
      : findings.filter((f) => f.status || f.shorterCall || f.kind !== "inherited");
    process.stdout.write(
      `\nUpstream retention (advisory, official lines). Showing ${selected.length} of ${findings.length}. Use --full for inherited differences.\n`,
    );
    for (const f of selected) {
      const signal = f.shorterCall ? `fewer arguments to ${f.shorterCall}, ` : "";
      const label = f.status === "changed" ? `changed, ${f.kind}` : (f.status ?? f.kind);
      const reason = f.previousReason ? "prior review: " + f.previousReason : f.reason;
      process.stdout.write(
        `- ${signal}${label} ${f.path}:${f.line} ${f.scope} [${f.id}] ${f.sample}${reason ? " — " + reason.replaceAll(/\s+/gu, " ") : ""}\n`,
      );
    }
    const count = selected.filter(
      (f) => f.status === "changed" || (!f.status && (f.kind === "new" || f.shorterCall)),
    ).length;
    process.stdout.write(
      `${count} unclassified new losses, shorter calls or changed scopes. ${selected.filter((f) => f.status === "open").length} open. Use --pending to export outstanding scopes.\n`,
    );
    return { facts, findings };
  }
  if (command === "replaced") return resolveReplaced(options);
  if (command === "extend") {
    const extended = extendAlignment(args["--target"], options);
    printPlan(extended.plan, extended.result);
    if (extended.result.catalogs.invalid.length > 0) process.exitCode = 1;
    return extended;
  }
  const plan = inspectAlignment(argv, options);
  const result = plan.command === "start" ? startAlignment(plan) : null;
  printPlan(plan, result);
  if (result && result.catalogs.invalid.length > 0) process.exitCode = 1;
  return { plan, result };
}

if (import.meta.main) {
  try {
    runAlignment();
  } catch (error) {
    process.stderr.write(`${error.message}\n`);
    process.exitCode = 1;
  }
}
