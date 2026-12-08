// @effect-diagnostics nodeBuiltinImport:off globalDate:off -- Split per-watch files under the Library lock.
import * as NodeCrypto from "node:crypto";
import * as NodeFSP from "node:fs/promises";
import * as NodePath from "node:path";

import * as Schema from "effect/Schema";

import { withScientLibraryLock } from "./libraryLock.ts";
import type { ScientLibraryLocation } from "./libraryRoot.ts";
import {
  LegacyLiteratureWatchV1,
  LiteratureWatchBriefing,
  LiteratureWatchHeader,
  LiteratureWatchRun,
  LiteratureWatchSeenFile,
  type LiteratureWatchDefinition,
  type LiteratureWatchSeen,
  type PublishLiteratureWatchResult,
  summarizeLiteratureWatchBriefing,
} from "./literatureWatch.ts";
import type { ScientSourceActor } from "./model.ts";
import {
  assertSafeIdentifier,
  atomicWriteJson,
  ensureDirectory,
  isNodeError,
  readBoundedJson,
  replaceFileAtomically,
  snapshot,
} from "./storeFiles.ts";

const WATCHES_DIRECTORY = "watches";
const HEADER_FILE = "watch.json";
const SEEN_FILE = "seen.json";
const RUN_FILE = "run.json";
const BRIEFINGS_DIRECTORY = "briefings";

const MAX_HEADER_BYTES = 2 * 1024 * 1024;
const MAX_BRIEFING_BYTES = 4 * 1024 * 1024;
const MAX_SEEN_BYTES = 32 * 1024 * 1024;
const MAX_RUN_BYTES = 64 * 1024 * 1024;
const MAX_LEGACY_BYTES = 64 * 1024 * 1024;

/** An open run older than this is fetched again rather than resumed. */
const RUN_REUSE_MS = 24 * 60 * 60 * 1000;

const checkHeader = Schema.decodeUnknownSync(LiteratureWatchHeader);
const checkBriefing = Schema.decodeUnknownSync(LiteratureWatchBriefing);
const checkSeen = Schema.decodeUnknownSync(LiteratureWatchSeenFile);

// @effect-diagnostics-next-line extendsNativeError:off - The source stores are Promise-based; callers catch native errors.
export class LiteratureWatchNotFoundError extends Error {
  constructor() {
    super("That watch does not exist.");
  }
}

// @effect-diagnostics-next-line extendsNativeError:off - The source stores are Promise-based; callers catch native errors.
export class LiteratureWatchBriefingNotFoundError extends Error {
  constructor() {
    super("That briefing is not in this watch.");
  }
}

// @effect-diagnostics-next-line extendsNativeError:off - The source stores are Promise-based; callers catch native errors.
export class LiteratureWatchStaleRunError extends Error {
  constructor() {
    super("That run is no longer open; the watch changed while it searched. Start a new run.");
  }
}

function watchesDirectory(library: ScientLibraryLocation) {
  return NodePath.join(library.root, WATCHES_DIRECTORY);
}

function watchDir(library: ScientLibraryLocation, watchId: string) {
  assertSafeIdentifier(watchId, "Watch ID");
  return NodePath.join(watchesDirectory(library), watchId);
}

function headerPath(library: ScientLibraryLocation, watchId: string) {
  return NodePath.join(watchDir(library, watchId), HEADER_FILE);
}

function seenPath(library: ScientLibraryLocation, watchId: string) {
  return NodePath.join(watchDir(library, watchId), SEEN_FILE);
}

function runPath(library: ScientLibraryLocation, watchId: string) {
  return NodePath.join(watchDir(library, watchId), RUN_FILE);
}

function briefingsDir(library: ScientLibraryLocation, watchId: string) {
  return NodePath.join(watchDir(library, watchId), BRIEFINGS_DIRECTORY);
}

function briefingPath(library: ScientLibraryLocation, watchId: string, briefingId: string) {
  assertSafeIdentifier(briefingId, "Briefing ID");
  return NodePath.join(briefingsDir(library, watchId), `${briefingId}.json`);
}

function legacyWatchPath(library: ScientLibraryLocation, watchId: string) {
  assertSafeIdentifier(watchId, "Watch ID");
  return NodePath.join(watchesDirectory(library), `${watchId}.json`);
}

