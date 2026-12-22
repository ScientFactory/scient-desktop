// oxlint-disable effecttsgo/node-builtin-import -- Tests exercise real project and library folders.
import * as NodeCrypto from "node:crypto";
import * as NodeFSP from "node:fs/promises";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

import { initializeScientProject } from "@scientfactory/project-init";
import {
  editableMetadataFromRecord,
  type ScientSourceCandidate,
} from "@scientfactory/scient-sources";
import * as LibraryBackup from "@scientfactory/scient-sources/library-backup";
import * as LibraryJoin from "@scientfactory/scient-sources/library-join";
import * as LibraryRestore from "@scientfactory/scient-sources/library-restore";
import {
  mergeScientLibrarySources,
  undoScientLibraryMerge,
} from "@scientfactory/scient-sources/library-merge";
import { recordScientLibraryNoticeCheck } from "@scientfactory/scient-sources/library-notice-watch";
import {
  changeScientLibraryReview,
  listScientLibraryReviewIds,
} from "@scientfactory/scient-sources/library-reviews";
import { keepScientDisplacedCopies } from "@scientfactory/scient-sources/project-displaced-copies";
import {
  ensureScientLibrary,
  scientLibraryLocation,
  scientLibraryRootFor,
} from "@scientfactory/scient-sources/library-root";
import {
  moveScientProjectPins,
  pinScientLibrarySource,
  readScientProjectPins,
  refreshScientProjectPinSnapshots,
  renameScientProjectPinKey,
  setScientProjectPinNote,
} from "@scientfactory/scient-sources/project-pins";
import {
  importScientSource,
  listScientSourceRecords,
  readScientSourceRecord,
  removeScientSource,
  updateScientSourceNote,
} from "@scientfactory/scient-sources/store";
import { afterEach, describe, expect, it, vi } from "@effect/vitest";
import {
  ScientSourceDetailResult,
  ScientSourceMetadataUpdateRequest,
  ScientSourceMetadataUpdateResult,
  ScientSourceNoteUpdateResult,
  ScientSourcesDuplicatesResult,
} from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";

import { childProjects } from "./LibraryTree.ts";
import { ServerConfig } from "../../config.ts";
import { beginBibliographyFileImport } from "./BibliographyFileAdapter.ts";
import { libraryBackupStatus } from "./LibraryBackupRuns.ts";
import { libraryJoinStatus } from "./LibraryJoinRuns.ts";
import {
  cancelLibraryRestore,
  finishLibraryRestoreAtStart,
  libraryRestoreStatus,
  startLibraryRestore,
} from "./LibraryRestoreRuns.ts";
import { libraryImportPinInstance } from "./LibraryImportPins.ts";
import {
  bulkUpdateLibrarySources,
  exportLibrarySources,
  libraryDuplicates,
  libraryImportTarget,
  libraryOverview,
  libraryRecentChanges,
  libraryReview,
  librarySourceDetail,
  organizeLibrarySources,
  removeLibrarySource,
  restoreLibrarySource,
  updateLibraryPersonalNote,
  updateLibraryProjectNote,
  updateLibrarySourceMetadata,
} from "./LibrarySourcesRoutes.ts";
import { setLibraryReadingState } from "./LibraryProjectSources.ts";
import { createScientSourceCollection } from "@scientfactory/scient-sources/collections";
import { advanceSourceImport, beginZoteroImport } from "./ScientSourcesCoordinator.ts";
import {
  ScientSourcesBackend,
  resolveScientLibraryStoreAt,
  type ScientSourcesAccess,
} from "./SourcesBackend.ts";

const fixtures: string[] = [];
const ada = { creatorType: "author", givenName: "Ada", familyName: "Lovelace", literalName: null };

afterEach(async () => {
  vi.useRealTimers();
  await Promise.all(
    fixtures.splice(0).map((root) => NodeFSP.rm(root, { recursive: true, force: true })),
  );
});

async function project(base: string, name: string) {
  const root = NodePath.join(base, name);
  await NodeFSP.mkdir(root);
  await initializeScientProject({ root });
  return root;
}

async function setup() {
  const base = await NodeFSP.realpath(
    await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "scient-sources-routes-")),
  );
  fixtures.push(base);
  const stateDir = NodePath.join(base, "state");
  const libraryRoot = scientLibraryRootFor(stateDir);
  return {
    base,
    root: await project(base, "project"),
    stateDir,
    libraryRoot,
    library: scientLibraryLocation(libraryRoot),
  };
}

type Fixture = Awaited<ReturnType<typeof setup>>;

/** The store a route resolves for this project on the library backend. */
const storeFor = (fixture: Fixture, access: ScientSourcesAccess, root = fixture.root) =>
  resolveScientLibraryStoreAt(root, access).pipe(
    Effect.filterOrElse(
      (store) => store !== null,
      () => Effect.die(new Error("Expected the library backend.")),
    ),
    Effect.provideService(ServerConfig, { stateDir: fixture.stateDir } as ServerConfig["Service"]),
    Effect.provideService(ScientSourcesBackend, "library"),
  );

// The routes return before the files have been copied. Observe the real work they
// start so a slow copy cannot outlive the assertion or the fixture.
async function backUpLibrary(
  store: Parameters<typeof organizeLibrarySources>[0],
  inFolder: string,
) {
  using copy = vi.spyOn(LibraryBackup, "backUpScientLibrary");
  const result = await organizeLibrarySources(store, {
    change: { action: "back-up-library", inFolder },
  });
  expect(result).toEqual({ outcome: "backup-started" });
  expect(copy).toHaveBeenCalledOnce();
  await copy.mock.results[0]!.value;
  const status = libraryBackupStatus(store.library);
  if (status.state !== "done") throw new Error(`The backup is ${status.state}.`);
  return status.path;
}

async function prepareRestore(libraryRoot: string, folder: string) {
  using prepare = vi.spyOn(LibraryRestore, "prepareScientLibraryRestore");
  startLibraryRestore(libraryRoot, folder);
  expect(prepare).toHaveBeenCalledOnce();
  await prepare.mock.results[0]!.value;
}

// What a client receives: the HTTP contract keeps only the fields it names.
const encodeEditAnswer = Schema.encodeSync(ScientSourceMetadataUpdateResult);
const decodeEditRequest = Schema.decodeUnknownSync(ScientSourceMetadataUpdateRequest);
const encodeNoteAnswer = Schema.encodeSync(ScientSourceNoteUpdateResult);
const encodeDetail = Schema.encodeSync(ScientSourceDetailResult);
const encodeDuplicates = Schema.encodeSync(ScientSourcesDuplicatesResult);

async function libraryRecord(
  fixture: Fixture,
  sourceKey: string,
  overrides: Partial<ScientSourceCandidate>,
) {
  await ensureScientLibrary(fixture.libraryRoot);
  const imported = await importScientSource({
    root: fixture.library,
    operationId: NodeCrypto.randomUUID(),
    candidate: {
      sourceKey,
      type: "article",
      customType: null,
      title: null,
      creators: [ada],
      issuedRaw: "2026",
      issuedYear: 2026,
      identifiers: [],
      abstract: null,
      containerTitle: "Scient Journal",
      publisher: null,
      volume: null,
      issue: null,
      pages: null,
      language: null,
      url: null,
      tags: [],
      externalReferences: [],
      fieldProvenance: [],
      pdfAvailable: false,
      pdfFileName: null,
      pdfAttachmentCount: 0,
      ...overrides,
    },
    allowPossibleMetadataMatch: true,
  });
  if (!imported.record) throw new Error(`Expected ${sourceKey} to import.`);
  return imported.record;
}

async function pin(fixture: Fixture, sourceId: string, root = fixture.root) {
  const pinned = await pinScientLibrarySource({
    projectRoot: root,
    library: fixture.library,
    sourceId,
    actor: "user",
  });
  if (pinned.outcome === "not-found") throw new Error("Expected the pin.");
  return pinned.pin;
}

async function folderBytes(root: string): Promise<ReadonlyArray<readonly [string, string]>> {
  const entries = await NodeFSP.readdir(root, { recursive: true, withFileTypes: true }).catch(
    () => [],
  );
  const files = await Promise.all(
    entries
      .filter((item) => item.isFile())
      .map(async (item) => {
        const path = NodePath.join(item.parentPath, item.name);
        return [NodePath.relative(root, path), await NodeFSP.readFile(path, "base64")] as const;
      }),
  );
  return files.toSorted(([left], [right]) => (left < right ? -1 : left > right ? 1 : 0));
}

const entry = (key: string, title: string, doi: string) =>
  `@article{${key},\n  title = {${title}},\n  author = {Lovelace, Ada},\n  year = {2026},\n  journal = {Scient Journal},\n  doi = {${doi}}\n}\n`;

/**
 * A: pinned here under a project key that differs from its preferred key, with a project note.
 * B: in the library, not pinned here. C: pinned here, then removed from the library.
 */
async function threeSources(fixture: Fixture) {
  const a = await libraryRecord(fixture, "a", {
    title: "Vasopressin timing",
    citationKey: "lovelace2026a",
  });
  const b = await libraryRecord(fixture, "b", { title: "Lactate clearance" });
  const c = await libraryRecord(fixture, "c", { title: "Fluid balance" });
  await pin(fixture, a.sourceId);
  await renameScientProjectPinKey({
    projectRoot: fixture.root,
    citationKey: "lovelace2026a",
    to: "vasopressinHere",
  });
  await setScientProjectPinNote({
    projectRoot: fixture.root,
    citationKey: "vasopressinHere",
    note: "Why this project cites it.",
    actor: "user",
  });
  await pin(fixture, c.sourceId);
  await removeScientSource({
    root: fixture.library,
    sourceId: c.sourceId,
    expectedRevision: c.revision,
  });
  return { a, b, c };
}

