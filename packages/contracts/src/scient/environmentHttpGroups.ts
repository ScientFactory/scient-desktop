import {
  ScientPdfEditSaveRequest,
  ScientPdfEditSaveResult,
  ScientPdfEditError,
} from "../scientPdfEdits.ts";
import { KEEP_AWAKE_WORK_PATH, KeepAwakeWork } from "../scientKeepAwake.ts";
import { COMPUTE_ACTIVE_WORK_PATH, ComputeActiveWork } from "../scientCompute.ts";
import {
  ACCOUNTS_DESKTOP_PASSWORDS_PATH,
  ACCOUNTS_DESKTOP_WRITE_CHECK_PATH,
  DesktopPasswordImportReply,
  DesktopWriteCheckInput,
  DesktopWriteCheckResult,
  PasswordImportInput,
} from "./accounts.ts";
import {
  ScientAnnotationMutationRequest,
  ScientAnnotationMutationResult,
  ScientAnnotationsDocumentRequest,
  ScientAnnotationsDocumentResult,
  ScientAnnotationsSourceRequest,
  ScientAnnotationsSourceResult,
} from "../scientAnnotations.ts";
import * as Schema from "effect/Schema";
import * as HttpApiEndpoint from "effect/http-api/HttpApiEndpoint";
import * as HttpApiGroup from "effect/http-api/HttpApiGroup";
import * as HttpServerRespondable from "effect/http/HttpServerRespondable";
import * as HttpServerResponse from "effect/http/HttpServerResponse";

import type {
  EnvironmentAuthenticatedAuth as EnvironmentAuthenticatedAuthMiddleware,
  EnvironmentAuthInvalidError as EnvironmentAuthInvalidErrorSchema,
  EnvironmentHttpCommonError as EnvironmentHttpCommonErrorSchema,
  EnvironmentInternalError as EnvironmentInternalErrorSchema,
  EnvironmentOperationForbiddenError as EnvironmentOperationForbiddenErrorSchema,
  EnvironmentRequestInvalidError as EnvironmentRequestInvalidErrorSchema,
  EnvironmentResourceNotFoundError as EnvironmentResourceNotFoundErrorSchema,
  EnvironmentScopeRequiredError as EnvironmentScopeRequiredErrorSchema,
} from "../environmentHttp.ts";
import {
  ScientProjectInspectRequest,
  ScientProjectInspection,
  ScientProjectInitializeRequest,
  ScientProjectInitializationResult,
} from "../scientProject.ts";
import {
  ScientSourceImportOperation,
  ScientSourceAttachmentPreviewRequest,
  ScientSourceAttachmentPreviewResult,
  ScientSourcesFullTextSearchRequest,
  ScientSourcesFullTextSearchResult,
  ScientSourceSavePageRequest,
  ScientSourceSavePageResult,
  ScientSourceDetailRequest,
  ScientSourceDetailResult,
  ScientSourceJournalIconRequest,
  ScientSourceJournalIconResult,
  ScientSourceMetadataRefreshRequest,
  ScientSourceMetadataRefreshResult,
  ScientSourceMetadataUpdateRequest,
  ScientSourceMetadataUpdateResult,
  ScientSourceNoteUpdateRequest,
  ScientSourceNoteUpdateResult,
  ScientSourcePersonalNoteUpdateRequest,
  ScientSourcePersonalNoteUpdateResult,
  ScientSourcesReadingStateRequest,
  ScientSourcesReadingStateResult,
  ScientSourceRemovalRequest,
  ScientSourceRemovalResult,
  ScientSourcesAddByIdentifierRequest,
  ScientSourcesAddByIdentifierResult,
  ScientSourceRestoreRequest,
  ScientSourceRestoreResult,
  ScientSourceRevertRequest,
  ScientSourceRevertResult,
  ScientSourceRevisionsRequest,
  ScientSourceRevisionsResult,
  ScientSourcesPermanentDeletionRequest,
  ScientSourcePermanentDeletionResult,
  ScientSourcesRecentChangesRequest,
  ScientSourcesTrashRequest,
  ScientLibraryRecentChanges,
  ScientSourceUsesRequest,
  ScientSourceUses,
  ScientSourceCitationKeysRequest,
  ScientSourceCitationKeys,
  ScientSourceTrashListing,
  ScientSourcesAdvanceImportRequest,
  ScientSourcesBulkResult,
  ScientSourcesBackupStatusRequest,
  ScientSourcesLibraryCopies,
  ScientSourcesLibraryRestoreRequest,
  ScientSourcesRestoreStatus,
  ScientSourcesBulkUpdateRequest,
  ScientSystematicReviewChangeRequest,
  ScientSystematicReviewChangeResult,
  ScientSystematicReviewConflictRequest,
  ScientSystematicReviewConflictResult,
  ScientSystematicReviewConflictsRequest,
  ScientSystematicReviewConflictsResult,
  ScientSystematicReviewList,
  ScientSystematicReviewRequest,
  ScientSystematicReviewResult,
  ScientSystematicReviewsRequest,
  ScientLiteratureWatchesRequest,
  ScientLiteratureWatchesResult,
  ScientLiteratureWatchRequest,
  ScientLiteratureWatchResult,
  ScientLiteratureWatchProbeRequest,
  ScientLiteratureWatchProbeResult,
  ScientLiteratureWatchCreateRequest,
  ScientLiteratureWatchCreateResult,
  ScientLiteratureWatchChangeRequest,
  ScientLiteratureWatchChangeResult,
  ScientSourcesOrganizeRequest,
  ScientSourcesOrganizeResult,
  ScientSourcesBeginImportRequest,
  ScientSourcesCancelImportRequest,
  ScientSourcesRetryImportRequest,
  ScientSourcesDiscardStagedRequest,
  ScientSourcesExportRequest,
  ScientSourcesExportResult,
  ScientSourcesFileImportRequest,
  ScientSourcesFileImportResult,
  ScientSourcesDiscardStagedResult,
  ScientSourcesLocalPdfUploadRequest,
  ScientSourcesLocalPdfUploadResult,
  ScientSourcesMoveStatus,
  ScientSourcesDuplicatesRequest,
  ScientSourcesDuplicatesResult,
  ScientSourcesMoveStatusRequest,
  ScientSourcesOverviewResult,
  ScientSourcesOverviewRequest,
  ScientSourcesPreflightRequest,
  ScientSourcesPreflightResult,
  ZoteroConnectionStatus,
  ZoteroCollectionsRequest,
  ZoteroCollectionsResult,
  ZoteroLibraryPage,
  ZoteroLibraryRequest,
  ZoteroScopedImportRequest,
  ZoteroStatusRequest,
  ScientSourcesZoteroRefreshRequest,
  ScientSourcesZoteroSendRequest,
  ScientSourceZoteroRefreshResult,
  ScientSourceZoteroSendResult,
} from "../scientSources.ts";
import {
  ScientManagedBibliographyStatus,
  ScientCitationStylesRequest,
  ScientCitationStylesResult,
  ScientCitationStyleSetRequest,
  ScientCitationStyleSetResult,
  ScientManagedBibliographySyncRequest,
} from "../scientBibliography.ts";
import {
  ScientLatexBuildRequest,
  ScientLatexArtworkRequest,
  ScientLatexArtworkResult,
  ScientLatexBuildSnapshot,
  ScientLatexCancelRequest,
  ScientLatexForwardSyncRequest,
  ScientLatexForwardSyncResult,
  ScientLatexInverseSyncRequest,
  ScientLatexInverseSyncResult,
  ScientLatexPageAnchorsRequest,
  ScientLatexPageAnchorsResult,
  ScientLatexManagedInstallState,
  ScientLatexResolveRequest,
  ScientLatexResolveResult,
  ScientLatexStatusRequest,
  ScientLatexToolchainReport,
  ScientLatexToolchainRequest,
  ScientCurrentDocumentRequest,
  ScientCurrentDocumentResult,
} from "../scientLatex.ts";
import {
  ScientMarkdownImageConflictError,
  ScientMarkdownImageInvalidError,
  ScientMarkdownImageTooLargeError,
  ScientMarkdownImageUploadRequest,
  ScientMarkdownImageUploadResult,
} from "../scientMarkdown.ts";
import {
  ScientAnalyticsRecordResult,
  ScientAnalyticsStatus,
  ScientAnalyticsUiEvent,
} from "../scientAnalytics.ts";
import {
  ScientThreadQueueListRequest,
  ScientThreadQueueControlRequest,
  ScientThreadQueueSnapshot,
} from "../scientThreadQueue.ts";
import {
  ScientPandocToolStatus,
  ScientWordExportError,
  ScientWordFileExportRequest,
  ScientWordLatexExportRequest,
  ScientWordFileExportResult,
} from "../scientPandoc.ts";
import {
  ScientConversationExportError,
  ScientConversationExportPreparation,
  ScientConversationExportPrepareRequest,
  ScientConversationExportRequest,
  ScientConversationExportResult,
  ScientWordDiagramPlan,
} from "../scientConversationExport.ts";
import {
  ScientConversationImportCancelRequest,
  ScientConversationImportCancelResult,
  ScientConversationImportConfirmRequest,
  ScientConversationImportCreateUploadRequest,
  ScientConversationImportError,
  ScientConversationImportPreview,
  ScientConversationImportPreviewRequest,
  ScientConversationImportResult,
  ScientConversationImportUpload,
} from "../scientConversationImport.ts";

