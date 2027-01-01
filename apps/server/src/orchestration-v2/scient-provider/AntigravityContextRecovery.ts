import type {
  OrchestrationV2ProviderThread,
  OrchestrationV2Run,
  OrchestrationV2ThreadProjection,
} from "@t3tools/contracts/orchestrationV2";
import { isDeliveredProviderTurn } from "@t3tools/contracts/orchestrationV2";
import { handoffBudget } from "@t3tools/provider-core/server/handoffBudget";
import { modelSelectionsEqual } from "@t3tools/shared/model";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import type { ProjectionStoreV2Shape } from "../ProjectionStore.ts";
import { antigravityInputLimit } from "../../provider/acp/AntigravityInputLimit.ts";

// ACP reports occupancy on the thread, not on individual turns. Require a
// completed root before the rejection on this same native id, so a first
// prompt (including the first after a recovery) cannot trigger another move.
export const shouldRecoverAntigravityContext = Effect.fnUntraced(function* (
  projection: Pick<OrchestrationV2ThreadProjection, "runs" | "attempts" | "providerTurns">,
  thread: OrchestrationV2ProviderThread,
  run: OrchestrationV2Run,
  getErrors: ProjectionStoreV2Shape["getNodeErrorItems"],
) {
  const nativeId = thread.nativeThreadRef?.nativeId;
  const usage = thread.contextUsage;
  if (
    !nativeId ||
    !usage?.maxTokens ||
    run.freshContext ||
    run.restartContinuationOfRunId ||
    run.manualContinuationOfRunId ||
    run.usageLimitContinuationOfRunId
  )
    return false;
  // Require the occupied window alone to leave no room beyond the standard
  // work reserve. Never charge the new prompt or its attachments to history.
  if (
    handoffBudget({
      tokenCap: null,
      providerThread: thread,
      nativeContextEstimate: 0,
      userText: "",
      attachments: [],
    }) > 0
  )
    return false;
  const previous = (ordinal: number) =>
    projection.runs.findLast(
      (source) =>
        source.providerThreadId === thread.id &&
        source.ordinal < ordinal &&
        source.startedAt !== null &&
        source.status !== "rolled_back",
    );
  const failed = previous(run.ordinal);
  if (
    failed?.status !== "failed" ||
    !failed.completedAt ||
    DateTime.isLessThan(run.requestedAt, failed.completedAt) ||
    !modelSelectionsEqual(failed.modelSelection, run.modelSelection)
  )
    return false;
  const baseline = previous(failed.ordinal);
  if (
    baseline?.status !== "completed" ||
    !modelSelectionsEqual(baseline.modelSelection, run.modelSelection)
  )
    return false;
  const hasDeliveredRoot = (source: OrchestrationV2Run) => {
    const attempt = projection.attempts.find((item) => item.id === source.activeAttemptId);
    if (!attempt || attempt.nativeThreadId !== nativeId || attempt.providerThreadId !== thread.id)
      return false;
    return projection.providerTurns.some(
      (turn) =>
        turn.runAttemptId === attempt.id &&
        turn.providerThreadId === thread.id &&
        turn.nodeId === attempt.rootNodeId &&
        isDeliveredProviderTurn(turn),
    );
  };
  if (!hasDeliveredRoot(failed) || !hasDeliveredRoot(baseline)) return false;
  const errors = yield* getErrors(run.threadId, failed.id, failed.rootNodeId);
  return errors.some(({ failure }) => {
    const rejected = antigravityInputLimit(failure);
    return (
      rejected !== undefined &&
      rejected.limit === usage.maxTokens &&
      rejected.count - usage.usedTokens < rejected.limit
    );
  });
});