describe("Library routes on the library backend", () => {
  it.effect(
    "blocks writes until an interrupted merge can finish, while keeping reads available",
    () =>
      Effect.gen(function* () {
        const fixture = yield* Effect.promise(setup);
        const store = yield* storeFor(fixture, "write");
        const recovery = yield* Effect.promise(async () => {
          const identifier = { scheme: "doi", value: "10.1000/recovery" };
          const first = await libraryRecord(fixture, "first", {
            title: "Interrupted merge",
            identifiers: [identifier],
          });
          const second = await libraryRecord(fixture, "second", { title: "Interrupted merge" });
          const merged = await mergeScientLibrarySources({
            library: fixture.library,
            sourceIds: [first.sourceId, second.sourceId],
            survivorId: first.sourceId,
          });
          if (merged.outcome !== "merged") throw new Error("Expected the source pair to merge.");
          const directory = NodePath.join(fixture.library.root, "merges", "pending");
          await NodeFSP.mkdir(directory, { recursive: true });
          const pending = NodePath.join(directory, `${merged.merge.mergeId}.json`);
          await NodeFSP.writeFile(pending, JSON.stringify({ ...merged.merge, state: "pending" }));
          const aliasesPath = NodePath.join(fixture.library.root, "aliases.json");
          const aliases = await NodeFSP.readFile(aliasesPath);
          await NodeFSP.unlink(aliasesPath);
          await NodeFSP.mkdir(aliasesPath);
          return { pending, aliasesPath, aliases, first };
        });

        const read = yield* storeFor(fixture, "read");
        expect(read.library).toEqual(store.library);
        const failure = yield* Effect.flip(storeFor(fixture, "write"));
        expect(failure).toMatchObject({ _tag: "ScientLibraryRecoveryError" });
        yield* Effect.promise(async () => {
          expect(
            (await readScientSourceRecord(fixture.library, recovery.first.sourceId))?.title,
          ).toBe(recovery.first.title);
          expect(await NodeFSP.readFile(recovery.pending, "utf8")).toContain('"state":"pending"');
          await NodeFSP.rmdir(recovery.aliasesPath);
          await NodeFSP.writeFile(recovery.aliasesPath, recovery.aliases);
        });
        const recovered = yield* storeFor(fixture, "write");
        expect(recovered.library).toEqual(store.library);
        yield* Effect.promise(async () => {
          await expect(NodeFSP.stat(recovery.pending)).rejects.toMatchObject({ code: "ENOENT" });
        });
      }),
  );

  it.effect(
    "answers unchanged while the list would be the same, and in full after any change",
    () =>
      Effect.gen(function* () {
        const fixture = yield* Effect.promise(setup);
        const { a, b } = yield* Effect.promise(() => threeSources(fixture));
        const store = yield* storeFor(fixture, "write");
        const list = (scope: "library" | "project", knownRevision?: string) =>
          Effect.promise(() =>
            libraryOverview(store, {
              scope,
              background: false,
              ...(knownRevision ? { knownRevision } : {}),
            }),
          );
        const first = yield* list("library");
        expect(first.records).toHaveLength(2);
        expect(first.revision).toBeDefined();
        const again = yield* list("library", first.revision);
        expect(again).toMatchObject({ unchanged: true, records: [], revision: first.revision });
        expect(again.scopes).toEqual(first.scopes);
        expect(again).not.toHaveProperty("organization");

        // A star rewrites the record; a new collection changes no record but the list's collections.
        yield* Effect.promise(() =>
          setLibraryReadingState(store, { sourceIds: [b.sourceId], starred: true }),
        );
        const starred = yield* list("library", first.revision);
        expect(starred).not.toHaveProperty("unchanged");
        expect(starred.records.find((row) => row.sourceId === b.sourceId)?.starred).toBe(true);
        yield* Effect.promise(() =>
          createScientSourceCollection({
            root: fixture.library,
            name: "Methods",
            sourceIds: [b.sourceId],
            actor: "user",
          }),
        );
        const filed = yield* list("library", starred.revision);
        expect(filed).not.toHaveProperty("unchanged");
        expect(filed.organization?.collections.map((collection) => collection.name)).toEqual([
          "Methods",
        ]);

        // The project's own key for a record changes its row, though no record file changes.
        const project = yield* list("project");
        expect(yield* list("project", project.revision)).toMatchObject({ unchanged: true });
        yield* Effect.promise(() =>
          renameScientProjectPinKey({
            projectRoot: fixture.root,
            citationKey: "vasopressinHere",
            to: "vasopressinNow",
          }),
        );
        const renamed = yield* list("project", project.revision);
        expect(renamed).not.toHaveProperty("unchanged");
        expect(renamed.records.find((row) => row.sourceId === a.sourceId)?.citationKey).toBe(
          "vasopressinNow",
        );
      }),
  );

  it.effect("lists what the weekly check found for the sources still held, until Dismiss", () =>
    Effect.gen(function* () {
      const fixture = yield* Effect.promise(setup);
      const [held, trashed] = yield* Effect.promise(() =>
        Promise.all([
          libraryRecord(fixture, "held", {
            title: "Still in the Library",
            identifiers: [{ scheme: "doi", value: "10.1000/held" }],
          }),
          libraryRecord(fixture, "trashed", {
            title: "Moved to the Trash since",
            identifiers: [{ scheme: "doi", value: "10.1000/trashed" }],
          }),
        ]),
      );
      const retraction = [{ kind: "retraction" as const, source: "retraction-watch" }];
      yield* Effect.promise(() =>
        recordScientLibraryNoticeCheck({
          library: fixture.library,
          found: {
            notices: new Map([
              ["doi:10.1000/held", retraction],
              ["doi:10.1000/trashed", retraction],
            ]),
            reinstated: new Set(),
          },
          etag: null,
          checkedAt: "2026-11-15T10:00:00.000Z",
        }),
      );
      yield* Effect.promise(() =>
        removeScientSource({
          root: fixture.library,
          sourceId: trashed.sourceId,
          expectedRevision: trashed.revision + 1,
        }),
      );
      const store = yield* storeFor(fixture, "write");
      // Asked from a project that cites neither: the line is about the whole Library.
      const overview = Effect.promise(() =>
        libraryOverview(store, { scope: "project", background: false }),
      );
      expect((yield* overview).noticeChanges).toEqual([
        { sourceId: held.sourceId, kind: "retraction", change: "added" },
      ]);
      expect(
        yield* Effect.promise(() =>
          organizeLibrarySources(store, { change: { action: "dismiss-notice-changes" } }),
        ),
      ).toEqual({ outcome: "dismissed" });
      expect(yield* overview).not.toHaveProperty("noticeChanges");
    }),
  );

  it.effect("lists recent changes: a bulk edit sent in two requests as one, then the removal", () =>
    Effect.gen(function* () {
      const fixture = yield* Effect.promise(setup);
      const { a, b, c } = yield* Effect.promise(() => threeSources(fixture));
      const store = yield* storeFor(fixture, "write");
      const tag = (sourceIds: ReadonlyArray<string>, partNumber: number) =>
        bulkUpdateLibrarySources(store, {
          change: { sourceIds: [...sourceIds], addTags: ["Screened"] },
          partOf: "edit_one",
          partNumber,
        });
      yield* Effect.promise(async () => {
        // The list is ordered by time: a clock set after the fixture moves a second per change.
        vi.useFakeTimers({ toFake: ["Date"] });
        let clock = Date.UTC(2100, 0, 1);
        const later = () => vi.setSystemTime((clock += 1000));
        later();
        await tag([a.sourceId], 1);
        later();
        await tag([b.sourceId], 2);
        later();
        const removed = await removeLibrarySource(store, {
          sourceId: a.sourceId,
          expectedRevision: a.revision + 1,
        });
        expect(removed.outcome).toBe("removed");

        const listed = await libraryRecentChanges(store, {});
        expect(listed.more).toBe(false);
        expect(listed.changes).toMatchObject([
          { kind: "trash", id: a.sourceId, by: "user" },
          {
            kind: "bulk-edit",
            by: "user",
            sourceCount: 2,
            tagsAdded: ["Screened"],
            parts: [{ sourceCount: 1 }, { sourceCount: 1 }],
            undone: false,
          },
          // The fixture's own removal, the oldest.
          { kind: "trash", id: c.sourceId, title: "Fluid balance" },
        ]);
        expect((await libraryRecentChanges(store, { limit: 1 })).more).toBe(true);
        vi.useRealTimers();
      });
    }),
  );

  it.effect("copies a backup beside the Library and puts it in place at the next start", () =>
    Effect.gen(function* () {
      const fixture = yield* Effect.promise(setup);
      yield* Effect.promise(() => threeSources(fixture));
      const store = yield* storeFor(fixture, "write");
      const destination = NodePath.join(NodePath.dirname(fixture.root), "backups");
      const libraryRoot = scientLibraryRootFor(fixture.stateDir);
      const backup = yield* Effect.promise(async () => {
        await NodeFSP.mkdir(destination);
        const path = await backUpLibrary(store, destination);
        // After the backup the Library changes: one more paper is removed.
        const [live] = await listScientSourceRecords(store.library);
        await removeScientSource({
          root: store.library,
          sourceId: live!.sourceId,
          expectedRevision: live!.revision,
        });
        expect(await listScientSourceRecords(store.library)).toHaveLength(1);
        return path;
      });

      yield* Effect.promise(async () => {
        // A folder that is no backup ends with the reason; nothing waits.
        await prepareRestore(libraryRoot, destination);
        expect(await libraryRestoreStatus(libraryRoot)).toMatchObject({
          state: "failed",
          reason: "This folder is not a finished Scient Library backup.",
        });

        await prepareRestore(libraryRoot, backup);
        expect(await libraryRestoreStatus(libraryRoot)).toMatchObject({
          state: "ready",
          sources: 2,
        });
        // Waiting changes nothing, and Cancel drops the copy.
        expect(await listScientSourceRecords(store.library)).toHaveLength(1);
        await cancelLibraryRestore(libraryRoot);
        expect(await libraryRestoreStatus(libraryRoot)).toEqual({ state: "none" });

        await prepareRestore(libraryRoot, backup);
        expect(await libraryRestoreStatus(libraryRoot)).toMatchObject({ state: "ready" });
        // Another folder is asked for and refused: the copy that was ready still waits, and
        // the answer says both.
        await prepareRestore(libraryRoot, destination);
        expect(await libraryRestoreStatus(libraryRoot)).toMatchObject({
          state: "ready",
          sources: 2,
          refused: { reason: "This folder is not a finished Scient Library backup." },
        });
      });

      // The next start of the server puts it in place, and keeps the Library that was there.
      yield* finishLibraryRestoreAtStart(fixture.stateDir).pipe(
        Effect.provideService(ScientSourcesBackend, "library"),
      );
      yield* Effect.promise(async () => {
        const status = await libraryRestoreStatus(libraryRoot);
        expect(status).toMatchObject({ state: "restored", sources: 2, kept: { sources: 1 } });
        expect(await listScientSourceRecords(store.library)).toHaveLength(2);
        if (status.state !== "restored" || !status.kept) throw new Error("Nothing was kept.");
        expect(await NodeFSP.readdir(NodePath.join(status.kept.path, "records"))).toHaveLength(1);
      });
    }),
  );

  it.effect("while a restore has not finished, writes nothing to the Library", () =>
    Effect.gen(function* () {
      const fixture = yield* Effect.promise(setup);
      yield* Effect.promise(() => threeSources(fixture));
      const libraryRoot = scientLibraryRootFor(fixture.stateDir);
      // As a start killed right after the swap leaves it: the Library records the restore
      // with no end time, and the intent still waits beside it.
      yield* Effect.promise(async () => {
        await NodeFSP.writeFile(
          NodePath.join(libraryRoot, "restores.json"),
          JSON.stringify({
            formatVersion: 1,
            restores: [
              { restoreId: "restore_1", backupId: "backup_1", backupCreatedAt: "x", at: "x" },
            ],
          }),
        );
        await NodeFSP.writeFile(
          `${libraryRoot}.restore.json`,
          JSON.stringify({ formatVersion: 1, restoreId: "restore_1" }),
        );
      });
      // Reading still works; a change is refused until Scient restarts.
      expect((yield* storeFor(fixture, "read")).kind).toBe("library");
      const refused = yield* storeFor(fixture, "write").pipe(Effect.exit);
      expect(String(refused)).toContain("did not finish. Restart Scient");
      yield* Effect.promise(() => NodeFSP.rm(`${libraryRoot}.restore.json`));
      expect((yield* storeFor(fixture, "write")).kind).toBe("library");
    }),
  );

  it.effect(
    "adds another Library's new sources in the background, lists the join, and undoes it",
    () =>
      Effect.gen(function* () {
        // Another Library with one paper this one lacks, and its backup.
        const theirs = yield* Effect.promise(setup);
        const theirStore = yield* storeFor(theirs, "write");
        const fixture = yield* Effect.promise(setup);
        yield* Effect.promise(() => threeSources(fixture));
        const store = yield* storeFor(fixture, "write");
        const destination = NodePath.join(NodePath.dirname(theirs.root), "backups");
        yield* Effect.promise(async () => {
          const fresh = await libraryRecord(theirs, "only-theirs", {
            title: "A paper only they have",
          });
          // A paper both Libraries have (the same DOI), with a note only in the other one.
          const doi = [{ scheme: "doi", value: "10.1000/shared" }];
          const mine = await libraryRecord(fixture, "shared", {
            title: "A paper both have",
            identifiers: doi,
          });
          const theirShared = await libraryRecord(theirs, "shared", {
            title: "A paper both have",
            identifiers: doi,
          });
          await updateScientSourceNote({
            root: theirs.library,
            sourceId: theirShared.sourceId,
            expectedRevision: theirShared.revision,
            expectedNote: null,
            note: "Written in the other Library.",
            actor: "user",
          });
          await NodeFSP.mkdir(destination);
          const backup = await backUpLibrary(theirStore, destination);

          const add = async (fromFolder: string) => {
            using join = vi.spyOn(LibraryJoin, "joinScientLibrary");
            const result = await organizeLibrarySources(store, {
              change: { action: "add-from-library", fromFolder },
            });
            expect(result).toEqual({ outcome: "join-started" });
            expect(join).toHaveBeenCalledOnce();
            await join.mock.results[0]!.value;
          };
          // A folder that is no backup ends with the reason and adds nothing.
          await add(destination);
          expect(libraryJoinStatus(store.library)).toMatchObject({
            state: "failed",
            reason: expect.stringContaining("Choose a Scient Library backup folder."),
          });

          await add(backup);
          const done = libraryJoinStatus(store.library);
          if (done.state !== "done") throw new Error(`The join is ${done.state}.`);
          expect(done).toMatchObject({ added: 1, skipped: 0, different: 1 });

          // The paper both have is listed with both sides; its note is taken by one request.
          const differences = async () =>
            (await libraryRecentChanges(store, { differencesOfJoin: { joinId: done.joinId } }))
              .joinDifferences!;
          const [row] = (await differences()).rows;
          expect(row).toMatchObject({
            relation: "same-paper",
            parts: ["note"],
            here: { sourceId: mine.sourceId, note: "" },
            other: { note: "Written in the other Library." },
          });
          const take = () =>
            organizeLibrarySources(store, {
              change: {
                action: "take-from-library",
                joinId: done.joinId,
                otherSourceId: theirShared.sourceId,
                take: { kind: "note" },
                shown: {
                  here: row!.here!.fingerprint,
                  other: row!.other!.fingerprint,
                  relation: row!.relation,
                  candidates: [],
                },
                operationId: "take_route_1",
              },
            });
          // A session that may only read is not served either Library's personal note.
          const reader = (
            await libraryRecentChanges(store, {
              differencesOfJoin: { joinId: done.joinId },
              personal: false,
            })
          ).joinDifferences!;
          expect(JSON.stringify(reader)).not.toContain("Written in the other Library.");
          expect(reader.rows).toEqual([]);
          expect(await take()).toEqual({ outcome: "taken" });
          expect(await take()).toEqual({ outcome: "take-already" });
          expect((await readScientSourceRecord(store.library, mine.sourceId))?.note).toBe(
            "Written in the other Library.",
          );
          expect((await differences()).rows).toEqual([]);
          expect(await readScientSourceRecord(store.library, fresh.sourceId)).toMatchObject({
            title: "A paper only they have",
          });

          const listed = async () =>
            (await libraryRecentChanges(store, {})).changes.find(
              (change) => change.kind === "join",
            );
          expect(await listed()).toMatchObject({
            id: done.joinId,
            from: "backup",
            state: "done",
            added: 1,
          });
          expect(
            await organizeLibrarySources(store, {
              change: { action: "undo-join", joinId: done.joinId },
            }),
          ).toEqual({
            outcome: "join-undone",
            joinUndone: { trashed: 1, left: 0, leftSourceIds: [] },
          });
          expect(await readScientSourceRecord(store.library, fresh.sourceId)).toBeNull();
          expect(await listed()).toMatchObject({ state: "undone", left: 0 });
          expect(
            await organizeLibrarySources(store, {
              change: { action: "undo-join", joinId: done.joinId },
            }),
          ).toEqual({ outcome: "already-undone" });
        });
      }),
  );

  it.effect(
    "pins what an import from This project brings in, and nothing from the Library view",
    () =>
      Effect.gen(function* () {
        const fixture = yield* Effect.promise(setup);
        const store = yield* storeFor(fixture, "write");
        yield* Effect.promise(async () => {
          const importFile = async (pin: boolean | undefined, name: string, text: string) => {
            const { operation } = await beginBibliographyFileImport({
              ...libraryImportTarget(store, pin),
              projectRoot: store.root,
              operationId: `file_${name}`,
              fileName: `${name}.bib`,
              text,
              actor: "user",
            });
            let current = operation!;
            while (current.state === "running") {
              current = await advanceSourceImport({
                root: store.library,
                operationId: current.operationId,
              });
            }
            return current;
          };

          await importFile(undefined, "here", entry("here2026", "Pinned here", "10.1000/here"));
          expect((await readScientProjectPins(fixture.root)).map((pin) => pin.citationKey)).toEqual(
            ["here2026"],
          );

          const before = await folderBytes(fixture.root);
          const done = await importFile(
            false,
            "library",
            entry("away2026", "Library only", "10.1000/away"),
          );
          expect(done.state).toBe("completed");
          expect(await folderBytes(fixture.root)).toEqual(before);
          expect(
            (await listScientSourceRecords(fixture.library)).map((record) => record.title),
          ).toEqual(expect.arrayContaining(["Pinned here", "Library only"]));
        });
      }),
  );

  it.effect("loads and imports into a project whose pin lists a consortium's 7,992 authors", () =>
    Effect.gen(function* () {
      const fixture = yield* Effect.promise(setup);
      const store = yield* storeFor(fixture, "write");
      yield* Effect.promise(async () => {
        const consortium = Array.from({ length: 7_992 }, (_, index) => ({
          ...ada,
          givenName: `Author ${index + 1}`,
        }));
        const trial = await libraryRecord(fixture, "trial", {
          title: "Empagliflozin in hospitalised patients",
          creators: consortium,
          identifiers: [{ scheme: "doi", value: "10.1000/consortium" }],
        });
        await pin(fixture, trial.sourceId);
        // pins.json as an earlier Scient wrote it: every author, no count and no "et al." mark.
        const pinsPath = NodePath.join(fixture.root, ".scient", "library", "pins.json");
        const file = JSON.parse(await NodeFSP.readFile(pinsPath, "utf8"));
        const {
          creatorCount: _count,
          incompleteCreatorRoles: _roles,
          ...legacy
        } = file.pins[0].work;
        file.pins[0].work = { ...legacy, creators: consortium };
        await NodeFSP.writeFile(pinsPath, `${JSON.stringify(file, null, 2)}\n`);

        const here = await libraryOverview(store, { scope: "project", background: false });
        expect(here.records).toEqual([
          expect.objectContaining({ sourceId: trial.sourceId, pinned: true }),
        ]);

        const { operation } = await beginBibliographyFileImport({
          ...libraryImportTarget(store, undefined),
          projectRoot: store.root,
          operationId: "file_after_consortium",
          fileName: "next.bib",
          text: entry("next2026", "Next paper", "10.1000/next"),
          actor: "user",
        });
        let current = operation!;
        while (current.state === "running") {
          current = await advanceSourceImport({
            root: store.library,
            operationId: current.operationId,
          });
        }
        expect(current.state).toBe("completed");

        const stored = JSON.parse(await NodeFSP.readFile(pinsPath, "utf8"));
        expect(stored.pins.map((entry: { citationKey: string }) => entry.citationKey)).toEqual([
          trial.citationKey,
          "next2026",
        ]);
        expect((await readScientProjectPins(store.root))[0]?.work.creators).toEqual(consortium);
        expect((await readScientSourceRecord(store.library, trial.sourceId))?.creators).toEqual(
          consortium,
        );

        // The record holds every name, so the refreshed pin keeps the first 256 and the count.
        await refreshScientProjectPinSnapshots({ projectRoot: store.root, library: store.library });
        const work = JSON.parse(await NodeFSP.readFile(pinsPath, "utf8")).pins[0].work;
        expect(work.creators).toEqual(consortium.slice(0, 256));
        expect(work.creatorCount).toBe(7_992);
        expect(work.incompleteCreatorRoles).toEqual(["author"]);

        // A title-only edit, as the client sends it, keeps every author.
        const record = (await readScientSourceRecord(store.library, trial.sourceId))!;
        const request = decodeEditRequest({
          root: store.root,
          sourceId: record.sourceId,
          expectedRevision: record.revision,
          metadata: { ...editableMetadataFromRecord(record), title: "Empagliflozin, corrected" },
        });
        await updateLibrarySourceMetadata(store, request);
        expect(await readScientSourceRecord(store.library, trial.sourceId)).toMatchObject({
          title: "Empagliflozin, corrected",
          creators: consortium,
        });
      });
    }),
  );

  it.effect(
    "refuses a second import while one runs, from any project, and shows the running one",
    () =>
      Effect.gen(function* () {
        const fixture = yield* Effect.promise(setup);
        const other = yield* Effect.promise(() => project(fixture.base, "other"));
        const here = yield* storeFor(fixture, "write");
        const fromOther = yield* storeFor(fixture, "write", other);
        const otherRead = yield* storeFor(fixture, "read", other);
        yield* Effect.promise(async () => {
          const first = await beginZoteroImport({
            ...libraryImportTarget(here, undefined),
            operationId: "zotero_first",
            itemKeys: ["ABCD2345"],
            possibleMetadataMatchOverrides: [],
          });

          await expect(
            beginZoteroImport({
              ...libraryImportTarget(fromOther, undefined),
              operationId: "zotero_second",
              itemKeys: ["EFGH2345"],
              possibleMetadataMatchOverrides: [],
            }),
          ).rejects.toThrow("Another source import is already running in the Library.");
          const overview = await libraryOverview(otherRead, {
            scope: "project",
            background: false,
          });
          expect(overview.activeOperation?.operationId).toBe(first.operationId);
        });
      }),
  );

  it.effect("checks personal note bases independently of metadata revisions", () =>
    Effect.gen(function* () {
      const fixture = yield* Effect.promise(setup);
      const record = yield* Effect.promise(() => libraryRecord(fixture, "checked-note", {}));
      const store = yield* storeFor(fixture, "write");
      yield* Effect.promise(() =>
        updateLibrarySourceMetadata(store, {
          sourceId: record.sourceId,
          expectedRevision: record.revision,
          metadata: { ...record, title: "Corrected title" },
        }),
      );
      const request = {
        sourceId: record.sourceId,
        expectedRevision: record.revision,
        expectedNote: null,
        note: "  Personal observation  ",
      };
      const saved = yield* Effect.promise(() => updateLibraryPersonalNote(store, request));
      expect(saved).toMatchObject({
        outcome: "updated",
        record: { title: "Corrected title", personalNote: "  Personal observation  " },
      });
      expect(
        yield* Effect.promise(() =>
          updateLibraryPersonalNote(store, {
            ...request,
            expectedRevision: saved.record.revision,
            note: "Overwritten",
          }),
        ),
      ).toMatchObject({ outcome: "stale", record: { personalNote: "  Personal observation  " } });
    }),
  );

  it.effect(
    "shows values kept after a merge Undo beside the details', for a key now gone or a pin's snapshot",
    () =>
      Effect.gen(function* () {
        const fixture = yield* Effect.promise(setup);
        const record = yield* Effect.promise(() =>
          libraryRecord(fixture, "kept", { title: "Vasopressin timing", abstract: null }),
        );
        const pinned = yield* Effect.promise(() => pin(fixture, record.sourceId));
        const writer = yield* storeFor(fixture, "write");
        yield* Effect.promise(() =>
          updateLibraryPersonalNote(writer, {
            sourceId: record.sourceId,
            expectedRevision: record.revision,
            expectedNote: null,
            note: "Private reading note",
          }),
        );
        // Each shows only fields its holder keeps (a key has no abstract, a review no pages),
        // whatever the file names.
        const copy = (heldBy: string) => ({
          sourceId: record.sourceId,
          heldBy,
          undoneAt: "2026-11-01T00:00:00.000Z",
          differs: ["abstract", "pages", "note"],
          work: { abstract: "Imported by the review", pages: "1-9", note: null },
        });
        yield* Effect.promise(async () => {
          await keepScientDisplacedCopies(fixture.root, { kind: "project" }, [
            copy(pinned.citationKey),
            copy("RemovedKey2020"),
          ]);
          await keepScientDisplacedCopies(
            fixture.root,
            { kind: "review", reviewId: "review_gone" },
            [copy("review_gone")],
          );
        });
        const store = yield* storeFor(fixture, "read");
        const detail = encodeDetail(
          yield* Effect.promise(() => librarySourceDetail(store, { sourceId: record.sourceId })),
        );
        expect(JSON.stringify(detail)).not.toContain("Private reading note");
        const pages = { field: "pages", earlier: "1-9", current: null };
        expect(detail.keptCopies).toEqual([
          {
            holder: "citation-key",
            heldBy: pinned.citationKey,
            holderPresent: true,
            undoneAt: "2026-11-01T00:00:00.000Z",
            fields: [pages],
          },
          {
            holder: "citation-key",
            heldBy: "RemovedKey2020",
            holderPresent: false,
            undoneAt: "2026-11-01T00:00:00.000Z",
            fields: [pages],
          },
          {
            holder: "review",
            heldBy: "review_gone",
            holderPresent: false,
            undoneAt: "2026-11-01T00:00:00.000Z",
            fields: [{ field: "abstract", earlier: "Imported by the review", current: null }],
          },
        ]);

        // A source in Trash is shown from its pin's snapshot, and compared with what that shows.
        const removed = yield* Effect.promise(async () => {
          const trashed = await libraryRecord(fixture, "trashed", { title: "Fluid balance" });
          const trashedPin = await pin(fixture, trashed.sourceId);
          await removeScientSource({
            root: fixture.library,
            sourceId: trashed.sourceId,
            expectedRevision: trashed.revision,
          });
          await keepScientDisplacedCopies(fixture.root, { kind: "project" }, [
            {
              sourceId: trashed.sourceId,
              heldBy: trashedPin.citationKey,
              undoneAt: "2026-11-02T00:00:00.000Z",
              differs: ["containerTitle"],
              work: { title: "Fluid balance", containerTitle: "Journal before the merge" },
            },
          ]);
          return { sourceId: trashed.sourceId, citationKey: trashedPin.citationKey };
        });
        const fromSnapshot = encodeDetail(
          yield* Effect.promise(() => librarySourceDetail(store, { sourceId: removed.sourceId })),
        );
        expect(fromSnapshot).toMatchObject({
          fromSnapshot: true,
          keptCopies: [
            {
              heldBy: removed.citationKey,
              holderPresent: true,
              fields: [
                {
                  field: "containerTitle",
                  earlier: "Journal before the merge",
                  current: "Scient Journal",
                },
              ],
            },
          ],
        });
      }),
  );

  it.effect(
    "shows kept values for a trashed pin whose alias points to another Library record",
    () =>
      Effect.gen(function* () {
        const fixture = yield* Effect.promise(setup);
        const chained = yield* Effect.promise(async () => {
          const a = await libraryRecord(fixture, "chain-a", {
            title: "Sepsis bundle",
            containerTitle: "Journal A",
          });
          const d = await libraryRecord(fixture, "chain-d", {
            title: "Sepsis bundle sibling",
            containerTitle: "Journal D",
          });
          const b = await libraryRecord(fixture, "chain-b", {
            title: "Sepsis bundle",
            containerTitle: "Journal B",
          });
          const c = await libraryRecord(fixture, "chain-c", {
            title: "Sepsis bundle",
            containerTitle: "Journal C",
          });
          const pinA = await pin(fixture, a.sourceId);
          const pinD = await pin(fixture, d.sourceId);
          // Merge A -> B and sibling D -> B, then B -> C, and refresh so both snapshots carry C's details.
          const firstMerge = await mergeScientLibrarySources({
            library: fixture.library,
            sourceIds: [a.sourceId, b.sourceId],
            survivorId: b.sourceId,
            actor: "user",
          });
          if (firstMerge.outcome !== "merged") throw new Error("Expected A -> B merge.");
          const siblingMerge = await mergeScientLibrarySources({
            library: fixture.library,
            sourceIds: [d.sourceId, b.sourceId],
            survivorId: b.sourceId,
            actor: "user",
          });
          if (siblingMerge.outcome !== "merged") throw new Error("Expected D -> B merge.");
          const secondMerge = await mergeScientLibrarySources({
            library: fixture.library,
            sourceIds: [b.sourceId, c.sourceId],
            survivorId: c.sourceId,
            actor: "user",
          });
          if (secondMerge.outcome !== "merged") throw new Error("Expected B -> C merge.");
          await refreshScientProjectPinSnapshots({
            projectRoot: fixture.root,
            library: fixture.library,
          });
          // Undo B -> C and refresh: displaced values for both pins are saved under B, not A or D.
          const undone = await undoScientLibraryMerge({
            library: fixture.library,
            mergeId: secondMerge.merge.mergeId,
            actor: "user",
          });
          if (undone.outcome !== "undone") throw new Error("Expected B -> C undo.");
          await refreshScientProjectPinSnapshots({
            projectRoot: fixture.root,
            library: fixture.library,
          });
          await removeScientSource({
            root: fixture.library,
            sourceId: undone.loser.sourceId,
            expectedRevision: undone.loser.revision,
          });
          return {
            pinSourceId: a.sourceId,
            citationKey: pinA.citationKey,
            siblingCitationKey: pinD.citationKey,
          };
        });

        const store = yield* storeFor(fixture, "read");
        const detail = encodeDetail(
          yield* Effect.promise(() =>
            librarySourceDetail(store, { sourceId: chained.pinSourceId }),
          ),
        );
        expect(detail).toMatchObject({
          fromSnapshot: true,
          keptCopies: expect.arrayContaining([
            expect.objectContaining({
              holder: "citation-key",
              heldBy: chained.citationKey,
              holderPresent: true,
              fields: expect.arrayContaining([
                { field: "containerTitle", earlier: "Journal C", current: "Journal B" },
              ]),
            }),
            expect.objectContaining({
              holder: "citation-key",
              heldBy: chained.siblingCitationKey,
              holderPresent: true,
              fields: expect.arrayContaining([
                { field: "containerTitle", earlier: "Journal C", current: "Journal B" },
              ]),
            }),
          ]),
        });
        expect(detail.keptCopies).toHaveLength(2);
      }),
  );

  it.effect("answers two stale panels with the note saved first and its history", () =>
    Effect.gen(function* () {
      const fixture = yield* Effect.promise(setup);
      const record = yield* Effect.promise(async () => {
        const one = await libraryRecord(fixture, "one", { title: "Vasopressin timing" });
        await pin(fixture, one.sourceId);
        return one;
      });
      const store = yield* storeFor(fixture, "write");
      const save = (note: string, session: string) =>
        Effect.promise(() =>
          updateLibraryProjectNote(store, {
            sourceId: record.sourceId,
            note,
            expectedNote: null,
            noteSession: session,
          }),
        );
      expect(yield* save("From the first window", "a")).toMatchObject({ outcome: "updated" });
      const second = yield* save("From the second window", "b");
      expect(second).toMatchObject({
        outcome: "stale",
        record: { note: "From the first window" },
      });
      expect(encodeNoteAnswer(second).record).toMatchObject({ note: "From the first window" });
      const detail = yield* Effect.promise(() =>
        librarySourceDetail(store, { sourceId: record.sourceId }),
      );
      expect(detail).not.toHaveProperty("projectNoteHistory");
      yield* Effect.promise(() =>
        updateLibraryProjectNote(store, {
          sourceId: record.sourceId,
          note: "From the second window",
          expectedNote: "From the first window",
          noteSession: "b",
        }),
      );
      expect(
        yield* Effect.promise(() => librarySourceDetail(store, { sourceId: record.sourceId })),
      ).toMatchObject({
        projectNoteHistory: [{ note: "From the first window" }, { note: "From the second window" }],
      });
    }),
  );

  it.effect("reads and restores each merged key's project note through the panel", () =>
    Effect.gen(function* () {
      const fixture = yield* Effect.promise(setup);
      const { first, second, firstKey, secondKey } = yield* Effect.promise(async () => {
        const one = await libraryRecord(fixture, "pair1", { title: "Shock trial" });
        const two = await libraryRecord(fixture, "pair2", { title: "Shock trial" });
        const keys: string[] = [];
        for (const [record, why] of [
          [one, "Why the first copy"],
          [two, "Why the second copy"],
        ] as const) {
          const citationKey = (await pin(fixture, record.sourceId)).citationKey;
          keys.push(citationKey);
          for (const [note, base] of [
            [why, null],
            ["Same text", why],
          ] as const) {
            await setScientProjectPinNote({
              projectRoot: fixture.root,
              citationKey,
              note,
              base,
              actor: "user",
            });
          }
        }
        return { first: one, second: two, firstKey: keys[0]!, secondKey: keys[1]! };
      });
      const store = yield* storeFor(fixture, "write");
      yield* Effect.promise(async () => {
        await organizeLibrarySources(store, {
          change: {
            action: "merge",
            sourceIds: [first.sourceId, second.sourceId],
            survivorId: second.sourceId,
          },
        });
        const notes = (detail: Awaited<ReturnType<typeof librarySourceDetail>>) =>
          "projectNoteHistory" in detail
            ? detail.projectNoteHistory?.map((version) => version.note)
            : undefined;
        const primary = await librarySourceDetail(store, { sourceId: second.sourceId });
        expect(primary).toMatchObject({ citationKey: firstKey, alsoCitedAs: [secondKey] });
        expect(notes(primary)).toEqual(["Why the first copy", "Same text"]);
        const other = await librarySourceDetail(store, {
          sourceId: second.sourceId,
          citationKey: secondKey,
        });
        expect(other).toMatchObject({ citationKey: firstKey, projectNote: "Same text" });
        expect(notes(other)).toEqual(["Why the second copy", "Same text"]);

        // Restoring the version read under the second key changes only that pin's note.
        const restored = await updateLibraryProjectNote(store, {
          sourceId: second.sourceId,
          citationKey: secondKey,
          note: "Why the second copy",
          expectedNote: "Same text",
          noteSession: "restore",
        });
        expect(restored).toMatchObject({
          outcome: "updated",
          record: { projectNote: "Why the second copy" },
        });
        expect(
          (await readScientProjectPins(fixture.root)).map((pin) => [pin.citationKey, pin.note]),
        ).toEqual(
          expect.arrayContaining([
            [firstKey, "Same text"],
            [secondKey, "Why the second copy"],
          ]),
        );
        await expect(
          librarySourceDetail(store, { sourceId: second.sourceId, citationKey: "nobody2026" }),
        ).rejects.toThrow("does not cite this source");
      });
    }),
  );

  it.effect("catches up a stale pin snapshot at every change", () =>
    Effect.gen(function* () {
      const fixture = yield* Effect.promise(setup);
      const [stale, edited] = yield* Effect.promise(async () => {
        const one = await libraryRecord(fixture, "one", { title: "Vasopressin timing" });
        const two = await libraryRecord(fixture, "two", { title: "Lactate clearance" });
        await pin(fixture, one.sourceId);
        await pin(fixture, two.sourceId);
        return [one, two] as const;
      });
      const store = yield* storeFor(fixture, "write");
      const pinsFile = NodePath.join(fixture.root, ".scient", "library", "pins.json");
      // As after a refresh that failed, or one lost with the previous server.
      const makeStale = async () =>
        NodeFSP.writeFile(
          pinsFile,
          (await NodeFSP.readFile(pinsFile, "utf8")).replace("Vasopressin timing", "Old title"),
        );
      const titleOf = async (sourceId: string) =>
        (await readScientProjectPins(fixture.root)).find((entry) => entry.sourceId === sourceId)
          ?.work.title;
      const retitle = async (revision: number, title: string) => {
        const result = await updateLibrarySourceMetadata(store, {
          sourceId: edited.sourceId,
          expectedRevision: revision,
          metadata: {
            type: "article",
            title,
            creators: [ada],
            issuedRaw: "2026",
            issuedYear: 2026,
            identifiers: [],
            abstract: null,
            containerTitle: "Scient Journal",
            publisher: null,
            volume: null,
            issue: null,
            pages: null,
            language: null,
            url: null,
            tags: [],
          },
        });
        expect(result.outcome).toBe("updated");
      };

      yield* Effect.promise(async () => {
        await makeStale();
        await retitle(edited.revision, "Lactate clearance, corrected");
        expect(await titleOf(stale.sourceId)).toBe("Vasopressin timing");
        expect(await titleOf(edited.sourceId)).toBe("Lactate clearance, corrected");

        // Every change refreshes every pin, so it is caught up again the next time too.
        await makeStale();
        await retitle(edited.revision + 1, "Lactate clearance, again");
        expect(await titleOf(edited.sourceId)).toBe("Lactate clearance, again");
        expect(await titleOf(stale.sourceId)).toBe("Vasopressin timing");

        const removed = await removeLibrarySource(store, {
          sourceId: edited.sourceId,
          expectedRevision: edited.revision + 2,
        });
        expect(removed.outcome).toBe("removed");
        await makeStale();
        const restored = await restoreLibrarySource(store, { sourceId: edited.sourceId });
        expect(restored.outcome).toBe("restored");
        expect(await titleOf(stale.sourceId)).toBe("Vasopressin timing");
      });
    }),
  );

  it.effect("says how many other projects pin a source an edit changed, and updates them all", () =>
    Effect.gen(function* () {
      const fixture = yield* Effect.promise(setup);
      const { record } = yield* Effect.promise(async () => {
        const shared = await libraryRecord(fixture, "shared", { title: "Shared work" });
        const other = await project(fixture.base, "other");
        await pin(fixture, shared.sourceId);
        await pin(fixture, shared.sourceId, other);
        await libraryImportPinInstance(fixture.library, other);
        // This project's review cannot refresh: its snapshot folder is a file.
        const { reviewId } = await changeScientLibraryReview({
          projectRoot: fixture.root,
          library: fixture.library,
          change: { action: "create-review", title: "Broken review" },
          actor: "user",
        });
        await NodeFSP.writeFile(
          NodePath.join(fixture.root, ".scient", "library", "reviews", `${reviewId}.works`),
          "",
        );
        return { record: shared };
      });
      const store = yield* storeFor(fixture, "write");
      yield* Effect.promise(async () => {
        const result = await updateLibrarySourceMetadata(store, {
          sourceId: record.sourceId,
          expectedRevision: record.revision,
          metadata: {
            type: "article",
            title: "Shared work, corrected",
            creators: [ada],
            issuedRaw: "2026",
            issuedYear: 2026,
            identifiers: [],
            abstract: null,
            containerTitle: "Scient Journal",
            publisher: null,
            volume: null,
            issue: null,
            pages: null,
            language: null,
            url: null,
            tags: [],
          },
        });

        expect(result).toMatchObject({ outcome: "updated", alsoPinnedIn: 1 });
        // Both projects' citations follow the edit, the other without its Library being opened.
        for (const root of [fixture.root, NodePath.join(fixture.base, "other")]) {
          await expect(
            NodeFSP.readFile(NodePath.join(root, "references.bib"), "utf8"),
          ).resolves.toContain("Shared work, corrected");
        }
      });
    }),
  );

  it.effect(
    "serves a review screen from the snapshot on a computer with no library, writing nothing",
    () =>
      Effect.gen(function* () {
        const fixture = yield* Effect.promise(setup);
        const { record, reviewId, before } = yield* Effect.promise(async () => {
          const record = await libraryRecord(fixture, "screened", {
            title: "Septic shock outcomes",
            abstract: "Mortality at 28 days.",
          });
          const { reviewId } = await changeScientLibraryReview({
            projectRoot: fixture.root,
            library: fixture.library,
            change: { action: "create-review", title: "Sepsis review" },
            actor: "user",
          });
          await changeScientLibraryReview({
            projectRoot: fixture.root,
            library: fixture.library,
            change: {
              action: "log-search",
              reviewId: reviewId!,
              database: "PubMed",
              query: "sepsis",
              searchedOn: "2026-11-11",
              sourceIds: [record.sourceId],
            },
            actor: "user",
          });
          await NodeFSP.rm(fixture.libraryRoot, { recursive: true });
          const before = await Promise.all([
            folderBytes(fixture.root),
            folderBytes(fixture.stateDir),
          ]);
          return { record, reviewId, before };
        });
        const store = yield* storeFor(fixture, "read");
        yield* Effect.promise(async () => {
          const review = await libraryReview(store, { reviewId: reviewId! });
          const detail = await librarySourceDetail(store, {
            sourceId: record.sourceId,
            reviewId: reviewId!,
          });

          expect(store.exists).toBe(false);
          expect(review.records).toEqual([
            expect.objectContaining({
              sourceId: record.sourceId,
              title: "Septic shock outcomes",
              label: "From this review's snapshot",
            }),
          ]);
          expect(detail).toMatchObject({
            abstract: "Mortality at 28 days.",
            label: "From this review's snapshot",
          });
          expect(
            await Promise.all([folderBytes(fixture.root), folderBytes(fixture.stateDir)]),
          ).toEqual(before);
        });
      }),
  );

  it.effect("keeps a library record's personal note out of every route payload", () =>
    Effect.gen(function* () {
      const fixture = yield* Effect.promise(setup);
      const { a, noted, reviewId } = yield* Effect.promise(async () => {
        const { a } = await threeSources(fixture);
        const noted = await updateScientSourceNote({
          root: fixture.library,
          sourceId: a.sourceId,
          expectedRevision: a.revision,
          note: "PERSONAL-NOTE-SECRET",
          actor: "user",
        });
        const { reviewId } = await changeScientLibraryReview({
          projectRoot: fixture.root,
          library: fixture.library,
          change: { action: "create-review", title: "Review" },
          actor: "user",
        });
        await changeScientLibraryReview({
          projectRoot: fixture.root,
          library: fixture.library,
          change: {
            action: "log-search",
            reviewId: reviewId!,
            database: "PubMed",
            query: "vasopressin",
            searchedOn: "2026-11-11",
            sourceIds: [a.sourceId],
          },
          actor: "user",
        });
        return { a, noted, reviewId };
      });
      const read = yield* storeFor(fixture, "read");
      const write = yield* storeFor(fixture, "write");
      yield* Effect.promise(async () => {
        const payloads = [
          await libraryOverview(read, { scope: "project", background: false }),
          await libraryOverview(read, { scope: "library", background: false }),
          await librarySourceDetail(read, { sourceId: a.sourceId }),
          await librarySourceDetail(read, { sourceId: a.sourceId, reviewId: reviewId! }),
          await libraryReview(read, { reviewId: reviewId! }),
          await exportLibrarySources(read, { format: "csl-json", includeNotes: true }),
          await exportLibrarySources(read, {
            format: "bibtex",
            sourceIds: [a.sourceId],
            includeNotes: true,
          }),
          await updateLibraryProjectNote(write, {
            sourceId: a.sourceId,
            note: "Project reason.",
            expectedNote: "Why this project cites it.",
          }),
          await updateLibrarySourceMetadata(write, {
            sourceId: a.sourceId,
            expectedRevision: noted.record.revision,
            metadata: {
              type: "article",
              title: "Vasopressin timing, corrected",
              creators: [ada],
              issuedRaw: "2026",
              issuedYear: 2026,
              identifiers: [],
              abstract: null,
              containerTitle: "Scient Journal",
              publisher: null,
              volume: null,
              issue: null,
              pages: null,
              language: null,
              url: null,
              tags: [],
            },
          }),
          await libraryOverview(read, {
            scope: "library",
            background: false,
            readingStatus: "unread",
          }),
          await setLibraryReadingState(write, { sourceIds: [a.sourceId], starred: true }),
        ];

        for (const payload of payloads) {
          expect(JSON.stringify(payload)).not.toContain("PERSONAL-NOTE-SECRET");
        }
        expect(JSON.stringify(payloads[5])).toContain("Why this project cites it.");
        // Only a session holding the Library write grant asks for it, and only in the detail.
        expect(
          await librarySourceDetail(read, { sourceId: a.sourceId, personal: true }),
        ).toMatchObject({ personalNote: "PERSONAL-NOTE-SECRET", note: "Project reason." });
      });
    }),
  );

  it.effect(
    "applies a note in its place in the request, not to a source that takes the key later",
    () =>
      Effect.gen(function* () {
        const fixture = yield* Effect.promise(setup);
        const a = yield* Effect.promise(() =>
          libraryRecord(fixture, "a", { title: "Vasopressin timing" }),
        );
        const b = yield* Effect.promise(() =>
          libraryRecord(fixture, "b", { title: "Lactate clearance" }),
        );
        const write = yield* storeFor(fixture, "write");
        yield* Effect.promise(async () => {
          const key = b.citationKey!;
          const first = await pin(fixture, a.sourceId);
          await renameScientProjectPinKey({
            projectRoot: fixture.root,
            citationKey: first.citationKey,
            to: key,
          });
          const noted = { citationKey: key, sourceId: a.sourceId, note: "About the first paper." };
          const result = await organizeLibrarySources(write, {
            change: {
              action: "change-pins",
              changes: [
                { action: "pin", sourceId: a.sourceId, note: noted.note },
                { action: "unpin", citationKey: key },
                { action: "pin", sourceId: b.sourceId },
              ],
            },
          });
          expect(result).toEqual({
            outcome: "updated",
            pinChanges: [
              { outcome: "existing", pin: noted },
              { outcome: "unpinned", pin: noted },
              { outcome: "pinned", pin: { citationKey: key, sourceId: b.sourceId } },
            ],
          });
          expect(
            (await readScientProjectPins(fixture.root)).map((entry) => [
              entry.citationKey,
              entry.sourceId,
              entry.note,
            ]),
          ).toEqual([[key, b.sourceId, undefined]]);
        });
      }),
  );

  it.effect(
    "lists possible duplicates without merging, marks a pair not duplicates and undoes it",
    () =>
      Effect.gen(function* () {
        const fixture = yield* Effect.promise(setup);
        const other = yield* Effect.promise(() => project(fixture.base, "Grant"));
        const [first, second] = yield* Effect.promise(async () => {
          const one = await libraryRecord(fixture, "pair1", {
            title: "Shock trial",
            publisher: "North",
            volume: "12",
            identifiers: [{ scheme: "pmid", value: "4412" }],
          });
          const two = await libraryRecord(fixture, "pair2", {
            title: "Shock trial",
            publisher: "South",
          });
          await pin(fixture, one.sourceId);
          await pin(fixture, two.sourceId, other);
          await libraryImportPinInstance(fixture.library, other);
          return [one, two] as const;
        });
        const store = yield* storeFor(fixture, "write");
        const records = () => listScientSourceRecords(fixture.library);

        const listed = yield* Effect.promise(() => libraryDuplicates(store));
        expect(listed.pairsTotal).toBe(1);
        expect(
          listed.pairs[0]!.sources.map((side) => [side.sourceId, side.pinned, side.otherProjects]),
        ).toEqual([
          [first.sourceId, true, []],
          [second.sourceId, false, ["Grant"]],
        ]);
        const titled = yield* Effect.promise(() =>
          libraryDuplicates(store, [{ workspaceRoot: other, title: "Grant proposal" }]),
        );
        expect(titled.pairs[0]!.sources[1].otherProjects).toEqual(["Grant proposal"]);
        expect(listed.pairs[0]!.keptByDefault).toBe(first.sourceId);
        expect((yield* Effect.promise(records)).length).toBe(2);

        const pair = [first.sourceId, second.sourceId] as const;
        const unknown = yield* Effect.promise(() =>
          organizeLibrarySources(store, {
            change: { action: "mark-distinct", sourceIds: [first.sourceId, "source_typo"] },
          }),
        );
        expect(unknown.outcome).toBe("not-found");
        expect((yield* Effect.promise(() => libraryDuplicates(store))).pairsTotal).toBe(1);
        const marked = yield* Effect.promise(() =>
          organizeLibrarySources(store, { change: { action: "mark-distinct", sourceIds: pair } }),
        );
        expect(marked.outcome).toBe("marked");
        expect((yield* Effect.promise(() => libraryDuplicates(store))).pairs).toEqual([]);
        const cleared = yield* Effect.promise(() =>
          organizeLibrarySources(store, { change: { action: "clear-distinct", sourceIds: pair } }),
        );
        expect(cleared.outcome).toBe("cleared");
        expect((yield* Effect.promise(() => libraryDuplicates(store))).pairsTotal).toBe(1);

        const merged = yield* Effect.promise(() =>
          organizeLibrarySources(store, {
            change: { action: "merge", sourceIds: [...pair], survivorId: second.sourceId },
          }),
        );
        expect(merged.outcome).toBe("merged");
        const afterMerge = yield* Effect.promise(() => libraryDuplicates(store));
        expect(afterMerge.pairs).toEqual([]);
        expect(afterMerge.merges).toMatchObject([
          {
            requested: true,
            keptSourceId: second.sourceId,
            kept: { sourceId: second.sourceId },
            mergedSourceId: first.sourceId,
            mergedTitle: "Shock trial",
            merged: { sourceId: first.sourceId, title: "Shock trial" },
            keptDifferent: ["publisher"],
          },
        ]);
        // The kept one's own value, and the other's, also where the kept one had none.
        // Identifiers are named without values: the merge file records only what it added.
        expect(encodeDuplicates(afterMerge).merges[0]!.differences).toEqual([
          { field: "publisher", kept: "South", other: "North" },
          { field: "volume", kept: null, other: "12" },
          { field: "identifiers" },
        ]);
        yield* Effect.promise(() =>
          organizeLibrarySources(store, {
            change: { action: "undo-merge", mergeId: afterMerge.merges[0]!.mergeId },
          }),
        );
        const afterUndo = yield* Effect.promise(() => libraryDuplicates(store));
        expect(afterUndo.merges).toEqual([]);
        expect(afterUndo.pairsTotal).toBe(1);
        expect((yield* Effect.promise(records)).length).toBe(2);
      }),
  );

  it.effect(
    "lists a source once after merging two sources this project both pins, keeping both keys",
    () =>
      Effect.gen(function* () {
        const fixture = yield* Effect.promise(setup);
        const { first, second, firstPin, secondPin } = yield* Effect.promise(async () => {
          const one = await libraryRecord(fixture, "pair1", { title: "Shock trial" });
          const two = await libraryRecord(fixture, "pair2", {
            title: "Shock trial",
            publisher: "South",
          });
          return {
            first: one,
            second: two,
            firstPin: await pin(fixture, one.sourceId),
            secondPin: await pin(fixture, two.sourceId),
          };
        });
        const store = yield* storeFor(fixture, "write");
        yield* Effect.promise(async () => {
          const merged = await organizeLibrarySources(store, {
            change: {
              action: "merge",
              sourceIds: [first.sourceId, second.sourceId],
              survivorId: second.sourceId,
            },
          });
          expect(merged.outcome).toBe("merged");

          const here = await libraryOverview(store, { scope: "project", background: false });
          expect(here.scopes.project).toBe(1);
          // The key pinned first, whichever side the merge kept.
          expect(
            here.records.map((row) => [row.sourceId, row.citationKey, row.alsoCitedAs]),
          ).toEqual([[second.sourceId, firstPin.citationKey, [secondPin.citationKey]]]);
          const everything = await libraryOverview(store, { scope: "library", background: false });
          expect(everything.records).toMatchObject([
            { citationKey: firstPin.citationKey, alsoCitedAs: [secondPin.citationKey] },
          ]);
          expect(await librarySourceDetail(store, { sourceId: first.sourceId })).toMatchObject({
            citationKey: firstPin.citationKey,
            alsoCitedAs: [secondPin.citationKey],
          });
          expect((await exportLibrarySources(store, { format: "bibtex" })).sourceCount).toBe(1);
          // Documents may cite either key, so the bibliography keeps both.
          const bibliography = await NodeFSP.readFile(
            NodePath.join(fixture.root, "references.bib"),
            "utf8",
          );
          expect(bibliography).toContain(`{${firstPin.citationKey},`);
          expect(bibliography).toContain(`{${secondPin.citationKey},`);

          // An edit's answer, as a client receives it, still names both keys, so the panel's
          // Remove from this project unpins both.
          const kept = await librarySourceDetail(store, { sourceId: second.sourceId });
          const edited = encodeEditAnswer(
            await updateLibrarySourceMetadata(store, {
              sourceId: kept.sourceId,
              expectedRevision: kept.revision,
              metadata: {
                type: kept.type,
                title: "Shock trial, corrected",
                creators: kept.creators,
                issuedRaw: kept.issuedRaw,
                issuedYear: kept.issuedYear,
                identifiers: kept.identifiers,
                abstract: kept.abstract,
                containerTitle: kept.containerTitle,
                publisher: kept.publisher,
                volume: kept.volume,
                issue: kept.issue,
                pages: kept.pages,
                language: kept.language,
                url: kept.url,
                tags: kept.tags,
              },
            }),
          );
          const noted = encodeNoteAnswer(
            await updateLibraryProjectNote(store, { sourceId: kept.sourceId, note: "Primary" }),
          );
          for (const answer of [edited, noted]) {
            expect(answer.record).toMatchObject({
              citationKey: firstPin.citationKey,
              alsoCitedAs: [secondPin.citationKey],
              pinned: true,
            });
          }
        });
      }),
  );

  it.effect(
    "offers repair of a review record no pin names, in its detail and by Keep separate",
    () =>
      Effect.gen(function* () {
        const fixture = yield* Effect.promise(setup);
        const doi = [{ scheme: "doi", value: "10.1000/screened" }];
        const { screened, reviewId, near } = yield* Effect.promise(async () => {
          // The review was built on another computer; this Library holds a near-match by mistake.
          const theirs = scientLibraryLocation(
            scientLibraryRootFor(NodePath.join(fixture.base, "theirs")),
          );
          await ensureScientLibrary(theirs.root);
          const screened = (
            await importScientSource({
              root: theirs,
              operationId: NodeCrypto.randomUUID(),
              candidate: {
                sourceKey: "screened",
                type: "article",
                customType: null,
                title: "Early therapy in sepsis",
                creators: [ada],
                issuedRaw: "2026",
                issuedYear: 2026,
                identifiers: doi,
                abstract: null,
                containerTitle: null,
                publisher: null,
                volume: null,
                issue: null,
                pages: null,
                language: null,
                url: null,
                tags: [],
                externalReferences: [],
                fieldProvenance: [],
                pdfAvailable: false,
                pdfFileName: null,
                pdfAttachmentCount: 0,
              },
            })
          ).record!;
          const { reviewId } = await changeScientLibraryReview({
            projectRoot: fixture.root,
            library: theirs,
            change: { action: "create-review", title: "Sepsis" },
            actor: "user",
          });
          await changeScientLibraryReview({
            projectRoot: fixture.root,
            library: theirs,
            change: { action: "add-sources", reviewId: reviewId!, sourceIds: [screened.sourceId] },
            actor: "user",
          });
          const near = await libraryRecord(fixture, "near", {
            title: "Soil carbon under drought",
            identifiers: doi,
          });
          return { screened, reviewId: reviewId!, near };
        });
        const store = yield* storeFor(fixture, "write");
        yield* Effect.promise(async () => {
          const detail = () =>
            librarySourceDetail(store, { sourceId: screened.sourceId, reviewId });
          expect(await detail()).toMatchObject({
            label: "From this review's snapshot",
            libraryMatch: {
              reason: "contradicted",
              keptSeparate: false,
              candidates: [{ sourceId: near.sourceId, problem: "titles-differ" }],
            },
          });
          expect(
            await organizeLibrarySources(store, {
              change: { action: "keep-pin-separate", sourceId: screened.sourceId },
            }),
          ).toMatchObject({ outcome: "kept-separate" });
          expect(await detail()).toMatchObject({ libraryMatch: { keptSeparate: true } });
          expect(await readScientProjectPins(fixture.root)).toEqual([]);
        });
      }),
  );
});

