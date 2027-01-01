// oxlint-disable effecttsgo/node-builtin-import -- Idempotent Scient source operation IDs use the existing synchronous content fingerprint.
import {
  nestedStorage,
  readNestedLibraries,
  nestedLocation,
  scientProjectRootFor,
} from "@scientfactory/scient-sources/project-files";
import * as NodeCrypto from "node:crypto";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

import {
  citationKeyValidationMessage,
  takenCitationKeys,
  compileScientSourceFilter,
  normalizeScientSourceEditableMetadata,
  scientSourceCategoryBasis,
  scientSourceCategoryCounts,
  scientSourceTagCounts,
  sourceIdentifierRegistryName,
  validateScientSourceEditableMetadata,
  type ScientSourceCandidate,
  type ScientSourceEditableMetadata,
  type ScientSourceFilter,
  type ScientSourcesBulkRequestChange,
  type ScientSourcesOrganizeAction,
  scientSourceReadingState,
  type ScientSourceReadingStatus,
  type ScientSourceStudyDesign,
  type ScientSourceType,
} from "@scientfactory/scient-sources";
import { readScientSourcesOrganization } from "@scientfactory/scient-sources/collections";
import {
  currentScientSourceCategories,
  readScientSourceCategories,
  scientSourceCategorySummaryFor,
} from "@scientfactory/scient-sources/categories-store";
import {
  clearScientLibrarySourcesDistinct,
  markScientLibrarySourcesDistinct,
  mergeScientLibrarySources,
  undoScientLibraryMerge,
} from "@scientfactory/scient-sources/library-merge";
import {
  readScientLibraryAliases,
  resolveScientLibraryAlias,
} from "@scientfactory/scient-sources/library-aliases";
import { dismissScientLibraryMoveSummary } from "@scientfactory/scient-sources/library-move";
import {
  ensureScientLibrary,
  ScientLibraryRestoreUnfinishedError,
  scientLibraryLocation,
  scientLibraryRestoreUnfinished,
  scientLibraryRootFor,
  type ScientLibraryLocation,
} from "@scientfactory/scient-sources/library-root";
import {
  pinScientLibrarySource,
  listScientProjectPinnedWorks,
  readScientProjectPinNoteHistory,
  renameScientProjectPinKey,
  setScientProjectPinNote,
} from "@scientfactory/scient-sources/project-pins";
import {
  readScientSourceIntakeAssessor,
  resolveScientSourceInputPdf,
  updateScientSourceMetadata,
} from "@scientfactory/scient-sources/store";
import {
  deleteTrashedScientSource,
  scientSourceRemovalId,
  listScientSourceRecords,
  listScientSourceRevisions,
  readScientSourceRecord,
  readScientSourcesRemovedByPerson,
  restoreScientSource,
  revertScientSource,
} from "@scientfactory/scient-sources/store";
import { ProjectId } from "@t3tools/contracts/baseSchemas";
import type { ScientProjectCitationStyle } from "@t3tools/contracts/scientBibliography";
import type { ScientSourceLibraryMatch } from "@t3tools/contracts/scientSources";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";

import { AgentInvocationContext } from "../../../scient/operations/AgentInvocationContext.ts";
import { consumeAgentWorkspace } from "../../../scient/operations/AgentWorkspaceScope.ts";
import {
  finishInterruptedLibraryMerges,
  libraryExists,
  resolveScientSourcesStoreFor,
  ScientSourcesBackend,
  type ScientSourcesLibraryStore,
  type ScientSourcesProject,
  type ScientSourcesStore,
} from "../../../scient/sources/SourcesBackend.ts";
import {
  alsoPinnedIn,
  projectsCitingRemoved,
  distinctPinnedWorks,
  listProjectPinnedWorks,
  projectPinOfLibrarySource,
  projectPinsByLibraryId,
  refreshProjectAfterLibraryChange,
  resolveLibrarySourceId,
  setLibraryReadingState,
  syncProjectBibliography,
  unpinProjectWork,
} from "../../../scient/sources/LibraryProjectSources.ts";

import { makeSourceImportAnalytics } from "../../../telemetry/SourceImportAnalytics.ts";
import type { BibliographyFormat } from "@scientfactory/scient-sources/bibliography";
import {
  bibliographyFileErrorMessage,
  caseInsensitiveFileSystem,
  exportBibliography,
  readBibliographyFile,
  resolveProjectBibliographyFile,
  writeProjectBibliographyFile,
} from "../../../scient/sources/BibliographyFileAdapter.ts";
import { keyedBatchLookup, keyedIdentifierLookup } from "../../../scient/sources/researchKeys.ts";
import * as ServerConfig from "../../../config.ts";
import {
  citationStyleCacheRoot,
  readProjectCitationStyle,
  searchCitationStyles,
  setProjectCitationStyle,
} from "../../../scient/sources/CitationStyles.ts";
import {
  addScientSourcesByIdentifier,
  identifierOnlyCandidate,
  selectIdentifierCopy,
  SourceIdentifierBatchLookup,
  summarizeIdentifierAdd,
} from "../../../scient/sources/SourceIdentifierAdd.ts";
import {
  browseZoteroForInvocation,
  importZoteroForInvocation,
  refreshZoteroForInvocation,
  sendToZoteroForInvocation,
} from "./zoteroHandlers.ts";
import {
  resolveNamedProject,
  ScientSourcesOutsideCall,
  ScientSourcesProjectRegistry,
} from "./outside.ts";
import {
  childProjectNodeId,
  childProjects,
  isScientProjectFolder,
  readLibraryTree,
  readLibraryTreeWorks,
  type LibraryTree,
  type LibraryTreeNode,
} from "../../../scient/sources/LibraryTree.ts";
import {
  ScientSourcesLibraryToolkit,
  ScientSourcesToolError,
  ScientSourcesToolkit,
  type ScientSourceAddInput as ScientSourceAddInputType,
  type ScientSourcesLibraryOrganizeAction,
} from "./tools.ts";
import {
  addAgentSource,
  checkSourceIdentifier,
  refreshAndCheckSourceMetadata,
  attachSourcePdf,
  bulkUpdateSources,
  importBibliographyFile,
  detachSourcePdf,
  organizeSources,
  prepareAgentProjectPdf,
  removeSource,
  syncManagedBibliographyWithImports,
  updateScientSource,
  updateSourceNote,
} from "../../../scient/sources/ScientSourcesCoordinator.ts";
import {
  citeLibrarySources,
  citePinnedSources,
  renameCitationKeyInProject,
  scanCitationKeyRenameDocuments,
} from "../../../scient/sources/LibraryCitation.ts";
import { syncPinnedBibliography } from "../../../scient/sources/ManagedBibliography.ts";
import {
  exportLibraryProjectPackage,
  importLibraryProjectPackage,
  listLibraryProjectPackageImports,
  undoLibraryProjectPackageImport,
} from "../../../scient/sources/LibraryProjectPackage.ts";
import {
  moveProjectBackIntoProject,
  restoreProjectPreMoveArchive,
  readLibraryMoveStatus,
  scientLibraryMoveNotice,
} from "../../../scient/sources/LibraryMove.ts";
import { startLibraryBackup } from "../../../scient/sources/LibraryBackupRuns.ts";
import { startLibraryJoin, undoLibraryJoin } from "../../../scient/sources/LibraryJoinRuns.ts";
import {
  changeLibraryRestore,
  readLibraryCopies,
} from "../../../scient/sources/LibraryRestoreRuns.ts";
import {
  organizeLibrarySources,
  bothInLibrary,
  exportLibrarySources,
  libraryDuplicates,
  libraryMergeReceipt,
  libraryRecentChanges,
  libraryPinMatches,
  isPinRepairAction,
  keptCopiesOf,
  repairLibraryPin,
  moveBackResult,
} from "../../../scient/sources/LibrarySourcesRoutes.ts";
import { ReferenceIdentifierLookup } from "../../../scient/references/ReferenceCheck.ts";
import {
  checkSourceQuotes,
  readSourceText,
  searchSourceFullText,
  type SourceTextReadResult,
} from "../../../scient/sources/SourceFullText.ts";
import { saveLinkedWork } from "../../../scient/sources/saveLink.ts";
import { saveWebPageSource } from "../../../scient/sources/SourceWebPage.ts";
import { listProjectSourceUses, listSourceUses } from "../../../scient/sources/SourceUses.ts";

type ErrorCode = ConstructorParameters<typeof ScientSourcesToolError>[0]["code"];

const toolError = (code: ErrorCode, message: string) =>
  new ScientSourcesToolError({ code, message });

const attempt = <A>(run: () => Promise<A>) =>
  Effect.tryPromise({
    try: run,
    // Store and filesystem errors can contain an absolute project path. MCP
    // results deliberately keep that host-only context out of model-visible
    // output.
    catch: () => toolError("operation-failed", "The Library operation could not be completed."),
  });

// PDF-only adds often share a filename-derived title. Include the content hash
// so distinct files become distinct sources; same-pdf / same-identifier still
// collapse true duplicates. Metadata-only adds omit the hash.
function agentSourceKey(candidate: ScientSourceCandidate, pdfSha256?: string): string {
  const identity = JSON.stringify({
    identifiers: candidate.identifiers
      .map((identifier) => [
        identifier.scheme.trim().toLowerCase(),
        identifier.value.trim().toLowerCase(),
      ])
      .toSorted(([leftScheme, leftValue], [rightScheme, rightValue]) =>
        `${leftScheme}\0${leftValue}`.localeCompare(`${rightScheme}\0${rightValue}`),
      ),
    title: candidate.title?.trim().toLowerCase() ?? null,
    creators: candidate.creators
      .map((creator) => ({
        creatorType: creator.creatorType.trim().toLowerCase(),
        givenName: creator.givenName?.trim().toLowerCase() ?? null,
        familyName: creator.familyName?.trim().toLowerCase() ?? null,
        literalName: creator.literalName?.trim().toLowerCase() ?? null,
      }))
      .toSorted((left, right) => JSON.stringify(left).localeCompare(JSON.stringify(right))),
    issuedYear: candidate.issuedYear,
    ...(pdfSha256 ? { pdfSha256: pdfSha256.trim().toLowerCase() } : {}),
  });
  return `agent_${NodeCrypto.createHash("sha256").update(identity).digest("hex")}`;
}

function candidateFromAgentInput(input: ScientSourceAddInputType): {
  readonly candidate: ScientSourceCandidate;
  readonly validationIssues: ReturnType<typeof validateScientSourceEditableMetadata>;
} {
  const normalized = normalizeScientSourceEditableMetadata({
    type: input.type ?? "other",
    customType: input.customType ?? null,
    title: input.title ?? null,
    creators: input.creators ?? [],
    issuedRaw: input.issuedRaw ?? null,
    issuedYear: input.issuedYear ?? null,
    identifiers: input.identifiers ?? [],
    abstract: input.abstract ?? null,
    containerTitle: input.containerTitle ?? null,
    publisher: input.publisher ?? null,
    volume: input.volume ?? null,
    issue: input.issue ?? null,
    pages: input.pages ?? null,
    language: input.language ?? null,
    url: input.url ?? null,
    tags: input.tags ?? [],
  });
  const candidateBase = {
    ...normalized,
    ...(input.abstractSections ? { abstractSections: input.abstractSections } : {}),
    externalReferences: [],
    fieldProvenance: [],
    pdfAvailable: false,
    pdfFileName: null,
    pdfAttachmentCount: 0,
  } satisfies Omit<ScientSourceCandidate, "sourceKey" | "fieldProvenance"> & {
    readonly fieldProvenance: [];
  };
  const candidate: ScientSourceCandidate = {
    ...candidateBase,
    sourceKey: agentSourceKey({ ...candidateBase, sourceKey: "pending" }),
    fieldProvenance: [
      ...Object.entries(normalized).flatMap(([field, value]) =>
        value === null || (Array.isArray(value) && value.length === 0)
          ? []
          : [{ field, origin: "agent" as const, sourceField: null }],
      ),
      ...(input.abstractSections && input.abstractSections.length > 0
        ? [{ field: "abstractSections", origin: "agent" as const, sourceField: null }]
        : []),
      ...normalized.identifiers.map((_, index) => ({
        field: `identifiers.${index}`,
        origin: "agent" as const,
        sourceField: null,
      })),
    ],
  };
  return { candidate, validationIssues: validateScientSourceEditableMetadata(normalized) };
}

const supplied = (value: unknown) =>
  value !== undefined &&
  value !== null &&
  (typeof value !== "string" || value.trim() !== "") &&
  !(Array.isArray(value) && value.length === 0);

/** Identifiers and nothing else that describes the work; type `other` unnamed is no type. */
function identifierOnlyInput(input: ScientSourceAddInputType): boolean {
  return (
    supplied(input.identifiers) &&
    !supplied(input.pdfRelativePath) &&
    (input.type === undefined || input.type === "other") &&
    [
      input.customType,
      input.title,
      input.creators,
      input.issuedRaw,
      input.issuedYear,
      input.abstract,
      input.abstractSections,
      input.containerTitle,
      input.publisher,
      input.volume,
      input.issue,
      input.pages,
      input.language,
      input.url,
      input.tags,
    ].every((value) => !supplied(value))
  );
}

function mergePreparedAgentPdfCandidate(
  input: ScientSourceAddInputType,
  prepared: ScientSourceCandidate,
  agent: ScientSourceCandidate,
  pdfSha256: string,
): ScientSourceCandidate {
  const merged = {
    ...prepared,
    ...(input.type ? { type: input.type } : {}),
    ...(input.customType !== undefined ? { customType: input.customType } : {}),
    ...(input.title ? { title: input.title } : {}),
    ...(input.creators && input.creators.length > 0 ? { creators: input.creators } : {}),
    ...(input.issuedRaw ? { issuedRaw: input.issuedRaw } : {}),
    ...(input.issuedYear !== undefined && input.issuedYear !== null
      ? { issuedYear: input.issuedYear }
      : {}),
    ...(input.identifiers && input.identifiers.length > 0
      ? { identifiers: input.identifiers }
      : {}),
    ...(input.abstract ? { abstract: input.abstract } : {}),
    ...(input.abstractSections && input.abstractSections.length > 0
      ? { abstractSections: input.abstractSections }
      : {}),
    ...(input.containerTitle ? { containerTitle: input.containerTitle } : {}),
    ...(input.publisher ? { publisher: input.publisher } : {}),
    ...(input.volume ? { volume: input.volume } : {}),
    ...(input.issue ? { issue: input.issue } : {}),
    ...(input.pages ? { pages: input.pages } : {}),
    ...(input.language ? { language: input.language } : {}),
    ...(input.url ? { url: input.url } : {}),
    ...(input.tags && input.tags.length > 0 ? { tags: input.tags } : {}),
    fieldProvenance: [...prepared.fieldProvenance, ...agent.fieldProvenance],
  };
  return {
    ...merged,
    sourceKey: agentSourceKey({ ...merged, sourceKey: "pending" }, pdfSha256),
  };
}

