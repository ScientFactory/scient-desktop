// @effect-diagnostics nodeBuiltinImport:off -- Tests exercise real project and library folders.
import * as NodeCrypto from "node:crypto";
import * as NodeFSP from "node:fs/promises";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

import { initializeScientProject } from "@scientfactory/project-init";
import { bibtexEntriesByKey } from "@scientfactory/scient-citations/bibliography";
import {
  editableMetadataFromRecord,
  ScientSourceRecord,
  type ScientSourceTrashEntry,
  type ScientSourceCandidate,
} from "@scientfactory/scient-sources";
import {
  ensureScientLibrary,
  scientLibraryLocation,
  scientLibraryRootFor,
} from "@scientfactory/scient-sources/library-root";
import {
  type ScientLibraryMerge,
  markScientLibrarySourcesDistinct,
  mergeScientLibrarySources,
  undoScientLibraryMerge,
} from "@scientfactory/scient-sources/library-merge";
import { SCIENT_SOURCE_FULL_TEXT_PROFILE } from "@scientfactory/scient-sources/full-text";
import { writeScientSourceFullText } from "@scientfactory/scient-sources/full-text-store";
import { bulkUpdateScientSources } from "@scientfactory/scient-sources/collections";
import { keepScientDisplacedCopies } from "@scientfactory/scient-sources/project-displaced-copies";
import {
  pinScientLibrarySource,
  readScientProjectPins,
  refreshScientProjectPinSnapshots,
  setScientProjectPinNote,
} from "@scientfactory/scient-sources/project-pins";
import {
  attachScientSourcePdf,
  importScientSource,
  listScientSourceRecords,
  readScientSourceRecord,
  updateScientSourceMetadata,
} from "@scientfactory/scient-sources/store";
import { EnvironmentId, ProjectId, ProviderInstanceId, ThreadId } from "@t3tools/contracts";
import { afterEach, describe, expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import { vi } from "vite-plus/test";
import { ScientSourceAgentDetail, ScientSourcesLibraryToolkit } from "./tools.ts";

import { ServerConfig } from "../../../config.ts";
import { exportLibraryProjectPackage } from "../../../scient/sources/LibraryProjectPackage.ts";
import * as AgentInvocationContext from "../../../scient/operations/AgentInvocationContext.ts";
import { WorkspaceBindingResolver } from "../../../scient/projectScope/WorkspaceBindingResolver.ts";
import {
  workspaceResolverForTest,
  workspaceScopeForTest,
} from "../../../scient/projectScope/WorkspaceBindingTestUtils.ts";
import { ReferenceIdentifierLookup } from "../../../scient/references/ReferenceCheck.ts";
import { indexSourceFullText } from "../../../scient/sources/SourceFullText.ts";
import {
  SourceIdentifierLookup,
  verifiableSourceIdentifier,
  type ResolveSourceIdentifier,
} from "../../../scient/sources/SourceIdentifierResolver.ts";
import { identifierOnlyCandidate } from "../../../scient/sources/SourceIdentifierAdd.ts";
import {
  changeLibraryReviewConflict,
  libraryReview,
  libraryReviewConflicts,
} from "../../../scient/sources/LibrarySourcesRoutes.ts";
import {
  changeLibraryRestore,
  finishLibraryRestoreAtStart,
  readLibraryCopies,
} from "../../../scient/sources/LibraryRestoreRuns.ts";
import {
  resolveScientLibraryStoreAt,
  ScientSourcesBackend,
  type ScientSourcesBackendKind,
} from "../../../scient/sources/SourcesBackend.ts";
import {
  readSystematicReviewsForInvocation,
  updateLibrarySystematicReviewForInvocation,
  updateSystematicReviewForInvocation,
} from "../systematicReviews/handlers.ts";
import {
  addScientSourceForInvocation,
  bulkUpdateScientSourcesForInvocation,
  checkScientSourceQuotesForInvocation,
  citeScientSourcesForInvocation,
  exportScientSourcesForInvocation,
  getScientSourceForInvocation,
  libraryCopyFolder,
  listScientSourcesForInvocation,
  removeScientSourceForInvocation,
  organizeLibrarySourcesForInvocation,
  readScientSourceCollectionsForInvocation,
  readScientSourceTextForInvocation,
  resolveScientSourcesStore,
  restoreScientSourceForInvocation,
  searchScientSourcesForInvocation,
  syncScientBibliographyForInvocation,
  updateScientSourceForInvocation,
  updateScientSourceNoteForInvocation,
  updateLibrarySourceForInvocation,
} from "./handlers.ts";

// Public abstract services answer as for an unknown DOI (HTTP 404); any other request is an escape.
const metadataRequests = vi.hoisted(() => ({ abstracts: [] as string[], escaped: [] as string[] }));
vi.mock("../../../scient/sources/metadataHttp.ts", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../../scient/sources/metadataHttp.ts")>();
  const abstractHosts = new Set(["api.crossref.org", "www.ebi.ac.uk", "api.openalex.org"]);
  const noRecord = async (url: URL): Promise<never> => {
    (abstractHosts.has(url.hostname) ? metadataRequests.abstracts : metadataRequests.escaped).push(
      url.href,
    );
    throw new Error("The metadata service returned HTTP 404.");
  };
  return {
    ...actual,
    requestMetadata: async (url: URL) => {
      metadataRequests.escaped.push(url.href);
      return { status: 404, body: "", url };
    },
    requestMetadataText: noRecord,
    requestMetadataJson: noRecord,
  };
});

const fixtures: string[] = [];
const environmentId = EnvironmentId.make("environment-sources-library");
const threadId = ThreadId.make("thread-sources-library");
const ada = { creatorType: "author", givenName: "Ada", familyName: "Lovelace", literalName: null };
const decodeSourceRecord = Schema.decodeUnknownSync(ScientSourceRecord);
const decodeAgentDetail = Schema.decodeEffect(ScientSourceAgentDetail);

afterEach(async () => {
  await Promise.all(
    fixtures.splice(0).map((root) => NodeFSP.rm(root, { recursive: true, force: true })),
  );
  metadataRequests.abstracts.splice(0);
  expect(metadataRequests.escaped.splice(0)).toEqual([]);
});

async function setup() {
  const base = await NodeFSP.realpath(
    await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "scient-sources-library-")),
  );
  fixtures.push(base);
  const root = NodePath.join(base, "project");
  await NodeFSP.mkdir(root);
  await initializeScientProject({ root });
  const stateDir = NodePath.join(base, "state");
  const libraryRoot = scientLibraryRootFor(stateDir);
  return { base, root, stateDir, libraryRoot, library: scientLibraryLocation(libraryRoot) };
}

type Fixture = Awaited<ReturnType<typeof setup>>;

const run = <A, E, R>(
  effect: Effect.Effect<A, E, R>,
  fixture: Pick<Fixture, "root" | "stateDir">,
  options: { readonly write?: boolean; readonly backend?: ScientSourcesBackendKind } = {},
) => {
  const projectId = ProjectId.make("project-sources-library");
  const { root } = fixture;
  const base = workspaceResolverForTest(
    new Map([[root, { projectId, scope: workspaceScopeForTest(`binding:${root}`, root) }]]),
  );
  const resolveThread = () =>
    base.resolveWorkspaceRoot(root).pipe(
      Effect.map((resolved) => ({
        ...resolved,
        binding: { ...resolved.binding, environmentId, hostProjectId: projectId },
      })),
    );
  const provided = effect.pipe(
    Effect.provideService(
      AgentInvocationContext.AgentInvocationContext,
      AgentInvocationContext.AgentInvocationContext.of({
        environmentId,
        threadId,
        providerSessionId: "session-sources-library",
        providerInstanceId: ProviderInstanceId.make("codex"),
        capabilities: new Set(
          options.write === false ? ["sources:read"] : ["sources:read", "sources:write"],
        ),
        issuedAt: 1,
      }),
    ),
    Effect.provideService(WorkspaceBindingResolver, {
      ...base,
      resolveThread,
      assertCurrentThreadScope: () =>
        resolveThread().pipe(Effect.map((resolved) => resolved.binding)),
    }),
    // Registries are never reached: every identifier is reported unreachable.
    Effect.provideService(SourceIdentifierLookup, async (identifiers) => {
      const identifier = verifiableSourceIdentifier(identifiers);
      return identifier ? { status: "unavailable", identifier } : null;
    }),
    Effect.provideService(ReferenceIdentifierLookup, async (identifiers) =>
      identifiers.map((identifier) => ({ status: "unavailable" as const, identifier })),
    ),
    // The library backend reads only the state folder from the server configuration.
    Effect.provideService(ServerConfig, { stateDir: fixture.stateDir } as ServerConfig["Service"]),
  );
  return provided.pipe(Effect.provideService(ScientSourcesBackend, options.backend ?? "library"));
};

function candidate(
  sourceKey: string,
  overrides: Partial<ScientSourceCandidate> = {},
): ScientSourceCandidate {
  return {
    sourceKey,
    type: "article",
    customType: null,
    title: `Sepsis study ${sourceKey}`,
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
  };
}

/** A record another project brought into the library; it is not pinned here. */
async function libraryRecord(
  fixture: Fixture,
  sourceKey: string,
  overrides: Partial<ScientSourceCandidate> = {},
  pdfPath?: string,
) {
  await ensureScientLibrary(fixture.libraryRoot);
  const imported = await importScientSource({
    root: fixture.library,
    operationId: NodeCrypto.randomUUID(),
    candidate: candidate(sourceKey, {
      ...overrides,
      ...(pdfPath ? { pdfAvailable: true, pdfFileName: `${sourceKey}.pdf` } : {}),
    }),
    allowPossibleMetadataMatch: true,
    ...(pdfPath ? { pdfPath } : {}),
  });
  if (!imported.record) throw new Error(`Expected ${sourceKey} to import.`);
  return imported.record;
}

async function seedDuplicatePages(fixture: Fixture) {
  const date = "2026-01-01T00:00:00.000Z";
  await ensureScientLibrary(fixture.libraryRoot);
  for (const dir of ["records", "trash", "merges"])
    await NodeFSP.mkdir(NodePath.join(fixture.libraryRoot, dir), { recursive: true });
  const put = (dir: string, id: string, data: unknown) =>
    NodeFSP.writeFile(NodePath.join(fixture.libraryRoot, dir, `${id}.json`), JSON.stringify(data));
  const record = (sourceId: string, title: string, volume: string) =>
    decodeSourceRecord({
      ...candidate(sourceId, { title, volume, citationKey: sourceId }),
      formatVersion: 2,
      sourceId,
      revision: 1,
      attachments: [],
      importedAt: date,
    });
  const merged: string[] = [];
  for (let index = 0; index < 37; index++) {
    const title = `Pair ${index}`;
    const kept = record(`p${index}a`, title, "1");
    const other = record(`p${index}b`, title, "2");
    await put("records", kept.sourceId, kept);
    if (index >= 11) {
      await put("records", other.sourceId, other);
      continue;
    }
    const mergeId = `merge-${index}`;
    await put("trash", other.sourceId, {
      formatVersion: 2,
      sourceId: other.sourceId,
      removedAt: date,
      removedBy: "user",
      record: other,
      mergedInto: { sourceId: kept.sourceId, mergeId },
    } satisfies ScientSourceTrashEntry);
    await put("merges", mergeId, {
      formatVersion: 1,
      mergeId,
      survivorId: kept.sourceId,
      loserId: other.sourceId,
      kind: "requested",
      state: "done",
      mergedAt: date,
      mergedBy: "user",
      survivorRevision: 1,
      loserRevision: 1,
      changes: [],
      added: {
        tags: [],
        identifiers: [],
        attachmentSha256: [],
        externalReferences: [],
        fieldProvenance: [],
      },
      conflicts: [{ field: "volume", kept: "1", other: "2" }],
      zoteroBaseCopied: false,
      collectionIds: [],
      addedToCollectionIds: [],
    } satisfies ScientLibraryMerge);
    merged.push(mergeId);
  }
  return merged;
}

