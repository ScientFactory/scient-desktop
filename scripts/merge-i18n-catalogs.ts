#!/usr/bin/env node
// @effect-diagnostics nodeBuiltinImport:off globalConsole:off - a Git merge driver; synchronous Node APIs keep it small and dependency-free.
// Git merge driver for the generated GT catalogs, `apps/{web,mobile,desktop}/src/i18n/translations/*.json`.
//
//   node scripts/merge-i18n-catalogs.ts setup
//       Registers the driver in this clone's Git config (`.gitattributes` names it). Run once per
//       clone; `pnpm alignment:start` runs it before merging.
//   node scripts/merge-i18n-catalogs.ts driver %O %A %B %P %X %Y
//       What Git runs: merges key by key into %A (see `lib/i18n-catalog-merge.ts`) and appends the
//       keys both sides changed to the merge log (`git rev-parse --git-path scient-i18n-merge.log`,
//       or `SCIENT_I18N_MERGE_LOG`). Exits 1, leaving Git's own conflict in %A, only when a side is
//       not a JSON object.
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
export const DRIVER_COMMAND = "node scripts/merge-i18n-catalogs.ts driver %O %A %B %P %X %Y";
export const LOG_NAME = "scient-i18n-merge.log";
const root = NodePath.resolve(import.meta.dirname, "..");
const APPS = ["apps/web", "apps/mobile", "apps/desktop"];

export const readTerms = (): ScientTerms =>
  JSON.parse(
    NodeFS.readFileSync(NodePath.join(import.meta.dirname, "i18n-scient-terms.json"), "utf8"),
  ).locales;

interface CatalogFile {
  readonly text: string;
  readonly catalog: Catalog;
}

/** The catalog in a file Git handed over; an empty file is an absent side (add/add). */
function readCatalog(file: string): CatalogFile {
  const text = NodeFS.readFileSync(file, "utf8");
  if (text.trim() === "") return { text, catalog: {} };
  const catalog: unknown = JSON.parse(text);
  if (catalog === null || typeof catalog !== "object" || Array.isArray(catalog)) {
    throw new Error(`${file} is not a JSON object`);
  }
  return { text, catalog: catalog as Catalog };
}

const show = (value: unknown) => (value === undefined ? "(absent)" : JSON.stringify(value));

/** The merge log entry for one catalog, in Markdown a person can paste into the alignment record. */
export function logEntry(
  path: string,
  labels: { readonly ours: string; readonly incoming: string },
  merge: CatalogMerge,
): string {
  const { disputes, keptDeletions, termWarnings } = merge;
  const lines = [
    `### ${path}`,
    "",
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

function logPath() {
  const configured = process.env.SCIENT_I18N_MERGE_LOG;
  if (configured) return configured;
  return NodeChildProcess.execFileSync(
    "git",
    ["rev-parse", "--path-format=absolute", "--git-path", LOG_NAME],
    {
      encoding: "utf8",
    },
  ).trim();
}

/** Runs one merge as Git's driver. Returns the exit code. */
export function runDriver(args: readonly string[]): number {
  const [basePath, oursPath, incomingPath, mergedPath, oursLabel = "ours", incomingLabel] = args;
  if (!basePath || !oursPath || !incomingPath) {
    console.error("usage: merge-i18n-catalogs.ts driver %O %A %B %P %X %Y");
    return 2;
  }
  const path = mergedPath ?? oursPath;
  const labels = { ours: oursLabel, incoming: incomingLabel ?? "incoming" };
  let base: CatalogFile;
  let ours: CatalogFile;
  let incoming: CatalogFile;
  try {
    base = readCatalog(basePath);
    ours = readCatalog(oursPath);
    incoming = readCatalog(incomingPath);
  } catch (error) {
    console.error(`${path}: ${(error as Error).message}; leaving Git's line conflict.`);
    // Exit code 1 means conflicts: the result in %A is Git's own three-way text merge.
    NodeChildProcess.spawnSync(
      "git",
      [
        "merge-file",
        "-L",
        labels.ours,
        "-L",
        "base",
        "-L",
        labels.incoming,
        oursPath,
        basePath,
        incomingPath,
      ],
      { stdio: "inherit" },
    );
    return 1;
  }
  const locale = NodePath.basename(path, ".json");
  const merge = mergeCatalogs({
    base: base.catalog,
    ours: ours.catalog,
    incoming: incoming.catalog,
    terms: readTerms()[locale] ?? [],
  });
  // Unchanged bytes where a side already holds the result, so its formatting stays as committed.
  const text = sameCatalog(merge.catalog, ours.catalog)
    ? ours.text
    : sameCatalog(merge.catalog, incoming.catalog)
      ? incoming.text
      : formatCatalog(merge.catalog);
  NodeFS.writeFileSync(oursPath, text);
  NodeFS.appendFileSync(logPath(), logEntry(path, labels, merge));
  return 0;
}

/** Registers the driver in this clone's Git config. */
export function setup(cwd = root) {
  const git = (...args: string[]) =>
    NodeChildProcess.execFileSync("git", args, { cwd, encoding: "utf8" });
  git("config", "--local", `merge.${DRIVER_NAME}.name`, "Scient GT catalog merge (key by key)");
  git("config", "--local", `merge.${DRIVER_NAME}.driver`, DRIVER_COMMAND);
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
  if (command === "driver") process.exitCode = runDriver(rest);
  else if (command === "setup") {
    setup();
    console.log(`Registered the ${DRIVER_NAME} merge driver in this clone's Git config.`);
  } else if (command === "terms") auditTerms();
  else {
    console.error("usage: merge-i18n-catalogs.ts setup | driver %O %A %B %P %X %Y | terms");
    process.exitCode = 2;
  }
}