export const resolveScientSourcesProject = Effect.fn("ScientSourcesToolkit.resolveProject")(
  function* () {
    const outside = yield* ScientSourcesOutsideCall;
    if (outside) {
      if (outside.project) return outside.project;
      return yield* toolError(
        "project-required",
        "This acts on one project: pass its projectId (scient_project_list lists them).",
      );
    }
    const workspace = yield* consumeAgentWorkspace().pipe(
      Effect.mapError((error) => toolError(error.code, error.message)),
    );
    return {
      projectId: workspace.binding.hostProjectId,
      root: workspace.binding.canonicalRoot,
    };
  },
);

const holdsSourcesWrite = Effect.gen(function* () {
  const outside = yield* ScientSourcesOutsideCall;
  const capabilities = outside
    ? outside.capabilities
    : (yield* AgentInvocationContext).capabilities;
  return capabilities.has("sources:write");
});

/** A write is refused before any store is resolved unless the caller holds sources:write. */
const requireSourcesWrite = Effect.gen(function* () {
  if (!(yield* holdsSourcesWrite)) {
    return yield* toolError("operation-failed", "This operation needs sources:write access.");
  }
});

/** The registered projects inside the one a call reads; outside calls and threads see the same. */
const childProjectsOf = Effect.fn("ScientSourcesToolkit.childProjects")(function* (
  root: string,
  input: Destination,
) {
  const projects = yield* ScientSourcesProjectRegistry;
  if (!projects) return [];
  const registered = yield* projects
    .listShells()
    .pipe(Effect.mapError(() => toolError("operation-failed", "Could not read the project list.")));
  const projectId = input.projectId ?? (yield* resolveScientSourcesProject()).projectId;
  return yield* attempt(() => childProjects(root, registered, projectId));
});

/** The papers of this list and every one below it, with the lists that hold each. */
async function branchPapers(
  store: ScientSourcesLibraryStore,
  tree: LibraryTree,
  records: ReadonlyArray<ListedRecord>,
) {
  const { lists, issues } = await readLibraryTreeWorks(store, tree, "agent", {
    recordsById: new Map(records.map((record) => [record.sourceId, record])),
    branchOnly: true,
  });
  const works = new Map<string, (typeof lists)[number]["works"][number]>();
  const memberships = new Map<string, LibraryTreeNode[]>();
  for (const { node, works: listed } of lists)
    for (const work of listed) {
      const key = work.record.sourceId;
      if (!works.has(key)) works.set(key, work);
      memberships.set(key, [...(memberships.get(key) ?? []), node]);
    }
  return {
    works: [...works.values()],
    memberships,
    warning: issues.map((issue) => issue.message).join(" "),
  };
}
interface Destination {
  readonly libraryId?: string;
  readonly projectId?: string;
}
/**
 * The project a call names, or the caller's own. A thread's own project is its checkout, which a
 * worktree keeps; another one is its registered folder, verified as an outside client's is. The
 * thread's grants stay the same: what an agent may change here, it may change there.
 */
const resolveDestination = Effect.fn("ScientSourcesToolkit.destination")(function* (
  input: Destination,
  access: "read" | "write",
) {
  const own = yield* resolveScientSourcesProject();
  let project = own;
  if (input.projectId !== undefined && input.projectId !== own.projectId) {
    const projects = yield* ScientSourcesProjectRegistry;
    if (!projects)
      return yield* toolError("project-required", "This tool acts on this thread's project only.");
    const { environmentId } = yield* AgentInvocationContext;
    project = yield* resolveNamedProject(
      environmentId,
      projects,
      input.projectId,
      access === "read" || !(yield* holdsSourcesWrite),
    );
  }
  const id = input.libraryId;
  if (id === undefined || id === ".") return project;
  // An empty ID is a mistake, not the project's own list: a write would land somewhere unasked.
  if (id === "") return yield* toolError("not-found", "libraryId is empty. Omit it or pass an ID.");
  const child = yield* attempt(async () => {
    if (!(await readNestedLibraries(project.root)).some((n) => n.id === id))
      throw new Error("Unknown library");
    return scientProjectRootFor(nestedStorage(project.root, id));
  });
  return { ...project, root: child.root };
});
/**
 * A change handler whose result says which other project it changed. The change has landed, so a
 * project whose title cannot be read is left out rather than reported as a failure.
 */
export const sayingProject =
  <Input extends Destination, A extends object, E, R>(
    handle: (input: Input) => Effect.Effect<A, E, R>,
  ) =>
  (input: Input) =>
    Effect.gen(function* () {
      const result = yield* handle(input);
      const projects = yield* ScientSourcesProjectRegistry;
      if (input.projectId === undefined || !projects) return result;
      const own = yield* resolveScientSourcesProject();
      if (input.projectId === own.projectId) return result;
      const named = yield* projects
        .getById(ProjectId.make(input.projectId))
        .pipe(Effect.orElseSucceed(() => Option.none()));
      return Option.match(named, {
        onNone: () => result,
        onSome: ({ id, title }) => ({ ...result, project: { projectId: id, title } }),
      });
    });

/** Resolves only the access this operation needs; a broad grant never turns a read into a write. */
export const resolveScientSourcesStore = Effect.fn("ScientSourcesToolkit.resolveStore")(function* (
  access: "read" | "write" = "read",
  input: Destination = {},
) {
  if (access === "write") yield* requireSourcesWrite;
  return yield* storeOf(yield* resolveDestination(input, access), access);
});

const storeOf = (project: ScientSourcesProject, access: "read" | "write") =>
  resolveScientSourcesStoreFor(project, access, "agent").pipe(
    // The move goes on; the message names its progress so the agent can say so and retry.
    Effect.catchTags({
      ScientLibraryMoveBusyError: (busy) =>
        Effect.fail(
          new ScientSourcesToolError({ code: "operation-failed", message: busy.message }),
        ),
      ScientLibraryRecoveryError: (error) =>
        Effect.fail(toolError("operation-failed", error.message)),
    }),
  );

/**
 * The server's Library alone, for a call that names no project or whose folder Scient has not set
 * up as one: no checkout's keys, notes or pins.
 */
interface WholeLibrary {
  readonly kind: "whole-library";
  readonly library: ScientLibraryLocation;
  readonly store: ScientLibraryLocation;
  readonly exists: boolean;
}

/**
 * Admits a call as the Library's write path does, without a project to move in: a read creates
 * nothing, a write waits for no unfinished restore and finishes interrupted merges first.
 */
const resolveWholeLibrary = Effect.fn("ScientSourcesToolkit.resolveWholeLibrary")(function* (
  access: "read" | "write",
) {
  if (access === "write") yield* requireSourcesWrite;
  const config = yield* Effect.serviceOption(ServerConfig.ServerConfig);
  if ((yield* ScientSourcesBackend) !== "library" || Option.isNone(config)) {
    return yield* toolError("operation-failed", "This needs the personal Library.");
  }
  const root = scientLibraryRootFor(config.value.stateDir);
  const library = scientLibraryLocation(root);
  if (access === "read") {
    const exists = yield* Effect.promise(() => libraryExists(root));
    return { kind: "whole-library", library, store: library, exists } satisfies WholeLibrary;
  }
  if (yield* Effect.promise(() => scientLibraryRestoreUnfinished(root).catch(() => false))) {
    return yield* toolError("operation-failed", new ScientLibraryRestoreUnfinishedError().message);
  }
  yield* Effect.promise(() => ensureScientLibrary(root));
  yield* finishInterruptedLibraryMerges(library).pipe(
    Effect.mapError((error) => toolError("operation-failed", error.message)),
  );
  return { kind: "whole-library", library, store: library, exists: true } satisfies WholeLibrary;
});

type ReadableStore = ScientSourcesStore | WholeLibrary;

/**
 * The store a read uses. A folder nobody set up as a Scient project has no paper list to read, and
 * a read sets nothing up, but the person's Library is still there to answer from. So it is for a
 * project that still keeps its own store, when the whole Library is what was asked for.
 */
const resolveReadableStore = Effect.fn("ScientSourcesToolkit.resolveReadable")(function* (
  input: Destination & { readonly scope?: "project" | "library" | undefined } = {},
) {
  if ((yield* ScientSourcesBackend) !== "library")
    return yield* resolveScientSourcesStore("read", input);
  const project = yield* resolveDestination(input, "read");
  const setUp = yield* Effect.promise(() => isScientProjectFolder(project.root));
  if (!setUp) return yield* resolveWholeLibrary("read");
  const store = yield* storeOf(project, "read");
  return store.kind === "project" && input.scope === "library"
    ? yield* resolveWholeLibrary("read")
    : store;
});

/**
 * My Library beside a project that still keeps its own store: a read not held to the project
 * answers from both, as it does for a project whose papers are in the Library already.
 */
const libraryBeside = Effect.fn("ScientSourcesToolkit.libraryBeside")(function* (
  store: ReadableStore,
) {
  if (store.kind !== "project" || (yield* ScientSourcesBackend) !== "library") return null;
  const whole = yield* resolveWholeLibrary("read");
  return whole.exists ? whole : null;
});

/** Whether a search or quote check asks for this project's papers alone, with or without those inside. */
const heldHere = (input: {
  readonly scope?: "project" | "library";
  readonly includeSublibraries?: boolean;
}) =>
  input.scope === "project" || (input.includeSublibraries === true && input.scope !== "library");

/** The store that holds this source: the project's own first, then My Library beside it. */
const resolveStoreHolding = Effect.fn("ScientSourcesToolkit.resolveHolding")(function* (
  input: Destination,
  sourceId: string,
) {
  const store = yield* resolveReadableStore(input);
  const beside = yield* libraryBeside(store);
  if (!beside || (yield* attempt(() => readScientSourceRecord(store.store, sourceId))))
    return store;
  const held = yield* sourceIdIn(beside, sourceId);
  return (yield* attempt(() => readScientSourceRecord(beside.store, held))) ? beside : store;
});

/** An outside call that names no project. */
const namesNoProject = Effect.map(
  ScientSourcesOutsideCall,
  (outside) => outside !== null && outside.project === null,
);

/** Library backend only: the project's move while it has something to say. Reads only. */
const libraryMoveNotice = Effect.fn("ScientSourcesToolkit.moveNotice")(function* (root: string) {
  if ((yield* ScientSourcesBackend) !== "library") return null;
  const config = yield* Effect.serviceOption(ServerConfig.ServerConfig);
  if (Option.isNone(config)) return null;
  const status = yield* readLibraryMoveStatus({
    root,
    library: scientLibraryLocation(scientLibraryRootFor(config.value.stateDir)),
  });
  return scientLibraryMoveNotice(status);
});

/** A library ID, or a project source ID of this project resolved to one; v1 keeps the ID. */
const sourceIdIn = (store: ReadableStore, sourceId: string) =>
  store.kind === "library"
    ? attempt(() => resolveLibrarySourceId(store, sourceId)).pipe(
        Effect.map((resolved) => resolved ?? sourceId),
      )
    : store.kind === "whole-library" && store.exists
      ? attempt(async () =>
          resolveScientLibraryAlias(await readScientLibraryAliases(store.library), sourceId),
        )
      : Effect.succeed(sourceId);

const reachOf = (store: ScientSourcesStore, sourceId: string) =>
  store.kind === "library"
    ? attempt(() => alsoPinnedIn(store, sourceId))
    : Effect.succeed<{ readonly alsoPinnedIn?: number }>({});

// The edit has landed; a snapshot that fails to refresh is refreshed on the next write call.
const afterLibraryChange = (store: ScientSourcesStore, sourceIds: ReadonlyArray<string>) =>
  store.kind === "library"
    ? Effect.promise(() =>
        refreshProjectAfterLibraryChange(store, sourceIds, "agent").catch(() => undefined),
      )
    : Effect.void;

/**
 * Whether reading a PDF may keep its text. A caller that may only read leaves no file behind, not
 * even a cache, in its own project or one it names; a Library read never does.
 */
const storesFullText = (store: ReadableStore) =>
  Effect.map(
    holdsSourcesWrite,
    (writes) =>
      writes &&
      (store.kind === "project" || (store.kind === "library" && store.access === "write")),
  );

/** Intake from a project pins what it added, so the person sees it here. */
const pinAdded = (store: ScientSourcesStore, sourceIds: ReadonlyArray<string | null>) =>
  store.kind === "library"
    ? attempt(() => pinSources(store, sourceIds))
    : Effect.succeed(new Map<string, string>());

async function pinSources(
  store: Extract<ScientSourcesStore, { readonly kind: "library" }>,
  sourceIds: ReadonlyArray<string | null>,
): Promise<ReadonlyMap<string, string>> {
  const keys = new Map<string, string>();
  for (const sourceId of new Set(sourceIds)) {
    if (!sourceId) continue;
    const pinned = await pinScientLibrarySource({
      projectRoot: store.root,
      library: store.library,
      sourceId,
      actor: "agent",
    });
    if (pinned.outcome !== "not-found") keys.set(sourceId, pinned.pin.citationKey);
  }
  if (keys.size > 0) await syncProjectBibliography(store, "agent");
  return keys;
}

type ListedRecord = Awaited<ReturnType<typeof listScientSourceRecords>>[number];

const creatorName = (record: Pick<ListedRecord, "creators">) => {
  const creator = record.creators[0];
  return creator?.familyName ?? creator?.literalName ?? creator?.givenName ?? null;
};

const doiValue = (record: Pick<ListedRecord, "identifiers">) =>
  record.identifiers.find((identifier) => identifier.scheme.toLowerCase() === "doi")?.value ?? null;

/** Without the server's state folder (tests), the style catalogue is kept in memory only. */
const citationStyleDependencies = Effect.gen(function* () {
  const config = yield* Effect.serviceOption(ServerConfig.ServerConfig);
  return {
    cacheRoot:
      Option.isSome(config) && (yield* holdsSourcesWrite)
        ? citationStyleCacheRoot(config.value.stateDir)
        : null,
  };
});

/** At most this many pairs and merges per page of a list call with duplicates. */
const AGENT_DUPLICATE_PAIRS = 25;
const AGENT_UNDOABLE_MERGES = 10;