function legacyRunPath(library: ScientLibraryLocation, watchId: string) {
  assertSafeIdentifier(watchId, "Watch ID");
  return NodePath.join(watchesDirectory(library), `${watchId}.run.json`);
}

async function writeHeader(library: ScientLibraryLocation, header: LiteratureWatchHeader) {
  const dir = watchDir(library, header.watchId);
  await ensureDirectory(dir);
  await atomicWriteJson(headerPath(library, header.watchId), checkHeader(header), MAX_HEADER_BYTES);
}

async function writeBriefing(
  library: ScientLibraryLocation,
  watchId: string,
  briefing: LiteratureWatchBriefing,
) {
  const dir = briefingsDir(library, watchId);
  await ensureDirectory(dir);
  await atomicWriteJson(
    briefingPath(library, watchId, briefing.briefingId),
    checkBriefing(briefing),
    MAX_BRIEFING_BYTES,
  );
}

/** Compact JSON (not pretty-printed) keeps 60k seen entries ~4x smaller and faster to parse. */
async function writeSeen(
  library: ScientLibraryLocation,
  watchId: string,
  entries: ReadonlyArray<LiteratureWatchSeen>,
) {
  const dir = watchDir(library, watchId);
  await ensureDirectory(dir);
  const payload = checkSeen({ formatVersion: 1, entries });
  const serialized = `${JSON.stringify(payload)}\n`;
  if (Buffer.byteLength(serialized, "utf8") > MAX_SEEN_BYTES) {
    throw new Error("Watch seen ledger exceeds the safe size limit.");
  }
  await replaceFileAtomically(seenPath(library, watchId), serialized);
}

function legacyToHeader(legacy: LegacyLiteratureWatchV1): LiteratureWatchHeader {
  const { formatVersion: _v, seen: _seen, briefings, ...rest } = legacy;
  return checkHeader({
    ...rest,
    formatVersion: 2,
    briefingIndex: briefings.map(summarizeLiteratureWatchBriefing),
  });
}

/** Migrates a legacy v1 `watches/<id>.json` file into the split v2 directory under the Library lock. */
async function migrateLegacyIfNeeded(
  library: ScientLibraryLocation,
  watchId: string,
): Promise<LiteratureWatchHeader | null> {
  if ((await snapshot(headerPath(library, watchId))) === "file") {
    return readBoundedJson(headerPath(library, watchId), MAX_HEADER_BYTES, LiteratureWatchHeader);
  }
  const legacyFile = legacyWatchPath(library, watchId);
  if ((await snapshot(legacyFile)) !== "file") return null;
  const legacy = await readBoundedJson(legacyFile, MAX_LEGACY_BYTES, LegacyLiteratureWatchV1);
  const header = legacyToHeader(legacy);
  await writeSeen(library, watchId, legacy.seen);
  for (const briefing of legacy.briefings) {
    await writeBriefing(library, watchId, briefing);
  }
  await writeHeader(library, header);
  await NodeFSP.rm(legacyFile, { force: true });
  await NodeFSP.rm(legacyRunPath(library, watchId), { force: true });
  return header;
}

/** Reads the compact watch header (~2–4 KB) without loading `seen.json` or briefing bodies. */
export async function readLiteratureWatchHeader(
  library: ScientLibraryLocation,
  watchId: string,
): Promise<LiteratureWatchHeader> {
  const filePath = headerPath(library, watchId);
  if ((await snapshot(filePath)) === "file") {
    return readBoundedJson(filePath, MAX_HEADER_BYTES, LiteratureWatchHeader);
  }
  const legacyFile = legacyWatchPath(library, watchId);
  if ((await snapshot(legacyFile)) === "file") {
    const legacy = await readBoundedJson(legacyFile, MAX_LEGACY_BYTES, LegacyLiteratureWatchV1);
    return legacyToHeader(legacy);
  }
  throw new LiteratureWatchNotFoundError();
}

/** Reads one briefing by ID (O(1) file read; never touches other briefings or `seen.json`). */
export async function readLiteratureWatchBriefing(
  library: ScientLibraryLocation,
  watchId: string,
  briefingId: string,
): Promise<LiteratureWatchBriefing> {
  const filePath = briefingPath(library, watchId, briefingId);
  if ((await snapshot(filePath)) === "file") {
    return readBoundedJson(filePath, MAX_BRIEFING_BYTES, LiteratureWatchBriefing);
  }
  const legacyFile = legacyWatchPath(library, watchId);
  if ((await snapshot(legacyFile)) === "file") {
    const legacy = await readBoundedJson(legacyFile, MAX_LEGACY_BYTES, LegacyLiteratureWatchV1);
    const found = legacy.briefings.find((entry) => entry.briefingId === briefingId);
    if (found) return found;
  }
  throw new LiteratureWatchBriefingNotFoundError();
}

