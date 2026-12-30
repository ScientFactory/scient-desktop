import {
  MAX_SOURCE_IDENTIFIER_BATCH,
  ScientSourceIdentifierAddItem,
  ScientSourceCreator,
  ScientSourceEditorialStatus,
  ScientSourceExternalReference,
  ScientSourceEditableMetadata,
  ScientSourceMore,
  ScientSourceFieldProvenance,
  ScientSourceIdentifier,
  ScientSourceAbstractSection,
  ScientSourceMetadataValidationIssue,
  ScientSourceNote,
  ScientSourceActor,
  ScientSourceAttachmentRetrieval,
  ScientSourceOrigin,
  ScientSourceRevisionSummary,
  ScientSourceUses,
  ScientSourceType,
  ScientSourceVerification,
  ScientSourceZoteroRefreshField,
  ScientSourceZoteroRefreshItem,
  ScientSourceZoteroSendResult,
  ZoteroConnection,
  ZoteroConnectionState,
  ZoteroGroupId,
  ScientSourcesBulkRequestChange,
  ScientSourcesBulkResult,
  ScientSourcesOrganizeAction,
  ScientSourcesOrganizeResult,
  ScientSourceFilter,
  ScientSourceStudyDesign,
  ScientSourceTopic,
  ScientReferenceFindingKind,
  ScientReferenceStatus,
  ScientLibraryRecentChange,
} from "@scientfactory/scient-sources";
import { isTrimmedUnadvertised } from "@t3tools/contracts/scientToolSchemas";
import {
  ScientCitationStyleSummary,
  ScientManagedBibliographyFileName,
  ScientManagedBibliographyStatus,
} from "@t3tools/contracts/scientBibliography";
import {
  ScientSourceDetailResult,
  ScientSourceLibraryMatch,
  ScientSourcesDuplicateReason,
  ScientSourcesLibraryCopies,
  ScientSourcesMergeUndoState,
  NestedLibraryChange,
  ScientSourcesPinRepairAction,
  ScientSourcesMergeDifferences,
  ScientSourcesPossibleDuplicateKind,
  ScientProjectPackageReport,
  ScientProjectPackageImports,
} from "@t3tools/contracts/scientSources";
import * as Schema from "effect/Schema";
import * as Tool from "effect/ai/Tool";
import * as Toolkit from "effect/ai/Toolkit";
import { ScientOperation, type OperationDefinition } from "../../ScientOperationTool.ts";

import { WorkspaceBindingResolver } from "../../../scient/projectScope/WorkspaceBindingResolver.ts";
import * as AgentInvocationContext from "../../../scient/operations/AgentInvocationContext.ts";

// Repeated identifiers keep both checks at decode time without spelling out
// the same length and whitespace rules for every occurrence in the tool list.
const NonEmptyString = Schema.String.check(
  isTrimmedUnadvertised(),
  Schema.isNonEmpty({ toJsonSchema: () => [{}, true] }),
);
const NullableText = Schema.NullOr(Schema.String);
const dependencies = [AgentInvocationContext.AgentInvocationContext, WorkspaceBindingResolver];
const AllowPossibleMetadataMatch = Schema.Boolean.annotate({
  description:
    "True only after deciding a reported possible metadata match is a different source; never overrides an exact duplicate.",
});

const ScientSourceAgentAttachment = Schema.Struct({
  attachmentId: NonEmptyString,
  kind: Schema.Literal("pdf"),
  fileName: NonEmptyString,
  mediaType: Schema.Literal("application/pdf"),
  sha256: Schema.String.check(Schema.isPattern(/^[a-f0-9]{64}$/)),
  byteLength: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)),
  importedAt: NonEmptyString,
  retrieval: Schema.optionalKey(ScientSourceAttachmentRetrieval),
});

export class ScientSourcesToolError extends Schema.TaggedError<ScientSourcesToolError>()(
  "ScientSourcesToolError",
  {
    code: Schema.Literals(["project-required", "project-changed", "not-found", "operation-failed"]),
    message: NonEmptyString,
  },
) {}

const sourceOperation = (id: string, write: boolean): OperationDefinition => ({
  id,
  scope: "workspace",
  requiredCapabilities: write ? ["sources:read", "sources:write"] : ["sources:read"],
});

const CitationKey = NonEmptyString.annotate({
  description: "The key documents cite this source by: [@key] in Markdown, \\cite{key} in LaTeX.",
});

const ReadingStatus = Schema.Literals(["unread", "read"]);

export const ScientSourceAgentSummary = Schema.Struct({
  sourceId: NonEmptyString,
  revision: Schema.Int.check(Schema.isGreaterThan(0)),
  citationKey: Schema.optionalKey(CitationKey),
  type: ScientSourceType,
  title: NullableText,
  creator: NullableText,
  issuedYear: Schema.NullOr(Schema.Int),
  containerTitle: NullableText,
  doi: NullableText,
  hasPdf: Schema.Boolean,
  addedBy: Schema.Literals(["user", "agent"]),
  verification: Schema.optionalKey(ScientSourceVerification.fields.state),
  /** Present only when the registry reported a retraction, withdrawal, concern or correction. */
  editorialStatus: Schema.optionalKey(ScientSourceEditorialStatus.fields.state),
  /** In the Trash: names this removal for a deletion for good. */
  removalId: Schema.optionalKey(NonEmptyString),
  removedAt: Schema.optionalKey(NonEmptyString),
  removedBy: Schema.optionalKey(ScientSourceActor),
  tags: Schema.optionalKey(Schema.Array(Schema.String)),
  studyDesign: Schema.optionalKey(ScientSourceStudyDesign),
  topics: Schema.optionalKey(Schema.Array(Schema.String)),
  /** Library mode: whether this project pins it, and a pin this library lacks (snapshot). */
  libraryIds: Schema.optionalKey(Schema.Array(NonEmptyString)),
  /** Projects inside this one that list it. */
  projectIds: Schema.optionalKey(Schema.Array(NonEmptyString)),
  pinned: Schema.optionalKey(Schema.Boolean),
  fromSnapshot: Schema.optionalKey(Schema.Boolean),
  /** A snapshot pin whose identifier or title the Library holds: why not linked, and those sources. */
  libraryMatch: Schema.optionalKey(ScientSourceLibraryMatch),
  /** Library mode: the person's reading state; a snapshot has none. */
  readingStatus: Schema.optionalKey(ReadingStatus),
  starred: Schema.optionalKey(Schema.Boolean),
});

/** Library mode: how many other projects on this computer pin the edited record. */
const AlsoPinnedIn = Schema.optionalKey(Schema.Int.check(Schema.isGreaterThan(0)));
/** The project's citation style; `unavailable` names a style whose file is missing or broken. */
const ScientAgentCitationStyle = Schema.NullOr(
  Schema.Struct({
    id: NonEmptyString,
    title: Schema.String,
    parentId: Schema.NullOr(NonEmptyString),
    state: Schema.Literals(["ready", "unavailable"]),
    message: Schema.optionalKey(Schema.String),
  }),
);

/** Plain strings: a minimum length on each would repeat in every tool's advertised schema. */
const destination = {
  libraryId: Schema.optionalKey(Schema.String),
  projectId: Schema.optionalKey(Schema.String),
};
/** In a change's result when the thread named another project: whose Library it changed. */
export const changedProject = {
  project: Schema.optionalKey(Schema.Struct({ projectId: NonEmptyString, title: Schema.String })),
};
export const ScientSourcesListResult = Schema.Struct({
  warning: Schema.optionalKey(NonEmptyString),
  libraries: Schema.optionalKey(
    Schema.Array(
      Schema.Struct({
        id: NonEmptyString,
        parent: NonEmptyString,
        name: NonEmptyString,
        folder: Schema.optionalKey(Schema.NullOr(NonEmptyString)),
        bibliography: Schema.optionalKey(Schema.Boolean),
      }),
    ),
  ),
  /** Registered projects whose folders are inside this one. */
  projects: Schema.optionalKey(
    Schema.Array(Schema.Struct({ projectId: NonEmptyString, title: Schema.String })),
  ),
  records: Schema.Array(ScientSourceAgentSummary).pipe(Schema.check(Schema.isMaxLength(50))),
  total: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)),
  /** This project's list only: how many sources of the whole Library the same request matches. */
  libraryTotal: Schema.optionalKey(Schema.Int.check(Schema.isGreaterThanOrEqualTo(0))),
  nextOffset: Schema.NullOr(Schema.Int.check(Schema.isGreaterThanOrEqualTo(0))),
  /** Library mode: the move of this project into the Library, while there is something to say. */
  move: Schema.optionalKey(
    Schema.Struct({
      state: Schema.Literals([
        "waiting",
        "moving",
        "done",
        "cleanup-pending",
        "restoring",
        "failed",
      ]),
      message: Schema.String,
    }),
  ),
  citationStyle: Schema.optionalKey(ScientAgentCitationStyle),
  citationStyles: Schema.optionalKey(Schema.Array(ScientCitationStyleSummary)),
  catalogueMessage: Schema.optionalKey(Schema.String),
  /** Library mode, with recentChanges: the Library's recorded changes, newest first. */
  recentChanges: Schema.optionalKey(Schema.Array(ScientLibraryRecentChange)),
  /** Library mode, with duplicates: the first pairs and the newest undoable merges. */
  duplicates: Schema.optionalKey(
    Schema.Struct({
      pairs: Schema.Array(
        Schema.Struct({
          kind: ScientSourcesPossibleDuplicateKind,
          reason: Schema.optionalKey(ScientSourcesDuplicateReason),
          sources: Schema.Tuple([ScientSourceAgentSummary, ScientSourceAgentSummary]),
          /** The one a merge keeps without survivorId. */
          keptByDefault: NonEmptyString,
        }),
      ),
      pairsTotal: Schema.Int,
      merges: Schema.Array(
        Schema.Struct({
          mergeId: NonEmptyString,
          mergedAt: NonEmptyString,
          survivorId: NonEmptyString,
          mergedSourceId: NonEmptyString,
          mergedTitle: NullableText,
          keptDifferent: Schema.Array(Schema.String),
          undo: ScientSourcesMergeUndoState,
        }),
      ),
      mergesTotal: Schema.Int,
      nextMergeOffset: Schema.NullOr(Schema.Int),
      /** Receipts that could not be read; the sources they name are not merged automatically. */
      damagedReceipts: Schema.optionalKey(
        Schema.Array(
          Schema.Struct({ mergeId: NonEmptyString, sourceIds: Schema.Array(NonEmptyString) }),
        ),
      ),
      /** Pass back with the next offsets; a changed list restarts both at 0 (restarted). */
      revision: NonEmptyString,
      restarted: Schema.optionalKey(Schema.Literal(true)),
    }),
  ),
  /** Library mode, with libraryCopies: the Library's backup, its restore and its last addition. */
  libraryCopies: Schema.optionalKey(ScientSourcesLibraryCopies),
  /** Library mode, with mergeId: that merge as the Merged list shows it, and whether Undo can run. */
  mergeReceipt: Schema.optionalKey(
    Schema.Struct({
      mergeId: NonEmptyString,
      mergedAt: NonEmptyString,
      requested: Schema.Boolean,
      survivorId: NonEmptyString,
      kept: Schema.NullOr(ScientSourceAgentSummary),
      mergedSourceId: NonEmptyString,
      mergedTitle: NullableText,
      keptDifferent: Schema.Array(Schema.String),
      differences: ScientSourcesMergeDifferences,
      undo: ScientSourcesMergeUndoState,
    }),
  ),
});