/** A PDF whose single page holds the given line. */
function textPdf(line: string): Buffer {
  const content = `BT /F1 12 Tf 72 720 Td (${line}) Tj ET`;
  const objects = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    "<< /Type /Pages /Kids [4 0 R] /Count 1 >>",
    "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>",
    "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 3 0 R >> >> /Contents 5 0 R >>",
    `<< /Length ${content.length} >>\nstream\n${content}\nendstream`,
  ];
  let source = "%PDF-1.4\n";
  const offsets: number[] = [];
  for (const [index, body] of objects.entries()) {
    offsets.push(source.length);
    source += `${index + 1} 0 obj\n${body}\nendobj\n`;
  }
  const xref = source.length;
  source += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  for (const offset of offsets) source += `${String(offset).padStart(10, "0")} 00000 n \n`;
  source += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return Buffer.from(source, "latin1");
}

async function folderBytes(root: string): Promise<ReadonlyArray<readonly [string, string]>> {
  const entries = await NodeFSP.readdir(root, { recursive: true, withFileTypes: true }).catch(
    () => [],
  );
  const files = await Promise.all(
    entries
      .filter((entry) => entry.isFile())
      .map(async (entry) => {
        const path = NodePath.join(entry.parentPath, entry.name);
        return [NodePath.relative(root, path), await NodeFSP.readFile(path, "base64")] as const;
      }),
  );
  return files.toSorted(([left], [right]) => (left < right ? -1 : left > right ? 1 : 0));
}

const exists = (path: string) =>
  NodeFSP.lstat(path).then(
    () => true,
    () => false,
  );

const addSource = (fixture: Fixture, title: string, doi: string, pdfRelativePath?: string) =>
  run(
    addScientSourceForInvocation({
      type: "article",
      title,
      creators: [ada],
      issuedYear: 2026,
      identifiers: [{ scheme: "doi", value: doi }],
      containerTitle: "Scient Journal",
      ...(pdfRelativePath ? { pdfRelativePath } : {}),
    }),
    fixture,
  ).pipe(
    // The omitted `enrich` option still asks for the missing abstract.
    Effect.tap(() =>
      Effect.sync(() =>
        expect(metadataRequests.abstracts).toContain(`https://api.crossref.org/works/${doi}`),
      ),
    ),
  );

