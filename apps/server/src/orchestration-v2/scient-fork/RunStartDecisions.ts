/** Pure decisions for starting or steering a run: which attempt runs, and the thread state
 * the run executes under (its captured modes and, for a legacy entry, its first title). */
import type { CommandId, RunId } from "@t3tools/contracts/baseSchemas";
import type {
  OrchestrationV2AppThread,
  OrchestrationV2ConversationMessage,
  OrchestrationV2Run,
  OrchestrationV2RunAttempt,
  OrchestrationV2ProviderTurn,
  OrchestrationV2TurnItem,
  OrchestrationV2ThreadProjection,
} from "@t3tools/contracts/orchestrationV2";
import { latestProviderTurnForAttempt } from "@t3tools/contracts/orchestrationV2";
import type * as DateTime from "effect/DateTime";

import type * as IdAllocator from "@t3tools/provider-core/server/IdAllocator";

export interface CurrentRunStopRecords {
  readonly runs: ReadonlyArray<
    Pick<OrchestrationV2Run, "id" | "activeAttemptId" | "rootNodeId" | "providerThreadId">
  >;
  readonly attempts: ReadonlyArray<
    Pick<OrchestrationV2RunAttempt, "id" | "runId" | "rootNodeId" | "providerTurnId">
  >;
  readonly providerTurns: ReadonlyArray<
    Pick<OrchestrationV2ProviderTurn, "id" | "runAttemptId" | "nodeId" | "ordinal">
  >;
  readonly turnItems: ReadonlyArray<
    Pick<
      OrchestrationV2TurnItem,
      "type" | "runId" | "nodeId" | "providerThreadId" | "providerTurnId"
    >
  >;
}

/** Historical Stop records must not fence a different attempt or native turn. */
export function hasCurrentRunStop(projection: CurrentRunStopRecords, runId: RunId): boolean {
  const run = projection.runs.find((candidate) => candidate.id === runId);
  const attempt = projection.attempts.find(
    (candidate) =>
      candidate.id === run?.activeAttemptId &&
      candidate.runId === runId &&
      candidate.rootNodeId === run?.rootNodeId,
  );
  if (run === undefined) return false;
  // A pending restart continuation can be stopped on behalf of a completed run
  // with no attempt. That Stop names the owner directly, never a native turn.
  if (run.activeAttemptId === null) {
    return projection.turnItems.some(
      (item) =>
        item.type === "run_interrupt_request" &&
        item.runId === runId &&
        item.nodeId === run.rootNodeId &&
        item.providerThreadId === run.providerThreadId &&
        item.providerTurnId === null,
    );
  }
  if (attempt === undefined) return false;
  const turnId =
    attempt.providerTurnId ??
    latestProviderTurnForAttempt(
      projection.providerTurns.filter((turn) => turn.nodeId === attempt.rootNodeId),
      attempt.id,
    )?.id;
  return projection.turnItems.some(
    (item) =>
      item.type === "run_interrupt_request" &&
      item.runId === runId &&
      item.nodeId === attempt.rootNodeId &&
      (item.providerThreadId === null || item.providerThreadId === run.providerThreadId) &&
      (item.providerTurnId === null || item.providerTurnId === turnId),
  );
}

/** A failed attempt is retried as a fresh pending attempt; any other attempt starts as is. */
export function queuedRunStartAttempt(input: {
  readonly queuedRun: OrchestrationV2Run;
  readonly previousAttempt: OrchestrationV2RunAttempt;
  readonly attempts: ReadonlyArray<OrchestrationV2RunAttempt>;
  readonly ids: Pick<IdAllocator.IdAllocatorV2["Service"]["derive"], "runAttempt">;
}): OrchestrationV2RunAttempt {
  const { queuedRun, previousAttempt } = input;
  const attemptOrdinal =
    previousAttempt.status === "failed"
      ? Math.max(
          ...input.attempts
            .filter((candidate) => candidate.runId === queuedRun.id)
            .map((candidate) => candidate.attemptOrdinal),
        ) + 1
      : previousAttempt.attemptOrdinal;
  return previousAttempt.status === "failed"
    ? {
        ...previousAttempt,
        id: input.ids.runAttempt({ runId: queuedRun.id, attemptOrdinal }),
        attemptOrdinal,
        providerTurnId: null,
        reason: "retry",
        status: "pending",
        startedAt: null,
        completedAt: null,
      }
    : previousAttempt;
}

/** The thread a queued run executes under: the modes captured when it was queued and,
 * for a legacy entry whose title is still untouched, its seeded first title. */
