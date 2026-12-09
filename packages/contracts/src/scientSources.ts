import {
  LiteratureWatchBriefing,
  LiteratureWatchBriefingSummary,
  LiteratureWatchDefinition,
  LiteratureWatchQueries,
  LiteratureWatchService,
  LiteratureWatchServiceProbe,
  LiteratureWatchSettingsPatch,
  MAX_SOURCE_IDENTIFIER_BATCH,
  ScientLibraryRecentChanges,
  ScientSourceUses,
  ScientSourceCitationKeys,
  ScientSourceIdentifierAddItem,
  ScientSourceEditableMetadata,
  ScientSourceImportOperation,
  ScientSourceMetadataDiagnostic,
  ScientSourceMetadataUpdateResult as ScientSourceMetadataUpdateResultFields,
  ScientSourceNote,
  ScientSourceNoteUpdateResult as ScientSourceNoteUpdateResultFields,
  ScientSourceRecord,
  ScientSourcePermanentDeletionResult,
  ScientSourceRemovalResult as ScientSourceRemovalResultFields,
  ScientSourceRestoreResult,
  ScientSourceRevertResult as ScientSourceRevertResultFields,
  ScientSourceRevisionSummary,
  ScientSourceSummary,
  ScientSourceTrashListing,
  ScientSourcePreflightItem,
  ScientSourceWebPage,
  ScientSourcesBulkRequestChange,
  ScientSourcesBulkResult,
  ScientReviewCombineReport,
  ScientReviewVersionDifferences,
  ScientReviewVersionSummary,
  ScientSystematicReviewAction,
  ScientSystematicReviewChangeResult,
  ScientSystematicReviewDetail,
  ScientSystematicReviewList,
  ScientSourcesOrganization,
  ScientSourcesOrganizeAction,
  ScientSourcesOrganizeResult as ScientSourcesOrganizeResultFields,
  ScientSourcesOverview as ScientSourcesStoreOverview,
  ScientSourceZoteroRefreshField,
  ScientSourceZoteroRefreshResult,
  ScientSourceZoteroSendResult,
  ZoteroConnection,
  ZoteroConnectionStatus,
  ZoteroCollection,
  ZoteroCollectionsResult,
  ZoteroGroup,
  ZoteroGroupId,
  ZoteroImportScope,
  ZoteroLibraryPage,
} from "@scientfactory/scient-sources";
import {
  BibliographyFormatSchema,
  BibliographyFieldLoss,
  BibliographyImportReport,
} from "@scientfactory/scient-sources/bibliography";
import * as Schema from "effect/Schema";
import * as Multipart from "effect/http/Multipart";
import * as HttpApiSchema from "effect/http-api/HttpApiSchema";

import { AssetCreateUrlResult } from "./assets.ts";
import { TrimmedNonEmptyString } from "./baseSchemas.ts";

const NonEmptyString = Schema.Trimmed.check(Schema.isNonEmpty());
const BoundedPageSize = Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 100 }));
const Count = Schema.Int.check(Schema.isGreaterThanOrEqualTo(0));

/** This project's pinned sources, or the whole personal library; only a library server reads it. */
export const ScientSourcesScope = Schema.Literals(["project", "library"]);
export type ScientSourcesScope = typeof ScientSourcesScope.Type;

/** False brings sources into the personal library without pinning them in this project. */
const PinRequest = Schema.optionalKey(Schema.Boolean);

/** How many other projects on this computer pin the changed source. */
const AlsoPinnedIn = Schema.optionalKey(Schema.Int.check(Schema.isGreaterThan(0)));

/** A library record's reading state; a project server never sends or takes it. */
export const ScientSourceReadingStatus = Schema.Literals(["unread", "read"]);
export type ScientSourceReadingStatus = typeof ScientSourceReadingStatus.Type;

export const ScientSourcesOverviewRequest = Schema.Struct({
  root: NonEmptyString,
  scope: Schema.optionalKey(ScientSourcesScope),
  /** Library servers list only records with this reading state; `scopes` still counts them all. */
  readingStatus: Schema.optionalKey(ScientSourceReadingStatus),
  starred: Schema.optionalKey(Schema.Boolean),
  /** The `revision` of the answer the client holds for this request; see `unchanged`. */
  knownRevision: Schema.optionalKey(NonEmptyString),
});
export type ScientSourcesOverviewRequest = typeof ScientSourcesOverviewRequest.Type;

const ScientSourceRequest = Schema.Struct({
  root: NonEmptyString,
  sourceId: NonEmptyString,
});

export const ScientSourceDetailRequest = Schema.Struct({
  ...ScientSourceRequest.fields,
  /** A review screen's request: the review's own record, from its snapshot when the library lacks it. */
  reviewId: Schema.optionalKey(NonEmptyString),
  /** A library's project note and its history under this one of the source's keys (`alsoCitedAs`). */
  citationKey: Schema.optionalKey(NonEmptyString),
});
export type ScientSourceDetailRequest = typeof ScientSourceDetailRequest.Type;

export const ScientSystematicReviewRecordLabel = Schema.Literals([
  "From this review's snapshot",
  "Details missing",
]);
export type ScientSystematicReviewRecordLabel = typeof ScientSystematicReviewRecordLabel.Type;

/** Fields a library server adds to a source; a project server sends none of them. */
const ScientSourcePinFields = {
  pinned: Schema.optionalKey(Schema.Boolean),
  /** A pin this library lacks: the source is the pin's snapshot under the project source ID. */
  fromSnapshot: Schema.optionalKey(Schema.Literal(true)),
  /** The pin's note ("why I cite this here"); the person's own note is `personalNote`. */
  projectNote: Schema.optionalKey(Schema.NullOr(Schema.String)),
  /**
   * This project's other keys for the source, after it merged two sources the project both used.
   * `citationKey` is the one pinned first; every key stays in the bibliography.
   */
  alsoCitedAs: Schema.optionalKey(Schema.Array(NonEmptyString)),
  /** The person's reading state; absent for a pin's snapshot, which this library lacks. */
  readingStatus: Schema.optionalKey(ScientSourceReadingStatus),
  starred: Schema.optionalKey(Schema.Boolean),
};

/** A source with this project's fields: what an edit answers, so a client rebuilding its row keeps every key. */
export const ScientSourceProjectRecord = Schema.Struct({
  ...ScientSourceRecord.fields,
  ...ScientSourcePinFields,
});
export type ScientSourceProjectRecord = typeof ScientSourceProjectRecord.Type;

/** Why two records were not taken for one work; the Library's own words for its identity rule. */
export const ScientSourceIdentityProblem = Schema.Literals([
  "merge-undone",
  "merge-record-unreadable",
  "title-missing",
  "titles-differ",
  "type-unknown",
  "preprint-and-published",
  "types-differ",
  "arxiv-versions-differ",
  "identifiers-conflict",
]);
export type ScientSourceIdentityProblem = typeof ScientSourceIdentityProblem.Type;

/**
 * A pin this Library serves from its snapshot although it holds sources that share its
 * identifier or title: `contradicted` when none agrees with the snapshot, `ambiguous` when
 * several do. `link-pin` links the pin to one on purpose; `keep-pin-separate` records that it
 * is none of them.
 */
export const ScientSourceLibraryMatch = Schema.Struct({
  reason: Schema.Literals(["contradicted", "ambiguous"]),
  keptSeparate: Schema.Boolean,
  candidates: Schema.Array(
    Schema.Struct({
      sourceId: NonEmptyString,
      title: Schema.NullOr(Schema.String),
      issuedYear: Schema.NullOr(Schema.Int),
      containerTitle: Schema.NullOr(Schema.String),
      /** What disagrees with the snapshot; absent for an ambiguous candidate that agrees. */
      problem: Schema.optionalKey(ScientSourceIdentityProblem),
    }),
  ),
});
export type ScientSourceLibraryMatch = typeof ScientSourceLibraryMatch.Type;

export const ScientSourceDetailResult = Schema.Struct({
  ...ScientSourceProjectRecord.fields,
  /** A pin's or review record's snapshot: the Library sources it was compared with, and why. */
  libraryMatch: Schema.optionalKey(ScientSourceLibraryMatch),
  /**
   * The person's own note on the library record, which follows the paper. Only in the detail,
   * and only for a session holding the Library write grant; `note` stays this project's note.
   */
  personalNote: Schema.optionalKey(Schema.NullOr(Schema.String)),
  label: Schema.optionalKey(ScientSystematicReviewRecordLabel),
  /** A pinned source's project-note versions, oldest first, ending with the note it has now. */
  projectNoteHistory: Schema.optionalKey(
    Schema.Array(
      Schema.Struct({
        note: Schema.NullOr(Schema.String),
        at: Schema.String,
        kind: Schema.Literals(["original", "edit", "found"]),
        by: Schema.optionalKey(Schema.Literals(["user", "agent"])),
      }),
    ),
  ),
  /**
   * What this project's saved details held before a merge Undo replaced them with the record,
   * field by field beside the record's value now; also for a key or review since removed.
   */
  keptCopies: Schema.optionalKey(
    Schema.Array(
      Schema.Struct({
        holder: Schema.Literals(["citation-key", "review"]),
        /** The citation key, or the review's ID. */
        heldBy: Schema.String,
        /** A review's title, while the review is in the project. */
        holderName: Schema.optionalKey(Schema.String),
        holderPresent: Schema.Boolean,
        undoneAt: Schema.String,
        fields: Schema.Array(
          Schema.Struct({ field: Schema.String, earlier: Schema.Unknown, current: Schema.Unknown }),
        ),
      }),
    ),
  ),
});
export type ScientSourceDetailResult = typeof ScientSourceDetailResult.Type;

