// oxlint-disable effecttsgo/node-builtin-import -- Merge receipts and distinct pairs are library files.
import * as NodeFSP from "node:fs/promises";
import * as NodePath from "node:path";

import * as Schema from "effect/Schema";

import { refreshFolderIndex, type FolderIndex } from "./folderIndex.ts";
import { readLibraryAliasesAt, resolveScientLibraryAlias } from "./libraryAliases.ts";
import type { ScientLibraryAliases } from "./libraryAliases.ts";
import { ScientLibraryMerge } from "./libraryMergeReceipt.ts";
import { pairKey } from "./libraryDuplicates.ts";
import { ScientSourceActor } from "./model.ts";
import type { ScientLibraryIdentityProblem } from "./sourceIdentity.ts";
import { readBoundedJson, snapshot } from "./storeFiles.ts";

export const SCIENT_LIBRARY_MERGES_DIRECTORY = "merges";
const DISTINCT_PAIRS_FILE = "distinct-pairs.json";
export const SCIENT_LIBRARY_MAX_MERGE_BYTES = 8 * 1024 * 1024;
export const SCIENT_LIBRARY_MAX_DISTINCT_PAIRS_BYTES = 16 * 1024 * 1024;
const NonEmptyString = Schema.String.check(Schema.isTrimmed(), Schema.isNonEmpty());

export const ScientLibraryDistinctPair = Schema.Struct({
  sourceIds: Schema.Tuple([NonEmptyString, NonEmptyString]),
  /** A person's or agent's decision, or copies of one project that diverged (written by the move). */
  reason: Schema.Literals(["marked-distinct", "divergent-copies"]),
  markedAt: NonEmptyString,
  markedBy: ScientSourceActor,
});
export type ScientLibraryDistinctPair = typeof ScientLibraryDistinctPair.Type;
const DistinctPairsFile = Schema.Struct({
  formatVersion: Schema.Literal(1),
  pairs: Schema.Array(ScientLibraryDistinctPair),
});

/** A receipt this Scient cannot read, with the source IDs still legible in it. */
export interface ScientLibraryDamagedReceipt {
  readonly mergeId: string;
  readonly sourceIds: ReadonlyArray<string>;
}

export async function readScientLibraryDistinctPairs(
  root: string,
): Promise<ReadonlyArray<ScientLibraryDistinctPair>> {
  const filePath = NodePath.join(root, DISTINCT_PAIRS_FILE);
  const state = await snapshot(filePath);
  if (state === "missing") return [];
  if (state !== "file") throw new Error(`${DISTINCT_PAIRS_FILE} is not a safe regular file.`);
  return (
    await readBoundedJson(filePath, SCIENT_LIBRARY_MAX_DISTINCT_PAIRS_BYTES, DistinctPairsFile)
  ).pairs;
}

export function scientLibraryDistinctPairsPath(root: string): string {
  return NodePath.join(root, DISTINCT_PAIRS_FILE);
}

async function legibleSourceIds(filePath: string): Promise<ReadonlyArray<string>> {
  const stats = await NodeFSP.lstat(filePath).catch(() => null);
  if (!stats?.isFile()) return [];
  const handle = await NodeFSP.open(filePath, "r");
  try {
    const buffer = Buffer.alloc(Math.min(stats.size, SCIENT_LIBRARY_MAX_MERGE_BYTES));
    const { bytesRead } = await handle.read(buffer, 0, buffer.length, 0);
    const text = buffer.subarray(0, bytesRead).toString("utf8");
    return [
      ...new Set(
        [...text.matchAll(/"(?:survivorId|loserId)"\s*:\s*"([^"\\]+)"/gu)].map(
          (match) => match[1]!,
        ),
      ),
    ];
  } finally {
    await handle.close();
  }
}

/**
 * Every merge receipt in `merges/`, decoded whole (the engine's own schema). Receipts are never pruned: they hold
 * the Undo decisions. One that cannot be read is returned as damaged, never skipped silently.
 */