export const ScientSourceAgentDetail = Schema.Struct({
  formatVersion: Schema.Literals([1, 2]),
  sourceId: NonEmptyString,
  projectId: Schema.optionalKey(NonEmptyString),
  revision: Schema.Int.check(Schema.isGreaterThan(0)),
  citationKey: Schema.optionalKey(CitationKey),
  type: ScientSourceType,
  customType: Schema.optionalKey(NullableText),
  title: NullableText,
  creators: Schema.Array(ScientSourceCreator),
  issuedRaw: NullableText,
  issuedYear: Schema.NullOr(Schema.Int),
  identifiers: Schema.Array(ScientSourceIdentifier),
  abstract: NullableText,
  abstractTruncated: Schema.Boolean,
  note: ScientSourceNote,
  containerTitle: NullableText,
  publisher: NullableText,
  volume: NullableText,
  issue: NullableText,
  pages: NullableText,
  language: NullableText,
  url: NullableText,
  /** Further bibliographic details by CSL variable (edition, publisher-place, …). */
  more: Schema.optionalKey(ScientSourceMore),
  tags: Schema.Array(Schema.String),
  externalReferences: Schema.Array(ScientSourceExternalReference),
  attachments: Schema.Array(ScientSourceAgentAttachment),
  fieldProvenance: Schema.Array(ScientSourceFieldProvenance),
  origin: Schema.optionalKey(ScientSourceOrigin),
  verification: Schema.optionalKey(ScientSourceVerification),
  editorialStatus: Schema.optionalKey(ScientSourceEditorialStatus),
  importedAt: NonEmptyString,
  updatedAt: Schema.optionalKey(NonEmptyString),
  updatedBy: Schema.optionalKey(ScientSourceActor),
  revisions: Schema.Array(ScientSourceRevisionSummary),
  /** From PubMed (study design, publication types), arXiv and OpenAlex (topics). */
  categories: Schema.optionalKey(
    Schema.Struct({
      studyDesign: Schema.optionalKey(ScientSourceStudyDesign),
      publicationTypes: Schema.optionalKey(Schema.Array(Schema.String)),
      topics: Schema.optionalKey(Schema.Array(ScientSourceTopic)),
      checkedAt: NonEmptyString,
    }),
  ),
  pinned: Schema.optionalKey(Schema.Boolean),
  fromSnapshot: Schema.optionalKey(Schema.Boolean),
  projectNote: Schema.optionalKey(NullableText),
  alsoCitedAs: Schema.optionalKey(Schema.Array(CitationKey)),
  /** Library mode: earlier project notes, oldest first; restore one with organize pin. */
  projectNoteHistory: Schema.optionalKey(
    Schema.Array(
      Schema.Struct({
        note: NullableText,
        at: NonEmptyString,
        by: Schema.optionalKey(ScientSourceActor),
      }),
    ),
  ),
  readingStatus: Schema.optionalKey(ReadingStatus),
  starred: Schema.optionalKey(Schema.Boolean),
  /** With uses: where this project's Markdown and LaTeX documents cite it. */
  uses: Schema.optionalKey(ScientSourceUses),
});

/** Library mode adds what the details show after a merge Undo replaced the project's copy. */
const ScientSourceAgentLibraryDetail = Schema.Struct({
  ...ScientSourceAgentDetail.fields,
  keptCopies: ScientSourceDetailResult.fields.keptCopies,
});

type SourcesBackendMode = "project" | "library";

const LIST_FILTERS = ` query matches citation key, title, authors, year, journal, identifiers and tags. tags must all match; collectionId includes subcollections; savedSearchId comes from scient_sources_collections. inTrash lists removed sources. citationStyles finds CSL styles by journal or style name instead, with the project's style.`;

const listParameters = {
  query: Schema.optionalKey(Schema.String.pipe(Schema.check(Schema.isMaxLength(500)))),
  tags: Schema.optionalKey(ScientSourceFilter.fields.tags),
  collectionId: Schema.optionalKey(NonEmptyString),
  type: Schema.optionalKey(ScientSourceType),
  hasPdf: Schema.optionalKey(Schema.Boolean),
  studyDesign: Schema.optionalKey(ScientSourceStudyDesign),
  topic: Schema.optionalKey(NonEmptyString),
  savedSearchId: Schema.optionalKey(NonEmptyString),
  inTrash: Schema.optionalKey(Schema.Boolean),
  citationStyles: Schema.optionalKey(Schema.String.pipe(Schema.check(Schema.isMaxLength(200)))),
  offset: Schema.optionalKey(Schema.Int.check(Schema.isGreaterThanOrEqualTo(0))),
  limit: Schema.optionalKey(Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 50 }))),
};

/** Library mode: this project's sources, or the whole Library's. */
const Scope = Schema.optionalKey(Schema.Literals(["project", "library"]));

const sourcesListTool = (mode: SourcesBackendMode) =>
  Tool.make("scient_sources_list", {
    description:
      mode === "project"
        ? `List a page of this project's Library; total is its size. Use it before literature or citation work and web search; never edit .scient/sources directly.${LIST_FILTERS}`
        : "List before research, citations or web search. Never edit .scient. total: direct matches here. libraryTotal: in all of My Library; list them too (scope library). libraries and projects are inside this one; includeSublibraries adds theirs. projectId (scient_project_list) acts there, paths too. query searches keys, citation fields, IDs and tags. tags all match. collectionId includes children. savedSearchId from scient_sources_collections. Views: libraryCopies (backup/restore/join), inTrash, citationStyles (journal/name), duplicates (offset pairs, mergeOffset merges, allMerges includes nonundoable, pass revision), mergeId receipt, recentChanges newest first. Undo bulk batchIds in reverse order.",
    parameters:
      mode === "project"
        ? Schema.Struct(listParameters)
        : Schema.Struct({
            ...destination,
            ...listParameters,
            readingStatus: Schema.optionalKey(ReadingStatus),
            starred: Schema.optionalKey(Schema.Boolean),
            scope: Scope,
            includeSublibraries: Schema.optionalKey(Schema.Boolean),
            duplicates: Schema.optionalKey(Schema.Boolean),
            mergeOffset: Schema.optionalKey(Schema.Int.check(Schema.isGreaterThanOrEqualTo(0))),
            allMerges: Schema.optionalKey(Schema.Boolean),
            revision: Schema.optionalKey(NonEmptyString),
            mergeId: Schema.optionalKey(NonEmptyString),
            recentChanges: Schema.optionalKey(Schema.Boolean),
            libraryCopies: Schema.optionalKey(Schema.Boolean),
          }),
    success: ScientSourcesListResult,
    failure: ScientSourcesToolError,
    dependencies,
  })
    .annotate(Tool.Title, "List project sources")
    .annotate(Tool.Readonly, true)
    .annotate(Tool.Destructive, false)
    .annotate(Tool.Idempotent, true)
    .annotate(Tool.OpenWorld, true)
    .annotate(ScientOperation, sourceOperation("sources.list", false));

const ScientSourcesListTool = sourcesListTool("project");

const sourceGetTool = (mode: SourcesBackendMode) =>
  Tool.make("scient_sources_get", {
    description: `Read one Source: metadata, revision, provenance, attachments and kept revisions (newest first, with who saved each and what changed). Abstracts over 50,000 characters are cut (abstractTruncated).${mode === "project" ? "" : " Several pins of it (alsoCitedAs): citationKey picks whose project note and history."} uses: also list where this project's documents cite it.`,
    parameters:
      mode === "project"
        ? Schema.Struct({ sourceId: NonEmptyString, uses: Schema.optionalKey(Schema.Boolean) })
        : Schema.Struct({
            ...destination,
            sourceId: NonEmptyString,
            // The tool's description says what this one does; CitationKey's own would repeat.
            citationKey: Schema.optionalKey(NonEmptyString),
            uses: Schema.optionalKey(Schema.Boolean),
          }),
    success: mode === "project" ? ScientSourceAgentDetail : ScientSourceAgentLibraryDetail,
    failure: ScientSourcesToolError,
    dependencies,
  })
    .annotate(Tool.Title, "Read a project source")
    .annotate(Tool.Readonly, true)
    .annotate(Tool.Destructive, false)
    .annotate(Tool.Idempotent, true)
    .annotate(Tool.OpenWorld, false)
    .annotate(ScientOperation, sourceOperation("sources.get", false));