export const ScientSourceAttachmentPreviewRequest = Schema.Struct({
  root: NonEmptyString,
  sourceId: NonEmptyString,
  attachmentId: NonEmptyString,
});
export type ScientSourceAttachmentPreviewRequest = typeof ScientSourceAttachmentPreviewRequest.Type;

export const ScientSourceAttachmentPreviewResult = Schema.Struct({
  ...AssetCreateUrlResult.fields,
  /** The attachment's content-addressed bytes, so reader quotes can record them. */
  material: Schema.optional(
    Schema.Struct({
      sha256: Schema.String.check(Schema.isPattern(/^[0-9a-f]{64}$/u)),
      byteLength: Schema.Int.check(Schema.isGreaterThanOrEqualTo(1)),
    }),
  ),
});
export type ScientSourceAttachmentPreviewResult = typeof ScientSourceAttachmentPreviewResult.Type;

export const ScientSourcesFullTextSearchRequest = Schema.Struct({
  root: NonEmptyString,
  query: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(500)),
  limit: Schema.optional(Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 50 }))),
  /** Searches only these sources, before ranking and the limit; absent searches the whole Library. */
  sourceIds: Schema.optionalKey(
    Schema.Array(NonEmptyString).pipe(Schema.check(Schema.isMaxLength(20_000))),
  ),
});
export type ScientSourcesFullTextSearchRequest = typeof ScientSourcesFullTextSearchRequest.Type;

const TextOffset = Schema.Int.check(Schema.isGreaterThanOrEqualTo(0));

export const ScientSourcesFullTextSearchResult = Schema.Struct({
  hits: Schema.Array(
    Schema.Struct({
      sourceId: NonEmptyString,
      attachmentId: NonEmptyString,
      fileName: NonEmptyString,
      title: Schema.NullOr(Schema.String),
      page: Schema.Int.check(Schema.isGreaterThanOrEqualTo(1)),
      start: TextOffset,
      end: TextOffset,
      passage: Schema.String,
      matchedTerms: Schema.Array(Schema.String),
      selector: Schema.Struct({
        extractorVersion: NonEmptyString,
        viewBox: Schema.Tuple([Schema.Finite, Schema.Finite, Schema.Finite, Schema.Finite]),
        rotation: Schema.Int,
        userUnit: Schema.Finite,
        pageTextHash: Schema.String.check(Schema.isPattern(/^[0-9a-f]{64}$/u)),
        quote: Schema.String,
        prefix: Schema.String,
        suffix: Schema.String,
      }),
    }),
  ),
  status: Schema.Struct({
    pdfs: TextOffset,
    searchable: TextOffset,
    pending: TextOffset,
    withoutText: TextOffset,
    unreadable: TextOffset,
  }),
});
export type ScientSourcesFullTextSearchResult = typeof ScientSourcesFullTextSearchResult.Type;

export const ScientSourceSavePageRequest = Schema.Struct({
  root: NonEmptyString,
  page: ScientSourceWebPage,
  pin: PinRequest,
});
export type ScientSourceSavePageRequest = typeof ScientSourceSavePageRequest.Type;

export const ScientSourceSavePageResult = Schema.Union([
  Schema.Struct({
    outcome: Schema.Literals(["added", "existing"]),
    sourceId: NonEmptyString,
    revision: Schema.Int.check(Schema.isGreaterThan(0)),
    passageSaved: Schema.Boolean,
  }),
  Schema.Struct({
    outcome: Schema.Literal("not-added"),
    reason: Schema.Literals(["identifier-not-found", "identifier-mismatch", "possible-duplicate"]),
    message: Schema.String,
    matchingSourceIds: Schema.Array(NonEmptyString),
  }),
]);
export type ScientSourceSavePageResult = typeof ScientSourceSavePageResult.Type;

export const ScientSourceJournalIconRequest = Schema.Struct({
  root: NonEmptyString,
  sourceId: NonEmptyString,
});
export type ScientSourceJournalIconRequest = typeof ScientSourceJournalIconRequest.Type;

export const ScientSourceJournalIconResult = Schema.Struct({
  icon: Schema.NullOr(
    Schema.Struct({
      ...AssetCreateUrlResult.fields,
      journalTitle: TrimmedNonEmptyString.check(Schema.isMaxLength(1_024)),
    }),
  ),
});
export type ScientSourceJournalIconResult = typeof ScientSourceJournalIconResult.Type;

export const ScientSourceMetadataUpdateRequest = Schema.Struct({
  root: NonEmptyString,
  sourceId: NonEmptyString,
  expectedRevision: Schema.Int.check(Schema.isGreaterThan(0)),
  metadata: ScientSourceEditableMetadata,
  allowPossibleMetadataMatch: Schema.optionalKey(Schema.Boolean),
});
export type ScientSourceMetadataUpdateRequest = typeof ScientSourceMetadataUpdateRequest.Type;

export const ScientSourceNoteUpdateRequest = Schema.Struct({
  root: NonEmptyString,
  sourceId: NonEmptyString,
  expectedRevision: Schema.Int.check(Schema.isGreaterThan(0)),
  note: ScientSourceNote,
  /** The note the editor saw; checked under its owning lock. Absent: legacy revision check, or no pin note. */
  expectedNote: Schema.optionalKey(Schema.NullOr(Schema.String)),
  /** The editor's autosave session; its saves within ten minutes are one history checkpoint. */
  noteSession: Schema.optionalKey(NonEmptyString.check(Schema.isMaxLength(64))),
  /** A library's project note on this one of the source's keys; absent: the first pinned. */
  citationKey: Schema.optionalKey(NonEmptyString),
});
export type ScientSourceNoteUpdateRequest = typeof ScientSourceNoteUpdateRequest.Type;
export const ScientSourceNoteUpdateResult = Schema.Struct({
  ...ScientSourceNoteUpdateResultFields.fields,
  record: ScientSourceProjectRecord,
});
export type ScientSourceNoteUpdateResult = typeof ScientSourceNoteUpdateResult.Type;

/** Library servers only: the person's own note on the library record. */
export const ScientSourcePersonalNoteUpdateRequest = ScientSourceNoteUpdateRequest;
export type ScientSourcePersonalNoteUpdateRequest =
  typeof ScientSourcePersonalNoteUpdateRequest.Type;

export const ScientSourcePersonalNoteUpdateResult = Schema.Struct({
  outcome: Schema.Literals(["updated", "unchanged", "stale"]),
  record: ScientSourceDetailResult,
  alsoPinnedIn: AlsoPinnedIn,
});
export type ScientSourcePersonalNoteUpdateResult = typeof ScientSourcePersonalNoteUpdateResult.Type;

/** Library servers only: marks sources read or unread, starred or not. It changes no revision. */
export const ScientSourcesReadingStateRequest = Schema.Struct({
  root: NonEmptyString,
  sourceIds: Schema.Array(NonEmptyString).pipe(
    Schema.check(Schema.isMinLength(1), Schema.isMaxLength(20_000)),
  ),
  readingStatus: Schema.optionalKey(ScientSourceReadingStatus),
  starred: Schema.optionalKey(Schema.Boolean),
});
export type ScientSourcesReadingStateRequest = typeof ScientSourcesReadingStateRequest.Type;

export const ScientSourcesReadingStateResult = Schema.Struct({
  sources: Schema.Array(
    Schema.Struct({
      sourceId: NonEmptyString,
      outcome: Schema.Literals(["updated", "unchanged", "not-found"]),
      readingStatus: Schema.optionalKey(ScientSourceReadingStatus),
      starred: Schema.optionalKey(Schema.Boolean),
    }),
  ),
});
export type ScientSourcesReadingStateResult = typeof ScientSourcesReadingStateResult.Type;

export const ScientSourceMetadataUpdateResult = Schema.Struct({
  ...ScientSourceMetadataUpdateResultFields.fields,
  record: ScientSourceProjectRecord,
  alsoPinnedIn: AlsoPinnedIn,
});
export type ScientSourceMetadataUpdateResult = typeof ScientSourceMetadataUpdateResult.Type;

export const ScientSourceRemovalResult = Schema.Struct({
  ...ScientSourceRemovalResultFields.fields,
  alsoPinnedIn: AlsoPinnedIn,
});
export type ScientSourceRemovalResult = typeof ScientSourceRemovalResult.Type;

export const ScientSourceRevertResult = Schema.Struct({
  ...ScientSourceRevertResultFields.fields,
  record: ScientSourceProjectRecord,
  alsoPinnedIn: AlsoPinnedIn,
});
export type ScientSourceRevertResult = typeof ScientSourceRevertResult.Type;

export const ScientSourceMetadataRefreshRequest = Schema.Struct({
  root: NonEmptyString,
  sourceId: NonEmptyString,
  expectedRevision: Schema.Int.check(Schema.isGreaterThan(0)),
});
export type ScientSourceMetadataRefreshRequest = typeof ScientSourceMetadataRefreshRequest.Type;

export const ScientSourceMetadataRefreshResult = Schema.Struct({
  outcome: Schema.Literals(["refreshed", "unchanged", "stale", "unavailable", "duplicate"]),
  record: ScientSourceProjectRecord,
  changedFields: Schema.Array(NonEmptyString),
  message: Schema.NullOr(Schema.String),
  alsoPinnedIn: AlsoPinnedIn,
});
export type ScientSourceMetadataRefreshResult = typeof ScientSourceMetadataRefreshResult.Type;