import {
  ScientOverleafCancelResult,
  ScientOverleafConnectRequest,
  ScientOverleafConnectionList,
  ScientOverleafConnectionRequest,
  ScientOverleafDisconnectRequest,
  ScientOverleafDiffRequest,
  ScientOverleafDiffResult,
  ScientOverleafKeptCopies,
  ScientOverleafManageResult,
  ScientOverleafOperationError,
  ScientOverleafPreviewRequest,
  ScientOverleafPreviewResult,
  ScientOverleafRecoverResult,
  ScientOverleafSetAsideRequest,
  ScientOverleafSetAsideResult,
  ScientOverleafRelinkRequest,
  ScientOverleafRestoreRequest,
  ScientOverleafRestoreResult,
  ScientOverleafSaveTokenRequest,
  ScientOverleafRemoteState,
  ScientOverleafStatus,
  ScientOverleafSyncRequest,
  ScientOverleafSyncResult,
  ScientOverleafTokenStatus,
  ScientOverleafUndoableSends,
  ScientOverleafUndoRequest,
  ScientOverleafUndoResult,
  ScientOverleafWorkspaceRequest,
} from "../scientOverleaf.ts";
import {
  ScientReferenceCheckError,
  ScientReferenceCheckRequest,
  ScientReferenceCheckResult,
  ScientReferenceDocumentsRequest,
  ScientReferenceDocumentsResult,
  ScientReferenceResolveRequest,
  ScientReferenceResolveResult,
} from "../scientReferences.ts";
import {
  ScientCloudEnrollmentCompleteRequest,
  ScientCloudEnrollmentProof,
  ScientCloudEnrollmentProofRequest,
  ScientCloudError,
  ScientCloudSetEnabledRequest,
  ScientCloudShareBuild,
  ScientCloudShareBuildRequest,
  ScientCloudStatus,
  ScientCloudStopRequest,
  ScientCloudTakeOverRequest,
  ScientCloudTakeOverResult,
} from "../scientCloud.ts";

/** Scient reasons inside environmentHttp's EnvironmentInternalErrorReason, in wire order. */
export const SCIENT_ENVIRONMENT_INTERNAL_ERROR_REASONS = [
  "orchestration_dispatch_failed",
  "scient_project_inspection_failed",
  "scient_project_initialization_failed",
  "scient_sources_operation_failed",
  /** A write waited its bound for the project's move into the library; the move goes on. */
  "scient_sources_library_moving",
  "scient_latex_build_failed",
  "scient_latex_navigation_failed",
  "scient_latex_toolchain_failed",
  "scient_latex_install_failed",
  "scient_markdown_operation_failed",
  "scient_thread_queue_operation_failed",
  "scient_conversation_export_failed",
  "scient_conversation_import_failed",
  "scient_word_export_failed",
  "scient_overleaf_operation_failed",
  "scient_annotations_operation_failed",
  "scient_references_operation_failed",
  "scient_cloud_operation_failed",
] as const;

export class ScientThreadQueueOperationError extends Schema.TaggedError<ScientThreadQueueOperationError>()(
  "ScientThreadQueueOperationError",
  { message: Schema.String },
  { httpApiStatus: 409 },
) {
  [HttpServerRespondable.symbol]() {
    return HttpServerResponse.schemaJson(ScientThreadQueueOperationError)(this, { status: 409 });
  }
}

/**
 * Builds the Scient-owned environment HTTP groups from the inherited
 * environment HTTP seams. environmentHttp.ts passes its own headers, errors and
 * middleware so the groups keep the exact schemas and middleware identity.
 */