const ScientSourceGetTool = sourceGetTool("project");

export const ScientSourceNoteUpdateResult = Schema.Struct({
  outcome: Schema.Literals(["updated", "unchanged", "stale"]),
  sourceId: NonEmptyString,
  revision: Schema.Int.check(Schema.isGreaterThan(0)),
  note: ScientSourceNote,
  alsoPinnedIn: AlsoPinnedIn,
});

const sourceNoteUpdateTool = (mode: SourcesBackendMode) =>
  Tool.make("scient_sources_note_update", {
    description: `Add, replace or clear (null) one Source's ${mode === "project" ? "project note" : "personal note, which follows the paper (a project note: organize pin)"}. Pass its current revision; if stale, re-read and redo. Markdown bold and italic work.`,
    parameters: Schema.Struct({
      sourceId: NonEmptyString,
      expectedRevision: Schema.Int.check(Schema.isGreaterThan(0)),
      note: ScientSourceNote,
    }),
    success: ScientSourceNoteUpdateResult,
    failure: ScientSourcesToolError,
    dependencies,
  })
    .annotate(Tool.Title, "Update a source note")
    .annotate(Tool.Readonly, false)
    .annotate(Tool.Destructive, false)
    .annotate(Tool.Idempotent, true)
    .annotate(Tool.OpenWorld, false)
    .annotate(ScientOperation, sourceOperation("sources.note.update", true));

const ScientSourceNoteUpdateTool = sourceNoteUpdateTool("project");

const SourceDuplicateCheck = Schema.Struct({
  kind: Schema.Literals([
    "same-origin",
    "same-identifier",
    "same-pdf",
    "possible-metadata-match",
    "new",
  ]),
  matchingSourceIds: Schema.Array(NonEmptyString),
  reason: NonEmptyString,
});

const ScientSourceMetadataUpdateToolResult = Schema.Struct({
  outcome: Schema.Literals(["updated", "unchanged", "stale", "duplicate"]),
  sourceId: NonEmptyString,
  revision: Schema.Int.check(Schema.isGreaterThan(0)),
  duplicate: SourceDuplicateCheck,
  validationIssues: Schema.Array(ScientSourceMetadataValidationIssue),
  citationKeyRenamedIn: Schema.optionalKey(Schema.Array(NonEmptyString)),
  citationKeyRenameSkipped: Schema.optionalKey(
    Schema.Array(Schema.Struct({ path: NonEmptyString, reason: NonEmptyString })),
  ),
  alsoPinnedIn: AlsoPinnedIn,
});

/** Library mode: a reading-state change alone has no metadata check to report. */
const ScientSourceLibraryUpdateToolResult = Schema.Struct({
  ...changedProject,
  ...ScientSourceMetadataUpdateToolResult.fields,
  duplicate: Schema.optionalKey(ScientSourceMetadataUpdateToolResult.fields.duplicate),
  validationIssues: Schema.optionalKey(
    ScientSourceMetadataUpdateToolResult.fields.validationIssues,
  ),
  readingStatus: Schema.optionalKey(ReadingStatus),
  starred: Schema.optionalKey(Schema.Boolean),
});

const UPDATE_DESCRIPTION =
  "Replace one Source's metadata and tags after the user explicitly asks. metadata is the full record, not a patch: keep the fields you are not changing. Pass its current revision; if stale, re-read and redo. Never replace from a read with abstractTruncated; tell the user. Credited to the agent; attachments are kept; changed identifiers clear the identifier check. A new citationKey is renamed in project documents (citationKeyRenamedIn); tell the user about citationKeyRenameSkipped files.";

const updateParameters = {
  sourceId: NonEmptyString,
  expectedRevision: Schema.Int.check(Schema.isGreaterThan(0)),
  metadata: ScientSourceEditableMetadata,
  allowPossibleMetadataMatch: Schema.optionalKey(AllowPossibleMetadataMatch),
};

const ScientSourceMetadataUpdateTool = Tool.make("scient_sources_update", {
  description: UPDATE_DESCRIPTION,
  parameters: Schema.Struct(updateParameters),
  success: ScientSourceMetadataUpdateToolResult,
  failure: ScientSourcesToolError,
  dependencies,
})
  .annotate(Tool.Title, "Update source metadata")
  .annotate(Tool.Readonly, false)
  .annotate(Tool.Destructive, false)
  .annotate(Tool.Idempotent, true)
  .annotate(Tool.OpenWorld, false)
  .annotate(ScientOperation, sourceOperation("sources.update", true));

const ScientSourceLibraryMetadataUpdateTool = Tool.make("scient_sources_update", {
  description: `${UPDATE_DESCRIPTION} readingStatus and starred mark the person's reading; without metadata they change only that, at no new revision.`,
  parameters: Schema.Struct({
    ...destination,
    ...updateParameters,
    metadata: Schema.optionalKey(ScientSourceEditableMetadata),
    readingStatus: Schema.optionalKey(ReadingStatus),
    starred: Schema.optionalKey(Schema.Boolean),
  }),
  success: ScientSourceLibraryUpdateToolResult,
  failure: ScientSourcesToolError,
  dependencies,
})
  .annotate(Tool.Title, "Update source metadata")
  .annotate(Tool.Readonly, false)
  .annotate(Tool.Destructive, false)
  .annotate(Tool.Idempotent, true)
  .annotate(Tool.OpenWorld, false)
  .annotate(ScientOperation, sourceOperation("sources.update", true));

const REMOVE_DESCRIPTION =
  "scient_sources_restore undoes it. Pass expectedRevision; re-read if stale. Only if the user asks to delete for good: permanent deletes a trashed source, its revisions and unused PDFs; pass removalId from scient_sources_list inTrash. stillCitedBy: citing projects.";

const sourceRemoveTool = (mode: SourcesBackendMode) =>
  Tool.make("scient_sources_remove", {
    description:
      mode === "project"
        ? `Trash one source and its PDFs after the user explicitly asks. ${REMOVE_DESCRIPTION} Undo Library joins with scient_sources_organize undo-join.`
        : `Trash one source and its PDFs from every project after the user explicitly asks (this project only: organize unpin). ${REMOVE_DESCRIPTION}`,
    parameters: Schema.Struct({
      sourceId: NonEmptyString,
      expectedRevision: Schema.Int.check(Schema.isGreaterThan(0)),
      permanent: Schema.optionalKey(Schema.Boolean),
      removalId: Schema.optionalKey(NonEmptyString),
    }),
    success: Schema.Struct({
      outcome: Schema.Literals(["removed", "not-found", "stale", "deleted"]),
      sourceId: NonEmptyString,
      revision: Schema.NullOr(Schema.Int.check(Schema.isGreaterThan(0))),
      restorable: Schema.optionalKey(Schema.Boolean),
      alsoPinnedIn: AlsoPinnedIn,
      stillCitedBy: Schema.optionalKey(Schema.Array(NonEmptyString)),
    }),
    failure: ScientSourcesToolError,
    dependencies,
  })
    .annotate(
      Tool.Title,
      mode === "project" ? "Remove a project source" : "Move a source to the Library Trash",
    )
    .annotate(Tool.Readonly, false)
    .annotate(Tool.Destructive, true)
    .annotate(Tool.Idempotent, true)
    .annotate(Tool.OpenWorld, false)
    .annotate(ScientOperation, sourceOperation("sources.remove", true));

const ScientSourceRemoveTool = sourceRemoveTool("project");

const ScientSourceRestoreTool = Tool.make("scient_sources_restore", {
  description:
    "Restore a trashed source and its PDFs as a new revision. Library backup/restore, put-back-library and cancel-restore use scient_sources_organize. duplicate: matchingSourceIds share its identifier.",
  parameters: Schema.Struct({ sourceId: NonEmptyString }),
  success: Schema.Struct({
    outcome: Schema.Literals(["restored", "not-found", "exists", "duplicate"]),
    sourceId: NonEmptyString,
    revision: Schema.NullOr(Schema.Int.check(Schema.isGreaterThan(0))),
    matchingSourceIds: Schema.Array(NonEmptyString),
  }),
  failure: ScientSourcesToolError,
  dependencies,
})
  .annotate(Tool.Title, "Restore a removed source")
  .annotate(Tool.Readonly, false)
  .annotate(Tool.Destructive, false)
  .annotate(Tool.Idempotent, true)
  .annotate(Tool.OpenWorld, false)
  .annotate(ScientOperation, sourceOperation("sources.restore", true));

const ScientSourceRevertTool = Tool.make("scient_sources_revert", {
  description:
    "Revert to kept toRevision as a new revision credited to you. Library undo via scient_sources_organize: cancel-restore, put-back-library, undo-join. Pass current expectedRevision. Re-read if stale. Restores details; keeps note and PDFs.",
  parameters: Schema.Struct({
    sourceId: NonEmptyString,
    expectedRevision: Schema.Int.check(Schema.isGreaterThan(0)),
    toRevision: Schema.Int.check(Schema.isGreaterThan(0)),
  }),
  success: Schema.Struct({
    outcome: Schema.Literals(["reverted", "unchanged", "stale", "not-found", "duplicate"]),
    sourceId: NonEmptyString,
    revision: Schema.Int.check(Schema.isGreaterThan(0)),
    matchingSourceIds: Schema.Array(NonEmptyString),
    alsoPinnedIn: AlsoPinnedIn,
  }),
  failure: ScientSourcesToolError,
  dependencies,
})
  .annotate(Tool.Title, "Revert a source to an earlier revision")
  .annotate(Tool.Readonly, false)
  .annotate(Tool.Destructive, false)
  .annotate(Tool.Idempotent, true)
  .annotate(Tool.OpenWorld, false)
  .annotate(ScientOperation, sourceOperation("sources.revert", true));