export const ScientSourceRemovalRequest = Schema.Struct({
  root: NonEmptyString,
  sourceId: NonEmptyString,
  expectedRevision: Schema.Int.check(Schema.isGreaterThan(0)),
});
export type ScientSourceRemovalRequest = typeof ScientSourceRemovalRequest.Type;

const PinAction = Schema.Struct({
  action: Schema.Literal("pin"),
  sourceId: NonEmptyString,
  note: Schema.optionalKey(Schema.NullOr(Schema.String.check(Schema.isMaxLength(20_000)))),
  /** The note the writer saw on an existing pin; replacing or clearing one needs it. */
  noteBase: Schema.optionalKey(Schema.NullOr(Schema.String)),
});
const UnpinAction = Schema.Struct({ action: Schema.Literal("unpin"), citationKey: NonEmptyString });

const DistinctPair = Schema.Tuple([NonEmptyString, NonEmptyString]);

/** For a pin served from its snapshot (`libraryMatch`); `sourceId` is the pin's project source ID. */
export const ScientSourcesPinRepairAction = Schema.Union([
  /** Links the pin to that Library source; its key, project note and reviews stay. */
  Schema.Struct({
    action: Schema.Literal("link-pin"),
    sourceId: NonEmptyString,
    librarySourceId: NonEmptyString,
  }),
  /** Undo of link-pin. */
  Schema.Struct({ action: Schema.Literal("unlink-pin"), sourceId: NonEmptyString }),
  /** Records that the pin is none of the Library sources it was compared with. */
  Schema.Struct({ action: Schema.Literal("keep-pin-separate"), sourceId: NonEmptyString }),
  /** Undo of keep-pin-separate. */
  Schema.Struct({ action: Schema.Literal("clear-pin-separate"), sourceId: NonEmptyString }),
]);
export type ScientSourcesPinRepairAction = typeof ScientSourcesPinRepairAction.Type;

/** Pins and merges act on the personal library; a project server refuses them. */
export const ScientSourcesLibraryOrganizeAction = Schema.Union([
  PinAction,
  UnpinAction,
  /** Many pins and unpins in one request, each answered in `pinChanges` in order. */
  Schema.Struct({
    action: Schema.Literal("change-pins"),
    changes: Schema.Array(Schema.Union([PinAction, UnpinAction])).pipe(
      Schema.check(Schema.isMinLength(1), Schema.isMaxLength(20_000)),
    ),
  }),
  Schema.Struct({
    action: Schema.Literal("merge"),
    sourceIds: Schema.Array(NonEmptyString).pipe(
      Schema.check(Schema.isMinLength(2), Schema.isMaxLength(50)),
    ),
    survivorId: Schema.optionalKey(NonEmptyString),
  }),
  Schema.Struct({ action: Schema.Literal("undo-merge"), mergeId: NonEmptyString }),
  /** "Not duplicates": the pair is never merged automatically or listed as possible again. */
  Schema.Struct({ action: Schema.Literal("mark-distinct"), sourceIds: DistinctPair }),
  /** Undo of mark-distinct. */
  Schema.Struct({ action: Schema.Literal("clear-distinct"), sourceIds: DistinctPair }),
  /** The move's Undo: the project's Sources go back into `.scient/sources`. */
  Schema.Struct({ action: Schema.Literal("move-back") }),
  /** Hides the move's summary lines in this checkout's status, until a later run. */
  Schema.Struct({ action: Schema.Literal("dismiss-move-summary") }),
  /** Runs a move that failed again now: `moved`, or `not-moved` when it failed again. */
  Schema.Struct({ action: Schema.Literal("retry-move") }),
  /** The person has seen the notices the weekly check listed (`noticeChanges`). */
  Schema.Struct({ action: Schema.Literal("dismiss-notice-changes") }),
  ...ScientSourcesPinRepairAction.members,
  /**
   * Puts the sealed copy from before a move (the newest, or archiveId) back in the project;
   * `abandon` instead drops a restore that stopped part way, so the next move takes in its part.
   */
  Schema.Struct({
    action: Schema.Literal("restore-pre-move"),
    archiveId: Schema.optionalKey(NonEmptyString),
    abandon: Schema.optionalKey(Schema.Boolean),
  }),
  /**
   * Writes this project's package to a new folder: `relativePath` (in the project, or absolute),
   * or a dated folder made in `inFolder` (absolute) or the project.
   */
  Schema.Struct({
    action: Schema.Literal("export-package"),
    relativePath: Schema.optionalKey(NonEmptyString.check(Schema.isMaxLength(4_096))),
    inFolder: Schema.optionalKey(NonEmptyString.check(Schema.isMaxLength(4_096))),
  }),
  /** The packages in the project's top-level folders. */
  Schema.Struct({ action: Schema.Literal("list-packages") }),
  /**
   * Starts a copy of the whole Library into a new dated folder inside `inFolder` (an absolute
   * path on this environment). It runs on; `backupStatus` reports it.
   */
  Schema.Struct({
    action: Schema.Literal("back-up-library"),
    inFolder: NonEmptyString.check(Schema.isMaxLength(4_096)),
  }),
  /**
   * Starts adding the sources that `fromFolder` holds and this Library lacks: a backup folder
   * or a Library a restore moved aside (an absolute path on this environment). Nothing that
   * exists here is changed. It runs on; `backupStatus` reports it.
   */
  Schema.Struct({
    action: Schema.Literal("add-from-library"),
    fromFolder: NonEmptyString.check(Schema.isMaxLength(4_096)),
  }),
  /** Moves the sources that join added to the Trash, each only if unchanged since. */
  Schema.Struct({ action: Schema.Literal("undo-join"), joinId: NonEmptyString }),
  /**
   * Takes one thing from the other Library's version of a paper that both hold, as an ordinary
   * edit: its note added under this paper's own, one PDF attached, or the whole paper added
   * separately. Nothing is done unless both papers are still exactly what the list showed.
   */
  Schema.Struct({
    action: Schema.Literal("take-from-library"),
    joinId: NonEmptyString,
    otherSourceId: NonEmptyString,
    take: Schema.Union([
      Schema.Struct({ kind: Schema.Literal("note") }),
      Schema.Struct({ kind: Schema.Literal("pdf"), sha256: NonEmptyString }),
      Schema.Struct({ kind: Schema.Literal("add-separately") }),
    ]),
    /** What the row showed: both fingerprints, how the two stood, and the papers it named. */
    shown: Schema.Struct({
      here: Schema.NullOr(NonEmptyString),
      other: NonEmptyString,
      relation: Schema.Literals([
        "same-id",
        "merged-here",
        "rebuilt-there",
        "rebuilt-here",
        "same-paper",
        "possibly-same",
        "not-here",
      ]),
      candidates: Schema.Array(NonEmptyString).check(Schema.isMaxLength(100)),
    }),
    /** Made by the caller; the same request sent again does nothing more. */
    operationId: NonEmptyString.check(Schema.isMaxLength(128)),
  }),
  /** A package folder in the project, or an absolute path. */
  Schema.Struct({
    action: Schema.Literal("import-package"),
    relativePath: NonEmptyString.check(Schema.isMaxLength(4_096)),
  }),
  Schema.Struct({ action: Schema.Literal("list-package-imports") }),
  /** Removes what that import added; what it joined stays. */
  Schema.Struct({ action: Schema.Literal("undo-import"), importId: NonEmptyString }),
]);
export type ScientSourcesLibraryOrganizeAction = typeof ScientSourcesLibraryOrganizeAction.Type;

export const ScientSourcesOrganizeRequest = Schema.Struct({
  root: NonEmptyString,
  change: Schema.Union([
    ...ScientSourcesOrganizeAction.members,
    ...ScientSourcesLibraryOrganizeAction.members,
  ]),
});
export type ScientSourcesOrganizeRequest = typeof ScientSourcesOrganizeRequest.Type;

/** A project package's counts; `unavailable` are PDFs or records the exporting Library lacked. */
export const ScientProjectPackageReport = Schema.Struct({
  sources: Count,
  sourcesMatched: Schema.optionalKey(Count),
  pdfs: Count,
  annotations: Count,
  pins: Count,
  /** Pins kept their own note; the package's is in the note history. */
  notesKept: Schema.optionalKey(Count),
  reviews: Count,
  reviewConflicts: Schema.optionalKey(Count),
  collections: Count,
  unavailable: Count,
  /** The files that no longer match the manifest. */
  changedFiles: Schema.optionalKey(Schema.Array(Schema.String)),
  /** Export: whether the folder is inside the project (committed with it). */
  insideProject: Schema.optionalKey(Schema.Boolean),
  /** Export: values kept after a merge Undo, which stay in the project and are not packaged. */
  keptCopiesLeftOut: Schema.optionalKey(Count),
  /** Export: files of such kept values that could not be read. */
  keptCopiesUnreadable: Schema.optionalKey(Count),
  /** Import: undo-import takes it. */
  importId: Schema.optionalKey(NonEmptyString),
  /** Highlights changed apart on both computers: this one's stays, the other is history. */
  annotationConflicts: Schema.optionalKey(Count),
  /** Reviews whose decisions were equal and whose missing snapshot was added. */
  snapshotsAdded: Schema.optionalKey(Count),
  /** What could not be imported; never counted above. */
  failed: Schema.optionalKey(
    Schema.Array(
      Schema.Struct({ part: Schema.String, item: Schema.String, message: Schema.String }),
    ),
  ),
  /** Undo: imported papers still in the Library, including survivors of later merges. */
  retainedSourceIds: Schema.optionalKey(Schema.Array(NonEmptyString)),
  retainedSources: Schema.optionalKey(Count),
  /** Undo: project additions changed since or used by another import; they stay. */
  kept: Schema.optionalKey(Schema.Array(Schema.String)),
  /** Undo: what the import joined into what was here, and the highlights and reviews it brought. */
  left: Schema.optionalKey(Schema.Array(Schema.String)),
});
export type ScientProjectPackageReport = typeof ScientProjectPackageReport.Type;