/** Reads recent briefings (up to `limit`, newest first) for triage/context without loading all 52. */
export async function readRecentLiteratureWatchBriefings(
  library: ScientLibraryLocation,
  header: LiteratureWatchHeader,
  limit = 6,
): Promise<ReadonlyArray<LiteratureWatchBriefing>> {
  const results: LiteratureWatchBriefing[] = [];
  for (const entry of header.briefingIndex.slice(0, limit)) {
    try {
      results.push(await readLiteratureWatchBriefing(library, header.watchId, entry.briefingId));
    } catch {
      // A single damaged briefing file does not block reading the watch.
    }
  }
  return results;
}

/** Reads the seen ledger (only needed by run, publish, and retune). */
export async function readLiteratureWatchSeen(
  library: ScientLibraryLocation,
  watchId: string,
): Promise<ReadonlyArray<LiteratureWatchSeen>> {
  const filePath = seenPath(library, watchId);
  if ((await snapshot(filePath)) === "file") {
    const decoded = await readBoundedJson(filePath, MAX_SEEN_BYTES, LiteratureWatchSeenFile);
    return decoded.entries;
  }
  const legacyFile = legacyWatchPath(library, watchId);
  if ((await snapshot(legacyFile)) === "file") {
    const legacy = await readBoundedJson(legacyFile, MAX_LEGACY_BYTES, LegacyLiteratureWatchV1);
    return legacy.seen;
  }
  return [];
}

/** Lists every watch header, newest change first; unreadable watches are reported, not fatal. */
export async function listLiteratureWatches(library: ScientLibraryLocation): Promise<{
  readonly watches: ReadonlyArray<LiteratureWatchHeader>;
  readonly issues: ReadonlyArray<string>;
}> {
  const directory = watchesDirectory(library);
  if ((await snapshot(directory)) !== "directory") return { watches: [], issues: [] };
  const watches: LiteratureWatchHeader[] = [];
  const seenIds = new Set<string>();
  const issues: string[] = [];
  const entries = await NodeFSP.readdir(directory, { withFileTypes: true });
  for (const entry of entries) {
    if (entry.isDirectory()) {
      const file = NodePath.join(directory, entry.name, HEADER_FILE);
      if ((await snapshot(file)) !== "file") continue;
      try {
        const header = await readBoundedJson(file, MAX_HEADER_BYTES, LiteratureWatchHeader);
        watches.push(header);
        seenIds.add(header.watchId);
      } catch {
        issues.push(`${WATCHES_DIRECTORY}/${entry.name}/${HEADER_FILE} could not be read.`);
      }
    }
  }
  // Support legacy v1 single-file watches alongside split directories.
  for (const entry of entries) {
    if (!entry.isFile() || !entry.name.endsWith(".json") || entry.name.endsWith(".run.json")) {
      continue;
    }
    const id = entry.name.slice(0, -".json".length);
    if (seenIds.has(id)) continue;
    try {
      const legacy = await readBoundedJson(
        NodePath.join(directory, entry.name),
        MAX_LEGACY_BYTES,
        LegacyLiteratureWatchV1,
      );
      watches.push(legacyToHeader(legacy));
    } catch {
      issues.push(`${WATCHES_DIRECTORY}/${entry.name} could not be read.`);
    }
  }
  return {
    watches: watches.toSorted((left, right) => right.updatedAt.localeCompare(left.updatedAt)),
    issues,
  };
}

/** Atomically creates a new watch with its runner and pause state in a single lock hold. */
export async function createLiteratureWatch(
  library: ScientLibraryLocation,
  input: {
    readonly definition: LiteratureWatchDefinition;
    readonly actor: ScientSourceActor;
    readonly now: Date;
    readonly paused?: boolean;
    readonly runner?: unknown;
  },
): Promise<LiteratureWatchHeader> {
  const at = input.now.toISOString();
  const header: LiteratureWatchHeader = {
    formatVersion: 2,
    watchId: `watch-${NodeCrypto.randomUUID()}`,
    ...input.definition,
    ...(input.paused ? { paused: true as const } : {}),
    ...(input.runner !== undefined ? { runner: input.runner } : {}),
    covered: {},
    briefingIndex: [],
    createdAt: at,
    createdBy: input.actor,
    updatedAt: at,
  };
  await withScientLibraryLock(library.root, async () => {
    await writeSeen(library, header.watchId, []);
    await writeHeader(library, header);
  });
  return header;
}

