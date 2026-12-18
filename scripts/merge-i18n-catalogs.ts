#!/usr/bin/env node
// oxlint-disable effecttsgo/node-builtin-import, effecttsgo/global-console -- a Git merge driver; synchronous Node APIs keep it small and dependency-free.
// Git merge driver for the generated GT catalogs, `apps/{web,mobile,desktop}/src/i18n/translations/*.json`,
// for upstream merges only. `.gitattributes` names it, but no clone registers it: `pnpm alignment:start`
// and `pnpm alignment:extend` pass it to their one `git merge` with `-c` (`driverConfig`), and
// `alignment:plan` to its simulation. Every other merge, rebase and owned-main catch-up keeps Git's
// line merge, where the incoming side is not T3.
//
//   node scripts/merge-i18n-catalogs.ts upstream-driver %O %A %B %P %X %Y
//       What Git runs: merges key by key into %A (see `lib/i18n-catalog-merge.ts`) and appends the
//       keys both sides changed to the merge log (`git rev-parse --git-path scient-i18n-merge.log`,
//       or `SCIENT_I18N_MERGE_LOG`). Exits 1, leaving Git's own line conflict in %A, when ours or
//       the incoming side is empty or not a JSON object. Scient-only catalogs (Hebrew) always get
//       Git's line merge.
//   node scripts/merge-i18n-catalogs.ts terms
//       Lists catalog values that use wording `i18n-scient-terms.json` replaces.
//
// Docs: docs/internals/upstream-alignment-protocol.md ("Translation catalogs").
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";

import {
  type Catalog,
  type CatalogMerge,
  type ScientTerms,
  formatCatalog,
  mergeCatalogs,
  messageText,
  sameCatalog,
} from "./lib/i18n-catalog-merge.ts";

export const DRIVER_NAME = "scient-i18n-catalog";
// Git runs merge drivers from the top of the worktree, so the script path is relative to it.
export const DRIVER_COMMAND =
  "node scripts/merge-i18n-catalogs.ts upstream-driver %O %A %B %P %X %Y";
export const LOG_NAME = "scient-i18n-merge.log";
/** A JSON file of English source text by key, for the terms (`writeSourceTexts`). */
export const SOURCES_ENV = "SCIENT_I18N_SOURCES";
const root = NodePath.resolve(import.meta.dirname, "..");
const APPS = ["apps/web", "apps/mobile", "apps/desktop"];
const catalogDirectory = (app: string) => `${app}/src/i18n/translations`;
export const CATALOG_PATHSPECS = APPS.map((app) => `:(glob)${catalogDirectory(app)}/*.json`);
/** Locales only Scient translates. T3 has no wording for them to merge, so Git's line merge stays. */
export const SCIENT_ONLY_LOCALES: ReadonlySet<string> = new Set(["he"]);
const localeOf = (path: string) => NodePath.basename(path, ".json");

/** The `git -c` arguments that enable the driver for one upstream merge command. */
export const driverConfig = () => ["-c", `merge.${DRIVER_NAME}.driver=${DRIVER_COMMAND}`];

export const readTerms = (): ScientTerms =>
  JSON.parse(
    NodeFS.readFileSync(NodePath.join(import.meta.dirname, "i18n-scient-terms.json"), "utf8"),
  ).locales;

interface CatalogFile {
  readonly text: string;
  readonly catalog: Catalog;
}

const parseCatalog = (text: string, name: string): Catalog => {
  if (text.trim() === "") throw new Error(`${name} is empty`);
  const catalog: unknown = JSON.parse(text);
  if (catalog === null || typeof catalog !== "object" || Array.isArray(catalog)) {
    throw new Error(`${name} is not a JSON object`);
  }
  return catalog as Catalog;
};

/**
 * The catalog in a file Git handed over. Only the base may be empty: Git passes an empty base when
 * both sides added the file. An empty ours or incoming side is a damaged catalog, not an empty one.
 */
function readCatalog(file: string, { emptyIsAbsent = false } = {}): CatalogFile {
  const text = NodeFS.readFileSync(file, "utf8");
  if (emptyIsAbsent && text.trim() === "") return { text, catalog: {} };
  return { text, catalog: parseCatalog(text, file) };
}