export const ScientProjectPackageImports = Schema.Array(
  Schema.Struct({
    importId: NonEmptyString,
    packageTitle: Schema.String,
    importedAt: Schema.String,
    undoneAt: Schema.NullOr(Schema.String),
    canUndo: Schema.Boolean,
    added: Schema.Struct({
      sources: Count,
      pdfs: Count,
      pins: Count,
      collections: Count,
      reviews: Count,
    }),
    sourcesMatched: Count,
    failed: Schema.Array(
      Schema.Struct({ part: Schema.String, item: Schema.String, message: Schema.String }),
    ),
    kept: Schema.Array(Schema.String),
    left: Schema.Array(Schema.String),
    retainedSourceIds: Schema.Array(NonEmptyString),
  }),
);

const PinSummary = Schema.Struct({
  citationKey: NonEmptyString,
  sourceId: NonEmptyString,
  note: Schema.optionalKey(Schema.String),
});

export const ScientSourcesOrganizeResult = Schema.Struct({
  ...ScientSourcesOrganizeResultFields.fields,
  outcome: Schema.Literals([
    ...ScientSourcesOrganizeResultFields.fields.outcome.literals,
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
    "moved",
    "not-moved",
    "backup-started",
    "backup-running",
    "join-started",
    "join-running",
    "join-undone",
    "join-not-found",
    "join-busy",
    "taken",
    "take-already",
    "take-changed",
    "take-unavailable",
    "take-too-long",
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
  ]),
  pin: Schema.optionalKey(PinSummary),
  pinChanges: Schema.optionalKey(
    Schema.Array(
      Schema.Struct({
        outcome: Schema.Literals([
          "pinned",
          "existing",
          "unpinned",
          "not-pinned",
          "not-found",
          "refused",
          "stale",
        ]),
        pin: Schema.optionalKey(PinSummary),
      }),
    ),
  ),
  /** Each merge that landed; Undo takes its mergeId. */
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
  notMerged: Schema.optionalKey(Schema.Array(NonEmptyString)),
  unrevertedFields: Schema.optionalKey(Schema.Array(Schema.String)),
  alsoPinnedIn: AlsoPinnedIn,
  restoredSources: Schema.optionalKey(Schema.Int.check(Schema.isGreaterThanOrEqualTo(0))),
  restoredPdfs: Schema.optionalKey(Schema.Int.check(Schema.isGreaterThanOrEqualTo(0))),
  /** undo-join: sources moved to the Trash, and sources left because they changed since. */
  joinUndone: Schema.optionalKey(
    Schema.Struct({
      trashed: Schema.Int,
      left: Schema.Int,
      /** The sources among `left`, changed since the join. */
      leftSourceIds: Schema.optionalKey(Schema.Array(Schema.String)),
    }),
  ),
  /** export-package: the folder written. */
  packagePath: Schema.optionalKey(NonEmptyString),
  packages: Schema.optionalKey(
    Schema.Array(
      Schema.Struct({
        relativePath: NonEmptyString,
        title: Schema.String,
        exportedAt: Schema.String,
      }),
    ),
  ),
  /** What an export or import of a project package did. */
  packageReport: Schema.optionalKey(ScientProjectPackageReport),
  packageImports: Schema.optionalKey(ScientProjectPackageImports),
  packageImportDiagnostics: Schema.optionalKey(Schema.Array(Schema.String)),
});
export type ScientSourcesOrganizeResult = typeof ScientSourcesOrganizeResult.Type;

export const ScientSystematicReviewsRequest = Schema.Struct({ root: NonEmptyString });
export type ScientSystematicReviewsRequest = typeof ScientSystematicReviewsRequest.Type;

export const ScientSystematicReviewRequest = Schema.Struct({
  root: NonEmptyString,
  reviewId: NonEmptyString,
});
export type ScientSystematicReviewRequest = typeof ScientSystematicReviewRequest.Type;

/** A record a review names, under the ID the review stores. */
export const ScientSystematicReviewRecord = Schema.Struct({
  sourceId: NonEmptyString,
  /** The library record's revision, or the snapshot's captured one; 0 when details are missing. */
  revision: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)),
  title: Schema.NullOr(Schema.String),
  creators: ScientSourceRecord.fields.creators,
  issuedYear: Schema.NullOr(Schema.Int),
  containerTitle: Schema.NullOr(Schema.String),
  label: Schema.optionalKey(ScientSystematicReviewRecordLabel),
});
export type ScientSystematicReviewRecord = typeof ScientSystematicReviewRecord.Type;

/** Combine's report on a review, kept until someone dismisses it. */
export const ScientSystematicReviewCombineReport = Schema.Struct({
  ...ScientReviewCombineReport.fields,
  combinedAt: NonEmptyString,
});
export type ScientSystematicReviewCombineReport = typeof ScientSystematicReviewCombineReport.Type;

export const ScientSystematicReviewResult = Schema.Struct({
  detail: Schema.NullOr(ScientSystematicReviewDetail),
  /** A library server's review records; a project server leaves them to the overview. */
  records: Schema.optionalKey(Schema.Array(ScientSystematicReviewRecord)),
  /**
   * Library server, present when above zero: other versions of this review that a copy of the
   * project brought ("This review has another version"); `systematicReviewConflicts` lists them.
   */
  conflictVersions: Schema.optionalKey(Count),
  combineReport: Schema.optionalKey(ScientSystematicReviewCombineReport),
});
export type ScientSystematicReviewResult = typeof ScientSystematicReviewResult.Type;

export const ScientSystematicReviewChangeRequest = Schema.Struct({
  root: NonEmptyString,
  change: ScientSystematicReviewAction,
});
export type ScientSystematicReviewChangeRequest = typeof ScientSystematicReviewChangeRequest.Type;

export const ScientSystematicReviewConflictsRequest = Schema.Struct({
  ...ScientSystematicReviewRequest.fields,
  /** Also answer with a page of what differs between the version in force and this one. */
  differencesOf: Schema.optionalKey(Schema.Struct({ conflictId: NonEmptyString, offset: Count })),
});
export type ScientSystematicReviewConflictsRequest =
  typeof ScientSystematicReviewConflictsRequest.Type;

/** The picker for a review with other versions: the one in force, then each other version. */
export const ScientSystematicReviewConflictsResult = Schema.Struct({
  current: Schema.NullOr(ScientReviewVersionSummary),
  /** Names the version in force by its content; a pick sends it back. */
  currentRevision: Schema.optionalKey(NonEmptyString),
  versions: Schema.Array(ScientReviewVersionSummary),
  combineReport: Schema.NullOr(ScientSystematicReviewCombineReport),
  /** With `differencesOf`; null when either version cannot be read. */
  differences: Schema.optionalKey(Schema.NullOr(ScientReviewVersionDifferences)),
});
export type ScientSystematicReviewConflictsResult =
  typeof ScientSystematicReviewConflictsResult.Type;

/** Keep this version, use the other or combine; or dismiss Combine's report. */
export const ScientSystematicReviewConflictChange = Schema.Union([
  Schema.Struct({
    action: Schema.Literal("resolve"),
    conflictId: NonEmptyString,
    pick: Schema.Literals(["keep", "use-other", "combine"]),
    /** The picker's `currentRevision`; another version in force answers `version-changed`. */
    currentRevision: Schema.optionalKey(NonEmptyString),
  }),
  Schema.Struct({ action: Schema.Literal("dismiss-report") }),
]);
export type ScientSystematicReviewConflictChange = typeof ScientSystematicReviewConflictChange.Type;

export const ScientSystematicReviewConflictRequest = Schema.Struct({
  root: NonEmptyString,
  reviewId: NonEmptyString,
  change: ScientSystematicReviewConflictChange,
});
export type ScientSystematicReviewConflictRequest =
  typeof ScientSystematicReviewConflictRequest.Type;

export const ScientSystematicReviewConflictResult = Schema.Struct({
  outcome: Schema.Literals([
    "resolved",
    "not-found",
    "version-changed",
    "dismissed",
    "nothing-to-dismiss",
  ]),
  /** After a combine that left something to decide; also kept on the review until dismissed. */
  combineReport: Schema.optionalKey(ScientSystematicReviewCombineReport),
});
export type ScientSystematicReviewConflictResult = typeof ScientSystematicReviewConflictResult.Type;

export const ScientSourcesMoveStatusRequest = Schema.Struct({ root: NonEmptyString });
export type ScientSourcesMoveStatusRequest = typeof ScientSourcesMoveStatusRequest.Type;

export const ScientSourcesBackupStatusRequest = Schema.Struct({ root: NonEmptyString });
export type ScientSourcesBackupStatusRequest = typeof ScientSourcesBackupStatusRequest.Type;

/**
 * The Library's backup on this environment since the server started: none yet, running (changes
 * to the Library wait meanwhile), or how the last one ended.
 */
