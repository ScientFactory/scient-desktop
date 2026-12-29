/**
 * A run awaiting its turn-end capture holds the queue and Send: a `completed` run without a
 * checkpoint, or a legacy `waiting` run. On the final attempt, settle non-Git failures as an error
 * checkpoint without touching the workspace. A run already completed can also release the queue
 * through T3's failed capture reaction if that checkpoint cannot be written.
 */
import {
  CommandId,
  type CheckpointScopeId,
  type RunId,
  type ThreadId,
} from "@t3tools/contracts/baseSchemas";
import type {
  OrchestrationV2Checkpoint,
  OrchestrationV2ExecutionNode,
  OrchestrationV2ProviderThread,
  OrchestrationV2Run,
  OrchestrationV2TurnItem,
} from "@t3tools/contracts/orchestrationV2";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Predicate from "effect/Predicate";
import * as Schema from "effect/Schema";
import * as SqlError from "effect/sql/SqlError";

import { checkpointRefForScopeOrdinal } from "../CheckpointService.ts";
import type * as EventSink from "../EventSink.ts";
import type * as IdAllocator from "@t3tools/provider-core/server/IdAllocator";
import type * as ProjectionStore from "../ProjectionStore.ts";
import type * as ThreadCommandExecutor from "../ThreadCommandExecutor.ts";
import { makeInterruptResultTurnItem } from "../runInterruptResult.ts";

/** True while the effect worker runs a capture's last attempt. */
export class CheckpointCaptureFinalAttempt extends Context.Reference<boolean>(
  "scient/orchestration-v2/CheckpointCaptureFinalAttempt",
  { defaultValue: () => false },
) {}

/** The last attempt's settlement failed; the worker must keep the effect retryable. */
export class CheckpointSettlementPendingError extends Schema.TaggedError<CheckpointSettlementPendingError>()(
  "CheckpointSettlementPendingError",
  { cause: Schema.Defect() },
) {
  override get message(): string {
    return "The run could not yet be completed without its checkpoint.";
  }
}

const isCheckpointSettlementPendingError = Schema.is(CheckpointSettlementPendingError);

const hasCause = (failure: unknown, matches: (cause: unknown) => boolean): boolean => {
  let current = failure;
  for (let depth = 0; depth < 8 && typeof current === "object" && current !== null; depth++) {
    if (matches(current)) return true;
    current = (current as { readonly cause?: unknown }).cause;
  }
  return false;
};

export const isCheckpointSettlementPending = (failure: unknown): boolean =>
  hasCause(failure, isCheckpointSettlementPendingError);

const SQLITE_FULL = 13;
const isRetryableWrite = (failure: unknown) =>
  hasCause(
    failure,
    (cause) =>
      SqlError.isSqlError(cause) &&
      (cause.isRetryable ||
        (Predicate.hasProperty(cause.reason.cause, "errcode") &&
          cause.reason.cause.errcode === SQLITE_FULL)),
  );

interface CaptureTarget {
  readonly threadId: ThreadId;
  readonly runId: RunId;
  readonly scopeId: CheckpointScopeId;
}

interface SettlementDependencies {
  readonly eventSink: EventSink.EventSinkV2Shape;
  readonly ids: IdAllocator.IdAllocatorV2["Service"];
  readonly projections: ProjectionStore.ProjectionStoreV2Shape;
  /** Stop and deletion commit under this lock; settlement rereads the run under it too. */
  readonly threadCommands: ThreadCommandExecutor.ThreadCommandExecutor["Service"];
  readonly makeCheckpointTurnItem: (input: {
    readonly idAllocator: IdAllocator.IdAllocatorV2["Service"];
    readonly run: OrchestrationV2Run;
    readonly rootNode: OrchestrationV2ExecutionNode;
    readonly providerThread: OrchestrationV2ProviderThread;
    readonly checkpoint: OrchestrationV2Checkpoint;
    readonly completedAt: DateTime.Utc;
  }) => OrchestrationV2TurnItem;
}