type DuplicateRow = Awaited<ReturnType<typeof libraryDuplicates>>["pairs"][number]["sources"][0];

/** A Library row of the duplicates screen, as the list tool summarizes a source. */
const agentSummaryOfRow = (row: DuplicateRow) => ({
  sourceId: row.sourceId,
  revision: row.revision,
  ...(row.citationKey ? { citationKey: row.citationKey } : {}),
  type: row.type,
  title: row.title,
  creator: creatorName(row),
  issuedYear: row.issuedYear,
  containerTitle: row.containerTitle,
  doi: doiValue(row),
  hasPdf: row.attachments.some((attachment) => attachment.kind === "pdf"),
  addedBy: row.origin?.actor ?? "user",
  ...(row.verification ? { verification: row.verification.state } : {}),
  ...(row.editorialStatus && row.editorialStatus.state !== "none"
    ? { editorialStatus: row.editorialStatus.state }
    : {}),
  ...(row.tags && row.tags.length > 0 ? { tags: row.tags } : {}),
  pinned: row.pinned === true,
  ...(row.readingStatus ? { readingStatus: row.readingStatus } : {}),
  ...(row.starred !== undefined ? { starred: row.starred } : {}),
});

const agentCitationStyle = (style: ScientProjectCitationStyle) =>
  style._tag === "none"
    ? null
    : style._tag === "ready"
      ? {
          id: style.id,
          title: style.title,
          parentId: style.parent?.id ?? null,
          state: "ready" as const,
        }
      : {
          id: style.id,
          title: style.title,
          parentId: null,
          state: "unavailable" as const,
          message: style.message,
        };

const NOT_SET_UP =
  "This folder is not set up as a Scient project, so it has no paper list. scope library lists My Library.";

export const listScientSourcesForInvocation = Effect.fn("ScientSourcesToolkit.list")(
  function* (input: {
    readonly libraryId?: string;
    readonly projectId?: string;
    readonly query?: string;
    readonly tags?: ReadonlyArray<string>;
    readonly collectionId?: string;
    readonly type?: ScientSourceType;
    readonly hasPdf?: boolean;
    readonly studyDesign?: ScientSourceStudyDesign;
    readonly topic?: string;
    readonly savedSearchId?: string;
    readonly inTrash?: boolean;
    readonly citationStyles?: string;
    readonly offset?: number;
    readonly limit?: number;
    readonly includeSublibraries?: boolean;
    readonly scope?: "project" | "library";
    readonly readingStatus?: ScientSourceReadingStatus;
    readonly starred?: boolean;
    readonly duplicates?: boolean;
    readonly mergeOffset?: number;
    readonly allMerges?: boolean;
    readonly revision?: string;
    readonly mergeId?: string;
    readonly recentChanges?: boolean;
    readonly libraryCopies?: boolean;
  }) {
    if (input.libraryCopies) {
      const { library } = yield* resolveWholeLibrary("read");
      return {
        records: [],
        total: 0,
        nextOffset: null,
        libraryCopies: yield* attempt(() => readLibraryCopies(library.root)),
      };
    }
    // Only the whole Library's lists are served without a project; every other list needs one.
    const ofLibrary =
      (input.recentChanges === true || input.scope === "library") &&
      !input.duplicates &&
      input.mergeId === undefined &&
      input.citationStyles === undefined;
    const wholeLibrary = ofLibrary && (yield* namesNoProject);
    const store = wholeLibrary
      ? yield* resolveWholeLibrary("read")
      : yield* resolveReadableStore({ ...input, scope: ofLibrary ? "library" : "project" });
    if (
      store.kind === "whole-library" &&
      (input.citationStyles !== undefined || input.duplicates || input.mergeId !== undefined)
    )
      return yield* toolError("project-required", NOT_SET_UP);
    /** This folder's own list, which it has none of: only what the Library holds can be counted. */
    const withoutList =
      store.kind === "whole-library" &&
      !wholeLibrary &&
      input.scope !== "library" &&
      !input.inTrash;
    const root = store.store;
    /** The project's own Library view: its pins, keys and notes. */
    const library = store.kind === "library" ? store : null;
    if (input.recentChanges) {
      if (store.kind === "project") {
        return yield* toolError("operation-failed", "Recent changes need the personal Library.");
      }
      const offset = Math.max(0, input.offset ?? 0);
      const limit = Math.min(50, Math.max(1, input.limit ?? 50));
      const listed = yield* attempt(() => libraryRecentChanges(store, { limit: offset + limit }));
      const changes = listed.changes.slice(offset);
      return {
        records: [],
        total: changes.length,
        nextOffset: listed.more ? offset + changes.length : null,
        recentChanges: changes,
      };
    }
    if (input.duplicates || input.mergeId !== undefined) {
      if (!library) {
        return yield* toolError(
          "operation-failed",
          "Possible duplicates need the personal Library.",
        );
      }
      if (input.mergeId !== undefined) {
        const mergeId = input.mergeId;
        const receipt = yield* attempt(() => libraryMergeReceipt(library, mergeId));
        if (!receipt) return yield* toolError("not-found", "No merge has this ID.");
        const { kept, keptSourceId, ...rest } = receipt;
        return {
          records: [],
          total: 0,
          nextOffset: null,
          mergeReceipt: {
            ...rest,
            survivorId: keptSourceId,
            kept: kept ? agentSummaryOfRow(kept) : null,
          },
        };
      }
      const found = yield* attempt(() =>
        libraryDuplicates(library, undefined, {
          pairLimit: AGENT_DUPLICATE_PAIRS,
          mergeLimit: AGENT_UNDOABLE_MERGES,
          ...(input.offset === undefined ? {} : { pairOffset: input.offset }),
          ...(input.mergeOffset === undefined ? {} : { mergeOffset: input.mergeOffset }),
          ...(input.revision === undefined ? {} : { revision: input.revision }),
          ...(input.allMerges ? { merges: "all" as const } : {}),
        }),
      );
      const next = (offset: number, shown: number, total: number) =>
        offset + shown < total ? offset + shown : null;
      return {
        records: [],
        total: found.pairsTotal,
        nextOffset: next(found.pairOffset, found.pairs.length, found.pairsTotal),
        duplicates: {
          revision: found.revision,
          ...(found.restarted ? { restarted: true as const } : {}),
          pairs: found.pairs.map((pair) => ({
            kind: pair.kind,
            ...(pair.reason ? { reason: pair.reason } : {}),
            sources: [
              agentSummaryOfRow(pair.sources[0]),
              agentSummaryOfRow(pair.sources[1]),
            ] as const,
            keptByDefault: pair.keptByDefault,
          })),
          pairsTotal: found.pairsTotal,
          merges: found.merges.map((merge) => ({
            mergeId: merge.mergeId,
            mergedAt: merge.mergedAt,
            survivorId: merge.keptSourceId,
            mergedSourceId: merge.mergedSourceId,
            mergedTitle: merge.mergedTitle,
            keptDifferent: merge.keptDifferent,
            undo: merge.undo,
          })),
          mergesTotal: found.mergesTotal,
          nextMergeOffset: next(found.mergeOffset, found.merges.length, found.mergesTotal),
          ...(found.damagedReceipts ? { damagedReceipts: found.damagedReceipts } : {}),
        },
      };
    }
    if (input.citationStyles !== undefined && store.kind !== "whole-library") {
      const query = input.citationStyles;
      const deps = yield* citationStyleDependencies;
      const found = yield* attempt(() =>
        searchCitationStyles(
          { root: nestedLocation(store.root)?.owner ?? store.root, query },
          deps,
        ),
      );
      // Total counts this project's sources: its pins on a library, its records otherwise.
      const total = library
        ? (yield* attempt(() => projectPinsByLibraryId(library))).size
        : (yield* attempt(() => listScientSourceRecords(root))).length;
      return {
        records: [],
        total,
        nextOffset: null,
        citationStyle: agentCitationStyle(found.current),
        citationStyles: found.results,
        ...(found.catalogueMessage ? { catalogueMessage: found.catalogueMessage } : {}),
      };
    }
    // A read on a computer with no library yet still lists the project's pins from snapshots.
    const readable = store.kind === "project" || store.exists;
    const listsPins = library !== null && !input.inTrash && input.scope !== "library";
    const trash =
      input.inTrash && readable
        ? new Map(
            // As the panel's Trash: a copy a merge took away is that merge's Undo, not a removal.
            (yield* attempt(() => readScientSourcesRemovedByPerson(root))).map((entry) => [
              entry.record.sourceId,
              entry,
            ]),
          )
        : input.inTrash
          ? new Map<string, Awaited<ReturnType<typeof readScientSourcesRemovedByPerson>>[number]>()
          : null;
    const tree = library
      ? yield* childProjectsOf(library.root, input).pipe(
          Effect.flatMap((children) => attempt(() => readLibraryTree(library.root, children))),
        )
      : null;
    const libraryRecords =
      library?.exists && listsPins
        ? yield* attempt(() => listScientSourceRecords(library.library))
        : [];
    const branch =
      library && tree && listsPins && input.includeSublibraries
        ? yield* attempt(() => branchPapers(library, tree, libraryRecords))
        : null;
    const pinnedWorks =
      listsPins && library
        ? (branch?.works ??
          distinctPinnedWorks(
            yield* attempt(() =>
              listProjectPinnedWorks(
                library,
                "agent",
                new Map(libraryRecords.map((record) => [record.sourceId, record])),
              ),
            ),
          ))
        : null;
    const records = trash
      ? [...trash.values()].map((entry) => entry.record)
      : pinnedWorks
        ? pinnedWorks.map((work) => work.record)
        : readable
          ? yield* attempt(() => listScientSourceRecords(root))
          : [];
    const pins =
      library && !pinnedWorks ? yield* attempt(() => projectPinsByLibraryId(library)) : null;
    const fromSnapshot = new Set(
      (pinnedWorks ?? []).flatMap((work) =>
        work.from === "snapshot" ? [work.record.sourceId] : [],
      ),
    );
    const categories = readable ? yield* attempt(() => readScientSourceCategories(root)) : {};
    const categorized = (record: (typeof records)[number]) => {
      const category = scientSourceCategorySummaryFor(record, categories);
      return category ? { ...record, categories: category } : record;
    };
    const all = records.map(categorized);
    const narrowsByOrganization =
      input.collectionId !== undefined || input.savedSearchId !== undefined;
    const organization =
      narrowsByOrganization && readable
        ? yield* attempt(() => readScientSourcesOrganization(root))
        : { collections: [], savedSearches: [] };
    const saved = input.savedSearchId
      ? organization.savedSearches.find((search) => search.searchId === input.savedSearchId)
      : undefined;
    if (input.savedSearchId && !saved) {
      return yield* toolError("not-found", "The saved search was not found in this project.");
    }
    const filters: ReadonlyArray<ScientSourceFilter> = [
      ...(saved ? [saved.filter] : []),
      {
        ...(input.query ? { text: input.query } : {}),
        ...(input.tags ? { tags: input.tags } : {}),
        ...(input.collectionId ? { collectionId: input.collectionId } : {}),
        ...(input.type ? { type: input.type } : {}),
        ...(input.hasPdf !== undefined ? { hasPdf: input.hasPdf } : {}),
        ...(input.studyDesign ? { studyDesign: input.studyDesign } : {}),
        ...(input.topic ? { topic: input.topic } : {}),
      },
    ];
    const predicates = filters.map((filter) => compileScientSourceFilter(filter, organization));
    const readingMatches = (record: (typeof all)[number]) => {
      if (input.readingStatus === undefined && input.starred === undefined) return true;
      const state = scientSourceReadingState(record);
      return (
        state !== null &&
        (input.readingStatus === undefined || state.readingStatus === input.readingStatus) &&
        (input.starred === undefined || state.starred === input.starred)
      );
    };
    const matches = (record: (typeof all)[number]) =>
      predicates.every((matchesFilter) => matchesFilter(record)) && readingMatches(record);
    const matching = all.filter(matches);
    // What the same request finds in the whole Library, so an empty project never reads as an
    // empty Library.
    if (withoutList)
      return {
        warning: NOT_SET_UP,
        records: [],
        total: 0,
        libraryTotal: matching.length,
        nextOffset: null,
      };
    // A collection or saved search belongs to the store that holds it, so it counts nothing beside.
    const beside =
      input.scope === undefined && !input.inTrash && !narrowsByOrganization
        ? yield* libraryBeside(store)
        : null;
    const besideRecords = beside
      ? yield* attempt(async () => {
          const theirs = await readScientSourceCategories(beside.store);
          return (await listScientSourceRecords(beside.store)).map((record) => {
            const category = scientSourceCategorySummaryFor(record, theirs);
            return category ? { ...record, categories: category } : record;
          });
        })
      : null;
    const libraryTotal =
      library && listsPins
        ? libraryRecords.filter((record) => matches(categorized(record))).length
        : besideRecords
          ? besideRecords.filter(matches).length
          : null;
    // The public schema rejects invalid values. Clamp here as a second
    // boundary so internal callers cannot accidentally create an unbounded
    // model payload by bypassing MCP decoding.
    const offset = Math.max(0, input.offset ?? 0);
    const limit = Math.min(50, Math.max(1, input.limit ?? 25));
    const page = matching.slice(offset, offset + limit);
    const move = store.kind === "whole-library" ? null : yield* libraryMoveNotice(store.root);
    const snapshotIds = new Set(
      page.flatMap((record) => (fromSnapshot.has(record.sourceId) ? [record.sourceId] : [])),
    );
    const libraryMatches =
      library && snapshotIds.size > 0
        ? yield* attempt(() => libraryPinMatches(library, snapshotIds))
        : new Map<string, ScientSourceLibraryMatch>();
    const pinOf = (sourceId: string) => (pins ? pins.get(sourceId) : undefined);
    const listedHere = (sourceId: string) =>
      branch?.memberships.get(sourceId)?.some((node) => node.id === tree?.here) ?? false;
    const listsHolding = (sourceId: string) => {
      const nodes = branch?.memberships.get(sourceId) ?? [];
      const projectIds = [...new Set(nodes.flatMap((node) => node.projectId ?? []))];
      return {
        libraryIds: nodes.flatMap((node) => (node.projectId === undefined ? [node.id] : [])),
        ...(projectIds.length ? { projectIds } : {}),
      };
    };
    const citationKeyOf = (record: (typeof page)[number]) =>
      branch && !listedHere(record.sourceId)
        ? undefined
        : (pinOf(record.sourceId)?.citationKey ?? record.citationKey);
    const warning = branch?.warning ?? tree?.issues.map((issue) => issue.message).join(" ") ?? "";
    const libraries = (tree?.nodes ?? []).flatMap(({ root: _root, projectId, ...node }) =>
      projectId === undefined && node.id !== "." ? [node] : [],
    );
    const projectsInside = [
      ...new Map(
        (tree?.nodes ?? []).flatMap((node) =>
          node.projectId !== undefined && node.id === childProjectNodeId(node.projectId)
            ? [[node.projectId, { projectId: node.projectId, title: node.name }] as const]
            : [],
        ),
      ).values(),
    ];
    return {
      ...(warning ? { warning } : {}),
      ...(libraries.length ? { libraries } : {}),
      ...(projectsInside.length ? { projects: projectsInside } : {}),
      records: page.map((record) => ({
        sourceId: record.sourceId,
        revision: record.revision,
        ...(citationKeyOf(record) ? { citationKey: citationKeyOf(record)! } : {}),
        type: record.type,
        title: record.title,
        creator: creatorName(record),
        issuedYear: record.issuedYear,
        containerTitle: record.containerTitle,
        doi: doiValue(record),
        hasPdf: record.attachments.some((attachment) => attachment.kind === "pdf"),
        addedBy: record.origin?.actor ?? "user",
        ...(record.verification ? { verification: record.verification.state } : {}),
        ...(record.editorialStatus && record.editorialStatus.state !== "none"
          ? { editorialStatus: record.editorialStatus.state }
          : {}),
        ...(trash?.has(record.sourceId)
          ? {
              removalId: scientSourceRemovalId(trash.get(record.sourceId)!),
              removedAt: trash.get(record.sourceId)!.removedAt,
              removedBy: trash.get(record.sourceId)!.removedBy,
            }
          : {}),
        ...(record.tags.length > 0 ? { tags: record.tags } : {}),
        ...("categories" in record && record.categories.studyDesign
          ? { studyDesign: record.categories.studyDesign }
          : {}),
        ...("categories" in record && record.categories.topics
          ? { topics: record.categories.topics.map((topic) => topic.name) }
          : {}),
        ...(library
          ? {
              pinned: branch
                ? listedHere(record.sourceId)
                : pinnedWorks !== null || pinOf(record.sourceId) !== undefined,
            }
          : {}),
        ...(branch ? listsHolding(record.sourceId) : {}),
        ...(fromSnapshot.has(record.sourceId) ? { fromSnapshot: true } : {}),
        ...(libraryMatches.has(record.sourceId)
          ? { libraryMatch: libraryMatches.get(record.sourceId)! }
          : {}),
        ...(store.kind === "project" ? null : scientSourceReadingState(record)),
      })),
      total: matching.length,
      ...(libraryTotal === null ? {} : { libraryTotal }),
      ...(move ? { move } : {}),
      nextOffset: offset + page.length < matching.length ? offset + page.length : null,
    };
  },
);

