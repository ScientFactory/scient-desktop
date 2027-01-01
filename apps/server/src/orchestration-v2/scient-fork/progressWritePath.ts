import type { ThreadId } from "@t3tools/contracts/baseSchemas";
import type { OrchestrationV2DomainEvent } from "@t3tools/contracts/orchestrationV2";
import { mayRestoreCommittedAnswer } from "./committedQuestionAnswers.ts";

/** These options check or update committed rows inside the enclosing write transaction. */
export const needsFullCommitPath = (input: {
  readonly events: ReadonlyArray<OrchestrationV2DomainEvent>;
  readonly requireLiveThreadIds?: ReadonlyArray<ThreadId>;
  readonly transactionHooks?: unknown;
  readonly keepNewerRunSelected?: boolean;
  readonly retainCommittedQuestionAnswers?: boolean;
  readonly guardTurnItemPositionRepairs?: boolean;
  readonly guardLegacyCitationRepairs?: boolean;
  readonly guardLegacyQuestionInsertions?: boolean;
}): boolean =>
  input.requireLiveThreadIds !== undefined ||
  input.transactionHooks !== undefined ||
  input.keepNewerRunSelected === true ||
  // Provider ingestion always sets this option; most of its events cannot restore an answer.
  (input.retainCommittedQuestionAnswers === true && input.events.some(mayRestoreCommittedAnswer)) ||
  input.guardTurnItemPositionRepairs === true ||
  input.guardLegacyCitationRepairs === true ||
  input.guardLegacyQuestionInsertions === true;