export const ScientSourcesBackupStatus = Schema.Union([
  Schema.Struct({ state: Schema.Literal("none") }),
  Schema.Struct({
    state: Schema.Literal("running"),
    done: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)),
    total: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)),
  }),
  Schema.Struct({
    state: Schema.Literal("done"),
    /** The backup folder. */
    path: NonEmptyString,
    finishedAt: NonEmptyString,
    sources: Schema.Int,
    pdfs: Schema.Int,
    bytes: Schema.Int,
    /** Projects whose move had stopped part way: not all their sources are in the backup. */
    unfinishedMoves: Schema.Int,
    /** Links and other entries that are not files, which a backup never copies. */
    skipped: Schema.Int,
  }),
  Schema.Struct({
    state: Schema.Literal("failed"),
    finishedAt: NonEmptyString,
    reason: Schema.String,
  }),
]);
export type ScientSourcesBackupStatus = typeof ScientSourcesBackupStatus.Type;

/**
 * Putting a backup in the Library's place on this environment. `preparing` checks the backup
 * and copies it beside the Library, which is not changed; `ready` waits for the next start of
 * Scient, when the copy takes the Library's place; `restored` and `failed` say how the last one
 * ended, until Scient stops.
 */
export const ScientSourcesRestoreStatus = Schema.Union([
  Schema.Struct({ state: Schema.Literal("none") }),
  Schema.Struct({
    state: Schema.Literal("preparing"),
    done: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)),
    total: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)),
  }),
  Schema.Struct({
    state: Schema.Literal("ready"),
    /** Which waiting restore this is; Cancel names it, so it never drops another one. */
    restoreId: Schema.optionalKey(NonEmptyString),
    /** When the backup was made. */
    backupCreatedAt: NonEmptyString,
    sources: Schema.Int,
    pdfs: Schema.Int,
    /** A Library a restore had kept is put back; `backupCreatedAt` is when it was set aside. */
    putBack: Schema.optionalKey(Schema.Boolean),
    /** A start already moved a folder for it: it can only be finished, by the next start. */
    begun: Schema.optionalKey(Schema.Boolean),
    /** Why the last start could not put it in place; the next start tries again. */
    problem: Schema.optionalKey(Schema.String),
    /** A later request to restore another backup failed; this copy still waits. */
    refused: Schema.optionalKey(Schema.Struct({ failedAt: NonEmptyString, reason: Schema.String })),
  }),
  Schema.Struct({
    state: Schema.Literal("restored"),
    restoreId: NonEmptyString,
    backupCreatedAt: NonEmptyString,
    /** A Library a restore had kept was put back; `backupCreatedAt` is when it was set aside. */
    putBack: Schema.optionalKey(Schema.Boolean),
    sources: Schema.Int,
    pdfs: Schema.Int,
    /** The Library that was replaced, kept in this folder because it held something. */
    kept: Schema.optionalKey(Schema.Struct({ path: NonEmptyString, sources: Schema.Int })),
  }),
  Schema.Struct({
    state: Schema.Literal("failed"),
    failedAt: NonEmptyString,
    reason: Schema.String,
  }),
]);
export type ScientSourcesRestoreStatus = typeof ScientSourcesRestoreStatus.Type;

/**
 * Adding another Library's new sources to this one on this environment: `running` counts the
 * sources added so far; the others say how the last one ended, until Scient stops.
 */
export const ScientSourcesJoinStatus = Schema.Union([
  Schema.Struct({ state: Schema.Literal("none") }),
  Schema.Struct({
    state: Schema.Literal("running"),
    done: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)),
    total: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)),
  }),
  Schema.Struct({
    state: Schema.Literal("done"),
    joinId: NonEmptyString,
    finishedAt: NonEmptyString,
    added: Schema.Int,
    /** Planned but not added: it appeared or was removed here meanwhile, or could not be read. */
    skipped: Schema.Int,
    /** Both Libraries hold it and it differs, or it may be the same paper: left as it is here. */
    different: Schema.Int,
    /** In this Library's Trash or deleted for good here: not brought back. */
    removedHere: Schema.Int,
    /** Live here, removed in the other Library: left as it is here. */
    removedThere: Schema.Int,
    /** PDFs the added sources name that the other Library's folder did not hold. */
    missingPdfs: Schema.Int,
    /** Collections some added source could not be put in, by name. */
    unplacedIn: Schema.Array(Schema.String),
  }),
  Schema.Struct({
    state: Schema.Literal("failed"),
    failedAt: NonEmptyString,
    reason: Schema.String,
    /** Sources that had been added when it failed; they are in the Library. */
    added: Schema.Int,
  }),
]);
export type ScientSourcesJoinStatus = typeof ScientSourcesJoinStatus.Type;

/** The Library's backup, its restore, and adding from another Library, read together. */
export const ScientSourcesLibraryCopies = Schema.Struct({
  backup: ScientSourcesBackupStatus,
  restore: ScientSourcesRestoreStatus,
  join: ScientSourcesJoinStatus,
});
export type ScientSourcesLibraryCopies = typeof ScientSourcesLibraryCopies.Type;

/**
 * `prepare` starts checking and copying the backup folder `fromFolder` (an absolute path on
 * this environment); `put-back` arranges for a Library a restore kept (`folder`, as Recent
 * changes names it) to take the Library's place again; `cancel` drops what is waiting. None
 * touches the Library or moves a project into it; the swap happens at the next start.
 */
export const ScientSourcesLibraryRestoreRequest = Schema.Struct({
  root: NonEmptyString,
  change: Schema.Union([
    Schema.Struct({
      action: Schema.Literal("prepare"),
      fromFolder: NonEmptyString.check(Schema.isMaxLength(4_096)),
    }),
    Schema.Struct({
      action: Schema.Literal("put-back"),
      folder: NonEmptyString.check(Schema.isMaxLength(4_096)),
    }),
    Schema.Struct({
      action: Schema.Literal("cancel"),
      /** The waiting restore the person saw; without it, whichever waits is dropped. */
      restoreId: Schema.optionalKey(NonEmptyString),
    }),
  ]),
});
export type ScientSourcesLibraryRestoreRequest = typeof ScientSourcesLibraryRestoreRequest.Type;

/** Where a move or a move back is; `done` of `total` counts the phase's own items. */
export const ScientSourcesMoveProgress = Schema.Struct({
  phase: Schema.Literals([
    "sources",
    "files",
    "verifying",
    "merging",
    "switching",
    "archiving",
    "cleaning-up",
    "restoring",
  ]),
  done: Count,
  total: Count,
});
export type ScientSourcesMoveProgress = typeof ScientSourcesMoveProgress.Type;

/**
 * The one-time move of this project into the personal library. A project server always answers
 * `nothing-to-move`. `lines` is the summary, empty once dismissed (`dismiss-move-summary`).
 */
export const ScientSourcesMoveStatus = Schema.Union([
  Schema.Struct({ state: Schema.Literal("nothing-to-move") }),
  /** A v1 store not moved yet, or a move interrupted before it committed; a write moves it. */
  Schema.Struct({ state: Schema.Literal("waiting") }),
  Schema.Struct({
    state: Schema.Literal("moving"),
    progress: Schema.NullOr(ScientSourcesMoveProgress),
  }),
  Schema.Struct({ state: Schema.Literal("done"), lines: Schema.Array(Schema.String) }),
  /** Moved, with old files left that could not be removed yet (open in another program). */
  Schema.Struct({
    state: Schema.Literal("cleanup-pending"),
    filesLeft: Count,
    lines: Schema.Array(Schema.String),
  }),
  /** A move back running (with progress) or interrupted (null; the next write finishes it). */
  Schema.Struct({
    state: Schema.Literal("restoring"),
    progress: Schema.NullOr(ScientSourcesMoveProgress),
  }),
  Schema.Struct({
    state: Schema.Literal("moved-back"),
    restoredSources: Count,
    restoredPdfs: Count,
  }),
  Schema.Struct({ state: Schema.Literal("failed"), reason: Schema.String }),
]);
export type ScientSourcesMoveStatus = typeof ScientSourcesMoveStatus.Type;

export const ScientSourcesBulkUpdateRequest = Schema.Struct({
  root: NonEmptyString,
  change: ScientSourcesBulkRequestChange,
  /** The same name on every request of one edit sent in parts, so it is listed as one. */
  partOf: Schema.optionalKey(NonEmptyString.check(Schema.isMaxLength(80))),
  /** Which request of that edit this is, from 1. */
  partNumber: Schema.optionalKey(Schema.Int.check(Schema.isGreaterThanOrEqualTo(1))),
});
export type ScientSourcesBulkUpdateRequest = typeof ScientSourcesBulkUpdateRequest.Type;
export const ScientSourcesAddByIdentifierRequest = Schema.Struct({
  root: NonEmptyString,
  entries: Schema.Array(Schema.String.check(Schema.isMaxLength(1_000))).pipe(
    Schema.check(Schema.isMinLength(1), Schema.isMaxLength(MAX_SOURCE_IDENTIFIER_BATCH)),
  ),
  pin: PinRequest,
});
export type ScientSourcesAddByIdentifierRequest = typeof ScientSourcesAddByIdentifierRequest.Type;

export const ScientSourcesAddByIdentifierResult = Schema.Struct({
  results: Schema.Array(ScientSourceIdentifierAddItem),
});
export type ScientSourcesAddByIdentifierResult = typeof ScientSourcesAddByIdentifierResult.Type;