const ScientSourceCheckTool = Tool.make("scient_sources_check", {
  description:
    "Check a saved identifier at its registry before citing. Saves changed checks as you. registry gives found, not-found, mismatch (other title), unavailable (keeps prior result) or none. editorialStatus flags retractions, withdrawals, concerns and corrections. Refresh updates unedited fields from the saved identifier or, without one, the PDF. It lists changedFields.",
  parameters: Schema.Struct({
    sourceId: NonEmptyString,
    refresh: Schema.optionalKey(Schema.Boolean),
  }),
  success: Schema.Struct({
    outcome: Schema.Literals([
      "updated",
      "unchanged",
      "stale",
      "refreshed",
      "unavailable",
      "duplicate",
    ]),
    sourceId: NonEmptyString,
    revision: Schema.Int.check(Schema.isGreaterThan(0)),
    registry: Schema.optionalKey(
      Schema.Literals(["found", "not-found", "mismatch", "unavailable", "none"]),
    ),
    verification: Schema.optionalKey(ScientSourceVerification),
    editorialStatus: Schema.optionalKey(ScientSourceEditorialStatus),
    changedFields: Schema.optionalKey(Schema.Array(NonEmptyString)),
    message: Schema.optionalKey(Schema.String),
  }),
  failure: ScientSourcesToolError,
  dependencies,
})
  .annotate(Tool.Title, "Check a source's identifier")
  .annotate(Tool.Readonly, false)
  .annotate(Tool.Destructive, false)
  .annotate(Tool.Idempotent, true)
  .annotate(Tool.OpenWorld, true)
  .annotate(ScientOperation, sourceOperation("sources.check", true));

export const ScientSourceAddInput = Schema.Struct({
  ...destination,
  type: Schema.optionalKey(ScientSourceType),
  customType: Schema.optionalKey(NullableText),
  title: Schema.optionalKey(NullableText),
  creators: Schema.optionalKey(
    Schema.Array(ScientSourceCreator).pipe(Schema.check(Schema.isMaxLength(256))),
  ),
  issuedRaw: Schema.optionalKey(NullableText),
  issuedYear: Schema.optionalKey(Schema.NullOr(Schema.Int)),
  identifiers: Schema.optionalKey(
    Schema.Array(ScientSourceIdentifier).pipe(Schema.check(Schema.isMaxLength(256))),
  ),
  abstract: Schema.optionalKey(NullableText),
  abstractSections: Schema.optionalKey(
    Schema.Array(ScientSourceAbstractSection).pipe(Schema.check(Schema.isMaxLength(256))),
  ),
  containerTitle: Schema.optionalKey(NullableText),
  publisher: Schema.optionalKey(NullableText),
  volume: Schema.optionalKey(NullableText),
  issue: Schema.optionalKey(NullableText),
  pages: Schema.optionalKey(NullableText),
  language: Schema.optionalKey(NullableText),
  url: Schema.optionalKey(NullableText),
  tags: Schema.optionalKey(
    Schema.Array(Schema.String).pipe(Schema.check(Schema.isMaxLength(1_000))),
  ),
  pdfRelativePath: Schema.optionalKey(Schema.String.pipe(Schema.check(Schema.isMaxLength(4_096)))),
  enrich: Schema.optionalKey(
    Schema.Boolean.annotate({
      description: "Fill a missing abstract by DOI or PMID (default true).",
    }),
  ),
  allowPossibleMetadataMatch: Schema.optionalKey(AllowPossibleMetadataMatch),
  identifierList: Schema.optionalKey(
    Schema.Array(Schema.String.pipe(Schema.check(Schema.isMaxLength(1_000))))
      .pipe(Schema.check(Schema.isMinLength(1), Schema.isMaxLength(MAX_SOURCE_IDENTIFIER_BATCH)))
      .annotate({
        description:
          "One DOI, PMID, arXiv ID or ISBN per entry (bare, prefixed or a link); give no citation fields or PDF with it.",
      }),
  ),
});
export type ScientSourceAddInput = typeof ScientSourceAddInput.Type;

export const ScientSourceAddResult = Schema.Struct({
  ...changedProject,
  outcome: Schema.Literals([
    "imported",
    "duplicate",
    "invalid",
    "identifier-not-found",
    "identifier-mismatch",
    "unavailable",
    "batch",
  ]),
  sourceId: Schema.NullOr(NonEmptyString),
  revision: Schema.NullOr(Schema.Int.check(Schema.isGreaterThan(0))),
  duplicate: SourceDuplicateCheck,
  validationIssues: Schema.Array(ScientSourceMetadataValidationIssue),
  verification: Schema.optionalKey(ScientSourceVerification.fields.state),
  editorialStatus: Schema.optionalKey(ScientSourceEditorialStatus.fields.state),
  resolved: Schema.optionalKey(
    Schema.Struct({
      title: NullableText,
      creators: Schema.Array(Schema.String),
      issuedYear: Schema.NullOr(Schema.Int),
      containerTitle: NullableText,
    }),
  ),
  message: Schema.optionalKey(NonEmptyString),
  /** Library mode: the key this project cites the added source by. */
  citationKey: Schema.optionalKey(CitationKey),
  results: Schema.optionalKey(
    Schema.Array(ScientSourceIdentifierAddItem).annotate({
      description:
        "One per identifierList entry, in order: imported (added, verified), duplicate (already in the Library; sourceId names it), " +
        "identifier-not-found (does not exist; nothing added), unavailable (registry unreachable; nothing added, try again later), or unrecognized (not an identifier).",
    }),
  ),
});

const ScientSourceAddTool = Tool.make("scient_sources_add", {
  description:
    "Add sources to this project's Library after the user explicitly asks; list existing sources first. Repeats add nothing. Several works by DOI, PMID, arXiv ID or ISBN: identifierList (outcome batch, see results). A project PDF: pdfRelativePath (citation fields optional). From PubMed, Semantic Scholar or OpenAlex pass only the identifier (scheme pmid, s2 for a paperId or CorpusId:N, openalex for a W ID). Identifiers are checked at their registry: identifier-not-found and identifier-mismatch (see resolved) add nothing; found metadata replaces your fields (verified); unreachable adds supplied citation fields (unchecked), or returns unavailable for identifiers alone; no identifier is unverified. editorialStatus flags retractions and corrections: tell the user.",
  parameters: ScientSourceAddInput,
  success: ScientSourceAddResult,
  failure: ScientSourcesToolError,
  dependencies,
})
  .annotate(Tool.Title, "Add a project source")
  .annotate(Tool.Readonly, false)
  .annotate(Tool.Destructive, false)
  .annotate(Tool.Idempotent, true)
  .annotate(Tool.OpenWorld, true)
  .annotate(ScientOperation, sourceOperation("sources.add", true));

const ScientSourceAttachPdfTool = Tool.make("scient_sources_attach_pdf", {
  description:
    "Attach a project PDF to a Source after the user explicitly asks. Pass its current revision; if stale, re-read and redo.",
  parameters: Schema.Struct({
    sourceId: NonEmptyString,
    expectedRevision: Schema.Int.check(Schema.isGreaterThan(0)),
    pdfRelativePath: Schema.String.pipe(Schema.check(Schema.isMaxLength(4_096))),
  }),
  success: Schema.Struct({
    outcome: Schema.Literals(["attached", "unchanged", "stale"]),
    sourceId: NonEmptyString,
    revision: Schema.Int.check(Schema.isGreaterThan(0)),
    alsoPinnedIn: AlsoPinnedIn,
  }),
  failure: ScientSourcesToolError,
  dependencies,
})
  .annotate(Tool.Title, "Attach a source PDF")
  .annotate(Tool.Readonly, false)
  .annotate(Tool.Destructive, false)
  .annotate(Tool.Idempotent, true)
  .annotate(Tool.OpenWorld, false)
  .annotate(ScientOperation, sourceOperation("sources.pdf.attach", true));

const ScientSourceDetachPdfTool = Tool.make("scient_sources_detach_pdf", {
  description:
    "Detach one PDF from a Source after the user explicitly asks. Pass its current revision; if stale, re-read and redo.",
  parameters: Schema.Struct({
    sourceId: NonEmptyString,
    attachmentId: NonEmptyString,
    expectedRevision: Schema.Int.check(Schema.isGreaterThan(0)),
  }),
  success: Schema.Struct({
    outcome: Schema.Literals(["removed", "unchanged", "stale", "not-found"]),
    sourceId: NonEmptyString,
    attachmentId: NonEmptyString,
    revision: Schema.NullOr(Schema.Int.check(Schema.isGreaterThan(0))),
    alsoPinnedIn: AlsoPinnedIn,
  }),
  failure: ScientSourcesToolError,
  dependencies,
})
  .annotate(Tool.Title, "Detach a source PDF")
  .annotate(Tool.Readonly, false)
  .annotate(Tool.Destructive, true)
  .annotate(Tool.Idempotent, true)
  .annotate(Tool.OpenWorld, false)
  .annotate(ScientOperation, sourceOperation("sources.pdf.detach", true));

const ScientSourcesBibliographyTool = Tool.make("scient_sources_bibliography", {
  description:
    "Sync references.bib and references.json. Report state. Cite by citationKey (Markdown `bibliography: references.bib`, LaTeX `\\bibliography{references}`). Report changes (added/changed/removed keys) and kept paths (edited/unmanaged). importEdited adds new entries. replaceEdited resets only on request. citationStyle for references and Word: ID from scient_sources_list citationStyles, null clears.",
  parameters: Schema.Struct({
    ...destination,
    replaceEdited: Schema.optionalKey(Schema.Array(ScientManagedBibliographyFileName)),
    importEdited: Schema.optionalKey(Schema.Array(ScientManagedBibliographyFileName)),
    citationStyle: Schema.optionalKey(
      Schema.NullOr(Schema.String.pipe(Schema.check(Schema.isMaxLength(200)))),
    ),
  }),
  success: Schema.Struct({
    ...changedProject,
    ...ScientManagedBibliographyStatus.fields,
    citationStyle: Schema.optionalKey(ScientAgentCitationStyle),
  }),
  failure: ScientSourcesToolError,
  dependencies,
})
  .annotate(Tool.Title, "Write the project bibliography")
  .annotate(Tool.Readonly, false)
  .annotate(Tool.Destructive, false)
  .annotate(Tool.Idempotent, true)
  .annotate(Tool.OpenWorld, true)
  .annotate(ScientOperation, sourceOperation("sources.bibliography", true));