export const readScientSourceCollectionsForInvocation = Effect.fn(
  "ScientSourcesToolkit.collections",
)(function* () {
  const store = yield* resolveReadableStore();
  const root = store.store;
  if (store.kind !== "project" && !store.exists) {
    return { collections: [], savedSearches: [], tags: [], studyDesigns: [], topics: [] };
  }
  const records = yield* attempt(() => listScientSourceRecords(root));
  const organization = yield* attempt(() =>
    readScientSourcesOrganization(root, new Set(records.map((record) => record.sourceId))),
  );
  const categories = yield* attempt(() => readScientSourceCategories(root));
  // A collection's count is what `list` shows with it: this project's papers, unless scope library.
  const here =
    store.kind === "library" ? yield* attempt(() => projectPinsByLibraryId(store)) : null;
  const counts = scientSourceCategoryCounts(
    records.map((record) => {
      const category = scientSourceCategorySummaryFor(record, categories);
      return category ? { categories: category } : {};
    }),
  );
  const categorizing = records.filter(
    (record) =>
      scientSourceCategoryBasis(record.identifiers) !== null &&
      !currentScientSourceCategories(record, categories),
  ).length;
  return {
    collections: organization.collections.map((collection) => ({
      collectionId: collection.collectionId,
      name: collection.name,
      ...(collection.parentCollectionId
        ? { parentCollectionId: collection.parentCollectionId }
        : {}),
      sourceCount: here
        ? collection.sourceIds.filter((sourceId) => here.has(sourceId)).length
        : collection.sourceIds.length,
      ...(here ? { librarySourceCount: collection.sourceIds.length } : {}),
    })),
    savedSearches: organization.savedSearches.map(({ searchId, name, filter }) => ({
      searchId,
      name,
      filter,
    })),
    tags: scientSourceTagCounts(records).slice(0, 200),
    studyDesigns: counts.studyDesigns,
    topics: counts.topics.slice(0, 200),
    ...(categorizing > 0 ? { categorizing } : {}),
    ...(organization.issue ? { message: organization.issue } : {}),
  };
});

export const organizeScientSourcesForInvocation = Effect.fn("ScientSourcesToolkit.organize")(
  function* (input: Destination & { readonly change: ScientSourcesOrganizeAction }) {
    const store = yield* resolveScientSourcesStore("write", input);
    return yield* attempt(() =>
      organizeSources({ root: store.store, change: input.change, actor: "agent" }),
    );
  },
);

type LibraryOrganizeChange = Exclude<
  ScientSourcesLibraryOrganizeAction,
  ScientSourcesOrganizeAction | LibraryCopyChange
>;

const isLibraryOrganizeChange = (
  change: ScientSourcesLibraryOrganizeAction,
): change is LibraryOrganizeChange =>
  change.action === "promote-library" ||
  change.action === "move-papers" ||
  change.action === "edit-library" ||
  change.action === "pin" ||
  change.action === "unpin" ||
  change.action === "merge" ||
  change.action === "undo-merge" ||
  change.action === "mark-distinct" ||
  change.action === "clear-distinct" ||
  change.action === "move-back" ||
  change.action === "dismiss-move-summary" ||
  change.action === "restore-pre-move" ||
  change.action === "export-package" ||
  change.action === "import-package" ||
  change.action === "undo-import" ||
  change.action === "list-package-imports" ||
  isPinRepairAction(change);

type LibraryCopyChange = Extract<
  ScientSourcesLibraryOrganizeAction,
  {
    readonly action:
      | "back-up-library"
      | "restore-library"
      | "put-back-library"
      | "cancel-restore"
      | "add-from-library"
      | "undo-join";
  }
>;

const isLibraryCopyChange = (
  change: ScientSourcesLibraryOrganizeAction,
): change is LibraryCopyChange =>
  change.action === "back-up-library" ||
  change.action === "restore-library" ||
  change.action === "put-back-library" ||
  change.action === "cancel-restore" ||
  change.action === "add-from-library" ||
  change.action === "undo-join";

const CANCEL_OUTCOMES = {
  cancelled: "restore-cancelled",
  "nothing-waiting": "nothing-waiting",
  begun: "restore-begun",
  another: "another-restore",
  preparing: "restore-preparing",
  failed: "restore-failed",
} as const;

/** A restore request needs write access but resolves only the Library's folder, as the panel's. */
const requestLibraryRestore = Effect.fn("ScientSourcesToolkit.requestLibraryRestore")(function* (
  request: Parameters<typeof changeLibraryRestore>[1],
) {
  yield* requireSourcesWrite;
  const { library } = yield* resolveWholeLibrary("read");
  const outcome = yield* attempt(() => changeLibraryRestore(library.root, request, "agent"));
  return {
    library,
    outcome: outcome === "requested" ? ("restore-requested" as const) : CANCEL_OUTCOMES[outcome],
  };
});

/** Agents often write the home folder as "~"; the runners take absolute folders only. */
export const libraryCopyFolder = (folder: string, home = NodeOS.homedir()): string =>
  folder === "~"
    ? home
    : folder.startsWith("~/") || folder.startsWith("~\\")
      ? NodePath.join(home, folder.slice(2))
      : folder;

/** What the agent tells the user after starting one: these runs end later, or at the next start. */
const LIBRARY_COPY_MESSAGES = {
  "backup-started":
    "The backup runs on. scient_sources_list libraryCopies shows backup.state done with its path and counts, or failed with a reason.",
  "restore-requested":
    "Nothing changes now: Scient swaps in this Library when it next starts. Until then cancel-restore with libraryCopies.restore.restoreId stops it. Tell the user.",
  "restore-preparing":
    "A restore copy is still being made; libraryCopies.restore shows when it is ready. It applies when Scient next starts.",
  "join-undone":
    "Sources in joinUndone.leftSourceIds changed since the join (edited, starred, pinned, filed or highlighted), so they stay. Name them to the user; remove one only if the user asks.",
  "join-started":
    "Adding runs on. scient_sources_list libraryCopies shows join.state, and undo-join with its joinId takes it back.",
} as const;

const withMessage = <A extends { readonly outcome: string }>(changed: A) =>
  changed.outcome in LIBRARY_COPY_MESSAGES
    ? {
        ...changed,
        message: LIBRARY_COPY_MESSAGES[changed.outcome as keyof typeof LIBRARY_COPY_MESSAGES],
      }
    : changed;

/**
 * The whole Library's backup, restore and additions from another Library, by the runners the
 * panel uses. A restore never touches the Library or moves a project in: the swap waits for the
 * next start. Projects pick up an undone join through their normal refresh.
 */
const changeLibraryCopies = Effect.fn("ScientSourcesToolkit.libraryCopies")(function* (
  change: LibraryCopyChange,
) {
  const answer = <A extends { readonly outcome: string }>(
    library: ScientLibraryLocation,
    changed: A,
  ) =>
    attempt(() => readLibraryCopies(library.root)).pipe(
      Effect.map((libraryCopies) => ({ ...withMessage(changed), libraryCopies })),
    );
  switch (change.action) {
    case "restore-library":
    case "put-back-library":
    case "cancel-restore": {
      const { library, outcome } = yield* requestLibraryRestore(
        change.action === "restore-library"
          ? { action: "prepare", fromFolder: libraryCopyFolder(change.fromFolder) }
          : change.action === "put-back-library"
            ? { action: "put-back", folder: libraryCopyFolder(change.folder) }
            : { action: "cancel", restoreId: change.restoreId },
      );
      return yield* answer(library, { outcome });
    }
    case "back-up-library": {
      const { library } = yield* resolveWholeLibrary("write");
      return yield* answer(
        library,
        startLibraryBackup(library, libraryCopyFolder(change.inFolder)),
      );
    }
    case "add-from-library": {
      const { library } = yield* resolveWholeLibrary("write");
      return yield* answer(
        library,
        startLibraryJoin(library, libraryCopyFolder(change.fromFolder), "agent"),
      );
    }
    case "undo-join": {
      const { library } = yield* resolveWholeLibrary("write");
      const undone = yield* attempt(() => undoLibraryJoin(library, change.joinId, "agent"));
      return yield* answer(library, undone);
    }
  }
});

/** Library mode's organize: collections and saved searches, plus pins and merges. */
export const organizeLibrarySourcesForInvocation = Effect.fn(
  "ScientSourcesToolkit.organizeLibrary",
)(function* (input: {
  readonly libraryId?: string;
  readonly projectId?: string;
  readonly change: ScientSourcesLibraryOrganizeAction;
}) {
  const { change } = input;
  if (isLibraryCopyChange(change)) return yield* changeLibraryCopies(change);
  if (!isLibraryOrganizeChange(change)) {
    return yield* organizeScientSourcesForInvocation({ ...input, change });
  }
  const store = yield* resolveScientSourcesStore(
    change.action === "list-package-imports" ? "read" : "write",
    input,
  );
  if (store.kind !== "library") {
    // Served from its own folder: not moved yet or already moved back, so nothing to move back.
    if (change.action === "move-back") return { outcome: "not-moved" as const };
    if (change.action === "restore-pre-move") return yield* restorePreMove(store.root, change);
    return yield* toolError("operation-failed", "Pins and merges need the personal Library.");
  }
  if (
    change.action === "edit-library" ||
    change.action === "move-papers" ||
    change.action === "promote-library"
  ) {
    const result = yield* attempt(() => organizeLibrarySources(store, { change }, "agent"));
    if (result.outcome !== "library-edited")
      return yield* toolError("operation-failed", "Could not update library.");
    return {
      outcome: "library-edited" as const,
      libraryId: result.libraryId,
      ...("promotedFolder" in result ? { promotedFolder: result.promotedFolder } : {}),
    };
  }
  return yield* changeLibraryPinsOrMerges(store, change);
});

const restorePreMove = (
  root: string,
  change: Extract<LibraryOrganizeChange, { readonly action: "restore-pre-move" }>,
) =>
  attempt(() =>
    restoreProjectPreMoveArchive({
      root,
      ...(change.archiveId ? { archiveId: change.archiveId } : {}),
      ...(change.abandon ? { abandon: true } : {}),
    }),
  );

