#!/usr/bin/env node

import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeUtil from "node:util";

import {
  DRIVER_COMMAND as CATALOG_DRIVER_COMMAND,
  DRIVER_NAME as CATALOG_DRIVER,
  LOG_NAME as CATALOG_LOG,
  setup as setupCatalogDriver,
} from "./merge-i18n-catalogs.ts";

const { replacements } = JSON.parse(
  NodeFS.readFileSync(new URL("./scient-replaced-upstream-paths.json", import.meta.url), "utf8"),
);
const replacedPathspecs = (replacement) =>
  replacement.upstream.map((pattern) => `:(glob)${pattern}`);
const replacedPattern = (replacement) =>
  new RegExp(
    `^(?:${replacement.upstream
      .map((pattern) => pattern.replace(/[.+?^${}()|[\]\\]/gu, "\\$&").replaceAll("*", "[^/]*"))
      .join("|")})$`,
    "u",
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
        ...replacedPathspecs(replacement),
      ])
        .split("\n")
        .filter(Boolean),
    }))
    .filter((entry) => entry.commits.length > 0);
}

/**
 * Keeps T3 areas Scient replaced deleted in the merge in progress: removes modify/delete conflicts
 * where Scient deleted the file and files the incoming side adds there. Returns the removed paths.
 */
export function resolveReplacedPaths(worktree) {
  if (
    git(worktree, ["rev-parse", "-q", "--verify", "MERGE_HEAD"], { allowConflict: true }).status
  ) {
    throw new Error("No merge in progress");
  }
  const removed = [];
  for (const replacement of replacements) {
    const pathspecs = replacedPathspecs(replacement);
    const stages = new Map();
    for (const entry of nulPaths(
      git(worktree, ["ls-files", "-u", "-z", "--", ...pathspecs]).stdout,
    )) {
      const [info, path] = entry.split("\t");
      stages.set(path, [...(stages.get(path) ?? []), info.split(" ")[2]]);
    }
    const deletedByScient = [...stages]
      .filter(([, entryStages]) => !entryStages.includes("2"))
      .map(([path]) => path);
    const addedIncoming = nulPaths(
      git(worktree, [
        "diff",
        "--cached",
        "--name-only",
        "--diff-filter=A",
        "-z",
        "HEAD",
        "--",
        ...pathspecs,
      ]).stdout,
    );
    for (const path of [...deletedByScient, ...addedIncoming]) {
      git(worktree, ["rm", "-q", "-f", "--", path]);
      removed.push(path);
    }
  }
  return removed;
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
    if (rest.length !== 2 || rest[0] !== "--merge" || !rest[1] || rest[1].startsWith("--")) {
      throw new Error("facts requires exactly --merge <upstream-merge-commit>");
    }
    return { command, args: { "--merge": rest[1] } };
  }
  if (command === "replaced") {
    if (rest.length > 0) throw new Error("replaced takes no arguments");
    return { command, args: {} };
  }
  if (!["plan", "start"].includes(command)) throw new Error("Use plan, start, facts or replaced");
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
      GIT_OBJECT_DIRECTORY: privateObjects,
      GIT_ALTERNATE_OBJECT_DIRECTORIES: [
        JSON.stringify(objects),
        process.env.GIT_ALTERNATE_OBJECT_DIRECTORIES,
      ]
        .filter(Boolean)
        .join(NodePath.delimiter),
      SCIENT_I18N_MERGE_LOG: catalogLog,
    };
    // Simulate with the catalog driver `start` registers, without changing this clone's config.
    const result = git(
      root,
      [
        "-c",
        `merge.${CATALOG_DRIVER}.driver=${CATALOG_DRIVER_COMMAND}`,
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
    replacedConflicts: conflicts.paths.filter((path) =>
      replacements.some((replacement) => replacedPattern(replacement).test(path)),
    ),
    replacedChanges: replacedPathCommits(root, previous, target),
    helpChanges: helpPageChanges(root, base, previous, target),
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
    // Translation catalogs merge key by key; disputed keys go to the worktree's merge log.
    setupCatalogDriver(plan.worktree);
    const catalogMergeLog = output(plan.worktree, [
      "rev-parse",
      "--path-format=absolute",
      "--git-path",
      CATALOG_LOG,
    ]);
    NodeFS.rmSync(catalogMergeLog, { force: true });
    const merge = git(
      plan.worktree,
      ["merge", "--no-ff", "--no-commit", "--no-rerere-autoupdate", plan.target],
      { allowConflict: true },
    );
    if (output(plan.worktree, ["rev-parse", "--verify", "MERGE_HEAD"]) !== plan.target) {
      throw new Error("Merge did not retain the frozen official target");
    }
    const unmerged = () =>
      nulPaths(git(plan.worktree, ["diff", "--name-only", "--diff-filter=U", "-z"]).stdout);
    if (merge.status === 1 && unmerged().length === 0) {
      throw new Error("Merge failed without unresolved paths");
    }
    const keptDeleted = resolveReplacedPaths(plan.worktree);
    const unmergedPaths = unmerged();
    return {
      worktree: plan.worktree,
      branch: plan.branch,
      status: unmergedPaths.length === 0 ? "awaiting-review" : "needs-resolution",
      unmergedPaths,
      keptDeleted,
      catalogMergeLog,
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
    const kept = plan.replacedConflicts.includes(path) ? " (start keeps it deleted)" : "";
    process.stdout.write(`  ${path}${kept}\n`);
  }
  printReplacedChecklist(plan.replacedChanges);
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
  const review = catalogReview(plan.catalogMergeLog);
  process.stdout.write(
    `Translation catalogs merge key by key: ${countDisputes(plan.catalogMergeLog)} key(s) changed ` +
      "on both sides.\n",
  );
  if (review) process.stdout.write(`${review}\n`);
  if (result) {
    for (const path of result.keptDeleted) {
      process.stdout.write(`Kept deleted (Scient replaced it): ${path}\n`);
    }
    process.stdout.write(
      `Created ${result.worktree} on ${result.branch}: ${result.status}; ` +
        `${result.unmergedPaths.length} unmerged paths. Review before staging or committing.\n` +
        `Catalog merge log: ${result.catalogMergeLog}\n`,
    );
  } else {
    process.stdout.write("Read-only plan; no worktree, branch, cursor, or commit changed.\n");
  }
}

function printReplacedChecklist(changes) {
  for (const change of changes) {
    process.stdout.write(
      `Incoming T3 changes to the ${change.title}, replaced by ${change.scient}. ${change.check}\n`,
    );
    for (const commit of change.commits) process.stdout.write(`  - ${commit} — \n`);
  }
}

/** For a merge started by hand: keeps replaced T3 areas deleted and prints their checklist. */
export function resolveReplaced({ cwd = process.cwd() } = {}) {
  const root = output(cwd, ["rev-parse", "--show-toplevel"]);
  const keptDeleted = resolveReplacedPaths(root);
  for (const path of keptDeleted) {
    process.stdout.write(`Kept deleted (Scient replaced it): ${path}\n`);
  }
  const changes = replacedPathCommits(root, "HEAD", "MERGE_HEAD");
  printReplacedChecklist(changes);
  return { keptDeleted, changes };
}

export function runAlignment(argv = process.argv.slice(2), options) {
  const { command, args } = argumentsFor(argv);
  if (command === "facts") {
    const facts = alignmentFacts(args["--merge"], options);
    printFacts(facts);
    return { facts };
  }
  if (command === "replaced") return resolveReplaced(options);
  const plan = inspectAlignment(argv, options);
  const result = plan.command === "start" ? startAlignment(plan) : null;
  printPlan(plan, result);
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