const PageNumber = Schema.Int.check(Schema.isGreaterThanOrEqualTo(1));
const TextOffset = Schema.Int.check(Schema.isGreaterThanOrEqualTo(0));
const SourceTextRange = Schema.Struct({ page: PageNumber, start: TextOffset, end: TextOffset });

export const ScientSourcesFullTextStatus = Schema.Struct({
  pdfs: TextOffset,
  searchable: TextOffset,
  pending: TextOffset,
  withoutText: TextOffset,
  unreadable: TextOffset,
});

const searchParameters = {
  query: Schema.String.pipe(Schema.check(Schema.isMinLength(1), Schema.isMaxLength(500))),
  sourceIds: Schema.optionalKey(
    Schema.Array(NonEmptyString).pipe(Schema.check(Schema.isMaxLength(100))),
  ),
  limit: Schema.optionalKey(Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 25 }))),
};

const sourcesSearchTool = (mode: SourcesBackendMode) =>
  Tool.make("scient_sources_search", {
    description: `Search the full text of ${mode === "project" ? "Source" : "Library"} PDFs: ranked passages with source, PDF and page${mode === "project" ? "" : " (pinned: pinned here, under citationKey)"}; quote a "phrase" to require it. status.pending above zero: text is still being read. Read around a hit with scient_sources_read_text; check quotes with scient_sources_quote_check.`,
    parameters:
      mode === "project"
        ? Schema.Struct(searchParameters)
        : Schema.Struct({
            ...destination,
            ...searchParameters,
            scope: Scope,
            includeSublibraries: Schema.optionalKey(Schema.Boolean),
          }),
    success: Schema.Struct({
      hits: Schema.Array(
        Schema.Struct({
          sourceId: NonEmptyString,
          attachmentId: NonEmptyString,
          title: NullableText,
          page: PageNumber,
          start: TextOffset,
          end: TextOffset,
          passage: Schema.String,
          matchedTerms: Schema.Array(Schema.String),
          pinned: Schema.optionalKey(Schema.Boolean),
          citationKey: Schema.optionalKey(CitationKey),
        }),
      ),
      status: ScientSourcesFullTextStatus,
      warning: Schema.optionalKey(NonEmptyString),
    }),
    failure: ScientSourcesToolError,
    dependencies,
  })
    .annotate(Tool.Title, "Search source full text")
    .annotate(Tool.Readonly, true)
    .annotate(Tool.Destructive, false)
    .annotate(Tool.Idempotent, true)
    .annotate(Tool.OpenWorld, false)
    .annotate(ScientOperation, sourceOperation("sources.search", false));

const ScientSourcesSearchTool = sourcesSearchTool("project");

const ScientSourceReadTextTool = Tool.make("scient_sources_read_text", {
  description:
    "Read one Source PDF's text by page from fromPage; continue at nextPage until null. choose-pdf: pass one listed PDF as attachmentId. no-text: no text layer (often a scan).",
  parameters: Schema.Struct({
    sourceId: NonEmptyString,
    attachmentId: Schema.optionalKey(NonEmptyString),
    fromPage: Schema.optionalKey(PageNumber),
    maxCharacters: Schema.optionalKey(
      Schema.Int.check(Schema.isBetween({ minimum: 1_000, maximum: 30_000 })),
    ),
  }).annotate({
    messageUnexpectedKey:
      "Unknown parameter. Accepted: sourceId, attachmentId, fromPage, maxCharacters",
  }),
  success: Schema.Struct({
    outcome: Schema.Literals([
      "read",
      "no-text",
      "unreadable",
      "no-pdf",
      "source-not-found",
      "choose-pdf",
    ]),
    attachmentId: Schema.optionalKey(NonEmptyString),
    pageCount: Schema.optionalKey(TextOffset),
    complete: Schema.optionalKey(Schema.Boolean),
    pages: Schema.optionalKey(
      Schema.Array(Schema.Struct({ page: PageNumber, text: Schema.String })),
    ),
    nextPage: Schema.optionalKey(Schema.NullOr(PageNumber)),
    attachments: Schema.optionalKey(
      Schema.Array(Schema.Struct({ attachmentId: NonEmptyString, fileName: NonEmptyString })),
    ),
  }),
  failure: ScientSourcesToolError,
  dependencies,
})
  .annotate(Tool.Title, "Read source text")
  .annotate(Tool.Strict, true)
  .annotate(Tool.Readonly, true)
  .annotate(Tool.Destructive, false)
  .annotate(Tool.Idempotent, true)
  .annotate(Tool.OpenWorld, false)
  .annotate(ScientOperation, sourceOperation("sources.text.read", false));

const quoteCheckParameters = {
  quotes: Schema.Array(
    Schema.Struct({
      quote: Schema.String.pipe(Schema.check(Schema.isMinLength(1), Schema.isMaxLength(4_000))),
      sourceId: Schema.optionalKey(NonEmptyString),
    }),
  ).pipe(Schema.check(Schema.isMinLength(1), Schema.isMaxLength(25))),
};

const sourceQuoteCheckTool = (mode: SourcesBackendMode) =>
  Tool.make("scient_sources_quote_check", {
    description:
      "Check quotes against the stored text of Source PDFs before giving them. exact, or normalized (spacing, ligatures, dashes, hyphens evened out), returns the stored text and page: quote that. ambiguous: it occurs more than once; lengthen it. not-found returns the closest passages. No sourceId: the whole Library.",
    parameters:
      mode === "project"
        ? Schema.Struct(quoteCheckParameters)
        : Schema.Struct({
            ...destination,
            ...quoteCheckParameters,
            scope: Scope,
            includeSublibraries: Schema.optionalKey(Schema.Boolean),
          }),
    success: Schema.Struct({
      warning: Schema.optionalKey(NonEmptyString),
      results: Schema.Array(
        Schema.Struct({
          outcome: Schema.Literals([
            "exact",
            "normalized",
            "ambiguous",
            "not-found",
            "not-indexed",
            "no-text",
            "source-not-found",
          ]),
          sourceId: Schema.optionalKey(NonEmptyString),
          attachmentId: Schema.optionalKey(NonEmptyString),
          ranges: Schema.optionalKey(Schema.Array(SourceTextRange)),
          text: Schema.optionalKey(Schema.String),
          prefix: Schema.optionalKey(Schema.String),
          suffix: Schema.optionalKey(Schema.String),
          sourceIds: Schema.optionalKey(Schema.Array(NonEmptyString)),
          closest: Schema.optionalKey(
            Schema.Array(
              Schema.Struct({ sourceId: NonEmptyString, page: PageNumber, passage: Schema.String }),
            ),
          ),
          pending: Schema.optionalKey(TextOffset),
        }),
      ),
    }),
    failure: ScientSourcesToolError,
    dependencies,
  })
    .annotate(Tool.Title, "Check quotes against sources")
    .annotate(Tool.Readonly, true)
    .annotate(Tool.Destructive, false)
    .annotate(Tool.Idempotent, true)
    .annotate(Tool.OpenWorld, false)
    .annotate(ScientOperation, sourceOperation("sources.quote.check", false));

const ScientSourceQuoteCheckTool = sourceQuoteCheckTool("project");

const ZoteroConnectionInput = ZoteroConnection.annotate({
  description:
    "local: Zotero on this computer; web: zotero.org with the Accounts key. Omit for whichever is ready, local first.",
});
const ZoteroItemKey = Schema.String.check(Schema.isPattern(/^[23456789A-Z]{8}$/u));
const ZoteroLibraryInput = ZoteroGroupId.annotate({
  description: "A group's ID from browse groups; omit for My Library.",
});
const ZoteroRefreshFields = Schema.Array(ScientSourceZoteroRefreshField).pipe(
  Schema.check(Schema.isMaxLength(32)),
);

export const ScientSourcesZoteroBrowseResult = Schema.Struct({
  state: ZoteroConnectionState,
  connection: Schema.NullOr(ZoteroConnection),
  canWrite: Schema.Boolean,
  message: NonEmptyString,
  groups: Schema.Array(
    Schema.Struct({ id: NonEmptyString, name: NonEmptyString, canWrite: Schema.Boolean }),
  ),
  collections: Schema.Array(
    Schema.Struct({ key: NonEmptyString, name: NonEmptyString, parentKey: NullableText }),
  ),
  items: Schema.Array(
    Schema.Struct({
      itemKey: NonEmptyString,
      type: ScientSourceType,
      title: NullableText,
      creator: NullableText,
      issuedYear: Schema.NullOr(Schema.Int),
      doi: NullableText,
      pdfCount: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)),
      sourceId: NullableText,
    }),
  ).pipe(Schema.check(Schema.isMaxLength(50))),
  total: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)),
  nextStart: Schema.NullOr(Schema.Int.check(Schema.isGreaterThanOrEqualTo(0))),
});

const ScientSourcesZoteroBrowseTool = Tool.make("scient_sources_zotero_browse", {
  description:
    "Browse Zotero status, groups, collections and a page of references by collection or query. sourceId marks items already in this Library. If state differs from ready, report message.",
  parameters: Schema.Struct({
    connection: Schema.optionalKey(ZoteroConnectionInput),
    library: Schema.optionalKey(ZoteroLibraryInput),
    collectionKey: Schema.optionalKey(ZoteroItemKey),
    includeSubcollections: Schema.optionalKey(Schema.Boolean),
    query: Schema.optionalKey(Schema.String.pipe(Schema.check(Schema.isMaxLength(500)))),
    start: Schema.optionalKey(Schema.Int.check(Schema.isGreaterThanOrEqualTo(0))),
    limit: Schema.optionalKey(Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 50 }))),
  }),
  success: ScientSourcesZoteroBrowseResult,
  failure: ScientSourcesToolError,
  dependencies,
})
  .annotate(Tool.Title, "Browse the Zotero library")
  .annotate(Tool.Readonly, true)
  .annotate(Tool.Destructive, false)
  .annotate(Tool.Idempotent, true)
  .annotate(Tool.OpenWorld, true)
  .annotate(ScientOperation, sourceOperation("sources.zotero.browse", false));