const changeLibraryPinsOrMerges = Effect.fn("ScientSourcesToolkit.pinsAndMerges")(function* (
  store: ScientSourcesLibraryStore,
  change: Exclude<
    LibraryOrganizeChange,
    { readonly action: "edit-library" | "move-papers" | "promote-library" }
  >,
) {
  switch (change.action) {
    case "pin": {
      const sourceId = yield* sourceIdIn(store, change.sourceId);
      // A note goes to the pin `get` showed: the same key, or the same choice without one.
      const existing =
        change.note !== undefined || change.citationKey !== undefined
          ? yield* attempt(() =>
              projectPinOfLibrarySource(store, {
                sourceId,
                requestedId: change.sourceId,
                ...(change.citationKey !== undefined ? { citationKey: change.citationKey } : {}),
              }),
            )
          : null;
      if (change.citationKey !== undefined && !existing) {
        return { outcome: "not-pinned" as const };
      }
      if (existing) {
        if (change.note === undefined) {
          return { outcome: "existing" as const, pin: pinSummary(existing.pin) };
        }
        const noted = yield* attempt(() =>
          setScientProjectPinNote({
            projectRoot: store.root,
            citationKey: existing.pin.citationKey,
            note: change.note ?? null,
            base: change.noteBase ?? null,
            actor: "agent",
          }),
        );
        if (noted.outcome === "not-pinned") return { outcome: "not-pinned" as const };
        return {
          outcome: noted.outcome === "stale" ? ("stale" as const) : ("existing" as const),
          pin: pinSummary(noted.pin),
        };
      }
      const pinned = yield* attempt(() =>
        pinScientLibrarySource({
          projectRoot: store.root,
          library: store.library,
          sourceId,
          actor: "agent",
          ...(change.note !== undefined ? { note: change.note } : {}),
        }),
      );
      if (pinned.outcome === "not-found") return { outcome: "not-found" as const };
      const noted =
        pinned.outcome === "existing" && change.note !== undefined
          ? yield* attempt(() =>
              setScientProjectPinNote({
                projectRoot: store.root,
                citationKey: pinned.pin.citationKey,
                note: change.note ?? null,
                base: change.noteBase ?? null,
                actor: "agent",
              }),
            )
          : null;
      const pin = noted && noted.outcome !== "not-pinned" ? noted.pin : pinned.pin;
      if (pinned.outcome === "pinned") {
        yield* attempt(() => syncProjectBibliography(store, "agent"));
      }
      return {
        outcome:
          noted?.outcome === "stale"
            ? ("stale" as const)
            : pinned.outcome === "pinned"
              ? ("pinned" as const)
              : ("existing" as const),
        pin: pinSummary(pin),
      };
    }
    case "unpin": {
      const unpinned = yield* attempt(() => unpinProjectWork(store, change.citationKey, "agent"));
      if (unpinned.outcome === "not-pinned") return { outcome: "not-pinned" as const };
      return {
        outcome: "unpinned" as const,
        pin: pinSummary(unpinned.pin),
        ...(unpinned.alsoUnpinned.length > 0 ? { alsoUnpinned: unpinned.alsoUnpinned } : {}),
      };
    }
    case "merge": {
      const sourceIds = yield* Effect.forEach(change.sourceIds, (sourceId) =>
        sourceIdIn(store, sourceId),
      );
      const requested = change.survivorId ? yield* sourceIdIn(store, change.survivorId) : undefined;
      const [first, ...rest] = sourceIds;
      let survivorId = requested ?? first!;
      const merges: Array<{
        readonly mergeId: string;
        readonly survivorId: string;
        readonly mergedSourceId: string;
        readonly keptDifferent: ReadonlyArray<string>;
      }> = [];
      const others = (requested ? sourceIds : rest).filter((other) => other !== survivorId);
      let notMerged: ReadonlyArray<string> = [];
      for (const [index, other] of others.entries()) {
        const merged = yield* attempt(() =>
          mergeScientLibrarySources({
            library: store.library,
            sourceIds: [survivorId, other],
            ...(requested ? { survivorId } : {}),
            actor: "agent",
          }),
        ).pipe(
          // Earlier merges of this call have landed: report them and their undo IDs.
          Effect.catch((error) =>
            merges.length > 0 ? Effect.succeed({ outcome: "failed" as const }) : Effect.fail(error),
          ),
        );
        if (merged.outcome === "not-found" || merged.outcome === "failed") {
          if (merges.length === 0) return { outcome: "not-found" as const };
          notMerged = others.slice(index);
          break;
        }
        if (merged.outcome === "already-merged") continue;
        survivorId = merged.merge.survivorId;
        merges.push({
          mergeId: merged.merge.mergeId,
          survivorId: merged.merge.survivorId,
          mergedSourceId: merged.merge.loserId,
          keptDifferent: merged.merge.conflicts.map((conflict) => conflict.field),
        });
      }
      if (merges.length === 0) return { outcome: "already-merged" as const, survivorId };
      yield* afterLibraryChange(store, [survivorId]);
      return {
        outcome: "merged" as const,
        survivorId,
        merges,
        ...(notMerged.length > 0 ? { notMerged } : {}),
        ...(yield* reachOf(store, survivorId).pipe(Effect.orElseSucceed(() => ({})))),
      };
    }
    case "undo-merge": {
      const undone = yield* attempt(() =>
        undoScientLibraryMerge({ library: store.library, mergeId: change.mergeId, actor: "agent" }),
      );
      if (undone.outcome !== "undone") return { outcome: undone.outcome };
      yield* afterLibraryChange(store, [undone.survivor.sourceId, undone.loser.sourceId]);
      return {
        outcome: "undone" as const,
        survivorId: undone.survivor.sourceId,
        unrevertedFields: undone.unrevertedFields,
      };
    }
    case "mark-distinct":
    case "clear-distinct": {
      const sourceIds = [
        yield* sourceIdIn(store, change.sourceIds[0]!),
        yield* sourceIdIn(store, change.sourceIds[1]!),
      ] as const;
      if (change.action === "mark-distinct") {
        if (!(yield* attempt(() => bothInLibrary(store, sourceIds)))) {
          return { outcome: "not-found" as const };
        }
        return yield* attempt(() =>
          markScientLibrarySourcesDistinct({ library: store.library, sourceIds, actor: "agent" }),
        );
      }
      const cleared = yield* attempt(() =>
        clearScientLibrarySourcesDistinct({ library: store.library, sourceIds }),
      );
      return { outcome: cleared.outcome === "cleared" ? cleared.outcome : ("unchanged" as const) };
    }
    case "move-back":
      return moveBackResult(
        yield* attempt(() =>
          moveProjectBackIntoProject({ root: store.root, library: store.library, actor: "agent" }),
        ),
      );
    case "dismiss-move-summary":
      return {
        outcome: yield* attempt(() =>
          dismissScientLibraryMoveSummary({ library: store.library, projectRoot: store.root }),
        ),
      };
    case "link-pin":
    case "unlink-pin":
    case "keep-pin-separate":
    case "clear-pin-separate":
      return yield* attempt(() => repairLibraryPin(store, change, "agent"));
    case "restore-pre-move":
      return yield* restorePreMove(store.root, change);
    case "export-package":
      return yield* attempt(() => exportLibraryProjectPackage(store, change));
    case "import-package":
      return yield* attempt(() => importLibraryProjectPackage(store, change, "agent"));
    case "list-package-imports":
      return yield* attempt(() => listLibraryProjectPackageImports(store));
    case "undo-import":
      return yield* attempt(() => undoLibraryProjectPackageImport(store, change, "agent"));
  }
});

const pinSummary = (pin: {
  readonly citationKey: string;
  readonly sourceId: string;
  readonly note?: string;
}) => ({
  citationKey: pin.citationKey,
  sourceId: pin.sourceId,
  ...(pin.note !== undefined ? { note: pin.note } : {}),
});

export const bulkUpdateScientSourcesForInvocation = Effect.fn("ScientSourcesToolkit.bulkUpdate")(
  function* (input: { readonly change: ScientSourcesBulkRequestChange }) {
    const store = yield* resolveScientSourcesStore("write");
    const root = store.root;
    const change =
      store.kind === "library" && "sourceIds" in input.change
        ? {
            ...input.change,
            sourceIds: yield* Effect.forEach(input.change.sourceIds, (sourceId) =>
              sourceIdIn(store, sourceId),
            ),
          }
        : input.change;
    const result = yield* attempt(() =>
      bulkUpdateSources({ root: store.store, change, actor: "agent" }),
    );
    // A type change, or the undo of one, changes what pin and review snapshots hold.
    if ("type" in change || "undoBatchId" in change) {
      yield* afterLibraryChange(
        store,
        result.sources.flatMap((entry) => (entry.outcome === "updated" ? [entry.sourceId] : [])),
      );
    }
    // Store messages for a failed source may name host paths; keep them out of model output.
    return {
      ...result,
      sources: result.sources.map((entry) =>
        entry.message &&
        (entry.message.includes(root) ||
          (store.kind === "library" && entry.message.includes(store.library.root)) ||
          /[\\/]\.scient[\\/]/u.test(entry.message))
          ? { ...entry, message: "The source could not be updated." }
          : entry,
      ),
    };
  },
);

export const getScientSourceForInvocation = Effect.fn("ScientSourcesToolkit.get")(
  function* (input: {
    readonly libraryId?: string;
    readonly projectId?: string;
    readonly sourceId: string;
    readonly citationKey?: string;
    readonly uses?: boolean;
  }) {
    const store = yield* resolveStoreHolding(input, input.sourceId);
    const root = store.store;
    const works =
      store.kind === "library"
        ? yield* attempt(() =>
            listScientProjectPinnedWorks({
              projectRoot: store.root,
              library: store.exists ? store.library : null,
            }),
          )
        : [];
    const matchingWorks = works.filter(
      (entry) => input.citationKey === undefined || entry.citationKey === input.citationKey,
    );
    const work =
      matchingWorks.find((entry) => entry.projectSourceId === input.sourceId) ??
      matchingWorks.find(
        (entry) => entry.from === "library" && entry.record.sourceId === input.sourceId,
      );
    const sourceId = work?.record.sourceId ?? (yield* sourceIdIn(store, input.sourceId));
    const record =
      work?.record ??
      (store.kind !== "project" && !store.exists
        ? null
        : yield* attempt(() => readScientSourceRecord(root, sourceId)));
    if (!record) return yield* toolError("not-found", "The source was not found in this project.");
    const fromSnapshot = work?.from === "snapshot";
    const revisions = fromSnapshot
      ? []
      : yield* attempt(() => listScientSourceRevisions(root, sourceId));
    const pinned =
      store.kind === "library"
        ? yield* attempt(() =>
            projectPinOfLibrarySource(store, {
              sourceId,
              requestedId: input.sourceId,
              ...(input.citationKey !== undefined ? { citationKey: input.citationKey } : {}),
            }),
          )
        : null;
    const pin = pinned?.pin;
    const noteHistory =
      store.kind === "library" && (work || pin)
        ? yield* attempt(() =>
            readScientProjectPinNoteHistory({
              projectRoot: store.root,
              citationKey: work?.citationKey ?? pin!.citationKey,
            }),
          )
        : null;
    const categories = fromSnapshot
      ? null
      : currentScientSourceCategories(
          record,
          yield* attempt(() => readScientSourceCategories(root)),
        );
    const uses =
      input.uses && store.kind !== "whole-library"
        ? yield* attempt(() =>
            store.kind === "library"
              ? listSourceUses({
                  root: store.root,
                  library: store.exists ? store.library : null,
                  sourceId,
                })
              : listProjectSourceUses({ root: store.root, sourceId }),
          )
        : null;
    // Only after a merge Undo replaced this project's saved details; absent otherwise.
    const keptId =
      fromSnapshot && store.kind === "library" && store.exists && work
        ? resolveScientLibraryAlias(
            yield* attempt(() => readScientLibraryAliases(store.library)),
            work.projectSourceId,
          )
        : sourceId;
    const kept =
      store.kind === "library"
        ? yield* attempt(() =>
            keptCopiesOf(
              store,
              keptId,
              record,
              fromSnapshot && work ? { citationKey: work.citationKey } : undefined,
            ),
          )
        : {};
    const maximumAbstractCharacters = 50_000;
    const abstract = record.abstract;
    const abstractTruncated = abstract !== null && abstract.length > maximumAbstractCharacters;
    return {
      ...record,
      abstract: abstractTruncated ? abstract.slice(0, maximumAbstractCharacters) : abstract,
      abstractTruncated,
      // My note is private: shown only to a caller that may also change it.
      note: store.kind !== "project" && !(yield* holdsSourcesWrite) ? null : (record.note ?? null),
      revisions: revisions ?? [],
      ...kept,
      ...(categories
        ? {
            categories: {
              ...(categories.studyDesign ? { studyDesign: categories.studyDesign } : {}),
              ...(categories.publicationTypes
                ? { publicationTypes: categories.publicationTypes }
                : {}),
              ...(categories.topics ? { topics: categories.topics } : {}),
              checkedAt: categories.checkedAt,
            },
          }
        : {}),
      attachments: record.attachments.map(
        ({
          attachmentId,
          kind,
          fileName,
          mediaType,
          sha256,
          byteLength,
          importedAt,
          retrieval,
        }) => ({
          attachmentId,
          kind,
          fileName,
          mediaType,
          sha256,
          byteLength,
          importedAt,
          ...(retrieval ? { retrieval } : {}),
        }),
      ),
      ...(store.kind === "library"
        ? {
            pinned: work !== undefined || pin !== undefined,
            fromSnapshot,
            ...(work
              ? { citationKey: work.citationKey, projectNote: work.projectNote }
              : pin
                ? { citationKey: pin.citationKey, projectNote: pin.note ?? null }
                : {}),
            ...(pinned && pinned.alsoCitedAs.length > 0 ? { alsoCitedAs: pinned.alsoCitedAs } : {}),
            ...(noteHistory && noteHistory.length > 1
              ? {
                  projectNoteHistory: noteHistory.map(({ note, at, by }) => ({
                    note,
                    at,
                    ...(by ? { by } : {}),
                  })),
                }
              : {}),
            ...scientSourceReadingState(record),
          }
        : {}),
      ...(uses ? { uses } : {}),
    };
  },
);

export const updateScientSourceNoteForInvocation = Effect.fn("ScientSourcesToolkit.updateNote")(
  function* (input: {
    readonly sourceId: string;
    readonly expectedRevision: number;
    readonly note: string | null;
  }) {
    const store = yield* resolveScientSourcesStore("write");
    const root = store.store;
    const sourceId = yield* sourceIdIn(store, input.sourceId);
    const current = yield* attempt(() => readScientSourceRecord(root, sourceId));
    if (!current) return yield* toolError("not-found", "The source was not found in this project.");
    const result = yield* attempt(() =>
      updateSourceNote({
        root,
        sourceId,
        expectedRevision: input.expectedRevision,
        note: input.note,
        actor: "agent",
      }),
    );
    return {
      outcome: result.outcome,
      sourceId: result.record.sourceId,
      revision: result.record.revision,
      note: result.record.note ?? null,
      ...(yield* reachOf(store, sourceId)),
    };
  },
);

export const updateScientSourceForInvocation = Effect.fn("ScientSourcesToolkit.update")(function* (
  input: Destination & {
    readonly sourceId: string;
    readonly expectedRevision: number;
    readonly metadata: ScientSourceEditableMetadata;
    readonly allowPossibleMetadataMatch?: boolean;
  },
) {
  const store = yield* resolveScientSourcesStore("write", input);
  if (store.kind === "library") return yield* updateLibrarySource(store, input);
  const { root } = store;
  const citationKey = input.metadata.citationKey?.trim();
  if (citationKey) {
    const records = yield* attempt(() => listScientSourceRecords(root));
    const current = records.find((record) => record.sourceId === input.sourceId);
    const message =
      current?.citationKey === citationKey
        ? null
        : citationKeyValidationMessage(citationKey, takenCitationKeys(records, input.sourceId));
    if (message) return yield* toolError("operation-failed", message);
  }
  const result = yield* attempt(() =>
    updateScientSource({
      root,
      sourceId: input.sourceId,
      expectedRevision: input.expectedRevision,
      metadata: input.metadata,
      allowPossibleMetadataMatch: input.allowPossibleMetadataMatch ?? false,
      actor: "agent",
    }),
  );
  return {
    outcome: result.outcome,
    sourceId: result.record.sourceId,
    revision: result.record.revision,
    duplicate: result.duplicate,
    validationIssues: result.validationIssues,
    ...(result.citationKeyRenamedIn ? { citationKeyRenamedIn: result.citationKeyRenamedIn } : {}),
    ...(result.citationKeyRenameSkipped
      ? { citationKeyRenameSkipped: result.citationKeyRenameSkipped }
      : {}),
  };
});