it.effect("nested libraries share the source, keep separate notes and isolate citation scans", () =>
  Effect.gen(function* () {
    const f = yield* Effect.promise(setup);
    const root = yield* storeFor(f, "write");
    yield* Effect.promise(async () => {
      const record = await libraryRecord(f, "nested-shared", { title: "Shared reading" });
      for (const name of ["Cardiology", "Neurology"]) {
        await NodeFSP.mkdir(NodePath.join(f.root, name));
        await organizeLibrarySources(root, {
          change: { action: "edit-library", parent: ".", name, folder: name, bibliography: true },
        });
        const tree = await libraryOverview(root, { scope: "project", background: false });
        const child = tree.libraries!.find((l) => l.name === name)!;
        const target = { ...root, root: child.root };
        await organizeLibrarySources(target, {
          change: { action: "pin", sourceId: record.sourceId, note: name },
        });
        expect((await readScientProjectPins(child.root))[0]?.note).toBe(name);
        expect(
          await NodeFSP.readFile(NodePath.join(f.root, name, "references.bib"), "utf8"),
        ).toContain("Shared reading");
        await NodeFSP.writeFile(NodePath.join(f.root, name, "paper.md"), "[@same]");
      }
      const all = await libraryOverview(root, { scope: "project", background: false });
      expect(all.records).toHaveLength(1);
      expect(all.records[0]?.pinned).toBe(false);
      expect(all.records[0]?.citationKey).toBeUndefined();
      expect(await readScientProjectPins(f.root)).toHaveLength(0);
      const { scanCitationKeyRenameDocuments, renameCitationKeyInProject } =
        await import("./LibraryCitation.ts");
      expect((await scanCitationKeyRenameDocuments(f.root)).paths).not.toContain(
        "Neurology/paper.md",
      );
      const foreign = NodePath.join(f.root, "Cardiology/foreign.md");
      const text = "---\nbibliography: private.bib\n---\n[@same]";
      await NodeFSP.writeFile(foreign, text);
      await renameCitationKeyInProject(
        all.libraries!.find((l) => l.name === "Cardiology")!.root,
        "same",
        "newKey",
      );
      expect(await NodeFSP.readFile(foreign, "utf8")).toBe(text);
      expect(
        await NodeFSP.readFile(NodePath.join(f.root, "Cardiology/paper.md"), "utf8"),
      ).toContain("newKey");
      expect(await NodeFSP.readFile(NodePath.join(f.root, "Neurology/paper.md"), "utf8")).toBe(
        "[@same]",
      );
    });
  }),
);