export const ScientSourcesZoteroImportResult = Schema.Struct({
  ...changedProject,
  imported: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)),
  skipped: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)),
  failed: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)),
  items: Schema.Array(
    Schema.Struct({
      itemKey: NonEmptyString,
      outcome: Schema.Literals(["imported", "skipped", "failed", "pending"]),
      duplicate: Schema.optionalKey(SourceDuplicateCheck.fields.kind),
      sourceId: NullableText,
      message: NullableText,
    }),
  ).pipe(Schema.check(Schema.isMaxLength(500))),
  /** What Zotero holds for the imported references that was not brought; tell the user. */
  notBrought: Schema.optionalKey(
    Schema.Array(Schema.Struct({ what: Schema.String, amount: Schema.String })),
  ),
  /** A collection or library larger than one call: how many are still to come, and its run. */
  remaining: Schema.optionalKey(Schema.Int.check(Schema.isGreaterThanOrEqualTo(1))),
  runId: Schema.optionalKey(NonEmptyString),
});

/** Library mode: intake from a project pins what it brings in unless this is false. */
const pinParameter = {
  pin: Schema.optionalKey(Schema.Boolean.annotate({ description: "false: not pinned here" })),
};

const zoteroImportParameters = {
  connection: Schema.optionalKey(ZoteroConnectionInput),
  library: Schema.optionalKey(ZoteroLibraryInput),
  itemKeys: Schema.optionalKey(
    Schema.Array(ZoteroItemKey).pipe(Schema.check(Schema.isMinLength(1), Schema.isMaxLength(500))),
  ),
  collectionKey: Schema.optionalKey(ZoteroItemKey),
  includeSubcollections: Schema.optionalKey(Schema.Boolean),
  all: Schema.optionalKey(Schema.Boolean),
  runId: Schema.optionalKey(Schema.String.pipe(Schema.check(Schema.isMaxLength(120)))),
  possibleMetadataMatchOverrides: Schema.optionalKey(
    Schema.Array(ZoteroItemKey).pipe(Schema.check(Schema.isMaxLength(500))),
  ),
};

const zoteroImportTool = (mode: SourcesBackendMode) =>
  Tool.make("scient_sources_zotero_import", {
    description:
      "Import from the user's Zotero library after the user asks: itemKeys, a collectionKey or all, with notes, tags, PDFs and citation keys. Already imported: skipped (same-origin); possible-metadata-match: skipped unless in possibleMetadataMatchOverrides. At most 500 per call; if the result has remaining, call again with only its runId.",
    parameters:
      mode === "project"
        ? Schema.Struct(zoteroImportParameters)
        : Schema.Struct({
            ...destination,
            ...zoteroImportParameters,
            ...pinParameter,
          }),
    success: ScientSourcesZoteroImportResult,
    failure: ScientSourcesToolError,
    dependencies,
  })
    .annotate(Tool.Title, "Import from Zotero")
    .annotate(Tool.Readonly, false)
    .annotate(Tool.Destructive, false)
    .annotate(Tool.Idempotent, true)
    .annotate(Tool.OpenWorld, true)
    .annotate(ScientOperation, sourceOperation("sources.zotero.import", true));

const ScientSourcesZoteroImportTool = zoteroImportTool("project");

const ScientSourcesZoteroRefreshTool = Tool.make("scient_sources_zotero_refresh", {
  description:
    "Bring Zotero changes into imported sources (all or sourceIds). Reports only changed or problem sources. Ask the user about conflicts (fields kept local), then pass field names in useZotero or keepLocal.",
  parameters: Schema.Struct({
    sourceIds: Schema.optionalKey(
      Schema.Array(NonEmptyString).pipe(
        Schema.check(Schema.isMinLength(1), Schema.isMaxLength(500)),
      ),
    ),
    connection: Schema.optionalKey(ZoteroConnectionInput),
    useZotero: Schema.optionalKey(ZoteroRefreshFields),
    keepLocal: Schema.optionalKey(ZoteroRefreshFields),
    olderCopy: Schema.optionalKey(
      Schema.Boolean.annotate({
        description: "With sourceIds, if the user agrees: take a copy reported as olderCopy.",
      }),
    ),
  }),
  success: Schema.Struct({
    connection: ZoteroConnection,
    unchanged: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)),
    items: Schema.Array(ScientSourceZoteroRefreshItem).pipe(Schema.check(Schema.isMaxLength(500))),
  }),
  failure: ScientSourcesToolError,
  dependencies,
})
  .annotate(Tool.Title, "Refresh from Zotero")
  .annotate(Tool.Readonly, false)
  .annotate(Tool.Destructive, false)
  .annotate(Tool.Idempotent, true)
  .annotate(Tool.OpenWorld, true)
  .annotate(ScientOperation, sourceOperation("sources.zotero.refresh", true));

const ScientSourcesZoteroSendTool = Tool.make("scient_sources_zotero_send", {
  description:
    "Send sources to zotero.org after the user asks. Create and link or update items in the user's library or a group with canWrite. Needs an Accounts Zotero key with write access. On changed-in-zotero, edits stay. Refresh those items, then resend.",
  parameters: Schema.Struct({
    sourceIds: Schema.Array(NonEmptyString).pipe(
      Schema.check(Schema.isMinLength(1), Schema.isMaxLength(100)),
    ),
    library: Schema.optionalKey(ZoteroLibraryInput),
    pdfs: Schema.optionalKey(
      Schema.Boolean.annotate({ description: "Also upload each PDF Zotero lacks." }),
    ),
  }),
  success: ScientSourceZoteroSendResult,
  failure: ScientSourcesToolError,
  dependencies,
})
  .annotate(Tool.Title, "Send to Zotero")
  .annotate(Tool.Readonly, false)
  .annotate(Tool.Destructive, true)
  .annotate(Tool.Idempotent, true)
  .annotate(Tool.OpenWorld, true)
  .annotate(ScientOperation, sourceOperation("sources.zotero.send", true));
export const ScientSourcesCollectionsResult = Schema.Struct({
  collections: Schema.Array(
    Schema.Struct({
      collectionId: NonEmptyString,
      name: NonEmptyString,
      parentCollectionId: Schema.optionalKey(NonEmptyString),
      /** Library mode: this project's sources in it, as `list` shows them by default. */
      sourceCount: Schema.Int,
      /** Library mode: the whole Library's sources in it (`list` scope library). */
      librarySourceCount: Schema.optionalKey(Schema.Int),
    }),
  ),
  savedSearches: Schema.Array(
    Schema.Struct({ searchId: NonEmptyString, name: NonEmptyString, filter: ScientSourceFilter }),
  ),
  tags: Schema.Array(Schema.Struct({ tag: Schema.String, count: Schema.Int })).pipe(
    Schema.check(Schema.isMaxLength(200)),
  ),
  studyDesigns: Schema.Array(
    Schema.Struct({ studyDesign: ScientSourceStudyDesign, count: Schema.Int }),
  ),
  topics: Schema.Array(Schema.Struct({ topic: Schema.String, count: Schema.Int })).pipe(
    Schema.check(Schema.isMaxLength(200)),
  ),
  /** Sources whose study design and topics are still being looked up. */
  categorizing: Schema.optionalKey(Schema.Int),
  message: Schema.optionalKey(Schema.String),
});

const ScientSourcesCollectionsTool = Tool.make("scient_sources_collections", {
  description:
    "Read collections (with source counts and parents), saved searches (with filters) and the most used tags, topics and study designs.",
  parameters: Tool.EmptyParams,
  success: ScientSourcesCollectionsResult,
  failure: ScientSourcesToolError,
  dependencies,
})
  .annotate(Tool.Title, "Read source collections")
  .annotate(Tool.Readonly, true)
  .annotate(Tool.Destructive, false)
  .annotate(Tool.Idempotent, true)
  .annotate(Tool.OpenWorld, false)
  .annotate(ScientOperation, sourceOperation("sources.collections", false));

const ORGANIZE_DESCRIPTION =
  "Change collections or saved searches after the user asks. A source can be in several collections; membership never changes source records. create-collection with an existing name reuses it (existing); parentCollectionId nests it; move-collection changes it (null: top level). delete-collection keeps its sources (restore-collection undoes it). save-search with an existing name replaces its filter. unknownSourceIds were not added.";

const organizeTool = <P extends Schema.Top, S extends Schema.Top>(
  description: string,
  change: P,
  success: S,
) =>
  Tool.make("scient_sources_organize", {
    description,
    parameters: Schema.Struct({ ...destination, change }),
    success,
    failure: ScientSourcesToolError,
    dependencies,
  })
    .annotate(Tool.Title, "Organize sources")
    .annotate(Tool.Readonly, false)
    .annotate(Tool.Destructive, false)
    .annotate(Tool.Idempotent, true)
    .annotate(Tool.OpenWorld, false)
    .annotate(ScientOperation, sourceOperation("sources.organize", true));

const ScientSourcesOrganizeTool = organizeTool(
  ORGANIZE_DESCRIPTION,
  ScientSourcesOrganizeAction,
  ScientSourcesOrganizeResult,
);

const LibrarySourceIds = Schema.Array(NonEmptyString).pipe(
  Schema.check(Schema.isMinLength(2), Schema.isMaxLength(20)),
);

const DistinctPair = Schema.Array(NonEmptyString).pipe(
  Schema.check(Schema.isMinLength(2), Schema.isMaxLength(2)),
);