/**
 * Library mode: metadata as in project mode, and the person's reading state. Reading state
 * alone changes no revision, so it is not checked against `expectedRevision`.
 */
const updateLibrarySourceForInvocation = Effect.fn("ScientSourcesToolkit.updateInLibrary")(
  function* (input: {
    readonly libraryId?: string;
    readonly projectId?: string;
    readonly sourceId: string;
    readonly expectedRevision: number;
    readonly metadata?: ScientSourceEditableMetadata;
    readonly allowPossibleMetadataMatch?: boolean;
    readonly readingStatus?: ScientSourceReadingStatus;
    readonly starred?: boolean;
  }) {
    const { metadata, readingStatus, starred } = input;
    if (metadata === undefined && readingStatus === undefined && starred === undefined) {
      return yield* toolError("operation-failed", "Give metadata, readingStatus or starred.");
    }
    const store = yield* resolveScientSourcesStore("write", input);
    if (store.kind !== "library") {
      if (metadata === undefined) {
        return yield* toolError("operation-failed", "Reading state needs the personal Library.");
      }
      return yield* updateScientSourceForInvocation({ ...input, metadata });
    }
    const edited = metadata ? yield* updateLibrarySource(store, { ...input, metadata }) : null;
    // A refused edit changes nothing, reading state included.
    if (edited && (edited.outcome === "stale" || edited.outcome === "duplicate")) return edited;
    const reading =
      readingStatus !== undefined || starred !== undefined
        ? (yield* attempt(() =>
            setLibraryReadingState(store, {
              sourceIds: [input.sourceId],
              ...(readingStatus ? { readingStatus } : {}),
              ...(starred !== undefined ? { starred } : {}),
            }),
          ).pipe(
            Effect.mapError((error) =>
              edited?.outcome === "updated"
                ? toolError(
                    "operation-failed",
                    `The metadata was updated (revision ${edited.revision}); the reading state was not. Set it again.`,
                  )
                : error,
            ),
          )).sources[0]!
        : null;
    if (reading?.outcome === "not-found" && !edited) {
      return yield* toolError("not-found", "The source was not found in this project.");
    }
    const state =
      reading && reading.outcome !== "not-found"
        ? { readingStatus: reading.readingStatus, starred: reading.starred }
        : {};
    if (edited) {
      return {
        ...edited,
        ...(edited.outcome === "unchanged" && reading?.outcome === "updated"
          ? { outcome: "updated" as const }
          : {}),
        ...state,
      };
    }
    const sourceId = yield* sourceIdIn(store, input.sourceId);
    const record = yield* attempt(() => readScientSourceRecord(store.library, sourceId));
    if (!record) return yield* toolError("not-found", "The source was not found in this project.");
    return {
      outcome: reading?.outcome === "updated" ? ("updated" as const) : ("unchanged" as const),
      sourceId,
      revision: record.revision,
      ...state,
    };
  },
);

/**
 * A library record edit. A new citationKey on a source pinned here renames this project's pin
 * and documents only; the record's preferred key changes only for a source not pinned here.
 */
const updateLibrarySource = Effect.fn("ScientSourcesToolkit.updateLibrary")(function* (
  store: ScientSourcesLibraryStore,
  input: {
    readonly sourceId: string;
    readonly expectedRevision: number;
    readonly metadata: ScientSourceEditableMetadata;
    readonly allowPossibleMetadataMatch?: boolean;
  },
) {
  const sourceId = yield* sourceIdIn(store, input.sourceId);
  const pins = yield* attempt(() => projectPinsByLibraryId(store));
  const pin = pins.get(sourceId);
  const current = yield* attempt(() => readScientSourceRecord(store.library, sourceId));
  if (!current) return yield* toolError("not-found", "The source was not found in this project.");
  const requestedKey = input.metadata.citationKey?.trim();
  const renamesPin =
    pin !== undefined && requestedKey !== undefined && requestedKey !== pin.citationKey;
  if (renamesPin) {
    const message = citationKeyValidationMessage(
      requestedKey,
      takenCitationKeys([...pins.values()], pin.sourceId),
    );
    if (message) return yield* toolError("operation-failed", message);
  } else if (requestedKey && pin === undefined && requestedKey !== current.citationKey) {
    const records = yield* attempt(() => listScientSourceRecords(store.library));
    const message = citationKeyValidationMessage(
      requestedKey,
      takenCitationKeys(records, sourceId),
    );
    if (message) return yield* toolError("operation-failed", message);
  }
  // Without a key the store keeps the record's preferred key.
  const { citationKey: _projectKey, ...withoutKey } = input.metadata;
  const metadata = pin !== undefined ? withoutKey : input.metadata;
  // Found before the key changes, so a scan failure leaves the old key in place.
  const scan = renamesPin
    ? yield* attempt(() => scanCitationKeyRenameDocuments(store.root, "rename", pin.citationKey))
    : null;
  const result = yield* attempt(() =>
    updateScientSourceMetadata({
      root: store.library,
      sourceId,
      expectedRevision: input.expectedRevision,
      metadata,
      allowPossibleMetadataMatch: input.allowPossibleMetadataMatch ?? false,
      actor: "agent",
    }),
  );
  const accepted = result.outcome === "updated" || result.outcome === "unchanged";
  const renamed =
    renamesPin && accepted && pin && requestedKey && scan
      ? yield* attempt(async () => {
          const outcome = await renameScientProjectPinKey({
            projectRoot: store.root,
            citationKey: pin.citationKey,
            to: requestedKey,
          });
          if (outcome.outcome !== "renamed") return null;
          return renameCitationKeyInProject(store.root, pin.citationKey, requestedKey, scan);
        })
      : null;
  if (result.outcome === "updated" || renamed) {
    yield* afterLibraryChange(store, [sourceId]);
  }
  return {
    outcome: renamed && result.outcome === "unchanged" ? ("updated" as const) : result.outcome,
    sourceId: result.record.sourceId,
    revision: result.record.revision,
    duplicate: result.duplicate,
    validationIssues: result.validationIssues,
    ...(renamed ? { citationKeyRenamedIn: renamed.renamedIn } : {}),
    ...(renamed && renamed.skipped.length > 0 ? { citationKeyRenameSkipped: renamed.skipped } : {}),
    ...(yield* reachOf(store, sourceId)),
  };
});

export const removeScientSourceForInvocation = Effect.fn("ScientSourcesToolkit.remove")(
  function* (input: {
    readonly sourceId: string;
    readonly expectedRevision: number;
    readonly permanent?: boolean;
    readonly removalId?: string;
  }) {
    const store = yield* resolveScientSourcesStore("write");
    const root = store.store;
    if (input.permanent) {
      // The revision repeats when a paper deleted for good is imported again; a removal never does.
      const removalId = input.removalId;
      if (!removalId) {
        return yield* toolError(
          "operation-failed",
          "Pass the source's removalId from scient_sources_list inTrash to delete it for good.",
        );
      }
      const citing =
        store.kind === "library"
          ? yield* attempt(() =>
              projectsCitingRemoved(store, new Set([input.sourceId])).catch(
                () => new Map<string, ReadonlyArray<string>>(),
              ),
            )
          : null;
      const deleted = yield* attempt(() =>
        deleteTrashedScientSource({ root, sourceId: input.sourceId, removalId }),
      );
      const stillCitedBy = deleted.outcome === "deleted" ? citing?.get(input.sourceId) : undefined;
      return {
        outcome: deleted.outcome,
        sourceId: input.sourceId,
        revision: deleted.outcome === "stale" ? deleted.revision : null,
        ...(stillCitedBy ? { stillCitedBy } : {}),
      };
    }
    const sourceId = yield* sourceIdIn(store, input.sourceId);
    const reach = yield* reachOf(store, sourceId);
    const result = yield* attempt(() =>
      removeSource({
        root,
        sourceId,
        expectedRevision: input.expectedRevision,
        actor: "agent",
      }),
    );
    return {
      outcome: result.outcome,
      sourceId: result.sourceId,
      revision: result.revision,
      ...(result.restorable ? { restorable: true } : {}),
      ...reach,
    };
  },
);

export const restoreScientSourceForInvocation = Effect.fn("ScientSourcesToolkit.restore")(
  function* (input: { readonly sourceId: string; readonly citationKey?: string }) {
    const store = yield* resolveScientSourcesStore("write");
    const root = store.store;
    const result = yield* attempt(() =>
      restoreScientSource({ root, sourceId: input.sourceId, actor: "agent" }),
    );
    if (result.outcome === "restored") yield* afterLibraryChange(store, [result.sourceId]);
    return {
      outcome: result.outcome,
      sourceId: result.sourceId,
      revision: result.record?.revision ?? null,
      matchingSourceIds: result.matchingSourceIds,
    };
  },
);

export const revertScientSourceForInvocation = Effect.fn("ScientSourcesToolkit.revert")(
  function* (input: {
    readonly sourceId: string;
    readonly expectedRevision: number;
    readonly toRevision: number;
  }) {
    const store = yield* resolveScientSourcesStore("write");
    const root = store.store;
    const sourceId = yield* sourceIdIn(store, input.sourceId);
    const current = yield* attempt(() => readScientSourceRecord(root, sourceId));
    if (!current) return yield* toolError("not-found", "The source was not found in this project.");
    const result = yield* attempt(() =>
      revertScientSource({ root, ...input, sourceId, actor: "agent" }),
    );
    if (result.outcome === "reverted") yield* afterLibraryChange(store, [sourceId]);
    return {
      outcome: result.outcome,
      sourceId: result.record.sourceId,
      revision: result.record.revision,
      matchingSourceIds: result.matchingSourceIds,
      ...(yield* reachOf(store, sourceId)),
    };
  },
);

const IDENTIFIER_LIST_OPTIONS = new Set([
  "libraryId",
  "projectId",
  "identifierList",
  "enrich",
  "allowPossibleMetadataMatch",
]);

const addScientSourcesByIdentifierForInvocation = Effect.fn("ScientSourcesToolkit.addByIdentifier")(
  function* (input: ScientSourceAddInputType, identifierList: ReadonlyArray<string>) {
    const store = yield* resolveScientSourcesStore("write", input);
    const root = store.store;
    const extra = Object.keys(input).find((field) => !IDENTIFIER_LIST_OPTIONS.has(field));
    if (extra) {
      const message =
        "Give identifierList alone. Add a source from citation fields or a PDF in a separate call.";
      return {
        outcome: "invalid" as const,
        sourceId: null,
        revision: null,
        duplicate: { kind: "new" as const, matchingSourceIds: [], reason: message },
        validationIssues: [{ field: extra, message }],
      };
    }
    const resolveIdentifiers = yield* keyedBatchLookup(yield* SourceIdentifierBatchLookup);
    const observeImport = yield* makeSourceImportAnalytics("agent");
    const results = yield* attempt(() =>
      addScientSourcesByIdentifier(
        {
          root,
          entries: identifierList,
          actor: "agent",
          enrich: input.enrich ?? true,
          allowPossibleMetadataMatch: input.allowPossibleMetadataMatch ?? false,
          resolveIdentifiers,
        },
        observeImport,
      ),
    );
    const summary = summarizeIdentifierAdd(results);
    yield* pinAdded(
      store,
      results.map((item) =>
        item.outcome === "imported" || (item.outcome === "duplicate" && !item.possibleMatch)
          ? item.sourceId
          : null,
      ),
    );
    return {
      outcome: "batch" as const,
      sourceId: null,
      revision: null,
      duplicate: { kind: "new" as const, matchingSourceIds: [], reason: summary },
      validationIssues: [],
      results,
      message: summary,
    };
  },
);