/** English source text by key, from the `en.json` catalogs of `revisions`, for the terms. */
export function writeSourceTexts(cwd: string, revisions: readonly string[], file: string) {
  const texts: Record<string, string> = {};
  for (const revision of revisions) {
    for (const app of APPS) {
      const shown = NodeChildProcess.spawnSync(
        "git",
        ["show", `${revision}:${catalogDirectory(app)}/en.json`],
        { cwd, encoding: "utf8", maxBuffer: 64 * 1024 * 1024 },
      );
      if (shown.status !== 0) continue;
      for (const [key, value] of Object.entries(parseCatalog(shown.stdout, "en.json"))) {
        texts[key] ??= messageText(value);
      }
    }
  }
  NodeFS.writeFileSync(file, JSON.stringify(texts));
  return { [SOURCES_ENV]: file };
}

function readSourceTexts(): (key: string) => string | undefined {
  const file = process.env[SOURCES_ENV];
  if (!file) return () => undefined;
  const texts = JSON.parse(NodeFS.readFileSync(file, "utf8")) as Record<string, string>;
  return (key) => (Object.hasOwn(texts, key) ? texts[key] : undefined);
}

/** Git's own line merge into %A; exits 1 when it leaves conflicts or `conflict` is set. */
function lineMerge(
  paths: { readonly base: string; readonly ours: string; readonly incoming: string },
  labels: { readonly ours: string; readonly incoming: string },
  conflict: boolean,
): number {
  const result = NodeChildProcess.spawnSync(
    "git",
    [
      "merge-file",
      "-L",
      labels.ours,
      "-L",
      "base",
      "-L",
      labels.incoming,
      paths.ours,
      paths.base,
      paths.incoming,
    ],
    { stdio: "inherit" },
  );
  return conflict || result.status !== 0 ? 1 : 0;
}

const show = (value: unknown) => (value === undefined ? "(absent)" : JSON.stringify(value));

/** The merge log entry for one catalog, in Markdown a person can paste into the alignment record. */
export function logEntry(
  path: string,
  labels: { readonly ours: string; readonly incoming: string },
  merge: CatalogMerge,
  note?: string,
): string {
  const { disputes, keptDeletions, termWarnings } = merge;
  const lines = [
    `### ${path}`,
    "",
    ...(note ? [note, ""] : []),
    `${disputes.length} key(s) changed on both sides; kept ${keptDeletions.ours} key(s) ours ` +
      `deleted and ${keptDeletions.incoming} the incoming side deleted, for \`i18n:generate\` to ` +
      "drop if the composed source no longer uses them.",
  ];
  for (const dispute of disputes) {
    const why = dispute.term ? `Scient term: ${dispute.term}` : "incoming wording wins";
    lines.push(
      `- \`${dispute.key}\`: took ${dispute.choice === "ours" ? "ours" : "incoming"} (${why})`,
      `  - ours (${labels.ours}): ${show(dispute.ours)}`,
      `  - incoming (${labels.incoming}): ${show(dispute.incoming)}`,
      `  - base: ${show(dispute.base)}`,
    );
  }
  for (const warning of termWarnings) {
    lines.push(
      `- \`${warning.key}\`: incoming text uses "${warning.avoided}", which Scient's ` +
        `${warning.concept} term replaces: ${show(warning.value)}`,
    );
  }
  return `${lines.join("\n")}\n\n`;
}

function logPath(cwd?: string) {
  const configured = process.env.SCIENT_I18N_MERGE_LOG;
  if (configured) return configured;
  return NodeChildProcess.execFileSync(
    "git",
    ["rev-parse", "--path-format=absolute", "--git-path", LOG_NAME],
    { cwd, encoding: "utf8" },
  ).trim();
}

/**
 * Runs one merge as Git's driver. Returns the exit code. `upstream` is false for the `driver`
 * command an earlier version registered in clone config: that registration also ran on ordinary
 * rebases, so it now gets Git's line merge.
 */