export function makeScientEnvironmentHttpGroups({
  OptionalBearerHeaders,
  EnvironmentHttpCommonError,
  EnvironmentAuthenticatedAuth,
  EnvironmentRequestInvalidError,
  EnvironmentAuthInvalidError,
  EnvironmentScopeRequiredError,
  EnvironmentOperationForbiddenError,
  EnvironmentResourceNotFoundError,
  EnvironmentInternalError,
}: {
  readonly OptionalBearerHeaders: Schema.Struct<{
    readonly authorization: Schema.optionalKey<Schema.String>;
    readonly dpop: Schema.optionalKey<Schema.String>;
  }>;
  readonly EnvironmentHttpCommonError: typeof EnvironmentHttpCommonErrorSchema;
  readonly EnvironmentAuthenticatedAuth: typeof EnvironmentAuthenticatedAuthMiddleware;
  readonly EnvironmentRequestInvalidError: typeof EnvironmentRequestInvalidErrorSchema;
  readonly EnvironmentAuthInvalidError: typeof EnvironmentAuthInvalidErrorSchema;
  readonly EnvironmentScopeRequiredError: typeof EnvironmentScopeRequiredErrorSchema;
  readonly EnvironmentOperationForbiddenError: typeof EnvironmentOperationForbiddenErrorSchema;
  readonly EnvironmentResourceNotFoundError: typeof EnvironmentResourceNotFoundErrorSchema;
  readonly EnvironmentInternalError: typeof EnvironmentInternalErrorSchema;
}) {
  // Scient-owned HTTP groups are appended after the inherited environment API
  // groups so upstream can add new first-party groups without editing the same
  // class-definition or composition seams.
  class EnvironmentScientProjectHttpApi extends HttpApiGroup.make("scientProject")
    .add(
      HttpApiEndpoint.post("inspect", "/api/scient/projects/inspect", {
        headers: OptionalBearerHeaders,
        payload: ScientProjectInspectRequest,
        success: ScientProjectInspection,
        error: EnvironmentHttpCommonError,
      }).middleware(EnvironmentAuthenticatedAuth),
    )
    .add(
      HttpApiEndpoint.post("initialize", "/api/scient/projects/initialize", {
        headers: OptionalBearerHeaders,
        payload: ScientProjectInitializeRequest,
        success: ScientProjectInitializationResult,
        error: EnvironmentHttpCommonError,
      }).middleware(EnvironmentAuthenticatedAuth),
    ) {}

  class EnvironmentScientSourcesHttpApi extends HttpApiGroup.make("scientSources")
    .add(
      HttpApiEndpoint.post("overview", "/api/scient/sources/overview", {
        headers: OptionalBearerHeaders,
        payload: ScientSourcesOverviewRequest,
        success: ScientSourcesOverviewResult,
        error: EnvironmentHttpCommonError,
      }).middleware(EnvironmentAuthenticatedAuth),
    )
    .add(
      HttpApiEndpoint.post("detail", "/api/scient/sources/detail", {
        headers: OptionalBearerHeaders,
        payload: ScientSourceDetailRequest,
        success: ScientSourceDetailResult,
        error: EnvironmentHttpCommonError,
      }).middleware(EnvironmentAuthenticatedAuth),
    )
    .add(
      HttpApiEndpoint.post("attachmentPreview", "/api/scient/sources/attachments/preview", {
        headers: OptionalBearerHeaders,
        payload: ScientSourceAttachmentPreviewRequest,
        success: ScientSourceAttachmentPreviewResult,
        error: EnvironmentHttpCommonError,
      }).middleware(EnvironmentAuthenticatedAuth),
    )
    .add(
      HttpApiEndpoint.post("fullTextSearch", "/api/scient/sources/full-text/search", {
        headers: OptionalBearerHeaders,
        payload: ScientSourcesFullTextSearchRequest,
        success: ScientSourcesFullTextSearchResult,
        error: EnvironmentHttpCommonError,
      }).middleware(EnvironmentAuthenticatedAuth),
    )
    .add(
      HttpApiEndpoint.post("savePage", "/api/scient/sources/pages/save", {
        headers: OptionalBearerHeaders,
        payload: ScientSourceSavePageRequest,
        success: ScientSourceSavePageResult,
        error: EnvironmentHttpCommonError,
      }).middleware(EnvironmentAuthenticatedAuth),
    )
    .add(
      HttpApiEndpoint.post("journalIcon", "/api/scient/sources/journal-icon", {
        headers: OptionalBearerHeaders,
        payload: ScientSourceJournalIconRequest,
        success: ScientSourceJournalIconResult,
        error: EnvironmentHttpCommonError,
      }).middleware(EnvironmentAuthenticatedAuth),
    )
    .add(
      HttpApiEndpoint.post("refreshMetadata", "/api/scient/sources/metadata/refresh", {
        headers: OptionalBearerHeaders,
        payload: ScientSourceMetadataRefreshRequest,
        success: ScientSourceMetadataRefreshResult,
        error: EnvironmentHttpCommonError,
      }).middleware(EnvironmentAuthenticatedAuth),
    )
    .add(
      HttpApiEndpoint.post("updateMetadata", "/api/scient/sources/metadata/update", {
        headers: OptionalBearerHeaders,
        payload: ScientSourceMetadataUpdateRequest,
        success: ScientSourceMetadataUpdateResult,
        error: EnvironmentHttpCommonError,
      }).middleware(EnvironmentAuthenticatedAuth),
    )
    .add(
      HttpApiEndpoint.post("updateNote", "/api/scient/sources/note/update", {
        headers: OptionalBearerHeaders,
        payload: ScientSourceNoteUpdateRequest,
        success: ScientSourceNoteUpdateResult,
        error: EnvironmentHttpCommonError,
      }).middleware(EnvironmentAuthenticatedAuth),
    )
    .add(
      HttpApiEndpoint.post("updatePersonalNote", "/api/scient/sources/personal-note/update", {
        headers: OptionalBearerHeaders,
        payload: ScientSourcePersonalNoteUpdateRequest,
        success: ScientSourcePersonalNoteUpdateResult,
        error: EnvironmentHttpCommonError,
      }).middleware(EnvironmentAuthenticatedAuth),
    )
    .add(
      HttpApiEndpoint.post("setReadingState", "/api/scient/sources/reading-state", {
        headers: OptionalBearerHeaders,
        payload: ScientSourcesReadingStateRequest,
        success: ScientSourcesReadingStateResult,
        error: EnvironmentHttpCommonError,
      }).middleware(EnvironmentAuthenticatedAuth),
    )
    .add(
      HttpApiEndpoint.post("remove", "/api/scient/sources/remove", {
        headers: OptionalBearerHeaders,
        payload: ScientSourceRemovalRequest,
        success: ScientSourceRemovalResult,
        error: EnvironmentHttpCommonError,
      }).middleware(EnvironmentAuthenticatedAuth),
    )
    .add(
      HttpApiEndpoint.post("organize", "/api/scient/sources/organize", {
        headers: OptionalBearerHeaders,
        payload: ScientSourcesOrganizeRequest,
        success: ScientSourcesOrganizeResult,
        error: EnvironmentHttpCommonError,
      }).middleware(EnvironmentAuthenticatedAuth),
    )
    .add(
      HttpApiEndpoint.post("addByIdentifier", "/api/scient/sources/identifiers/add", {
        headers: OptionalBearerHeaders,
        payload: ScientSourcesAddByIdentifierRequest,
        success: ScientSourcesAddByIdentifierResult,
        error: EnvironmentHttpCommonError,
      }).middleware(EnvironmentAuthenticatedAuth),
    )
    .add(
      HttpApiEndpoint.post("recentChanges", "/api/scient/sources/recent-changes", {
        headers: OptionalBearerHeaders,
        payload: ScientSourcesRecentChangesRequest,
        success: ScientLibraryRecentChanges,
        error: EnvironmentHttpCommonError,
      }).middleware(EnvironmentAuthenticatedAuth),
    )
    .add(
      HttpApiEndpoint.post("sourceUses", "/api/scient/sources/source-uses", {
        headers: OptionalBearerHeaders,
        payload: ScientSourceUsesRequest,
        success: ScientSourceUses,
        error: EnvironmentHttpCommonError,
      }).middleware(EnvironmentAuthenticatedAuth),
    )
    .add(
      HttpApiEndpoint.post("sourceCitationKeys", "/api/scient/sources/citation-keys", {
        headers: OptionalBearerHeaders,
        payload: ScientSourceCitationKeysRequest,
        success: ScientSourceCitationKeys,
        error: EnvironmentHttpCommonError,
      }).middleware(EnvironmentAuthenticatedAuth),
    )
    .add(
      HttpApiEndpoint.post("trash", "/api/scient/sources/trash", {
        headers: OptionalBearerHeaders,
        payload: ScientSourcesTrashRequest,
        success: ScientSourceTrashListing,
        error: EnvironmentHttpCommonError,
      }).middleware(EnvironmentAuthenticatedAuth),
    )
    .add(
      HttpApiEndpoint.post("systematicReviews", "/api/scient/sources/reviews", {
        headers: OptionalBearerHeaders,
        payload: ScientSystematicReviewsRequest,
        success: ScientSystematicReviewList,
        error: EnvironmentHttpCommonError,
      }).middleware(EnvironmentAuthenticatedAuth),
    )
    .add(
      HttpApiEndpoint.post("systematicReview", "/api/scient/sources/reviews/detail", {
        headers: OptionalBearerHeaders,
        payload: ScientSystematicReviewRequest,
        success: ScientSystematicReviewResult,
        error: EnvironmentHttpCommonError,
      }).middleware(EnvironmentAuthenticatedAuth),
    )
    .add(
      HttpApiEndpoint.post("systematicReviewChange", "/api/scient/sources/reviews/change", {
        headers: OptionalBearerHeaders,
        payload: ScientSystematicReviewChangeRequest,
        success: ScientSystematicReviewChangeResult,
        error: EnvironmentHttpCommonError,
      }).middleware(EnvironmentAuthenticatedAuth),
    )
    .add(
      HttpApiEndpoint.post("systematicReviewConflicts", "/api/scient/sources/reviews/conflicts", {
        headers: OptionalBearerHeaders,
        payload: ScientSystematicReviewConflictsRequest,
        success: ScientSystematicReviewConflictsResult,
        error: EnvironmentHttpCommonError,
      }).middleware(EnvironmentAuthenticatedAuth),
    )
    .add(
      HttpApiEndpoint.post(
        "systematicReviewConflict",
        "/api/scient/sources/reviews/conflicts/change",
        {
          headers: OptionalBearerHeaders,
          payload: ScientSystematicReviewConflictRequest,
          success: ScientSystematicReviewConflictResult,
          error: EnvironmentHttpCommonError,
        },
      ).middleware(EnvironmentAuthenticatedAuth),
    )
    .add(
      HttpApiEndpoint.post("literatureWatches", "/api/scient/sources/watches", {
        headers: OptionalBearerHeaders,
        payload: ScientLiteratureWatchesRequest,
        success: ScientLiteratureWatchesResult,
        error: EnvironmentHttpCommonError,
      }).middleware(EnvironmentAuthenticatedAuth),
    )
    .add(
      HttpApiEndpoint.post("literatureWatch", "/api/scient/sources/watches/detail", {
        headers: OptionalBearerHeaders,
        payload: ScientLiteratureWatchRequest,
        success: ScientLiteratureWatchResult,
        error: EnvironmentHttpCommonError,
      }).middleware(EnvironmentAuthenticatedAuth),
    )
    .add(
      HttpApiEndpoint.post("literatureWatchProbe", "/api/scient/sources/watches/probe", {
        headers: OptionalBearerHeaders,
        payload: ScientLiteratureWatchProbeRequest,
        success: ScientLiteratureWatchProbeResult,
        error: EnvironmentHttpCommonError,
      }).middleware(EnvironmentAuthenticatedAuth),
    )
    .add(
      HttpApiEndpoint.post("literatureWatchCreate", "/api/scient/sources/watches/create", {
        headers: OptionalBearerHeaders,
        payload: ScientLiteratureWatchCreateRequest,
        success: ScientLiteratureWatchCreateResult,
        error: EnvironmentHttpCommonError,
      }).middleware(EnvironmentAuthenticatedAuth),
    )
    .add(
      HttpApiEndpoint.post("literatureWatchChange", "/api/scient/sources/watches/change", {
        headers: OptionalBearerHeaders,
        payload: ScientLiteratureWatchChangeRequest,
        success: ScientLiteratureWatchChangeResult,
        error: EnvironmentHttpCommonError,
      }).middleware(EnvironmentAuthenticatedAuth),
    )
    .add(
      HttpApiEndpoint.post("duplicates", "/api/scient/sources/duplicates", {
        headers: OptionalBearerHeaders,
        payload: ScientSourcesDuplicatesRequest,
        success: ScientSourcesDuplicatesResult,
        error: EnvironmentHttpCommonError,
      }).middleware(EnvironmentAuthenticatedAuth),
    )
    .add(
      HttpApiEndpoint.post("moveStatus", "/api/scient/sources/move/status", {
        headers: OptionalBearerHeaders,
        payload: ScientSourcesMoveStatusRequest,
        success: ScientSourcesMoveStatus,
        error: EnvironmentHttpCommonError,
      }).middleware(EnvironmentAuthenticatedAuth),
    )
    .add(
      HttpApiEndpoint.post("backupStatus", "/api/scient/sources/backup/status", {
        headers: OptionalBearerHeaders,
        payload: ScientSourcesBackupStatusRequest,
        success: ScientSourcesLibraryCopies,
        error: EnvironmentHttpCommonError,
      }).middleware(EnvironmentAuthenticatedAuth),
    )
    .add(
      HttpApiEndpoint.post("libraryRestore", "/api/scient/sources/backup/restore", {
        headers: OptionalBearerHeaders,
        payload: ScientSourcesLibraryRestoreRequest,
        success: ScientSourcesRestoreStatus,
        error: EnvironmentHttpCommonError,
      }).middleware(EnvironmentAuthenticatedAuth),
    )
    .add(
      HttpApiEndpoint.post("bulkUpdate", "/api/scient/sources/bulk-update", {
        headers: OptionalBearerHeaders,
        payload: ScientSourcesBulkUpdateRequest,
        success: ScientSourcesBulkResult,
        error: EnvironmentHttpCommonError,
      }).middleware(EnvironmentAuthenticatedAuth),
    )
    .add(
      HttpApiEndpoint.post("restore", "/api/scient/sources/trash/restore", {
        headers: OptionalBearerHeaders,
        payload: ScientSourceRestoreRequest,
        success: ScientSourceRestoreResult,
        error: EnvironmentHttpCommonError,
      }).middleware(EnvironmentAuthenticatedAuth),
    )
    .add(
      HttpApiEndpoint.post("deletePermanently", "/api/scient/sources/trash/delete", {
        headers: OptionalBearerHeaders,
        payload: ScientSourcesPermanentDeletionRequest,
        success: ScientSourcePermanentDeletionResult,
        error: EnvironmentHttpCommonError,
      }).middleware(EnvironmentAuthenticatedAuth),
    )
    .add(
      HttpApiEndpoint.post("revisions", "/api/scient/sources/revisions", {
        headers: OptionalBearerHeaders,
        payload: ScientSourceRevisionsRequest,
        success: ScientSourceRevisionsResult,
        error: EnvironmentHttpCommonError,
      }).middleware(EnvironmentAuthenticatedAuth),
    )
    .add(
      HttpApiEndpoint.post("revert", "/api/scient/sources/revert", {
        headers: OptionalBearerHeaders,
        payload: ScientSourceRevertRequest,
        success: ScientSourceRevertResult,
        error: EnvironmentHttpCommonError,
      }).middleware(EnvironmentAuthenticatedAuth),
    )
    .add(
      HttpApiEndpoint.post("zoteroStatus", "/api/scient/sources/zotero/status", {
        headers: OptionalBearerHeaders,
        payload: ZoteroStatusRequest,
        success: ZoteroConnectionStatus,
        error: EnvironmentHttpCommonError,
      }).middleware(EnvironmentAuthenticatedAuth),
    )
    .add(
      HttpApiEndpoint.post("zoteroLibrary", "/api/scient/sources/zotero/library", {
        headers: OptionalBearerHeaders,
        payload: ZoteroLibraryRequest,
        success: ZoteroLibraryPage,
        error: EnvironmentHttpCommonError,
      }).middleware(EnvironmentAuthenticatedAuth),
    )
    .add(
      HttpApiEndpoint.post("zoteroCollections", "/api/scient/sources/zotero/collections", {
        headers: OptionalBearerHeaders,
        payload: ZoteroCollectionsRequest,
        success: ZoteroCollectionsResult,
        error: EnvironmentHttpCommonError,
      }).middleware(EnvironmentAuthenticatedAuth),
    )
    .add(
      HttpApiEndpoint.post("preflight", "/api/scient/sources/import/preflight", {
        headers: OptionalBearerHeaders,
        payload: ScientSourcesPreflightRequest,
        success: ScientSourcesPreflightResult,
        error: EnvironmentHttpCommonError,
      }).middleware(EnvironmentAuthenticatedAuth),
    )
    .add(
      HttpApiEndpoint.post("localPdfUpload", "/api/scient/sources/local-files/upload", {
        headers: OptionalBearerHeaders,
        payload: ScientSourcesLocalPdfUploadRequest,
        success: ScientSourcesLocalPdfUploadResult,
        error: EnvironmentHttpCommonError,
      }).middleware(EnvironmentAuthenticatedAuth),
    )
    .add(
      HttpApiEndpoint.post("localBeginImport", "/api/scient/sources/local-files/import/begin", {
        headers: OptionalBearerHeaders,
        payload: ScientSourcesBeginImportRequest,
        success: ScientSourceImportOperation,
        error: EnvironmentHttpCommonError,
      }).middleware(EnvironmentAuthenticatedAuth),
    )
    .add(
      HttpApiEndpoint.post("localDiscard", "/api/scient/sources/local-files/discard", {
        headers: OptionalBearerHeaders,
        payload: ScientSourcesDiscardStagedRequest,
        success: ScientSourcesDiscardStagedResult,
        error: EnvironmentHttpCommonError,
      }).middleware(EnvironmentAuthenticatedAuth),
    )
    .add(
      HttpApiEndpoint.post("fileImport", "/api/scient/sources/files/import", {
        headers: OptionalBearerHeaders,
        payload: ScientSourcesFileImportRequest,
        success: ScientSourcesFileImportResult,
        error: EnvironmentHttpCommonError,
      }).middleware(EnvironmentAuthenticatedAuth),
    )
    .add(
      HttpApiEndpoint.post("export", "/api/scient/sources/export", {
        headers: OptionalBearerHeaders,
        payload: ScientSourcesExportRequest,
        success: ScientSourcesExportResult,
        error: EnvironmentHttpCommonError,
      }).middleware(EnvironmentAuthenticatedAuth),
    )
    .add(
      HttpApiEndpoint.post("beginImport", "/api/scient/sources/import/begin", {
        headers: OptionalBearerHeaders,
        payload: ScientSourcesBeginImportRequest,
        success: ScientSourceImportOperation,
        error: EnvironmentHttpCommonError,
      }).middleware(EnvironmentAuthenticatedAuth),
    )
    .add(
      HttpApiEndpoint.post("beginScopedImport", "/api/scient/sources/zotero/import-scope/begin", {
        headers: OptionalBearerHeaders,
        payload: ZoteroScopedImportRequest,
        success: ScientSourceImportOperation,
        error: EnvironmentHttpCommonError,
      }).middleware(EnvironmentAuthenticatedAuth),
    )
    .add(
      HttpApiEndpoint.post("zoteroRefresh", "/api/scient/sources/zotero/refresh", {
        headers: OptionalBearerHeaders,
        payload: ScientSourcesZoteroRefreshRequest,
        success: ScientSourceZoteroRefreshResult,
        error: EnvironmentHttpCommonError,
      }).middleware(EnvironmentAuthenticatedAuth),
    )
    .add(
      HttpApiEndpoint.post("zoteroSend", "/api/scient/sources/zotero/send", {
        headers: OptionalBearerHeaders,
        payload: ScientSourcesZoteroSendRequest,
        success: ScientSourceZoteroSendResult,
        error: EnvironmentHttpCommonError,
      }).middleware(EnvironmentAuthenticatedAuth),
    )
    .add(
      HttpApiEndpoint.post("advanceImport", "/api/scient/sources/import/advance", {
        headers: OptionalBearerHeaders,
        payload: ScientSourcesAdvanceImportRequest,
        success: ScientSourceImportOperation,
        error: EnvironmentHttpCommonError,
      }).middleware(EnvironmentAuthenticatedAuth),
    )
    .add(
      HttpApiEndpoint.post("cancelImport", "/api/scient/sources/import/cancel", {
        headers: OptionalBearerHeaders,
        payload: ScientSourcesCancelImportRequest,
        success: ScientSourceImportOperation,
        error: EnvironmentHttpCommonError,
      }).middleware(EnvironmentAuthenticatedAuth),
    )
    .add(
      HttpApiEndpoint.post("retryImport", "/api/scient/sources/import/retry", {
        headers: OptionalBearerHeaders,
        payload: ScientSourcesRetryImportRequest,
        success: ScientSourceImportOperation,
        error: EnvironmentHttpCommonError,
      }).middleware(EnvironmentAuthenticatedAuth),
    )
    .add(
      HttpApiEndpoint.post("syncBibliography", "/api/scient/sources/bibliography/sync", {
        headers: OptionalBearerHeaders,
        payload: ScientManagedBibliographySyncRequest,
        success: ScientManagedBibliographyStatus,
        error: EnvironmentHttpCommonError,
      }).middleware(EnvironmentAuthenticatedAuth),
    )
    .add(
      HttpApiEndpoint.post("citationStyles", "/api/scient/sources/citation-styles", {
        headers: OptionalBearerHeaders,
        payload: ScientCitationStylesRequest,
        success: ScientCitationStylesResult,
        error: EnvironmentHttpCommonError,
      }).middleware(EnvironmentAuthenticatedAuth),
    )
    .add(
      HttpApiEndpoint.post("citationStyleSet", "/api/scient/sources/citation-styles/set", {
        headers: OptionalBearerHeaders,
        payload: ScientCitationStyleSetRequest,
        success: ScientCitationStyleSetResult,
        error: EnvironmentHttpCommonError,
      }).middleware(EnvironmentAuthenticatedAuth),
    ) {}

  class EnvironmentScientLatexHttpApi extends HttpApiGroup.make("scientLatex")
    .add(
      HttpApiEndpoint.post("imageUpload", "/api/scient/latex/images/upload", {
        headers: OptionalBearerHeaders,
        payload: ScientMarkdownImageUploadRequest,
        success: ScientMarkdownImageUploadResult,
        error: [
          EnvironmentRequestInvalidError,
          EnvironmentAuthInvalidError,
          EnvironmentScopeRequiredError,
          EnvironmentOperationForbiddenError,
          EnvironmentResourceNotFoundError,
          EnvironmentInternalError,
          ScientMarkdownImageInvalidError,
          ScientMarkdownImageTooLargeError,
          ScientMarkdownImageConflictError,
        ],
      }).middleware(EnvironmentAuthenticatedAuth),
    )
    .add(
      HttpApiEndpoint.post("resolve", "/api/scient/latex/resolve", {
        headers: OptionalBearerHeaders,
        payload: ScientLatexResolveRequest,
        success: ScientLatexResolveResult,
        error: EnvironmentHttpCommonError,
      }).middleware(EnvironmentAuthenticatedAuth),
    )
    .add(
      HttpApiEndpoint.post("build", "/api/scient/latex/build", {
        headers: OptionalBearerHeaders,
        payload: ScientLatexBuildRequest,
        success: ScientLatexBuildSnapshot,
        error: EnvironmentHttpCommonError,
      }).middleware(EnvironmentAuthenticatedAuth),
    )
    .add(
      HttpApiEndpoint.post("artwork", "/api/scient/latex/artwork", {
        headers: OptionalBearerHeaders,
        payload: ScientLatexArtworkRequest,
        success: ScientLatexArtworkResult,
        error: EnvironmentHttpCommonError,
      }).middleware(EnvironmentAuthenticatedAuth),
    )
    .add(
      HttpApiEndpoint.post("status", "/api/scient/latex/status", {
        headers: OptionalBearerHeaders,
        payload: ScientLatexStatusRequest,
        success: ScientLatexBuildSnapshot,
        error: EnvironmentHttpCommonError,
      }).middleware(EnvironmentAuthenticatedAuth),
    )
    .add(
      HttpApiEndpoint.post("cancel", "/api/scient/latex/cancel", {
        headers: OptionalBearerHeaders,
        payload: ScientLatexCancelRequest,
        success: ScientLatexBuildSnapshot,
        error: EnvironmentHttpCommonError,
      }).middleware(EnvironmentAuthenticatedAuth),
    )
    .add(
      HttpApiEndpoint.post("forwardSync", "/api/scient/latex/synctex/forward", {
        headers: OptionalBearerHeaders,
        payload: ScientLatexForwardSyncRequest,
        success: ScientLatexForwardSyncResult,
        error: EnvironmentHttpCommonError,
      }).middleware(EnvironmentAuthenticatedAuth),
    )
    .add(
      HttpApiEndpoint.post("inverseSync", "/api/scient/latex/synctex/inverse", {
        headers: OptionalBearerHeaders,
        payload: ScientLatexInverseSyncRequest,
        success: ScientLatexInverseSyncResult,
        error: EnvironmentHttpCommonError,
      }).middleware(EnvironmentAuthenticatedAuth),
    )
    .add(
      HttpApiEndpoint.post("pageAnchors", "/api/scient/latex/synctex/pages", {
        headers: OptionalBearerHeaders,
        payload: ScientLatexPageAnchorsRequest,
        success: ScientLatexPageAnchorsResult,
        error: EnvironmentHttpCommonError,
      }).middleware(EnvironmentAuthenticatedAuth),
    )
    .add(
      // A quote names a generated PDF's revision; once retention drops that
      // revision the quote reopens the document's current one instead.
      HttpApiEndpoint.post("currentDocument", "/api/scient/documents/current", {
        headers: OptionalBearerHeaders,
        payload: ScientCurrentDocumentRequest,
        success: ScientCurrentDocumentResult,
        error: EnvironmentHttpCommonError,
      }).middleware(EnvironmentAuthenticatedAuth),
    )
    .add(
      HttpApiEndpoint.post("toolchain", "/api/scient/latex/toolchain", {
        headers: OptionalBearerHeaders,
        payload: ScientLatexToolchainRequest,
        success: ScientLatexToolchainReport,
        error: EnvironmentHttpCommonError,
      }).middleware(EnvironmentAuthenticatedAuth),
    )
    .add(
      // Begins the managed install and answers with the state it left behind; the
      // toolchain endpoint is what clients poll to watch it finish.
      HttpApiEndpoint.post("installToolchain", "/api/scient/latex/toolchain/install", {
        headers: OptionalBearerHeaders,
        success: ScientLatexManagedInstallState,
        error: EnvironmentHttpCommonError,
      }).middleware(EnvironmentAuthenticatedAuth),
    ) {}

  class EnvironmentScientPdfHttpApi extends HttpApiGroup.make("scientPdf")
    .add(
      HttpApiEndpoint.post("save", "/api/scient/pdf/save", {
        headers: OptionalBearerHeaders,
        payload: ScientPdfEditSaveRequest,
        success: ScientPdfEditSaveResult,
        error: [EnvironmentHttpCommonError, ScientPdfEditError],
      }).middleware(EnvironmentAuthenticatedAuth),
    )
    .add(
      HttpApiEndpoint.post("annotationsForDocument", "/api/scient/pdf/annotations/document", {
        headers: OptionalBearerHeaders,
        payload: ScientAnnotationsDocumentRequest,
        success: ScientAnnotationsDocumentResult,
        error: EnvironmentHttpCommonError,
      }).middleware(EnvironmentAuthenticatedAuth),
    )
    .add(
      HttpApiEndpoint.post("annotationsForSource", "/api/scient/pdf/annotations/source", {
        headers: OptionalBearerHeaders,
        payload: ScientAnnotationsSourceRequest,
        success: ScientAnnotationsSourceResult,
        error: EnvironmentHttpCommonError,
      }).middleware(EnvironmentAuthenticatedAuth),
    )
    .add(
      HttpApiEndpoint.post("annotationsMutate", "/api/scient/pdf/annotations/mutate", {
        headers: OptionalBearerHeaders,
        payload: ScientAnnotationMutationRequest,
        success: ScientAnnotationMutationResult,
        error: EnvironmentHttpCommonError,
      }).middleware(EnvironmentAuthenticatedAuth),
    ) {}

  class EnvironmentScientMarkdownHttpApi extends HttpApiGroup.make("scientMarkdown").add(
    HttpApiEndpoint.post("imageUpload", "/api/scient/markdown/images/upload", {
      headers: OptionalBearerHeaders,
      payload: ScientMarkdownImageUploadRequest,
      success: ScientMarkdownImageUploadResult,
      error: [
        EnvironmentRequestInvalidError,
        EnvironmentAuthInvalidError,
        EnvironmentScopeRequiredError,
        EnvironmentOperationForbiddenError,
        EnvironmentResourceNotFoundError,
        EnvironmentInternalError,
        ScientMarkdownImageInvalidError,
        ScientMarkdownImageTooLargeError,
        ScientMarkdownImageConflictError,
      ],
    }).middleware(EnvironmentAuthenticatedAuth),
  ) {}

  class EnvironmentScientAnalyticsHttpApi extends HttpApiGroup.make("scientAnalytics")
    .add(
      HttpApiEndpoint.get("status", "/api/scient/analytics/status", {
        headers: OptionalBearerHeaders,
        success: ScientAnalyticsStatus,
        error: EnvironmentHttpCommonError,
      }).middleware(EnvironmentAuthenticatedAuth),
    )
    .add(
      HttpApiEndpoint.post("record", "/api/scient/analytics/events", {
        headers: OptionalBearerHeaders,
        payload: ScientAnalyticsUiEvent,
        success: ScientAnalyticsRecordResult,
        error: EnvironmentHttpCommonError,
      }).middleware(EnvironmentAuthenticatedAuth),
    ) {}

  // Scient thread queue group. Appended after inherited
  // groups like the other Scient groups so upstream additions never collide
  // with this class or the composition seam below.

  class EnvironmentScientThreadQueueHttpApi extends HttpApiGroup.make("scientThreadQueue")
    .add(
      HttpApiEndpoint.post("list", "/api/scient/thread-queue/v2/list", {
        headers: OptionalBearerHeaders,
        payload: ScientThreadQueueListRequest,
        success: ScientThreadQueueSnapshot,
        error: [EnvironmentHttpCommonError, ScientThreadQueueOperationError],
      }).middleware(EnvironmentAuthenticatedAuth),
    )
    .add(
      HttpApiEndpoint.post("control", "/api/scient/thread-queue/v2/control", {
        headers: OptionalBearerHeaders,
        payload: ScientThreadQueueControlRequest,
        success: ScientThreadQueueSnapshot,
        error: [EnvironmentHttpCommonError, ScientThreadQueueOperationError],
      }).middleware(EnvironmentAuthenticatedAuth),
    ) {}

  // Scient conversation export group, appended like the
  // thread queue group so upstream additions never collide with it.
  class EnvironmentScientConversationExportHttpApi extends HttpApiGroup.make(
    "scientConversationExport",
  )
    .add(
      HttpApiEndpoint.post("prepare", "/api/scient/conversation-export/v1/prepare", {
        headers: OptionalBearerHeaders,
        payload: ScientConversationExportPrepareRequest,
        success: ScientConversationExportPreparation,
        error: [EnvironmentHttpCommonError, ScientConversationExportError],
      }).middleware(EnvironmentAuthenticatedAuth),
    )
    .add(
      HttpApiEndpoint.post(
        "prepareWordDiagrams",
        "/api/scient/conversation-export/v1/word-diagrams",
        {
          headers: OptionalBearerHeaders,
          payload: ScientConversationExportRequest,
          success: ScientWordDiagramPlan,
          error: [EnvironmentHttpCommonError, ScientConversationExportError],
        },
      ).middleware(EnvironmentAuthenticatedAuth),
    )
    .add(
      HttpApiEndpoint.post("export", "/api/scient/conversation-export/v1/export", {
        headers: OptionalBearerHeaders,
        payload: ScientConversationExportRequest,
        success: ScientConversationExportResult,
        error: [EnvironmentHttpCommonError, ScientConversationExportError],
      }).middleware(EnvironmentAuthenticatedAuth),
    ) {}

  // Scient conversation import group. The file itself is
  // uploaded through the signed URL `createUpload` returns, not through this group.
  // Every handler requires SCIENT_CONVERSATION_IMPORT_REQUIRED_SCOPE.
  class EnvironmentScientConversationImportHttpApi extends HttpApiGroup.make(
    "scientConversationImport",
  )
    .add(
      HttpApiEndpoint.post("createUpload", "/api/scient/conversation-import/v1/create-upload", {
        headers: OptionalBearerHeaders,
        payload: ScientConversationImportCreateUploadRequest,
        success: ScientConversationImportUpload,
        error: [EnvironmentHttpCommonError, ScientConversationImportError],
      }).middleware(EnvironmentAuthenticatedAuth),
    )
    .add(
      HttpApiEndpoint.post("preview", "/api/scient/conversation-import/v1/preview", {
        headers: OptionalBearerHeaders,
        payload: ScientConversationImportPreviewRequest,
        success: ScientConversationImportPreview,
        error: [EnvironmentHttpCommonError, ScientConversationImportError],
      }).middleware(EnvironmentAuthenticatedAuth),
    )
    .add(
      HttpApiEndpoint.post("import", "/api/scient/conversation-import/v1/import", {
        headers: OptionalBearerHeaders,
        payload: ScientConversationImportConfirmRequest,
        success: ScientConversationImportResult,
        error: [EnvironmentHttpCommonError, ScientConversationImportError],
      }).middleware(EnvironmentAuthenticatedAuth),
    )
    .add(
      HttpApiEndpoint.post("cancel", "/api/scient/conversation-import/v1/cancel", {
        headers: OptionalBearerHeaders,
        payload: ScientConversationImportCancelRequest,
        success: ScientConversationImportCancelResult,
        error: [EnvironmentHttpCommonError, ScientConversationImportError],
      }).middleware(EnvironmentAuthenticatedAuth),
    ) {}

  // Scient Word export group: the managed Pandoc tool and
  // project-file export, appended like the other Scient groups.
  class EnvironmentScientWordExportHttpApi extends HttpApiGroup.make("scientWordExport")
    .add(
      HttpApiEndpoint.post("tool", "/api/scient/word-export/v1/tool", {
        headers: OptionalBearerHeaders,
        success: ScientPandocToolStatus,
        error: EnvironmentHttpCommonError,
      }).middleware(EnvironmentAuthenticatedAuth),
    )
    .add(
      // Begins the managed install and answers with the state it left; clients
      // poll `tool` to watch it finish.
      HttpApiEndpoint.post("installTool", "/api/scient/word-export/v1/tool/install", {
        headers: OptionalBearerHeaders,
        success: ScientPandocToolStatus,
        error: EnvironmentHttpCommonError,
      }).middleware(EnvironmentAuthenticatedAuth),
    )
    .add(
      HttpApiEndpoint.post("prepareFileDiagrams", "/api/scient/word-export/v1/file-diagrams", {
        headers: OptionalBearerHeaders,
        payload: ScientWordFileExportRequest,
        success: ScientWordDiagramPlan,
        error: [EnvironmentHttpCommonError, ScientWordExportError],
      }).middleware(EnvironmentAuthenticatedAuth),
    )
    .add(
      HttpApiEndpoint.post("exportFile", "/api/scient/word-export/v1/file", {
        headers: OptionalBearerHeaders,
        payload: ScientWordFileExportRequest,
        success: ScientWordFileExportResult,
        error: [EnvironmentHttpCommonError, ScientWordExportError],
      }).middleware(EnvironmentAuthenticatedAuth),
    )
    .add(
      HttpApiEndpoint.post("exportLatex", "/api/scient/word-export/v1/latex", {
        headers: OptionalBearerHeaders,
        payload: ScientWordLatexExportRequest,
        success: ScientWordFileExportResult,
        error: [EnvironmentHttpCommonError, ScientWordExportError],
      }).middleware(EnvironmentAuthenticatedAuth),
    ) {}

  // Scient Accounts group: what only the desktop's main process asks its own backend (round 6f).
  class EnvironmentScientAccountsHttpApi extends HttpApiGroup.make("scientAccounts")
    .add(
      HttpApiEndpoint.post("desktopPasswords", ACCOUNTS_DESKTOP_PASSWORDS_PATH, {
        headers: OptionalBearerHeaders,
        payload: PasswordImportInput,
        success: DesktopPasswordImportReply,
        error: EnvironmentHttpCommonError,
      }).middleware(EnvironmentAuthenticatedAuth),
    )
    .add(
      HttpApiEndpoint.post("desktopWriteCheck", ACCOUNTS_DESKTOP_WRITE_CHECK_PATH, {
        headers: OptionalBearerHeaders,
        payload: DesktopWriteCheckInput,
        success: DesktopWriteCheckResult,
        error: EnvironmentHttpCommonError,
      }).middleware(EnvironmentAuthenticatedAuth),
    ) {}

  // Scient keep-awake group: this computer's work that sleep or Quit would stop.
  class EnvironmentScientKeepAwakeHttpApi extends HttpApiGroup.make("scientKeepAwake")
    .add(
      HttpApiEndpoint.get("work", KEEP_AWAKE_WORK_PATH, {
        headers: OptionalBearerHeaders,
        success: KeepAwakeWork,
        error: EnvironmentHttpCommonError,
      }).middleware(EnvironmentAuthenticatedAuth),
    )
    .add(
      HttpApiEndpoint.get("computeActiveWork", COMPUTE_ACTIVE_WORK_PATH, {
        headers: OptionalBearerHeaders,
        success: ComputeActiveWork,
        error: EnvironmentHttpCommonError,
      }).middleware(EnvironmentAuthenticatedAuth),
    ) {}

  // Scient Overleaf sync group: the token, connections and manual sync. Reads
  // need the read scope; anything that writes the folder, Overleaf or the token
  // needs operate scope (enforced by the handlers).
  class EnvironmentScientOverleafHttpApi extends HttpApiGroup.make("scientOverleaf")
    .add(
      HttpApiEndpoint.post("tokenStatus", "/api/scient/overleaf/v1/token/status", {
        headers: OptionalBearerHeaders,
        success: ScientOverleafTokenStatus,
        error: [EnvironmentHttpCommonError, ScientOverleafOperationError],
      }).middleware(EnvironmentAuthenticatedAuth),
    )
    .add(
      HttpApiEndpoint.post("saveToken", "/api/scient/overleaf/v1/token/save", {
        headers: OptionalBearerHeaders,
        payload: ScientOverleafSaveTokenRequest,
        success: ScientOverleafTokenStatus,
        error: [EnvironmentHttpCommonError, ScientOverleafOperationError],
      }).middleware(EnvironmentAuthenticatedAuth),
    )
    .add(
      HttpApiEndpoint.post("removeToken", "/api/scient/overleaf/v1/token/remove", {
        headers: OptionalBearerHeaders,
        success: ScientOverleafTokenStatus,
        error: [EnvironmentHttpCommonError, ScientOverleafOperationError],
      }).middleware(EnvironmentAuthenticatedAuth),
    )
    .add(
      HttpApiEndpoint.post("list", "/api/scient/overleaf/v1/connections", {
        headers: OptionalBearerHeaders,
        payload: ScientOverleafWorkspaceRequest,
        success: ScientOverleafConnectionList,
        error: [EnvironmentHttpCommonError, ScientOverleafOperationError],
      }).middleware(EnvironmentAuthenticatedAuth),
    )
    .add(
      HttpApiEndpoint.post("connect", "/api/scient/overleaf/v1/connect", {
        headers: OptionalBearerHeaders,
        payload: ScientOverleafConnectRequest,
        success: ScientOverleafManageResult,
        error: [EnvironmentHttpCommonError, ScientOverleafOperationError],
      }).middleware(EnvironmentAuthenticatedAuth),
    )
    .add(
      HttpApiEndpoint.post("status", "/api/scient/overleaf/v1/status", {
        headers: OptionalBearerHeaders,
        payload: ScientOverleafConnectionRequest,
        success: ScientOverleafStatus,
        error: [EnvironmentHttpCommonError, ScientOverleafOperationError],
      }).middleware(EnvironmentAuthenticatedAuth),
    )
    .add(
      HttpApiEndpoint.post("diff", "/api/scient/overleaf/v1/diff", {
        headers: OptionalBearerHeaders,
        payload: ScientOverleafDiffRequest,
        success: ScientOverleafDiffResult,
        error: [EnvironmentHttpCommonError, ScientOverleafOperationError],
      }).middleware(EnvironmentAuthenticatedAuth),
    )
    .add(
      HttpApiEndpoint.post("preview", "/api/scient/overleaf/v1/preview", {
        headers: OptionalBearerHeaders,
        payload: ScientOverleafPreviewRequest,
        success: ScientOverleafPreviewResult,
        error: [EnvironmentHttpCommonError, ScientOverleafOperationError],
      }).middleware(EnvironmentAuthenticatedAuth),
    )
    .add(
      HttpApiEndpoint.post("sync", "/api/scient/overleaf/v1/sync", {
        headers: OptionalBearerHeaders,
        payload: ScientOverleafSyncRequest,
        success: ScientOverleafSyncResult,
        error: [EnvironmentHttpCommonError, ScientOverleafOperationError],
      }).middleware(EnvironmentAuthenticatedAuth),
    )
    .add(
      HttpApiEndpoint.post("recover", "/api/scient/overleaf/v1/recover", {
        headers: OptionalBearerHeaders,
        payload: ScientOverleafConnectionRequest,
        success: ScientOverleafRecoverResult,
        error: [EnvironmentHttpCommonError, ScientOverleafOperationError],
      }).middleware(EnvironmentAuthenticatedAuth),
    )
    .add(
      HttpApiEndpoint.post("setAsideUnreadable", "/api/scient/overleaf/v1/set-aside-unreadable", {
        headers: OptionalBearerHeaders,
        payload: ScientOverleafSetAsideRequest,
        success: ScientOverleafSetAsideResult,
        error: [EnvironmentHttpCommonError, ScientOverleafOperationError],
      }).middleware(EnvironmentAuthenticatedAuth),
    )
    .add(
      HttpApiEndpoint.post("keptCopies", "/api/scient/overleaf/v1/kept-copies", {
        headers: OptionalBearerHeaders,
        payload: ScientOverleafConnectionRequest,
        success: ScientOverleafKeptCopies,
        error: [EnvironmentHttpCommonError, ScientOverleafOperationError],
      }).middleware(EnvironmentAuthenticatedAuth),
    )
    .add(
      HttpApiEndpoint.post("restoreKept", "/api/scient/overleaf/v1/kept-copies/restore", {
        headers: OptionalBearerHeaders,
        payload: ScientOverleafRestoreRequest,
        success: ScientOverleafRestoreResult,
        error: [EnvironmentHttpCommonError, ScientOverleafOperationError],
      }).middleware(EnvironmentAuthenticatedAuth),
    )
    .add(
      HttpApiEndpoint.post("undoableSends", "/api/scient/overleaf/v1/undo/sends", {
        headers: OptionalBearerHeaders,
        payload: ScientOverleafConnectionRequest,
        success: ScientOverleafUndoableSends,
        error: [EnvironmentHttpCommonError, ScientOverleafOperationError],
      }).middleware(EnvironmentAuthenticatedAuth),
    )
    .add(
      HttpApiEndpoint.post("undo", "/api/scient/overleaf/v1/undo", {
        headers: OptionalBearerHeaders,
        payload: ScientOverleafUndoRequest,
        success: ScientOverleafUndoResult,
        error: [EnvironmentHttpCommonError, ScientOverleafOperationError],
      }).middleware(EnvironmentAuthenticatedAuth),
    )
    .add(
      HttpApiEndpoint.post("disconnect", "/api/scient/overleaf/v1/disconnect", {
        headers: OptionalBearerHeaders,
        payload: ScientOverleafDisconnectRequest,
        success: ScientOverleafManageResult,
        error: [EnvironmentHttpCommonError, ScientOverleafOperationError],
      }).middleware(EnvironmentAuthenticatedAuth),
    )
    .add(
      HttpApiEndpoint.post("cancel", "/api/scient/overleaf/v1/cancel", {
        headers: OptionalBearerHeaders,
        payload: ScientOverleafConnectionRequest,
        success: ScientOverleafCancelResult,
        error: [EnvironmentHttpCommonError, ScientOverleafOperationError],
      }).middleware(EnvironmentAuthenticatedAuth),
    )
    .add(
      HttpApiEndpoint.post("remoteState", "/api/scient/overleaf/v1/remote-state", {
        headers: OptionalBearerHeaders,
        payload: ScientOverleafConnectionRequest,
        success: ScientOverleafRemoteState,
        error: [EnvironmentHttpCommonError, ScientOverleafOperationError],
      }).middleware(EnvironmentAuthenticatedAuth),
    )
    .add(
      HttpApiEndpoint.post("relink", "/api/scient/overleaf/v1/relink", {
        headers: OptionalBearerHeaders,
        payload: ScientOverleafRelinkRequest,
        success: ScientOverleafManageResult,
        error: [EnvironmentHttpCommonError, ScientOverleafOperationError],
      }).middleware(EnvironmentAuthenticatedAuth),
    ) {}

  // Scient reference check group: checks a document or the Library, then fixes or ignores findings.
  class EnvironmentScientReferencesHttpApi extends HttpApiGroup.make("scientReferences")
    .add(
      HttpApiEndpoint.post("documents", "/api/scient/references/v1/documents", {
        headers: OptionalBearerHeaders,
        payload: ScientReferenceDocumentsRequest,
        success: ScientReferenceDocumentsResult,
        error: [EnvironmentHttpCommonError, ScientReferenceCheckError],
      }).middleware(EnvironmentAuthenticatedAuth),
    )
    .add(
      HttpApiEndpoint.post("check", "/api/scient/references/v1/check", {
        headers: OptionalBearerHeaders,
        payload: ScientReferenceCheckRequest,
        success: ScientReferenceCheckResult,
        error: [EnvironmentHttpCommonError, ScientReferenceCheckError],
      }).middleware(EnvironmentAuthenticatedAuth),
    )
    .add(
      HttpApiEndpoint.post("resolve", "/api/scient/references/v1/resolve", {
        headers: OptionalBearerHeaders,
        payload: ScientReferenceResolveRequest,
        success: ScientReferenceResolveResult,
        error: [EnvironmentHttpCommonError, ScientReferenceCheckError],
      }).middleware(EnvironmentAuthenticatedAuth),
    ) {}

  // Scient Cloud group: this computer's enrollment, the conversation copy,
  // share building and take-over import. The renderer calls the cloud itself.
  class EnvironmentScientCloudHttpApi extends HttpApiGroup.make("scientCloud")
    .add(
      HttpApiEndpoint.post("status", "/api/scient/cloud/v1/status", {
        headers: OptionalBearerHeaders,
        success: ScientCloudStatus,
        error: [EnvironmentHttpCommonError, ScientCloudError],
      }).middleware(EnvironmentAuthenticatedAuth),
    )
    .add(
      HttpApiEndpoint.post("enrollmentProof", "/api/scient/cloud/v1/enrollment/proof", {
        headers: OptionalBearerHeaders,
        payload: ScientCloudEnrollmentProofRequest,
        success: ScientCloudEnrollmentProof,
        error: [EnvironmentHttpCommonError, ScientCloudError],
      }).middleware(EnvironmentAuthenticatedAuth),
    )
    .add(
      HttpApiEndpoint.post("enrollmentComplete", "/api/scient/cloud/v1/enrollment/complete", {
        headers: OptionalBearerHeaders,
        payload: ScientCloudEnrollmentCompleteRequest,
        success: ScientCloudStatus,
        error: [EnvironmentHttpCommonError, ScientCloudError],
      }).middleware(EnvironmentAuthenticatedAuth),
    )
    .add(
      HttpApiEndpoint.post("setEnabled", "/api/scient/cloud/v1/enabled", {
        headers: OptionalBearerHeaders,
        payload: ScientCloudSetEnabledRequest,
        success: ScientCloudStatus,
        error: [EnvironmentHttpCommonError, ScientCloudError],
      }).middleware(EnvironmentAuthenticatedAuth),
    )
    .add(
      HttpApiEndpoint.post("stop", "/api/scient/cloud/v1/stop", {
        headers: OptionalBearerHeaders,
        payload: ScientCloudStopRequest,
        success: ScientCloudStatus,
        error: [EnvironmentHttpCommonError, ScientCloudError],
      }).middleware(EnvironmentAuthenticatedAuth),
    )
    .add(
      HttpApiEndpoint.post("shareBuild", "/api/scient/cloud/v1/share/build", {
        headers: OptionalBearerHeaders,
        payload: ScientCloudShareBuildRequest,
        success: ScientCloudShareBuild,
        error: [EnvironmentHttpCommonError, ScientCloudError],
      }).middleware(EnvironmentAuthenticatedAuth),
    )
    .add(
      HttpApiEndpoint.post("takeOver", "/api/scient/cloud/v1/take-over", {
        headers: OptionalBearerHeaders,
        payload: ScientCloudTakeOverRequest,
        success: ScientCloudTakeOverResult,
        error: [EnvironmentHttpCommonError, ScientCloudError],
      }).middleware(EnvironmentAuthenticatedAuth),
    ) {}

  return {
    EnvironmentScientAccountsHttpApi,
    EnvironmentScientKeepAwakeHttpApi,
    EnvironmentScientProjectHttpApi,
    EnvironmentScientSourcesHttpApi,
    EnvironmentScientLatexHttpApi,
    EnvironmentScientMarkdownHttpApi,
    EnvironmentScientPdfHttpApi,
    EnvironmentScientAnalyticsHttpApi,
    EnvironmentScientThreadQueueHttpApi,
    EnvironmentScientConversationExportHttpApi,
    EnvironmentScientConversationImportHttpApi,
    EnvironmentScientWordExportHttpApi,
    EnvironmentScientOverleafHttpApi,
    EnvironmentScientReferencesHttpApi,
    EnvironmentScientCloudHttpApi,
  };
}