export const ScientSourcesTrashRequest = Schema.Struct({ root: NonEmptyString });
export type ScientSourcesTrashRequest = typeof ScientSourcesTrashRequest.Type;

/**
 * The Library's recent changes that can be taken back or looked at; `limit` rows, 50 if absent.
 * With `sourcesOfImport` (an import row's ID) the answer is only that import's sources that are
 * in the Library now, as `importSourceIds`.
 */
export const ScientSourcesRecentChangesRequest = Schema.Struct({
  root: NonEmptyString,
  limit: Schema.optionalKey(Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 400 }))),
  sourcesOfImport: Schema.optionalKey(NonEmptyString),
  /** Instead of the list: what that import read and did not bring, as `importNotBrought`. */
  notBroughtOfImport: Schema.optionalKey(NonEmptyString),
  /** Instead of the list: the papers that join left as they are here, a page at a time. */
  differencesOfJoin: Schema.optionalKey(
    Schema.Struct({
      joinId: NonEmptyString,
      offset: Schema.optionalKey(Schema.Int.check(Schema.isGreaterThanOrEqualTo(0))),
    }),
  ),
});
export type ScientSourcesRecentChangesRequest = typeof ScientSourcesRecentChangesRequest.Type;
export type ScientSourcesRecentChange = ScientLibraryRecentChanges["changes"][number];
export type ScientSourcesJoinDifferences = NonNullable<
  ScientLibraryRecentChanges["joinDifferences"]
>;
export type ScientSourcesJoinDifferenceRow = ScientSourcesJoinDifferences["rows"][number];
export type ScientSourcesImportNotBrought = NonNullable<
  ScientLibraryRecentChanges["importNotBrought"]
>;

/** Where this project's Markdown and LaTeX documents cite one source. */
export const ScientSourceUsesRequest = Schema.Struct({
  root: NonEmptyString,
  sourceId: NonEmptyString,
});
export type ScientSourceUsesRequest = typeof ScientSourceUsesRequest.Type;
export type ScientSourceUseOccurrence = ScientSourceUses["occurrences"][number];

/** What citation keys name in one project document, read with its bibliographies. */
export const ScientSourceCitationKeysRequest = Schema.Struct({
  root: NonEmptyString,
  /** The document, project-relative with `/`. */
  path: NonEmptyString,
  keys: Schema.Array(NonEmptyString).pipe(Schema.check(Schema.isMaxLength(1_000))),
});
export type ScientSourceCitationKeysRequest = typeof ScientSourceCitationKeysRequest.Type;
export type ScientSourceCitationKeyResolution = ScientSourceCitationKeys["keys"][number];

export const ScientSourceRestoreRequest = Schema.Struct({
  root: NonEmptyString,
  sourceId: NonEmptyString,
});
export type ScientSourceRestoreRequest = typeof ScientSourceRestoreRequest.Type;

/**
 * `removalIds` name Trash entries by their listed `removalId`. Without them the whole trash is
 * emptied, only while it is still the listing whose `revision` is `trashRevision`; otherwise the
 * outcome is `changed` and nothing is deleted.
 */
export const ScientSourcesPermanentDeletionRequest = Schema.Struct({
  root: NonEmptyString,
  removalIds: Schema.optionalKey(
    Schema.Array(NonEmptyString).pipe(Schema.check(Schema.isMinLength(1), Schema.isMaxLength(500))),
  ),
  trashRevision: Schema.optionalKey(NonEmptyString),
});
export type ScientSourcesPermanentDeletionRequest =
  typeof ScientSourcesPermanentDeletionRequest.Type;

export const ScientSourceRevisionsRequest = ScientSourceRequest;
export type ScientSourceRevisionsRequest = typeof ScientSourceRevisionsRequest.Type;

export const ScientSourceRevisionsResult = Schema.Struct({
  revisions: Schema.Array(ScientSourceRevisionSummary),
});
export type ScientSourceRevisionsResult = typeof ScientSourceRevisionsResult.Type;

export const ScientSourceRevertRequest = Schema.Struct({
  root: NonEmptyString,
  sourceId: NonEmptyString,
  expectedRevision: Schema.Int.check(Schema.isGreaterThan(0)),
  toRevision: Schema.Int.check(Schema.isGreaterThan(0)),
});
export type ScientSourceRevertRequest = typeof ScientSourceRevertRequest.Type;

/** Without a connection, Zotero on this computer is preferred, then zotero.org. */
export const ZoteroStatusRequest = Schema.Struct({
  connection: Schema.optionalKey(ZoteroConnection),
});
export type ZoteroStatusRequest = typeof ZoteroStatusRequest.Type;

const BoundedSourceIds = Schema.Array(NonEmptyString).pipe(
  Schema.check(Schema.isMinLength(1), Schema.isMaxLength(500)),
);
const RefreshFields = Schema.Array(ScientSourceZoteroRefreshField).pipe(
  Schema.check(Schema.isMaxLength(32)),
);

/**
 * Without sourceIds, every source imported from Zotero is refreshed (of the whole Library
 * with `allLibrary`, else of the project). With `after`, a batch of them: null begins, and
 * the result's `next` is the `after` of the batch that follows.
 */
export const ScientSourcesZoteroRefreshRequest = Schema.Struct({
  root: NonEmptyString,
  sourceIds: Schema.optionalKey(BoundedSourceIds),
  after: Schema.optionalKey(Schema.NullOr(NonEmptyString)),
  allLibrary: Schema.optionalKey(Schema.Boolean),
  connection: Schema.optionalKey(ZoteroConnection),
  useZotero: Schema.optionalKey(RefreshFields),
  keepLocal: Schema.optionalKey(RefreshFields),
});
export type ScientSourcesZoteroRefreshRequest = typeof ScientSourcesZoteroRefreshRequest.Type;

/** Without a groupId, sources go to My Library. */
export const ScientSourcesZoteroSendRequest = Schema.Struct({
  root: NonEmptyString,
  sourceIds: BoundedSourceIds,
  groupId: Schema.optionalKey(ZoteroGroupId),
  /** Also each PDF Zotero lacks; off when absent. */
  pdfs: Schema.optionalKey(Schema.Boolean),
});
export type ScientSourcesZoteroSendRequest = typeof ScientSourcesZoteroSendRequest.Type;

export const ZoteroLibraryRequest = Schema.Struct({
  scope: ZoteroImportScope,
  query: Schema.String,
  start: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)),
  limit: BoundedPageSize,
  connection: Schema.optionalKey(ZoteroConnection),
  groupId: Schema.optionalKey(ZoteroGroupId),
});
export type ZoteroLibraryRequest = typeof ZoteroLibraryRequest.Type;

export const ZoteroCollectionsRequest = Schema.Struct({
  connection: Schema.optionalKey(ZoteroConnection),
  groupId: Schema.optionalKey(ZoteroGroupId),
});
export type ZoteroCollectionsRequest = typeof ZoteroCollectionsRequest.Type;

/**
 * Begins the import of a Zotero scope, or the next part of one too large for one operation.
 * Going on needs the run alone: what it brings, from where and for which project is on its
 * record. `retryFailed` also takes again the references earlier parts failed on.
 */
export const ZoteroScopedImportRequest = Schema.Union([
  Schema.Struct({
    root: NonEmptyString,
    operationId: NonEmptyString,
    scope: ZoteroImportScope,
    connection: Schema.optionalKey(ZoteroConnection),
    groupId: Schema.optionalKey(ZoteroGroupId),
    pin: PinRequest,
  }),
  Schema.Struct({
    root: NonEmptyString,
    continueRun: NonEmptyString,
    retryFailed: Schema.optionalKey(Schema.Boolean),
  }),
]);
export type ZoteroScopedImportRequest = typeof ZoteroScopedImportRequest.Type;

export const ScientSourcesPreflightRequest = Schema.Struct({
  root: NonEmptyString,
  itemKeys: Schema.Array(NonEmptyString).pipe(
    Schema.check(Schema.isMinLength(1), Schema.isMaxLength(500)),
  ),
  connection: Schema.optionalKey(ZoteroConnection),
  groupId: Schema.optionalKey(ZoteroGroupId),
});
export type ScientSourcesPreflightRequest = typeof ScientSourcesPreflightRequest.Type;

export const ScientSourcesPreflightResult = Schema.Struct({
  items: Schema.Array(ScientSourcePreflightItem),
});
export type ScientSourcesPreflightResult = typeof ScientSourcesPreflightResult.Type;

export const ScientSourcesLocalPdfUploadRequest = Schema.Struct({
  root: NonEmptyString,
  file: Multipart.SingleFileSchema,
}).pipe(
  HttpApiSchema.asMultipart({
    maxParts: 2,
    maxFieldSize: 16 * 1024,
    maxFileSize: 512 * 1024 * 1024,
    maxTotalSize: 512 * 1024 * 1024 + 64 * 1024,
  }),
);
export type ScientSourcesLocalPdfUploadRequest = typeof ScientSourcesLocalPdfUploadRequest.Type;

export const ScientSourcesLocalPdfUploadResult = Schema.Struct({
  item: ScientSourcePreflightItem,
});
export type ScientSourcesLocalPdfUploadResult = typeof ScientSourcesLocalPdfUploadResult.Type;