/**
 * Gives a run still awaiting capture an `error` checkpoint, completing a legacy `waiting` run and
 * interrupting one a Stop reached. The repeated run update releases what waited behind the
 * capture. Return false to let the worker fail the capture.
 */
const settleWaitingRun = Effect.fnUntraced(function* (
  deps: SettlementDependencies,
  target: CaptureTarget,
) {
  const { eventSink, ids, projections } = deps;
  const { run, rootNode, scope, providerThread } = yield* projections.getCheckpointCaptureContext(
    target.threadId,
    target,
  );
  const legacyWaiting = run?.status === "waiting";
  if (
    run === undefined ||
    !(legacyWaiting || (run.status === "completed" && run.checkpointId === null))
  )
    return false;

  // As a committed capture does, a Stop accepted after the provider's turn ended still wins.
  const stopSignals = (yield* projections.getThreadRecords(target.threadId, ["turnItems"], {
    turnItemTypes: ["run_interrupt_request", "run_interrupt_result"],
    turnItemStatuses: ["completed", "interrupted"],
    turnItemRunIds: [run.id],
  })).turnItems;
  const stopRequest = stopSignals.some((item) => item.type === "run_interrupt_result")
    ? undefined
    : stopSignals.find((item) => item.type === "run_interrupt_request");
  const settledStatus =
    stopRequest === undefined ? ("completed" as const) : ("interrupted" as const);
  const settlesRun = legacyWaiting || stopRequest !== undefined;

  const completedAt = yield* DateTime.now;
  const commandId = CommandId.make(`command:effect:checkpoint.capture:${run.id}`);
  const checkpointTarget =
    rootNode !== undefined && scope !== undefined && providerThread !== undefined
      ? { rootNode, scope, providerThread }
      : undefined;
  if (!settlesRun && checkpointTarget === undefined) return false;
  const checkpoint: OrchestrationV2Checkpoint | undefined =
    checkpointTarget === undefined
      ? undefined
      : {
          id: yield* ids.allocate.checkpoint({
            checkpointScopeId: checkpointTarget.scope.id,
            name: String(run.ordinal),
          }),
          threadId: checkpointTarget.scope.threadId,
          scopeId: checkpointTarget.scope.id,
          runId: run.id,
          nodeId: checkpointTarget.rootNode.id,
          parentCheckpointId:
            run.ordinal > 0
              ? yield* ids.allocate.checkpoint({
                  checkpointScopeId: checkpointTarget.scope.id,
                  name: String(run.ordinal - 1),
                })
              : null,
          ordinalWithinScope: run.ordinal,
          appRunOrdinal: run.ordinal,
          ref: yield* checkpointRefForScopeOrdinal({
            scopeId: checkpointTarget.scope.id,
            ordinalWithinScope: run.ordinal,
          }),
          status: "error",
          files: [],
          capturedAt: completedAt,
        };
  // As in the capture itself, never replay this snapshot's delegated completion.
  const { delegatedCompletion: _delegatedCompletion, ...runWithoutDelegatedCompletion } = run;
  const nodeId = rootNode?.id;
  const commit = eventSink.commitCommand({
    commandId,
    threadId: target.threadId,
    commandType: "checkpoint.capture",
    acceptedAt: completedAt,
    effects: [],
    events: [
      ...(checkpoint === undefined || checkpointTarget === undefined
        ? []
        : [
            {
              id: yield* ids.allocate.event({ threadId: target.threadId, commandId }),
              type: "checkpoint.captured" as const,
              threadId: target.threadId,
              runId: run.id,
              nodeId: checkpointTarget.rootNode.id,
              driver: checkpointTarget.providerThread.driver,
              providerInstanceId: run.providerInstanceId,
              occurredAt: completedAt,
              payload: checkpoint,
            },
            {
              id: yield* ids.allocate.event({ threadId: target.threadId, commandId }),
              type: "turn-item.updated" as const,
              threadId: target.threadId,
              runId: run.id,
              nodeId: checkpointTarget.rootNode.id,
              driver: checkpointTarget.providerThread.driver,
              providerInstanceId: run.providerInstanceId,
              occurredAt: completedAt,
              payload: deps.makeCheckpointTurnItem({
                idAllocator: ids,
                run,
                rootNode: checkpointTarget.rootNode,
                providerThread: checkpointTarget.providerThread,
                checkpoint,
                completedAt,
              }),
            },
            ...(stopRequest?.type !== "run_interrupt_request"
              ? []
              : [
                  {
                    id: yield* ids.allocate.event({ threadId: target.threadId, commandId }),
                    type: "turn-item.updated" as const,
                    threadId: target.threadId,
                    runId: run.id,
                    nodeId: checkpointTarget.rootNode.id,
                    providerInstanceId: run.providerInstanceId,
                    occurredAt: completedAt,
                    payload: makeInterruptResultTurnItem({
                      idAllocator: ids,
                      run,
                      rootNode: checkpointTarget.rootNode,
                      providerThread: checkpointTarget.providerThread,
                      reason: stopRequest.message,
                      completedAt,
                    }),
                  },
                ]),
          ]),
      {
        id: yield* ids.allocate.event({ threadId: target.threadId, commandId }),
        type: "run.updated" as const,
        threadId: target.threadId,
        runId: run.id,
        ...(nodeId === undefined ? {} : { nodeId }),
        providerInstanceId: run.providerInstanceId,
        occurredAt: completedAt,
        payload: {
          ...runWithoutDelegatedCompletion,
          status: settledStatus,
          completedAt: settlesRun ? completedAt : run.completedAt,
          checkpointId: checkpoint?.id ?? run.checkpointId,
        },
      },
      // A run that settled before capture already completed its root node.
      ...(rootNode === undefined || !settlesRun
        ? []
        : [
            {
              id: yield* ids.allocate.event({ threadId: target.threadId, commandId }),
              type: "node.updated" as const,
              threadId: target.threadId,
              runId: run.id,
              nodeId: rootNode.id,
              providerInstanceId: run.providerInstanceId,
              occurredAt: completedAt,
              payload: {
                ...rootNode,
                status: settledStatus,
                completedAt,
                checkpointScopeId: scope?.id ?? rootNode.checkpointScopeId,
              },
            },
          ]),
    ],
  });
  // A Stop or legacy run still needs its terminal update. A completed run without a
  // checkpoint needs the outbox to fail so the orchestrator reacts after capture.
  return yield* commit.pipe(
    Effect.as(checkpoint !== undefined || stopRequest !== undefined),
    Effect.catchIf(
      (cause) => !settlesRun && !isRetryableWrite(cause),
      () => Effect.succeed(false),
    ),
  );
});

/**
 * Wraps one capture execution. On the last attempt, a failure settles a run
 * still awaiting capture instead of leaving it holding the queue; every other failure, and
 * every earlier attempt, fails as before. Keep retrying if the run may still need
 * settlement or if the checkpoint write can be retried.
 */
export const settleUncapturedRunOnFinalAttempt =
  (deps: SettlementDependencies, target: CaptureTarget) =>
  <E, R>(capture: Effect.Effect<void, E, R>) =>
    capture.pipe(
      Effect.catch((error) =>
        Effect.gen(function* () {
          if (!(yield* CheckpointCaptureFinalAttempt)) return yield* Effect.fail(error);
          const settled = yield* deps.threadCommands
            .withLock(target.threadId, settleWaitingRun(deps, target))
            .pipe(Effect.mapError((cause) => new CheckpointSettlementPendingError({ cause })));
          if (!settled) return yield* Effect.fail(error);
          yield* Effect.logWarning(
            "Completed a run with an unavailable checkpoint after its last capture attempt failed",
            { ...target, cause: error },
          );
        }),
      ),
    );
