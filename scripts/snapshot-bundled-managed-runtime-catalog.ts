#!/usr/bin/env node

// oxlint-disable effecttsgo/node-builtin-import, effecttsgo/global-date -- Release preparation owns these explicit git, clock and filesystem boundaries.
import * as NodeChildProcess from "node:child_process";
import * as NodeFSP from "node:fs/promises";
import * as NodePath from "node:path";
import * as NodeUtil from "node:util";

import { snapshotBundledManagedRuntimeCatalog } from "./lib/bundled-managed-runtime-snapshot.ts";
import { readManagedRuntimeCatalog } from "./lib/managed-runtime-catalog.ts";

const execFile = NodeUtil.promisify(NodeChildProcess.execFile);
const FEED_PATH = "apps/server/src/scient/providerLifecycle/managed-runtime-catalog.json";

function argument(name: string): string | undefined {
  const index = process.argv.indexOf(name);
  return index >= 0 ? process.argv[index + 1] : undefined;
}

const feedRef = argument("--feed-ref") ?? "origin/automation/managed-runtime-catalog-v1";
const soakDays = Number(argument("--soak-days") ?? "7");
if (!Number.isFinite(soakDays) || soakDays < 0) throw new Error("--soak-days must be >= 0.");
const bundledPath = NodePath.resolve(
  argument("--bundled") ??
    "apps/server/src/scient/providerLifecycle/bundled-managed-runtime-catalog.json",
);
const report = (message: string) => process.stderr.write(`${message}\n`);

const git = async (args: ReadonlyArray<string>) =>
  (await execFile("git", args, { maxBuffer: 64 * 1024 * 1024 })).stdout;

// Oldest first in ancestry order: commit times have one-second resolution.
const log = await git([
  "log",
  "--reverse",
  "--topo-order",
  "--format=%H %ct",
  feedRef,
  "--",
  FEED_PATH,
]);
const commits = log
  .trim()
  .split("\n")
  .filter(Boolean)
  .map((line) => {
    const [sha, seconds] = line.split(" ");
    return { sha: sha!, publishedAt: Number(seconds) * 1000 };
  });
if (commits.length === 0) throw new Error(`${feedRef} has no published catalog history.`);

const history = [];
for (const { sha, publishedAt } of commits) {
  const raw = JSON.parse(await git(["show", `${sha}:${FEED_PATH}`]));
  history.push({ publishedAt, catalog: readManagedRuntimeCatalog(raw, undefined, report) });
}

const bundled = readManagedRuntimeCatalog(
  JSON.parse(await NodeFSP.readFile(bundledPath, "utf8")),
  undefined,
  report,
);
const { catalog, changes } = snapshotBundledManagedRuntimeCatalog({
  bundled,
  history,
  now: Date.now(),
  soakMs: soakDays * 24 * 60 * 60 * 1000,
});
if (changes.length === 0) {
  process.stdout.write("The bundled catalog already has every soaked qualified release.\n");
} else {
  await NodeFSP.writeFile(bundledPath, `${JSON.stringify(catalog, null, 2)}\n`);
  for (const change of changes) {
    process.stdout.write(`${change.provider}: ${change.from} -> ${change.to}\n`);
  }
}