const fileImportParts = {
  root: NonEmptyString,
  operationId: NonEmptyString,
  file: Multipart.SingleFileSchema,
  /** The file's path on the server's computer, when the client is that computer; PDFs it links in its folder are attached. */
  sourcePath: Schema.optionalKey(Schema.String.check(Schema.isMaxLength(4_096))),
  /** "false" from the Library view; a multipart field is text. */
  pin: Schema.optionalKey(Schema.Literals(["true", "false"])),
};
export const ScientSourcesFileImportRequest = Schema.Struct(fileImportParts).pipe(
  HttpApiSchema.asMultipart({
    // Every part may be sent at once: from the Library view on this computer, all are.
    maxParts: Object.keys(fileImportParts).length,
    maxFieldSize: 16 * 1024,
    maxFileSize: 32 * 1024 * 1024,
    maxTotalSize: 32 * 1024 * 1024 + 64 * 1024,
  }),
);
export type ScientSourcesFileImportRequest = typeof ScientSourcesFileImportRequest.Type;

export const ScientSourcesFileImportResult = Schema.Struct({
  operation: Schema.NullOr(ScientSourceImportOperation),
  report: BibliographyImportReport,
});
export type ScientSourcesFileImportResult = typeof ScientSourcesFileImportResult.Type;

export const ScientSourcesExportRequest = Schema.Struct({
  root: NonEmptyString,
  format: BibliographyFormatSchema,
  sourceIds: Schema.optionalKey(
    Schema.Array(NonEmptyString).pipe(Schema.check(Schema.isMaxLength(20_000))),
  ),
  includeNotes: Schema.optionalKey(Schema.Boolean),
});
export type ScientSourcesExportRequest = typeof ScientSourcesExportRequest.Type;

export const ScientSourcesExportResult = Schema.Struct({
  format: BibliographyFormatSchema,
  fileName: NonEmptyString,
  content: Schema.String,
  sourceCount: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)),
  missingSourceIds: Schema.Array(NonEmptyString),
  /** Details the format has no place for, so the file does not carry them. */
  notKept: Schema.Array(BibliographyFieldLoss),
});
export type ScientSourcesExportResult = typeof ScientSourcesExportResult.Type;

export const ScientSourcesDiscardStagedRequest = ScientSourcesPreflightRequest;
export type ScientSourcesDiscardStagedRequest = typeof ScientSourcesDiscardStagedRequest.Type;

export const ScientSourcesDiscardStagedResult = Schema.Struct({
  discarded: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)),
});
export type ScientSourcesDiscardStagedResult = typeof ScientSourcesDiscardStagedResult.Type;

export const ScientSourcesBeginImportRequest = Schema.Struct({
  root: NonEmptyString,
  operationId: NonEmptyString,
  itemKeys: Schema.Array(NonEmptyString).pipe(
    Schema.check(Schema.isMinLength(1), Schema.isMaxLength(500)),
  ),
  possibleMetadataMatchOverrides: Schema.Array(NonEmptyString).pipe(
    Schema.check(Schema.isMaxLength(500)),
  ),
  connection: Schema.optionalKey(ZoteroConnection),
  groupId: Schema.optionalKey(ZoteroGroupId),
  pin: PinRequest,
});
export type ScientSourcesBeginImportRequest = typeof ScientSourcesBeginImportRequest.Type;

export const ScientSourcesAdvanceImportRequest = Schema.Struct({
  root: NonEmptyString,
  operationId: NonEmptyString,
});
export type ScientSourcesAdvanceImportRequest = typeof ScientSourcesAdvanceImportRequest.Type;

export const ScientSourcesCancelImportRequest = ScientSourcesAdvanceImportRequest;
export type ScientSourcesCancelImportRequest = typeof ScientSourcesCancelImportRequest.Type;

export const ScientSourcesRetryImportRequest = Schema.Struct({
  root: NonEmptyString,
  operationId: NonEmptyString,
  itemKeys: Schema.Array(NonEmptyString).pipe(
    Schema.check(Schema.isMinLength(1), Schema.isMaxLength(500)),
  ),
});
export type ScientSourcesRetryImportRequest = typeof ScientSourcesRetryImportRequest.Type;

export {
  ScientSourceImportOperation,
  ScientSourcesBulkResult,
  ScientSystematicReviewChangeResult,
  ScientSystematicReviewList,
  ScientSourcePermanentDeletionResult,
  ScientLibraryRecentChanges,
  ScientSourceUses,
  ScientSourceCitationKeys,
  ScientSourceRestoreResult,
  ScientSourceTrashListing,
  ScientSourceZoteroRefreshField,
  ScientSourceZoteroRefreshResult,
  ScientSourceZoteroSendResult,
  ZoteroConnection,
  ZoteroConnectionStatus,
  ZoteroCollection,
  ZoteroCollectionsResult,
  ZoteroGroup,
  ZoteroGroupId,
  ZoteroImportScope,
  ZoteroLibraryPage,
};
export const ScientSourceRecordDiagnostics = Schema.Struct({
  sourceId: NonEmptyString,
  diagnostics: Schema.Array(ScientSourceMetadataDiagnostic),
});
export type ScientSourceRecordDiagnostics = typeof ScientSourceRecordDiagnostics.Type;

export const ScientSourcesOverviewRecord = Schema.Struct({
  ...ScientSourceSummary.fields,
  ...ScientSourcePinFields,
});
export type ScientSourcesOverviewRecord = typeof ScientSourcesOverviewRecord.Type;

export const ScientSourcesOverviewResult = Schema.Struct({
  ...ScientSourcesStoreOverview.fields,
  /** Library servers: changes whenever the records, diagnostics, collections or notices would. */
  revision: Schema.optionalKey(NonEmptyString),
  /**
   * The request's `knownRevision` is still this answer's: `records`, `recordDiagnostics`,
   * `organization` and `noticeChanges` are not sent, and the client keeps the ones it holds.
   */
  unchanged: Schema.optionalKey(Schema.Literal(true)),
  records: Schema.Array(ScientSourcesOverviewRecord),
  recordDiagnostics: Schema.Array(ScientSourceRecordDiagnostics),
  // Optional so a client can read an older server's overview.
  organization: Schema.optionalKey(ScientSourcesOrganization),
  /**
   * Present only when the server keeps a personal library: which scope `records` lists, and how
   * many sources each scope holds. A pinned record's `citationKey` is this project's key.
   */
  scopes: Schema.optionalKey(
    Schema.Struct({
      listed: ScientSourcesScope,
      project: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)),
      library: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)),
    }),
  ),
  /**
   * Present only when the server keeps a personal library, also for a project still served from
   * its own folder (not moved yet, or moved back), which has no `scopes`: ask `moveStatus`.
   */
  libraryBackend: Schema.optionalKey(Schema.Literal(true)),
  /** The project keeps a sealed copy of its sources from before a move into the Library. */
  preMoveCopy: Schema.optionalKey(Schema.Literal(true)),
  /**
   * Notices the weekly check put on the Library's sources (`added`) or took off them
   * (`withdrawn`) that the person has not dismissed; of the whole Library, whatever the scope.
   */
  noticeChanges: Schema.optionalKey(
    Schema.Array(
      Schema.Struct({
        sourceId: NonEmptyString,
        kind: Schema.Literals(["retraction", "expression-of-concern", "correction"]),
        change: Schema.Literals(["added", "withdrawn"]),
      }),
    ),
  ),
});
export type ScientSourcesOverviewResult = typeof ScientSourcesOverviewResult.Type;

/** Library servers only; a project server refuses it. */
export const ScientSourcesDuplicatesRequest = Schema.Struct({
  root: NonEmptyString,
  /** A later page of each list; with the `revision` the earlier page answered with. */
  pairOffset: Schema.optionalKey(Count),
  mergeOffset: Schema.optionalKey(Count),
  revision: Schema.optionalKey(NonEmptyString),
  /** `all`: every merge receipt, also undone and no longer undoable ones. Default: undoable. */
  merges: Schema.optionalKey(Schema.Literals(["undoable", "all"])),
});
export type ScientSourcesDuplicatesRequest = typeof ScientSourcesDuplicatesRequest.Type;

/** An overview row, with the other checkouts on this computer that use it, by folder name. */
const ScientSourcesDuplicateSource = Schema.Struct({
  ...ScientSourcesOverviewRecord.fields,
  otherProjects: Schema.Array(Schema.String),
});
export type ScientSourcesDuplicateSource = typeof ScientSourcesDuplicateSource.Type;

/** At most this many pairs and merges are sent per page; the totals count them all. */
export const SCIENT_SOURCES_DUPLICATE_PAIR_LIMIT = 200;
export const SCIENT_SOURCES_UNDOABLE_MERGE_LIMIT = 100;

export const ScientSourcesPossibleDuplicateKind = Schema.Literals([
  "possible-item-match",
  "possible-identifier-match",
  "possible-pdf-match",
  "possible-metadata-match",
  "possible-container-match",
  "possible-version-match",
]);
export const ScientSourcesDuplicateReason = Schema.Literals([
  ...ScientSourceIdentityProblem.literals,
  "conflicting-group",
]);
export type ScientSourcesDuplicateReason = typeof ScientSourcesDuplicateReason.Type;

export const ScientSourcesMergeDifferences = Schema.Array(
  Schema.Union([
    Schema.Struct({
      field: NonEmptyString,
      kept: Schema.NullOr(Schema.String),
      other: Schema.NullOr(Schema.String),
    }),
    Schema.Struct({ field: NonEmptyString }),
  ]),
);

