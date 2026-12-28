import type { CommandId, NodeId, RunId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type {
  OrchestrationV2DomainEvent,
  OrchestrationV2StoredEvent,
  OrchestrationV2Run,
  OrchestrationV2ThreadProjection,
  OrchestrationV2TurnItem,
  OrchestrationV2ThreadReference,
} from "@t3tools/contracts/orchestrationV2";
import { latestRootProviderFailure } from "@t3tools/shared/orchestrationV2ThreadError";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Stream from "effect/Stream";

import type { CommandReceiptStoreV2 } from "../../orchestration-v2/CommandReceiptStore.ts";
import type { EventStoreV2 } from "../../orchestration-v2/EventStore.ts";
import type { IdAllocatorV2 } from "@t3tools/provider-core/server/IdAllocator";
import type { ProjectionStoreV2 } from "../../orchestration-v2/ProjectionStore.ts";
import { makeProviderFailure } from "@t3tools/provider-core/server/failure";
import { isAutomaticCompletionRun } from "../../orchestration-v2/QueuedRunOrder.ts";
import { scheduledRunTaskId } from "../../orchestration-v2/contextBoundary.ts";

/** A run stopped to start a queued command lets that command and the queue behind it proceed. */
const QUEUED_COMMAND_STOP_REASONS: ReadonlySet<string> = new Set([
  "Stopped to apply /goal",
  // A restart a provider cannot interrupt-restart stops the turn and runs next.
  "Stopped to send a new message",
  "Skipped compaction to send a queued message",
]);

// Workflow and MCP callers can interrupt without an originating thread reference.
const AUTOMATIC_STOP_REASONS = new Set([
  ...QUEUED_COMMAND_STOP_REASONS,
  "Stopped by an agent",
  "Thread archived.",
  "Its workflow run was cancelled",
  "Its workflow step ran out of time",
  "Its workflow step gave up on this turn",
]);

export function isUserQueueStop(
  stoppedBy: OrchestrationV2ThreadReference | undefined,
  reason: string | undefined,
): boolean {
  return (
    stoppedBy === undefined &&
    (reason === undefined ||
      (!AUTOMATIC_STOP_REASONS.has(reason) && !reason.startsWith("Stopped by an agent: ")))
  );
}

export function holdsQueueForUser(item: OrchestrationV2TurnItem): boolean {
  return (
    item.type === "run_interrupt_request" &&
    item.status === "completed" &&
    (item.userQueueHold === true || isUserQueueStop(item.stoppedBy, item.message))
  );
}

export function holdForStop(
  run: OrchestrationV2Run,
  command: {
    readonly stoppedBy?: OrchestrationV2ThreadReference | undefined;
    readonly reason?: string | undefined;
  },
  stoppedRun: OrchestrationV2Run | undefined,
  owners: ReadonlyArray<OrchestrationV2Run>,
): OrchestrationV2Run {
  // A Stop after completion holds the queued row itself. Only a run still
  // in progress can complete despite the Stop and let a later run release it.
  const ownerId =
    stoppedRun === undefined || stoppedRun.status === "completed" ? run.id : stoppedRun.id;
  if (
    run.queueStoppedByRunId !== ownerId &&
    isUserQueueStop(command.stoppedBy, command.reason) &&
    // A second Stop may itself finish normally. Keep the first unresolved Stop.
    (run.queueStoppedByRunId === null ||
      owners.some((owner) => owner.id === run.queueStoppedByRunId && owner.status === "completed"))
  ) {
    return { ...run, queueHeld: true, queueStoppedByRunId: ownerId };
  }
  return run.queueHeld === true ? run : { ...run, queueHeld: true };
}

/** A later completion can release unattended work only if Stop no longer owns it. */
export function heldByUserStop(
  projection: Pick<OrchestrationV2ThreadProjection, "runs" | "turnItems">,
) {
  const userStops = new Set(
    projection.turnItems.filter(holdsQueueForUser).map((item) => item.runId),
  );
  return (run: OrchestrationV2Run) =>
    projection.runs.some((candidate) => {
      // Stop owns these rows even if a later interrupt rewrites the request or a failed start returns to the queue.
      if (candidate.id === run.queueStoppedByRunId) return candidate.status !== "completed";
      // Keep the original time rule for older rows and interruptions without a user Stop.
      return (
        candidate.status === "interrupted" &&
        (run.queueStoppedByRunId === undefined || !userStops.has(candidate.id)) &&
        candidate.completedAt !== null &&
        DateTime.isGreaterThanOrEqualTo(candidate.completedAt, run.requestedAt)
      );
    });
}

export function releaseQueueHold(run: OrchestrationV2Run): OrchestrationV2Run {
  return {
    ...run,
    queueHeld: false,
    ...(run.queueStoppedByRunId == null ? {} : { queueStoppedByRunId: null }),
  };
}

/** Bind the native terminal reaction once; reads and writes stay lazy under the caller's lock. */
export const makeScientTerminalQueueHold = <OrdinalError, WriteError>({
  projectionStore,
  eventStore,
  commandReceipts,
  idAllocator,
  nextTurnItemOrdinal,
  writeSystemEvents,
}: {
  readonly projectionStore: Pick<ProjectionStoreV2["Service"], "getThreadRecords" | "getTurnItem">;
  readonly eventStore: Pick<EventStoreV2["Service"], "latestSequence" | "read">;
  readonly commandReceipts: Pick<CommandReceiptStoreV2["Service"], "getByCommandId">;
  readonly idAllocator: Pick<IdAllocatorV2["Service"], "derive">;
  readonly nextTurnItemOrdinal: (
    projection: Pick<OrchestrationV2ThreadProjection, "thread"> &
      Partial<Pick<OrchestrationV2ThreadProjection, "turnItems">>,
  ) => Effect.Effect<number, OrdinalError>;
  readonly writeSystemEvents: (
    events: ReadonlyArray<Omit<OrchestrationV2DomainEvent, "id">>,
  ) => Effect.Effect<void, WriteError>;
}) => {
  const holdQueueAfterTerminal = Effect.fn("orchestrationV2.holdQueueAfterTerminal")(function* (
    stored: OrchestrationV2StoredEvent,
  ) {
    if (
      stored.event.type !== "run.updated" ||
      (stored.event.payload.status !== "failed" && stored.event.payload.status !== "interrupted")
    )
      return;
    const terminal = stored.event.payload;
    const threadId = stored.event.threadId;
    const projection = yield* projectionStore.getThreadRecords(
      threadId,
      ["runs", "messages", "nodes", "attempts", "providerTurns", "turnItems"],
      {
        messageRoles: ["user", "system"],
        turnItemRunIds: [terminal.id],
        turnItemTypes: ["error", "run_interrupt_request", "user_message"],
      },
    );
    const run = projection.runs.find((candidate) => candidate.id === terminal.id);
    if (
      run === undefined ||
      run.status !== terminal.status ||
      run.activeAttemptId !== terminal.activeAttemptId
    )
      return;
    const stoppedForQueuedCommand =
      run.status === "interrupted" &&
      projection.turnItems.some(
        (item) =>
          item.type === "run_interrupt_request" &&
          item.status === "completed" &&
          item.runId === run.id &&
          item.message !== undefined &&
          QUEUED_COMMAND_STOP_REASONS.has(item.message),
      );
    const failure =
      run.status === "failed" ? latestRootProviderFailure(run, projection.turnItems) : undefined;
    const failedTaskId =
      failure?.class === "provider_error" || failure?.class === "transport_error"
        ? scheduledRunTaskId(run, projection.turnItems)
        : undefined;
    const queued = projection.runs.filter(
      (candidate) =>
        !stoppedForQueuedCommand &&
        candidate.status === "queued" &&
        candidate.queueHeld !== true &&
        !isAutomaticCompletionRun(projection, candidate) &&
        !(
          candidate.freshContext === true &&
          failedTaskId !== undefined &&
          projection.messages.some(
            (message) =>
              message.id === candidate.userMessageId && message.scheduledTaskId === failedTaskId,
          )
        ),
    );
    const queueBoundaries = new Map<RunId, number>();
    const releasedAfterStop = new Set<RunId>();
    let terminalSequence = stored.sequence;
    if (queued.length > 0) {
      // Only this rare terminal reaction reads historical run facts. Resume,
      // admission, and the original exact-attempt terminal transition remain
      // durable across restart; checkpoint/cleanup echoes confer no new hold.
      const throughSequence = yield* eventStore.latestSequence({ threadId });
      const queuedIds = new Set(queued.map((candidate) => candidate.id));
      const admissionSequences = new Map<RunId, number>();
      const releaseReceipts = new Map<CommandId, number>();
      const heldRuns = new Set<RunId>();
      // The latest explicit Send/Resume release of each queued run, and where the stopped attempt began.
      const explicitReleases = new Map<RunId, number>();
      let terminalAttemptStart: number | undefined;
      yield* Stream.concat(
        eventStore.read({ threadId, eventType: "run.created", throughSequence }),
        eventStore.read({ threadId, eventType: "run.updated", throughSequence }),
      ).pipe(
        Stream.runForEach((entry) =>
          Effect.gen(function* () {
            const event = entry.event;
            if (event.type !== "run.created" && event.type !== "run.updated") return;
            const payload = event.payload;
            if (payload.id === terminal.id && payload.activeAttemptId === terminal.activeAttemptId)
              terminalAttemptStart = Math.min(
                terminalAttemptStart ?? entry.sequence,
                entry.sequence,
              );
            if (
              event.type === "run.updated" &&
              payload.id === terminal.id &&
              payload.activeAttemptId === terminal.activeAttemptId &&
              payload.rootNodeId === terminal.rootNodeId &&
              payload.providerThreadId === terminal.providerThreadId &&
              (payload.status === "failed" || payload.status === "interrupted")
            )
              terminalSequence = Math.min(terminalSequence, entry.sequence);
            if (!queuedIds.has(payload.id) || payload.status !== "queued") return;
            // A message queued after Stop may inherit its hold at admission.
            if (payload.queueHeld === true) heldRuns.add(payload.id);
            if (event.type === "run.created") {
              admissionSequences.set(
                payload.id,
                Math.min(admissionSequences.get(payload.id) ?? entry.sequence, entry.sequence),
              );
              return;
            }
            if (payload.queueHeld !== false) return;
            if (entry.commandId == null) {
              // Only the release of unattended messages after a completed run has no command.
              if (heldRuns.delete(payload.id))
                queueBoundaries.set(
                  payload.id,
                  Math.max(queueBoundaries.get(payload.id) ?? 0, entry.sequence),
                );
              return;
            }
            let released = releaseReceipts.get(entry.commandId);
            if (released === undefined) {
              const receipt = yield* commandReceipts.getByCommandId(entry.commandId);
              released =
                Option.isSome(receipt) &&
                receipt.value.status === "accepted" &&
                receipt.value.threadId === threadId &&
                // Send now, Resume and a direct message can each release held work.
                (receipt.value.commandType === "queue.resume" ||
                  receipt.value.commandType === "queued-run.start" ||
                  receipt.value.commandType === "queued-message.promote-to-steer" ||
                  receipt.value.commandType === "message.dispatch")
                  ? receipt.value.resultSequence
                  : 0;
              releaseReceipts.set(entry.commandId, released);
            }
            if (released >= entry.sequence) {
              queueBoundaries.set(
                payload.id,
                Math.max(queueBoundaries.get(payload.id) ?? 0, entry.sequence),
              );
              explicitReleases.set(
                payload.id,
                Math.max(explicitReleases.get(payload.id) ?? 0, entry.sequence),
              );
            }
          }),
        ),
      );
      // A Send or Resume made after Stop was asked for, while the run was still ending, means
      // the person wants the queue to go on once it ends.
      const stopRequested = projection.turnItems.some(
        (item) =>
          item.type === "run_interrupt_request" &&
          item.status === "completed" &&
          item.runId === run.id,
      );
      const latestEarlyRelease = Math.max(
        0,
        ...[...explicitReleases.values()].filter((sequence) => sequence <= terminalSequence),
      );
      if (run.status === "interrupted" && stopRequested && latestEarlyRelease > 0) {
        let stopSequence: number | undefined;
        yield* eventStore
          .read({
            threadId,
            eventType: "turn-item.updated",
            ...(terminalAttemptStart === undefined
              ? {}
              : { afterSequence: terminalAttemptStart - 1 }),
            throughSequence: latestEarlyRelease,
          })
          .pipe(
            Stream.runForEach((entry) =>
              Effect.sync(() => {
                const event = entry.event;
                if (
                  event.type === "turn-item.updated" &&
                  event.payload.type === "run_interrupt_request" &&
                  event.payload.runId === run.id
                )
                  stopSequence =
                    event.payload.status === "cancelled"
                      ? undefined
                      : Math.min(stopSequence ?? entry.sequence, entry.sequence);
              }),
            ),
          );
        if (stopSequence !== undefined) {
          for (const [runId, sequence] of explicitReleases) {
            if (sequence > stopSequence && sequence <= terminalSequence)
              releasedAfterStop.add(runId);
          }
        }
      }
      for (const [runId, sequence] of admissionSequences) {
        queueBoundaries.set(runId, Math.max(queueBoundaries.get(runId) ?? 0, sequence));
      }
    }
    const now = yield* DateTime.now;
    const rootNode = projection.nodes.find((node) => node.id === run.rootNodeId);
    const attempt = projection.attempts.find((entry) => entry.id === run.activeAttemptId);
    const nativeReceipt = projection.providerTurns.some(
      (turn) =>
        turn.runAttemptId === run.activeAttemptId &&
        turn.nodeId === run.rootNodeId &&
        turn.providerThreadId === run.providerThreadId &&
        (turn.acceptedAt !== undefined || turn.nativeAcceptance !== "pending"),
    );
    const retryable =
      run.status === "failed" &&
      run.queuePosition != null &&
      !isAutomaticCompletionRun(projection, run) &&
      attempt?.status === "failed" &&
      rootNode !== undefined &&
      !nativeReceipt;
    const events: Array<Omit<OrchestrationV2DomainEvent, "id">> = queued
      .filter(
        (candidate) =>
          !releasedAfterStop.has(candidate.id) &&
          (queueBoundaries.get(candidate.id) ?? 0) <= terminalSequence,
      )
      .map((candidate) => ({
        type: "run.updated",
        threadId,
        runId: candidate.id,
        providerInstanceId: candidate.providerInstanceId,
        occurredAt: now,
        payload: { ...candidate, queueHeld: true },
      }));
    if (retryable) {
      const startFailure =
        failure ??
        makeProviderFailure({
          class: "unknown",
          message: "The queued provider could not start.",
        });
      events.push({
        type: "turn-item.updated",
        threadId,
        runId: run.id,
        nodeId: rootNode.id,
        providerInstanceId: run.providerInstanceId,
        occurredAt: now,
        payload: {
          id: idAllocator.derive.runSignalTurnItem({
            runId: run.id,
            signal: `queued-start-failure:${run.activeAttemptId}`,
          }),
          threadId,
          runId: run.id,
          nodeId: rootNode.id,
          providerThreadId: attempt.providerThreadId,
          providerTurnId: null,
          nativeItemRef: null,
          parentItemId: null,
          ordinal: yield* nextTurnItemOrdinal(projection),
          status: "failed",
          title: "Queued provider could not start",
          startedAt: now,
          completedAt: now,
          updatedAt: now,
          type: "error",
          failure: { ...startFailure, code: "queued_start_failed" },
        },
      });
      events.push(
        {
          type: "run.updated",
          threadId,
          runId: run.id,
          nodeId: rootNode.id,
          providerInstanceId: run.providerInstanceId,
          occurredAt: now,
          payload: {
            ...run,
            status: "queued",
            queueHeld: true,
            // A failed start returns to the queue behind the same Stop as the waiting messages.
            ...(run.queueStoppedByRunId !== undefined &&
            projection.turnItems.some(holdsQueueForUser)
              ? { queueStoppedByRunId: run.id }
              : {}),
            startedAt: null,
            completedAt: null,
          },
        },
        {
          type: "node.updated",
          threadId,
          runId: run.id,
          nodeId: rootNode.id,
          providerInstanceId: run.providerInstanceId,
          occurredAt: now,
          payload: { ...rootNode, status: "pending", startedAt: null, completedAt: null },
        },
      );
    } else if (run.queuePosition != null) {
      events.push({
        type: "run.updated",
        threadId,
        runId: run.id,
        providerInstanceId: run.providerInstanceId,
        occurredAt: now,
        payload: { ...run, queuePosition: null },
      });
    }
    if (events.length > 0) yield* writeSystemEvents(events);
  });

  const holdLatestTerminalBeforePromotion = Effect.fn(
    "orchestrationV2.holdLatestTerminalBeforePromotion",
  )(function* (threadId: ThreadId) {
    const projection = yield* projectionStore.getThreadRecords(threadId, ["runs", "messages"], {
      messageRoles: ["user", "system"],
    });
    if (
      !projection.runs.some(
        (run) =>
          run.status === "queued" &&
          run.queueHeld !== true &&
          !isAutomaticCompletionRun(projection, run),
      )
    )
      return;
    const currentTerminals = new Map(
      projection.runs
        .filter((run) => run.status === "failed" || run.status === "interrupted")
        .map((run) => [run.id, run]),
    );
    if (currentTerminals.size === 0) return;
    const firstTerminals = new Map<RunId, OrchestrationV2StoredEvent>();
    const throughSequence = yield* eventStore.latestSequence({ threadId });
    yield* eventStore.read({ threadId, eventType: "run.updated", throughSequence }).pipe(
      Stream.runForEach((entry) =>
        Effect.sync(() => {
          if (
            entry.event.type !== "run.updated" ||
            String(entry.commandId).startsWith("command:runtime-reconcile:")
          )
            return;
          const terminal = entry.event.payload;
          const current = currentTerminals.get(terminal.id);
          if (
            current === undefined ||
            terminal.status !== current.status ||
            terminal.activeAttemptId !== current.activeAttemptId ||
            terminal.rootNodeId !== current.rootNodeId ||
            terminal.providerThreadId !== current.providerThreadId ||
            terminal.providerInstanceId !== current.providerInstanceId
          )
            return;
          const first = firstTerminals.get(current.id);
          if (first === undefined || entry.sequence < first.sequence)
            firstTerminals.set(current.id, entry);
        }),
      ),
    );
    // A later checkpoint echo is not a new terminal boundary. Reuse the hold
    // policy for the latest genuine current failure before reading the queue.
    let latest: OrchestrationV2StoredEvent | undefined;
    for (const terminal of firstTerminals.values()) {
      if (latest === undefined || terminal.sequence > latest.sequence) latest = terminal;
    }
    if (latest !== undefined) yield* holdQueueAfterTerminal(latest);
  });

  // Retry reuses the run id. Read only this thread's Stop and retire it in the
  // same event batch as the new attempt so a later failure cannot inherit it.
  const retireQueuedStop = Effect.fnUntraced(function* (
    run: OrchestrationV2Run,
    threadId: ThreadId,
    nodeId: NodeId,
    now: DateTime.Utc,
  ) {
    const prior = yield* projectionStore.getTurnItem({
      threadId,
      ownOnly: true,
      itemId: idAllocator.derive.runSignalTurnItem({ runId: run.id, signal: "interrupt-request" }),
    });
    if (prior?.type !== "run_interrupt_request" || prior.status !== "completed") return [];
    return [
      {
        type: "turn-item.updated" as const,
        threadId,
        runId: run.id,
        nodeId,
        providerInstanceId: run.providerInstanceId,
        occurredAt: now,
        payload: { ...prior, status: "cancelled" as const, updatedAt: now },
      },
    ];
  });

  return { holdQueueAfterTerminal, holdLatestTerminalBeforePromotion, retireQueuedStop };
};