it.effect("moves a paper and note, protects the destination from stale Undo and promotes it", () =>
  Effect.gen(function* () {
    const f = yield* Effect.promise(setup);
    const root = yield* storeFor(f, "write");
    yield* Effect.promise(async () => {
      const record = await libraryRecord(f, "nested-transfer", { title: "Presentation" });
      await NodeFSP.mkdir(NodePath.join(f.root, "Course"));
      await organizeLibrarySources(root, {
        change: { action: "edit-library", name: "Course", parent: ".", folder: "Course" },
      });
      const child = (
        await libraryOverview(root, { scope: "project", background: false })
      ).libraries!.find((l) => l.name === "Course")!;
      await organizeLibrarySources(root, {
        change: { action: "pin", sourceId: record.sourceId, note: "Keep this" },
      });
      await renameScientProjectPinKey({
        projectRoot: root.root,
        citationKey: (await readScientProjectPins(root.root))[0]!.citationKey,
        to: "CustomSeminarKey",
      });
      const pinFile = (dir: string) => NodePath.join(dir, ".scient/library/pins.json");
      const raw = JSON.parse(await NodeFSP.readFile(pinFile(f.root), "utf8"));
      raw.pins[0].future = "keep";
      raw.pins[0].work.futureField = { test: true };
      await NodeFSP.writeFile(pinFile(f.root), JSON.stringify(raw));
      await organizeLibrarySources(root, {
        change: { action: "move-papers", destination: child.id, sourceIds: [record.sourceId] },
      });
      expect(await readScientProjectPins(root.root)).toEqual([]);
      const target = { ...root, root: child.root };
      const [p] = await readScientProjectPins(child.root);
      expect(JSON.parse(await NodeFSP.readFile(pinFile(child.root), "utf8")).pins[0]).toMatchObject(
        {
          future: "keep",
          work: { futureField: { test: true } },
          pinnedAt: raw.pins[0].pinnedAt,
          pinnedBy: raw.pins[0].pinnedBy,
        },
      );
      expect(p?.note).toBe("Keep this");
      expect(p?.citationKey).toBe("CustomSeminarKey");
      const { readScientProjectPinNoteHistory } =
        await import("@scientfactory/scient-sources/project-pins");
      expect(
        await readScientProjectPinNoteHistory({
          projectRoot: child.root,
          citationKey: p!.citationKey,
        }),
      ).toMatchObject([{ note: "Keep this" }]);
      const undo = await organizeLibrarySources(target, {
        change: {
          action: "change-pins",
          changes: [
            {
              action: "unpin",
              citationKey: p!.citationKey,
              expectedSourceId: p!.sourceId,
              expectedPinnedAt: "stale",
            },
          ],
        },
      });
      expect(undo).toMatchObject({ pinChanges: [{ outcome: "stale" }] });
      await expect(
        NodeFSP.access(NodePath.join(f.root, "Course", "references.bib")),
      ).rejects.toMatchObject({ code: "ENOENT" });
      await organizeLibrarySources(root, {
        change: {
          action: "edit-library",
          id: child.id,
          parent: ".",
          name: "Course",
          bibliography: true,
        },
      });
      await NodeFSP.access(NodePath.join(f.root, "Course/references.bib"));
      await organizeLibrarySources(root, { change: { action: "promote-library", id: child.id } });
      expect(await readScientProjectPins(NodePath.join(f.root, "Course"))).toEqual([p]);
      expect(
        (await libraryOverview(root, { scope: "project", background: false })).libraries,
      ).toBeUndefined();
    });
  }),
);