/** Library mode adds pins and merges to the same action list. */
export const ScientSourcesLibraryOrganizeAction = Schema.Union([
  ...NestedLibraryChange.members,
  ...ScientSourcesOrganizeAction.members,
  Schema.Struct({
    action: Schema.Literal("pin"),
    sourceId: NonEmptyString,
    note: Schema.optionalKey(NullableText),
    noteBase: Schema.optionalKey(NullableText),
    citationKey: Schema.optionalKey(CitationKey),
  }),
  Schema.Struct({ action: Schema.Literal("unpin"), citationKey: NonEmptyString }),
  Schema.Struct({
    action: Schema.Literal("merge"),
    sourceIds: LibrarySourceIds,
    survivorId: Schema.optionalKey(NonEmptyString),
  }),
  Schema.Struct({ action: Schema.Literal("undo-merge"), mergeId: NonEmptyString }),
  Schema.Struct({ action: Schema.Literal("mark-distinct"), sourceIds: DistinctPair }),
  Schema.Struct({ action: Schema.Literal("clear-distinct"), sourceIds: DistinctPair }),
  Schema.Struct({ action: Schema.Literal("move-back") }),
  Schema.Struct({ action: Schema.Literal("dismiss-move-summary") }),
  ...ScientSourcesPinRepairAction.members,
  Schema.Struct({
    action: Schema.Literal("restore-pre-move"),
    archiveId: Schema.optionalKey(NonEmptyString),
    abandon: Schema.optionalKey(Schema.Boolean),
  }),
  Schema.Struct({
    action: Schema.Literal("export-package"),
    relativePath: Schema.optionalKey(NonEmptyString),
    inFolder: Schema.optionalKey(NonEmptyString),
  }),
  Schema.Struct({ action: Schema.Literal("import-package"), relativePath: NonEmptyString }),
  Schema.Struct({ action: Schema.Literal("list-package-imports") }),
  Schema.Struct({ action: Schema.Literal("undo-import"), importId: NonEmptyString }),
  Schema.Struct({ action: Schema.Literal("back-up-library"), inFolder: NonEmptyString }),
  Schema.Struct({ action: Schema.Literal("restore-library"), fromFolder: NonEmptyString }),
  Schema.Struct({ action: Schema.Literal("put-back-library"), folder: NonEmptyString }),
  Schema.Struct({ action: Schema.Literal("cancel-restore"), restoreId: NonEmptyString }),
  Schema.Struct({ action: Schema.Literal("add-from-library"), fromFolder: NonEmptyString }),
  Schema.Struct({ action: Schema.Literal("undo-join"), joinId: NonEmptyString }),
]);
export type ScientSourcesLibraryOrganizeAction = typeof ScientSourcesLibraryOrganizeAction.Type;

export const ScientSourcesLibraryOrganizeResult = Schema.Struct({
  ...changedProject,
  ...ScientSourcesOrganizeResult.fields,
  promotedFolder: Schema.optionalKey(NonEmptyString),
  libraryId: Schema.optionalKey(NonEmptyString),
  outcome: Schema.Literals([
    "library-edited",
    ...ScientSourcesOrganizeResult.fields.outcome.literals,
    "pinned",
    "unpinned",
    "not-pinned",
    "merged",
    "already-merged",
    "undone",
    "already-undone",
    "survivor-missing",
    "loser-missing",
    "moved-back",
    "not-moved",
    "project-store-present",
    "dismissed",
    "nothing-to-dismiss",
    "marked",
    "cleared",
    "linked",
    "unlinked",
    "not-linked",
    "kept-separate",
    "stale",
    "restored",
    "no-archive",
    "archive-changed",
    "exported",
    "listed",
    "imported",
    "not-a-package",
    "package-changed",
    "backup-started",
    "backup-running",
    "restore-requested",
    "restore-cancelled",
    "nothing-waiting",
    "restore-begun",
    "another-restore",
    "restore-preparing",
    "restore-failed",
    "join-started",
    "join-running",
    "join-undone",
    "join-not-found",
    "join-busy",
  ]),
  pin: Schema.optionalKey(
    Schema.Struct({
      citationKey: CitationKey,
      sourceId: NonEmptyString,
      note: Schema.optionalKey(Schema.String),
    }),
  ),
  /** What each merge kept; undo-merge takes its mergeId. */
  merges: Schema.optionalKey(
    Schema.Array(
      Schema.Struct({
        mergeId: NonEmptyString,
        survivorId: NonEmptyString,
        mergedSourceId: NonEmptyString,
        keptDifferent: Schema.Array(Schema.String),
      }),
    ),
  ),
  survivorId: Schema.optionalKey(NonEmptyString),
  /** unpin: the paper's other keys here (after a merge), taken out with it. */
  alsoUnpinned: Schema.optionalKey(Schema.Array(CitationKey)),
  /** Sources a merge stopped at (missing or failed) and did not reach; the listed merges landed. */
  notMerged: Schema.optionalKey(Schema.Array(NonEmptyString)),
  unrevertedFields: Schema.optionalKey(Schema.Array(Schema.String)),
  alsoPinnedIn: AlsoPinnedIn,
  restoredSources: Schema.optionalKey(Schema.Int),
  restoredPdfs: Schema.optionalKey(Schema.Int),
  packagePath: Schema.optionalKey(NonEmptyString),
  packageReport: Schema.optionalKey(ScientProjectPackageReport),
  packageImports: Schema.optionalKey(ScientProjectPackageImports),
  packageImportDiagnostics: Schema.optionalKey(Schema.Array(Schema.String)),
  /** undo-join: sources moved to the Trash, and sources left because they changed since. */
  joinUndone: Schema.optionalKey(
    Schema.Struct({
      trashed: Schema.Int,
      left: Schema.Int,
      leftSourceIds: Schema.optionalKey(Schema.Array(NonEmptyString)),
    }),
  ),
  /** Backup, restore and adding from another Library: where each stands after the change. */
  libraryCopies: Schema.optionalKey(ScientSourcesLibraryCopies),
  /** What a started backup, restore or addition means for the user. */
  message: Schema.optionalKey(Schema.String),
});

const ScientSourcesLibraryOrganizeTool = organizeTool(
  "On request. edit-library: parent (. root), id edits, relative folder. move-papers removes originals. promote-library makes a linked leaf a project. pin: project note, citationKey selects pin. Pass prior noteBase, reconcile stale pin.note. Collections overlap, reuse names. parentCollectionId nests/moves, null resets. Deletion keeps papers, restore-collection undoes. save-search replaces by name. Check unknownSourceIds. merge duplicates (undo-merge: mergeId), reject pairs via mark-distinct/clear-distinct. Confirm libraryMatch with user before link-pin(sourceId,librarySourceId). Undo: unlink-pin. Reject: keep-pin-separate/clear-pin-separate. move-back to project. dismiss-move-summary hides notice. restore-pre-move: sealed copy, abandon keeps partial data. export-package: direct pins, project notes, reviews, records, PDFs, highlights. Excludes personal notes and searches. Use relativePath or dated inFolder outside .scient/packages. import-package by relativePath. Check list-package-imports canUndo. undo-import by importId removes unchanged additions, keeps Library papers. Library: absolute folders, see libraryCopies. back-up-library: dated inFolder. Next launch: restore-library fromFolder or put-back-library via recentChanges kept.path. cancel-restore by restoreId. add-from-library adds missing fromFolder. undo-join by joinId from recentChanges or libraryCopies.join.",
  ScientSourcesLibraryOrganizeAction,
  ScientSourcesLibraryOrganizeResult,
);

const ScientSourcesBulkUpdateTool = Tool.make("scient_sources_bulk_update", {
  description:
    "Change up to 500 sources after the user asks. Add/remove tags (case-insensitive) or collection memberships, set type (other needs customType), or fill collections with {themes: [{name, parent?, sourceIds}]} (creates missing collections and parents). Tag and type edits make agent-credited revisions per source. Per-source outcomes. Other sources continue after failures. Undo with change {undoBatchId: undo.batchId}. Later edits stay (conflicts). Retry same undo (skips finished parts). Remove per source via scient_sources_remove.",
  parameters: Schema.Struct({ change: ScientSourcesBulkRequestChange }),
  success: ScientSourcesBulkResult,
  failure: ScientSourcesToolError,
  dependencies,
})
  .annotate(Tool.Title, "Edit many sources")
  .annotate(Tool.Readonly, false)
  .annotate(Tool.Destructive, false)
  .annotate(Tool.Idempotent, true)
  .annotate(Tool.OpenWorld, false)
  .annotate(ScientOperation, sourceOperation("sources.bulk_update", true));

const FileFormat = Schema.Literals(["bibtex", "ris", "csl-json", "endnote-xml"]);
const FileReportEntry = Schema.Struct({
  line: Schema.NullOr(Schema.Int),
  citationKey: Schema.NullOr(Schema.String),
  reason: Schema.String,
});
const FieldLoss = Schema.Struct({
  field: Schema.String,
  reason: Schema.optionalKey(Schema.String),
  entryCount: Schema.Int,
  citationKeys: Schema.Array(Schema.String),
});

export const ScientSourcesImportFileResult = Schema.Struct({
  ...changedProject,
  format: FileFormat,
  entryCount: Schema.Int,
  importedCount: Schema.Int,
  imported: Schema.Array(
    Schema.Struct({ sourceId: NonEmptyString, citationKey: Schema.NullOr(Schema.String) }),
  ).pipe(Schema.check(Schema.isMaxLength(100))),
  alreadyInLibrary: Schema.Int,
  failed: Schema.Array(FileReportEntry),
  remaining: Schema.Int,
  unreadable: Schema.Array(FileReportEntry),
  notKept: Schema.Array(FieldLoss),
  withoutCitationKey: Schema.Int,
  /** Later entries for a work an earlier entry gave: one source, cited by both keys. */
  sameWork: Schema.Array(Schema.Struct({ citationKey: Schema.String, sameAs: Schema.String })),
  /** File keys that already cite another source in this project, which keeps them. */
  citationKeysTaken: Schema.Array(Schema.String),
  /** Author lists the file ended with "and others"; completedFromDoi when the DOI gave the rest. */
  incompleteAuthorLists: Schema.Array(
    Schema.Struct({ citationKey: Schema.String, completedFromDoi: Schema.Boolean }),
  ),
  /** PDFs from the file's file, L1/L4 or pdf-urls fields attached to imported sources. */
  pdfsAttached: Schema.Int,
});