export const addScientSourceForInvocation = Effect.fn("ScientSourcesToolkit.add")(function* (
  input: ScientSourceAddInputType,
) {
  if (input.identifierList) {
    return yield* addScientSourcesByIdentifierForInvocation(input, input.identifierList);
  }
  const store = yield* resolveScientSourcesStore("write", input);
  const root = store.store;
  const fromFields = candidateFromAgentInput(input);
  // Bare identifiers select and add as the identifier list does, with no type to invent.
  const identifierOnly = identifierOnlyInput(input);
  const bare = identifierOnly
    ? identifierOnlyCandidate(fromFields.candidate.identifiers, "agent")
    : null;
  const initialCandidate = bare
    ? { ...fromFields.candidate, sourceKey: bare.sourceKey, type: bare.type }
    : fromFields.candidate;
  const initialIssues = identifierOnly
    ? fromFields.validationIssues.filter((issue) => issue.field !== "customType")
    : fromFields.validationIssues;
  const pdfRelativePath = input.pdfRelativePath;
  const resolvedPdf = pdfRelativePath
    ? yield* attempt(() =>
        resolveScientSourceInputPdf(
          nestedLocation(store.root)?.owner ?? store.root,
          pdfRelativePath,
        ),
      )
    : null;
  const preparedPdf = resolvedPdf
    ? yield* attempt(() =>
        prepareAgentProjectPdf({
          sourceKey: initialCandidate.sourceKey,
          sourcePath: resolvedPdf.absolutePath,
          fileName: resolvedPdf.fileName,
        }),
      )
    : null;
  const candidate = preparedPdf
    ? mergePreparedAgentPdfCandidate(
        input,
        preparedPdf.candidate,
        initialCandidate,
        preparedPdf.expectedPdf.sha256,
      )
    : initialCandidate;
  const hasIdentifier = candidate.identifiers.length > 0;
  const hasDescriptiveIdentity =
    Boolean(candidate.title?.trim()) &&
    candidate.creators.length > 0 &&
    candidate.issuedYear !== null;
  const validationIssues = preparedPdf
    ? []
    : hasIdentifier || hasDescriptiveIdentity
      ? initialIssues
      : [
          ...initialIssues,
          {
            field: "identity",
            message: "Provide an identifier or a title, creator, and publication year.",
          },
        ];
  if (validationIssues.length > 0) {
    return {
      outcome: "invalid" as const,
      sourceId: null,
      revision: null,
      duplicate: {
        kind: "new" as const,
        matchingSourceIds: [],
        reason: "The source metadata did not pass validation.",
      },
      validationIssues,
    };
  }
  const selected = identifierOnly
    ? selectIdentifierCopy(
        yield* attempt(() => readScientSourceIntakeAssessor(root).catch(() => null)),
        candidate.identifiers,
        "agent",
      )
    : undefined;
  const resolveIdentifier = yield* keyedIdentifierLookup();
  const identifierResolution =
    identifierOnly && !selected
      ? yield* attempt(() => resolveIdentifier(candidate.identifiers))
      : null;
  if (
    identifierOnly &&
    !selected &&
    (!identifierResolution ||
      (identifierResolution.status === "unavailable" && !identifierResolution.catalogue))
  ) {
    const identifier = identifierResolution?.identifier ?? candidate.identifiers[0];
    const registry = identifier ? sourceIdentifierRegistryName(identifier) : "The registry";
    const message = `${registry} could not be reached, so nothing was added. Try again later.`;
    return {
      outcome: "unavailable" as const,
      sourceId: null,
      revision: null,
      duplicate: { kind: "new" as const, matchingSourceIds: [], reason: message },
      validationIssues,
      message,
    };
  }
  const observeImport = yield* makeSourceImportAnalytics("agent");
  const result = selected
    ? {
        outcome: "duplicate" as const,
        record: null,
        duplicate: {
          kind: "same-identifier" as const,
          matchingSourceIds: [selected.sourceId],
          reason: "A source with the same persistent identifier already exists.",
        },
      }
    : yield* attempt(() =>
        addAgentSource(
          {
            root,
            candidate,
            enrich: input.enrich ?? true,
            allowPossibleMetadataMatch: input.allowPossibleMetadataMatch ?? false,
            resolveIdentifier,
            ...(identifierResolution ? { identifierResolution } : {}),
            claimedTitle: input.title ?? null,
            ...(resolvedPdf
              ? {
                  pdfPath: resolvedPdf.absolutePath,
                  pdfFileName: resolvedPdf.fileName,
                  ...(preparedPdf ? { expectedPdf: preparedPdf.expectedPdf } : {}),
                }
              : {}),
          },
          observeImport,
        ),
      );
  if (result.outcome === "identifier-not-found" || result.outcome === "identifier-mismatch") {
    return {
      outcome: result.outcome,
      sourceId: null,
      revision: null,
      duplicate: { kind: "new" as const, matchingSourceIds: [], reason: result.message },
      validationIssues,
      ...(result.outcome === "identifier-mismatch" ? { resolved: result.resolved } : {}),
      message: result.message,
    };
  }
  const duplicateSourceId =
    result.record?.sourceId ?? result.duplicate.matchingSourceIds[0] ?? null;
  const duplicateRecord =
    result.record ??
    (duplicateSourceId
      ? yield* attempt(() => readScientSourceRecord(root, duplicateSourceId))
      : null);
  // A possible metadata match is not the same work, so it is not pinned for the person.
  const pinnedKeys = yield* pinAdded(store, [
    result.outcome === "imported" ||
    (result.outcome === "duplicate" && result.duplicate.kind !== "possible-metadata-match")
      ? duplicateSourceId
      : null,
  ]);
  const projectKey = duplicateSourceId ? pinnedKeys.get(duplicateSourceId) : undefined;
  return {
    outcome: result.outcome,
    sourceId: duplicateSourceId,
    revision: duplicateRecord?.revision ?? null,
    duplicate: result.duplicate,
    validationIssues,
    ...(projectKey ? { citationKey: projectKey } : {}),
    ...(duplicateRecord?.verification ? { verification: duplicateRecord.verification.state } : {}),
    ...(duplicateRecord?.editorialStatus && duplicateRecord.editorialStatus.state !== "none"
      ? {
          editorialStatus: duplicateRecord.editorialStatus.state,
          message: `The registry reports this work as ${EDITORIAL_WORDS[duplicateRecord.editorialStatus.state]}. Tell the user before relying on it.`,
        }
      : {}),
  };
});

const EDITORIAL_WORDS = {
  retracted: "retracted",
  withdrawn: "withdrawn",
  "expression-of-concern": "under an expression of concern",
  corrected: "corrected",
} as const;

const checkScientSourceForInvocation = Effect.fn("ScientSourcesToolkit.check")(function* (input: {
  readonly sourceId: string;
  readonly refresh?: boolean;
}) {
  const store = yield* resolveScientSourcesStore("write");
  const root = store.store;
  const sourceId = yield* sourceIdIn(store, input.sourceId);
  const current = yield* attempt(() => readScientSourceRecord(root, sourceId));
  if (!current) return yield* toolError("not-found", "The source was not found in this project.");
  const resolveIdentifier = yield* keyedIdentifierLookup();
  if (input.refresh) {
    const { refresh, registry } = yield* attempt(() =>
      refreshAndCheckSourceMetadata({
        root,
        sourceId,
        expectedRevision: current.revision,
        actor: "agent",
        resolveIdentifier,
      }),
    );
    if (refresh.outcome === "refreshed") yield* afterLibraryChange(store, [sourceId]);
    return {
      outcome: refresh.outcome,
      sourceId: refresh.record.sourceId,
      revision: refresh.record.revision,
      ...(registry ? { registry } : {}),
      ...(refresh.record.verification ? { verification: refresh.record.verification } : {}),
      ...(refresh.record.editorialStatus
        ? { editorialStatus: refresh.record.editorialStatus }
        : {}),
      changedFields: refresh.changedFields,
      ...(refresh.message ? { message: refresh.message } : {}),
    };
  }
  const result = yield* attempt(() =>
    checkSourceIdentifier({ root, sourceId, actor: "agent", resolveIdentifier }),
  );
  return {
    outcome: result.outcome,
    sourceId: result.record.sourceId,
    revision: result.record.revision,
    registry: result.registry,
    ...(result.record.verification ? { verification: result.record.verification } : {}),
    ...(result.record.editorialStatus ? { editorialStatus: result.record.editorialStatus } : {}),
  };
});

export const attachScientSourcePdfForInvocation = Effect.fn("ScientSourcesToolkit.attachPdf")(
  function* (input: {
    readonly sourceId: string;
    readonly expectedRevision: number;
    readonly pdfRelativePath: string;
  }) {
    const store = yield* resolveScientSourcesStore("write");
    const sourceId = yield* sourceIdIn(store, input.sourceId);
    const resolvedPdf = yield* attempt(() =>
      resolveScientSourceInputPdf(
        nestedLocation(store.root)?.owner ?? store.root,
        input.pdfRelativePath,
      ),
    );
    const result = yield* attempt(() =>
      attachSourcePdf({
        root: store.store,
        sourceId,
        expectedRevision: input.expectedRevision,
        pdfPath: resolvedPdf.absolutePath,
        fileName: resolvedPdf.fileName,
        actor: "agent",
      }),
    );
    return {
      outcome: result.outcome,
      sourceId: result.record.sourceId,
      revision: result.record.revision,
      ...(yield* reachOf(store, sourceId)),
    };
  },
);

export const detachScientSourcePdfForInvocation = Effect.fn("ScientSourcesToolkit.detachPdf")(
  function* (input: {
    readonly sourceId: string;
    readonly attachmentId: string;
    readonly expectedRevision: number;
  }) {
    const store = yield* resolveScientSourcesStore("write");
    const sourceId = yield* sourceIdIn(store, input.sourceId);
    const result = yield* attempt(() =>
      detachSourcePdf({ root: store.store, ...input, sourceId, actor: "agent" }),
    );
    return {
      outcome: result.outcome,
      sourceId: result.record?.sourceId ?? sourceId,
      attachmentId: result.attachmentId,
      revision: result.record?.revision ?? null,
      ...(yield* reachOf(store, sourceId)),
    };
  },
);

export const syncScientBibliographyForInvocation = Effect.fn("ScientSourcesToolkit.bibliography")(
  function* (input: {
    readonly libraryId?: string;
    readonly projectId?: string;
    readonly replaceEdited?: ReadonlyArray<"references.bib" | "references.json">;
    readonly importEdited?: ReadonlyArray<"references.bib" | "references.json">;
    readonly citationStyle?: string | null;
  }) {
    const store = yield* resolveScientSourcesStore("write", input);
    // The citation style is a project file, whichever store holds the sources.
    const root = nestedLocation(store.root)?.owner ?? store.root;
    const { citationStyle: styleId, ...files } = input;
    let style: ScientProjectCitationStyle;
    if (styleId === undefined) {
      style = yield* attempt(() => readProjectCitationStyle(root));
    } else {
      const deps = yield* citationStyleDependencies;
      const set = yield* attempt(() =>
        setProjectCitationStyle({ root, styleId, actor: "agent" }, deps),
      );
      if (set.error !== null) return yield* toolError("operation-failed", set.error);
      style = set.style;
    }
    if (store.kind === "library") {
      // Entries added to this project's file are meant for it, so they are always pinned here.
      if (files.importEdited && files.importEdited.length > 0) {
        const observeImport = yield* makeSourceImportAnalytics("agent");
        const status = yield* attempt(() =>
          syncManagedBibliographyWithImports(
            { root: store.root, library: store.library, ...files, actor: "agent" },
            observeImport,
          ),
        );
        return { ...status, citationStyle: agentCitationStyle(style) };
      }
      const status = yield* attempt(() =>
        syncPinnedBibliography({
          root: store.root,
          library: store.library,
          access: store.access,
          actor: "agent",
          ...(files.replaceEdited ? { replaceEdited: files.replaceEdited } : {}),
        }),
      );
      return { ...status, citationStyle: agentCitationStyle(style) };
    }
    const observeImport = yield* makeSourceImportAnalytics("agent");
    const status = yield* attempt(() =>
      syncManagedBibliographyWithImports({ root, ...files, actor: "agent" }, observeImport),
    );
    return { ...status, citationStyle: agentCitationStyle(style) };
  },
);

/** With scope project on the Library, the Library IDs this project cites; null for the whole store. */
const projectSourceIds = (
  store: ReadableStore,
  input: Destination & {
    readonly scope?: "project" | "library";
    readonly includeSublibraries?: boolean;
  },
) => {
  const { scope } = input;
  return input.includeSublibraries && scope !== "library" && store.kind === "library"
    ? childProjectsOf(store.root, input).pipe(
        Effect.flatMap((children) =>
          attempt(async () => {
            const branch = await branchPapers(
              store,
              await readLibraryTree(store.root, children),
              store.exists ? await listScientSourceRecords(store.library) : [],
            );
            return { ids: [...branch.memberships.keys()], warning: branch.warning };
          }),
        ),
      )
    : scope === "project" && store.kind === "library"
      ? attempt(() => projectPinsByLibraryId(store)).pipe(
          Effect.map((pins) => ({ ids: [...pins.keys()], warning: "" })),
        )
      : Effect.succeed({
          ids: store.kind === "whole-library" && scope === "project" ? ([] as string[]) : null,
          warning: "",
        });
};

interface FullTextSearch {
  readonly libraryId?: string;
  readonly projectId?: string;
  readonly query: string;
  readonly sourceIds?: ReadonlyArray<string>;
  readonly limit?: number;
  readonly includeSublibraries?: boolean;
  readonly scope?: "project" | "library";
}

const searchStore = Effect.fn("ScientSourcesToolkit.searchStore")(function* (
  store: ReadableStore,
  input: FullTextSearch,
) {
  if (store.kind !== "project" && !store.exists) {
    return {
      status: { pdfs: 0, searchable: 0, pending: 0, withoutText: 0, unreadable: 0 },
      hits: [],
    };
  }
  const named = input.sourceIds
    ? yield* Effect.forEach(input.sourceIds, (sourceId) => sourceIdIn(store, sourceId))
    : undefined;
  const { ids: here, warning } = yield* projectSourceIds(store, input);
  const sourceIds = here ? (named?.filter((sourceId) => here.includes(sourceId)) ?? here) : named;
  const persist = yield* storesFullText(store);
  const { hits, status } = yield* attempt(() =>
    searchSourceFullText({
      root: store.store,
      query: input.query,
      limit: Math.min(25, Math.max(1, input.limit ?? 10)),
      ...(sourceIds ? { sourceIds } : {}),
      persist,
    }),
  );
  const pins =
    store.kind === "library" ? yield* attempt(() => projectPinsByLibraryId(store)) : null;
  return {
    status,
    ...(warning ? { warning } : {}),
    hits: hits.map(({ sourceId, attachmentId, title, page, start, end, passage, matchedTerms }) => {
      const pin = pins?.get(sourceId);
      return {
        sourceId,
        attachmentId,
        title,
        page,
        start,
        end,
        passage,
        matchedTerms,
        ...(pins ? { pinned: pin !== undefined } : {}),
        ...(pin ? { citationKey: pin.citationKey } : {}),
      };
    }),
  };
});

export const searchScientSourcesForInvocation = Effect.fn("ScientSourcesToolkit.search")(function* (
  input: FullTextSearch,
) {
  const store = yield* resolveReadableStore(input);
  const own = yield* searchStore(store, input);
  const beside = heldHere(input) ? null : yield* libraryBeside(store);
  if (!beside) return own;
  const theirs = yield* searchStore(beside, input);
  // Scores of two stores do not compare, so their hits take turns.
  const pageOf = (hit: (typeof own.hits)[number]) =>
    `${hit.sourceId}\0${hit.attachmentId}\0${hit.page}`;
  const seen = new Set(own.hits.map(pageOf));
  const added = theirs.hits.filter((hit) => !seen.has(pageOf(hit)));
  const hits = Array.from({ length: Math.max(own.hits.length, added.length) }, (_, index) => [
    ...own.hits.slice(index, index + 1),
    ...added.slice(index, index + 1),
  ]).flat();
  return {
    status: {
      pdfs: own.status.pdfs + theirs.status.pdfs,
      searchable: own.status.searchable + theirs.status.searchable,
      pending: own.status.pending + theirs.status.pending,
      withoutText: own.status.withoutText + theirs.status.withoutText,
      unreadable: own.status.unreadable + theirs.status.unreadable,
    },
    hits: hits.slice(0, Math.min(25, Math.max(1, input.limit ?? 10))),
  };
});

interface TextRead {
  readonly sourceId: string;
  readonly attachmentId?: string;
  readonly fromPage?: number;
  readonly maxCharacters?: number;
}