it.effect("rejects escaping folders, cycles and overlapping projects", () =>
  Effect.gen(function* () {
    const f = yield* Effect.promise(setup);
    const store = yield* storeFor(f, "write");
    yield* Effect.promise(async () => {
      await project(f.root, "Other");
      for (const folder of ["Other", "../outside", ".scient", "/tmp"]) {
        await expect(
          organizeLibrarySources(store, {
            change: { action: "edit-library", name: "Test", parent: ".", folder },
          }),
        ).rejects.toThrow();
      }
      await organizeLibrarySources(store, {
        change: { action: "edit-library", name: "Test", parent: "." },
      });
      const child = (
        await libraryOverview(store, { scope: "project", background: false })
      ).libraries!.find((l) => l.name === "Test")!;
      await expect(
        organizeLibrarySources(store, {
          change: { action: "edit-library", id: child.id, name: "Test", parent: child.id },
        }),
      ).rejects.toThrow();
    });
  }),
);

it.effect("keeps descendants independent across reparent, unlink and removal", () =>
  Effect.gen(function* () {
    const f = yield* Effect.promise(setup);
    const root = yield* storeFor(f, "write");
    const create = (name: string, parent: string) =>
      organizeLibrarySources(root, { change: { action: "edit-library", name, parent } });
    const first = yield* Effect.promise(() => create("Year", "."));
    if (first.outcome !== "library-edited") throw new Error("Year missing");
    const second = yield* Effect.promise(() => create("Module", first.libraryId));
    if (second.outcome !== "library-edited") throw new Error("Module missing");
    const overview = () => libraryOverview(root, { scope: "project", background: false });
    const tree = yield* Effect.promise(overview);
    const year = yield* storeFor(f, "read", tree.libraries!.find((n) => n.name === "Year")!.root);
    const child = yield* storeFor(
      f,
      "write",
      tree.libraries!.find((n) => n.name === "Module")!.root,
    );
    yield* Effect.promise(async () => {
      const paper = await libraryRecord(f, "module", { title: "Anatomy" });
      const changed = await organizeLibrarySources(child, {
        change: {
          action: "change-pins",
          withUndo: true,
          changes: [{ action: "pin", sourceId: paper.sourceId }],
        },
      });
      if (!("pinChanges" in changed)) throw new Error("Expected a pin receipt");
      const pin = changed.pinChanges![0]!.pin!;
      expect(pin.pinnedAt).toBeTruthy();
      expect(
        (await libraryOverview(year, { scope: "project", background: false })).records,
      ).toHaveLength(1);
      expect((await overview()).records).toHaveLength(1);
      const edit = {
        action: "edit-library" as const,
        id: second.libraryId,
        parent: ".",
        name: "Module",
      };
      await NodeFSP.mkdir(NodePath.join(f.root, "Module"));
      await organizeLibrarySources(root, { change: { ...edit, folder: "Module" } });
      expect(
        (await libraryOverview(year, { scope: "project", background: false })).records,
      ).toHaveLength(0);
      await organizeLibrarySources(root, { change: { ...edit, folder: null } });
      const item = (await overview()).libraries!.find((n) => n.name === "Module");
      expect(item?.folder).toBeUndefined();
      expect(item?.root).toBe(child.root);
      await expect(
        organizeLibrarySources(root, { change: { ...edit, remove: true } }),
      ).rejects.toThrow();
      await organizeLibrarySources(child, {
        change: {
          action: "change-pins",
          changes: [
            {
              action: "unpin",
              expectedSourceId: paper.sourceId,
              expectedPinnedAt: pin.pinnedAt!,
              citationKey: pin.citationKey,
            },
          ],
        },
      });
      await organizeLibrarySources(root, { change: { ...edit, remove: true } });
      await expect(
        organizeLibrarySources(child, { change: { action: "pin", sourceId: paper.sourceId } }),
      ).rejects.toThrow();
    });
  }),
);