const importFileParameters = {
  relativePath: Schema.String.pipe(Schema.check(Schema.isMaxLength(4_096))),
  format: Schema.optionalKey(
    FileFormat.annotate({ description: "Only when the extension does not say." }),
  ),
};

const importFileTool = (mode: SourcesBackendMode) =>
  Tool.make("scient_sources_import_file", {
    description:
      "Import project references after the user asks (.bib BibTeX/BibLaTeX, .ris, CSL-JSON .json or EndNote .xml). Keeps identifiers, tags, notes and keys (one source per work, even with several keys). Skips existing entries. Identifiers stay unchecked. Up to 500 new entries per call. Repeat while remaining > 0. Report unreadable, notKept and citationKeysTaken.",
    parameters:
      mode === "project"
        ? Schema.Struct(importFileParameters)
        : Schema.Struct({ ...destination, ...importFileParameters, ...pinParameter }),
    success: ScientSourcesImportFileResult,
    failure: ScientSourcesToolError,
    dependencies,
  })
    .annotate(Tool.Title, "Import a reference file")
    .annotate(Tool.Readonly, false)
    .annotate(Tool.Destructive, false)
    .annotate(Tool.Idempotent, true)
    .annotate(Tool.OpenWorld, false)
    .annotate(ScientOperation, sourceOperation("sources.import.file", true));

const ScientSourcesImportFileTool = importFileTool("project");

const ScientSourcesExportTool = Tool.make("scient_sources_export", {
  description:
    "Export citations by key (all or sourceIds) to a project .bib, .ris, CSL-JSON .json or EndNote .xml. includeNotes adds notes. overwrite permits replacement. Report notKept. Whole-Library backup uses scient_sources_organize back-up-library.",
  parameters: Schema.Struct({
    ...destination,
    relativePath: Schema.String.pipe(Schema.check(Schema.isMaxLength(4_096))),
    format: FileFormat,
    sourceIds: Schema.optionalKey(
      Schema.Array(NonEmptyString).pipe(Schema.check(Schema.isMaxLength(20_000))),
    ),
    includeNotes: Schema.optionalKey(Schema.Boolean),
    overwrite: Schema.optionalKey(Schema.Boolean),
  }),
  success: Schema.Struct({
    ...changedProject,
    outcome: Schema.Literals(["written", "exists"]),
    relativePath: NonEmptyString,
    sourceCount: Schema.Int,
    missingSourceIds: Schema.Array(NonEmptyString),
    notKept: Schema.Array(FieldLoss),
  }),
  failure: ScientSourcesToolError,
  dependencies,
})
  .annotate(Tool.Title, "Export project citations to a file")
  .annotate(Tool.Readonly, false)
  .annotate(Tool.Destructive, false)
  .annotate(Tool.Idempotent, true)
  .annotate(Tool.OpenWorld, false)
  .annotate(ScientOperation, sourceOperation("sources.export", true));

const ScientSourceSavePageTool = Tool.make("scient_sources_save_page", {
  description:
    "Save a web page after the user asks, keeping a passage in its Library note. Pass meta tags (citation_*, dc.*, prism.*, og:*), e.g. from preview_evaluate. Checks stated DOI, PMID or arXiv ID and uses registry metadata if titles agree. A mismatch saves the page. Repeat saves add only new passages. link: true with only a url saves the paper it names, unopened, or nothing. PDFs use scient_paper_get or scient_sources_add.",
  parameters: Schema.Struct({
    ...destination,
    url: Schema.String.pipe(Schema.check(Schema.isMinLength(1), Schema.isMaxLength(4_096))),
    title: Schema.optionalKey(Schema.String.pipe(Schema.check(Schema.isMaxLength(2_000)))),
    passage: Schema.optionalKey(Schema.String.pipe(Schema.check(Schema.isMaxLength(20_000)))),
    link: Schema.optionalKey(Schema.Boolean),
    meta: Schema.optionalKey(
      Schema.Array(
        Schema.Struct({
          name: Schema.String.pipe(Schema.check(Schema.isMaxLength(200))),
          content: Schema.String.pipe(Schema.check(Schema.isMaxLength(4_000))),
        }),
      ).pipe(Schema.check(Schema.isMaxLength(400))),
    ),
  }),
  success: Schema.Struct({
    ...changedProject,
    outcome: Schema.Literals(["added", "existing", "not-added"]),
    sourceId: Schema.NullOr(NonEmptyString),
    revision: Schema.NullOr(Schema.Int.check(Schema.isGreaterThan(0))),
    passageSaved: Schema.Boolean,
    reason: Schema.optionalKey(
      Schema.Literals(["identifier-not-found", "identifier-mismatch", "possible-duplicate"]),
    ),
    message: Schema.optionalKey(Schema.String),
    matchingSourceIds: Schema.optionalKey(Schema.Array(NonEmptyString)),
  }),
  failure: ScientSourcesToolError,
  dependencies,
})
  .annotate(Tool.Title, "Save a web page to sources")
  .annotate(Tool.Readonly, false)
  .annotate(Tool.Destructive, false)
  .annotate(Tool.Idempotent, true)
  .annotate(Tool.OpenWorld, true)
  .annotate(ScientOperation, sourceOperation("sources.page.save", true));

const sourcesCiteTool = (mode: SourcesBackendMode) =>
  Tool.make("scient_sources_cite", {
    description: `Cite IDs or keys as [@a; @b] or \\cite{a,b}.${mode === "project" ? "" : " Pins each source and cites its local key. Pass the libraryId managing the document's references.bib."} Name references.bib in the document. Tell the user about identifier mismatches, retractions or notices. These checks do not block citation.`,
    parameters: Schema.Struct({
      ...destination,
      sources: Schema.Array(NonEmptyString).pipe(
        Schema.check(Schema.isMinLength(1), Schema.isMaxLength(20)),
      ),
      format: Schema.optionalKey(Schema.Literals(["markdown", "latex"])),
    }),
    success: Schema.Struct({
      ...changedProject,
      citation: Schema.String,
      sources: Schema.Array(
        Schema.Struct({
          sourceId: NonEmptyString,
          citationKey: NonEmptyString,
          title: NullableText,
          status: ScientReferenceStatus,
          problems: Schema.Array(
            Schema.Struct({
              kind: Schema.Union([
                ScientReferenceFindingKind,
                Schema.Literals(["not-checked", "no-identifier"]),
              ]),
              message: NonEmptyString,
            }),
          ),
        }),
      ),
      notFound: Schema.Array(Schema.String),
      bibliography: Schema.Literals(["current", "edited", "unmanaged", "absent"]),
    }),
    failure: ScientSourcesToolError,
    dependencies,
  })
    .annotate(Tool.Title, "Cite Library sources")
    .annotate(Tool.Readonly, false)
    .annotate(Tool.Destructive, false)
    .annotate(Tool.Idempotent, true)
    .annotate(Tool.OpenWorld, true)
    .annotate(ScientOperation, sourceOperation("sources.cite", true));

const ScientSourcesCiteTool = sourcesCiteTool("project");

export const ScientSourcesToolkit = Toolkit.make(
  ScientSourcesListTool,
  ScientSourceGetTool,
  ScientSourceNoteUpdateTool,
  ScientSourceMetadataUpdateTool,
  ScientSourceRemoveTool,
  ScientSourceRestoreTool,
  ScientSourceRevertTool,
  ScientSourceCheckTool,
  ScientSourceAddTool,
  ScientSourceAttachPdfTool,
  ScientSourceDetachPdfTool,
  ScientSourcesBibliographyTool,
  ScientSourcesCiteTool,
  ScientSourcesSearchTool,
  ScientSourceReadTextTool,
  ScientSourceQuoteCheckTool,
  ScientSourceSavePageTool,
  ScientSourcesImportFileTool,
  ScientSourcesExportTool,
  ScientSourcesZoteroBrowseTool,
  ScientSourcesZoteroImportTool,
  ScientSourcesZoteroRefreshTool,
  ScientSourcesZoteroSendTool,
  ScientSourcesCollectionsTool,
  ScientSourcesOrganizeTool,
  ScientSourcesBulkUpdateTool,
);

/** The same tools in the same order, with the library backend's scope, pins and merges. */
export const ScientSourcesLibraryToolkit = Toolkit.make(
  sourcesListTool("library"),
  sourceGetTool("library"),
  sourceNoteUpdateTool("library"),
  ScientSourceLibraryMetadataUpdateTool,
  sourceRemoveTool("library"),
  ScientSourceRestoreTool,
  ScientSourceRevertTool,
  ScientSourceCheckTool,
  ScientSourceAddTool,
  ScientSourceAttachPdfTool,
  ScientSourceDetachPdfTool,
  ScientSourcesBibliographyTool,
  sourcesCiteTool("library"),
  sourcesSearchTool("library"),
  ScientSourceReadTextTool,
  sourceQuoteCheckTool("library"),
  ScientSourceSavePageTool,
  importFileTool("library"),
  ScientSourcesExportTool,
  ScientSourcesZoteroBrowseTool,
  zoteroImportTool("library"),
  ScientSourcesZoteroRefreshTool,
  ScientSourcesZoteroSendTool,
  ScientSourcesCollectionsTool,
  ScientSourcesLibraryOrganizeTool,
  ScientSourcesBulkUpdateTool,
);
