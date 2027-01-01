import type { ThreadId } from "@t3tools/contracts/baseSchemas";

/** These options check or update committed rows inside the enclosing write transaction. */
export const needsFullCommitPath = (input: {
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
  input.retainCommittedQuestionAnswers === true ||
  input.guardTurnItemPositionRepairs === true ||
  input.guardLegacyCitationRepairs === true ||
  input.guardLegacyQuestionInsertions === true;