it.effect(
  "keeps inherited citations in scope and leaves both sets of pins intact on a late conflict",
  () =>
    Effect.gen(function* () {
      const f = yield* Effect.promise(setup);
      const root = yield* storeFor(f, "write");
      yield* Effect.promise(async () => {
        const folder = NodePath.join(f.root, "Course");
        await NodeFSP.mkdir(folder);
        await organizeLibrarySources(root, {
          change: { action: "edit-library", parent: ".", name: "Course", folder: "Course" },
        });
        const child = (
          await libraryOverview(root, { scope: "project", background: false })
        ).libraries!.find((l) => l.name === "Course")!;
        const first = await libraryRecord(f, "moves-first", { title: "First" });
        const last = await libraryRecord(f, "moves-last", { title: "Last" });
        const sourceIds = [first.sourceId, last.sourceId];
        for (const sourceId of sourceIds)
          await organizeLibrarySources(root, {
            change: { action: "pin", sourceId, note: "Original" },
          });
        const before = await readScientProjectPins(f.root);
        const key = before.find((p) => p.sourceId === first.sourceId)!.citationKey;
        const path = NodePath.join(folder, "chapter.md");
        await NodeFSP.writeFile(path, "---\nbibliography: ../references.bib\n---\n[@" + key + "]");
        const move = () =>
          organizeLibrarySources(root, {
            change: { action: "move-papers", sourceIds, destination: child.id },
          });
        const { renameCitationKeyInProject, scanCitationKeyRenameDocuments } =
          await import("./LibraryCitation.ts");
        expect((await scanCitationKeyRenameDocuments(child.root)).paths).toEqual([]);
        expect((await scanCitationKeyRenameDocuments(root.root)).paths).toContain(
          "Course/chapter.md",
        );
        const { listCitationKeys, listSourceUses } = await import("./SourceUses.ts");
        const direct = { root: f.root, library: root.library };
        expect(
          await listCitationKeys({ ...direct, path: "Course/chapter.md", keys: [key] }),
        ).toMatchObject({ keys: [{ key, status: "library", sourceIds: [first.sourceId] }] });
        await expect(move()).rejects.toThrow(/cited/);
        await renameCitationKeyInProject(f.root, key, "newKey");
        expect(await NodeFSP.readFile(path, "utf8")).toContain("[@newKey]");
        await NodeFSP.unlink(path);
        // A document saved during the move must stop removal and leave no note in the target.
        const { assertPapersUnused } = await import("./SourceUses.ts");
        const { readScientProjectPinNoteHistory } =
          await import("@scientfactory/scient-sources/project-pins");
        const history = () =>
          readScientProjectPinNoteHistory({ projectRoot: f.root, citationKey: key });
        const originalHistory = await history();
        expect(originalHistory).toMatchObject([{ note: "Original" }]);
        const newCitation = NodePath.join(f.root, "late.md");
        await expect(
          moveScientProjectPins({
            from: root.root,
            to: child.root,
            library: root.library,
            actor: "user",
            sourceIds,
            checkCitations: () => assertPapersUnused(root.root, root.library, sourceIds),
            sync: async (directory) => {
              if (directory === child.root && (await readScientProjectPins(directory)).length)
                await NodeFSP.writeFile(newCitation, "[@" + key + "]");
            },
          }),
        ).rejects.toThrow(/cited/);
        expect(await readScientProjectPins(child.root)).toEqual([]);
        expect(await readScientProjectPins(f.root)).toEqual(before);
        await expect(
          NodeFSP.access(NodePath.join(child.root, ".scient/library/note-history")),
        ).rejects.toMatchObject({ code: "ENOENT" });
        expect(await history()).toEqual(originalHistory);
        await NodeFSP.unlink(newCitation);
        await expect(
          moveScientProjectPins({
            from: root.root,
            to: child.root,
            library: root.library,
            actor: "user",
            sourceIds,
            checkCitations: async () => {},
            sync: async (path) => {
              if (path === root.root && !(await readScientProjectPins(root.root)).length)
                throw new Error("Sync failed");
            },
          }),
        ).rejects.toThrow("Sync failed");
        expect(await history()).toEqual(originalHistory);
        expect(await readScientProjectPins(child.root)).toEqual([]);
        expect(await readScientProjectPins(f.root)).toEqual(before);
        await organizeLibrarySources(
          { ...root, root: child.root },
          { change: { action: "pin", sourceId: last.sourceId, note: "Different" } },
        );
        const dest = await readScientProjectPins(child.root);
        await expect(move()).rejects.toThrow(/destination notes/);
        expect(await readScientProjectPins(child.root)).toEqual(dest);
        expect(await readScientProjectPins(f.root)).toEqual(before);
        await NodeFSP.writeFile(NodePath.join(f.root, ".scient/library/libraries.json"), "{");
        const overview = await libraryOverview(root, { scope: "project", background: false });
        expect(overview.records).toHaveLength(2);
        expect(overview.issues).toHaveLength(1);
        await NodeFSP.writeFile(
          NodePath.join(f.root, "main.md"),
          "---\nbibliography: references.bib\n---\n[@" + key + "]",
        );
        for (const content of ["{", '{"version":2,"libraries":[]}']) {
          await NodeFSP.writeFile(NodePath.join(f.root, ".scient/library/libraries.json"), content);
          expect(await listCitationKeys({ ...direct, path: "main.md", keys: [key] })).toMatchObject(
            {
              keys: [{ key, status: "library", sourceIds: [first.sourceId] }],
              complete: false,
              warning: expect.stringContaining("libraries.json"),
            },
          );
          expect(await listSourceUses({ ...direct, sourceId: first.sourceId })).toMatchObject({
            complete: false,
            occurrences: [expect.objectContaining({ path: "main.md" })],
          });
          await expect(renameCitationKeyInProject(f.root, key, "unused")).rejects.toThrow(
            /libraries.json/,
          );
          await expect(move()).rejects.toThrow();
          expect(await readScientProjectPins(f.root)).toEqual(before);
        }
      });
    }),
);