const readTextIn = Effect.fn("ScientSourcesToolkit.readTextIn")(function* (
  store: ReadableStore,
  input: TextRead,
) {
  if (store.kind !== "project" && !store.exists) return { outcome: "source-not-found" as const };
  const sourceId = yield* sourceIdIn(store, input.sourceId);
  const persist = yield* storesFullText(store);
  return yield* attempt(() =>
    readSourceText({
      root: store.store,
      sourceId,
      ...(input.attachmentId ? { attachmentId: input.attachmentId } : {}),
      fromPage: Math.max(1, input.fromPage ?? 1),
      maxCharacters: Math.min(30_000, Math.max(1_000, input.maxCharacters ?? 12_000)),
      persist,
    }),
  );
});

/** Which of two copies' answers says most: whole text, some, why there is none, or no such PDF. */
const textReadRank = (read: SourceTextReadResult) =>
  read.outcome === "choose-pdf"
    ? 4
    : read.outcome === "read"
      ? read.complete
        ? 4
        : 3
      : read.outcome === "source-not-found"
        ? 0
        : read.outcome === "no-pdf"
          ? 1
          : 2;

export const readScientSourceTextForInvocation = Effect.fn("ScientSourcesToolkit.readText")(
  function* (input: TextRead) {
    const store = yield* resolveReadableStore();
    const own = yield* readTextIn(store, input);
    if (textReadRank(own) === 4) return own;
    // A project moved back shares its IDs with the Library, whose copy may have the PDF or its text.
    const beside = yield* libraryBeside(store);
    if (!beside) return own;
    const theirs = yield* readTextIn(beside, input);
    return textReadRank(theirs) > textReadRank(own) ? theirs : own;
  },
);

export const checkScientSourceQuotesForInvocation = Effect.fn("ScientSourcesToolkit.checkQuotes")(
  function* (input: {
    readonly libraryId?: string;
    readonly projectId?: string;
    readonly quotes: ReadonlyArray<{ readonly quote: string; readonly sourceId?: string }>;
    readonly includeSublibraries?: boolean;
    readonly scope?: "project" | "library";
  }) {
    const store = yield* resolveReadableStore(input);
    if (store.kind !== "project" && !store.exists) {
      return {
        results: input.quotes.slice(0, 25).map(() => ({ outcome: "not-indexed" as const })),
      };
    }
    const quotes = yield* Effect.forEach(input.quotes.slice(0, 25), ({ quote, sourceId }) =>
      sourceId === undefined
        ? Effect.succeed({ quote })
        : sourceIdIn(store, sourceId).pipe(
            Effect.map((resolved) => ({ quote, sourceId: resolved })),
          ),
    );
    const persist = yield* storesFullText(store);
    const { ids: sourceIds, warning } = yield* projectSourceIds(store, input);
    const whole = heldHere(input) ? null : yield* libraryBeside(store);
    const results = yield* attempt(async () => {
      const aliases = whole ? await readScientLibraryAliases(whole.library) : null;
      return checkSourceQuotes({
        root: store.store,
        quotes,
        persist,
        ...(sourceIds ? { sourceIds } : {}),
        ...(whole && aliases
          ? {
              beside: {
                root: whole.store,
                persist: false,
                idOf: (sourceId: string) => resolveScientLibraryAlias(aliases, sourceId),
              },
            }
          : {}),
      });
    });
    return { results, ...(warning ? { warning } : {}) };
  },
);

export const saveScientSourcePageForInvocation = Effect.fn("ScientSourcesToolkit.savePage")(
  function* (input: {
    readonly libraryId?: string;
    readonly projectId?: string;
    readonly url: string;
    readonly title?: string;
    readonly passage?: string;
    readonly link?: boolean;
    readonly meta?: ReadonlyArray<{ readonly name: string; readonly content: string }>;
  }) {
    // A link is saved from its registry's record, which has no place for a page's own details.
    if (input.link && (input.title ?? input.passage ?? input.meta) !== undefined) {
      return {
        outcome: "not-added" as const,
        sourceId: null,
        revision: null,
        passageSaved: false,
        message: "link: true takes only a url. Leave link out to save an open page's details.",
      };
    }
    const store = yield* resolveScientSourcesStore("write", input);
    const request = {
      root: store.store,
      page: {
        url: input.url,
        title: input.title ?? null,
        selection: input.passage ?? null,
        meta: input.meta ?? [],
      },
      actor: "agent" as const,
      resolveIdentifier: yield* keyedIdentifierLookup(),
    };
    const resolveIdentifiers = yield* keyedBatchLookup(yield* SourceIdentifierBatchLookup);
    const observeImport = yield* makeSourceImportAnalytics("agent");
    const result = yield* attempt(() =>
      input.link
        ? saveLinkedWork({ ...request, resolveIdentifiers }, observeImport)
        : saveWebPageSource(request, observeImport),
    );
    if (result.outcome === "not-added") {
      return { ...result, sourceId: null, revision: null, passageSaved: false };
    }
    yield* pinAdded(store, [result.sourceId]);
    return result;
  },
);

export const importScientSourcesFileForInvocation = Effect.fn("ScientSourcesToolkit.importFile")(
  function* (input: {
    readonly libraryId?: string;
    readonly projectId?: string;
    readonly relativePath: string;
    readonly format?: BibliographyFormat;
    /** Library mode: false brings the entries into the library without pinning them here. */
    readonly pin?: boolean;
  }) {
    const store = yield* resolveScientSourcesStore("write", input);
    const { root } = store;
    const observeImport = yield* makeSourceImportAnalytics("agent");
    const resolveIdentifier = yield* keyedIdentifierLookup();
    const { operation, report } = yield* Effect.tryPromise({
      try: async () => {
        const file = await resolveProjectBibliographyFile(
          nestedLocation(root)?.owner ?? root,
          input.relativePath,
        );
        return importBibliographyFile(
          {
            root: store.store,
            ...(store.kind === "library"
              ? { projectRoot: root, ...(input.pin === false ? {} : { pinInto: root }) }
              : {}),
            operationId: `agent_file_${NodeCrypto.randomUUID()}`,
            fileName: file.fileName,
            text: await readBibliographyFile(file.absolutePath),
            sourceFolder: NodePath.dirname(file.absolutePath),
            actor: "agent",
            ...(input.format ? { format: input.format } : {}),
            resolveIdentifier,
          },
          observeImport,
        );
      },
      catch: (error) =>
        toolError(
          "operation-failed",
          bibliographyFileErrorMessage(error, "The reference file could not be imported."),
        ),
    });
    const items = operation?.items ?? [];
    const importedIds = items.flatMap((item) =>
      item.state === "imported" && item.sourceId ? [item.sourceId] : [],
    );
    const records =
      importedIds.length > 0 ? yield* attempt(() => listScientSourceRecords(store.store)) : [];
    // A source pinned here is cited by its pin's key, which can differ from the record's.
    const pins =
      store.kind === "library" && importedIds.length > 0
        ? yield* attempt(() => projectPinsByLibraryId(store))
        : new Map<string, { readonly citationKey: string }>();
    const keys = new Map(
      records.map((record) => [
        record.sourceId,
        pins.get(record.sourceId)?.citationKey ?? record.citationKey ?? null,
      ]),
    );
    return {
      format: report.format,
      entryCount: report.entryCount,
      importedCount: importedIds.length,
      imported: importedIds
        .slice(0, 100)
        .map((sourceId) => ({ sourceId, citationKey: keys.get(sourceId) ?? null })),
      alreadyInLibrary:
        report.alreadyInLibrary + items.filter((item) => item.state === "skipped").length,
      failed: items.flatMap((item) =>
        item.state === "failed"
          ? [
              {
                line: null,
                citationKey: null,
                reason: item.message ?? "This entry could not be imported.",
              },
            ]
          : [],
      ),
      remaining: report.remaining,
      unreadable: report.unreadable,
      notKept: report.notKept,
      withoutCitationKey: report.withoutCitationKey,
      sameWork: (report.sameWork ?? []).map(({ citationKey, sameAs }) => ({ citationKey, sameAs })),
      citationKeysTaken: items.flatMap((item) =>
        (item.citationKeys ?? []).flatMap((key) =>
          key.outcome === "taken" ? [key.citationKey] : [],
        ),
      ),
      incompleteAuthorLists: (report.incompleteAuthors ?? []).map(({ sourceKey, label }) => ({
        citationKey: label,
        completedFromDoi:
          items.find((item) => item.itemKey === sourceKey)?.authorList === "completed",
      })),
      pdfsAttached: records
        .filter((record) => importedIds.includes(record.sourceId))
        .reduce(
          (count, record) =>
            count + record.attachments.filter((attachment) => attachment.kind === "pdf").length,
          0,
        ),
    };
  },
);

export const exportScientSourcesForInvocation = Effect.fn("ScientSourcesToolkit.export")(
  function* (input: {
    readonly libraryId?: string;
    readonly projectId?: string;
    readonly relativePath: string;
    readonly format: BibliographyFormat;
    readonly sourceIds?: ReadonlyArray<string>;
    readonly includeNotes?: boolean;
    readonly overwrite?: boolean;
  }) {
    const store = yield* resolveScientSourcesStore("write", input);
    const { root } = store;
    const sourceIds = input.sourceIds
      ? yield* Effect.forEach(input.sourceIds, (sourceId) => sourceIdIn(store, sourceId))
      : undefined;
    const request = {
      format: input.format,
      ...(sourceIds ? { sourceIds } : {}),
      includeNotes: input.includeNotes ?? false,
    };
    const children = sourceIds ? yield* childProjectsOf(root, input) : [];
    const exported = yield* attempt(() =>
      store.kind === "library"
        ? exportLibrarySources(store, request, "agent", children)
        : exportBibliography({ root, ...request }),
    );
    const platform = yield* HostProcess.Platform;
    const written = yield* Effect.tryPromise({
      try: () =>
        writeProjectBibliographyFile({
          root,
          relativePath: input.relativePath,
          content: exported.content,
          overwrite: input.overwrite ?? false,
          caseInsensitive: caseInsensitiveFileSystem(platform),
        }),
      catch: (error) =>
        toolError(
          "operation-failed",
          bibliographyFileErrorMessage(error, "The export file could not be written."),
        ),
    });
    return {
      outcome: written.outcome,
      relativePath: written.relativePath,
      sourceCount: exported.sourceCount,
      missingSourceIds: exported.missingSourceIds,
      notKept: exported.notKept,
    };
  },
);

export const citeScientSourcesForInvocation = Effect.fn("ScientSourcesToolkit.cite")(
  function* (input: {
    readonly libraryId?: string;
    readonly projectId?: string;
    readonly sources: ReadonlyArray<string>;
    readonly format?: "markdown" | "latex";
  }) {
    const store = yield* resolveScientSourcesStore("write", input);
    const loc = nestedLocation(store.root);
    if (
      loc &&
      !(yield* attempt(() => readNestedLibraries(loc.owner))).some(
        (n) => n.id === loc.id && n.bibliography,
      )
    )
      return yield* toolError(
        "operation-failed",
        "This library has no managed bibliography. Choose the library managing the document’s references.bib.",
      );
    const resolveIdentifiers = yield* keyedBatchLookup(yield* ReferenceIdentifierLookup);
    if (store.kind === "library") {
      return yield* attempt(() =>
        citePinnedSources(
          {
            root: store.root,
            library: store.library,
            sources: input.sources,
            format: input.format ?? "markdown",
            actor: "agent",
            resolveLibraryId: (wanted) => resolveLibrarySourceId(store, wanted),
          },
          { resolveIdentifiers },
        ),
      );
    }
    const { root } = store;
    return yield* attempt(() =>
      citeLibrarySources(
        { root, sources: input.sources, format: input.format ?? "markdown" },
        { resolveIdentifiers },
      ),
    );
  },
);

const handlers = {
  scient_sources_list: listScientSourcesForInvocation,
  scient_sources_get: getScientSourceForInvocation,
  scient_sources_note_update: updateScientSourceNoteForInvocation,
  scient_sources_update: updateScientSourceForInvocation,
  scient_sources_remove: removeScientSourceForInvocation,
  scient_sources_restore: restoreScientSourceForInvocation,
  scient_sources_revert: revertScientSourceForInvocation,
  scient_sources_check: checkScientSourceForInvocation,
  scient_sources_add: addScientSourceForInvocation,
  scient_sources_attach_pdf: attachScientSourcePdfForInvocation,
  scient_sources_detach_pdf: detachScientSourcePdfForInvocation,
  scient_sources_bibliography: syncScientBibliographyForInvocation,
  scient_sources_cite: citeScientSourcesForInvocation,
  scient_sources_search: searchScientSourcesForInvocation,
  scient_sources_read_text: readScientSourceTextForInvocation,
  scient_sources_quote_check: checkScientSourceQuotesForInvocation,
  scient_sources_save_page: saveScientSourcePageForInvocation,
  scient_sources_zotero_browse: browseZoteroForInvocation,
  scient_sources_zotero_import: importZoteroForInvocation,
  scient_sources_zotero_refresh: refreshZoteroForInvocation,
  scient_sources_zotero_send: sendToZoteroForInvocation,
  scient_sources_collections: readScientSourceCollectionsForInvocation,
  scient_sources_organize: organizeScientSourcesForInvocation,
  scient_sources_bulk_update: bulkUpdateScientSourcesForInvocation,
  scient_sources_import_file: importScientSourcesFileForInvocation,
  scient_sources_export: exportScientSourcesForInvocation,
} satisfies Parameters<typeof ScientSourcesToolkit.toLayer>[0];

export const ScientSourcesToolkitHandlersLive = ScientSourcesToolkit.toLayer(handlers);

export const ScientSourcesLibraryToolkitHandlersLive = ScientSourcesLibraryToolkit.toLayer({
  ...handlers,
  scient_sources_update: sayingProject(updateLibrarySourceForInvocation),
  scient_sources_organize: sayingProject(organizeLibrarySourcesForInvocation),
  scient_sources_add: sayingProject(addScientSourceForInvocation),
  scient_sources_bibliography: sayingProject(syncScientBibliographyForInvocation),
  scient_sources_cite: sayingProject(citeScientSourcesForInvocation),
  scient_sources_save_page: sayingProject(saveScientSourcePageForInvocation),
  scient_sources_import_file: sayingProject(importScientSourcesFileForInvocation),
  scient_sources_export: sayingProject(exportScientSourcesForInvocation),
  scient_sources_zotero_import: sayingProject(importZoteroForInvocation),
});
