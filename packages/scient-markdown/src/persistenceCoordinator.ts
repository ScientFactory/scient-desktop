import type {
  DocumentExternalUpdate,
  DocumentPersistenceOptions,
  PrepareDocumentExternalUpdate,
} from "@scientfactory/scient-document";

import type { MarkdownReconciliation } from "./reconciliation.ts";

export type {
  DocumentAuthorizedCurrentReview as MarkdownAuthorizedCurrentReview,
  DocumentPersistenceFailureKind as MarkdownPersistenceFailureKind,
  DocumentPersistenceReadResult as MarkdownPersistenceReadResult,
  DocumentPersistenceSnapshot as MarkdownPersistenceSnapshot,
} from "@scientfactory/scient-document";

export type MarkdownExternalUpdate = DocumentExternalUpdate<MarkdownReconciliation>;
export type PrepareMarkdownExternalUpdate = PrepareDocumentExternalUpdate<MarkdownReconciliation>;
export type MarkdownPersistenceOptions = Omit<
  DocumentPersistenceOptions<MarkdownReconciliation>,
  "reconcile"
>;