/** Reads, transforms, and writes a watch header under the Library lock. */
export async function changeLiteratureWatchHeader(
  library: ScientLibraryLocation,
  watchId: string,
  change: (
    header: LiteratureWatchHeader,
  ) =>
    | LiteratureWatchHeader
    | { readonly header: LiteratureWatchHeader; readonly retuneSeen?: boolean }
    | Promise<
        | LiteratureWatchHeader
        | { readonly header: LiteratureWatchHeader; readonly retuneSeen?: boolean }
      >,
): Promise<LiteratureWatchHeader> {
  return withScientLibraryLock(library.root, async () => {
    const current = await migrateLegacyIfNeeded(library, watchId);
    if (!current) throw new LiteratureWatchNotFoundError();
    const outcome = await change(current);
    const next = "header" in outcome ? outcome.header : outcome;
    const retuneSeen = "retuneSeen" in outcome ? outcome.retuneSeen === true : false;
    if (next === current && !retuneSeen) return current;
    if (retuneSeen) {
      const seen = await readLiteratureWatchSeen(library, watchId);
      await writeSeen(
        library,
        watchId,
        seen.filter((entry) => entry.fate === "shown"),
      );
    }
    await writeHeader(library, next);
    if ((next.revision ?? 0) !== (current.revision ?? 0)) {
      await NodeFSP.rm(runPath(library, watchId), { force: true });
    }
    return next;
  });
}

/** Updates one briefing file and refreshes its summary in `watch.json` without touching `seen.json`. */
export async function changeLiteratureWatchBriefing(
  library: ScientLibraryLocation,
  watchId: string,
  briefingId: string,
  change: (briefing: LiteratureWatchBriefing) => LiteratureWatchBriefing,
  now: Date,
): Promise<{ readonly header: LiteratureWatchHeader; readonly briefing: LiteratureWatchBriefing }> {
  return withScientLibraryLock(library.root, async () => {
    const currentHeader = await migrateLegacyIfNeeded(library, watchId);
    if (!currentHeader) throw new LiteratureWatchNotFoundError();
    const currentBriefing = await readLiteratureWatchBriefing(library, watchId, briefingId);
    const nextBriefing = change(currentBriefing);
    if (nextBriefing === currentBriefing) {
      return { header: currentHeader, briefing: currentBriefing };
    }
    await writeBriefing(library, watchId, nextBriefing);
    const summary = summarizeLiteratureWatchBriefing(nextBriefing);
    const nextHeader: LiteratureWatchHeader = {
      ...currentHeader,
      briefingIndex: currentHeader.briefingIndex.map((entry) =>
        entry.briefingId === briefingId ? summary : entry,
      ),
      updatedAt: now.toISOString(),
    };
    await writeHeader(library, nextHeader);
    return { header: nextHeader, briefing: nextBriefing };
  });
}

export async function deleteLiteratureWatch(
  library: ScientLibraryLocation,
  watchId: string,
): Promise<LiteratureWatchHeader> {
  return withScientLibraryLock(library.root, async () => {
    const header = await readLiteratureWatchHeader(library, watchId);
    await NodeFSP.rm(watchDir(library, watchId), { recursive: true, force: true });
    await NodeFSP.rm(legacyWatchPath(library, watchId), { force: true });
    await NodeFSP.rm(legacyRunPath(library, watchId), { force: true });
    return header;
  });
}

const isCurrentRun = (run: LiteratureWatchRun, header: LiteratureWatchHeader) =>
  (run.revision ?? 0) === (header.revision ?? 0) &&
  run.basedOn === header.briefingIndex[0]?.briefingId &&
  run.services.every((service) => service.planned !== undefined);