export function runDriver(args: readonly string[], { upstream = true } = {}): number {
  const [basePath, oursPath, incomingPath, mergedPath, oursLabel = "ours", incomingLabel] = args;
  if (!basePath || !oursPath || !incomingPath) {
    console.error("usage: merge-i18n-catalogs.ts upstream-driver %O %A %B %P %X %Y");
    return 2;
  }
  const path = mergedPath ?? oursPath;
  const labels = { ours: oursLabel, incoming: incomingLabel ?? "incoming" };
  const files = { base: basePath, ours: oursPath, incoming: incomingPath };
  if (!upstream) {
    console.error(
      `${path}: the ${DRIVER_NAME} merge driver is registered in this clone's Git config by an ` +
        "earlier version; it merges catalogs only in upstream merges now. Using Git's line merge. " +
        `Remove it with: git config --local --remove-section merge.${DRIVER_NAME}`,
    );
    return lineMerge(files, labels, false);
  }
  const locale = localeOf(path);
  if (SCIENT_ONLY_LOCALES.has(locale)) return lineMerge(files, labels, false);
  let text: string;
  let merge: CatalogMerge;
  try {
    const base = readCatalog(basePath, { emptyIsAbsent: true });
    const ours = readCatalog(oursPath);
    const incoming = readCatalog(incomingPath);
    merge = mergeCatalogs({
      base: base.catalog,
      ours: ours.catalog,
      incoming: incoming.catalog,
      terms: readTerms()[locale] ?? [],
      source: readSourceTexts(),
    });
    // Unchanged bytes where a side already holds the result, so its formatting stays as committed.
    text = sameCatalog(merge.catalog, ours.catalog)
      ? ours.text
      : sameCatalog(merge.catalog, incoming.catalog)
        ? incoming.text
        : formatCatalog(merge.catalog);
    parseCatalog(text, "the merged catalog");
  } catch (error) {
    console.error(`${path}: ${(error as Error).message}; leaving Git's line conflict.`);
    // Exit code 1 means conflicts: the result in %A is Git's own three-way text merge.
    return lineMerge(files, labels, true);
  }
  NodeFS.writeFileSync(oursPath, text);
  NodeFS.appendFileSync(logPath(), logEntry(path, labels, merge));
  return 0;
}

const gitIn = (cwd: string) => (args: readonly string[]) =>
  NodeChildProcess.spawnSync("git", args, { cwd, encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });

export interface CatalogReport {
  /** Catalogs staged with content that is not a JSON object, such as conflict markers. */
  readonly invalid: readonly string[];
  /** Catalogs Git took whole from T3 because Scient's matched the base, and the keys T3 dropped. */
  readonly takenWhole: readonly { readonly path: string; readonly dropped: readonly string[] }[];
  /** Catalogs T3 deleted (or renamed) while Scient left them as in the base. */
  readonly deletedWhole: readonly string[];
  /** Why the one-sided check did not run, when it did not. */
  readonly unchecked?: string;
}

/**
 * Reads the upstream merge in progress in `worktree` and changes nothing. Git runs no driver when
 * Scient's catalog equals the base, so it takes T3's file whole, dropping keys the driver would keep;
 * this lists those keys and the catalogs T3 deleted, for a person. It also lists staged catalogs
 * that are not JSON objects: a one-sided change Git took can carry conflict markers.
 */
