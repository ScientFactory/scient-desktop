export {
  applyUserDocumentSource,
  beginDocumentSave,
  confirmDocumentSave,
  createDocumentSession,
  rebaseLocalDocumentDraft,
  receiveExternalDocumentSource,
  resolveDocumentConflictWithDisk,
  resolveDocumentConflictWithLocal,
  setDocumentMode,
  type DocumentExternalConflict,
  type DocumentMode,
  type DocumentSaveIntent,
  type DocumentSession,
} from "./session.ts";
export {
  applyDocumentSourcePatches,
  validateDocumentSourcePatches,
  DocumentSourcePatchError,
  type DocumentChangeOptions,
  type DocumentSourceEdit,
  type DocumentSourceEditOutcome,
  type DocumentSourcePatch,
  type DocumentSourcePatchProblem,
} from "./sourcePatch.ts";
export {
  DocumentPersistenceCoordinator,
  type DocumentAuthorizedCurrentReview,
  type DocumentFilePublicationAttention,
  type DocumentExternalUpdate,
  type DocumentHistoryOutcome,
  type DocumentHistoryStepOptions,
  type DocumentPatchReconciliation,
  type DocumentReconcileContext,
  type DocumentPersistenceAttention,
  type DocumentPersistenceFailureKind,
  type DocumentPersistenceOptions,
  type DocumentPersistenceReadResult,
  type DocumentPersistenceCurrentReview,
  type DocumentPublicationOutcome,
  type DocumentPersistenceSnapshot,
  type DocumentReconciliation,
  type PrepareDocumentExternalUpdate,
  type ReconcileDocument,
} from "./persistenceCoordinator.ts";
export {
  applyExactSourcePatches,
  composeSourcePatches,
  diffSourceLines,
  diffSourceStrings,
  mapSourceOffset,
  sourcePatchesReach,
  sourceStringChange,
  type DocumentSelection,
  type DocumentSourceChange,
  type DocumentSourceChangeSpan,
  type ExactSourcePatch,
  type SourceStringChange,
} from "./sourceChange.ts";
export { SourceText, type SourceLineEnding } from "./sourceText.ts";
export {
  normalizedEditsFromSourcePatches,
  normalizeSourceLineBreaks,
  sourcePatchesFromNormalizedEdits,
  type NormalizedSourceEdit,
} from "./lineEndings.ts";
export type {
  DocumentHistoryMode,
  DocumentHistoryPlan,
  DocumentHistoryOptions,
} from "./documentHistory.ts";
export { detachedSourceText } from "./detachedSourceText.ts";