it.effect("rechecks the destination if it is deleted during a move", () =>
  Effect.gen(function* () {
    const f = yield* Effect.promise(setup);
    const store = yield* storeFor(f, "write");
    yield* Effect.promise(async () => {
      const { updateNestedLibrary } = await import("@scientfactory/scient-sources/project-pins");
      const { nestedStorage } = await import("@scientfactory/scient-sources/project-files");
      const change = { parent: ".", name: "Seminar" };
      const id = await updateNestedLibrary(f.root, change);
      const paper = await libraryRecord(f, "race", { title: "Seminar paper" });
      await organizeLibrarySources(store, { change: { action: "pin", sourceId: paper.sourceId } });
      const original = await readScientProjectPins(f.root);
      const to = nestedStorage(f.root, id);
      await expect(
        moveScientProjectPins({
          from: f.root,
          to,
          library: store.library,
          actor: "user",
          sourceIds: [paper.sourceId],
          checkCitations: async () => {
            await updateNestedLibrary(f.root, { ...change, id, remove: true });
          },
          sync: async () => {
            throw new Error("Unexpected sync");
          },
        }),
      ).rejects.toThrow(/library|project/i);
      expect(await readScientProjectPins(f.root)).toEqual(original);
      await expect(
        NodeFSP.access(NodePath.join(to, ".scient/library/pins.json")),
      ).rejects.toMatchObject({ code: "ENOENT" });
    });
  }),
);

it.effect("can retry promotion through a project alias after registration fails", () =>
  Effect.gen(function* () {
    const f = yield* Effect.promise(setup);
    const root = yield* storeFor(f, "write");
    yield* Effect.promise(async () => {
      const folder = NodePath.join(f.root, "Course");
      await NodeFSP.mkdir(folder);
      await organizeLibrarySources(root, {
        change: {
          action: "edit-library",
          parent: ".",
          name: "Course",
          folder: "Course",
          bibliography: true,
        },
      });
      const child = (
        await libraryOverview(root, { scope: "project", background: false })
      ).libraries!.find((l) => l.name === "Course")!;
      const { reviewId } = await changeScientLibraryReview({
        projectRoot: child.root,
        library: root.library,
        change: { action: "create-review", title: "Course review" },
        actor: "user",
      });
      await expect(
        organizeLibrarySources(root, {
          change: {
            action: "edit-library",
            id: child.id,
            parent: ".",
            name: "Course",
            remove: true,
          },
        }),
      ).rejects.toThrow(/reviews/);
      const record = await libraryRecord(f, "retry", { title: "Retry" });
      await organizeLibrarySources(
        { ...root, root: child.root },
        { change: { action: "pin", sourceId: record.sourceId } },
      );
      const { listCitationKeys } = await import("./SourceUses.ts");
      const { writeProjectBibliographyFile } = await import("./BibliographyFileAdapter.ts");
      const key = (await readScientProjectPins(child.root))[0]!.citationKey;
      await NodeFSP.writeFile(
        NodePath.join(folder, "paper.md"),
        "---\nbibliography: references.bib\n---\n[@" + key + "]",
      );
      expect(
        await listCitationKeys({
          root: f.root,
          library: root.library,
          path: "Course/paper.md",
          keys: [key],
        }),
      ).toMatchObject({ keys: [{ key, status: "library", sourceIds: [record.sourceId] }] });
      expect(
        await listCitationKeys({
          root: child.root,
          library: root.library,
          path: "Course/paper.md",
          keys: [key],
        }),
      ).toMatchObject({ keys: [{ status: "library", sourceIds: [record.sourceId] }] });
      await writeProjectBibliographyFile({
        root: child.root,
        relativePath: "Course/export.bib",
        content: "project-relative",
        overwrite: false,
        caseInsensitive: false,
      });
      expect(await NodeFSP.readFile(NodePath.join(folder, "export.bib"), "utf8")).toBe(
        "project-relative",
      );
      await expect(
        writeProjectBibliographyFile({
          root: f.root,
          relativePath: "Course/references.bib",
          content: "overwrite",
          overwrite: true,
          caseInsensitive: false,
        }),
      ).rejects.toThrow(/managed by a sublibrary/);
      const { exportLibraryProjectPackage } = await import("./LibraryProjectPackage.ts");
      expect(
        await exportLibraryProjectPackage(
          { ...root, root: child.root },
          { relativePath: "Course package" },
        ),
      ).toMatchObject({
        packagePath: "Course package",
        packageReport: { insideProject: true, pins: 1, reviews: 1 },
      });
      const { promoteLibrary } = await import("./NestedLibraryOperations.ts");
      const alias = NodePath.join(f.root, "alias");
      await NodeFSP.symlink(f.root, alias, "junction");
      const promote = () => promoteLibrary({ ...root, root: alias }, child.id);
      const registry = NodePath.join(root.library.root, "instances.json");
      await NodeFSP.rename(registry, registry + ".old");
      await NodeFSP.mkdir(registry);
      await expect(promote()).rejects.toThrow(/instances.json/);
      await NodeFSP.rmdir(registry);
      await NodeFSP.rename(registry + ".old", registry);
      await expect(
        NodeFSP.access(NodePath.join(folder, ".scient/project.json")),
      ).rejects.toMatchObject({ code: "ENOENT" });
      const pins = await readScientProjectPins(child.root);
      await promote();
      expect(await listScientLibraryReviewIds(folder)).toEqual([reviewId]);
      expect(await readScientProjectPins(folder)).toEqual(pins);
    });
  }),
);

it.effect("keeps explicit parent bibliographies in scope after linking a managed folder", () =>
  Effect.gen(function* () {
    const f = yield* Effect.promise(setup);
    const root = yield* storeFor(f, "write");
    yield* Effect.promise(async () => {
      const folder = NodePath.join(f.root, "Course");
      await NodeFSP.mkdir(folder);
      const paper = await libraryRecord(f, "parent-paper", { title: "Parent paper" });
      await organizeLibrarySources(root, { change: { action: "pin", sourceId: paper.sourceId } });
      const key = (await readScientProjectPins(f.root))[0]!.citationKey;
      const md = NodePath.join(folder, "essay.md");
      await NodeFSP.writeFile(md, "---\nbibliography: ../references.bib\n---\n[@" + key + "]");
      await NodeFSP.writeFile(
        NodePath.join(f.root, "book.tex"),
        "\\documentclass{book}\n\\input{Course/part}\n\\bibliography{references}",
      );
      await NodeFSP.writeFile(NodePath.join(folder, "part.tex"), "\\cite{" + key + "}");
      await organizeLibrarySources(root, {
        change: {
          action: "edit-library",
          parent: ".",
          name: "Course",
          folder: "Course",
          bibliography: true,
        },
      });
      const child = (
        await libraryOverview(root, { scope: "project", background: false })
      ).libraries!.find((n) => n.name === "Course")!;
      const { citationScope } = await import("./documentCitationContext.ts");
      const nodes = [
        { id: child.id, name: "Course", parent: ".", folder: "Course", bibliography: true },
      ];
      for (const insensitive of [true, false]) {
        const scope = citationScope(nodes, insensitive);
        const expected = insensitive ? child.id : ".";
        expect(scope.owners("course/paper.md", [])).toEqual(new Set([expected]));
        expect(scope.owners("paper.md", ["course/references.bib"])).toEqual(new Set([expected]));
        expect(scope.owners("Course/paper.md", [])).toEqual(new Set([child.id]));
      }
      const { referenceCheckSources } = await import("../references/ReferenceStores.ts");
      const { citable } = referenceCheckSources(root);
      expect(await citable!("Course/part.tex", "latex", "\\cite{" + key + "}")).toMatchObject([
        { sourceId: paper.sourceId },
      ]);
      expect(await citable!("Course/local.md", "markdown", "[@" + key + "]")).toEqual([]);
      const { listSourceUses, listCitationKeys } = await import("./SourceUses.ts");
      const direct = { root: f.root, library: root.library };
      const uses = await listSourceUses({ ...direct, sourceId: paper.sourceId });
      expect(uses.occurrences.map((o) => o.path).sort()).toEqual([
        "Course/essay.md",
        "Course/part.tex",
      ]);
      expect(uses.complete).toBe(true);
      for (const path of ["Course/essay.md", "Course/part.tex"]) {
        expect(await listCitationKeys({ ...direct, path, keys: [key] })).toMatchObject({
          complete: true,
          keys: [{ status: "library", sourceIds: [paper.sourceId] }],
        });
      }
      await expect(
        organizeLibrarySources(root, {
          change: { action: "move-papers", destination: child.id, sourceIds: [paper.sourceId] },
        }),
      ).rejects.toThrow(/cited/);
      const { renameCitationKeyInProject } = await import("./LibraryCitation.ts");
      expect((await renameCitationKeyInProject(child.root, key, "childKey")).renamedIn).toEqual([]);
      expect(
        (await renameCitationKeyInProject(f.root, key, "parentKey")).renamedIn.toSorted(),
      ).toEqual(["Course/essay.md", "Course/part.tex"]);
      expect(await NodeFSP.readFile(md, "utf8")).toContain("[@parentKey]");
      await NodeFSP.writeFile(
        md,
        "---\nbibliography: [../references.bib, references.bib]\n---\n[@" + key + "]",
      );
      await expect(renameCitationKeyInProject(f.root, key, "ambiguous")).rejects.toThrow(
        /multiple bibliographies/,
      );
    });
  }),
);