export async function readScientLibraryMergeReceipts(root: string): Promise<{
  readonly receipts: ReadonlyArray<ScientLibraryMerge>;
  readonly damaged: ReadonlyArray<ScientLibraryDamagedReceipt>;
}> {
  const directory = NodePath.join(root, SCIENT_LIBRARY_MERGES_DIRECTORY);
  if ((await snapshot(directory)) !== "directory") return { receipts: [], damaged: [] };
  const receipts: Array<ScientLibraryMerge> = [];
  const damaged: ScientLibraryDamagedReceipt[] = [];
  const entries = (await NodeFSP.readdir(directory, { withFileTypes: true })).toSorted((a, b) =>
    a.name < b.name ? -1 : 1,
  );
  for (const entry of entries) {
    if (entry.isDirectory() || !entry.name.endsWith(".json")) continue;
    const file = await readMergeReceiptFile(directory, entry.name);
    if ("receipt" in file) receipts.push(file.receipt);
    else damaged.push(file.damaged);
  }
  return { receipts, damaged };
}

type MergeReceiptFile =
  | { readonly receipt: ScientLibraryMerge }
  | { readonly damaged: ScientLibraryDamagedReceipt };

async function readMergeReceiptFile(directory: string, name: string): Promise<MergeReceiptFile> {
  const filePath = NodePath.join(directory, name);
  try {
    return {
      receipt: await readBoundedJson(filePath, SCIENT_LIBRARY_MAX_MERGE_BYTES, ScientLibraryMerge),
    };
  } catch {
    return {
      damaged: {
        mergeId: name.slice(0, -".json".length),
        sourceIds: await legibleSourceIds(filePath).catch(() => []),
      },
    };
  }
}

type IntakeMergeReceipt = Pick<ScientLibraryMerge, "survivorId" | "loserId" | "state">;
type IndexedMergeReceipt =
  | { readonly receipt: IntakeMergeReceipt }
  | { readonly damaged: ScientLibraryDamagedReceipt }
  | { readonly unsafe: string };

/** Derived from the receipt files and rebuilt from them, by merges folder. */
const mergeReceiptIndexes = new Map<string, FolderIndex<IndexedMergeReceipt>>();

/**
 * What intake reads of `readScientLibraryMergeReceipts`, in the same order, from an index that
 * reads only new or changed receipts again (see `refreshFolderIndex`): intake asks once per
 * imported paper, and receipts are never pruned. Every receipt write replaces its file.
 */
async function indexMergeReceipts(root: string): Promise<{
  readonly receipts: ReadonlyArray<IntakeMergeReceipt>;
  readonly damaged: ReadonlyArray<ScientLibraryDamagedReceipt>;
}> {
  const directory = NodePath.join(root, SCIENT_LIBRARY_MERGES_DIRECTORY);
  const index =
    (await snapshot(directory)) === "directory"
      ? await refreshFolderIndex<IndexedMergeReceipt>({
          folder: directory,
          previous: mergeReceiptIndexes.get(directory),
          read: async (name) => {
            const file = await readMergeReceiptFile(directory, name);
            if (!("receipt" in file)) return file;
            const { survivorId, loserId, state } = file.receipt;
            return { receipt: { survivorId, loserId, state } };
          },
          unsafe: (filePath) => ({ unsafe: filePath }),
          unsafeFolderMessage: "The Scient Library merges folder is unsafe.",
        })
      : null;
  // A receipt that failed to read may have failed only for now (EBUSY, EMFILE): keep no index
  // holding one, so the next intake reads it again, as the direct reader does.
  if (index && ![...index.files.values()].some(({ value }) => "damaged" in value)) {
    mergeReceiptIndexes.set(directory, index);
  } else mergeReceiptIndexes.delete(directory);
  const receipts: IntakeMergeReceipt[] = [];
  const damaged: ScientLibraryDamagedReceipt[] = [];
  const files = [...(index?.files ?? [])].toSorted(([a], [b]) => (a < b ? -1 : 1));
  for (const [name, { value }] of files) {
    if ("receipt" in value) receipts.push(value.receipt);
    else if ("damaged" in value) damaged.push(value.damaged);
    // Not a plain file: a folder is skipped, anything else names no source.
    else if (!(await NodeFSP.lstat(value.unsafe).catch(() => null))?.isDirectory()) {
      damaged.push({ mergeId: name.slice(0, -".json".length), sourceIds: [] });
    }
  }
  return { receipts, damaged };
}