/** The open run if it is recent and planned from the watch as it stands, else null. */
export async function resumableLiteratureWatchRun(
  library: ScientLibraryLocation,
  watchId: string,
  now: Date,
): Promise<LiteratureWatchRun | null> {
  const open = await readLiteratureWatchRun(library, watchId);
  if (!open) return null;
  const age = now.getTime() - Date.parse(open.startedAt);
  if (!Number.isFinite(age) || age < 0 || age >= RUN_REUSE_MS) return null;
  const header = await readLiteratureWatchHeader(library, watchId);
  return isCurrentRun(open, header) ? open : null;
}

/** Saves a fetched run unless another start saved one first; marks `lastRun.status = "running"`. */
export async function claimLiteratureWatchRun(
  library: ScientLibraryLocation,
  run: LiteratureWatchRun,
  now: Date,
): Promise<LiteratureWatchRun> {
  return withScientLibraryLock(library.root, async () => {
    const header = await migrateLegacyIfNeeded(library, run.watchId);
    if (!header) throw new LiteratureWatchNotFoundError();
    if (!isCurrentRun(run, header)) throw new LiteratureWatchStaleRunError();
    const standing = await resumableLiteratureWatchRun(library, run.watchId, now);
    if (standing) return standing;
    await ensureDirectory(watchDir(library, run.watchId));
    await atomicWriteJson(runPath(library, run.watchId), run, MAX_RUN_BYTES);
    await writeHeader(library, {
      ...header,
      lastRun: {
        runId: run.runId,
        status: "running",
        startedAt: run.startedAt,
      },
      updatedAt: now.toISOString(),
    });
    return run;
  });
}

/** Reads, changes, and writes the watch's open run under the Library lock. */
export async function changeLiteratureWatchRun(
  library: ScientLibraryLocation,
  watchId: string,
  runId: string,
  change: (run: LiteratureWatchRun) => LiteratureWatchRun,
): Promise<LiteratureWatchRun> {
  return withScientLibraryLock(library.root, async () => {
    const run = await readLiteratureWatchRun(library, watchId);
    if (!run || run.runId !== runId) {
      throw new Error("That run is no longer open; start a new run.");
    }
    const next = change(run);
    if (next === run) return run;
    await atomicWriteJson(runPath(library, watchId), next, MAX_RUN_BYTES);
    return next;
  });
}

/** The watch's open run, or null when none exists or its file cannot be read. */
export async function readLiteratureWatchRun(
  library: ScientLibraryLocation,
  watchId: string,
): Promise<LiteratureWatchRun | null> {
  const filePath = runPath(library, watchId);
  if ((await snapshot(filePath)) !== "file") return null;
  return readBoundedJson(filePath, MAX_RUN_BYTES, LiteratureWatchRun).catch(() => null);
}

/** Publishes the open run into its briefing file, updates header & seen, and removes `run.json`. */
export async function finishLiteratureWatchRun(
  library: ScientLibraryLocation,
  watchId: string,
  runId: string,
  publish: (
    header: LiteratureWatchHeader,
    seen: ReadonlyArray<LiteratureWatchSeen>,
    run: LiteratureWatchRun,
  ) => PublishLiteratureWatchResult,
): Promise<{ readonly header: LiteratureWatchHeader; readonly briefing: LiteratureWatchBriefing }> {
  return withScientLibraryLock(library.root, async () => {
    const header = await migrateLegacyIfNeeded(library, watchId);
    if (!header) throw new LiteratureWatchNotFoundError();
    const run = await readLiteratureWatchRun(library, watchId);
    // Retrying publish finds its own briefing already saved (idempotent).
    if (header.briefingIndex.some((entry) => entry.briefingId === runId)) {
      if (run?.runId === runId) await NodeFSP.rm(runPath(library, watchId), { force: true });
      const existing = await readLiteratureWatchBriefing(library, watchId, runId);
      return { header, briefing: existing };
    }
    if (!run || run.runId !== runId) {
      throw new Error("That run is no longer open; start a new run.");
    }
    const seen = await readLiteratureWatchSeen(library, watchId);
    const result = publish(header, seen, run);
    await writeBriefing(library, watchId, result.briefing);
    await writeSeen(library, watchId, result.seen);
    await writeHeader(library, result.header);
    await NodeFSP.rm(runPath(library, watchId), { force: true });
    for (const evictedId of result.evictedBriefingIds) {
      await NodeFSP.rm(briefingPath(library, watchId, evictedId), { force: true }).catch((err) => {
        if (!isNodeError(err, "ENOENT")) throw err;
      });
    }
    return { header: result.header, briefing: result.briefing };
  });
}