/** Undo's answer for a merge now; it checks again when it runs. */
export const ScientSourcesMergeUndoState = Schema.Literals([
  "available",
  "undone",
  /** The kept source was merged on or removed since. */
  "kept-source-gone",
  /** The trash was emptied, so the merged-away source is gone. */
  "merged-source-gone",
]);
export type ScientSourcesMergeUndoState = typeof ScientSourcesMergeUndoState.Type;

/** The possible duplicates of the whole Library, and the merges asked for (undoable or all). */
export const ScientSourcesDuplicatesResult = Schema.Struct({
  pairs: Schema.Array(
    Schema.Struct({
      kind: ScientSourcesPossibleDuplicateKind,
      /** Why a shared Zotero item, identifier or PDF was not merged automatically. */
      reason: Schema.optionalKey(ScientSourcesDuplicateReason),
      sources: Schema.Tuple([ScientSourcesDuplicateSource, ScientSourcesDuplicateSource]),
      /** The one a merge keeps unless the person picks the other. */
      keptByDefault: NonEmptyString,
    }),
  ).pipe(Schema.check(Schema.isMaxLength(SCIENT_SOURCES_DUPLICATE_PAIR_LIMIT))),
  pairsTotal: Count,
  /** Changes when either whole list does; a page asked under an older one starts both at 0. */
  revision: NonEmptyString,
  restarted: Schema.optionalKey(Schema.Literal(true)),
  pairOffset: Count,
  mergeOffset: Count,
  /** Newest first. */
  merges: Schema.Array(
    Schema.Struct({
      mergeId: NonEmptyString,
      mergedAt: NonEmptyString,
      /** False for the automatic merges of the move into the Library. */
      requested: Schema.Boolean,
      /** The source the merge kept, whether or not it is still in the Library. */
      keptSourceId: NonEmptyString,
      /** Null when the kept source was merged on or removed since: Undo explains. */
      kept: Schema.NullOr(ScientSourcesDuplicateSource),
      mergedSourceId: NonEmptyString,
      mergedTitle: Schema.NullOr(Schema.String),
      /** The merged-away source as it was; null once the trash was emptied. */
      merged: Schema.NullOr(ScientSourceSummary),
      undo: ScientSourcesMergeUndoState,
      /** Fields where the two had different values and the kept source's value stayed. */
      keptDifferent: Schema.Array(Schema.String),
      /**
       * Each work field the two differed in (kept, or filled in from the other), with the kept
       * one's value before the merge and the other's as text, null where one had none. Identifiers
       * and PDFs come without values: the merge file records only what was added.
       */
      differences: ScientSourcesMergeDifferences,
    }),
  ).pipe(Schema.check(Schema.isMaxLength(SCIENT_SOURCES_UNDOABLE_MERGE_LIMIT))),
  mergesTotal: Count,
  /**
   * Merge receipts that could not be read, with the source IDs still legible in them. Receipts
   * hold Undo decisions, so the sources they name are never merged automatically meanwhile.
   */
  damagedReceipts: Schema.optionalKey(
    Schema.Array(
      Schema.Struct({ mergeId: NonEmptyString, sourceIds: Schema.Array(NonEmptyString) }),
    ),
  ),
});
export type ScientSourcesDuplicatesResult = typeof ScientSourcesDuplicatesResult.Type;

export const ScientLiteratureWatchesRequest = Schema.Struct({ root: NonEmptyString });
export type ScientLiteratureWatchesRequest = typeof ScientLiteratureWatchesRequest.Type;

export const ScientLiteratureWatchSummary = Schema.Struct({
  watchId: NonEmptyString,
  title: NonEmptyString,
  everyDays: Schema.Int,
  paused: Schema.Boolean,
  running: Schema.optionalKey(Schema.Literal(true)),
  lastBriefingAt: Schema.optionalKey(NonEmptyString),
  nextRunAt: Schema.optionalKey(NonEmptyString),
  /** Unopened briefings count (including quiet or incomplete runs). */
  unread: Count,
  unfinished: Schema.optionalKey(Schema.Boolean),
});
export type ScientLiteratureWatchSummary = typeof ScientLiteratureWatchSummary.Type;

export const ScientLiteratureWatchesResult = Schema.Struct({
  watches: Schema.Array(ScientLiteratureWatchSummary),
  unread: Count,
  unreadable: Schema.optionalKey(Count),
});
export type ScientLiteratureWatchesResult = typeof ScientLiteratureWatchesResult.Type;

export const ScientLiteratureWatchRequest = Schema.Struct({
  root: NonEmptyString,
  watchId: NonEmptyString,
  /** Optional briefing ID to load; defaults to the newest briefing. */
  briefingId: Schema.optionalKey(NonEmptyString),
});
export type ScientLiteratureWatchRequest = typeof ScientLiteratureWatchRequest.Type;

export const ScientLiteratureWatchResult = Schema.Struct({
  watch: Schema.Struct({
    ...ScientLiteratureWatchSummary.fields,
    request: NonEmptyString,
    details: Schema.optionalKey(NonEmptyString),
    services: Schema.Array(LiteratureWatchService),
    queries: LiteratureWatchQueries,
    settingsVersion: NonEmptyString,
    running: Schema.Boolean,
    lastRunError: Schema.optionalKey(NonEmptyString),
    threadId: Schema.optionalKey(NonEmptyString),
    briefings: Schema.Array(LiteratureWatchBriefingSummary),
    briefing: Schema.optionalKey(LiteratureWatchBriefing),
  }),
});
export type ScientLiteratureWatchResult = typeof ScientLiteratureWatchResult.Type;

export const ScientLiteratureWatchProbeRequest = Schema.Struct({
  root: NonEmptyString,
  queries: LiteratureWatchQueries,
  days: Schema.optionalKey(Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 90 }))),
});
export type ScientLiteratureWatchProbeRequest = typeof ScientLiteratureWatchProbeRequest.Type;

export const ScientLiteratureWatchProbeResult = Schema.Struct({
  services: Schema.Array(LiteratureWatchServiceProbe),
});
export type ScientLiteratureWatchProbeResult = typeof ScientLiteratureWatchProbeResult.Type;

export const ScientLiteratureWatchCreateRequest = Schema.Struct({
  root: NonEmptyString,
  ...LiteratureWatchDefinition.fields,
  paused: Schema.optionalKey(Schema.Boolean),
  runNow: Schema.optionalKey(Schema.Boolean),
});
export type ScientLiteratureWatchCreateRequest = typeof ScientLiteratureWatchCreateRequest.Type;

export const ScientLiteratureWatchCreateResult = Schema.Struct({
  watchId: NonEmptyString,
  firstRunStarted: Schema.Boolean,
});
export type ScientLiteratureWatchCreateResult = typeof ScientLiteratureWatchCreateResult.Type;

export const ScientLiteratureWatchPaperChange = Schema.Union([
  Schema.Struct({
    action: Schema.Literals(["keep", "dismiss", "clear"]),
    briefingId: NonEmptyString,
    candidateId: NonEmptyString,
  }),
  Schema.Struct({
    action: Schema.Literal("note"),
    briefingId: NonEmptyString,
    candidateId: NonEmptyString,
    note: Schema.String.check(Schema.isMaxLength(4_000)),
  }),
]);
export type ScientLiteratureWatchPaperChange = typeof ScientLiteratureWatchPaperChange.Type;

export const ScientLiteratureWatchChange = Schema.Union([
  ScientLiteratureWatchPaperChange,
  Schema.Struct({
    action: Schema.Literal("keep-many"),
    briefingId: NonEmptyString,
    candidateIds: Schema.Array(NonEmptyString).pipe(
      Schema.check(Schema.isMinLength(1), Schema.isMaxLength(40)),
    ),
  }),
  Schema.Struct({ action: Schema.Literal("opened"), briefingId: NonEmptyString }),
  Schema.Struct({
    action: Schema.Literal("update"),
    ifMatch: NonEmptyString,
    patch: LiteratureWatchSettingsPatch,
  }),
  Schema.Struct({ action: Schema.Literals(["pause", "resume", "delete", "run-now"]) }),
]);
export type ScientLiteratureWatchChange = typeof ScientLiteratureWatchChange.Type;

export const ScientLiteratureWatchChangeRequest = Schema.Struct({
  root: NonEmptyString,
  watchId: NonEmptyString,
  change: ScientLiteratureWatchChange,
});
export type ScientLiteratureWatchChangeRequest = typeof ScientLiteratureWatchChangeRequest.Type;

export const ScientLiteratureWatchKeepOutcome = Schema.Struct({
  outcome: Schema.Literals(["imported", "duplicate", "ambiguous", "not-found", "unavailable"]),
  sourceId: Schema.optionalKey(NonEmptyString),
});
export type ScientLiteratureWatchKeepOutcome = typeof ScientLiteratureWatchKeepOutcome.Type;

export const ScientLiteratureWatchChangeResult = Schema.Struct({
  kept: Schema.optionalKey(ScientLiteratureWatchKeepOutcome),
  keptMany: Schema.optionalKey(
    Schema.Array(
      Schema.Struct({
        candidateId: NonEmptyString,
        ...ScientLiteratureWatchKeepOutcome.fields,
      }),
    ),
  ),
  itemConflict: Schema.optionalKey(Schema.Literal(true)),
  settingsConflict: Schema.optionalKey(Schema.Literal(true)),
  settingsVersion: Schema.optionalKey(NonEmptyString),
  scheduleCleanupPending: Schema.optionalKey(Schema.Literal(true)),
});
export type ScientLiteratureWatchChangeResult = typeof ScientLiteratureWatchChangeResult.Type;