export function queuedRunExecutionThread(input: {
  readonly projection: Pick<OrchestrationV2ThreadProjection, "thread" | "runs" | "messages">;
  readonly queuedRun: OrchestrationV2Run;
  readonly queuedMessage: OrchestrationV2ConversationMessage;
  readonly commandId: CommandId;
  readonly now: DateTime.Utc;
  readonly isNativeMaintenanceCommand: (message: OrchestrationV2ConversationMessage) => boolean;
}) {
  const { projection, queuedRun, queuedMessage, commandId, now, isNativeMaintenanceCommand } =
    input;
  const queuedMessageIds = new Set(
    projection.runs.filter((run) => run.status === "queued").map((run) => run.userMessageId),
  );
  const initialTitleSeed = queuedRun.legacyQueue?.titleSeed;
  const generateInitialTitle =
    initialTitleSeed !== undefined &&
    queuedRun.legacyQueue?.titleAtAdmission === projection.thread.title &&
    !isNativeMaintenanceCommand(queuedMessage) &&
    !projection.messages.some(
      (message) =>
        message.role === "user" &&
        !queuedMessageIds.has(message.id) &&
        !isNativeMaintenanceCommand(message),
    );
  const capturedThread: OrchestrationV2AppThread = {
    ...projection.thread,
    ...(generateInitialTitle
      ? {
          title: initialTitleSeed ?? projection.thread.title,
          titleRegeneration: { requestId: commandId, startedAt: now },
        }
      : {}),
    runtimeMode:
      queuedRun.runtimeMode ?? queuedRun.legacyQueue?.runtimeMode ?? projection.thread.runtimeMode,
    interactionMode:
      queuedRun.interactionMode ??
      queuedRun.legacyQueue?.interactionMode ??
      projection.thread.interactionMode,
  };
  const modesChanged =
    capturedThread.runtimeMode !== projection.thread.runtimeMode ||
    capturedThread.interactionMode !== projection.thread.interactionMode;
  return { capturedThread, generateInitialTitle, modesChanged };
}

/** The modes a steer executes under, and whether they differ from the active run's.
 * A server notice (a delegated completion or task question) keeps the run's modes, so a
 * composer mode change never restarts the turn it steers into. */
export function steerExecutionThread(input: {
  readonly thread: OrchestrationV2AppThread;
  readonly targetRun: OrchestrationV2Run;
  readonly runtimeMode: OrchestrationV2Run["runtimeMode"];
  readonly interactionMode: OrchestrationV2Run["interactionMode"];
  readonly delegatedCompletion: OrchestrationV2ConversationMessage["delegatedCompletion"];
  readonly notification?: OrchestrationV2ConversationMessage["notification"] | undefined;
}) {
  const { thread, targetRun } = input;
  const notice = input.delegatedCompletion !== undefined || input.notification !== undefined;
  const executionThread = {
    ...thread,
    runtimeMode:
      input.runtimeMode ?? (notice ? targetRun.runtimeMode : undefined) ?? thread.runtimeMode,
    interactionMode:
      input.interactionMode ??
      (notice ? targetRun.interactionMode : undefined) ??
      thread.interactionMode,
  };
  const executionModesChanged =
    // An older active run has no captured policy to prove that a steer can
    // honor explicitly submitted modes. Restart rather than inherit it.
    (input.runtimeMode !== undefined &&
      targetRun.runtimeMode === undefined &&
      targetRun.legacyQueue?.runtimeMode === undefined) ||
    (input.interactionMode !== undefined &&
      targetRun.interactionMode === undefined &&
      targetRun.legacyQueue?.interactionMode === undefined) ||
    executionThread.runtimeMode !==
      (targetRun.runtimeMode ?? targetRun.legacyQueue?.runtimeMode ?? thread.runtimeMode) ||
    executionThread.interactionMode !==
      (targetRun.interactionMode ??
        targetRun.legacyQueue?.interactionMode ??
        thread.interactionMode);
  return { executionThread, executionModesChanged };
}

/** Whether a scheduled task's automatic steer into `targetRunId` would run under other modes
 * than the turn's, which restarts the turn. Such a send queues: it never stops or restarts the
 * turn it would join (a person's steer still restarts under the modes they chose). */
export function unattendedSteerChangesModes(
  projection: Pick<OrchestrationV2ThreadProjection, "thread" | "runs">,
  targetRunId: RunId,
  runtimeMode: OrchestrationV2Run["runtimeMode"],
  interactionMode: OrchestrationV2Run["interactionMode"],
  notification: OrchestrationV2ConversationMessage["notification"] | undefined,
): boolean {
  const targetRun = projection.runs.find((run) => run.id === targetRunId);
  return (
    targetRun !== undefined &&
    steerExecutionThread({
      thread: projection.thread,
      targetRun,
      runtimeMode,
      interactionMode,
      delegatedCompletion: undefined,
      notification,
    }).executionModesChanged
  );
}
