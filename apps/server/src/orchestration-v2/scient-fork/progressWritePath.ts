import type { OrchestrationV2DomainEvent } from "@t3tools/contracts/orchestrationV2";
import type { ThreadId } from "@t3tools/contracts/baseSchemas";

/**
 * Whether a single progress write still needs the sink's full commit path instead of
 * T3's batched progress insert. Scient's write options run inside the write transaction,
 * and a provider turn update reads committed state: an accepted turn consumes the plan it
 * started from, and its recorded effort is kept.
 */
export const needsFullCommitPath = (
  input: {
    readonly requireLiveThreadIds?: ReadonlyArray<ThreadId>;
    readonly transactionHooks?: unknown;
    readonly retainCommittedQuestionAnswers?: boolean;
    readonly guardTurnItemPositionRepairs?: boolean;
    readonly guardLegacyCitationRepairs?: boolean;
    readonly guardLegacyQuestionInsertions?: boolean;
  },
  event: OrchestrationV2DomainEvent,
): boolean =>
  input.requireLiveThreadIds !== undefined ||
  input.transactionHooks !== undefined ||
  input.retainCommittedQuestionAnswers === true ||
  input.guardTurnItemPositionRepairs === true ||
  input.guardLegacyCitationRepairs === true ||
  input.guardLegacyQuestionInsertions === true ||
  event.type === "provider-turn.updated";
