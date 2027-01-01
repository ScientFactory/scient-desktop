import type {
  OrchestrationV2ProviderThread,
  OrchestrationV2Run,
  OrchestrationV2ThreadProjection,
} from "@t3tools/contracts/orchestrationV2";
import { isDeliveredProviderTurn } from "@t3tools/contracts/orchestrationV2";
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
  const failed = projection.runs.findLast(
    (source) =>
      source.providerThreadId === thread.id &&
      source.ordinal < run.ordinal &&
      source.startedAt !== null &&
      source.status !== "rolled_back",
  );
  if (
    failed?.status !== "failed" ||
    !failed.completedAt ||
    DateTime.isLessThan(run.requestedAt, failed.completedAt) ||
    !modelSelectionsEqual(failed.modelSelection, run.modelSelection)
  )
    return false;
  // A failed /compact or an agent wake-up can also hit the limit. Look past
  // those failures, but never take proof of delivery from the old session.
  const baseline = projection.runs.findLast(
    (source) =>
      source.providerThreadId === thread.id &&
      source.ordinal < failed.ordinal &&
      source.status === "completed",
  );
  if (!baseline || !modelSelectionsEqual(baseline.modelSelection, run.modelSelection)) return false;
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
    if (!rejected || rejected.limit !== usage.maxTokens || usage.usedTokens > rejected.limit)
      return false;
    // The last usage update can predate a large tool result. Compare it to
    // the rejected input itself. Only move when measured history accounts for
    // more than the rest of that input, so a large addition alone can't qualify.
    return usage.usedTokens > rejected.count - usage.usedTokens;
  });
});