export function reportCatalogs(worktree: string): CatalogReport {
  const git = gitIn(worktree);
  const required = (args: readonly string[]) => {
    const result = git(args);
    if (result.status !== 0) throw new Error(result.stderr.trim() || `git ${args[0]} failed`);
    return result.stdout;
  };
  const paths = (args: readonly string[]) => required(args).split("\0").filter(Boolean);
  const blob = (revision: string, path: string) => {
    const result = git(["rev-parse", "-q", "--verify", `${revision}:${path}`]);
    return result.status === 0 ? result.stdout.trim() : undefined;
  };
  const unmerged = new Set(paths(["diff", "--name-only", "--diff-filter=U", "-z"]));
  const invalid = paths([
    "diff",
    "--cached",
    "--no-renames",
    "--name-only",
    "--diff-filter=d",
    "-z",
    "HEAD",
    "--",
    ...CATALOG_PATHSPECS,
  ]).filter((path) => {
    if (unmerged.has(path)) return false;
    try {
      parseCatalog(required(["show", `:${path}`]), path);
      return false;
    } catch {
      return true;
    }
  });
  const bases = required(["merge-base", "--all", "HEAD", "MERGE_HEAD"]).split("\n").filter(Boolean);
  if (bases.length !== 1) {
    return {
      invalid,
      takenWhole: [],
      deletedWhole: [],
      unchecked: `${bases.length} merge bases; check every catalog T3 changed by hand`,
    };
  }
  const [mergeBase] = bases as [string];
  const fields = paths([
    "diff",
    "--no-renames",
    "--name-status",
    "-z",
    mergeBase,
    "MERGE_HEAD",
    "--",
    ...CATALOG_PATHSPECS,
  ]);
  const takenWhole: { path: string; dropped: string[] }[] = [];
  const deletedWhole: string[] = [];
  const entries: string[] = [];
  for (let index = 0; index + 1 < fields.length; index += 2) {
    const [status, path] = [fields[index], fields[index + 1] as string];
    const ours = blob("HEAD", path);
    if (ours === undefined || ours !== blob(mergeBase, path)) continue;
    if (status === "D") {
      deletedWhole.push(path);
      entries.push(
        `### ${path}\n\nT3 deleted or renamed this catalog and Scient's matched the base, so the ` +
          "merge deletes it. Restore it from HEAD if Scient still ships this locale under this name.\n",
      );
      continue;
    }
    if (status !== "M") continue;
    let dropped: string[];
    try {
      const scient = parseCatalog(required(["show", `HEAD:${path}`]), `HEAD:${path}`);
      const incoming = parseCatalog(required(["show", `MERGE_HEAD:${path}`]), `MERGE_HEAD:${path}`);
      dropped = Object.keys(scient).filter((key) => !Object.hasOwn(incoming, key));
      if (dropped.length > 0) {
        entries.push(
          [
            `### ${path}`,
            "",
            `Scient's catalog matched the base, so Git took T3's whole: it drops ${dropped.length} ` +
              "key(s) the driver would have kept for `i18n:generate` to judge. Put back any the " +
              "composed source still uses:",
            ...dropped.map((key) => `- \`${key}\`: ${JSON.stringify(scient[key])}`),
            "",
          ].join("\n"),
        );
      }
    } catch {
      continue; // An unreadable side: the invalid check or Git's conflict reports it.
    }
    if (dropped.length > 0) takenWhole.push({ path, dropped });
  }
  if (entries.length > 0) NodeFS.appendFileSync(logPath(worktree), `${entries.join("\n")}\n`);
  return { invalid, takenWhole, deletedWhole };
}

/** Values in the committed catalogs that use wording Scient's terms replace. */
function auditTerms() {
  const terms = readTerms();
  let found = 0;
  for (const app of APPS) {
    const directory = NodePath.join(root, app, "src/i18n/translations");
    for (const file of NodeFS.readdirSync(directory).filter((name) => name.endsWith(".json"))) {
      const localeTerms = terms[NodePath.basename(file, ".json")] ?? [];
      if (localeTerms.length === 0) continue;
      const catalog = JSON.parse(
        NodeFS.readFileSync(NodePath.join(directory, file), "utf8"),
      ) as Catalog;
      for (const [key, value] of Object.entries(catalog)) {
        const text = messageText(value);
        for (const term of localeTerms) {
          const avoided = term.avoid.find((stem) => text.includes(stem.toLocaleLowerCase()));
          if (!avoided) continue;
          found += 1;
          console.log(
            `${app}/${file} ${key} (${term.concept}, "${avoided}"): ${JSON.stringify(value)}`,
          );
        }
      }
    }
  }
  console.log(`${found} value(s) use replaced wording.`);
}

if (import.meta.main) {
  const [command, ...rest] = process.argv.slice(2);
  if (command === "upstream-driver") process.exitCode = runDriver(rest);
  else if (command === "driver") process.exitCode = runDriver(rest, { upstream: false });
  else if (command === "terms") auditTerms();
  else {
    console.error("usage: merge-i18n-catalogs.ts upstream-driver %O %A %B %P %X %Y | terms");
    process.exitCode = 2;
  }
}
