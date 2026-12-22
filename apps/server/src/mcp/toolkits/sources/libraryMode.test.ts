// oxlint-disable effecttsgo/node-builtin-import -- Tests exercise real project and library folders.
import * as NodeCrypto from "node:crypto";
import * as NodeFSP from "node:fs/promises";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

import { initializeScientProject } from "@scientfactory/project-init";
import { type ScientSourceCandidate } from "@scientfactory/scient-sources";
import {
  ensureScientLibrary,
  scientLibraryLocation,
  scientLibraryRootFor,
} from "@scientfactory/scient-sources/library-root";
import {
  pinScientLibrarySource,
  readScientProjectPins,
  refreshScientProjectPinSnapshots,
  setScientProjectPinNote,
} from "@scientfactory/scient-sources/project-pins";
import { readScientSourcesOrganization } from "@scientfactory/scient-sources/collections";
import {
  attachScientSourcePdf,
  createSourceImportOperation,
  importScientSource,
  listScientSourceRecords,
  readScientSourceRecord,
} from "@scientfactory/scient-sources/store";
import { writeScientSourceFullText } from "@scientfactory/scient-sources/full-text-store";
import { EnvironmentId, ProjectId, ProviderInstanceId, ThreadId } from "@t3tools/contracts";
import { afterEach, describe, expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import { vi } from "vite-plus/test";
import { ScientSourceAgentDetail } from "./tools.ts";

import { ServerConfig } from "../../../config.ts";
import { ProjectService } from "../../../project/ProjectService.ts";
import { exportLibraryProjectPackage } from "../../../scient/sources/LibraryProjectPackage.ts";
import * as AgentInvocationContext from "../../../scient/operations/AgentInvocationContext.ts";
import { WorkspaceBindingResolver } from "../../../scient/projectScope/WorkspaceBindingResolver.ts";
import {
  workspaceResolverForTest,
  workspaceScopeForTest,
} from "../../../scient/projectScope/WorkspaceBindingTestUtils.ts";
import { ReferenceIdentifierLookup } from "../../../scient/references/ReferenceCheck.ts";
import {
  SourceIdentifierLookup,
  verifiableSourceIdentifier,
} from "../../../scient/sources/SourceIdentifierResolver.ts";
import {
  resolveScientLibraryStoreAt,
  ScientSourcesBackend,
  type ScientSourcesBackendKind,
} from "../../../scient/sources/SourcesBackend.ts";
import {
  addScientSourceForInvocation,
  exportScientSourcesForInvocation,
  getScientSourceForInvocation,
  libraryCopyFolder,
  citeScientSourcesForInvocation,
  readScientSourceTextForInvocation,
  searchScientSourcesForInvocation,
  checkScientSourceQuotesForInvocation,
  listScientSourcesForInvocation,
  organizeLibrarySourcesForInvocation,
  sayingProject,
  updateScientSourceForInvocation,
  syncScientBibliographyForInvocation,
} from "./handlers.ts";
import { ScientSourcesProjectRegistry } from "./outside.ts";
import { importZoteroForInvocation } from "./zoteroHandlers.ts";
import { textPdf } from "../../../scient/annotations/annotationTestUtils.ts";
import {
  extractSourcePdfFullText,
  indexSourceFullText,
} from "../../../scient/sources/SourceFullText.ts";
import { libraryImportPinInstance } from "../../../scient/sources/LibraryImportPins.ts";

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
  options: {
    readonly write?: boolean;
    readonly backend?: ScientSourcesBackendKind;
    /** Other registered projects, by ID. */
    readonly others?: Readonly<Record<string, { readonly title: string; readonly root: string }>>;
  } = {},
) => {
  const projectId = ProjectId.make("project-sources-library");
  const { root } = fixture;
  const registered = [
    { id: projectId, title: "Thread project", root },
    ...Object.entries(options.others ?? {}).map(([id, other]) => ({
      ...other,
      id: ProjectId.make(id),
    })),
  ].map((entry) => ({
    ...entry,
    workspaceRoot: entry.root,
    defaultModelSelection: null,
    scripts: [],
    createdAt: "2026-12-22T00:00:00.000Z",
    updatedAt: "2026-12-22T00:00:00.000Z",
    deletedAt: null,
  }));
  const base = workspaceResolverForTest(
    new Map(
      registered.map((entry) => [
        entry.root,
        { projectId: entry.id, scope: workspaceScopeForTest(`binding:${entry.root}`, entry.root) },
      ]),
    ),
  );
  const resolveWorkspaceRoot = (path: string) =>
    base.resolveWorkspaceRoot(path).pipe(
      Effect.map((resolved) => ({
        ...resolved,
        binding: {
          ...resolved.binding,
          environmentId,
          hostProjectId: registered.find((entry) => entry.root === path)!.id,
        },
      })),
    );
  const resolveThread = () => resolveWorkspaceRoot(root);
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
      resolveWorkspaceRoot,
      resolveThread,
      assertCurrentThreadScope: () =>
        resolveThread().pipe(Effect.map((resolved) => resolved.binding)),
    }),
    Effect.provideService(
      ScientSourcesProjectRegistry,
      ProjectService.of({
        listShells: () => Effect.succeed(registered),
        getById: (id: ProjectId) =>
          Effect.succeed(Option.fromNullishOr(registered.find((entry) => entry.id === id))),
      } as unknown as ProjectService["Service"]),
    ),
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
  it.effect("a thread reads and changes the project it names, and only that one", () =>
    Effect.gen(function* () {
      const fixture = yield* Effect.promise(setup);
      const other = NodePath.join(fixture.base, "other");
      const record = yield* Effect.promise(async () => {
        await NodeFSP.mkdir(other);
        await initializeScientProject({ root: other });
        return libraryRecord(fixture, "named", { citationKey: "named2026" });
      });
      const options = { others: { other: { title: "Other study", root: other } } };
      const projectId = "other";
      const pin = {
        action: "pin",
        sourceId: record.sourceId,
        note: "For the other study",
      } as const;

      expect(
        yield* run(
          organizeLibrarySourcesForInvocation({ projectId: "nobody", change: pin }),
          fixture,
          options,
        ).pipe(Effect.flip),
      ).toMatchObject({
        code: "project-required",
        message: expect.stringContaining("scient_project_list"),
      });
      // Naming a project adds no grant: a thread that may only read cannot write there either.
      expect(
        yield* run(organizeLibrarySourcesForInvocation({ projectId, change: pin }), fixture, {
          ...options,
          write: false,
        }).pipe(Effect.flip),
      ).toMatchObject({ message: expect.stringContaining("sources:write") });
      expect(yield* Effect.promise(() => readScientProjectPins(other))).toEqual([]);

      expect(
        yield* run(
          sayingProject(organizeLibrarySourcesForInvocation)({ projectId, change: pin }),
          fixture,
          options,
        ),
      ).toMatchObject({ outcome: "pinned", project: { projectId: "other", title: "Other study" } });
      expect(yield* Effect.promise(() => readScientProjectPins(fixture.root))).toEqual([]);
      expect(yield* Effect.promise(() => readScientProjectPins(other))).toMatchObject([
        { citationKey: "named2026", note: "For the other study", pinnedBy: "agent" },
      ]);
      expect(
        (yield* run(listScientSourcesForInvocation({ projectId }), fixture, {
          ...options,
          write: false,
        })).records,
      ).toMatchObject([{ sourceId: record.sourceId, pinned: true }]);

      // Export paths are the named project's, and taking the paper out leaves the thread's alone.
      yield* run(
        exportScientSourcesForInvocation({ projectId, relativePath: "out.bib", format: "bibtex" }),
        fixture,
        options,
      );
      expect(yield* Effect.promise(() => exists(NodePath.join(other, "out.bib")))).toBe(true);
      expect(yield* Effect.promise(() => exists(NodePath.join(fixture.root, "out.bib")))).toBe(
        false,
      );
      yield* run(
        organizeLibrarySourcesForInvocation({
          projectId,
          change: { action: "unpin", citationKey: "named2026" },
        }),
        fixture,
        options,
      );
      expect(yield* Effect.promise(() => readScientProjectPins(other))).toEqual([]);
    }),
  );

  it.effect(
    "a named project that keeps its own store takes the change, and My Library does not",
    () =>
      Effect.gen(function* () {
        const fixture = yield* Effect.promise(setup);
        const other = NodePath.join(fixture.base, "own-store");
        const own = yield* Effect.promise(async () => {
          await NodeFSP.mkdir(other);
          await initializeScientProject({ root: other });
          // The same work in both places, so an edit sent to the wrong one would succeed there.
          await libraryRecord(fixture, "twin", { title: "Before" });
          return importScientSource({
            root: other,
            operationId: NodeCrypto.randomUUID(),
            candidate: candidate("twin", { title: "Before" }),
          });
        });
        const options = { others: { other: { title: "Own store", root: other } } };
        const projectId = "other";
        // Moved into the Library and back, as a person can choose: its folder is the truth again.
        yield* run(
          organizeLibrarySourcesForInvocation({
            projectId,
            change: { action: "dismiss-move-summary" },
          }),
          fixture,
          options,
        );
        yield* run(
          organizeLibrarySourcesForInvocation({ projectId, change: { action: "move-back" } }),
          fixture,
          options,
        );
        const shared = yield* Effect.promise(() => listScientSourceRecords(fixture.library));
        const [record] = yield* Effect.promise(() => listScientSourceRecords(other));
        expect(record?.sourceId).toBe(own.record!.sourceId);

        expect(
          yield* run(
            organizeLibrarySourcesForInvocation({
              projectId,
              change: { action: "create-collection", name: "Here" },
            }),
            fixture,
            options,
          ),
        ).toMatchObject({ outcome: "created" });
        const { title: _title, ...rest } = record!;
        yield* run(
          updateScientSourceForInvocation({
            projectId,
            sourceId: record!.sourceId,
            expectedRevision: record!.revision,
            metadata: { ...rest, title: "After" } as never,
          }),
          fixture,
          options,
        );
        expect(
          (yield* Effect.promise(() => readScientSourcesOrganization(other))).collections.map(
            ({ name }) => name,
          ),
        ).toEqual(["Here"]);
        expect((yield* Effect.promise(() => listScientSourceRecords(other)))[0]?.title).toBe(
          "After",
        );
        expect(
          (yield* Effect.promise(() => readScientSourcesOrganization(fixture.library))).collections,
        ).toEqual([]);
        expect(yield* Effect.promise(() => listScientSourceRecords(fixture.library))).toEqual(
          shared,
        );
      }),
  );

  it.effect("a thread that may only read leaves no PDF text in a project it names", () =>
    Effect.gen(function* () {
      const fixture = yield* Effect.promise(setup);
      const other = NodePath.join(fixture.base, "own-pdf");
      const sourceId = yield* Effect.promise(async () => {
        await NodeFSP.mkdir(other);
        await initializeScientProject({ root: other });
        const pdfPath = NodePath.join(fixture.base, "read.pdf");
        await NodeFSP.writeFile(pdfPath, textPdf([["Sepsis outcomes in adults"]]));
        const imported = await importScientSource({
          root: other,
          operationId: NodeCrypto.randomUUID(),
          candidate: candidate("read", { pdfAvailable: true, pdfFileName: "read.pdf" }),
          pdfPath,
        });
        return imported.record!.sourceId;
      });
      const before = yield* Effect.promise(() => folderBytes(other));
      const checked = yield* run(
        checkScientSourceQuotesForInvocation({
          projectId: "other",
          quotes: [{ quote: "Sepsis outcomes in adults", sourceId }],
        }),
        fixture,
        { others: { other: { title: "Own PDF", root: other } }, write: false },
      );
      expect(checked.results).toMatchObject([{ outcome: "exact" }]);
      expect(yield* Effect.promise(() => folderBytes(other))).toEqual(before);
    }),
  );

  it.effect("an empty libraryId is refused, never taken for the project's own list", () =>
    Effect.gen(function* () {
      const fixture = yield* Effect.promise(setup);
      const record = yield* Effect.promise(() => libraryRecord(fixture, "empty-id"));
      expect(
        yield* run(
          organizeLibrarySourcesForInvocation({
            libraryId: "",
            change: { action: "pin", sourceId: record.sourceId },
          }),
          fixture,
        ).pipe(Effect.flip),
      ).toMatchObject({ code: "not-found" });
      expect(yield* Effect.promise(() => readScientProjectPins(fixture.root))).toEqual([]);
    }),
  );

  it.effect("a folder never set up as a project still reads My Library, and stays as it was", () =>
    Effect.gen(function* () {
      const fixture = yield* Effect.promise(setup);
      const root = NodePath.join(fixture.base, "plain");
      const record = yield* Effect.promise(async () => {
        await NodeFSP.mkdir(root);
        return libraryRecord(fixture, "plain", { title: "Sepsis outcomes", note: "Private note" });
      });
      const plain = { ...fixture, root };
      const read = { write: false };
      expect(yield* run(listScientSourcesForInvocation({}), plain, read)).toMatchObject({
        records: [],
        total: 0,
        libraryTotal: 1,
        warning: expect.stringContaining("not set up"),
      });
      expect(
        (yield* run(listScientSourcesForInvocation({ scope: "library" }), plain, read)).records,
      ).toMatchObject([{ sourceId: record.sourceId }]);
      expect(
        yield* run(
          getScientSourceForInvocation({ sourceId: record.sourceId, uses: true }),
          plain,
          read,
        ),
      ).toMatchObject({ title: "Sepsis outcomes", note: null });
      expect(
        (yield* run(searchScientSourcesForInvocation({ query: "sepsis" }), plain, read)).hits,
      ).toEqual([]);
      expect(yield* Effect.promise(() => folderBytes(root))).toEqual([]);
    }),
  );

  it.effect("a project that keeps its own store also reads My Library, and stays as it was", () =>
    Effect.gen(function* () {
      const fixture = yield* Effect.promise(setup);
      const root = NodePath.join(fixture.base, "own-store");
      const pdf = async (name: string, text: string) => {
        const path = NodePath.join(fixture.base, `${name}.pdf`);
        await NodeFSP.writeFile(path, textPdf([[text]]));
        return path;
      };
      const [mine, shared] = yield* Effect.promise(async () => {
        await NodeFSP.mkdir(root);
        await initializeScientProject({ root });
        const imported = await importScientSource({
          root,
          operationId: NodeCrypto.randomUUID(),
          candidate: candidate("own", { pdfAvailable: true, pdfFileName: "own.pdf" }),
          pdfPath: await pdf("own", "Sepsis outcomes in this project"),
        });
        const record = await libraryRecord(
          fixture,
          "shared",
          { note: "Private note" },
          await pdf("shared", "Sepsis outcomes in the shared library"),
        );
        // A read-only search indexes nothing, so both stores have their PDF text already.
        await indexSourceFullText(root);
        await indexSourceFullText(fixture.library);
        return [imported.record!.sourceId, record.sourceId] as const;
      });
      const before = yield* Effect.promise(() => folderBytes(root));
      const own = { ...fixture, root };
      const read = <A, E, R>(effect: Effect.Effect<A, E, R>) => run(effect, own, { write: false });
      const list = (input: Parameters<typeof listScientSourcesForInvocation>[0]) =>
        read(listScientSourcesForInvocation(input));

      expect(yield* list({})).toMatchObject({ records: [{ sourceId: mine }], libraryTotal: 1 });
      expect(yield* list({ query: "own" })).toMatchObject({ total: 1, libraryTotal: 0 });
      expect((yield* list({ scope: "library" })).records).toMatchObject([{ sourceId: shared }]);
      expect((yield* list({ scope: "project" })).records).toMatchObject([{ sourceId: mine }]);

      const found = (scope?: "project" | "library", includeSublibraries = false) =>
        read(
          searchScientSourcesForInvocation({
            query: "sepsis outcomes",
            includeSublibraries,
            ...(scope && { scope }),
          }),
        ).pipe(Effect.map(({ hits }) => hits.map((hit) => hit.sourceId)));
      expect(yield* found()).toEqual([mine, shared]);
      expect(yield* found("project")).toEqual([mine]);
      expect(yield* found(undefined, true)).toEqual([mine]);
      expect(yield* found("library")).toEqual([shared]);

      expect(yield* read(getScientSourceForInvocation({ sourceId: shared }))).toMatchObject({
        title: "Sepsis study shared",
        note: null,
      });
      const quotes = [
        { quote: "Sepsis outcomes in this project" },
        { quote: "Sepsis outcomes in the shared library" },
        { quote: "Sepsis outcomes in the shared library", sourceId: shared },
        { quote: "Words that no paper here has" },
      ];
      const outcomes = (scope?: "project") =>
        read(checkScientSourceQuotesForInvocation({ quotes, ...(scope && { scope }) })).pipe(
          Effect.map(({ results }) => results.map(({ outcome }) => outcome)),
        );
      expect(yield* outcomes()).toEqual(["exact", "exact", "exact", "not-found"]);
      expect(yield* outcomes("project")).toEqual([
        "exact",
        "not-found",
        "source-not-found",
        "not-found",
      ]);
      expect(yield* Effect.promise(() => folderBytes(root))).toEqual(before);
    }),
  );

  it.effect("a quote is judged over a project's own store and My Library together", () =>
    Effect.gen(function* () {
      const fixture = yield* Effect.promise(setup);
      const root = NodePath.join(fixture.base, "own-quotes");
      const quote = "Early antibiotics lowered mortality";
      const check = (sourceId?: string) =>
        run(
          checkScientSourceQuotesForInvocation({
            quotes: [{ quote, ...(sourceId && { sourceId }) }],
          }),
          { ...fixture, root },
          { write: false },
        ).pipe(Effect.map(({ results }) => results[0]));
      const add = async (store: Parameters<typeof importScientSource>[0]["root"], text: string) => {
        const name = NodeCrypto.randomUUID();
        const pdfPath = NodePath.join(fixture.base, `${name}.pdf`);
        await NodeFSP.writeFile(pdfPath, textPdf([[text]]));
        const imported = await importScientSource({
          root: store,
          operationId: NodeCrypto.randomUUID(),
          candidate: candidate(name, { pdfAvailable: true, pdfFileName: `${name}.pdf` }),
          allowPossibleMetadataMatch: true,
          pdfPath,
        });
        return imported.record!.sourceId;
      };
      yield* Effect.promise(async () => {
        await NodeFSP.mkdir(root);
        await initializeScientProject({ root });
        await ensureScientLibrary(fixture.libraryRoot);
        await add(fixture.library, "Nothing about this at all");
      });
      // No PDF in the project; one in My Library whose text is not read yet, and then is.
      expect(yield* check()).toMatchObject({ outcome: "not-indexed", pending: 1 });
      yield* Effect.promise(() => indexSourceFullText(fixture.library));
      expect(yield* check()).toMatchObject({ outcome: "not-found" });

      const mine = yield* Effect.promise(async () => {
        const id = await add(root, `${quote} in this trial.`);
        await indexSourceFullText(root);
        return id;
      });
      expect(yield* check()).toMatchObject({ outcome: "exact", sourceId: mine });
      const theirs = yield* Effect.promise(async () => {
        const id = await add(fixture.library, `${quote} in another trial.`);
        await indexSourceFullText(fixture.library);
        return id;
      });
      expect(yield* check()).toEqual({ outcome: "ambiguous", sourceIds: [mine, theirs] });
      expect(yield* check(mine)).toMatchObject({ outcome: "exact", sourceId: mine });
      expect(yield* check(theirs)).toMatchObject({ outcome: "exact", sourceId: theirs });
    }),
  );

  it.effect("a PDF only My Library's copy has is read after the project moved back", () =>
    Effect.gen(function* () {
      const fixture = yield* Effect.promise(setup);
      const { sourceId } = yield* Effect.promise(async () => {
        const imported = await importScientSource({
          root: fixture.root,
          operationId: NodeCrypto.randomUUID(),
          candidate: candidate("moved-back"),
        });
        return imported.record!;
      });
      // The first change moves the project's papers into My Library; then they are moved back.
      for (const change of [{ action: "pin", sourceId }, { action: "move-back" }] as const)
        yield* run(organizeLibrarySourcesForInvocation({ change }), fixture);
      const attachmentId = yield* Effect.promise(async () => {
        const pdfPath = NodePath.join(fixture.base, "later.pdf");
        await NodeFSP.writeFile(pdfPath, textPdf([["Added to the Library later"]]));
        const { revision } = (await readScientSourceRecord(fixture.library, sourceId))!;
        await attachScientSourcePdf({
          root: fixture.library,
          sourceId,
          expectedRevision: revision,
          pdfPath,
          fileName: "later.pdf",
        });
        await indexSourceFullText(fixture.library);
        return (await readScientSourceRecord(fixture.library, sourceId))!.attachments[0]!
          .attachmentId;
      });
      // The project's own copy keeps the ID and has no PDF.
      expect(
        (yield* Effect.promise(() => readScientSourceRecord(fixture.root, sourceId)))?.attachments,
      ).toEqual([]);
      const { hits } = yield* run(searchScientSourcesForInvocation({ query: "later" }), fixture);
      expect(hits).toMatchObject([{ sourceId, attachmentId }]);
      for (const input of [{ sourceId, attachmentId }, { sourceId }])
        expect(yield* run(readScientSourceTextForInvocation(input), fixture)).toMatchObject({
          outcome: "read",
          pages: [{ page: 1, text: expect.stringContaining("Added to the Library later") }],
        });

      // Both copies of the paper now have a PDF of their own that matches.
      yield* Effect.promise(async () => {
        const pdfPath = NodePath.join(fixture.base, "own-later.pdf");
        await NodeFSP.writeFile(pdfPath, textPdf([["Added to the project later"]]));
        const { revision } = (await readScientSourceRecord(fixture.root, sourceId))!;
        await attachScientSourcePdf({
          root: fixture.root,
          sourceId,
          expectedRevision: revision,
          pdfPath,
          fileName: "own-later.pdf",
        });
        await indexSourceFullText(fixture.root);
      });
      const both = yield* run(searchScientSourcesForInvocation({ query: "later" }), fixture);
      expect(both.hits.map((hit) => hit.sourceId)).toEqual([sourceId, sourceId]);
      expect(new Set(both.hits.map((hit) => hit.attachmentId)).size).toBe(2);
    }),
  );

  // Text is cached by PDF for every store, so each way of reading gets a PDF nothing has read yet.
  it.effect.each(
    (["failed", "empty", "partial"] as const).flatMap((reading) =>
      (["quote", "named quote", "text", "search"] as const).map((way) => [reading, way] as const),
    ),
  )("a %s reading in the project never hides My Library's text: %s", ([reading, way]) =>
    Effect.gen(function* () {
      const fixture = yield* Effect.promise(setup);
      const quote = `Readable words for one ${reading} ${way}`;
      const bytes = textPdf([["An opening page"], [quote]]);
      const sourceId = yield* Effect.promise(async () => {
        const pdfPath = NodePath.join(fixture.base, "same.pdf");
        await NodeFSP.writeFile(pdfPath, bytes);
        const imported = await importScientSource({
          root: fixture.root,
          operationId: NodeCrypto.randomUUID(),
          candidate: candidate("same", { pdfAvailable: true, pdfFileName: "same.pdf" }),
          pdfPath,
        });
        return imported.record!.sourceId;
      });
      for (const change of [{ action: "pin", sourceId }, { action: "move-back" }] as const)
        yield* run(organizeLibrarySourcesForInvocation({ change }), fixture);
      yield* Effect.promise(async () => {
        const text = await extractSourcePdfFullText({
          // pdf.js takes the bytes it is given.
          data: Uint8Array.from(bytes),
          sha256: NodeCrypto.createHash("sha256").update(bytes).digest("hex"),
          byteLength: bytes.byteLength,
        });
        await writeScientSourceFullText(fixture.library, text);
        if (text.outcome !== "extracted") throw new Error("Expected the PDF to have text.");
        await writeScientSourceFullText(
          fixture.root,
          reading === "failed"
            ? {
                formatVersion: 1,
                outcome: "failed",
                sha256: text.sha256,
                byteLength: text.byteLength,
                extractor: text.extractor,
                failedAt: "2026-12-22T00:00:00.000Z",
                reason: "unreadable",
              }
            : {
                ...text,
                complete: false,
                pages: text.pages.map((page) =>
                  page.page === 2 || reading === "empty" ? { ...page, text: "" } : page,
                ),
              },
        );
      });
      if (way === "text")
        expect(yield* run(readScientSourceTextForInvocation({ sourceId }), fixture)).toMatchObject({
          outcome: "read",
          pages: [{ page: 1 }, { page: 2, text: expect.stringContaining(quote) }],
        });
      else if (way === "search")
        expect(
          yield* run(searchScientSourcesForInvocation({ query: "readable words" }), fixture),
        ).toMatchObject({ hits: [{ sourceId, page: 2 }] });
      else
        expect(
          yield* run(
            checkScientSourceQuotesForInvocation({
              quotes: [{ quote, ...(way === "named quote" && { sourceId }) }],
            }),
            fixture,
          ),
        ).toMatchObject({ results: [{ outcome: "exact", sourceId }] });
    }),
  );

  it.effect("an attachment only My Library has says why it cannot be read", () =>
    Effect.gen(function* () {
      const fixture = yield* Effect.promise(setup);
      const { sourceId } = yield* Effect.promise(async () => {
        const imported = await importScientSource({
          root: fixture.root,
          operationId: NodeCrypto.randomUUID(),
          candidate: candidate("scan"),
        });
        return imported.record!;
      });
      for (const change of [{ action: "pin", sourceId }, { action: "move-back" }] as const)
        yield* run(organizeLibrarySourcesForInvocation({ change }), fixture);
      const attachmentId = yield* Effect.promise(async () => {
        const pdfPath = NodePath.join(fixture.base, "scan.pdf");
        await NodeFSP.writeFile(pdfPath, textPdf([[""]]));
        const attached = await attachScientSourcePdf({
          root: fixture.library,
          sourceId,
          expectedRevision: (await readScientSourceRecord(fixture.library, sourceId))!.revision,
          pdfPath,
          fileName: "scan.pdf",
        });
        return attached.record.attachments[0]!.attachmentId;
      });
      expect(
        yield* run(readScientSourceTextForInvocation({ sourceId, attachmentId }), fixture),
      ).toEqual({ outcome: "no-text", attachmentId });
    }),
  );

  it.effect("a Zotero import goes on only for the project it began in", () =>
    Effect.gen(function* () {
      const fixture = yield* Effect.promise(setup);
      const other = NodePath.join(fixture.base, "zotero-other");
      const runId = "agent_zotero_large";
      yield* Effect.promise(async () => {
        await NodeFSP.mkdir(other);
        await initializeScientProject({ root: other });
        await ensureScientLibrary(fixture.libraryRoot);
        await createSourceImportOperation({
          root: fixture.library,
          operationId: runId,
          adapter: "zotero",
          itemKeys: ["ABCD2345"],
          pinInstanceId: await libraryImportPinInstance(fixture.library, fixture.root),
          run: { runId, part: 1, remaining: 1, scope: { kind: "library" } },
        });
      });
      const options = { others: { other: { title: "Other", root: other } } };
      const goOn = (projectId: string) =>
        run(importZoteroForInvocation({ runId, projectId }), fixture, options).pipe(
          Effect.match({ onFailure: ({ message }) => message, onSuccess: () => "went on" }),
        );
      expect(yield* goOn("other")).toContain("adds to another project");
      expect(yield* goOn("project-sources-library")).not.toContain("adds to another project");
      expect(yield* Effect.promise(() => readScientProjectPins(other))).toEqual([]);
    }),
  );

  it.effect("an empty project's list says how much of the whole Library the request matches", () =>
    Effect.gen(function* () {
      const fixture = yield* Effect.promise(setup);
      yield* Effect.promise(async () => {
        await libraryRecord(fixture, "sepsis", { title: "Sepsis outcomes" });
        await libraryRecord(fixture, "stroke", { title: "Stroke prevention" });
      });
      expect(yield* run(listScientSourcesForInvocation({}), fixture)).toMatchObject({
        records: [],
        total: 0,
        libraryTotal: 2,
      });
      expect(
        yield* run(listScientSourcesForInvocation({ query: "sepsis" }), fixture),
      ).toMatchObject({ records: [], total: 0, libraryTotal: 1 });
      const everything = yield* run(listScientSourcesForInvocation({ scope: "library" }), fixture);
      expect(everything.total).toBe(2);
      expect(everything).not.toHaveProperty("libraryTotal");
    }),
  );

  it.effect("lists the projects inside this one and reads their papers with sublibraries", () =>
    Effect.gen(function* () {
      const fixture = yield* Effect.promise(setup);
      const thesis = NodePath.join(fixture.root, "life/thesis");
      const chapter = NodePath.join(thesis, "chapter");
      const outside = NodePath.join(fixture.base, "project-two");
      const record = yield* Effect.promise(async () => {
        for (const root of [chapter, outside]) {
          await NodeFSP.mkdir(root, { recursive: true });
          await initializeScientProject({ root });
        }
        await initializeScientProject({ root: thesis });
        return libraryRecord(fixture, "deep", { citationKey: "deep2026" });
      });
      const options = {
        others: {
          thesis: { title: "Thesis", root: thesis },
          chapter: { title: "Chapter", root: chapter },
          outside: { title: "Outside", root: outside },
        },
      };
      for (const projectId of ["chapter", "outside"])
        yield* run(
          organizeLibrarySourcesForInvocation({
            projectId,
            change: { action: "pin", sourceId: record.sourceId },
          }),
          fixture,
          options,
        );

      const direct = yield* run(listScientSourcesForInvocation({}), fixture, options);
      expect(direct).toMatchObject({
        total: 0,
        projects: [
          { projectId: "chapter", title: "Chapter" },
          { projectId: "thesis", title: "Thesis" },
        ],
      });
      const all = yield* run(
        listScientSourcesForInvocation({ includeSublibraries: true }),
        fixture,
        options,
      );
      expect(all.records).toMatchObject([
        { sourceId: record.sourceId, pinned: false, libraryIds: [], projectIds: ["chapter"] },
      ]);
      // The key belongs to the chapter's documents, so the parent does not offer it as its own.
      expect(all.records[0]).not.toHaveProperty("citationKey");
      expect(
        (yield* run(
          listScientSourcesForInvocation({ projectId: "thesis", includeSublibraries: true }),
          fixture,
          options,
        )).records,
      ).toHaveLength(1);
      expect(yield* Effect.promise(() => readScientProjectPins(fixture.root))).toEqual([]);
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

  it("reads an agent's ~ folder from the home folder and leaves other folders alone", () => {
    const home = NodePath.join(NodePath.sep, "home", "ada");
    expect(libraryCopyFolder("~", home)).toBe(home);
    expect(libraryCopyFolder("~/Backups", home)).toBe(NodePath.join(home, "Backups"));
    expect(libraryCopyFolder("/srv/~/Backups", home)).toBe("/srv/~/Backups");
    expect(libraryCopyFolder("~ada/Backups", home)).toBe("~ada/Backups");
  });
});

it.effect(
  "a parent agent can discover, file and read a course paper without adding it to the parent",
  () =>
    Effect.gen(function* () {
      const f = yield* Effect.promise(setup);
      const paper = yield* Effect.promise(() =>
        libraryRecord(f, "shared-study", { title: "Clinical reasoning" }),
      );
      const created = yield* run(
        organizeLibrarySourcesForInvocation({
          change: { action: "edit-library", parent: ".", name: "Clinical skills" },
        }),
        f,
      );
      if (created.outcome !== "library-edited") throw new Error("Missing library");
      const libraryId = created.libraryId;
      yield* run(
        organizeLibrarySourcesForInvocation({
          libraryId,
          change: { action: "pin", sourceId: paper.sourceId, note: "For practice" },
        }),
        f,
      );
      const parent = yield* run(listScientSourcesForInvocation({}), f);
      expect(parent).toMatchObject({
        total: 0,
        libraries: [{ id: libraryId, name: "Clinical skills" }],
      });
      const all = yield* run(listScientSourcesForInvocation({ includeSublibraries: true }), f);
      expect(all.records).toMatchObject([
        { sourceId: paper.sourceId, libraryIds: [libraryId], pinned: false },
      ]);
      expect(
        yield* run(
          citeScientSourcesForInvocation({ libraryId, sources: [paper.sourceId] }),
          f,
        ).pipe(Effect.flip),
      ).toMatchObject({ message: expect.stringContaining("no managed bibliography") });
      const course = yield* run(listScientSourcesForInvocation({ libraryId }), f);
      expect(course.records.map((record) => record.sourceId)).toEqual([paper.sourceId]);
      yield* Effect.promise(() =>
        NodeFSP.writeFile(
          NodePath.join(
            f.root,
            ".scient/library/sublibraries",
            libraryId,
            ".scient/library/pins.json",
          ),
          "<<<<<",
        ),
      );
      expect(
        yield* run(listScientSourcesForInvocation({ includeSublibraries: true }), f, {
          write: false,
        }),
      ).toMatchObject({ warning: expect.stringContaining("Clinical skills"), total: 0 });
      expect(
        yield* run(
          searchScientSourcesForInvocation({ query: "study", includeSublibraries: true }),
          f,
          { write: false },
        ),
      ).toMatchObject({ warning: expect.stringContaining("Clinical skills"), hits: [] });
      expect(
        yield* run(
          checkScientSourceQuotesForInvocation({
            quotes: [{ quote: "clinical study" }],
            includeSublibraries: true,
          }),
          f,
          { write: false },
        ),
      ).toMatchObject({ warning: expect.stringContaining("Clinical skills") });
    }),
);

it.effect("promotes a linked leaf in the thread project and returns its folder", () =>
  Effect.gen(function* () {
    const f = yield* Effect.promise(setup);
    const folder = NodePath.join(f.root, "Course");
    yield* Effect.promise(() => NodeFSP.mkdir(folder));
    const created = yield* run(
      organizeLibrarySourcesForInvocation({
        change: { action: "edit-library", parent: ".", name: "Course", folder: "Course" },
      }),
      f,
    );
    if (created.outcome !== "library-edited") throw new Error("Missing library");
    const promote = organizeLibrarySourcesForInvocation({
      change: { action: "promote-library", id: created.libraryId },
    });
    expect(yield* run(promote, f, { write: false }).pipe(Effect.flip)).toMatchObject({
      code: "operation-failed",
    });
    expect(yield* run(promote, f)).toMatchObject({
      outcome: "library-edited",
      promotedFolder: yield* Effect.promise(() => NodeFSP.realpath(folder)),
    });
  }),
);