export interface ScientLibraryExclusions {
  readonly isDistinct: (left: string, right: string) => boolean;
  /** Why a pair that agrees is still never merged automatically, or null. */
  readonly keptApart: (left: string, right: string) => ScientLibraryIdentityProblem | null;
  /** IDs a live merge alias still forwards; a new record must not take one. */
  readonly forwarded: (sourceId: string) => boolean;
  readonly damaged: ReadonlyArray<ScientLibraryDamagedReceipt>;
}

/**
 * Distinct pairs, undone merges and merges whose Undo stopped after bringing the merged-away
 * source back. Aliases are followed, except one whose merged-away source is live again, so neither
 * a later merge of either side nor a third copy reunites them. A damaged receipt keeps every record
 * it still names out of automatic merging, and every record when it names none.
 */
export function scientLibraryExclusionsFrom(input: {
  readonly distinctPairs: ReadonlyArray<ScientLibraryDistinctPair>;
  readonly receipts: ReadonlyArray<Pick<ScientLibraryMerge, "survivorId" | "loserId" | "state">>;
  readonly damaged: ReadonlyArray<ScientLibraryDamagedReceipt>;
  readonly aliases: ScientLibraryAliases;
  readonly live: ReadonlySet<string>;
}): ScientLibraryExclusions {
  const aliases = new Map(
    [...input.aliases].filter(([sourceId, alias]) => !input.live.has(sourceId) && !alias.undoneAt),
  );
  const resolve = (sourceId: string) => resolveScientLibraryAlias(aliases, sourceId);
  const index = (pairs: ReadonlyArray<readonly [string, string]>) => {
    const keys = new Set<string>();
    for (const [left, right] of pairs) {
      const [leftId, rightId] = [resolve(left), resolve(right)];
      if (leftId !== rightId) keys.add(pairKey(leftId, rightId));
    }
    return (left: string, right: string) => keys.has(pairKey(resolve(left), resolve(right)));
  };
  const isDistinct = index(input.distinctPairs.map((pair) => pair.sourceIds));
  const wasUnmerged = index(
    input.receipts
      .filter(
        (receipt) =>
          receipt.state === "undone" ||
          (receipt.state === "done" && input.live.has(receipt.loserId)),
      )
      .map((receipt) => [receipt.survivorId, receipt.loserId] as const),
  );
  const unreadableAll = input.damaged.some((receipt) => receipt.sourceIds.length === 0);
  const unreadable = new Set(
    input.damaged.flatMap((receipt) => receipt.sourceIds.flatMap((id) => [id, resolve(id)])),
  );
  return {
    isDistinct,
    keptApart: (left, right) =>
      wasUnmerged(left, right)
        ? "merge-undone"
        : unreadableAll ||
            [left, right].some((id) => unreadable.has(id) || unreadable.has(resolve(id)))
          ? "merge-record-unreadable"
          : null,
    forwarded: (sourceId) => resolve(sourceId) !== sourceId,
    damaged: input.damaged,
  };
}

/** The exclusions of the library at `root`, for intake: which records may be reused. */
export async function readScientLibraryExclusions(
  root: string,
  live: ReadonlySet<string>,
): Promise<ScientLibraryExclusions> {
  const [distinctPairs, { receipts, damaged }, aliases] = await Promise.all([
    readScientLibraryDistinctPairs(root),
    indexMergeReceipts(root),
    readLibraryAliasesAt(root),
  ]);
  return scientLibraryExclusionsFrom({ distinctPairs, receipts, damaged, aliases, live });
}