it.effect("keeps healthy siblings readable when another library is damaged or missing", () =>
  Effect.gen(function* () {
    const f = yield* Effect.promise(setup);
    const store = yield* storeFor(f, "write");
    yield* Effect.promise(async () => {
      const overview = (root: string) =>
        libraryOverview({ ...store, root }, { scope: "project", background: false });
      for (const name of ["Course", "Seminar"])
        await organizeLibrarySources(store, {
          change: { action: "edit-library", parent: ".", name },
        });
      const tree = (await overview(f.root)).libraries!;
      const good = tree.find((n) => n.name === "Course")!;
      const bad = tree.find((n) => n.name === "Seminar")!;
      await expect(
        organizeLibrarySources(store, {
          change: { action: "edit-library", parent: ".", name: "Absent", folder: "missing" },
        }),
      ).rejects.toThrow(/^Folder not found/);
      const paper = await libraryRecord(f, "healthy-paper", { title: "Healthy paper" });
      await organizeLibrarySources(
        { ...store, root: good.root },
        { change: { action: "pin", sourceId: paper.sourceId } },
      );
      expect(
        (await exportLibrarySources(store, { format: "bibtex", sourceIds: [paper.sourceId] }))
          .sourceCount,
      ).toBe(1);
      await updateLibraryProjectNote(
        { ...store, root: good.root },
        {
          sourceId: paper.sourceId,
          note: "Course only",
          expectedNote: null,
        },
      );
      const dir = NodePath.join(bad.root, ".scient/library");
      await NodeFSP.mkdir(dir, { recursive: true });
      await NodeFSP.writeFile(NodePath.join(dir, "pins.json"), "<<<<<<<");
      for (const missing of [false, true]) {
        if (missing) await NodeFSP.rename(bad.root, bad.root + ".missing");
        for (const root of [f.root, good.root]) {
          const result = await overview(root);
          expect(result.records.map((r) => r.sourceId)).toEqual([paper.sourceId]);
          if (root === f.root)
            expect(result.issues).toMatchObject([{ message: expect.stringContaining("Seminar") }]);
          else expect(result.issues).toEqual([]);
          expect(result.scopes.project).toBe(1);
        }
        await expect(overview(bad.root)).rejects.toThrow();
        const offline = { ...store, access: "read" as const, exists: false };
        const saved = await libraryOverview(offline, { scope: "project", background: false });
        expect(saved.records[0]?.fromSnapshot).toBe(true);
        const exported = await exportLibrarySources(offline, {
          format: "bibtex",
          sourceIds: saved.records.map((r) => r.sourceId),
          includeNotes: true,
        });
        expect(exported.sourceCount).toBe(1);
        expect(JSON.stringify(exported)).not.toContain("Course only");
      }
    });
  }),
);

it.effect("moves past hidden folders but refuses unresolved LaTeX includes", () =>
  Effect.gen(function* () {
    const f = yield* Effect.promise(setup);
    const root = yield* storeFor(f, "write");
    yield* Effect.promise(async () => {
      await organizeLibrarySources(root, {
        change: { action: "edit-library", parent: ".", name: "Seminar" },
      });
      const child = (
        await libraryOverview(root, { scope: "project", background: false })
      ).libraries!.find((n) => n.name === "Seminar")!;
      const paper = await libraryRecord(f, "uncited", { title: "Uncited" });
      await organizeLibrarySources(root, { change: { action: "pin", sourceId: paper.sourceId } });
      await NodeFSP.mkdir(NodePath.join(f.root, ".vscode"));
      const move = () =>
        organizeLibrarySources(root, {
          change: { action: "move-papers", destination: child.id, sourceIds: [paper.sourceId] },
        });
      const chapter = NodePath.join(f.root, "chapter.tex");
      await NodeFSP.writeFile(
        NodePath.join(f.root, "main.tex"),
        "\\documentclass{book}\n\\input{chapter}",
      );
      await expect(move()).rejects.toThrow(/chapter/);
      await NodeFSP.writeFile(chapter, "No citations.");
      await move();
      expect(await readScientProjectPins(root.root)).toEqual([]);
      expect(await readScientProjectPins(child.root)).toHaveLength(1);
    });
  }),
);

it.effect("imports hand edits from a linked folder into only its own library", () =>
  Effect.gen(function* () {
    const f = yield* Effect.promise(setup);
    const root = yield* storeFor(f, "write");
    yield* Effect.promise(async () => {
      const folder = NodePath.join(f.root, "Course");
      await NodeFSP.mkdir(folder);
      await organizeLibrarySources(root, {
        change: {
          action: "edit-library",
          parent: ".",
          name: "Course",
          folder: "Course",
          bibliography: true,
        },
      });
      const child = (
        await libraryOverview(root, { scope: "project", background: false })
      ).libraries!.find((n) => n.name === "Course")!;
      const paper = await libraryRecord(f, "linked-paper", { title: "Linked paper" });
      await organizeLibrarySources(
        { ...root, root: child.root },
        { change: { action: "pin", sourceId: paper.sourceId } },
      );
      const file = NodePath.join(folder, "references.bib");
      await NodeFSP.appendFile(
        file,
        "\n@book{babbage1864passages, author={Babbage, Charles}, title={Passages from the Life of a Philosopher}, year={1864}}\n",
      );
      const { syncManagedBibliographyWithImports } = await import("./ScientSourcesCoordinator.ts");
      const result = await syncManagedBibliographyWithImports({
        root: child.root,
        library: root.library,
        actor: "user",
        importEdited: ["references.bib"],
      });
      expect(result.imported).toBe(1);
      expect(result.files.find((file) => file.name === "references.bib")?.state).toBe("current");
      expect(await readScientProjectPins(f.root)).toEqual([]);
      expect((await readScientProjectPins(child.root)).map((pin) => pin.citationKey)).toContain(
        "babbage1864passages",
      );
    });
  }),
);

it.effect("a project's list holds the papers of the projects inside it, wherever it is read", () =>
  Effect.gen(function* () {
    const f = yield* Effect.promise(setup);
    const thesis = yield* Effect.promise(() => project(f.root, "thesis"));
    const store = yield* storeFor(f, "write");
    const inThesis = yield* storeFor(f, "write", thesis);
    yield* Effect.promise(async () => {
      const appendix = await project(thesis, "appendix");
      const twin = await project(f.base, "project-twin");
      const old = await project(f.root, "old");
      await NodeFSP.mkdir(NodePath.join(f.root, "plain"));
      await NodeFSP.mkdir(NodePath.join(old, ".scient/sources/records"), { recursive: true });
      await importScientSource({
        root: old,
        operationId: NodeCrypto.randomUUID(),
        candidate: {
          sourceKey: "old",
          type: "article",
          customType: null,
          title: "Not in My Library",
          creators: [],
          issuedRaw: null,
          issuedYear: null,
          identifiers: [],
          abstract: null,
          containerTitle: null,
          publisher: null,
          volume: null,
          issue: null,
          pages: null,
          language: null,
          url: null,
          tags: [],
          externalReferences: [],
          fieldProvenance: [],
          pdfAvailable: false,
          pdfFileName: null,
          pdfAttachmentCount: 0,
        },
      });
      const registered = [
        { id: "lab", title: "Lab", workspaceRoot: f.root },
        { id: "twin", title: "Twin", workspaceRoot: twin },
        { id: "thesis", title: "Thesis", workspaceRoot: thesis },
        { id: "appendix", title: "Appendix", workspaceRoot: appendix },
        { id: "old", title: "Old", workspaceRoot: old },
        { id: "plain", title: "Never set up", workspaceRoot: NodePath.join(f.root, "plain") },
        { id: "gone", title: "Deleted folder", workspaceRoot: NodePath.join(f.root, "gone") },
        { id: "hidden", title: "Archived", workspaceRoot: thesis, archivedAt: "2026-12-01" },
      ];
      const children = await childProjects(f.root, registered);
      expect(children.map(({ projectId, parent }) => [projectId, parent])).toEqual([
        ["appendix", "thesis"],
        ["old", null],
        ["thesis", null],
      ]);
      // A worktree has its own project's children, though a copied folder has the same identity.
      const copied = await project(f.base, "copy");
      await NodeFSP.copyFile(
        NodePath.join(f.root, ".scient/project.json"),
        NodePath.join(copied, ".scient/project.json"),
      );
      const copiedChild = await project(copied, "other-child");
      const worktree = NodePath.join(f.base, "worktree");
      await NodeFSP.mkdir(NodePath.join(worktree, ".scient"), { recursive: true });
      await NodeFSP.copyFile(
        NodePath.join(f.root, ".scient/project.json"),
        NodePath.join(worktree, ".scient/project.json"),
      );
      const withCopy = [
        { id: "copy", title: "Copy", workspaceRoot: copied },
        { id: "copy-child", title: "Copy child", workspaceRoot: copiedChild },
        ...registered,
      ];
      expect(await childProjects(worktree, withCopy, "lab")).toEqual(children);
      expect(await childProjects(worktree, withCopy)).toEqual([]);

      const paper = await libraryRecord(f, "inside", { title: "Read for the thesis" });
      await organizeLibrarySources(inThesis, {
        change: { action: "edit-library", parent: ".", name: "Methods" },
      });
      const methods = (
        await libraryOverview(inThesis, { scope: "project", background: false })
      ).libraries!.find((node) => node.name === "Methods")!;
      await organizeLibrarySources(
        { ...inThesis, root: methods.root },
        { change: { action: "pin", sourceId: paper.sourceId, note: "Thesis only" } },
      );

      // A client that does not ask for them sees sublibraries alone, as before.
      const alone = await libraryOverview(store, { scope: "project", background: false });
      expect(alone.records).toEqual([]);
      expect(alone.libraries).toBeUndefined();

      const all = await libraryOverview(store, { scope: "project", background: false, children });
      expect(all.records).toMatchObject([
        { sourceId: paper.sourceId, pinned: false, projectNote: null },
      ]);
      expect(all.records[0]?.citationKey).toBeUndefined();
      expect(all.issues).toEqual([
        { path: "Old", message: expect.stringContaining("keeps its papers in its own folder") },
      ]);
      const byName = new Map(all.libraries!.map((node) => [node.name, node]));
      expect(byName.get("Methods")).toMatchObject({
        projectId: "thesis",
        parent: byName.get("Thesis")!.id,
        root: methods.root,
        sourceIds: [paper.sourceId],
      });
      expect(byName.get("Appendix")).toMatchObject({ parent: byName.get("Thesis")!.id });
      // Reading a combined list files nothing and writes nothing in either project.
      expect(await readScientProjectPins(f.root)).toEqual([]);
      expect(await readScientProjectPins(thesis)).toEqual([]);

      const offline = { ...store, access: "read" as const, exists: false };
      const exported = await exportLibrarySources(
        offline,
        { format: "bibtex", sourceIds: [paper.sourceId], includeNotes: true },
        "user",
        children,
      );
      expect(exported.sourceCount).toBe(1);
      expect(JSON.stringify(exported)).not.toContain("Thesis only");
    });
  }),
);