describe("Sources tools on the library backend", () => {
  it.effect.each(["found", "unavailable"] as const)(
    "resolves multiple bare-identifier carriers when the registry is %s",
    (registry) =>
      Effect.gen(function* () {
        const fixture = yield* Effect.promise(setup);
        const identifier = { scheme: "doi", value: "10.1000/bare-carriers" };
        const bare = identifierOnlyCandidate([identifier], "agent");
        const own = yield* Effect.promise(() =>
          libraryRecord(fixture, bare.sourceKey, {
            title: "Registered work",
            identifiers: [identifier],
          }),
        );
        const other = yield* Effect.promise(() => libraryRecord(fixture, "unknown-copy"));
        yield* Effect.promise(async () => {
          const path = NodePath.join(fixture.libraryRoot, "records", `${other.sourceId}.json`);
          await NodeFSP.writeFile(
            `${path}.tmp`,
            JSON.stringify({
              ...other,
              title: null,
              type: "other",
              identifiers: [identifier],
            }),
          );
          await NodeFSP.rename(`${path}.tmp`, path);
        });
        const before = yield* Effect.promise(() => listScientSourceRecords(fixture.library));
        expect(before).toHaveLength(2);
        const asked: Array<unknown> = [];
        const lookup: ResolveSourceIdentifier = async (identifiers) => {
          asked.push(identifiers);
          return registry === "found"
            ? {
                status: "found",
                identifier,
                retrievedAt: "2026-11-13T12:00:00.000Z",
                metadata: {
                  ...editableMetadataFromRecord(own),
                  type: "book",
                  abstractSections: [],
                },
              }
            : { status: "unavailable", identifier };
        };
        const added = yield* run(
          addScientSourceForInvocation({ identifiers: [identifier] }).pipe(
            Effect.provideService(SourceIdentifierLookup, lookup),
          ),
          fixture,
        );
        if (registry === "found") {
          // The title agrees with the own-key copy, but the registry's type rules it out.
          expect(added).toMatchObject({ outcome: "duplicate", sourceId: other.sourceId });
        } else {
          expect(added).toMatchObject({
            outcome: "unavailable",
            sourceId: null,
            revision: null,
            duplicate: { matchingSourceIds: [] },
            message: "doi.org could not be reached, so nothing was added. Try again later.",
          });
        }
        expect(asked).toEqual([[identifier]]);
        const pins = yield* Effect.promise(() => readScientProjectPins(fixture.root));
        expect(pins.map((pin) => pin.sourceId)).toEqual(
          registry === "found" ? [other.sourceId] : [],
        );
        expect(yield* Effect.promise(() => listScientSourceRecords(fixture.library))).toEqual(
          before,
        );
      }),
  );

  it.effect("on the project backend, a full round of tool calls creates no library folder", () =>
    Effect.gen(function* () {
      const fixture = yield* Effect.promise(setup);
      const opts = { backend: "project" } as const;
      const added = yield* run(
        addScientSourceForInvocation({
          type: "article",
          title: "Project study",
          creators: [ada],
          issuedYear: 2026,
          identifiers: [{ scheme: "doi", value: "10.1000/project" }],
        }),
        fixture,
        opts,
      );
      const sourceId = added.sourceId!;
      yield* run(listScientSourcesForInvocation({}), fixture, opts);
      const detail = yield* run(getScientSourceForInvocation({ sourceId }), fixture, opts);
      yield* run(
        updateScientSourceNoteForInvocation({
          sourceId,
          expectedRevision: detail.revision,
          note: "Why it matters.",
        }),
        fixture,
        opts,
      );
      yield* run(
        organizeLibrarySourcesForInvocation({
          change: { action: "create-collection", name: "Sepsis", sourceIds: [sourceId] },
        }),
        fixture,
        opts,
      );
      yield* run(citeScientSourcesForInvocation({ sources: [sourceId] }), fixture, opts);
      yield* run(syncScientBibliographyForInvocation({}), fixture, opts);
      yield* run(searchScientSourcesForInvocation({ query: "sepsis" }), fixture, opts);
      const review = yield* run(
        updateSystematicReviewForInvocation({
          change: { action: "create-review", title: "Sepsis review" },
        }),
        fixture,
        opts,
      );
      yield* run(readSystematicReviewsForInvocation({ reviewId: review.reviewId! }), fixture, opts);

      expect(yield* Effect.promise(() => exists(fixture.libraryRoot))).toBe(false);
      expect(
        yield* Effect.promise(() => exists(NodePath.join(fixture.root, ".scient", "library"))),
      ).toBe(false);
      expect(
        yield* Effect.promise(() => exists(NodePath.join(fixture.root, "references.bib"))),
      ).toBe(true);
    }),
  );

  it.effect("replaces a project note only from the note it read, and restores an earlier one", () =>
    Effect.gen(function* () {
      const fixture = yield* Effect.promise(setup);
      const added = yield* addSource(fixture, "Noted trial", "10.1000/noted");
      const sourceId = added.sourceId!;
      const pin = (note: string, noteBase?: string) =>
        run(
          organizeLibrarySourcesForInvocation({
            change: { action: "pin", sourceId, note, ...(noteBase ? { noteBase } : {}) },
          }),
          fixture,
        );
      expect(yield* pin("First reading")).toMatchObject({ pin: { note: "First reading" } });
      expect(yield* pin("Blind rewrite")).toMatchObject({
        outcome: "stale",
        pin: { note: "First reading" },
      });
      expect(yield* pin("Second reading", "First reading")).toMatchObject({
        outcome: "existing",
        pin: { note: "Second reading" },
      });
      const detail = yield* run(getScientSourceForInvocation({ sourceId }), fixture);
      expect(detail.projectNoteHistory?.map((version) => [version.note, version.by])).toEqual([
        ["First reading", "agent"],
        ["Second reading", "agent"],
      ]);
      expect(yield* pin(detail.projectNoteHistory![0]!.note!, "Second reading")).toMatchObject({
        outcome: "existing",
        pin: { note: "First reading" },
      });
    }),
  );

  it.effect("an agent reads the values kept after a merge Undo, also from a pin's snapshot", () =>
    Effect.gen(function* () {
      const fixture = yield* Effect.promise(setup);
      const added = yield* addSource(fixture, "Kept trial", "10.1000/kept");
      const sourceId = added.sourceId!;
      // As the tool answers: encoded against its own result schema.
      const get = () =>
        run(getScientSourceForInvocation({ sourceId }), fixture).pipe(
          Effect.flatMap(
            Schema.encodeUnknownEffect(
              ScientSourcesLibraryToolkit.tools.scient_sources_get.successSchema,
            ),
          ),
        );
      const before = yield* get();
      expect(before).not.toHaveProperty("keptCopies");
      yield* Effect.promise(() =>
        keepScientDisplacedCopies(fixture.root, { kind: "project" }, [
          {
            sourceId,
            heldBy: before.citationKey!,
            undoneAt: "2026-11-01T00:00:00.000Z",
            differs: ["containerTitle"],
            work: { title: "Kept trial", containerTitle: "Journal before the merge" },
          },
        ]),
      );
      const kept = {
        holder: "citation-key",
        heldBy: before.citationKey,
        holderPresent: true,
        fields: [
          {
            field: "containerTitle",
            earlier: "Journal before the merge",
            current: "Scient Journal",
          },
        ],
      };
      expect(yield* get()).toMatchObject({ keptCopies: [kept] });

      // In Trash, the pin is served from its snapshot, and the kept values still show.
      yield* run(
        removeScientSourceForInvocation({ sourceId, expectedRevision: before.revision }),
        fixture,
      );
      expect(yield* get()).toMatchObject({ fromSnapshot: true, keptCopies: [kept] });
    }),
  );

  it.effect(
    "an agent reads kept values from a trashed pin whose alias points to another Library record",
    () =>
      Effect.gen(function* () {
        const fixture = yield* Effect.promise(setup);
        const a = (yield* run(
          addScientSourceForInvocation({
            type: "article",
            title: "Chain A",
            creators: [ada],
            issuedYear: 2026,
            identifiers: [{ scheme: "doi", value: "10.1000/chain-a" }],
            containerTitle: "Journal A",
          }),
          fixture,
        )).sourceId!;
        const d = (yield* run(
          addScientSourceForInvocation({
            type: "article",
            title: "Chain D",
            creators: [ada],
            issuedYear: 2026,
            identifiers: [{ scheme: "doi", value: "10.1000/chain-d" }],
            containerTitle: "Journal D",
          }),
          fixture,
        )).sourceId!;
        // B and C live only in the Library: only A and sibling D are pinned in this project.
        const b = (yield* Effect.promise(() =>
          libraryRecord(fixture, "chain-b", {
            title: "Chain B",
            identifiers: [{ scheme: "doi", value: "10.1000/chain-b" }],
            containerTitle: "Journal B",
          }),
        )).sourceId;
        const c = (yield* Effect.promise(() =>
          libraryRecord(fixture, "chain-c", {
            title: "Chain C",
            identifiers: [{ scheme: "doi", value: "10.1000/chain-c" }],
            containerTitle: "Journal C",
          }),
        )).sourceId;
        const pins = yield* Effect.promise(() => readScientProjectPins(fixture.root));
        const pinA = pins.find((entry) => entry.sourceId === a)!;
        const pinD = pins.find((entry) => entry.sourceId === d)!;
        const firstMerge = yield* Effect.promise(() =>
          mergeScientLibrarySources({
            library: fixture.library,
            sourceIds: [a, b],
            survivorId: b,
            actor: "user",
          }),
        );
        if (firstMerge.outcome !== "merged") throw new Error("Expected A -> B merge.");
        const siblingMerge = yield* Effect.promise(() =>
          mergeScientLibrarySources({
            library: fixture.library,
            sourceIds: [d, b],
            survivorId: b,
            actor: "user",
          }),
        );
        if (siblingMerge.outcome !== "merged") throw new Error("Expected D -> B merge.");
        const secondMerge = yield* Effect.promise(() =>
          mergeScientLibrarySources({
            library: fixture.library,
            sourceIds: [b, c],
            survivorId: c,
            actor: "user",
          }),
        );
        if (secondMerge.outcome !== "merged") throw new Error("Expected B -> C merge.");
        yield* Effect.promise(() =>
          refreshScientProjectPinSnapshots({
            projectRoot: fixture.root,
            library: fixture.library,
          }),
        );
        const undone = yield* Effect.promise(() =>
          undoScientLibraryMerge({
            library: fixture.library,
            mergeId: secondMerge.merge.mergeId,
            actor: "user",
          }),
        );
        if (undone.outcome !== "undone") throw new Error("Expected B -> C undo.");
        yield* Effect.promise(() =>
          refreshScientProjectPinSnapshots({
            projectRoot: fixture.root,
            library: fixture.library,
          }),
        );
        yield* run(
          removeScientSourceForInvocation({
            sourceId: undone.loser.sourceId,
            expectedRevision: undone.loser.revision,
          }),
          fixture,
        );
        const detail = yield* run(getScientSourceForInvocation({ sourceId: a }), fixture).pipe(
          Effect.flatMap(
            Schema.encodeUnknownEffect(
              ScientSourcesLibraryToolkit.tools.scient_sources_get.successSchema,
            ),
          ),
        );
        expect(detail).toMatchObject({
          fromSnapshot: true,
          keptCopies: expect.arrayContaining([
            expect.objectContaining({
              holder: "citation-key",
              heldBy: pinA.citationKey,
              holderPresent: true,
              fields: expect.arrayContaining([
                { field: "containerTitle", earlier: "Journal C", current: "Journal B" },
              ]),
            }),
            expect.objectContaining({
              holder: "citation-key",
              heldBy: pinD.citationKey,
              holderPresent: true,
              fields: expect.arrayContaining([
                { field: "containerTitle", earlier: "Journal C", current: "Journal B" },
              ]),
            }),
          ]),
        });
        expect(
          (detail as { readonly keptCopies?: ReadonlyArray<unknown> }).keptCopies,
        ).toHaveLength(2);
      }),
  );

  it.effect("reads and writes each merged pin's project note by its own key", () =>
    Effect.gen(function* () {
      const fixture = yield* Effect.promise(setup);
      const first = (yield* addSource(fixture, "First copy", "10.1000/first")).sourceId!;
      const later = (yield* addSource(fixture, "Later copy", "10.1000/later")).sourceId!;
      const note = (sourceId: string, text: string, noteBase?: string, citationKey?: string) =>
        run(
          organizeLibrarySourcesForInvocation({
            change: {
              action: "pin",
              sourceId,
              note: text,
              ...(noteBase ? { noteBase } : {}),
              ...(citationKey ? { citationKey } : {}),
            },
          }),
          fixture,
        );
      yield* note(first, "Why the first copy");
      yield* note(first, "Same text", "Why the first copy");
      yield* note(later, "Why the later copy");
      yield* note(later, "Same text", "Why the later copy");
      const keyOf = (pins: ReadonlyArray<{ sourceId: string; citationKey: string }>, id: string) =>
        pins.find((pin) => pin.sourceId === id)!.citationKey;
      const before = yield* Effect.promise(() => readScientProjectPins(fixture.root));
      const firstKey = keyOf(before, first);
      const laterKey = keyOf(before, later);
      yield* run(
        organizeLibrarySourcesForInvocation({
          change: { action: "merge", sourceIds: [first, later], survivorId: later },
        }),
        fixture,
      );

      const notesOf = (detail: {
        readonly projectNoteHistory?: ReadonlyArray<{ note: string | null }>;
      }) => detail.projectNoteHistory?.map((version) => version.note);
      const survivor = yield* run(getScientSourceForInvocation({ sourceId: later }), fixture);
      expect(survivor).toMatchObject({ citationKey: laterKey, alsoCitedAs: [firstKey] });
      expect(notesOf(survivor)).toEqual(["Why the later copy", "Same text"]);
      const earliest = yield* run(
        getScientSourceForInvocation({ sourceId: later, citationKey: firstKey }),
        fixture,
      );
      expect(notesOf(earliest)).toEqual(["Why the first copy", "Same text"]);

      // Restoring the history it read lands on that pin, not on the one the ID resolves to.
      expect(yield* note(later, "Why the first copy", "Same text", firstKey)).toMatchObject({
        outcome: "existing",
        pin: { citationKey: firstKey, note: "Why the first copy" },
      });
      const pins = yield* Effect.promise(() => readScientProjectPins(fixture.root));
      expect(pins.map((pin) => [pin.citationKey, pin.note])).toEqual(
        expect.arrayContaining([
          [firstKey, "Why the first copy"],
          [laterKey, "Same text"],
        ]),
      );
    }),
  );

  it.effect("pins what an agent adds; list, library scope and search mark the pins", () =>
    Effect.gen(function* () {
      const fixture = yield* Effect.promise(setup);
      const added = yield* addSource(fixture, "Pinned sepsis trial", "10.1000/pinned");
      expect(added).toMatchObject({ outcome: "imported", citationKey: "lovelace2026pinned" });
      const other = yield* Effect.promise(async () => {
        const ownPdf = NodePath.join(fixture.base, "pinned.pdf");
        const otherPdf = NodePath.join(fixture.base, "other.pdf");
        await NodeFSP.writeFile(ownPdf, textPdf("Sepsis pinned"));
        await NodeFSP.writeFile(otherPdf, textPdf("Sepsis elsewhere"));
        const own = await attachScientSourcePdf({
          root: fixture.library,
          sourceId: added.sourceId!,
          expectedRevision: added.revision!,
          pdfPath: ownPdf,
        });
        const elsewhere = await libraryRecord(
          fixture,
          "other",
          { citationKey: "other2026" },
          otherPdf,
        );
        for (const [record, text] of [
          [own.record, "Sepsis pinned"],
          [elsewhere, "Sepsis elsewhere"],
        ] as const) {
          const { sha256, byteLength } = record.attachments[0]!;
          await writeScientSourceFullText(fixture.library, {
            formatVersion: 1,
            outcome: "extracted",
            sha256,
            byteLength,
            profile: SCIENT_SOURCE_FULL_TEXT_PROFILE,
            extractor: { name: "pdfjs", version: "fixture" },
            extractedAt: "2026-01-01T00:00:00.000Z",
            pageCount: 1,
            complete: true,
            pages: [{ page: 1, text, viewBox: [0, 0, 612, 792], rotation: 0, userUnit: 1 }],
          });
        }
        return elsewhere;
      });

      const here = yield* run(listScientSourcesForInvocation({}), fixture);
      expect(here.total).toBe(1);
      expect(here.records).toMatchObject([
        { sourceId: added.sourceId, citationKey: "lovelace2026pinned", pinned: true },
      ]);
      const everything = yield* run(listScientSourcesForInvocation({ scope: "library" }), fixture);
      expect(everything.total).toBe(2);
      expect(
        Object.fromEntries(everything.records.map(({ sourceId, pinned }) => [sourceId, pinned])),
      ).toEqual({ [added.sourceId!]: true, [other.sourceId]: false });

      const found = yield* run(searchScientSourcesForInvocation({ query: "sepsis" }), fixture);
      expect(
        Object.fromEntries(found.hits.map((hit) => [hit.sourceId, [hit.pinned, hit.citationKey]])),
      ).toEqual({
        [added.sourceId!]: [true, "lovelace2026pinned"],
        [other.sourceId]: [false, undefined],
      });
      expect((yield* Effect.promise(() => readScientProjectPins(fixture.root))).length).toBe(1);
    }),
  );

  it.effect("cite pins first under a suffixed key; references.bib holds exactly the pins", () =>
    Effect.gen(function* () {
      const fixture = yield* Effect.promise(setup);
      const pinned = yield* addSource(fixture, "Pinned sepsis trial", "10.1000/pinned");
      // Free the preferred key in the library, then give it to another record.
      const record = (yield* Effect.promise(() =>
        readScientSourceRecord(fixture.library, pinned.sourceId!),
      ))!;
      yield* Effect.promise(() =>
        updateScientSourceMetadata({
          root: fixture.library,
          sourceId: record.sourceId,
          expectedRevision: record.revision,
          metadata: { ...editableMetadataFromRecord(record), citationKey: "renamed2026" },
        }),
      );
      const clashing = yield* Effect.promise(() =>
        libraryRecord(fixture, "clash", {
          citationKey: "lovelace2026pinned",
          identifiers: [{ scheme: "doi", value: "10.1000/clash" }],
        }),
      );
      yield* Effect.promise(() =>
        libraryRecord(fixture, "unpinned", { citationKey: "unpinned2026" }),
      );

      const cited = yield* run(
        citeScientSourcesForInvocation({ sources: [clashing.sourceId] }),
        fixture,
      );
      expect(cited).toMatchObject({
        citation: "[@lovelace2026pinneda]",
        sources: [{ sourceId: clashing.sourceId, citationKey: "lovelace2026pinneda" }],
        notFound: [],
        bibliography: "current",
      });
      const bibtex = yield* Effect.promise(() =>
        NodeFSP.readFile(NodePath.join(fixture.root, "references.bib"), "utf8"),
      );
      expect([...bibtexEntriesByKey(bibtex).keys()].toSorted()).toEqual([
        "lovelace2026pinned",
        "lovelace2026pinneda",
      ]);
    }),
  );

  it.effect("unpin takes a merged paper out of the project under every key it had here", () =>
    Effect.gen(function* () {
      const fixture = yield* Effect.promise(setup);
      const first = (yield* addSource(fixture, "First copy", "10.1000/first")).sourceId!;
      const later = (yield* addSource(fixture, "Later copy", "10.1000/later")).sourceId!;
      yield* Effect.promise(() =>
        mergeScientLibrarySources({
          library: fixture.library,
          sourceIds: [first, later],
          survivorId: later,
          actor: "user",
        }),
      );
      const pins = yield* Effect.promise(() => readScientProjectPins(fixture.root));
      const [firstKey, laterKey] = [first, later].map(
        (id) => pins.find((pin) => pin.sourceId === id)!.citationKey,
      );

      const unpinned = yield* run(
        organizeLibrarySourcesForInvocation({
          change: { action: "unpin", citationKey: laterKey! },
        }),
        fixture,
      );
      expect(unpinned).toMatchObject({ outcome: "unpinned", alsoUnpinned: [firstKey] });
      expect(yield* Effect.promise(() => readScientProjectPins(fixture.root))).toEqual([]);
      const listed = yield* run(listScientSourcesForInvocation({}), fixture);
      expect(listed.total).toBe(0);
    }),
  );

  it.effect("an agent pages the recent changes past the first page", () =>
    Effect.gen(function* () {
      const fixture = yield* Effect.promise(setup);
      for (const name of ["one", "two", "three"]) {
        const record = yield* Effect.promise(() => libraryRecord(fixture, name));
        yield* run(
          removeScientSourceForInvocation({
            sourceId: record.sourceId,
            expectedRevision: record.revision,
          }),
          fixture,
        );
      }
      const page = (offset: number) =>
        run(listScientSourcesForInvocation({ recentChanges: true, limit: 2, offset }), fixture);
      const first = yield* page(0);
      expect([first.recentChanges?.length, first.nextOffset]).toEqual([2, 2]);
      const second = yield* page(2);
      expect([second.recentChanges?.length, second.nextOffset]).toEqual([1, null]);
      expect(
        new Set([...first.recentChanges!, ...second.recentChanges!].map((change) => change.id)),
      ).toHaveProperty("size", 3);
    }),
  );

  it.effect("an agent's restore brings this project's references.bib up to date", () =>
    Effect.gen(function* () {
      const fixture = yield* Effect.promise(setup);
      const added = yield* addSource(fixture, "Old title", "10.1000/restored");
      const record = (yield* Effect.promise(() =>
        readScientSourceRecord(fixture.library, added.sourceId!),
      ))!;
      // Edited in the Library from elsewhere: this project's files still hold the old title.
      const edited = yield* Effect.promise(() =>
        updateScientSourceMetadata({
          root: fixture.library,
          sourceId: record.sourceId,
          expectedRevision: record.revision,
          metadata: { ...editableMetadataFromRecord(record), title: "New title" },
        }),
      );
      yield* run(
        removeScientSourceForInvocation({
          sourceId: record.sourceId,
          expectedRevision: edited.record.revision,
        }),
        fixture,
      );
      const restored = yield* run(
        restoreScientSourceForInvocation({ sourceId: record.sourceId }),
        fixture,
      );
      expect(restored.outcome).toBe("restored");
      const bibtex = yield* Effect.promise(() =>
        NodeFSP.readFile(NodePath.join(fixture.root, "references.bib"), "utf8"),
      );
      expect(bibtex).toContain("New title");
    }),
  );

  it.effect("collection counts are this project's, as the list shows, beside the Library's", () =>
    Effect.gen(function* () {
      const fixture = yield* Effect.promise(setup);
      const pinned = yield* addSource(fixture, "Pinned sepsis trial", "10.1000/counted");
      const elsewhere = yield* Effect.promise(() => libraryRecord(fixture, "elsewhere"));
      yield* run(
        organizeLibrarySourcesForInvocation({
          change: {
            action: "create-collection",
            name: "Sepsis",
            sourceIds: [pinned.sourceId!, elsewhere.sourceId],
          },
        }),
        fixture,
      );
      const read = yield* run(readScientSourceCollectionsForInvocation(), fixture);
      const listed = yield* run(
        listScientSourcesForInvocation({ collectionId: read.collections[0]!.collectionId }),
        fixture,
      );
      expect(read.collections).toMatchObject([
        { name: "Sepsis", sourceCount: listed.total, librarySourceCount: 2 },
      ]);
      expect(listed.total).toBe(1);
    }),
  );

  it.effect("full-text search and quote check can keep to this project's papers", () =>
    Effect.gen(function* () {
      const fixture = yield* Effect.promise(setup);
      const line = "Sepsis outcomes improved";
      yield* Effect.promise(() =>
        NodeFSP.writeFile(NodePath.join(fixture.root, "here.pdf"), textPdf(`${line} in adults`)),
      );
      const here = yield* addSource(fixture, "Cited here", "10.1000/here", "here.pdf");
      const otherPdf = NodePath.join(fixture.base, "other.pdf");
      yield* Effect.promise(() => NodeFSP.writeFile(otherPdf, textPdf(`${line} in children`)));
      yield* Effect.promise(() => libraryRecord(fixture, "other", {}, otherPdf));
      yield* Effect.promise(() => indexSourceFullText(fixture.library));

      const search = (scope?: "project") =>
        run(
          searchScientSourcesForInvocation({ query: "sepsis", ...(scope ? { scope } : {}) }),
          fixture,
        );
      expect((yield* search()).hits).toHaveLength(2);
      expect((yield* search("project")).hits.map((hit) => hit.sourceId)).toEqual([here.sourceId]);

      const check = (scope?: "project") =>
        run(
          checkScientSourceQuotesForInvocation({
            quotes: [{ quote: line }],
            ...(scope ? { scope } : {}),
          }),
          fixture,
        );
      expect((yield* check()).results).toMatchObject([{ outcome: "ambiguous" }]);
      expect((yield* check("project")).results).toMatchObject([
        { outcome: "exact", sourceId: here.sourceId },
      ]);
    }),
  );

  it.effect("export with notes writes the project note, never My note", () =>
    Effect.gen(function* () {
      const fixture = yield* Effect.promise(setup);
      const record = yield* Effect.promise(() =>
        libraryRecord(fixture, "noted", { citationKey: "noted2026", note: "Private Library note" }),
      );
      yield* run(
        organizeLibrarySourcesForInvocation({
          change: { action: "pin", sourceId: record.sourceId, note: "Why this project cites it" },
        }),
        fixture,
      );

      for (const sourceIds of [undefined, [record.sourceId]]) {
        yield* run(
          exportScientSourcesForInvocation({
            relativePath: "export.json",
            format: "csl-json",
            includeNotes: true,
            overwrite: true,
            ...(sourceIds ? { sourceIds } : {}),
          }),
          fixture,
        );
        const written = yield* Effect.promise(() =>
          NodeFSP.readFile(NodePath.join(fixture.root, "export.json"), "utf8"),
        );
        expect(written).toContain("Why this project cites it");
        expect(written).not.toContain("Private Library note");
      }
    }),
  );

  it.effect("an agent that may write reads My note, so it can add to it", () =>
    Effect.gen(function* () {
      const fixture = yield* Effect.promise(setup);
      const record = yield* Effect.promise(() =>
        libraryRecord(fixture, "noted", { note: "First thought" }),
      );
      const read = yield* run(getScientSourceForInvocation({ sourceId: record.sourceId }), fixture);
      expect(read.note).toBe("First thought");
      yield* run(
        updateScientSourceNoteForInvocation({
          sourceId: record.sourceId,
          expectedRevision: read.revision,
          note: `${read.note}\n\nSecond thought`,
        }),
        fixture,
      );
      const after = yield* Effect.promise(() =>
        readScientSourceRecord(fixture.library, record.sourceId),
      );
      expect(after?.note).toBe("First thought\n\nSecond thought");
    }),
  );

  it.effect("citing a merged paper by its old ID cites the paper it was merged into", () =>
    Effect.gen(function* () {
      const fixture = yield* Effect.promise(setup);
      const merged = yield* Effect.promise(() =>
        libraryRecord(fixture, "merged", { citationKey: "merged2026" }),
      );
      const kept = yield* Effect.promise(() =>
        libraryRecord(fixture, "kept", { citationKey: "kept2026" }),
      );
      yield* Effect.promise(() =>
        mergeScientLibrarySources({
          library: fixture.library,
          sourceIds: [merged.sourceId, kept.sourceId],
          survivorId: kept.sourceId,
          actor: "user",
        }),
      );

      const cited = yield* run(
        citeScientSourcesForInvocation({ sources: [merged.sourceId] }),
        fixture,
      );
      expect(cited).toMatchObject({
        citation: "[@kept2026]",
        sources: [{ sourceId: kept.sourceId, citationKey: "kept2026" }],
        notFound: [],
      });
    }),
  );

  it.effect(
    "a read on a project not moved yet reads its v1 store; the first write call moves it",
    () =>
      Effect.gen(function* () {
        const fixture = yield* Effect.promise(setup);
        const own = yield* Effect.promise(() =>
          importScientSource({
            root: fixture.root,
            operationId: NodeCrypto.randomUUID(),
            candidate: candidate("v1", { citationKey: "lovelace2026v1" }),
          }),
        );
        yield* Effect.promise(() => libraryRecord(fixture, "elsewhere"));
        const trees = () =>
          Effect.promise(() =>
            Promise.all([folderBytes(fixture.root), folderBytes(fixture.libraryRoot)]),
          );
        const before = yield* trees();

        const read = yield* run(listScientSourcesForInvocation({}), fixture, { write: false });
        expect(read.records.map((record) => record.sourceId)).toEqual([own.record!.sourceId]);
        expect(yield* trees()).toEqual(before);

        yield* run(syncScientBibliographyForInvocation({}), fixture);
        const written = yield* run(listScientSourcesForInvocation({}), fixture);
        expect(written.records).toMatchObject([
          { sourceId: own.record!.sourceId, citationKey: "lovelace2026v1", pinned: true },
        ]);
        expect(
          yield* Effect.promise(() => exists(NodePath.join(fixture.root, ".scient/sources"))),
        ).toBe(false);
        const afterMove = yield* run(listScientSourcesForInvocation({}), fixture, { write: false });
        expect(afterMove.records.map((record) => record.pinned)).toEqual([true]);
      }),
  );

  it.effect("reads unresolved pins without creating the Library even with sources:write", () =>
    Effect.gen(function* () {
      const fixture = yield* Effect.promise(setup);
      // The pin was made on a collaborator's computer; this library has never seen the record.
      const theirs = scientLibraryLocation(
        scientLibraryRootFor(NodePath.join(fixture.base, "theirs")),
      );
      yield* Effect.promise(() => ensureScientLibrary(theirs.root));
      const imported = yield* Effect.promise(() =>
        importScientSource({
          root: theirs,
          operationId: NodeCrypto.randomUUID(),
          candidate: candidate("collaborator", {
            citationKey: "collab2026",
            note: "Private collaborator note",
          }),
        }),
      );
      yield* Effect.promise(() =>
        pinScientLibrarySource({
          projectRoot: fixture.root,
          library: theirs,
          sourceId: imported.record!.sourceId,
          actor: "user",
        }),
      );
      yield* Effect.promise(() =>
        setScientProjectPinNote({
          projectRoot: fixture.root,
          citationKey: "collab2026",
          note: "Shared project note",
          actor: "user",
        }),
      );
      const before = yield* Effect.promise(() =>
        Promise.all([folderBytes(fixture.root), folderBytes(fixture.libraryRoot)]),
      );

      const read = yield* run(listScientSourcesForInvocation({}), fixture, { write: false });
      expect(read.records).toMatchObject([
        {
          sourceId: imported.record!.sourceId,
          citationKey: "collab2026",
          pinned: true,
          fromSnapshot: true,
        },
      ]);
      const detail = yield* decodeAgentDetail(
        yield* run(getScientSourceForInvocation({ sourceId: read.records[0]!.sourceId }), fixture, {
          write: false,
        }),
      );
      expect(detail).toMatchObject({
        sourceId: imported.record!.sourceId,
        citationKey: "collab2026",
        pinned: true,
        fromSnapshot: true,
        projectNote: "Shared project note",
        note: null,
        attachments: [],
        revisions: [],
      });
      expect(JSON.stringify(detail)).not.toContain("Private collaborator note");
      const broadlyGranted = yield* run(listScientSourcesForInvocation({}), fixture);
      expect(broadlyGranted.records).toEqual(read.records);
      const broadlyGrantedDetail = yield* decodeAgentDetail(
        yield* run(getScientSourceForInvocation({ sourceId: read.records[0]!.sourceId }), fixture),
      );
      expect(broadlyGrantedDetail).toEqual(detail);
      expect(
        yield* Effect.promise(() =>
          Promise.all([folderBytes(fixture.root), folderBytes(fixture.libraryRoot)]),
        ),
      ).toEqual(before);

      yield* run(syncScientBibliographyForInvocation({}), fixture);
      const written = yield* run(listScientSourcesForInvocation({}), fixture);
      expect(written.records[0]?.fromSnapshot).not.toBe(true);
      expect(yield* Effect.promise(() => listScientSourceRecords(fixture.library))).toHaveLength(1);
    }),
  );

  it.effect("reads bypass failed merge recovery while mutations fail closed", () =>
    Effect.gen(function* () {
      const fixture = yield* Effect.promise(setup);
      yield* Effect.promise(async () => {
        await ensureScientLibrary(fixture.libraryRoot);
        const pending = NodePath.join(fixture.libraryRoot, "merges", "pending");
        await NodeFSP.mkdir(pending, { recursive: true });
        await NodeFSP.writeFile(NodePath.join(pending, "interrupted.json"), "{}");
        // Recovery must acquire the Library lock; this obstruction fails without timed waits.
        await NodeFSP.mkdir(NodePath.join(fixture.libraryRoot, "library.lock"));
      });
      const before = yield* Effect.promise(() =>
        Promise.all([folderBytes(fixture.root), folderBytes(fixture.libraryRoot)]),
      );
      expect((yield* run(listScientSourcesForInvocation({}), fixture)).records).toEqual([]);
      expect(
        yield* Effect.promise(() =>
          Promise.all([folderBytes(fixture.root), folderBytes(fixture.libraryRoot)]),
        ),
      ).toEqual(before);
      const denied = yield* run(
        addScientSourceForInvocation({ title: "Not authorized", type: "article" }),
        fixture,
        { write: false },
      ).pipe(Effect.flip);
      expect(denied.message).toBe("This operation needs sources:write access.");
      const blocked = yield* run(
        addScientSourceForInvocation({ title: "Must not be added", type: "article" }),
        fixture,
      ).pipe(Effect.flip);
      expect(blocked).toMatchObject({
        code: "operation-failed",
        message: "The Library's interrupted merge could not finish. No new write was started.",
      });
      expect(
        yield* Effect.promise(() =>
          Promise.all([folderBytes(fixture.root), folderBytes(fixture.libraryRoot)]),
        ),
      ).toEqual(before);
    }),
  );

  it.effect(
    "merge and its undo keep the pin's key and project source ID and the bibliography",
    () =>
      Effect.gen(function* () {
        const fixture = yield* Effect.promise(setup);
        const pinned = yield* addSource(fixture, "Pinned sepsis trial", "10.1000/pinned");
        // The same work, kept by another project without its DOI.
        const twin = yield* Effect.promise(() =>
          libraryRecord(fixture, "twin", { title: "Pinned sepsis trial" }),
        );
        yield* run(syncScientBibliographyForInvocation({}), fixture);
        const bibliography = () =>
          Promise.all(
            ["references.bib", "references.json"].map((name) =>
              NodeFSP.readFile(NodePath.join(fixture.root, name), "utf8"),
            ),
          );
        const before = yield* Effect.promise(bibliography);
        const pinsBefore = yield* Effect.promise(() => readScientProjectPins(fixture.root));

        const merged = yield* run(
          organizeLibrarySourcesForInvocation({
            change: {
              action: "merge",
              sourceIds: [pinned.sourceId!, twin.sourceId],
              survivorId: twin.sourceId,
            },
          }),
          fixture,
        );
        expect(merged).toMatchObject({ outcome: "merged", survivorId: twin.sourceId });
        const pinsAfterMerge = yield* Effect.promise(() => readScientProjectPins(fixture.root));
        expect(
          pinsAfterMerge.map(({ citationKey, sourceId }) => ({ citationKey, sourceId })),
        ).toEqual(pinsBefore.map(({ citationKey, sourceId }) => ({ citationKey, sourceId })));
        expect(yield* Effect.promise(bibliography)).toEqual(before);
        const listed = yield* run(listScientSourcesForInvocation({}), fixture);
        expect(listed.records).toMatchObject([
          { sourceId: twin.sourceId, citationKey: pinsBefore[0]!.citationKey },
        ]);

        const mergeId = "merges" in merged ? merged.merges![0]!.mergeId : "";
        const undone = yield* run(
          organizeLibrarySourcesForInvocation({ change: { action: "undo-merge", mergeId } }),
          fixture,
        );
        expect(undone).toMatchObject({ outcome: "undone" });
        const pinsAfterUndo = yield* Effect.promise(() => readScientProjectPins(fixture.root));
        expect(
          pinsAfterUndo.map(({ citationKey, sourceId }) => ({ citationKey, sourceId })),
        ).toEqual(pinsBefore.map(({ citationKey, sourceId }) => ({ citationKey, sourceId })));
        expect(yield* Effect.promise(bibliography)).toEqual(before);
      }),
  );

  it.effect("names the Library copy a snapshot pin disagrees with, and links it on request", () =>
    Effect.gen(function* () {
      const fixture = yield* Effect.promise(setup);
      const doi = [{ scheme: "doi", value: "10.1000/shared" }];
      const theirs = scientLibraryLocation(
        scientLibraryRootFor(NodePath.join(fixture.base, "theirs")),
      );
      yield* Effect.promise(() => ensureScientLibrary(theirs.root));
      const cited = yield* Effect.promise(() =>
        importScientSource({
          root: theirs,
          operationId: NodeCrypto.randomUUID(),
          candidate: candidate("cited", { title: "Early therapy", identifiers: doi }),
        }),
      );
      const pin = yield* Effect.promise(() =>
        pinScientLibrarySource({
          projectRoot: fixture.root,
          library: theirs,
          sourceId: cited.record!.sourceId,
          actor: "user",
        }),
      );
      const local = yield* Effect.promise(() =>
        libraryRecord(fixture, "local", {
          title: "Soil carbon",
          identifiers: doi,
          note: "Private Library note",
        }),
      );
      const beforeRead = yield* Effect.promise(() =>
        Promise.all([folderBytes(fixture.root), folderBytes(fixture.libraryRoot)]),
      );

      const listed = yield* run(listScientSourcesForInvocation({}), fixture, { write: false });
      expect(listed.records).toMatchObject([
        {
          sourceId: cited.record!.sourceId,
          fromSnapshot: true,
          libraryMatch: {
            reason: "contradicted",
            keptSeparate: false,
            candidates: [{ sourceId: local.sourceId, problem: "titles-differ" }],
          },
        },
      ]);
      const detail = yield* decodeAgentDetail(
        yield* run(
          getScientSourceForInvocation({ sourceId: listed.records[0]!.sourceId }),
          fixture,
          { write: false },
        ),
      );
      expect(detail).toMatchObject({
        sourceId: cited.record!.sourceId,
        title: "Early therapy",
        citationKey: pin.outcome === "not-found" ? null : pin.pin.citationKey,
        fromSnapshot: true,
        note: null,
        attachments: [],
        revisions: [],
      });
      const localDetail = yield* run(
        getScientSourceForInvocation({ sourceId: local.sourceId }),
        fixture,
        { write: false },
      );
      expect(localDetail.note).toBeNull();
      expect(JSON.stringify([detail, localDetail])).not.toContain("Private Library note");
      expect(
        yield* Effect.promise(() =>
          Promise.all([folderBytes(fixture.root), folderBytes(fixture.libraryRoot)]),
        ),
      ).toEqual(beforeRead);

      const linked = yield* run(
        organizeLibrarySourcesForInvocation({
          change: {
            action: "link-pin",
            sourceId: cited.record!.sourceId,
            librarySourceId: local.sourceId,
          },
        }),
        fixture,
      );
      expect(linked.outcome).toBe("linked");
      const after = yield* run(listScientSourcesForInvocation({}), fixture);
      expect(after.records).toMatchObject([
        {
          sourceId: local.sourceId,
          citationKey: pin.outcome === "not-found" ? null : pin.pin.citationKey,
          pinned: true,
        },
      ]);
      expect(after.records[0]).not.toHaveProperty("fromSnapshot");

      // regression: once a refresh had written the linked record into the project's saved copy,
      // Unlink changed nothing: the copy matched the record and linked again by itself.
      yield* Effect.promise(() =>
        refreshScientProjectPinSnapshots({ projectRoot: fixture.root, library: fixture.library }),
      );
      const unlinked = yield* run(
        organizeLibrarySourcesForInvocation({
          change: { action: "unlink-pin", sourceId: cited.record!.sourceId },
        }),
        fixture,
      );
      expect(unlinked.outcome).toBe("unlinked");
      const undone = yield* run(listScientSourcesForInvocation({}), fixture);
      expect(undone.records).toMatchObject([
        {
          sourceId: cited.record!.sourceId,
          title: "Early therapy",
          fromSnapshot: true,
          libraryMatch: { keptSeparate: true, candidates: [{ sourceId: local.sourceId }] },
        },
      ]);
    }),
  );

  it.effect("lists possible duplicates and marks a pair not duplicates; project mode refuses", () =>
    Effect.gen(function* () {
      const fixture = yield* Effect.promise(setup);
      const [one, two] = yield* Effect.promise(() =>
        Promise.all([
          libraryRecord(fixture, "copy-a", { title: "Shock trial" }),
          libraryRecord(fixture, "copy-b", { title: "Shock trial", publisher: "Press" }),
        ]),
      );
      const listed = yield* run(listScientSourcesForInvocation({ duplicates: true }), fixture);
      expect(listed.duplicates).toMatchObject({ pairsTotal: 1, merges: [], mergesTotal: 0 });
      expect(listed.duplicates?.pairs[0]?.sources.map((side) => side.sourceId).toSorted()).toEqual(
        [one.sourceId, two.sourceId].toSorted(),
      );

      const marked = yield* run(
        organizeLibrarySourcesForInvocation({
          change: { action: "mark-distinct", sourceIds: [one.sourceId, two.sourceId] },
        }),
        fixture,
      );
      expect(marked.outcome).toBe("marked");
      const after = yield* run(listScientSourcesForInvocation({ duplicates: true }), fixture);
      expect(after.duplicates?.pairsTotal).toBe(0);

      const refused = yield* run(listScientSourcesForInvocation({ duplicates: true }), fixture, {
        backend: "project",
      }).pipe(Effect.flip);
      expect(refused.message).toBe("Possible duplicates need the personal Library.");
    }),
  );

  it.effect(
    "pages pairs and merges past 25 and 10, reads a receipt by ID, restarts on a change",
    () =>
      Effect.gen(function* () {
        const fixture = yield* Effect.promise(setup);
        const merged = yield* Effect.promise(() => seedDuplicatePages(fixture));

        const seenPairs = new Set<string>();
        const seenMerges = new Set<string>();
        let page = yield* run(listScientSourcesForInvocation({ duplicates: true }), fixture);
        expect([page.nextOffset, page.duplicates!.nextMergeOffset]).toEqual([25, 10]);
        for (;;) {
          for (const pair of page.duplicates!.pairs) {
            seenPairs.add(pair.sources.map((side) => side.sourceId).join("+"));
          }
          for (const merge of page.duplicates!.merges) seenMerges.add(merge.mergeId);
          if (page.nextOffset === null && page.duplicates!.nextMergeOffset === null) break;
          page = yield* run(
            listScientSourcesForInvocation({
              duplicates: true,
              offset: page.nextOffset ?? seenPairs.size,
              mergeOffset: page.duplicates!.nextMergeOffset ?? seenMerges.size,
              revision: page.duplicates!.revision,
            }),
            fixture,
          );
          expect(page.duplicates?.restarted).toBeUndefined();
        }
        expect([seenPairs.size, [...seenMerges].toSorted()]).toEqual([26, merged.toSorted()]);

        const receipt = yield* run(
          listScientSourcesForInvocation({ mergeId: merged[0]! }),
          fixture,
        );
        expect(receipt.mergeReceipt).toMatchObject({
          mergeId: merged[0],
          undo: "available",
          differences: [{ field: "volume", kept: "1", other: "2" }],
        });

        const first = yield* run(listScientSourcesForInvocation({ duplicates: true }), fixture);
        yield* Effect.promise(() =>
          markScientLibrarySourcesDistinct({
            library: fixture.library,
            sourceIds: ["p20a", "p20b"],
          }),
        );
        const changed = yield* run(
          listScientSourcesForInvocation({
            duplicates: true,
            offset: 25,
            revision: first.duplicates!.revision,
          }),
          fixture,
        );
        expect([changed.duplicates?.restarted, changed.total, changed.nextOffset]).toEqual([
          true,
          25,
          null,
        ]);
      }),
  );

  it.effect("an edit refreshes this project's pin and review snapshots once", () =>
    Effect.gen(function* () {
      const fixture = yield* Effect.promise(setup);
      const pinned = yield* addSource(fixture, "Pinned sepsis trial", "10.1000/pinned");
      const sourceId = pinned.sourceId!;
      const review = yield* run(
        updateSystematicReviewForInvocation({
          change: { action: "create-review", title: "Sepsis review" },
        }),
        fixture,
      );
      const reviewId = review.reviewId!;
      yield* run(
        updateSystematicReviewForInvocation({
          change: {
            action: "log-search",
            reviewId,
            database: "PubMed",
            query: "sepsis",
            searchedOn: "2026-11-11",
            sourceIds: [sourceId],
          },
        }),
        fixture,
      );
      const files = [
        NodePath.join(fixture.root, ".scient", "library", "pins.json"),
        NodePath.join(fixture.root, ".scient", "library", "reviews", `${reviewId}.works.json`),
      ];
      const edit = Effect.gen(function* () {
        const current = yield* run(getScientSourceForInvocation({ sourceId }), fixture);
        return yield* run(
          updateScientSourceForInvocation({
            sourceId,
            expectedRevision: current.revision,
            metadata: {
              ...editableMetadataFromRecord(
                (yield* Effect.promise(() => readScientSourceRecord(fixture.library, sourceId)))!,
              ),
              title: "Corrected sepsis trial",
            },
          }),
          fixture,
        );
      });

      expect(yield* edit).toMatchObject({ outcome: "updated" });
      const texts = yield* Effect.promise(() =>
        Promise.all(files.map((file) => NodeFSP.readFile(file, "utf8"))),
      );
      expect(texts.map((text) => text.includes("Corrected sepsis trial"))).toEqual([true, true]);
      const stamps = yield* Effect.promise(() =>
        Promise.all(files.map((file) => NodeFSP.stat(file).then((stats) => stats.mtimeMs))),
      );

      expect(yield* edit).toMatchObject({ outcome: "unchanged" });
      expect(
        yield* Effect.promise(() =>
          Promise.all(files.map((file) => NodeFSP.stat(file).then((stats) => stats.mtimeMs))),
        ),
      ).toEqual(stamps);
    }),
  );

  it.effect(
    "read-only search, read-text and quote-check leave the project and library untouched",
    () =>
      Effect.gen(function* () {
        const fixture = yield* Effect.promise(setup);
        const pdfPath = NodePath.join(fixture.base, "readonly.pdf");
        yield* Effect.promise(() => NodeFSP.writeFile(pdfPath, textPdf("Read only library text")));
        const record = yield* Effect.promise(() =>
          libraryRecord(fixture, "readonly", { citationKey: "readonly2026" }, pdfPath),
        );
        const trees = () =>
          Effect.promise(() =>
            Promise.all([folderBytes(fixture.root), folderBytes(fixture.libraryRoot)]),
          );
        const before = yield* trees();

        const read = yield* run(
          readScientSourceTextForInvocation({ sourceId: record.sourceId }),
          fixture,
          { write: false },
        );
        expect(read).toMatchObject({ outcome: "read" });
        expect(
          read.outcome === "read" &&
            read.pages.some((page) => page.text.includes("Read only library text")),
        ).toBe(true);

        const found = yield* run(
          searchScientSourcesForInvocation({ query: "Read only library text" }),
          fixture,
          { write: false },
        );
        expect(found.hits).toEqual([]);
        expect(found.status.pending).toBe(1);

        const checked = yield* run(
          checkScientSourceQuotesForInvocation({
            quotes: [{ quote: "Read only library text", sourceId: record.sourceId }],
          }),
          fixture,
          { write: false },
        );
        expect(["exact", "normalized"]).toContain(checked.results[0]!.outcome);

        expect(yield* trees()).toEqual(before);

        const broadlyGranted = yield* run(
          readScientSourceTextForInvocation({ sourceId: record.sourceId }),
          fixture,
        );
        expect(broadlyGranted).toMatchObject({ outcome: "read" });
        expect(
          yield* run(
            searchScientSourcesForInvocation({ query: "Read only library text" }),
            fixture,
          ),
        ).toEqual(found);
        expect(
          yield* run(
            checkScientSourceQuotesForInvocation({
              quotes: [{ quote: "Read only library text", sourceId: record.sourceId }],
            }),
            fixture,
          ),
        ).toEqual(checked);
        expect(yield* trees()).toEqual(before);

        yield* Effect.promise(() => indexSourceFullText(fixture.library));
        expect(yield* trees()).not.toEqual(before);
        expect(
          (yield* run(
            searchScientSourcesForInvocation({ query: "Read only library text" }),
            fixture,
          )).hits.map((hit) => hit.sourceId),
        ).toEqual([record.sourceId]);
      }),
  );

  it.effect("a merge that stops at a missing source still reports the merges that landed", () =>
    Effect.gen(function* () {
      const fixture = yield* Effect.promise(setup);
      const pinned = yield* addSource(fixture, "Pinned sepsis trial", "10.1000/pinned-merge");
      const twin = yield* Effect.promise(() =>
        libraryRecord(fixture, "twin-merge", { title: "Pinned sepsis trial" }),
      );
      const missing = "library-source-missing";

      const merged = yield* run(
        organizeLibrarySourcesForInvocation({
          change: { action: "merge", sourceIds: [pinned.sourceId!, twin.sourceId, missing] },
        }),
        fixture,
      );
      expect(merged.outcome).toBe("merged");
      const merges = merged.outcome === "merged" ? (merged.merges ?? []) : [];
      expect(merges).toHaveLength(1);
      expect(merged.outcome === "merged" ? merged.notMerged : undefined).toEqual([missing]);

      const undone = yield* run(
        organizeLibrarySourcesForInvocation({
          change: { action: "undo-merge", mergeId: merges[0]!.mergeId },
        }),
        fixture,
      );
      expect(undone).toMatchObject({ outcome: "undone" });

      // Negative control: with nothing landed yet, a missing source is a plain not-found.
      const control = yield* run(
        organizeLibrarySourcesForInvocation({
          change: { action: "merge", sourceIds: [pinned.sourceId!, missing] },
        }),
        fixture,
      );
      expect(control).toMatchObject({ outcome: "not-found" });
      expect(control).not.toHaveProperty("notMerged");
    }),
  );

  it.effect("the Trash an agent lists holds what was removed, not a copy a merge took away", () =>
    Effect.gen(function* () {
      const fixture = yield* Effect.promise(setup);
      const kept = yield* addSource(fixture, "Merged sepsis trial", "10.1000/trash-merge");
      const twin = yield* Effect.promise(() =>
        libraryRecord(fixture, "twin-trash", { title: "Merged sepsis trial" }),
      );
      const other = yield* Effect.promise(() =>
        libraryRecord(fixture, "other-trash", { title: "Another paper" }),
      );
      const merged = yield* run(
        organizeLibrarySourcesForInvocation({
          change: { action: "merge", sourceIds: [kept.sourceId!, twin.sourceId] },
        }),
        fixture,
      );
      expect(merged.outcome).toBe("merged");
      yield* run(
        removeScientSourceForInvocation({
          sourceId: other.sourceId,
          expectedRevision: other.revision,
        }),
        fixture,
      );

      const listed = yield* run(listScientSourcesForInvocation({ inTrash: true }), fixture);
      expect(listed.records.map((record) => record.sourceId)).toEqual([other.sourceId]);
      expect(listed.total).toBe(1);
    }),
  );

  it.effect("an agent finds a past bulk edit in the recent changes and undoes it", () =>
    Effect.gen(function* () {
      const fixture = yield* Effect.promise(setup);
      const first = yield* addSource(fixture, "Tagged trial one", "10.1000/recent-one");
      const second = yield* addSource(fixture, "Tagged trial two", "10.1000/recent-two");
      yield* run(
        bulkUpdateScientSourcesForInvocation({
          change: { sourceIds: [first.sourceId!, second.sourceId!], addTags: ["RCT"] },
        }),
        fixture,
      );

      const listed = yield* run(listScientSourcesForInvocation({ recentChanges: true }), fixture);
      const edit = listed.recentChanges?.find((change) => change.kind === "bulk-edit");
      if (edit?.kind !== "bulk-edit") throw new Error("Expected the bulk edit to be listed.");
      expect(edit).toMatchObject({
        by: "agent",
        tagsAdded: ["RCT"],
        sourceCount: 2,
        undone: false,
      });

      for (const part of edit.parts.toReversed()) {
        yield* run(
          bulkUpdateScientSourcesForInvocation({ change: { undoBatchId: part.batchId } }),
          fixture,
        );
      }
      const after = yield* run(listScientSourcesForInvocation({ recentChanges: true }), fixture);
      expect(after.recentChanges?.find((change) => change.id === edit.id)).toMatchObject({
        undone: true,
        left: 0,
      });
    }),
  );

  it.effect("an agent undoes only the unfinished parts of an edit a person sent in parts", () =>
    Effect.gen(function* () {
      const fixture = yield* Effect.promise(setup);
      const first = yield* addSource(fixture, "Parted trial one", "10.1000/parted-one");
      const second = yield* addSource(fixture, "Parted trial two", "10.1000/parted-two");
      const part = (sourceId: string, partNumber: number) =>
        Effect.promise(() =>
          bulkUpdateScientSources({
            root: fixture.library,
            change: { sourceIds: [sourceId], addTags: ["Cohort"] },
            actor: "user",
            partOf: "edit-in-parts",
            partNumber,
          }),
        );
      yield* part(first.sourceId!, 1);
      const last = yield* part(second.sourceId!, 2);
      const lastBatchId = last.undo?.batchId;
      if (!lastBatchId) throw new Error("Expected a batch to undo.");
      // The person undid the second part and stopped there.
      yield* Effect.promise(() =>
        bulkUpdateScientSources({
          root: fixture.library,
          change: { undoBatchId: lastBatchId },
          actor: "user",
        }),
      );

      const listed = yield* run(listScientSourcesForInvocation({ recentChanges: true }), fixture);
      const edit = listed.recentChanges?.find((change) => change.kind === "bulk-edit");
      if (edit?.kind !== "bulk-edit") throw new Error("Expected the bulk edit to be listed.");
      expect(edit).toMatchObject({ by: "user", undone: false });
      expect(edit.parts.map((entry) => entry.undone)).toEqual([false, true]);

      for (const entry of edit.parts.toReversed().filter((entry) => !entry.undone)) {
        yield* run(
          bulkUpdateScientSourcesForInvocation({ change: { undoBatchId: entry.batchId } }),
          fixture,
        );
      }
      const after = yield* run(listScientSourcesForInvocation({ recentChanges: true }), fixture);
      expect(after.recentChanges?.find((change) => change.id === edit.id)).toMatchObject({
        undone: true,
        left: 0,
      });
    }),
  );

  it.effect("screens an unpinned library record, then reads it from the review's snapshot", () =>
    Effect.gen(function* () {
      const fixture = yield* Effect.promise(setup);
      const record = yield* Effect.promise(() =>
        libraryRecord(fixture, "screened", { abstract: "Septic shock outcomes." }),
      );
      const review = yield* run(
        updateSystematicReviewForInvocation({
          change: { action: "create-review", title: "Sepsis review" },
        }),
        fixture,
      );
      const reviewId = review.reviewId!;
      yield* run(
        updateSystematicReviewForInvocation({
          change: {
            action: "log-search",
            reviewId,
            database: "PubMed",
            query: "sepsis",
            searchedOn: "2026-11-11",
            sourceIds: [record.sourceId],
          },
        }),
        fixture,
      );
      yield* run(
        updateSystematicReviewForInvocation({
          change: {
            action: "screen",
            reviewId,
            stage: "title-abstract",
            decisions: [{ sourceId: record.sourceId, decision: "include" }],
          },
        }),
        fixture,
      );
      expect(yield* Effect.promise(() => readScientProjectPins(fixture.root))).toEqual([]);
      const read = () =>
        run(readSystematicReviewsForInvocation({ reviewId, stage: "full-text" }), fixture);

      const fromLibrary = yield* read();
      expect(fromLibrary.review?.prisma).toMatchObject({ screened: 1 });
      expect(fromLibrary.review?.pending).toEqual([
        expect.objectContaining({ sourceId: record.sourceId, abstract: "Septic shock outcomes." }),
      ]);
      expect(fromLibrary.review?.pending[0]).not.toHaveProperty("label");

      yield* Effect.promise(() => NodeFSP.rm(fixture.libraryRoot, { recursive: true }));
      const fromSnapshot = yield* read();
      expect(fromSnapshot.review?.prisma).toMatchObject({ screened: 1 });
      expect(fromSnapshot.review?.pending).toEqual([
        expect.objectContaining({
          sourceId: record.sourceId,
          title: record.title,
          abstract: "Septic shock outcomes.",
          label: "From this review's snapshot",
        }),
      ]);
    }),
  );

  it.effect("an agent puts the sealed copy from before the move back into the project", () =>
    Effect.gen(function* () {
      const fixture = yield* Effect.promise(setup);
      yield* Effect.promise(() =>
        importScientSource({
          root: fixture.root,
          operationId: NodeCrypto.randomUUID(),
          candidate: candidate("v1"),
        }),
      );
      yield* run(syncScientBibliographyForInvocation({}), fixture);
      const records = NodePath.join(fixture.root, ".scient/sources/records");
      expect(yield* Effect.promise(() => exists(records))).toBe(false);
      expect(
        yield* run(
          organizeLibrarySourcesForInvocation({ change: { action: "restore-pre-move" } }),
          fixture,
        ),
      ).toEqual({ outcome: "restored", restoredSources: 1, restoredPdfs: 0 });
      expect(yield* Effect.promise(() => NodeFSP.readdir(records))).toHaveLength(1);
    }),
  );

  it.effect("an agent saves this project's package and imports it into another project", () =>
    Effect.gen(function* () {
      const fixture = yield* Effect.promise(setup);
      const added = yield* addSource(fixture, "Packaged trial", "10.1000/packaged");
      yield* run(
        organizeLibrarySourcesForInvocation({
          change: { action: "pin", sourceId: added.sourceId!, note: "Why we cite it." },
        }),
        fixture,
      );
      const exported = yield* run(
        organizeLibrarySourcesForInvocation({
          change: { action: "export-package", relativePath: "handoff" },
        }),
        fixture,
      );
      expect(exported).toMatchObject({
        outcome: "exported",
        packagePath: "handoff",
        packageReport: { sources: 1, pins: 1, unavailable: 0 },
      });

      const other = yield* Effect.promise(async () => {
        const root = NodePath.join(fixture.base, "other");
        await NodeFSP.mkdir(root);
        await initializeScientProject({ root });
        await NodeFSP.cp(NodePath.join(fixture.root, "handoff"), NodePath.join(root, "handoff"), {
          recursive: true,
        });
        return { ...fixture, root, stateDir: NodePath.join(fixture.base, "other-state") };
      });
      const imported = yield* run(
        organizeLibrarySourcesForInvocation({
          change: { action: "import-package", relativePath: "handoff" },
        }),
        other,
      );
      expect(imported).toMatchObject({
        outcome: "imported",
        packageReport: { sources: 1, pins: 1, failed: [] },
      });
      expect(yield* Effect.promise(() => readScientProjectPins(other.root))).toMatchObject([
        { note: "Why we cite it." },
      ]);
      const history = yield* run(
        organizeLibrarySourcesForInvocation({ change: { action: "list-package-imports" } }),
        other,
      );
      expect(history).toMatchObject({
        outcome: "listed",
        packageImports: [{ canUndo: true, added: { sources: 1, pins: 1 } }],
      });
      expect(
        yield* run(
          organizeLibrarySourcesForInvocation({
            change: {
              action: "undo-import",
              importId:
                "packageReport" in imported &&
                imported.packageReport &&
                "importId" in imported.packageReport
                  ? (imported.packageReport.importId ?? "")
                  : "",
            },
          }),
          other,
        ),
      ).toMatchObject({
        outcome: "undone",
        packageReport: { kept: [], retainedSources: 1, retainedSourceIds: [expect.any(String)] },
      });
      expect(yield* Effect.promise(() => readScientProjectPins(other.root))).toEqual([]);

      // The first outside path works with the same environment authority as a person.
      const refused = (change: { relativePath?: string; inFolder?: string }) =>
        run(
          organizeLibrarySourcesForInvocation({ change: { action: "export-package", ...change } }),
          fixture,
        ).pipe(Effect.flip);
      const elsewhere = NodePath.join(fixture.base, "elsewhere");
      yield* Effect.promise(() => NodeFSP.mkdir(elsewhere));
      expect(
        yield* run(
          organizeLibrarySourcesForInvocation({
            change: {
              action: "export-package",
              relativePath: "../elsewhere/handoff",
            },
          }),
          fixture,
        ),
      ).toMatchObject({ outcome: "exported", packageReport: { insideProject: false } });
      yield* refused({ relativePath: "../elsewhere/handoff" });
      yield* Effect.promise(() =>
        NodeFSP.symlink(elsewhere, NodePath.join(fixture.root, "linked")),
      );
      yield* refused({ relativePath: "linked/handoff" });
      yield* refused({ relativePath: ".scient/handoff" });
      yield* refused({ inFolder: "relative-folder" });
      yield* Effect.promise(() =>
        NodeFSP.symlink(
          NodePath.join(fixture.root, ".scient"),
          NodePath.join(fixture.root, "internal-link"),
        ),
      );
      yield* refused({ relativePath: "internal-link/handoff" });
      expect(yield* Effect.promise(() => NodeFSP.readdir(elsewhere))).toEqual(["handoff"]);

      // Outside packages are readable; payload links still cannot escape the package.
      const importing = (relativePath: string) =>
        run(
          organizeLibrarySourcesForInvocation({
            change: { action: "import-package", relativePath },
          }),
          fixture,
        );
      const away = NodePath.join(fixture.base, "away");
      yield* Effect.promise(() =>
        NodeFSP.cp(NodePath.join(fixture.root, "handoff"), NodePath.join(away, "handoff"), {
          recursive: true,
        }),
      );
      expect(yield* importing(NodePath.join(away, "handoff"))).toMatchObject({
        outcome: "imported",
      });
      expect(yield* importing("../away/handoff")).toMatchObject({ outcome: "imported" });
      yield* Effect.promise(() => NodeFSP.symlink(away, NodePath.join(fixture.root, "away-link")));
      expect(yield* importing("away-link/handoff")).toMatchObject({ outcome: "imported" });
      yield* importing(".scient/handoff").pipe(Effect.flip);
      yield* Effect.promise(async () => {
        const pins = NodePath.join(fixture.root, "handoff", "project", "pins.json");
        await NodeFSP.rm(pins);
        await NodeFSP.symlink(NodePath.join(away, "handoff", "project", "pins.json"), pins);
      });
      expect(yield* importing("handoff")).toMatchObject({
        outcome: "package-changed",
        packageReport: { changedFiles: ["project/pins.json"] },
      });

      // Both callers use server paths, including an absolute parent folder.
      const store = yield* resolveScientLibraryStoreAt(fixture.root, "write").pipe(
        Effect.provideService(ServerConfig, {
          stateDir: fixture.stateDir,
        } as ServerConfig["Service"]),
        Effect.provideService(ScientSourcesBackend, "library"),
      );
      if (!store) throw new Error("Expected the library backend.");
      yield* Effect.promise(() => exportLibraryProjectPackage(store, { inFolder: fixture.base }));
      const outside = yield* run(
        organizeLibrarySourcesForInvocation({
          change: { action: "export-package", inFolder: fixture.base },
        }),
        fixture,
      );
      expect(outside).toMatchObject({ packageReport: { insideProject: false } });
      expect(NodePath.dirname("packagePath" in outside ? outside.packagePath! : "")).toBe(
        fixture.base,
      );
      expect(yield* importing("packagePath" in outside ? outside.packagePath! : "")).toMatchObject({
        outcome: "imported",
      });
    }),
  );

  it.effect("the list carries the move's summary until an agent dismisses it", () =>
    Effect.gen(function* () {
      const fixture = yield* Effect.promise(setup);
      yield* Effect.promise(async () => {
        await importScientSource({
          root: fixture.root,
          operationId: NodeCrypto.randomUUID(),
          candidate: candidate("v1"),
        });
        const bulk = NodePath.join(fixture.root, ".scient/sources/bulk-edits");
        await NodeFSP.mkdir(bulk, { recursive: true });
        await NodeFSP.writeFile(NodePath.join(bulk, "batch_1.json"), "{}\n");
      });
      const moveOf = (result: object) => ("move" in result ? result.move : undefined);
      const readOnly = yield* run(listScientSourcesForInvocation({}), fixture, { write: false });
      expect(moveOf(readOnly)).toMatchObject({ state: "waiting" });

      yield* run(syncScientBibliographyForInvocation({}), fixture);
      const moved = yield* run(listScientSourcesForInvocation({}), fixture);
      expect(moveOf(moved)).toMatchObject({ state: "done" });
      expect(
        yield* run(
          organizeLibrarySourcesForInvocation({ change: { action: "dismiss-move-summary" } }),
          fixture,
        ),
      ).toEqual({ outcome: "dismissed" });
      expect(yield* run(listScientSourcesForInvocation({}), fixture)).not.toHaveProperty("move");

      const moveBack = () =>
        run(organizeLibrarySourcesForInvocation({ change: { action: "move-back" } }), fixture);
      expect(yield* moveBack()).toMatchObject({ outcome: "moved-back" });
      expect(yield* moveBack()).toEqual({ outcome: "not-moved" });
    }),
  );

  it.effect("a review's other version: listed with what differs, then kept, used or combined", () =>
    Effect.gen(function* () {
      const fixture = yield* Effect.promise(setup);
      const [first, second] = yield* Effect.promise(() =>
        Promise.all([libraryRecord(fixture, "first"), libraryRecord(fixture, "second")]),
      );
      const change = (
        action: Parameters<typeof updateSystematicReviewForInvocation>[0]["change"],
      ) => run(updateSystematicReviewForInvocation({ change: action }), fixture);
      const reviewId = (yield* change({ action: "create-review", title: "Sepsis review" }))
        .reviewId!;
      yield* change({
        action: "log-search",
        reviewId,
        database: "PubMed",
        query: "sepsis",
        searchedOn: "2026-11-11",
        sourceIds: [first.sourceId, second.sourceId],
      });
      yield* change({
        action: "screen",
        reviewId,
        stage: "title-abstract",
        decisions: [{ sourceId: first.sourceId, decision: "include" }],
      });
      const reviews = NodePath.join(fixture.root, ".scient/library/reviews");
      const reviewPath = NodePath.join(reviews, `${reviewId}.json`);
      // What a join writes for a copy of this project that decided otherwise.
      const plant = (edit: (review: Record<string, unknown>) => Record<string, unknown>) =>
        Effect.promise(async () => {
          const review = JSON.parse(await NodeFSP.readFile(reviewPath, "utf8"));
          const bytes = `${JSON.stringify(edit(review), null, 2)}\n`;
          const conflictId = NodeCrypto.createHash("sha256")
            .update(bytes)
            .digest("hex")
            .slice(0, 12);
          const folder = NodePath.join(fixture.root, ".scient/library/conflicts/reviews", reviewId);
          await NodeFSP.mkdir(folder, { recursive: true });
          await NodeFSP.writeFile(NodePath.join(folder, `${conflictId}.json`), bytes);
          await NodeFSP.copyFile(
            NodePath.join(reviews, `${reviewId}.works.json`),
            NodePath.join(folder, `${conflictId}.works.json`),
          );
          return conflictId;
        });
      const excludedElsewhere = (review: Record<string, unknown>) => ({
        ...review,
        updatedAt: "2026-11-11T12:00:00.000Z",
        screening: [
          ...(review["screening"] as unknown[]),
          {
            sourceId: first.sourceId,
            stage: "title-abstract",
            decision: "exclude",
            decidedAt: "2026-11-11T12:00:00.000Z",
            decidedBy: "user",
          },
        ],
      });
      const store = yield* run(resolveScientSourcesStore("write"), fixture);
      if (store.kind !== "library") throw new Error("Expected the library backend.");

      const combined = yield* plant(excludedElsewhere);
      expect(
        (yield* Effect.promise(() => libraryReview(store, { reviewId }))).conflictVersions,
      ).toBe(1);
      expect(
        yield* Effect.promise(() => libraryReviewConflicts(store, { reviewId })),
      ).toMatchObject({
        current: { conflictId: null, decisions: 1 },
        versions: [{ conflictId: combined, decisions: 1, updatedAt: "2026-11-11T12:00:00.000Z" }],
        combineReport: null,
      });
      const read = () => run(readSystematicReviewsForInvocation({ reviewId }), fixture);
      expect((yield* read()).review?.conflicts).toEqual([
        expect.objectContaining({ conflictId: combined }),
      ]);
      const differencesOf = (conflictId: string) =>
        run(
          readSystematicReviewsForInvocation({ reviewId, differencesOf: { conflictId } }),
          fixture,
        );
      expect(yield* differencesOf(combined)).toMatchObject({
        differences: {
          decisions: { differing: 1, onlyHere: 0, onlyOther: 0 },
          rows: [
            {
              kind: "decision",
              sourceId: first.sourceId,
              title: first.title,
              here: { decision: "include", decidedBy: "agent" },
              other: { decision: "exclude", decidedBy: "user" },
            },
          ],
          nextOffset: null,
        },
      });
      const resolved = yield* run(
        updateLibrarySystematicReviewForInvocation({
          change: { action: "resolve-conflict", reviewId, conflictId: combined, pick: "combine" },
        }),
        fixture,
      );
      expect(resolved).toMatchObject({
        outcome: "resolved",
        combineReport: { reopened: [{ sourceId: first.sourceId, stage: "title-abstract" }] },
      });
      expect(yield* differencesOf(combined).pipe(Effect.flip)).toMatchObject({ code: "not-found" });
      const afterCombine = (yield* read()).review;
      expect(afterCombine?.conflicts).toBeUndefined();
      expect(afterCombine?.combineReport?.reopened).toHaveLength(1);
      expect(
        yield* run(
          updateLibrarySystematicReviewForInvocation({
            change: { action: "dismiss-combine-report", reviewId },
          }),
          fixture,
        ),
      ).toMatchObject({ outcome: "dismissed" });
      expect((yield* read()).review?.combineReport).toBeUndefined();

      const inForce = yield* Effect.promise(() => NodeFSP.readFile(reviewPath, "utf8"));
      const kept = yield* plant(excludedElsewhere);
      expect(
        yield* Effect.promise(() =>
          changeLibraryReviewConflict(store, {
            reviewId,
            change: { action: "resolve", conflictId: kept, pick: "keep" },
          }),
        ),
      ).toEqual({ outcome: "resolved" });
      expect(yield* Effect.promise(() => NodeFSP.readFile(reviewPath, "utf8"))).toBe(inForce);

      const other = yield* plant((review) => ({ ...review, title: "Sepsis review, other copy" }));
      yield* Effect.promise(() =>
        changeLibraryReviewConflict(store, {
          reviewId,
          change: { action: "resolve", conflictId: other, pick: "use-other" },
        }),
      );
      expect((yield* read()).review?.title).toBe("Sepsis review, other copy");
      expect(
        (yield* Effect.promise(() => libraryReviewConflicts(store, { reviewId }))).versions,
      ).toEqual([]);
    }),
  );

  it.effect("an agent marks sources read and starred, and lists by either", () =>
    Effect.gen(function* () {
      const fixture = yield* Effect.promise(setup);
      const first = yield* addSource(fixture, "Read this first", "10.1000/first");
      const second = yield* addSource(fixture, "Read this later", "10.1000/second");
      const sourceId = first.sourceId!;

      const marked = yield* run(
        updateLibrarySourceForInvocation({ sourceId, expectedRevision: 9, readingStatus: "read" }),
        fixture,
      );
      expect(marked).toEqual({
        outcome: "updated",
        sourceId,
        revision: 1,
        readingStatus: "read",
        starred: false,
      });
      yield* run(
        updateLibrarySourceForInvocation({
          sourceId: second.sourceId!,
          expectedRevision: 1,
          starred: true,
        }),
        fixture,
      );

      const ids = (input: Parameters<typeof listScientSourcesForInvocation>[0]) =>
        run(listScientSourcesForInvocation(input), fixture).pipe(
          Effect.map((listed) => listed.records.map((record) => record.sourceId)),
        );
      expect(yield* ids({ readingStatus: "read" })).toEqual([sourceId]);
      expect(yield* ids({ readingStatus: "unread", starred: true })).toEqual([second.sourceId]);
      expect(
        (yield* run(listScientSourcesForInvocation({ query: "first" }), fixture)).records,
      ).toMatchObject([{ sourceId, readingStatus: "read", starred: false }]);
      expect(yield* run(getScientSourceForInvocation({ sourceId }), fixture)).toMatchObject({
        revision: 1,
        readingStatus: "read",
        starred: false,
      });
      // A refused metadata edit leaves the reading state alone.
      const record = (yield* Effect.promise(() =>
        readScientSourceRecord(fixture.library, second.sourceId!),
      ))!;
      const refused = yield* run(
        updateLibrarySourceForInvocation({
          sourceId: second.sourceId!,
          expectedRevision: record.revision + 1,
          metadata: { ...editableMetadataFromRecord(record), title: "Edited too late" },
          readingStatus: "read",
        }),
        fixture,
      );
      expect(refused.outcome).toBe("stale");
      expect(yield* ids({ readingStatus: "read" })).toEqual([sourceId]);
      const empty = yield* Effect.flip(
        run(updateLibrarySourceForInvocation({ sourceId, expectedRevision: 1 }), fixture),
      );
      expect(empty.message).toBe("Give metadata, readingStatus or starred.");
    }),
  );

  it("reads an agent's ~ folder from the home folder and leaves other folders alone", () => {
    const home = NodePath.join(NodePath.sep, "home", "ada");
    expect(libraryCopyFolder("~", home)).toBe(home);
    expect(libraryCopyFolder("~/Backups", home)).toBe(NodePath.join(home, "Backups"));
    expect(libraryCopyFolder("/srv/~/Backups", home)).toBe("/srv/~/Backups");
    expect(libraryCopyFolder("~ada/Backups", home)).toBe("~ada/Backups");
  });

  it.effect(
    "an agent's backup is restored the panel's way, and an older restore ID cancels nothing",
    () =>
      Effect.gen(function* () {
        const fixture = yield* Effect.promise(setup);
        const kept = yield* Effect.promise(() => libraryRecord(fixture, "kept"));
        const destination = NodePath.join(fixture.base, "backups");
        yield* Effect.promise(() => NodeFSP.mkdir(destination));
        // The runners' own record, which the list tool's libraryCopies reads.
        const copies = () => readLibraryCopies(fixture.libraryRoot);

        const started = yield* run(
          organizeLibrarySourcesForInvocation({
            change: { action: "back-up-library", inFolder: destination },
          }),
          fixture,
        );
        // The run ends later, so the answer says where to watch it.
        expect(started).toMatchObject({
          outcome: "backup-started",
          message: expect.stringContaining("libraryCopies"),
        });
        const backup = yield* Effect.promise(() =>
          vi.waitFor(async () => {
            const { backup } = await copies();
            if (backup.state !== "done") throw new Error(`The backup is ${backup.state}.`);
            return backup.path;
          }),
        );
        expect(
          (yield* run(listScientSourcesForInvocation({ libraryCopies: true }), fixture))
            .libraryCopies?.backup,
        ).toMatchObject({ state: "done", path: backup, sources: 1 });
        yield* Effect.promise(() => libraryRecord(fixture, "added-later"));

        const requested = yield* run(
          organizeLibrarySourcesForInvocation({
            change: { action: "restore-library", fromFolder: backup },
          }),
          fixture,
        );
        // Nothing is swapped now; the agent is told so, to tell the user.
        expect(requested).toMatchObject({
          outcome: "restore-requested",
          message: expect.stringContaining("next starts"),
        });
        const ready = () =>
          vi.waitFor(async () => {
            const { restore } = await copies();
            if (restore.state !== "ready") throw new Error(`The restore is ${restore.state}.`);
            return restore.restoreId!;
          });
        const older = yield* Effect.promise(ready);
        // The copy's own Recent changes credits the agent, not the person.
        const staged = yield* Effect.promise(async () =>
          JSON.parse(
            await NodeFSP.readFile(
              `${await NodeFSP.realpath(fixture.libraryRoot)}.restoring-${older}/restores.json`,
              "utf8",
            ),
          ),
        );
        expect(staged.restores.at(-1)).toMatchObject({ restoreId: older, by: "agent" });
        // The panel asks again; the agent's cancel names the restore it saw, which is gone.
        yield* Effect.promise(() =>
          changeLibraryRestore(fixture.libraryRoot, { action: "prepare", fromFolder: backup }),
        );
        // While that copy is being made, another request is not taken as asked.
        expect(
          (yield* run(
            organizeLibrarySourcesForInvocation({
              change: { action: "restore-library", fromFolder: backup },
            }),
            fixture,
          )).outcome,
        ).toBe("restore-preparing");
        const newer = yield* Effect.promise(() =>
          vi.waitFor(async () => {
            const restoreId = await ready();
            if (restoreId === older) throw new Error("The first restore still waits.");
            return restoreId;
          }),
        );
        const cancelled = yield* run(
          organizeLibrarySourcesForInvocation({
            change: { action: "cancel-restore", restoreId: older },
          }),
          fixture,
        );
        expect(cancelled).toMatchObject({
          outcome: "another-restore",
          libraryCopies: { restore: { state: "ready", restoreId: newer } },
        });

        yield* finishLibraryRestoreAtStart(fixture.stateDir).pipe(
          Effect.provideService(ScientSourcesBackend, "library"),
        );
        expect(
          (yield* Effect.promise(() => listScientSourceRecords(fixture.library))).map(
            (record) => record.sourceId,
          ),
        ).toEqual([kept.sourceId]);
      }),
  );

  it.effect("tells an agent its put back was refused, not that it was requested", () =>
    Effect.gen(function* () {
      const fixture = yield* Effect.promise(setup);
      const refused = yield* run(
        organizeLibrarySourcesForInvocation({
          change: { action: "put-back-library", folder: NodePath.join(fixture.base, "nothing") },
        }),
        fixture,
      );
      expect(refused).toMatchObject({
        outcome: "restore-failed",
        libraryCopies: { restore: { state: "failed" } },
      });
    }),
  );
});
